// Phase 4: repository health checks.
//
// Every check here is derived from data the backend already returns - the file
// list, one parsed README, a page of chunks, and the Qdrant point count. There
// are no invented numbers: if something cannot be measured it is reported as
// "not checked" rather than guessed at.
//
// Deliberately NOT checked: continuous integration and licence files. Both
// live outside the analysed file set (`.github` is in IGNORED_DIRECTORIES and
// `LICENSE` has no extension), so claiming either is absent would be wrong.

const CODE_LANGUAGES = new Set([
  "javascript",
  "typescript",
  "python",
  "java",
  "cpp",
  "c",
  "go",
  "rust",
]);

const BIG_FILE_BYTES = 100 * 1024;

/* -------------------------------------------------------------- helpers */

export function isCodeFile(file) {
  return CODE_LANGUAGES.has(file.language);
}

export function isDocFile(file) {
  return file.language === "markdown";
}

function isTestFile(file) {
  const path = file.file_path.toLowerCase();
  return (
    /(^|\/)(tests?|__tests__|spec|specs|e2e|cypress)(\/|$)/.test(path) ||
    /\.(test|spec)\.[a-z]+$/.test(path) ||
    /(^|\/)test_[^/]+$/.test(path) ||
    /[^/]+_test\.[a-z]+$/.test(path)
  );
}

export function findReadme(files) {
  // Prefer a root README over one buried in a subdirectory: that is the one
  // GitHub renders on the repository page.
  const readmes = files.filter((file) =>
    /^(.*\/)?readme(\.md)?$/i.test(file.file_path)
  );
  if (!readmes.length) return null;
  readmes.sort(
    (a, b) => a.file_path.split("/").length - b.file_path.split("/").length
  );
  return readmes[0];
}

function kb(bytes) {
  return `${Math.round(bytes / 1024)} KB`;
}

/* ------------------------------------------------------- secret scanning */

