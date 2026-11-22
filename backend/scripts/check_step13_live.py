"""Phase 5 live check: generate a README for every analysed repository.

This one calls Groq, so it costs tokens and takes several seconds per repo.
The evidence gathering it depends on is tested without a network call in
check_step13.py.

What it asserts is groundedness, not prose quality: a README that invents a
licence or an `npm start` the project does not define is worse than no README,
because the reader has no way to tell.

Run from backend/:  .\\.venv\\Scripts\\python.exe check_step13_live.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import json
import re
import urllib.error
import urllib.request

# Model output contains en dashes and narrow no-break spaces; the
# Windows console defaults to cp1252 and raises on them mid-report.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

API = "http://localhost:8000"
FAILURES: list[str] = []


def ok(label: str, condition: bool, note: str = "") -> None:
    print(f"{'PASS ' if condition else 'FAIL '} {label}{f': {note}' if note else ''}")
    if not condition:
        FAILURES.append(label)


def get(path: str) -> dict:
    with urllib.request.urlopen(f"{API}{path}", timeout=30) as response:
        return json.load(response)


def post(path: str, payload: dict, timeout: int = 180) -> tuple[int, dict]:
    request = urllib.request.Request(
        f"{API}{path}",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, json.load(response)
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode() or "{}")


def main() -> int:
    print("=" * 62)
    print("Phase 5 live: README generation")
    print("=" * 62)

    health = get("/health")
    if not health["groq"]["configured"]:
        print("GROQ_API_KEY is not set - cannot run the live check.")
        return 1

    repos = get("/api/repository/status")["repositories"]
    print(f"\n{len(repos)} analysed repositories\n")

    generated = 0
    for repo in repos:
        rid = repo["repository_id"]
        print(f"--- {rid} ({repo['supported_files']} files)")

        status, body = post("/api/generate/readme", {"repository_id": rid})

        # A repository whose local clone is gone or empty cannot be described,
        # and the endpoint must say so rather than inventing one.
        #
        # `supported_files` is what the last analyze recorded, so it can still
        # read 31 for a repository whose directory has since disappeared (a
        # re-clone that failed authentication, say). HTTP 410 is therefore a
        # correct answer for any repository, not only one that reports zero.
        clone_gone = status == 410
        if repo["supported_files"] == 0 or clone_gone:
            ok(f"{rid}: unreadable clone is refused, not guessed at",
               status != 200, f"HTTP {status} {body.get('message', '')}")
            if clone_gone and repo["supported_files"] > 0:
                print(
                    f"      NOTE: this repository still reports "
                    f"{repo['supported_files']} files from its last analyze, but "
                    f"its local copy is gone. Re-import it to describe it again."
                )
            continue

        ok(f"{rid}: HTTP 200", status == 200, f"{status} {body.get('message', '')}")
        if status != 200:
            continue
        generated += 1

        markdown = body["markdown"]
        evidence = body["evidence"]
        print(
            f"      {len(markdown)} chars, {body['completion_tokens']} out, "
            f"{body['elapsed_ms']:.0f}ms, truncated={body['truncated']}"
        )

        # ---------------------------------------------------------- shape
        ok(f"{rid}: starts with a top-level title",
           markdown.lstrip().startswith("# "), markdown.lstrip()[:48])
        ok(f"{rid}: is not wrapped in a code fence",
           not markdown.lstrip().startswith("```"))
        ok(f"{rid}: has section headings", markdown.count("\n## ") >= 2,
           f"{markdown.count(chr(10) + '## ')} sections")
        ok(f"{rid}: is substantial", len(markdown) > 500, f"{len(markdown)} chars")
        ok(f"{rid}: completed, not truncated mid-document", not body["truncated"])

        # ------------------------------------------------------- no leakage
        # The prompt carries env var NAMES only, so no value can appear here.
        secretish = re.findall(
            r"(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16}|"
            r"AIza[0-9A-Za-z_-]{32,})",
            markdown,
        )
        ok(f"{rid}: no credential-shaped strings in the output",
           not secretish, str(secretish[:2]))

        # ---------------------------------------------------- groundedness
        # Token comparison, not substring: "calendar-app" is correctly titled
        # "Calendar App", and "node-express-realworld-example-app" becomes
        # "Node/Express/Prisma Example App". A literal match fails both.
        tokens = [t for t in re.split(r"[^a-z0-9]+", repo["repository"].lower()) if len(t) > 2]
        present = [t for t in tokens if t in markdown.lower()]
        ok(f"{rid}: names the repository",
           len(present) >= max(1, len(tokens) // 2),
           f"{present} of {tokens}")

        # It must not claim a licence: no LICENSE file ever reaches the service.
        licence_claim = re.search(
            r"^#+\s*licen[cs]e\s*$.{0,200}?\b(MIT|Apache|GPL|BSD|ISC)\b",
            markdown,
            re.IGNORECASE | re.MULTILINE | re.DOTALL,
        )
        ok(f"{rid}: does not invent a licence", licence_claim is None,
           licence_claim.group(0)[:60].replace("\n", " ") if licence_claim else "")

        # An existing README is evidence too - the model is told to keep what
        # it gets right. So "no manifest" only forbids invented commands when
        # there was also no README to inherit them from.
        had_readme = bool(evidence.get("existing_readme_path"))
        has_npm_manifest = any(k.endswith("package.json") for k in evidence["manifests"])

        if not has_npm_manifest and not had_readme:
            ok(f"{rid}: no npm commands invented from nothing",
               not re.search(r"\bnpm (install|run|start)\b", markdown),
               (re.search(r"\bnpm \w+", markdown) or [""])[0])

        if not evidence["env_vars"] and not had_readme:
            ok(f"{rid}: no environment section invented from nothing",
               not re.search(r"^#+\s*environment", markdown, re.IGNORECASE | re.MULTILINE))

        if evidence["env_vars"]:
            named = [v for v in evidence["env_vars"] if v in markdown]
            ok(f"{rid}: documents the env variables it was given",
               len(named) > 0, f"{len(named)}/{len(evidence['env_vars'])} named")

        # A monorepo's subdirectory manifests must reach the prompt at all.
        if len(evidence["manifests"]) > 1:
            print(f"      manifests seen: {evidence['manifests']}")

    # ------------------------------------------------------- error handling
    print("\n--- error handling")
    status, body = post("/api/generate/readme", {"repository_id": "nope__missing"})
    ok("unknown repository returns 404", status == 404, f"HTTP {status}")
    ok("unknown repository explains what to do",
       "analyze" in (body.get("detail") or "").lower(), body.get("detail", ""))

    status, _ = post("/api/generate/readme", {})
    ok("a missing repository_id is rejected", status == 422, f"HTTP {status}")

    print("\n" + "=" * 62)
    print(f"{generated} READMEs generated")
    if FAILURES:
        print(f"{len(FAILURES)} FAILED: {FAILURES}")
        return 1
    print("All Phase 5 live checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
