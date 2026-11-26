"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { shortName, useRepo } from "@/components/RepoContext";
import SecurityScan from "@/components/SecurityScan";
import { RadialMeter } from "@/components/charts";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  PageHeader,
  SectionTitle,
  Skeleton,
} from "@/components/ui";
import {
  getHealth,
  getRepositoryChunks,
  getRepositoryFile,
  listRepositoryFiles,
} from "@/lib/api";
import { getCached, setCached } from "@/lib/cache";
import { buildChecks, findReadme, scanForSecrets, summarise } from "@/lib/risk";

const LEVELS = {
  pass: {
    badge: "green",
    label: "passed",
    dot: "bg-emerald-500",
    edge: "bg-emerald-400 dark:bg-emerald-500",
  },
  warn: {
    badge: "amber",
    label: "worth a look",
    dot: "bg-amber-500",
    edge: "bg-amber-400 dark:bg-amber-500",
  },
  fail: {
    badge: "red",
    label: "action needed",
    dot: "bg-rose-500",
    edge: "bg-rose-400 dark:bg-rose-500",
  },
  unknown: {
    badge: "slate",
    label: "not checked",
    dot: "bg-slate-300 dark:bg-slate-600",
    edge: "bg-slate-300 dark:bg-slate-600",
  },
};

export default function RiskPage() {
  const { currentRepo, loading: repoLoading } = useRepo();

  const [checks, setChecks] = useState(null);
  const [fileCount, setFileCount] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // `force` is what the Re-run button passes. Without it an already-computed
  // result is reused, because this page remounts on every visit and the whole
  // analysis - four requests and a scan of 200 chunks - was being repeated
  // each time the user came back to it.
  const run = useCallback(async (repositoryId, { force = false } = {}) => {
    if (!force) {
      const cached = getCached("risk", repositoryId);
      if (cached) {
        setChecks(cached.checks);
        setFileCount(cached.fileCount);
        setError("");
        return;
      }
    }

    setBusy(true);
    setError("");
    setChecks(null);
    setFileCount(null);

    try {
      // The file list and the Qdrant counts are independent, so they go out
      // together. The README and the chunk scan both depend on nothing but the
      // repository id, so they join the same batch.
      const [fileList, health, chunkPage] = await Promise.all([
        listRepositoryFiles({ repositoryId, limit: 1000 }),
        getHealth().catch(() => null),
        // A missing local clone is an expected state, not a page failure - the
        // secrets card reports it as "not checked".
        getRepositoryChunks({ repositoryId, limit: 200 }).catch(() => null),
      ]);

      const files = fileList.files || [];
      const readmeFile = findReadme(files);
      const readmeContent = readmeFile
        ? await getRepositoryFile({ repositoryId, filePath: readmeFile.file_path })
            .then((parsed) => parsed.content)
            .catch(() => "")
        : "";

      const chunks = chunkPage?.chunks || [];

      const built = buildChecks({
        files,
        readmeFile,
        readmeContent,
        secrets: scanForSecrets(chunks),
        scanned: chunks.length,
        chunkTotal: chunkPage?.total ?? 0,
        secretsScanned: Boolean(chunkPage),
        indexedPoints: health?.qdrant?.repositories?.[repositoryId] ?? 0,
        expectedChunks: chunkPage?.total ?? 0,
      });

      setFileCount(files.length);
      setChecks(built);
      setCached("risk", repositoryId, {
        checks: built,
        fileCount: files.length,
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (currentRepo) run(currentRepo);
  }, [currentRepo, run]);

  if (!repoLoading && !currentRepo) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8 sm:py-10">
        <PageHeader title="Risk Analysis" />
        <Empty title="No repository selected">
          Import a repository from <Link href="/" className="font-medium text-indigo-600 hover:underline dark:text-indigo-300">Projects</Link> first.
        </Empty>
      </div>
    );
  }

  const score = checks ? summarise(checks) : null;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-8 sm:py-10">
      <PageHeader
        title="Risk Analysis"
        subtitle={
          currentRepo
            ? `Health checks and a security scan for ${shortName(currentRepo)}.`
            : "Repository health checks and a Semgrep security scan."
        }
        actions={
          <Button
            variant="secondary"
            onClick={() => currentRepo && run(currentRepo, { force: true })}
            disabled={busy || !currentRepo}
          >
            {busy ? "Checking…" : "Re-run checks"}
          </Button>
        }
      />

      {error && <ErrorNote onDismiss={() => setError("")}>{error}</ErrorNote>}

      {!checks ? (
        <div className="space-y-3">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <Skeleton className="h-20 w-full rounded-2xl" />
          <Skeleton className="h-20 w-full rounded-2xl" />
          <Skeleton className="h-20 w-2/3 rounded-2xl" />
        </div>
      ) : (
        <>
          {fileCount === 0 ? <UnreadableNotice /> : <ScoreCard score={score} />}

          <SectionTitle hint={`${checks.length} checks`}>Findings</SectionTitle>
          <div className="space-y-3">
            {/* Problems first: a page that opens on four green cards buries the
                one thing the reader came for. */}
            {[...checks]
              .sort((a, b) => rank(a.level) - rank(b.level))
              .map((check) => (
                <CheckCard key={check.id} check={check} />
              ))}
          </div>

          <p className="mt-6 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
            These are heuristics, not an audit. Continuous integration and
            licence files are not checked at all, because they sit outside the
            analysed file set. The secrets check matches patterns, so it will
            flag some safe lines and can miss a real key.
          </p>
        </>
      )}

      {/* A separate concern from the checks above: those are instant rules
          about project hygiene, this shells out to a static analyser. It is
          rendered outside the `checks` guard so a slow or failed health pass
          does not hide it. */}
      {currentRepo && <SecurityScan repositoryId={currentRepo} />}
    </div>
  );
}

