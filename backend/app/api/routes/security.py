"""Step 14: Semgrep security scanning routes.

Kept separate from the repository-health checks, which the frontend computes
itself. A scan shells out to Semgrep and takes a minute or more, so it is
explicitly triggered, stored, and read back.
"""

from __future__ import annotations

import logging

from fastapi import APIRouter, Depends, Query
from fastapi.concurrency import run_in_threadpool

from app.config import get_settings
from app.core.exceptions import RepoSenseError, RepositoryNotFoundError
from app.db import security as security_db
from app.db.database import utc_now
from app.models.schemas import (
    SecurityHistoryEntry,
    SecurityHistoryResponse,
    SecurityScanRequest,
    SecurityScanResponse,
    SecurityStatusResponse,
)
from app.services.security_service import (
    CATEGORIES,
    SEVERITY_ORDER,
    run_semgrep,
    semgrep_status,
)
from app.services.repository_store import repository_store
from app.api.deps import current_user, require_repository
from app.db import users as users_db

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/security", tags=["security"])

INSTALL_HINT = (
    "Semgrep is not installed. It needs its own environment, because it "
    "requires newer starlette and pydantic than this backend pins:\n"
    "  python -m venv backend/.venv-semgrep\n"
    "  backend/.venv-semgrep/Scripts/python.exe -m pip install semgrep"
)


def _require_record(repository_id: str):
    record = repository_store.get(repository_id)
    if record is None:
        raise RepositoryNotFoundError(
            f"No analysed repository with id '{repository_id}'.",
            detail="Call POST /api/repository/analyze first.",
        )
    return record


def _counts_from_stored(scan: security_db.StoredScan) -> dict[str, int]:
    return {
        "high": scan.high_count,
        "medium": scan.medium_count,
        "low": scan.low_count,
    }


def _category_counts(findings: list[dict]) -> dict[str, int]:
    counts = {name: 0 for name in CATEGORIES}
    for finding in findings:
        category = finding.get("category", "Other")
        counts[category] = counts.get(category, 0) + 1
    return counts


def _to_response(scan: security_db.StoredScan) -> SecurityScanResponse:
    return SecurityScanResponse(
        id=scan.id,
        repository_id=scan.repository_id,
        status=scan.status,
        started_at=scan.started_at,
        finished_at=scan.finished_at,
        duration_ms=scan.duration_ms,
        files_scanned=scan.files_scanned,
        rules_matched=scan.rules_matched,
        total_findings=scan.total_findings,
        severity_counts=_counts_from_stored(scan),
        category_counts=_category_counts(scan.findings),
        semgrep_version=scan.semgrep_version,
        configs=scan.configs,
        partial_errors=scan.partial_errors,
        error_message=scan.error_message,
        findings=scan.findings,
    )


@router.get("/status", response_model=SecurityStatusResponse)
async def status(
    user: users_db.User = Depends(current_user),
) -> SecurityStatusResponse:
    """Can a scan run? Asked before showing the button, so the UI can say why not."""
    settings = get_settings()
    info = await run_in_threadpool(semgrep_status)
    return SecurityStatusResponse(
        installed=bool(info["installed"]),
        path=str(info["path"]),
        version=str(info["version"]),
        configs=settings.semgrep_configs,
        categories=list(CATEGORIES),
        install_hint="" if info["installed"] else INSTALL_HINT,
    )


@router.post("/scan", response_model=SecurityScanResponse)
async def scan(
    payload: SecurityScanRequest,
    user: users_db.User = Depends(current_user),
) -> SecurityScanResponse:
    """Run Semgrep over a repository and store the result.

    A failure is recorded as a scan with status='failed' before being
    re-raised, so the history shows that an attempt was made. Otherwise a
    repository that fails every scan looks identical to one never scanned.
    """
    # Ownership check: the stores are shared across accounts, so an id alone
    # must never be enough to read someone else's repository.
    if not await run_in_threadpool(users_db.owns_repository, user.id, payload.repository_id):
        raise RepositoryNotFoundError(
            "No analysed repository with id '%s'." % payload.repository_id,
            detail="Import it from Projects first.",
        )
    record = _require_record(payload.repository_id)
    started_at = utc_now()

    try:
        result = await run_in_threadpool(run_semgrep, record.repo_root)
    except RepoSenseError as exc:
        security_db.save_scan(
            repository_id=record.repository_id,
            started_at=started_at,
            scan=None,
            error_message=f"{exc.message} {exc.detail or ''}".strip(),
        )
        raise

    scan_id = security_db.save_scan(
        repository_id=record.repository_id,
        started_at=started_at,
        scan=result,
    )

    stored = security_db.get_scan(scan_id)
    if stored is None:  # pragma: no cover - the row was just written
        raise RepoSenseError("The scan was lost immediately after being saved.")
    return _to_response(stored)


@router.get("/latest", response_model=SecurityScanResponse | None)
async def latest(
    repository_id: str = Depends(require_repository),
) -> SecurityScanResponse | None:
    """The most recent scan, or null when the repository has never been scanned."""
    _require_record(repository_id)
    stored = await run_in_threadpool(security_db.latest_scan, repository_id)
    return None if stored is None else _to_response(stored)


@router.get("/history", response_model=SecurityHistoryResponse)
async def history(
    repository_id: str = Depends(require_repository),
    limit: int = Query(20, ge=1, le=100),
) -> SecurityHistoryResponse:
    """Past scans, newest first - summary rows only, no findings."""
    _require_record(repository_id)
    scans = await run_in_threadpool(security_db.scan_history, repository_id, limit)
    return SecurityHistoryResponse(
        repository_id=repository_id,
        count=len(scans),
        scans=[
            SecurityHistoryEntry(
                id=item.id,
                status=item.status,
                finished_at=item.finished_at,
                duration_ms=item.duration_ms,
                files_scanned=item.files_scanned,
                total_findings=item.total_findings,
                severity_counts=_counts_from_stored(item),
                error_message=item.error_message,
            )
            for item in scans
        ],
    )
