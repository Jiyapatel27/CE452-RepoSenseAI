"""Security scan storage (Step 14).

Data access only - running Semgrep and interpreting its output lives in
`services/security_service.py`.

Scans are stored rather than recomputed because one takes a minute or more:
the Risk page has to be able to show the last result instantly and offer a
re-scan, not block on a subprocess every time it loads.
"""

from __future__ import annotations

import json
import logging
import uuid
from dataclasses import dataclass, field
from typing import Any

from app.db.database import connect, utc_now

logger = logging.getLogger(__name__)

# How many scans to keep per repository. Findings cascade with the scan row,
# so pruning here keeps the whole history bounded without a second query.
HISTORY_LIMIT = 20


@dataclass
class StoredScan:
    id: str
    repository_id: str
    status: str
    started_at: str
    finished_at: str
    duration_ms: float
    files_scanned: int
    rules_matched: int
    total_findings: int
    high_count: int
    medium_count: int
    low_count: int
    semgrep_version: str
    configs: str
    partial_errors: list[str] = field(default_factory=list)
    error_message: str | None = None
    findings: list[dict[str, Any]] = field(default_factory=list)


def _row_to_scan(row: Any) -> StoredScan:
    try:
        partial = json.loads(row["partial_errors"] or "[]")
    except (json.JSONDecodeError, TypeError):
        partial = []
    return StoredScan(
        id=row["id"],
        repository_id=row["repository_id"],
        status=row["status"],
        started_at=row["started_at"],
        finished_at=row["finished_at"],
        duration_ms=row["duration_ms"],
        files_scanned=row["files_scanned"],
        rules_matched=row["rules_matched"],
        total_findings=row["total_findings"],
        high_count=row["high_count"],
        medium_count=row["medium_count"],
        low_count=row["low_count"],
        semgrep_version=row["semgrep_version"],
        configs=row["configs"],
        partial_errors=partial if isinstance(partial, list) else [],
        error_message=row["error_message"],
    )


def save_scan(
    *,
    repository_id: str,
    started_at: str,
    scan: Any = None,
    error_message: str | None = None,
) -> str:
    """Record one scan and its findings. Returns the new scan id.

    A failed scan is stored too. Without it the page cannot distinguish "never
    scanned" from "scanned and the tool blew up", and the second of those is
    something the reader needs to know.
    """
    scan_id = str(uuid.uuid4())
    now = utc_now()
    failed = scan is None

    with connect() as connection:
        connection.execute(
            """
            INSERT INTO security_scans (
                id, repository_id, status, started_at, finished_at, duration_ms,
                files_scanned, rules_matched, total_findings,
                high_count, medium_count, low_count,
                semgrep_version, configs, partial_errors, error_message
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                scan_id,
                repository_id,
                "failed" if failed else "completed",
                started_at,
                now,
                0.0 if failed else scan.duration_ms,
                0 if failed else scan.files_scanned,
                0 if failed else scan.rules_matched,
                0 if failed else len(scan.findings),
                0 if failed else scan.severity_counts["high"],
                0 if failed else scan.severity_counts["medium"],
                0 if failed else scan.severity_counts["low"],
                "" if failed else scan.semgrep_version,
                "" if failed else scan.configs,
                "[]" if failed else json.dumps(scan.partial_errors),
                error_message,
            ),
        )

        if not failed and scan.findings:
            connection.executemany(
                """
                INSERT INTO security_findings (
                    scan_id, check_id, category, severity, file_path,
                    start_line, end_line, message, recommendation,
                    cwe, owasp, confidence, fingerprint, code_snippet
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        scan_id,
                        f.check_id,
                        f.category,
                        f.severity,
                        f.file_path,
                        f.start_line,
                        f.end_line,
                        f.message,
                        f.recommendation,
                        f.cwe,
                        f.owasp,
                        f.confidence,
                        f.fingerprint,
                        f.code_snippet,
                    )
                    for f in scan.findings
                ],
            )

        _prune(connection, repository_id)

    return scan_id


def _prune(connection: Any, repository_id: str) -> None:
    """Keep only the most recent HISTORY_LIMIT scans for a repository.

    Findings are removed by ON DELETE CASCADE, which works only because
    connect() turns the foreign_keys pragma on.
    """
    connection.execute(
        """
        DELETE FROM security_scans
         WHERE repository_id = ?
           AND id NOT IN (
               SELECT id FROM security_scans
                WHERE repository_id = ?
                ORDER BY finished_at DESC
                LIMIT ?
           )
        """,
        (repository_id, repository_id, HISTORY_LIMIT),
    )


def _load_findings(connection: Any, scan_id: str) -> list[dict[str, Any]]:
    rows = connection.execute(
        """
        SELECT check_id, category, severity, file_path, start_line, end_line,
               message, recommendation, cwe, owasp, confidence, fingerprint,
               code_snippet
          FROM security_findings
         WHERE scan_id = ?
         ORDER BY CASE severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                  category, file_path, start_line
        """,
        (scan_id,),
    ).fetchall()
    return [dict(row) for row in rows]


def latest_scan(repository_id: str, *, with_findings: bool = True) -> StoredScan | None:
    """The most recent scan for a repository, or None if never scanned."""
    with connect() as connection:
        row = connection.execute(
            """
            SELECT * FROM security_scans
             WHERE repository_id = ?
             ORDER BY finished_at DESC
             LIMIT 1
            """,
            (repository_id,),
        ).fetchone()
        if row is None:
            return None

        scan = _row_to_scan(row)
        if with_findings and scan.status == "completed":
            scan.findings = _load_findings(connection, scan.id)
        return scan


def get_scan(scan_id: str) -> StoredScan | None:
    with connect() as connection:
        row = connection.execute(
            "SELECT * FROM security_scans WHERE id = ?", (scan_id,)
        ).fetchone()
        if row is None:
            return None
        scan = _row_to_scan(row)
        if scan.status == "completed":
            scan.findings = _load_findings(connection, scan.id)
        return scan


def scan_history(repository_id: str, limit: int = HISTORY_LIMIT) -> list[StoredScan]:
    """Past scans, newest first. Summary rows only - no findings."""
    with connect() as connection:
        rows = connection.execute(
            """
            SELECT * FROM security_scans
             WHERE repository_id = ?
             ORDER BY finished_at DESC
             LIMIT ?
            """,
            (repository_id, limit),
        ).fetchall()
    return [_row_to_scan(row) for row in rows]
