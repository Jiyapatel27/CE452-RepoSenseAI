"""Phase 5: generate a README for an analysed repository.

Deliberately NOT built on vector search. A README describes a project's shape -
its directories, its dependencies, the commands that run it - and that is
deterministic information read straight off disk. Embedding the question "write
a README" and retrieving the nearest chunks returns whatever code happens to be
semantically close to those words, which is close to arbitrary. The evidence
gathered here is exact, so the model's job is to write it up rather than to
guess what the project is.

Everything in the prompt is traceable to a file. `ReadmeEvidence.summary()`
reports what was found, so the UI can show the reader what the draft was based
on instead of asking them to trust it.
"""

from __future__ import annotations

import json
import logging
import time
from collections import Counter
from dataclasses import dataclass, field
from pathlib import Path

from app.core.file_filters import IGNORED_DIRECTORIES
from app.core.exceptions import RepositoryFilesMissingError
from app.services.llm_service import complete
from app.services.repository_store import RepositoryRecord

logger = logging.getLogger(__name__)

# Manifest files are read by exact name, straight from disk. They are NOT in
# SUPPORTED_EXTENSIONS - `requirements.txt` and `pyproject.toml` have no indexed
# extension - and widening that filter would change every file count the
# ingestion tests assert. Reading a fixed whitelist here changes nothing about
# what gets indexed; it only informs this prompt.
MANIFEST_FILES: tuple[str, ...] = (
    "package.json",
    "requirements.txt",
    "pyproject.toml",
    "setup.py",
    "go.mod",
    "Cargo.toml",
    "pom.xml",
    "build.gradle",
    "composer.json",
    "Gemfile",
    "Dockerfile",
    "docker-compose.yml",
    "docker-compose.yaml",
)

# Read separately: the values are stripped and only the variable NAMES are kept.
ENV_EXAMPLE_FILES: tuple[str, ...] = (".env.example", ".env.sample", ".env.template")

# Names that conventionally start a program. Matched on the stem so
# `main.py`, `index.js` and `server.ts` all qualify. `page`, `layout` and
# `route` are Next.js's file-based router, which is how an App Router project
# declares its screens - without them a Next.js repo looks like it has no
# entry point at all.
ENTRY_POINT_STEMS: frozenset[str] = frozenset(
    {
        "main",
        "index",
        "app",
        "server",
        "cli",
        "__main__",
        "manage",
        "run",
        "page",
        "layout",
        "route",
    }
)

MAX_MANIFEST_CHARS = 2_500
# package.json is read whole before being condensed. Truncating first produced
# invalid JSON, so the condenser's json.loads failed and the prompt received a
# raw, half-finished object instead of the clean summary - which happens to any
# package.json with a long dependency list.
MAX_RAW_PACKAGE_JSON_CHARS = 40_000
MAX_ENTRY_POINT_CHARS = 1_200
MAX_EXISTING_README_CHARS = 4_000
MAX_ENTRY_POINTS = 4
MAX_TREE_LINES = 40
# Root plus immediate subdirectories. Enough for a client/server split without
# turning this into a recursive walk of the whole repository.
MAX_SEARCH_DIRS = 12

# A reasoning model spends the token budget on reasoning before it writes a
# word, so the service default (1,600) truncates a README mid-section.
README_MAX_TOKENS = 6_000


@dataclass
class ReadmeEvidence:
    """Everything the prompt is built from, kept inspectable for the UI."""

    repository: str
    owner: str
    html_url: str
    branch: str | None
    total_files: int
    language_counts: dict[str, int]
    tree: list[str] = field(default_factory=list)
    directories: int = 0
    manifests: dict[str, str] = field(default_factory=dict)
    env_files: dict[str, list[str]] = field(default_factory=dict)
    entry_points: dict[str, str] = field(default_factory=dict)
    existing_readme: str = ""
    existing_readme_path: str = ""

    def summary(self) -> dict[str, object]:
        """What the draft was based on - shown to the reader, not the model."""
        return {
            "total_files": self.total_files,
            "languages": list(self.language_counts),
            "directories": self.directories,
            "manifests": list(self.manifests),
            # Flattened for the UI's badge; the prompt keeps them per file.
            "env_vars": sorted(
                {name for names in self.env_files.values() for name in names}
            ),
            "env_files": list(self.env_files),
            "entry_points": list(self.entry_points),
            "existing_readme_path": self.existing_readme_path,
            "existing_readme_chars": len(self.existing_readme),
        }


