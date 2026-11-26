"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { shortName, useRepo } from "@/components/RepoContext";
import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorNote,
  Input,
  PageHeader,
  SectionTitle,
  Spinner,
  Stat,
} from "@/components/ui";
import { analyzeRepository, getHealth, getRepositoryStatus } from "@/lib/api";
import { clearRepoCache } from "@/lib/cache";

export default function ProjectsPage() {
  const router = useRouter();
  const { currentRepo, setCurrentRepo, refresh } = useRepo();

  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [known, setKnown] = useState([]);

  useEffect(() => {
    loadKnown();
  }, []);

  async function loadKnown() {
    try {
      const [status, health] = await Promise.all([
        getRepositoryStatus().catch(() => ({ repositories: [] })),
        getHealth().catch(() => null),
      ]);

      // /status knows only what the server holds in memory. Qdrant is the real
      // record of what is searchable, so merge both and prefer the richer entry.
      const vectors = health?.qdrant?.repositories || {};
      const byId = new Map();
      for (const [id, chunks] of Object.entries(vectors)) {
        byId.set(id, { repository_id: id, total_chunks: chunks, indexed: true });
      }
      for (const repo of status.repositories || []) {
        byId.set(repo.repository_id, { ...byId.get(repo.repository_id), ...repo });
      }
      setKnown(
        [...byId.values()].sort((a, b) =>
          a.repository_id.localeCompare(b.repository_id)
        )
      );
    } catch {
      setKnown([]);
    }
  }

  async function onAnalyze(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const data = await analyzeRepository({ repositoryUrl: url, githubToken: token });
      setResult(data);
      // Re-analysing replaces the repository's files, chunks and vectors, so
      // any health checks or README draft held for it describe the old copy.
      clearRepoCache(data.repository_id);
      // refresh, not setCurrentRepo: the sidebar needs an <option> for this
      // repository before it can display it as the selection.
      await refresh(data.repository_id);
      loadKnown();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function open(repositoryId) {
    setCurrentRepo(repositoryId);
    router.push("/overview");
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-8 sm:py-10">
      <PageHeader
        title="Projects"
        subtitle="Clone, chunk and index a codebase so you can ask questions about it."
      />

      <Card className="p-6 sm:p-7">
        <form onSubmit={onAnalyze}>
          <label className="mb-2 block text-sm font-semibold text-slate-700 dark:text-slate-200">
            GitHub repository URL
          </label>
          <Input
            className="py-3"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://github.com/owner/repository"
            required
          />

          <button
            type="button"
            onClick={() => setShowToken(!showToken)}
            className="mt-3.5 text-sm text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-700 dark:text-slate-400 dark:decoration-slate-600 dark:hover:text-slate-200"
          >
            {showToken ? "Hide token field" : "Private repository? Add a token"}
          </button>

          {showToken && (
            <div className="mt-2.5">
              <Input
                className="py-3"
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="github_pat_..."
              />
              <p className="mt-2 text-sm text-slate-400 dark:text-slate-500">
                Sent with this request only — never stored or logged. Leave empty
                to use the server&apos;s configured token.
              </p>
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              disabled={busy || !url.trim()}
              className="px-5 py-2.5 text-base"
            >
              {busy && <Spinner />}
              {busy ? "Analyzing…" : "Analyze repository"}
            </Button>
            {busy && (
              <span className="text-sm text-slate-400 dark:text-slate-500">
                Cloning, chunking and embedding — 10–30s, running locally on CPU
              </span>
            )}
          </div>
        </form>

        {error && <ErrorNote onDismiss={() => setError("")}>{error}</ErrorNote>}
      </Card>

      {result && (
        <div className="mt-6">
          <SectionTitle hint={result.repository_id}>Indexed</SectionTitle>
          <Card>
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              <Stat label="Files" value={result.supported_files} />
              <Stat label="Chunks" value={result.chunk_stats.total_chunks} />
              <Stat
                label="Lines"
                value={result.parse_stats.total_lines.toLocaleString()}
              />
              <Stat
                label="Indexed"
                value={result.indexed ? "Yes" : "No"}
                sub={result.indexed ? `${result.chunks_indexed} vectors` : null}
              />
            </div>

            <div className="mt-5 flex flex-wrap gap-1.5 border-t border-slate-100 pt-4 dark:border-white/5">
              {Object.entries(result.language_counts).map(([lang, n]) => (
                <Badge key={lang} tone="slate">
                  {lang} {n}
                </Badge>
              ))}
            </div>

            <Button className="mt-5" onClick={() => open(result.repository_id)}>
              Open project →
            </Button>
          </Card>
        </div>
      )}

      <div className="mt-8">
        <SectionTitle hint={known.length ? `${known.length} available` : null}>
          Previously indexed
        </SectionTitle>
        <Card padded={false}>
          {known.length === 0 ? (
            <Empty title="Nothing indexed yet">
              Analyze a repository above to get started.
            </Empty>
          ) : (
            <ul className="divide-y divide-slate-100 dark:divide-white/5">
              {known.map((repo) => (
                <li
                  key={repo.repository_id}
                  className="flex items-center justify-between gap-3 px-6 py-4 transition-colors hover:bg-slate-50/70 dark:hover:bg-white/5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-base font-semibold text-slate-800 dark:text-slate-100">
                        {repo.repository || shortName(repo.repository_id)}
                      </span>
                      {repo.repository_id === currentRepo && (
                        <Badge tone="indigo">current</Badge>
                      )}
                    </div>
                    <div className="mt-1 text-sm text-slate-400 dark:text-slate-500">
                      {repo.total_chunks} chunks
                      {repo.supported_files ? ` · ${repo.supported_files} files` : ""}
                    </div>
                  </div>
                  <Button variant="secondary" onClick={() => open(repo.repository_id)}>
                    Open →
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
