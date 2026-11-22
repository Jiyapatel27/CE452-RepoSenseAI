"use client";

import { useEffect, useState } from "react";

import { useTheme } from "@/components/theme";
import {
  Badge,
  Button,
  Card,
  ErrorNote,
  PageHeader,
  SectionTitle,
  Skeleton,
} from "@/components/ui";
import { API_URL, getAnalytics, getHealth } from "@/lib/api";

export default function SettingsPage() {
  const { toggle } = useTheme();
  const [health, setHealth] = useState(null);
  const [system, setSystem] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([getHealth(), getAnalytics().catch(() => null)])
      .then(([healthData, analytics]) => {
        setHealth(healthData);
        setSystem(analytics?.system ?? null);
      })
      .catch((err) => setError(err.message));
  }, []);

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-8 sm:py-10">
      <PageHeader
        title="Settings"
        subtitle="How this instance is configured, and whether each part is reachable."
      />

      {error && <ErrorNote onDismiss={() => setError("")}>{error}</ErrorNote>}

      <div className="mb-6">
        <SectionTitle>Appearance</SectionTitle>
        <Card>
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
                Theme
              </div>
              {/* Both variants are rendered and CSS picks one, rather than
                  branching on state. The theme is applied to <html> by an
                  inline script before hydration, so any state-driven text here
                  disagrees with the server HTML - and a `mounted` guard does
                  not help, because the Suspense boundary above re-renders this
                  subtree after the effect has already run. */}
              <div className="mt-0.5 text-xs text-slate-400 dark:text-slate-500">
                <span className="dark:hidden">Currently light.</span>
                <span className="hidden dark:inline">Currently dark.</span>{" "}
                Follows your system setting until you choose.
              </div>
            </div>
            <Button variant="secondary" onClick={toggle}>
              <span className="dark:hidden">Switch to dark</span>
              <span className="hidden dark:inline">Switch to light</span>
            </Button>
          </div>
        </Card>
      </div>

      <div className="mb-6">
        <SectionTitle hint="read-only">Services</SectionTitle>
        <Card padded={false}>
          {!health ? (
            <div className="space-y-3 p-5">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-2/3" />
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-white/5">
              <ServiceRow
                name="Backend API"
                detail={API_URL}
                ok={!health.unreachable}
                okText="reachable"
                failHint="Run .\\run_dev.ps1 in backend/"
              />
              <ServiceRow
                name="Qdrant (vector database)"
                detail={
                  health.qdrant?.reachable
                    ? `${health.qdrant.points} vectors in "${health.qdrant.collection}"`
                    : health.qdrant?.url
                }
                ok={Boolean(health.qdrant?.reachable)}
                okText="connected"
                failHint="Run docker compose up -d"
              />
              <ServiceRow
                name="Groq (answer generation)"
                detail={health.groq?.model}
                ok={Boolean(health.groq?.configured)}
                okText="configured"
                failHint="Add GROQ_API_KEY to backend/.env"
              />
              <ServiceRow
                name="Embedding model"
                detail={`${health.embeddings?.model} · runs locally on CPU`}
                ok={Boolean(health.embeddings?.model)}
                okText="loaded"
                failHint="Check the backend log"
              />
            </ul>
          )}
        </Card>
      </div>

      {system && (
        <div className="mb-6">
          <SectionTitle hint="from the backend">Pipeline configuration</SectionTitle>
          <Card>
            <dl className="space-y-2.5 text-sm">
              <Row label="Chunk size" value={`${system.chunk_size_tokens} tokens`} />
              <Row label="Chunk overlap" value={`${system.chunk_overlap_tokens} tokens`} />
              <Row
                label="Vector dimensions"
                value={system.qdrant?.dimension ? `${system.qdrant.dimension}` : "—"}
              />
              <Row label="Similarity" value={system.qdrant?.distance || "—"} />
              <Row
                label="History database"
                value={
                  system.database
                    ? `${system.database.messages} messages · ${(
                        system.database.size_bytes / 1024
                      ).toFixed(0)} KB`
                    : "—"
                }
              />
            </dl>
            <p className="mt-4 border-t border-slate-100 pt-3 text-xs leading-relaxed text-slate-400 dark:border-white/5 dark:text-slate-500">
              Chunk size is measured in tokens, not characters, so no chunk can
              exceed the embedding model&apos;s 512-token limit and be silently
              truncated. Change these in <code>backend/.env</code> and restart.
            </p>
          </Card>
        </div>
      )}
    </div>
  );
}

function ServiceRow({ name, detail, ok, okText, failHint }) {
  return (
    <li className="flex items-center justify-between gap-4 px-5 py-3.5">
      <div className="min-w-0">
        <div className="text-sm font-medium text-slate-800 dark:text-slate-100">{name}</div>
        <div className="mt-0.5 truncate font-mono text-xs text-slate-400 dark:text-slate-500">
          {ok ? detail : failHint}
        </div>
      </div>
      <Badge tone={ok ? "green" : "red"}>{ok ? okText : "offline"}</Badge>
    </li>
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