@dataclass
class ReadmeDraft:
    markdown: str
    model: str
    elapsed_ms: float
    truncated: bool
    prompt_tokens: int
    completion_tokens: int
    evidence: dict[str, object]


# ----------------------------------------------------------------- reading


def _read_text(path: Path, limit: int) -> str:
    """Read a file defensively. Anything unreadable is simply absent."""
    try:
        if not path.is_file():
            return ""
        raw = path.read_bytes()[: limit * 4]
        text = raw.decode("utf-8", errors="replace")
        return text[:limit].strip()
    except OSError as exc:
        logger.debug("Could not read %s: %s", path, exc)
        return ""


def _inside(root: Path, candidate: Path) -> bool:
    """Guard against a symlink pointing out of the repository."""
    try:
        return candidate.resolve().is_relative_to(root.resolve())
    except (OSError, ValueError):
        return False


def _search_dirs(root: Path) -> list[Path]:
    """The root plus its immediate subdirectories.

    A `client/` + `server/` split is the most common shape a student project
    takes, and in that layout the root holds no package.json and no .env
    example at all. Looking only at the root reported "no manifests" for a repo
    that has two, so the model never saw the install commands or the required
    environment variables.
    """
    dirs = [root]
    try:
        for child in sorted(root.iterdir()):
            if not child.is_dir() or child.name.startswith("."):
                continue
            if child.name in IGNORED_DIRECTORIES:
                continue
            dirs.append(child)
            if len(dirs) > MAX_SEARCH_DIRS:
                break
    except OSError as exc:
        logger.debug("Could not list %s: %s", root, exc)
    return dirs


def _manifest_text(path: Path, name: str) -> str:
    # package.json is mostly noise: dependency trees and metadata the reader
    # does not need. Keep the fields a README actually uses - but read it in
    # full first, or the condenser is handed broken JSON.
    if name == "package.json":
        raw = _read_text(path, MAX_RAW_PACKAGE_JSON_CHARS)
        return _condense_package_json(raw) or raw[:MAX_MANIFEST_CHARS]
    return _read_text(path, MAX_MANIFEST_CHARS)


def _collect_manifests(root: Path) -> dict[str, str]:
    """Manifests keyed by path relative to the repository root.

    The key keeps `client/package.json` distinct from `server/package.json`, so
    a README can give separate setup steps for each instead of merging them.
    """
    found: dict[str, str] = {}
    for directory in _search_dirs(root):
        for name in MANIFEST_FILES:
            path = directory / name
            if not _inside(root, path):
                continue
            text = _manifest_text(path, name)
            if text:
                key = path.relative_to(root).as_posix()
                found[key] = text
    return found


def _condense_package_json(text: str) -> str:
    try:
        data = json.loads(text)
    except (json.JSONDecodeError, TypeError):
        return ""
    if not isinstance(data, dict):
        return ""
    keep = {
        key: data[key]
        for key in ("name", "version", "description", "scripts", "engines", "type")
        if key in data
    }
    for key in ("dependencies", "devDependencies"):
        value = data.get(key)
        if isinstance(value, dict):
            # Names only: versions date instantly and say nothing useful.
            keep[key] = sorted(value)
    return json.dumps(keep, indent=2)[:MAX_MANIFEST_CHARS]


def _collect_env_vars(root: Path) -> dict[str, list[str]]:
    """Variable NAMES from .env example files - never the values.

    An example file is not supposed to hold live credentials, but it sometimes
    does. Only the left-hand side of each assignment is kept, so a real key
    cannot reach the prompt, the logs, or the generated README.

    Keyed by path, because `client/.env.example` and `server/.env.example`
    describe two different processes and a README should not merge them.
    """
    found: dict[str, list[str]] = {}
    for directory in _search_dirs(root):
        for name in ENV_EXAMPLE_FILES:
            path = directory / name
            if not _inside(root, path):
                continue
            names: list[str] = []
            for line in _read_text(path, MAX_MANIFEST_CHARS).splitlines():
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or "=" not in stripped:
                    continue
                key = stripped.split("=", 1)[0].strip().removeprefix("export ").strip()
                if key and key.replace("_", "").isalnum() and key not in names:
                    names.append(key)
            if names:
                found[path.relative_to(root).as_posix()] = names[:30]
    return found


