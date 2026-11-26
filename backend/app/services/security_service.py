"""Step 14: Semgrep security scanning.

Separate from the six repository-health checks on the Risk page. Those are
deterministic rules about project hygiene; this runs a real static analyser
over the code and reports what it flags.

Two things this module is careful about:

1. **Nothing here is a confirmed vulnerability.** Semgrep Community Edition
   analyses one file at a time - it cannot follow a value across module
   boundaries - so it both misses real issues and flags safe code. A scan of
   this very project produced exactly one finding, and that finding was a
   false positive: a log message containing the word "Token". Every label in
   this module says "potential" for that reason.

2. **An empty result is not a clean bill of health.** Semgrep defaults to
   scanning only files tracked by git, and our clones have `.git` deleted
   after cloning. Without `--no-git-ignore` it reports "Nothing to scan" and
   zero findings, which is indistinguishable from a secure repository. The
   scanned-file count is recorded and surfaced so that case is visible.
"""

from __future__ import annotations

import json
import logging
import shutil
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path

from app.config import get_settings
from app.core.exceptions import RepoSenseError

logger = logging.getLogger(__name__)


class SemgrepNotInstalledError(RepoSenseError):
    error_code = "semgrep_not_installed"
    status_code = 503


class SemgrepScanError(RepoSenseError):
    error_code = "semgrep_scan_failed"
    status_code = 502


class SemgrepTimeoutError(RepoSenseError):
    error_code = "semgrep_timeout"
    status_code = 504


# ----------------------------------------------------------------------
# Categories
# ----------------------------------------------------------------------
# The five the feature reports on, plus a sixth honest bucket. Semgrep's rules
# cover more ground than these five (logging failures, insecure design,
# deserialisation), and silently dropping those findings would hide real
# results. They land in OTHER instead.
INJECTION = "Injection"
AUTHENTICATION = "Authentication"
ACCESS_CONTROL = "Access Control"
MISCONFIGURATION = "Security Misconfiguration"
DATA_EXPOSURE = "Sensitive Data Exposure"
OTHER = "Other"

CATEGORIES: tuple[str, ...] = (
    INJECTION,
    AUTHENTICATION,
    ACCESS_CONTROL,
    MISCONFIGURATION,
    DATA_EXPOSURE,
    OTHER,
)

# Primary signal: Semgrep's own `metadata.vulnerability_class`. It is the most
# precise field the rules carry - "Command Injection" rather than a broad OWASP
# bucket - so it is consulted before anything else.
VULNERABILITY_CLASS_MAP: dict[str, str] = {
    "command injection": INJECTION,
    "sql injection": INJECTION,
    "code injection": INJECTION,
    "cross-site scripting (xss)": INJECTION,
    "xss": INJECTION,
    "path traversal": INJECTION,
    "xmle": INJECTION,
    "xml injection": INJECTION,
    "ldap injection": INJECTION,
    "improper authentication": AUTHENTICATION,
    "insufficient authentication": AUTHENTICATION,
    "improper access control": ACCESS_CONTROL,
    "improper authorization": ACCESS_CONTROL,
    "insecure direct object reference (idor)": ACCESS_CONTROL,
    "cryptographic issues": DATA_EXPOSURE,
    "mishandled sensitive information": DATA_EXPOSURE,
    "insecure storage of sensitive information": DATA_EXPOSURE,
    "secrets": DATA_EXPOSURE,
    "denial-of-service (dos)": MISCONFIGURATION,
    "insecure deserialization": MISCONFIGURATION,
    "improper validation": MISCONFIGURATION,
    "other": OTHER,
}

# Fallback: the OWASP Top Ten tag. Rules carry several years at once
# ("A03:2017", "A02:2021", "A04:2025"), so only the LETTER+NUMBER is matched
# and the newest edition present wins by virtue of this being a plain lookup.
OWASP_MAP: dict[str, str] = {
    "a01:2021": ACCESS_CONTROL,
    "a02:2021": DATA_EXPOSURE,  # Cryptographic Failures
    "a03:2021": INJECTION,
    "a04:2021": MISCONFIGURATION,  # Insecure Design
    "a05:2021": MISCONFIGURATION,
    "a06:2021": MISCONFIGURATION,  # Vulnerable Components
    "a07:2021": AUTHENTICATION,
    "a08:2021": MISCONFIGURATION,  # Software and Data Integrity
    "a09:2021": DATA_EXPOSURE,  # Logging failures leak data
    "a10:2021": MISCONFIGURATION,  # SSRF
}

# Checked BEFORE vulnerability_class. A rule whose id starts with one of these
# is about a configuration file, whatever its tag says: Semgrep's Dockerfile
# "missing USER" rule declares vulnerability_class "Improper Authorization",
# which would file "your container runs as root" under Access Control instead
# of Security Misconfiguration.
CONFIG_RULE_PREFIXES: tuple[str, ...] = (
    "dockerfile.",
    "yaml.docker-compose.",
    "terraform.",
    "kubernetes.",
    "generic.nginx.",
    "yaml.github-actions.",
    "bash.curl.",
)

