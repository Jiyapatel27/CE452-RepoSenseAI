"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import AnswerText from "@/components/AnswerText";
import { shortName, useRepo } from "@/components/RepoContext";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  PageHeader,
  SectionTitle,
  Spinner,
} from "@/components/ui";
import {
  generateReadme,
  getRepositoryFile,
  listRepositoryFiles,
} from "@/lib/api";
import { getCached, setCached } from "@/lib/cache";
import { findReadme, gradeReadme } from "@/lib/risk";

/**
 * Grade the README already in the repository, using the same function the
 * Risk Analysis page uses for its "README quality" check - so this page
 * cannot disagree with that one about whether a README is adequate.
 */
async function loadReadmeGrade(repositoryId) {
  const cached = getCached("readmeGrade", repositoryId);
  if (cached) return cached;

  const fileList = await listRepositoryFiles({ repositoryId, limit: 1000 });
  const files = fileList.files || [];
  const readmeFile = findReadme(files);
  const content = readmeFile
    ? await getRepositoryFile({
        repositoryId,
        filePath: readmeFile.file_path,
      })
        .then((parsed) => parsed.content)
        .catch(() => "")
    : "";

  return setCached("readmeGrade", repositoryId, gradeReadme(readmeFile, content));
}

export default function ReadmePage() {
  const { currentRepo, loading: repoLoading } = useRepo();

  const [draft, setDraft] = useState(null);
  const [grade, setGrade] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState("preview");
  const [copied, setCopied] = useState(false);

  // A draft belongs to the repository it was generated from, so switching
  // project must not leave the previous one on screen - that would invite
  // downloading the wrong project's README. It is restored from the cache
  // rather than discarded, though: generating takes ten seconds, and the user
  // may simply have stepped over to another page and come back.
  useEffect(() => {
    setError("");
    setView("preview");
    setDraft(getCached("readme", currentRepo));
    setGrade(getCached("readmeGrade", currentRepo));

    if (!currentRepo) return;
    let cancelled = false;
    loadReadmeGrade(currentRepo)
      .then((result) => {
        if (!cancelled) setGrade(result);
      })
      // Only drives an advisory notice, so a failure here stays silent rather
      // than blocking the generator with an error the user cannot act on.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentRepo]);

  async function run() {
    if (!currentRepo || busy) return;
    setBusy(true);
    setError("");
    setDraft(null);
    try {
      const generated = await generateReadme({ repositoryId: currentRepo });
      setDraft(setCached("readme", currentRepo, generated));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function download() {
    // A Blob URL rather than a data: URI - a long README exceeds what some
    // browsers accept in an href, and this keeps the bytes exact.
    const blob = new Blob([draft.markdown], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "README.md";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(draft.markdown);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access is blocked outside a secure context; the Raw tab is
      // still selectable by hand, so this is not worth an error banner.
      setView("raw");
    }
  }

  if (!repoLoading && !currentRepo) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8 sm:py-10">
        <PageHeader title="README Generator" />
        <Empty title="No repository selected">
          Import a repository from{" "}
          <Link
            href="/"
            className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
          >
            Projects
          </Link>{" "}
          first.
        </Empty>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8 sm:py-10">
      <PageHeader
        title="README Generator"
        subtitle={
          currentRepo
            ? `Write a README.md for ${shortName(currentRepo)} from what is actually in the code.`
            : "Write a README.md from what is actually in the code."
        }
        actions={
          draft ? (
            <Button variant="secondary" onClick={run} disabled={busy}>
              Regenerate
            </Button>
          ) : null
        }
      />

      {error && <ErrorNote onDismiss={() => setError("")}>{error}</ErrorNote>}

      {!draft && !busy && grade?.level === "pass" && (
        <AlreadyAdequate grade={grade} />
      )}

      {!draft && !busy && <Intro onGenerate={run} disabled={!currentRepo} />}

      {busy && (
        <Card>
          <div className="flex items-center gap-3 py-6">
            <Spinner className="h-5 w-5 text-indigo-500" />
            <div>
              <div className="text-sm font-medium text-slate-700 dark:text-slate-200">
                Reading the repository and drafting&hellip;
              </div>
              <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
                Usually five to fifteen seconds.
              </div>
            </div>
          </div>
        </Card>
      )}

      {draft && (
        <>
          <Evidence draft={draft} />

          {draft.truncated && (
            <div className="mb-4 rounded-xl bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
              This draft hit the token limit and stops mid-document. Press
              Regenerate, or download it and finish the last section yourself.
            </div>
          )}

          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <SectionTitle hint={`${draft.markdown.length.toLocaleString()} characters`}>
              README.md
            </SectionTitle>
            <div className="flex items-center gap-2">
              <Tabs view={view} setView={setView} />
              <Button variant="secondary" onClick={copy}>
                {copied ? "Copied" : "Copy"}
              </Button>
              <Button onClick={download}>Download README.md</Button>
            </div>
          </div>

          <Card>
            {/* data-readme-view marks the rendered document itself, so a test
                can count its headings without also counting the page's own
                chrome (the h1 title and the section labels). */}
            <div data-readme-view={view}>
              {view === "preview" ? (
                <AnswerText text={draft.markdown} />
              ) : (
                <pre className="scroll-thin overflow-x-auto whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                  {draft.markdown}
                </pre>
              )}
            </div>
          </Card>

          <p className="mt-4 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
            Written by {draft.model} in {(draft.elapsed_ms / 1000).toFixed(1)}s.
            Read it before you commit it - the model was told to stick to the
            evidence above, but it can still get a detail wrong, and nothing
            here was verified against a running build.
          </p>
        </>
      )}
    </div>
  );
}

function Tabs({ view, setView }) {
  return (
    <div className="flex rounded-lg bg-slate-100 p-0.5 dark:bg-white/10">
      {[
        ["preview", "Preview"],
        ["raw", "Raw"],
      ].map(([id, label]) => (
        <button
          key={id}
          onClick={() => setView(id)}
          className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
            view === id
              ? "bg-white text-slate-800 shadow-sm dark:bg-white/15 dark:text-slate-100"
              : "text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/**
 * Shown when Risk Analysis already rates the existing README as passing.
 *
 * The point is to stop the user spending ten seconds and an LLM call
 * replacing a README that is already fine. It states what the check actually
 * covers, because passing it is not the same as being accurate or current -
 * it only means the four structural things are present.
 */
function AlreadyAdequate({ grade }) {
  return (
    <Card className="mb-5 border-emerald-200 dark:border-emerald-500/30">
      <div className="flex items-start gap-3">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-800 dark:text-slate-100">
            This repository already has a README that passes the checks
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500 dark:text-slate-400">
            {grade.headline} {grade.detail} You probably do not need a new one
            — but you can still generate one below.
          </p>
          <p className="mt-2.5 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
            That check looks for a title, setup steps, usage and enough length.
            It cannot tell whether any of it is still true, so generate a fresh
            draft if the project has moved on since the README was written.{" "}
            <Link
              href="/risk"
              className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
            >
              See the checks
            </Link>
            .
          </p>
        </div>
      </div>
    </Card>
  );
}

function Intro({ onGenerate, disabled }) {
  return (
    <Card>
      <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
        Generate a README from the code
      </h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-slate-500 dark:text-slate-400">
        This reads the repository&apos;s directory structure, its dependency
        manifests, the first lines of its entry-point files, and its existing
        README if it has one. The AI writes those up - it is told not to invent
        features, licences or install commands that the evidence does not show.
      </p>

      <ul className="mt-4 space-y-1.5 text-sm text-slate-600 dark:text-slate-300">
        {[
          "Reads the real files, not a semantic search of them",
          "Keeps whatever an existing README already gets right",
          "Lists the variable names from .env.example, never the values",
          "Downloads as a real README.md you can drop into the repo",
        ].map((item) => (
          <li key={item} className="flex gap-2">
            <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-indigo-400" />
            <span>{item}</span>
          </li>
        ))}
      </ul>

      <div className="mt-6">
        <Button onClick={onGenerate} disabled={disabled}>
          Generate README
        </Button>
      </div>
    </Card>
  );
}

/** What the draft was built from - so the text can be judged, not just trusted. */
function Evidence({ draft }) {
  const e = draft.evidence || {};
  const manifests = e.manifests || [];
  const entryPoints = e.entry_points || [];
  const envVars = e.env_vars || [];

  return (
    <div className="mb-5">
      <SectionTitle hint="read from disk">Based on</SectionTitle>
      <Card>
        <div className="flex flex-wrap gap-x-6 gap-y-3 text-sm">
          <Fact label="Files analysed" value={e.total_files ?? "—"} />
          <Fact label="Directories" value={e.directories ?? "—"} />
          <Fact
            label="Languages"
            value={(e.languages || []).join(", ") || "none detected"}
          />
          <Fact
            label="Existing README"
            value={
              e.existing_readme_path
                ? `${e.existing_readme_path} (${(
                    e.existing_readme_chars || 0
                  ).toLocaleString()} chars)`
                : "none — written from scratch"
            }
          />
        </div>

        {(manifests.length > 0 || entryPoints.length > 0 || envVars.length > 0) && (
          <div className="mt-4 flex flex-wrap gap-1.5 border-t border-slate-100 pt-3.5 dark:border-white/5">
            {manifests.map((name) => (
              <Badge key={name} tone="indigo">
                {name}
              </Badge>
            ))}
            {entryPoints.map((path) => (
              <Badge key={path} tone="slate">
                {path}
              </Badge>
            ))}
            {envVars.length > 0 && (
              <Badge tone="green">
                {envVars.length} env var {envVars.length === 1 ? "name" : "names"}
              </Badge>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

function Fact({ label, value }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
        {label}
      </div>
      <div className="mt-0.5 truncate font-medium text-slate-700 dark:text-slate-200">
        {value}
      </div>
    </div>
  );
}