def _build_tree(files: list, limit: int = MAX_TREE_LINES) -> tuple[list[str], int]:
    """A directory outline with file counts, plus how many directories exist.

    Returns the outline and the directory count rather than letting the caller
    re-derive the count from these strings: the lines are formatted for the
    prompt ("app/ - 2 files"), and parsing them back is the kind of thing that
    silently reports zero.

    A flat list of 400 paths would dominate the prompt and tell the model less
    than "src/components/ - 23 files" does.
    """
    dir_counts: Counter[str] = Counter()
    root_files: list[str] = []

    for file in files:
        parts = file.file_path.split("/")
        if len(parts) == 1:
            root_files.append(parts[0])
        else:
            dir_counts["/".join(parts[:2]) if len(parts) > 2 else parts[0]] += 1

    lines = [
        f"{name}/ - {count} file{'s' if count != 1 else ''}"
        for name, count in dir_counts.most_common(limit - min(len(root_files), 10))
    ]
    lines.extend(sorted(root_files)[:10])
    return lines[:limit], len(dir_counts)


def _collect_entry_points(root: Path, files: list) -> dict[str, str]:
    """The head of a few likely entry-point files.

    Shallow files win: `src/index.ts` describes the project, a file of the same
    name six directories down describes one corner of it.
    """
    code = [file for file in files if file.language not in {"markdown", "json"}]

    candidates = [
        file for file in code if Path(file.file_name).stem.lower() in ENTRY_POINT_STEMS
    ]
    candidates.sort(key=lambda f: (f.file_path.count("/"), -f.size_bytes))

    # Nothing matched by name: a library, or a framework whose conventions are
    # not in the list above. The largest source files are then the best
    # available description of what the project does - far better than sending
    # no code at all and letting the model infer a purpose from directory names.
    if not candidates:
        candidates = sorted(code, key=lambda f: -f.size_bytes)

    heads: dict[str, str] = {}
    for file in candidates[:MAX_ENTRY_POINTS]:
        path = root / file.file_path
        if not _inside(root, path):
            continue
        text = _read_text(path, MAX_ENTRY_POINT_CHARS)
        if text:
            heads[file.file_path] = text
    return heads


def _find_existing_readme(root: Path, files: list) -> tuple[str, str]:
    readmes = [
        file
        for file in files
        if file.file_name.lower() in {"readme.md", "readme"}
    ]
    if not readmes:
        return "", ""
    readmes.sort(key=lambda f: f.file_path.count("/"))
    chosen = readmes[0]
    path = root / chosen.file_path
    if not _inside(root, path):
        return "", ""
    return _read_text(path, MAX_EXISTING_README_CHARS), chosen.file_path


def gather_evidence(record: RepositoryRecord) -> ReadmeEvidence:
    """Read everything the prompt needs from the repository on disk."""
    root = record.repo_root
    if not root.exists():
        raise RepositoryFilesMissingError(
            "The local copy of this repository is gone.",
            detail="Re-run POST /api/repository/analyze.",
        )

    # An interrupted clone leaves the directory in place - often just a .git
    # folder - so `exists()` is true while there is nothing to read. Without
    # this the model is handed a name and an empty outline, and it writes a
    # confident README for a project it has never seen. Refusing is the only
    # honest answer.
    if not record.files:
        raise RepositoryFilesMissingError(
            "No files were found in the local copy of this repository.",
            detail=(
                "The clone is empty or incomplete, so there is nothing to "
                "describe. Re-run POST /api/repository/analyze."
            ),
        )

    existing, existing_path = _find_existing_readme(root, record.files)
    tree, directories = _build_tree(record.files)

    return ReadmeEvidence(
        repository=record.repository,
        owner=record.owner,
        html_url=record.html_url,
        branch=record.branch,
        total_files=record.supported_files,
        language_counts=record.language_counts,
        tree=tree,
        directories=directories,
        manifests=_collect_manifests(root),
        env_files=_collect_env_vars(root),
        entry_points=_collect_entry_points(root, record.files),
        existing_readme=existing,
        existing_readme_path=existing_path,
    )


# ----------------------------------------------------------------- prompting