// Patterns that look like a credential written straight into the source. Each
// rule captures the suspicious VALUE so it can be filtered and redacted.
const SECRET_RULES = [
  {
    rule: "assigned credential",
    pattern:
      /\b(api[_-]?key|apikey|secret|secret[_-]?key|password|passwd|auth[_-]?token|access[_-]?token|client[_-]?secret|private[_-]?key|connection[_-]?string)\b\s*[:=]\s*(['"`])([^'"`\n]{8,})\2/gi,
    valueGroup: 3,
  },
  {
    rule: "provider key format",
    pattern:
      /\b(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{32,}|xox[baprs]-[0-9A-Za-z-]{12,})\b/g,
    valueGroup: 1,
  },
  {
    rule: "password in a connection URL",
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/[^\s:@/'"`]+:[^\s:@/'"`]+@[^\s'"`]+)/gi,
    valueGroup: 1,
  },
];

// A value that is read from the environment, interpolated, or an obvious
// stand-in is correct code, not a leak. Without this the check is noise.
const NOT_A_SECRET =
  /^(process\.env|os\.environ|import\.meta|import_meta|getenv|config\.|settings\.|env\.|self\.|this\.|\$\{|\{\{|<|\.\.\.|\*+|x+$|your[_-]|my[_-]|some[_-]|placeholder|changeme|change_me|example|dummy|sample|password|secret|redacted|none$|null$|true$|false$|undefined$)/i;

const ENV_READ = /process\.env|os\.environ|getenv|import\.meta\.env|dotenv|System\.getenv|os\.getenv/i;

function looksLikeASecret(value, line) {
  const trimmed = value.trim();
  if (NOT_A_SECRET.test(trimmed)) return false;
  // Real credentials have no spaces in them. This is what separates a genuine
  // key from a sentence that happened to sit after `password =`, including
  // commented-out prose like: password = "see the deployment notes".
  if (/\s/.test(trimmed)) return false;
  // `apiKey: process.env.KEY || ""` and friends: the line reads the
  // environment, so the literal next to it is a fallback, not a credential.
  if (ENV_READ.test(line)) return false;
  // A value with no digit and no unusual character is almost always prose or
  // a variable name that happened to sit next to a colon.
  if (!/[0-9]/.test(value) && !/[_\-./+=]/.test(value) && value.length < 20) {
    return false;
  }
  return true;
}

function redact(value) {
  const trimmed = value.trim();
  if (trimmed.length <= 8) return `${trimmed.slice(0, 2)}…`;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-2)}`;
}

/**
 * Scan chunk contents for hardcoded credentials.
 *
 * Returns at most one finding per file+line so a value matched by two rules is
 * not reported twice, and so an overlapping chunk cannot duplicate it.
 */
export function scanForSecrets(chunks) {
  const seen = new Set();
  const findings = [];

  for (const chunk of chunks) {
    const lines = chunk.content.split("\n");

    for (const { rule, pattern, valueGroup } of SECRET_RULES) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(chunk.content)) !== null) {
        const before = chunk.content.slice(0, match.index);
        const offset = before.split("\n").length - 1;
        const line = lines[offset] || "";
        const value = match[valueGroup];

        if (!looksLikeASecret(value, line)) continue;

        const lineNumber = (chunk.start_line || 1) + offset;
        const key = `${chunk.file_path}:${lineNumber}`;
        if (seen.has(key)) continue;
        seen.add(key);

        findings.push({
          file_path: chunk.file_path,
          line: lineNumber,
          rule,
          preview: redact(value),
        });
      }
    }
  }

  findings.sort(
    (a, b) => a.file_path.localeCompare(b.file_path) || a.line - b.line
  );
  return findings;
}

/* ------------------------------------------------------------- README */

export function gradeReadme(readmeFile, content) {
  if (!readmeFile) {
    return {
      level: "fail",
      headline: "No README was found in this repository.",
      detail:
        "A reader opening this repository on GitHub sees the file tree and nothing else.",
      items: [],
      missing: ["title", "install steps", "usage", "overview"],
    };
  }

  const text = content || "";
  const chars = text.length;
  const lower = text.toLowerCase();

  const has = {
    title: /^#\s+\S/m.test(text),
    install: /(install|setup|set up|getting started|prerequisite|requirement)/i.test(
      lower
    ),
    usage: /(usage|how to (run|use)|example|quick ?start|npm run|yarn |python |docker )/i.test(
      lower
    ),
    overview: chars > 600,
  };
  const missing = Object.keys(has).filter((key) => !has[key]);

  const labels = {
    title: "a top-level title",
    install: "install or setup steps",
    usage: "usage or examples",
    overview: "enough detail to explain the project",
  };
  const items = missing.map((key) => ({
    label: labels[key],
    note: "missing",
  }));

  if (chars < 400) {
    return {
      level: "fail",
      headline: `${readmeFile.file_path} is only ${chars} characters long.`,
      detail: "That is too short to tell a new reader what this project does.",
      items,
      missing,
    };
  }
  if (missing.length >= 2) {
    return {
      level: "fail",
      headline: `${readmeFile.file_path} is missing ${missing.length} of the four things a README needs.`,
      detail: `It is ${chars.toLocaleString()} characters long.`,
      items,
      missing,
    };
  }
  if (missing.length === 1) {
    return {
      level: "warn",
      headline: `${readmeFile.file_path} reads well but is missing ${labels[missing[0]]}.`,
      detail: `It is ${chars.toLocaleString()} characters long.`,
      items,
      missing,
    };
  }
  return {
    level: "pass",
    headline: `${readmeFile.file_path} has a title, setup steps and usage.`,
    detail: `${chars.toLocaleString()} characters.`,
    items: [],
    missing,
  };
}

/* --------------------------------------------------------- all checks */

/**
 * Build every check from already-fetched data.
 *
 * `scanned` / `chunkTotal` describe how much of the repository the secret scan
 * actually saw, so the card can say so instead of implying full coverage.
 */
export function buildChecks({
  files,
  readmeFile,
  readmeContent,
  secrets,
  scanned,
  chunkTotal,
  secretsScanned,
  indexedPoints,
  expectedChunks,
}) {
  const codeFiles = files.filter(isCodeFile);
  const docFiles = files.filter(isDocFile);
  const testFiles = files.filter(isTestFile);

  // An empty file set means the local clone is broken or was never checked out
  // - not that the project lacks a README, tests and docs. Grading absent files
  // would produce three confident red cards for one underlying problem, so
  // everything that reads from disk reports "not checked" instead. The index
  // check still runs: Qdrant holding vectors for a repository that now yields
  // no files is exactly the signal that explains what went wrong.
  if (files.length === 0) {
    const unchecked = (title) => ({
      id: title,
      title,
      level: "unknown",
      headline: "No files were read from the local copy of this repository.",
      detail: "Nothing can be concluded until it is imported again.",
      items: [],
    });
    return [
      { ...unchecked("README quality"), id: "readme" },
      { ...unchecked("Test coverage"), id: "tests" },
      { ...unchecked("Documentation"), id: "docs" },
      { ...unchecked("Oversized files"), id: "oversized" },
      { ...unchecked("Hardcoded secrets"), id: "secrets" },
      {
        id: "index",
        title: "Search index",
        level: indexedPoints ? "fail" : "unknown",
        headline: indexedPoints
          ? `Qdrant still holds ${indexedPoints.toLocaleString()} vectors, but no files can be read from disk.`
          : "Nothing is indexed and no files can be read.",
        detail:
          "The local clone is missing or incomplete. Re-import this repository from Projects.",
        items: [],
      },
    ];
  }

  /* 1. README */
  const readme = gradeReadme(readmeFile, readmeContent);

  /* 2. Tests */
  const testShare = codeFiles.length ? testFiles.length / codeFiles.length : 0;
  const tests = testFiles.length === 0
    ? {
        level: "fail",
        headline: "No test files were found.",
        detail:
          "Nothing matched a test naming convention (*.test.*, *.spec.*, test_*, or a tests/ folder).",
        items: [],
      }
    : testShare < 0.05
      ? {
          level: "warn",
          headline: `${testFiles.length} test ${
            testFiles.length === 1 ? "file" : "files"
          } for ${codeFiles.length} code files.`,
          detail: `That is ${(testShare * 100).toFixed(1)}% - thin, but not nothing.`,
          items: testFiles.slice(0, 12).map((file) => ({
            label: file.file_path,
            note: kb(file.size_bytes),
          })),
        }
      : {
          level: "pass",
          headline: `${testFiles.length} test files for ${codeFiles.length} code files.`,
          detail: `${(testShare * 100).toFixed(0)}% of the codebase is tests.`,
          items: testFiles.slice(0, 12).map((file) => ({
            label: file.file_path,
            note: kb(file.size_bytes),
          })),
        };

  /* 3. Documentation weight */
  const docBytes = docFiles.reduce((sum, file) => sum + file.size_bytes, 0);
  const codeBytes = codeFiles.reduce((sum, file) => sum + file.size_bytes, 0);
  const docShare = codeBytes ? docBytes / codeBytes : 0;
  const docPercent = (docShare * 100).toFixed(1);
  const docItems = docFiles
    .slice()
    .sort((a, b) => b.size_bytes - a.size_bytes)
    .slice(0, 12)
    .map((file) => ({ label: file.file_path, note: kb(file.size_bytes) }));

  const docs = docFiles.length === 0
    ? {
        level: "fail",
        headline: "There is no Markdown documentation at all.",
        detail: `${codeFiles.length} code files, zero docs.`,
        items: [],
      }
    : docShare < 0.005
      ? {
          level: "warn",
          headline: `Documentation is ${docPercent}% of the size of the code.`,
          detail: `${kb(docBytes)} of Markdown against ${kb(
            codeBytes
          )} of code. Below 0.5% usually means the docs cover only the surface.`,
          items: docItems,
        }
      : {
          level: "pass",
          headline: `Documentation is ${docPercent}% of the size of the code.`,
          detail: `${docFiles.length} Markdown ${
            docFiles.length === 1 ? "file" : "files"
          }, ${kb(docBytes)} in total.`,
          items: docItems,
        };

  /* 4. Oversized files - these distort retrieval, not just readability */
  const bigFiles = files
    .filter((file) => file.size_bytes > BIG_FILE_BYTES)
    .sort((a, b) => b.size_bytes - a.size_bytes);
  const bigItems = bigFiles
    .slice(0, 12)
    .map((file) => ({ label: file.file_path, note: kb(file.size_bytes) }));

  const oversized = bigFiles.length === 0
    ? {
        level: "pass",
        headline: `No file is larger than ${kb(BIG_FILE_BYTES)}.`,
        detail: "Every file chunks into a reasonable number of pieces.",
        items: [],
      }
    : bigFiles.length <= 2
      ? {
          level: "warn",
          headline: `${bigFiles.length} file${
            bigFiles.length === 1 ? " is" : "s are"
          } larger than ${kb(BIG_FILE_BYTES)}.`,
          detail:
            "Large files split into many near-identical chunks, which crowds out better matches during search.",
          items: bigItems,
        }
      : {
          level: "fail",
          headline: `${bigFiles.length} files are larger than ${kb(BIG_FILE_BYTES)}.`,
          detail:
            "Large files split into many near-identical chunks, which crowds out better matches during search.",
          items: bigItems,
        };

  /* 5. Hardcoded secrets */
  const coverage = secretsScanned
    ? chunkTotal && scanned < chunkTotal
      ? `Scanned ${scanned.toLocaleString()} of ${chunkTotal.toLocaleString()} chunks.`
      : `Scanned all ${scanned.toLocaleString()} chunks.`
    : "";

  // Nothing scanned is NOT a clean bill of health. Both the unreadable case and
  // the empty case report "not checked", because "no credentials matched" over
  // zero chunks is a claim the data does not support.
  const secretsCheck = !secretsScanned
    ? {
        level: "unknown",
        headline: "The code could not be scanned.",
        detail: "The local copy of this repository may need re-analysing.",
        items: [],
      }
    : scanned === 0
      ? {
          level: "unknown",
          headline: "There was nothing to scan.",
          detail:
            "No chunks were produced from the files on disk, so no conclusion can be drawn.",
          items: [],
        }
    : secrets.length === 0
      ? {
          level: "pass",
          headline: "No hardcoded credentials matched.",
          detail: `${coverage} Pattern matching only - it cannot prove there are none.`,
          items: [],
        }
      : {
          level: "fail",
          headline: `${secrets.length} line${
            secrets.length === 1 ? "" : "s"
          } look like a credential written into the source.`,
          detail: `${coverage} Values are shown partly hidden. Check each one - a key read from the environment can still match.`,
          items: secrets.slice(0, 15).map((finding) => ({
            label: `${finding.file_path}:${finding.line}`,
            note: `${finding.preview} · ${finding.rule}`,
          })),
        };

  /* 6. Search index */
  const index = !indexedPoints
    ? {
        level: "fail",
        headline: "This repository has no vectors in Qdrant.",
        detail: "Re-import it from Projects so the AI can answer questions about it.",
        items: [],
      }
    : expectedChunks && Math.abs(indexedPoints - expectedChunks) > 1
      ? {
          level: "warn",
          headline: `Qdrant holds ${indexedPoints.toLocaleString()} vectors but the files on disk produce ${expectedChunks.toLocaleString()} chunks.`,
          detail: "The index was built from an older version of this code.",
          items: [],
        }
      : {
          level: "pass",
          headline: `${indexedPoints.toLocaleString()} vectors indexed and up to date.`,
          detail: "Search covers the current files on disk.",
          items: [],
        };

  return [
    { id: "readme", title: "README quality", ...readme },
    { id: "tests", title: "Test coverage", ...tests },
    { id: "docs", title: "Documentation", ...docs },
    { id: "oversized", title: "Oversized files", ...oversized },
    { id: "secrets", title: "Hardcoded secrets", ...secretsCheck },
    { id: "index", title: "Search index", ...index },
  ];
}

export function summarise(checks) {
  const counted = checks.filter((check) => check.level !== "unknown");
  return {
    passed: counted.filter((check) => check.level === "pass").length,
    warned: counted.filter((check) => check.level === "warn").length,
    failed: counted.filter((check) => check.level === "fail").length,
    total: counted.length,
  };
}
