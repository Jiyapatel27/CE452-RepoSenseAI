"""Phase 5 check: README evidence gathering, with no LLM call.

Everything the prompt is built from is deterministic - files read off disk - so
it can be tested exactly. Only `generate_readme` itself needs Groq, and that is
covered by check_step13_live.py.

Run from backend/:  .\\.venv\\Scripts\\python.exe check_step13.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import json
import tempfile
from dataclasses import dataclass
from pathlib import Path

from app.services.readme_service import (
    _build_tree,
    _collect_entry_points,
    _collect_env_vars,
    _collect_manifests,
    _find_existing_readme,
    _render_prompt,
    _strip_outer_fence,
    gather_evidence,
)
from app.services.repository_store import RepositoryRecord

# These fixtures and the model's output contain characters the Windows console
# cannot encode in cp1252; without this the report dies mid-run.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

FAILURES: list[str] = []


def ok(label: str, condition: bool, note: str = "") -> None:
    print(f"{'PASS ' if condition else 'FAIL '} {label}{f': {note}' if note else ''}")
    if not condition:
        FAILURES.append(label)


@dataclass
class FakeFile:
    """Stands in for DiscoveredFile - same attributes the service reads."""

    file_path: str
    file_name: str
    language: str
    size_bytes: int


def make_file(path: str, language: str = "typescript", size: int = 100) -> FakeFile:
    return FakeFile(path, path.split("/")[-1], language, size)


def build_repo(root: Path) -> list[FakeFile]:
    """Write a small but realistic repository to disk.

    Deliberately a client/server split with a padded package.json: both are
    cases that silently produced wrong evidence before.
    """
    for folder in ("app", "components", "src/lib", "server", "node_modules/junk"):
        (root / folder).mkdir(parents=True, exist_ok=True)

    (root / "package.json").write_text(
        json.dumps(
            {
                "name": "demo-app",
                "version": "1.0.0",
                "description": "A demo",
                "scripts": {"dev": "next dev", "build": "next build"},
                "dependencies": {"next": "^16.0.0", "react": "^19.0.0"},
                "devDependencies": {"typescript": "^5.0.0"},
                # Padding: pushes the file past MAX_MANIFEST_CHARS, which used
                # to truncate it into invalid JSON before condensing.
                "readme": "x" * 5000,
            }
        ),
        encoding="utf-8",
    )
    (root / "requirements.txt").write_text("fastapi==0.1\nuvicorn\n", encoding="utf-8")
    (root / "README.md").write_text("# Demo\n\nShort existing readme.\n", encoding="utf-8")
    (root / ".env.example").write_text(
        "# comment line\n"
        "GROQ_API_KEY=sk-super-secret-value-12345\n"
        "export DATABASE_URL=postgres://user:pw@host/db\n"
        "EMPTY_LINE_FOLLOWS=\n"
        "\n"
        "not-an-assignment\n",
        encoding="utf-8",
    )

    # One level down: the shape a root-only search used to miss entirely.
    (root / "server" / "package.json").write_text(
        json.dumps({"name": "demo-server", "scripts": {"start": "node app.js"}}),
        encoding="utf-8",
    )
    (root / "server" / ".env.example").write_text(
        "MONGO_URI=mongodb+srv://real:secret@cluster/db\nPORT=5000\n",
        encoding="utf-8",
    )
    # Must never be read, or the prompt drowns in dependency manifests.
    (root / "node_modules" / "junk" / "package.json").write_text(
        json.dumps({"name": "junk"}), encoding="utf-8"
    )

    (root / "app" / "page.tsx").write_text(
        "export default function Page() { return <main>hi</main>; }\n", encoding="utf-8"
    )
    (root / "app" / "layout.tsx").write_text(
        "export default function L() {}\n", encoding="utf-8"
    )
    (root / "components" / "Widget.tsx").write_text("// widget\n" * 50, encoding="utf-8")
    (root / "src" / "lib" / "util.ts").write_text("export const x = 1;\n", encoding="utf-8")

    return [
        make_file("package.json", "json", 400),
        make_file("README.md", "markdown", 40),
        make_file("app/page.tsx", size=60),
        make_file("app/layout.tsx", size=30),
        make_file("components/Widget.tsx", size=500),
        make_file("src/lib/util.ts", size=20),
    ]


def main() -> int:
    print("=" * 62)
    print("Phase 5: README evidence (no LLM call)")
    print("=" * 62)

    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        files = build_repo(root)

        # ---------------------------------------------------- env variables
        env_files = _collect_env_vars(root)
        print(f"\n  env files: {json.dumps(env_files)}")
        root_env = env_files.get(".env.example", [])
        all_names = [name for names in env_files.values() for name in names]

        ok(
            "root env example yields variable names",
            root_env == ["GROQ_API_KEY", "DATABASE_URL", "EMPTY_LINE_FOLLOWS"],
            str(root_env),
        )
        ok(
            "a subdirectory env example is found too",
            env_files.get("server/.env.example") == ["MONGO_URI", "PORT"],
            str(env_files.get("server/.env.example")),
        )
        ok(
            "env VALUES never leave the file",
            not any(
                fragment in name
                for name in all_names
                for fragment in ("sk-super-secret", "postgres://", "mongodb+srv")
            ),
            "only left-hand sides kept",
        )
        # `FOO=` declares a variable the project needs but ships no default
        # for. That is exactly what a README's environment section should list,
        # so it is kept rather than skipped.
        ok("a key with no example value is still listed", "EMPTY_LINE_FOLLOWS" in root_env)
        ok("comments and non-assignments are skipped", "#" not in "".join(all_names))
        ok("'not-an-assignment' is skipped", "not-an-assignment" not in all_names)

        # ------------------------------------------------------- manifests
        manifests = _collect_manifests(root)
        print(f"  manifests: {sorted(manifests)}")
        ok("package.json is read", "package.json" in manifests)
        ok(
            "requirements.txt is read despite not being an indexed extension",
            "requirements.txt" in manifests,
        )
        ok("absent manifests are absent", "Cargo.toml" not in manifests)
        ok(
            "a subdirectory manifest is found and kept distinct",
            "server/package.json" in manifests,
            str(sorted(manifests)),
        )
        ok(
            "node_modules is never searched",
            not any("node_modules" in key for key in manifests),
            str(sorted(manifests)),
        )
        ok(
            "package.json is condensed, not dumped whole",
            len(manifests["package.json"]) < 1000,
            f"{len(manifests['package.json'])} chars",
        )
        condensed = json.loads(manifests["package.json"])
        ok(
            "condensed package.json keeps scripts",
            condensed.get("scripts", {}).get("dev") == "next dev",
        )
        ok(
            "condensed package.json keeps dependency NAMES only",
            condensed.get("dependencies") == ["next", "react"],
            str(condensed.get("dependencies")),
        )
        ok("condensed package.json drops the noise field", "readme" not in condensed)
        ok(
            "a package.json larger than the manifest cap still parses",
            condensed.get("name") == "demo-app",
            "condensed from a 5KB-padded file",
        )

        # -------------------------------------------------------- the tree
        tree, directories = _build_tree(files)
        print(f"  directories: {directories}")
        print(f"  tree: {tree}")
        ok("directory count is reported", directories == 3, f"{directories}, want 3")
        ok(
            "tree names the directories with counts",
            any(line.startswith("app/ - 2 file") for line in tree),
            str(tree),
        )
        ok("tree lists root files", "package.json" in tree)
        ok("deep paths collapse to two levels", any("src/lib/" in line for line in tree))

        # ----------------------------------------------------- entry points
        entries = _collect_entry_points(root, files)
        print(f"  entry points: {sorted(entries)}")
        ok("Next.js page.tsx counts as an entry point", "app/page.tsx" in entries)
        ok("entry point content is read", "return <main>" in entries.get("app/page.tsx", ""))
        ok(
            "markdown and json are never entry points",
            not any(path.endswith((".md", ".json")) for path in entries),
        )

        odd = [
            make_file("components/Widget.tsx", size=500),
            make_file("src/lib/util.ts", size=20),
        ]
        ok(
            "falls back to the largest source file when nothing matches by name",
            "components/Widget.tsx" in _collect_entry_points(root, odd),
        )

        # -------------------------------------------------- existing README
        existing, existing_path = _find_existing_readme(root, files)
        ok("existing README is found", existing_path == "README.md", existing_path)
        ok("existing README content is read", "Short existing readme" in existing)
        ok(
            "no README reports empty, not an error",
            _find_existing_readme(root, [make_file("app/page.tsx")]) == ("", ""),
        )

        # ----------------------------------------------- full evidence pass
        record = RepositoryRecord(
            repository_id="demo__app",
            repository="app",
            owner="demo",
            branch="main",
            html_url="https://github.com/demo/app",
            local_path=str(root),
            status="ready",
            total_files_scanned=len(files),
            files=files,
            skipped_files={},
            language_counts={"typescript": 4, "json": 1, "markdown": 1},
            truncated=False,
        )
        summary = gather_evidence(record).summary()
        print(f"\n  summary: {json.dumps(summary, indent=2)}")

        ok("summary reports the directory count", summary["directories"] == 3)
        ok("summary reports total files", summary["total_files"] == len(files))
        ok("summary lists manifests", "package.json" in summary["manifests"])
        ok("summary names the existing README", summary["existing_readme_path"] == "README.md")
        ok(
            "summary carries env var NAMES from every file, deduped and sorted",
            summary["env_vars"]
            == ["DATABASE_URL", "EMPTY_LINE_FOLLOWS", "GROQ_API_KEY", "MONGO_URI", "PORT"],
            str(summary["env_vars"]),
        )
        ok(
            "summary names both env files",
            sorted(summary["env_files"]) == [".env.example", "server/.env.example"],
            str(summary["env_files"]),
        )

        # The prompt is the one place a leaked value would surface.
        prompt = _render_prompt(gather_evidence(record))
        ok(
            "the rendered prompt contains no secret values",
            not any(
                fragment in prompt
                for fragment in (
                    "sk-super-secret-value-12345",
                    "postgres://user:pw",
                    "mongodb+srv://real:secret",
                )
            ),
            f"{len(prompt)} chars",
        )
        ok("the rendered prompt does contain the variable names", "GROQ_API_KEY" in prompt)
        ok(
            "the rendered prompt separates the two env files",
            prompt.count("## Environment variables from") == 2,
            f"{prompt.count('## Environment variables from')} sections",
        )
        ok("the rendered prompt includes the directory outline", "app/ - 2 file" in prompt)
        ok("the rendered prompt includes the existing README", "Short existing readme" in prompt)

        # --------------------------------------------- an unreadable clone
        empty_record = RepositoryRecord(
            repository_id="demo__empty",
            repository="empty",
            owner="demo",
            branch=None,
            html_url="https://github.com/demo/empty",
            local_path=str(root),
            status="ready",
            total_files_scanned=0,
            files=[],
            skipped_files={},
            language_counts={},
            truncated=False,
        )
        try:
            gather_evidence(empty_record)
            ok("a repository with no files is refused, not described", False, "no error")
        except Exception as exc:  # noqa: BLE001 - any refusal is the point
            ok(
                "a repository with no files is refused, not described",
                "no files were found" in str(exc).lower(),
                type(exc).__name__,
            )

    # ------------------------------------------------------- fence stripping
    print()
    ok(
        "a fence wrapping the whole document is removed",
        _strip_outer_fence("```markdown\n# Title\n\ntext\n```") == "# Title\n\ntext",
    )
    ok("a bare ``` wrapper is removed", _strip_outer_fence("```\n# Title\n```") == "# Title")
    inner = "# Title\n\n```bash\nnpm install\n```\n\nDone."
    ok("an inner code sample is left alone", _strip_outer_fence(inner) == inner)
    ok(
        "a document merely ENDING in a fence is not unwrapped",
        _strip_outer_fence("# Title\n\n```bash\nnpm i\n```").startswith("# Title"),
    )
    ok("plain markdown passes through", _strip_outer_fence("  # Title  ") == "# Title")

    print("\n" + "=" * 62)
    if FAILURES:
        print(f"{len(FAILURES)} FAILED: {FAILURES}")
        return 1
    print("All Phase 5 evidence checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