SYSTEM_PROMPT = """You write README files for software repositories.

You are given real evidence gathered from one repository: its directory
outline, its dependency manifests, the first lines of its entry-point files,
and its existing README if it has one. Write a README for that project.

Rules, in order of importance:

1. Every statement must be supported by the evidence. Do not invent features,
   authors, licences, badges, screenshots, URLs, or benchmark numbers.
2. Install and run commands must come from the evidence. Use the scripts in
   package.json, the dependencies in requirements.txt, and so on. If no command
   can be derived, write what IS known and say the rest is not specified in the
   repository - do not guess `npm start`.
3. If an existing README is supplied, keep what it gets right and improve the
   rest. Do not discard accurate content just to restructure it.
4. Describe what the code does, not what it could do. No marketing language.
5. Where the evidence is genuinely silent on something a reader needs, say so
   in one short line rather than filling the gap with a plausible guess.

Structure the file with these sections, skipping any the evidence cannot
support:

- A top-level `#` title, then one paragraph saying what the project is
- `## Features` - concrete, drawn from the code and directories
- `## Tech stack` - languages and notable dependencies
- `## Project structure` - the main directories and what lives in them
- `## Getting started` - prerequisites, install, run
- `## Environment variables` - only if example variable names were supplied
- `## Scripts` - only if the manifest defines them

Output rules: reply with the Markdown file content and nothing else. No
preamble, no closing remarks, no explanation of your choices. Do NOT wrap the
whole document in a code fence - fenced blocks are for shell commands and code
samples inside the README."""


def _render_prompt(evidence: ReadmeEvidence) -> str:
    parts: list[str] = [
        "## Repository",
        f"Name: {evidence.repository}",
        f"Owner: {evidence.owner}",
        f"URL: {evidence.html_url}",
    ]
    if evidence.branch:
        parts.append(f"Default branch: {evidence.branch}")
    parts.append(f"Analysed files: {evidence.total_files}")

    if evidence.language_counts:
        breakdown = ", ".join(
            f"{language} ({count})"
            for language, count in evidence.language_counts.items()
        )
        parts += ["", "## Languages by file count", breakdown]

    if evidence.tree:
        parts += ["", "## Directory outline", *evidence.tree]

    for name, text in evidence.manifests.items():
        parts += ["", f"## Manifest: {name}", "```", text, "```"]

    for path, names in evidence.env_files.items():
        parts += [
            "",
            f"## Environment variables from {path} (values deliberately omitted)",
            ", ".join(names),
        ]

    for path, text in evidence.entry_points.items():
        parts += ["", f"## Entry point: {path} (first lines)", "```", text, "```"]

    if evidence.existing_readme:
        parts += [
            "",
            f"## Existing README at {evidence.existing_readme_path}",
            "Improve on this. Keep whatever it states correctly.",
            "```markdown",
            evidence.existing_readme,
            "```",
        ]
    else:
        parts += ["", "## Existing README", "None. This project has no README."]

    return "\n".join(parts)


def _strip_outer_fence(text: str) -> str:
    """Remove a fence wrapping the WHOLE document.

    Models wrap Markdown output in ```markdown despite being told not to. Left
    in place the downloaded file starts with a stray fence, and the preview
    renders the entire README as one code block.
    """
    stripped = text.strip()
    if not stripped.startswith("```"):
        return stripped

    lines = stripped.split("\n")
    if len(lines) < 2:
        return stripped
    # Only unwrap when the closing fence is the final line, i.e. the fence
    # really does span the document rather than opening a code sample.
    if lines[-1].strip().rstrip("`") == "" and lines[-1].strip().startswith("```"):
        return "\n".join(lines[1:-1]).strip()
    return stripped


def generate_readme(record: RepositoryRecord) -> ReadmeDraft:
    """Gather evidence, prompt Groq, and return the Markdown."""
    evidence = gather_evidence(record)
    user_prompt = _render_prompt(evidence)

    logger.info(
        "Generating README for %s: %d files, manifests=%s, entry points=%s, "
        "existing README=%s chars",  # env var NAMES are never logged
        record.repository_id,
        evidence.total_files,
        list(evidence.manifests) or "none",
        list(evidence.entry_points) or "none",
        len(evidence.existing_readme),
    )

    started = time.perf_counter()
    reply = complete(
        SYSTEM_PROMPT,
        user_prompt,
        # Slightly above the global 0.0: a README is prose, and a fully greedy
        # decode repeats sentence shapes. Still low enough to stay grounded.
        temperature=0.2,
        max_tokens=README_MAX_TOKENS,
    )
    elapsed_ms = (time.perf_counter() - started) * 1000

    markdown = _strip_outer_fence(reply.content)
    if not markdown:
        raise RepositoryFilesMissingError(
            "The model returned an empty README.",
            detail=(
                "This usually means the token budget was consumed by reasoning. "
                "Check the backend log for the EMPTY content warning."
            ),
        )

    return ReadmeDraft(
        markdown=markdown,
        model=reply.model,
        elapsed_ms=round(elapsed_ms, 1),
        truncated=reply.finish_reason == "length",
        prompt_tokens=reply.prompt_tokens,
        completion_tokens=reply.completion_tokens,
        evidence=evidence.summary(),
    )