# Last resort: words in the rule id. Only used when a rule carries no
# vulnerability_class and no OWASP tag at all.
RULE_ID_KEYWORDS: tuple[tuple[str, str], ...] = (
    ("sqli", INJECTION),
    ("sql-injection", INJECTION),
    ("injection", INJECTION),
    ("xss", INJECTION),
    ("eval", INJECTION),
    ("child-process", INJECTION),
    ("tainted", INJECTION),
    ("jwt", AUTHENTICATION),
    ("auth", AUTHENTICATION),
    ("password", AUTHENTICATION),
    ("session", AUTHENTICATION),
    ("permission", ACCESS_CONTROL),
    ("authz", ACCESS_CONTROL),
    ("access-control", ACCESS_CONTROL),
    ("cors", MISCONFIGURATION),
    ("dockerfile", MISCONFIGURATION),
    ("tls", MISCONFIGURATION),
    ("ssl", MISCONFIGURATION),
    ("cert", MISCONFIGURATION),
    ("debug", MISCONFIGURATION),
    ("cookie", MISCONFIGURATION),
    ("secret", DATA_EXPOSURE),
    ("token", DATA_EXPOSURE),
    ("crypto", DATA_EXPOSURE),
    ("hash", DATA_EXPOSURE),
    ("logger", DATA_EXPOSURE),
    ("logging", DATA_EXPOSURE),
)

# Semgrep severities are ERROR / WARNING / INFO. Mapped to words the UI can
# colour, rather than passing Semgrep's vocabulary through to the page.
SEVERITY_MAP: dict[str, str] = {
    "ERROR": "high",
    "WARNING": "medium",
    "INFO": "low",
}
SEVERITY_ORDER: dict[str, int] = {"high": 0, "medium": 1, "low": 2}


def _as_list(value: object) -> list[str]:
    """Metadata fields are sometimes a string, sometimes a list."""
    if value is None:
        return []
    if isinstance(value, str):
        return [value]
    if isinstance(value, (list, tuple)):
        return [str(item) for item in value]
    return [str(value)]


def categorise(check_id: str, metadata: dict) -> str:
    """Map one Semgrep rule onto one of the six categories.

    Order matters: vulnerability_class is specific, OWASP is broad, and the
    rule id is a guess. Falling through all three lands in OTHER rather than
    being forced into one of the five, because a wrong category is worse than
    an honest "uncategorised".
    """
    lowered_id = check_id.lower()
    if lowered_id.startswith(CONFIG_RULE_PREFIXES):
        return MISCONFIGURATION

    for raw in _as_list(metadata.get("vulnerability_class")):
        mapped = VULNERABILITY_CLASS_MAP.get(raw.strip().lower())
        if mapped:
            return mapped

    for raw in _as_list(metadata.get("owasp")):
        # "A03:2021 - Injection" -> "a03:2021"
        token = raw.strip().lower().split(" ")[0].rstrip("-").strip()
        mapped = OWASP_MAP.get(token)
        if mapped:
            return mapped

    for keyword, category in RULE_ID_KEYWORDS:
        if keyword in lowered_id:
            return category

    return OTHER


def _clean_fix(value: object) -> str:
    """Semgrep's `fix` is usually replacement code, but not always a string.

    Some rules emit a bare `true`, which is not a suggestion at all. Coercing
    blindly would put the word "True" in front of the user as advice.
    """
    if value is None or isinstance(value, bool):
        return ""
    text = str(value).strip()
    return "" if text.lower() in {"true", "false", "none"} else text


def _relative_path(raw: str, repo_root: Path) -> str:
    """Semgrep echoes the path it was given, including Windows separators."""
    normalised = raw.replace("\\", "/")
    root = str(repo_root).replace("\\", "/").rstrip("/")
    if normalised.startswith(root):
        normalised = normalised[len(root) :]
    return normalised.lstrip("/")


@dataclass
class SecurityFinding:
    check_id: str
    category: str
    severity: str
    file_path: str
    start_line: int
    end_line: int
    message: str
    recommendation: str
    cwe: str
    owasp: str
    confidence: str
    fingerprint: str
    code_snippet: str

    def as_dict(self) -> dict:
        return dict(vars(self))