function UnreadableNotice() {
  return (
    <Card className="mb-6 border-rose-200 dark:border-rose-500/30">
      <div className="flex items-start gap-3">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-rose-500" />
        <div className="min-w-0">
          <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
            This repository&apos;s local copy is unreadable
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500 dark:text-slate-400">
            No files were found on disk, so nothing below could be measured. A
            clone was most likely interrupted part-way through. Nothing is wrong
            with the project itself - re-import it from{" "}
            <Link
              href="/"
              className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
            >
              Projects
            </Link>{" "}
            and the checks will run.
          </p>
        </div>
      </div>
    </Card>
  );
}

function rank(level) {
  return { fail: 0, warn: 1, unknown: 2, pass: 3 }[level] ?? 4;
}

function ScoreCard({ score }) {
  const value = score.total ? score.passed / score.total : 0;
  const clean = score.failed === 0 && score.warned === 0;

  return (
    <Card className="mb-6">
      <div className="flex flex-col items-center gap-6 sm:flex-row sm:gap-8">
        <div className="shrink-0">
          <RadialMeter
            value={value}
            label={`${score.passed}/${score.total}`}
            sublabel="checks passed"
            tone={clean ? "series" : "warn"}
          />
        </div>

        <div className="min-w-0 flex-1 text-center sm:text-left">
          <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
            {clean
              ? "Nothing needs attention."
              : score.failed > 0
                ? `${score.failed} ${score.failed === 1 ? "check needs" : "checks need"} attention`
                : `${score.warned} ${score.warned === 1 ? "check is" : "checks are"} worth a look`}
          </h2>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-500 dark:text-slate-400">
            Each result below is computed from this repository&apos;s own files -
            the file list, the README, and the chunks that were indexed. Nothing
            here is generated by the AI.
          </p>

          <div className="mt-4 flex flex-wrap justify-center gap-2 sm:justify-start">
            <Tally tone="green" count={score.passed} word="passed" />
            <Tally tone="amber" count={score.warned} word="worth a look" />
            <Tally
              tone="red"
              count={score.failed}
              word={score.failed === 1 ? "needs attention" : "need attention"}
            />
          </div>
        </div>
      </div>
    </Card>
  );
}

function Tally({ tone, count, word }) {
  return (
    <Badge tone={count === 0 ? "slate" : tone}>
      {count} {word}
    </Badge>
  );
}

function CheckCard({ check }) {
  const level = LEVELS[check.level] || LEVELS.unknown;
  // Only offer the generator when there is a real README problem. "not checked"
  // means the files could not be read at all, and a generator with nothing to
  // read would invent a description of the project.
  //
  // This used to pre-fill a question on the chat page. It now goes to the real
  // generator, which reads the repository's structure and manifests directly
  // instead of retrieving whichever chunks happen to sit near "write a README".
  const action =
    check.id === "readme" && (check.level === "warn" || check.level === "fail")
      ? { href: "/readme", label: "Write one with AI" }
      : null;

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="flex">
        {/* A colour strip rather than a tinted card: the status stays readable
            at a glance without washing out the text behind it. */}
        <div className={`w-1 shrink-0 ${level.edge}`} aria-hidden="true" />

        <div className="min-w-0 flex-1 px-5 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <span className={`h-2 w-2 shrink-0 rounded-full ${level.dot}`} />
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                {check.title}
              </h3>
            </div>
            <Badge tone={level.badge}>{level.label}</Badge>
          </div>

          <p className="mt-2 text-sm leading-relaxed text-slate-700 dark:text-slate-200">
            {check.headline}
          </p>
          {check.detail && (
            <p className="mt-1 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
              {check.detail}
            </p>
          )}

          {check.items?.length > 0 && (
            <details className="group mt-3">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300">
                <span className="transition-transform group-open:rotate-90">
                  &rsaquo;
                </span>
                Show {check.items.length}{" "}
                {check.items.length === 1 ? "entry" : "entries"}
              </summary>
              <ul className="mt-2 divide-y divide-slate-100 rounded-lg bg-slate-50/60 dark:divide-white/5 dark:bg-white/5">
                {check.items.map((item) => (
                  <li
                    key={`${item.label}-${item.note}`}
                    className="flex items-baseline justify-between gap-3 px-3 py-2"
                  >
                    <span className="min-w-0 break-all font-mono text-xs text-slate-600 dark:text-slate-300">
                      {item.label}
                    </span>
                    <span className="shrink-0 text-[11px] text-slate-400 dark:text-slate-500">
                      {item.note}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {action && (
            <Link
              href={action.href}
              className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-indigo-500"
            >
              {action.label}
              <span aria-hidden="true">&rarr;</span>
            </Link>
          )}
        </div>
      </div>
    </Card>
  );
}
