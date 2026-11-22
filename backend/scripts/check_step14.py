"""Step 14 check: Semgrep output parsing and category mapping.

No Semgrep run and no network - the parser is pure, so it is tested against
JSON captured from real scans plus synthetic cases for the categories a clean
repository never produces.

Run from the `backend/` folder:
    python scripts/check_step14.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from app.services.security_service import (  # noqa: E402
    ACCESS_CONTROL,
    AUTHENTICATION,
    CATEGORIES,
    DATA_EXPOSURE,
    INJECTION,
    MISCONFIGURATION,
    OTHER,
    _clean_fix,
    _describe_error,
    _relative_path,
    categorise,
    parse_semgrep_output,
)

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

FAILURES: list[str] = []
ROOT = Path("/repo")


def ok(label: str, condition: bool, note: str = "") -> None:
    print(f"{'PASS ' if condition else 'FAIL '} {label}{f': {note}' if note else ''}")
    if not condition:
        FAILURES.append(label)


def finding(check_id: str, **extra) -> dict:
    """A Semgrep result shaped exactly like the real JSON."""
    metadata = extra.pop("metadata", {})
    return {
        "check_id": check_id,
        "path": extra.pop("path", "/repo/app/x.py"),
        "start": {"line": extra.pop("line", 1), "col": extra.pop("col", 1)},
        "end": {"line": 1},
        "extra": {
            "message": extra.pop("message", "something"),
            "severity": extra.pop("severity", "WARNING"),
            "metadata": metadata,
            # Community Edition returns this literal string for every finding.
            "fingerprint": extra.pop("fingerprint", "requires login"),
            "lines": extra.pop("lines", "x = 1"),
            **extra,
        },
    }


def main() -> int:
    print("=" * 62)
    print("Step 14: Semgrep parsing and categorisation")
    print("=" * 62)

    # ------------------------------------------------- category mapping
    print("\n-- categories from vulnerability_class")
    cases = [
        ("Command Injection", INJECTION),
        ("SQL Injection", INJECTION),
        ("Cross-site Scripting (XSS)", INJECTION),
        ("Improper Authentication", AUTHENTICATION),
        ("Improper Access Control", ACCESS_CONTROL),
        ("Insecure Direct Object Reference (IDOR)", ACCESS_CONTROL),
        ("Cryptographic Issues", DATA_EXPOSURE),
        ("Mishandled Sensitive Information", DATA_EXPOSURE),
    ]
    for raw, expected in cases:
        got = categorise("some.rule", {"vulnerability_class": [raw]})
        ok(f"'{raw}' -> {expected}", got == expected, got)

    print("\n-- categories from OWASP when no vulnerability_class")
    owasp_cases = [
        ("A01:2021 - Broken Access Control", ACCESS_CONTROL),
        ("A02:2021 - Cryptographic Failures", DATA_EXPOSURE),
        ("A03:2021 - Injection", INJECTION),
        ("A05:2021 - Security Misconfiguration", MISCONFIGURATION),
        ("A07:2021 - Identification and Authentication Failures", AUTHENTICATION),
        ("A09:2021 - Security Logging and Monitoring Failures", DATA_EXPOSURE),
    ]
    for raw, expected in owasp_cases:
        got = categorise("some.rule", {"owasp": [raw]})
        ok(f"'{raw[:22]}' -> {expected}", got == expected, got)

    print("\n-- rule technology outranks a misleading tag")
    # Real case: Semgrep's Dockerfile "missing USER" rule declares
    # vulnerability_class "Improper Authorization", which would file "runs as
    # root" under Access Control.
    got = categorise(
        "dockerfile.security.missing-user.missing-user",
        {
            "vulnerability_class": ["Improper Authorization"],
            "owasp": ["A04:2021 - Insecure Design"],
        },
    )
    ok("Dockerfile rule -> Security Misconfiguration", got == MISCONFIGURATION, got)
    ok(
        "terraform rule -> Security Misconfiguration",
        categorise("terraform.aws.security.x", {"vulnerability_class": ["Other"]})
        == MISCONFIGURATION,
    )

    print("\n-- fallbacks")
    ok(
        "rule-id keyword is used when no metadata exists",
        categorise("javascript.express.security.cors-misconfig", {}) == MISCONFIGURATION,
    )
    ok(
        "an unmappable rule becomes Other, not a guessed category",
        categorise("some.unknown.rule", {}) == OTHER,
    )
    ok(
        "a string metadata field is handled like a list",
        categorise("r", {"vulnerability_class": "SQL Injection"}) == INJECTION,
    )
    ok("every category is one of the six", set(CATEGORIES) == {
        INJECTION, AUTHENTICATION, ACCESS_CONTROL, MISCONFIGURATION, DATA_EXPOSURE, OTHER
    })

    # ----------------------------------------------------- deduplication
    print("\n-- deduplication")
    payload = {
        "version": "1.186.0",
        "paths": {"scanned": ["/repo/a.py", "/repo/b.py"]},
        "results": [
            finding("rule.one", line=3),
            finding("rule.two", line=5),
            finding("rule.three", line=7),
        ],
        "errors": [],
    }
    scan = parse_semgrep_output(payload, ROOT)
    # All three carry fingerprint "requires login"; trusting it collapsed five
    # real findings into one during development.
    ok(
        "distinct findings survive Semgrep's shared 'requires login' fingerprint",
        len(scan.findings) == 3,
        f"{len(scan.findings)} of 3",
    )

    same = parse_semgrep_output(
        {"results": [finding("rule.one", line=3), finding("rule.one", line=3)]}, ROOT
    )
    ok("the same rule at the same line is reported once", len(same.findings) == 1)

    # ------------------------------------------------------ severity + counts
    print("\n-- severity and counts")
    payload = {
        "paths": {"scanned": ["/repo/a.py"]},
        "results": [
            finding("r.a", severity="ERROR", line=1, metadata={"vulnerability_class": ["SQL Injection"]}),
            finding("r.b", severity="WARNING", line=2, metadata={"vulnerability_class": ["Cryptographic Issues"]}),
            finding("r.c", severity="INFO", line=3),
            finding("r.d", severity="SOMETHING_NEW", line=4),
        ],
    }
    scan = parse_semgrep_output(payload, ROOT)
    ok("ERROR -> high", scan.findings[0].severity == "high")
    ok("counts add up", sum(scan.severity_counts.values()) == 4, str(scan.severity_counts))
    ok(
        "an unknown severity degrades to low rather than crashing",
        scan.severity_counts["low"] == 2,
        str(scan.severity_counts),
    )
    ok(
        "high severity sorts first",
        scan.findings[0].severity == "high" and scan.findings[-1].severity == "low",
    )
    ok(
        "category counts cover every category",
        set(scan.category_counts) == set(CATEGORIES),
    )
    ok(
        "category counts sum to the finding count",
        sum(scan.category_counts.values()) == len(scan.findings),
    )
    ok("rules_matched counts distinct rules", scan.rules_matched == 4, str(scan.rules_matched))

    # ------------------------------------------------------------ paths
    print("\n-- paths and fields")
    scan = parse_semgrep_output(
        {"results": [{"check_id": "r", "path": "\\repo\\app\\auth.py",
                      "start": {"line": 9, "col": 2}, "end": {"line": 9},
                      "extra": {"severity": "ERROR", "metadata": {}}}]},
        Path("\\repo"),
    )
    ok(
        "a Windows path becomes a relative forward-slash path",
        scan.findings[0].file_path == "app/auth.py",
        scan.findings[0].file_path,
    )
    ok(
        "a path outside the repo root is left alone",
        _relative_path("/elsewhere/x.py", ROOT) == "elsewhere/x.py",
        _relative_path("/elsewhere/x.py", ROOT),
    )

    print("\n-- the `fix` field")
    ok("a real fix is kept", _clean_fix('verify=True') == "verify=True")
    ok("a boolean fix is dropped, not printed as advice", _clean_fix(True) == "")
    ok("the string 'True' is dropped too", _clean_fix("True") == "")
    ok("a missing fix is empty", _clean_fix(None) == "")

    print("\n-- errors")
    # Semgrep's `type` is a LIST; str() on it dumps a Python repr of the whole
    # location tree into the UI.
    described = _describe_error(
        {"type": ["PartialParsing", [{"path": "/repo/Dockerfile", "start": {"line": 1}}]]},
        ROOT,
    )
    ok("a PartialParsing error reads cleanly", described == "PartialParsing: Dockerfile", described)
    ok("no Python repr leaks into the message", "{" not in described and "[" not in described)
    ok("a plain error type still works", _describe_error({"type": "Timeout"}, ROOT) == "Timeout")

    # -------------------------------------------- an empty scan is not clean
    print("\n-- empty results")
    empty = parse_semgrep_output({"paths": {"scanned": []}, "results": []}, ROOT)
    ok("no findings reported", len(empty.findings) == 0)
    ok(
        "files_scanned is 0 so the UI can say nothing was analysed",
        empty.files_scanned == 0,
    )
    ok("malformed payload does not crash", parse_semgrep_output({}, ROOT).files_scanned == 0)
    ok(
        "a non-dict result is skipped",
        len(parse_semgrep_output({"results": ["junk", None]}, ROOT).findings) == 0,
    )

    print("\n" + "=" * 62)
    if FAILURES:
        print(f"{len(FAILURES)} FAILED: {FAILURES}")
        return 1
    print("All Step 14 parsing checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