@dataclass
class SecurityScan:
    """One scan: the findings plus everything needed to judge them."""

    findings: list[SecurityFinding] = field(default_factory=list)
    files_scanned: int = 0
    rules_matched: int = 0
    duration_ms: float = 0.0
    semgrep_version: str = ""
    configs: str = ""
    partial_errors: list[str] = field(default_factory=list)

    @property
    def severity_counts(self) -> dict[str, int]:
        counts = {"high": 0, "medium": 0, "low": 0}
        for finding in self.findings:
            counts[finding.severity] = counts.get(finding.severity, 0) + 1
        return counts

    @property
    def category_counts(self) -> dict[str, int]:
        counts = {name: 0 for name in CATEGORIES}
        for finding in self.findings:
            counts[finding.category] = counts.get(finding.category, 0) + 1
        return counts


# ----------------------------------------------------------------------
# Parsing
# ----------------------------------------------------------------------


def _describe_error(error: object, repo_root: Path) -> str:
    """One readable line per Semgrep error.

    `error["type"]` is a LIST - ["PartialParsing", [ ...locations... ]] - so
    str() on it dumps a Python repr of the whole location tree into the UI.
    """
    if not isinstance(error, dict):
        return str(error)[:200]

    raw_type = error.get("type")
    if isinstance(raw_type, (list, tuple)) and raw_type:
        name = str(raw_type[0])
    elif raw_type:
        name = str(raw_type)
    else:
        name = "error"

    path = error.get("path")
    if not path:
        # PartialParsing carries its path inside the nested location list.
        nested = raw_type[1] if isinstance(raw_type, (list, tuple)) and len(raw_type) > 1 else None
        if isinstance(nested, (list, tuple)) and nested and isinstance(nested[0], dict):
            path = nested[0].get("path")

    if path:
        return f"{name}: {_relative_path(str(path), repo_root)}"[:200]
    return name[:200]


def parse_semgrep_output(payload: dict, repo_root: Path) -> SecurityScan:
    """Turn Semgrep's JSON into findings. Pure - no subprocess, no disk."""
    scan = SecurityScan()

    paths = payload.get("paths") or {}
    scanned = paths.get("scanned")
    scan.files_scanned = len(scanned) if isinstance(scanned, list) else 0
    scan.semgrep_version = str(payload.get("version") or "")

    # A rule that crashed on one file still produced results for the others,
    # so these are reported alongside the findings rather than as a failure.
    for error in payload.get("errors") or []:
        scan.partial_errors.append(_describe_error(error, repo_root))

    rule_ids: set[str] = set()
    seen: set[str] = set()

    for result in payload.get("results") or []:
        if not isinstance(result, dict):
            continue
        extra = result.get("extra") or {}
        metadata = extra.get("metadata") or {}
        check_id = str(result.get("check_id") or "unknown")
        rule_ids.add(check_id)

        file_path = _relative_path(str(result.get("path") or ""), repo_root)
        start_line = int((result.get("start") or {}).get("line") or 0)
        end_line = int((result.get("end") or {}).get("line") or start_line)

        # Semgrep's own fingerprint is NOT usable: Community Edition returns
        # the literal string "requires login" for every finding, so trusting it
        # collapsed five distinct findings into one. Build our own.
        semgrep_fingerprint = str(extra.get("fingerprint") or "")
        if semgrep_fingerprint and " " not in semgrep_fingerprint:
            fingerprint = semgrep_fingerprint
        else:
            column = (result.get("start") or {}).get("col") or 0
            fingerprint = f"{check_id}:{file_path}:{start_line}:{column}"
        if fingerprint in seen:
            continue
        seen.add(fingerprint)

        severity = SEVERITY_MAP.get(str(extra.get("severity") or "").upper(), "low")

        scan.findings.append(
            SecurityFinding(
                check_id=check_id,
                category=categorise(check_id, metadata),
                severity=severity,
                file_path=file_path,
                start_line=start_line,
                end_line=end_line,
                message=str(extra.get("message") or "").strip(),
                recommendation=_clean_fix(extra.get("fix")),
                cwe="; ".join(_as_list(metadata.get("cwe")))[:400],
                owasp="; ".join(_as_list(metadata.get("owasp")))[:400],
                confidence=str(metadata.get("confidence") or "").lower(),
                fingerprint=fingerprint,
                # Trimmed: a finding on a long line should not carry the whole
                # minified file into the database.
                code_snippet=str(extra.get("lines") or "").strip()[:500],
            )
        )

    scan.rules_matched = len(rule_ids)
    scan.findings.sort(
        key=lambda f: (
            SEVERITY_ORDER.get(f.severity, 9),
            f.category,
            f.file_path,
            f.start_line,
        )
    )
    return scan


# ----------------------------------------------------------------------
# Running
# ----------------------------------------------------------------------


def find_semgrep() -> str | None:
    """Locate the semgrep executable, preferring the project's own copy."""
    settings = get_settings()
    if settings.semgrep_path:
        candidate = Path(settings.semgrep_path)
        return str(candidate) if candidate.is_file() else None

    backend_dir = Path(__file__).resolve().parents[2]
    for relative in (
        ".venv-semgrep/Scripts/semgrep.exe",  # Windows
        ".venv-semgrep/bin/semgrep",  # macOS / Linux
    ):
        candidate = backend_dir / relative
        if candidate.is_file():
            return str(candidate)

    return shutil.which("semgrep")


