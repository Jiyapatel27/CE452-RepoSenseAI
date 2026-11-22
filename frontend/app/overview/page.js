"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { shortName, useRepo } from "@/components/RepoContext";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  PageHeader,
  SectionTitle,
  Skeleton,
  Stat,
} from "@/components/ui";
import { getAnalytics, getRepositoryStatus } from "@/lib/api";

export default function OverviewPage() {
  const { currentRepo, loading: repoLoading } = useRepo();
  const [status, setStatus] = useState(null);
  const [analytics, setAnalytics] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!currentRepo) return;
    setStatus(null);
    setError("");

    // /status carries the ingestion statistics; /analytics carries the usage
    // figures. Fetched together so the page renders in one pass.
    Promise.all([
      getRepositoryStatus(currentRepo).catch(() => null),
      getAnalytics().catch(() => null),
    ])
      .then(([statusData, analyticsData]) => {
        setStatus(statusData?.repositories?.[0] ?? null);
        setAnalytics(analyticsData);
      })
      .catch((err) => setError(err.message));
  }, [currentRepo]);

  if (repoLoading) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8 sm:py-10">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="mt-3 h-4 w-80" />
        <Card className="mt-8">
          <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i}>
                <Skeleton className="h-3 w-16" />
                <Skeleton className="mt-2 h-7 w-12" />
              </div>
            ))}
          </div>
        </Card>
      </div>
    );
  }

  if (!currentRepo) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8 sm:py-10">
        <Empty title="No repository selected">
          Import a repository from the Projects page to get started.
        </Empty>
        <div className="mt-4 text-center">
          <Link href="/">
            <Button>Go to Projects</Button>
          </Link>
        </div>
      </div>
    );
  }

  // The per-repository row from the dashboard aggregation - usage figures the
  // /status endpoint does not know about.
  const usage = analytics?.repositories?.find(
    (repo) => repo.repository_id === currentRepo
  );
  const chunkStats = status?.chunk_stats;
  const parseStats = status?.parse_stats;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8 sm:py-10">
      <PageHeader
        title={shortName(currentRepo)}
        subtitle="What has been indexed for this repository, and how it has been used."
        actions={
          <Link href="/chat">
            <Button>Ask a question →</Button>
          </Link>
        }
      />

      {error && <ErrorNote onDismiss={() => setError("")}>{error}</ErrorNote>}

      <Card className="mb-6">
        <div className="grid grid-cols-2 gap-6 sm:grid-cols-4">
          <Stat
            label="Files"
            value={status ? status.supported_files : "—"}
            sub={
              status?.total_files_scanned
                ? `of ${status.total_files_scanned} scanned`
                : null
            }
          />
          <Stat
            label="Chunks"
            value={status ? status.total_chunks : "—"}
            sub={chunkStats ? `max ${chunkStats.max_chunk_tokens} tokens` : null}
          />
          <Stat
            label="Lines of code"
            value={parseStats ? parseStats.total_lines.toLocaleString() : "—"}
            sub={parseStats ? `${parseStats.files_parsed} files parsed` : null}
          />
          <Stat
            label="Questions asked"
            value={usage ? usage.questions : 0}
            sub={usage ? `${usage.conversations} conversations` : null}
          />
        </div>
      </Card>

      <div className="mb-6 grid gap-6 lg:grid-cols-2">
        <div>
          <SectionTitle hint="by file count">Languages</SectionTitle>
          <Card hover>
            {status?.language_counts && Object.keys(status.language_counts).length ? (
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(status.language_counts).map(([language, count]) => (
                  <Badge key={language} tone="slate">
                    {language} {count}
                  </Badge>
                ))}
              </div>
            ) : (
              <Empty title="Not analysed yet" />
            )}
          </Card>
        </div>

        <div>
          <SectionTitle hint="search readiness">Index status</SectionTitle>
          <Card hover>
            <dl className="space-y-2.5 text-sm">
              <Row
                label="Searchable"
                value={
                  status?.indexed ? (
                    <Badge tone="green">yes</Badge>
                  ) : (
                    <Badge tone="amber">re-analyze</Badge>
                  )
                }
              />
              <Row
                label="Chunk size"
                value={
                  chunkStats
                    ? `${chunkStats.chunk_size} tokens · ${chunkStats.chunk_overlap} overlap`
                    : "—"
                }
              />
              <Row
                label="Average chunk"
                value={chunkStats ? `${chunkStats.average_chunk_tokens} tokens` : "—"}
              />
              <Row
                label="Last analyzed"
                value={status?.analyzed_at ? formatDate(status.analyzed_at) : "—"}
              />
            </dl>
          </Card>
        </div>
      </div>

      {/* Files that were deliberately excluded. Shown because "31 of 46 files"
          invites the question, and the answer is reassuring rather than a gap. */}
      {status?.skipped_files && Object.keys(status.skipped_files).length > 0 && (
        <div className="mb-6">
          <SectionTitle hint="not indexed on purpose">Skipped files</SectionTitle>
          <Card>
            <div className="flex flex-wrap gap-1.5">
              {Object.entries(status.skipped_files).map(([reason, count]) => (
                <Badge key={reason} tone="slate">
                  {reason.replace(/_/g, " ")} · {count}
                </Badge>
              ))}
            </div>
            <p className="mt-3 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
              Dependencies, lock files, images and generated code are excluded so
              they cannot crowd out real source code in search results.
            </p>
          </Card>
        </div>
      )}

      {status?.status === "restored" && (
        <Card className="bg-amber-50/60 dark:bg-amber-500/10">
          <p className="text-sm text-amber-800 dark:text-amber-200">
            This repository was restored from the vector database, so its file
            and parse counts are unknown rather than zero. Re-analyze it from the
            Projects page to fill them in.
          </p>
        </Card>
      )}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-slate-400 dark:text-slate-500">{label}</dt>
      <dd className="truncate text-right font-medium text-slate-700 dark:text-slate-200">
        {value}
      </dd>
    </div>
  );
}

function formatDate(iso) {
  try {
    return new Date(iso).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    });
  } catch {
    return iso;
  }
}