#: Cached answer from `semgrep --version`.
#:
#: Probing costs 7-10 seconds, because the executable is a Python entry point
#: and the interpreter has to start and import Semgrep before it can print its
#: own version. The Risk Analysis page asks on every visit, so that cost was
#: being paid on every navigation to it. The installed version cannot change
#: while this process is running, so it is worth asking exactly once.
_SEMGREP_STATUS: dict[str, object] | None = None


def semgrep_status(*, refresh: bool = False) -> dict[str, object]:
    """Whether a scan could run right now - for /health and the UI."""
    global _SEMGREP_STATUS
    if _SEMGREP_STATUS is not None and not refresh:
        return _SEMGREP_STATUS

    status = _probe_semgrep()
    # Only a success is remembered. A "not installed" answer must stay cheap to
    # re-ask, so that installing Semgrep while the server runs is picked up on
    # the next request instead of needing a restart - and it is cheap, because
    # a missing executable is a file-existence check with no subprocess.
    if status.get("installed"):
        _SEMGREP_STATUS = status
    return status


def _probe_semgrep() -> dict[str, object]:
    path = find_semgrep()
    if not path:
        return {"installed": False, "path": "", "version": ""}

    try:
        completed = subprocess.run(
            [path, "--version"],
            capture_output=True,
            text=True,
            timeout=60,
            encoding="utf-8",
            errors="replace",
        )
        version = (completed.stdout or "").strip().splitlines()
        return {
            "installed": True,
            "path": path,
            "version": version[-1] if version else "",
        }
    except (OSError, subprocess.SubprocessError) as exc:
        logger.warning("semgrep --version failed: %s", exc)
        return {"installed": False, "path": path, "version": ""}


def run_semgrep(repo_root: Path) -> SecurityScan:
    """Scan one repository. Blocking - call it from a threadpool."""
    settings = get_settings()
    executable = find_semgrep()

    if not executable:
        raise SemgrepNotInstalledError(
            "Semgrep is not installed, so no security scan can run.",
            detail=(
                "Install it into its own environment (it conflicts with the "
                "backend's FastAPI pins):\n"
                "  python -m venv backend/.venv-semgrep\n"
                "  backend/.venv-semgrep/Scripts/python.exe -m pip install semgrep"
            ),
        )

    if not repo_root.exists():
        raise SemgrepScanError(
            "The local copy of this repository is gone.",
            detail="Re-run POST /api/repository/analyze.",
        )

    configs = [c.strip() for c in settings.semgrep_configs.split(",") if c.strip()]
    command = [executable, "scan", "--json", "--metrics=off", "--quiet"]
    for config in configs:
        command += [f"--config={config}"]
    if settings.semgrep_no_git_ignore:
        command.append("--no-git-ignore")
    command.append(str(repo_root))

    logger.info("Running semgrep on %s with %s", repo_root, configs)
    started = time.perf_counter()

    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            timeout=settings.semgrep_timeout_seconds,
            encoding="utf-8",
            errors="replace",
            # Semgrep on Windows needs UTF-8 mode or it dies decoding source
            # files that contain anything outside cp1252.
            env={**_base_env(), "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"},
        )
    except subprocess.TimeoutExpired as exc:
        raise SemgrepTimeoutError(
            f"The scan took longer than {settings.semgrep_timeout_seconds}s and was stopped.",
            detail="Raise SEMGREP_TIMEOUT_SECONDS, or scan a smaller repository.",
        ) from exc
    except OSError as exc:
        raise SemgrepScanError("Could not start Semgrep.", detail=str(exc)) from exc

    duration_ms = (time.perf_counter() - started) * 1000

    # Exit 1 means "findings were reported", which is a success for us. Any
    # other non-zero code is a real failure.
    if completed.returncode not in (0, 1):
        stderr = (completed.stderr or "").strip()
        raise SemgrepScanError(
            f"Semgrep exited with code {completed.returncode}.",
            detail=stderr[-500:] or "No error output.",
        )

    try:
        payload = json.loads(completed.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise SemgrepScanError(
            "Semgrep produced output that could not be parsed as JSON.",
            detail=(completed.stderr or completed.stdout or "")[-500:],
        ) from exc

    scan = parse_semgrep_output(payload, repo_root)
    scan.duration_ms = round(duration_ms, 1)
    scan.configs = ",".join(configs)

    logger.info(
        "Semgrep finished: %d findings across %d files in %.1fs",
        len(scan.findings),
        scan.files_scanned,
        duration_ms / 1000,
    )
    return scan


def _base_env() -> dict[str, str]:
    import os

    return dict(os.environ)
