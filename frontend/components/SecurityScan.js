"use client";

// Step 14: Semgrep results on the Risk Analysis page.
//
// Deliberately a separate section from the six repository-health checks above
// it. Those are instant, deterministic rules about project hygiene. This runs
// a static analyser that takes a minute or more, can be absent entirely, and
// reports POTENTIAL issues - Semgrep Community Edition reads one file at a
// time, so it both misses real problems and flags safe code. Every label here
// says so.

import { useCallback, useEffect, useState } from "react";

import { Badge, Button, Card, ErrorNote, SectionTitle, Spinner } from "@/components/ui";
import { getCached, setCached } from "@/lib/cache";
import {
  getLatestSecurityScan,
  getSecurityHistory,
  getSecurityStatus,
  runSecurityScan,
} from "@/lib/api";

const SEVERITY = {
  high: {
    tone: "red",
    label: "high",
    edge: "bg-rose-400 dark:bg-rose-500",
    dot: "bg-rose-500",
  },
  medium: {
    tone: "amber",
    label: "medium",
    edge: "bg-amber-400 dark:bg-amber-500",
    dot: "bg-amber-500",
  },
  low: {
    tone: "slate",
    label: "low",
    edge: "bg-slate-300 dark:bg-slate-600",
    dot: "bg-slate-400",
  },
};

function timeAgo(iso) {
  if (!iso) return "";
  const then = new Date(iso.endsWith("Z") || iso.includes("+") ? iso : `${iso}Z`);
  const seconds = Math.max(0, (Date.now() - then.getTime()) / 1000);
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

export default function SecurityScan({ repositoryId }) {
  const [status, setStatus] = useState(null);
  const [scan, setScan] = useState(null);
  const [history, setHistory] = useState([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [category, setCategory] = useState("All");
  const [severity, setSeverity] = useState("All");
  const [expanded, setExpanded] = useState(null);

  useEffect(() => {
    getSecurityStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  const load = useCallback(async (id) => {
    setError("");
    setCategory("All");
    setSeverity("All");

    // Show the previous answer for this repository straight away. Without it
    // the card fell back to "has not been scanned" while the request was in
    // flight, which is a false statement, not a loading state.
    const cached = getCached("security", id);
    setScan(cached?.scan ?? null);
    setHistory(cached?.history ?? []);
    if (cached) return;

    setLoading(true);
    try {
      const [latest, past] = await Promise.all([
        getLatestSecurityScan(id),
        getSecurityHistory(id).catch(() => null),
      ]);
      setScan(latest);
      setHistory(past?.scans || []);
      setCached("security", id, { scan: latest, history: past?.scans || [] });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (repositoryId) load(repositoryId);
  }, [repositoryId, load]);

  async function scanNow() {
    if (!repositoryId || busy) return;
    setBusy(true);
    setError("");
    try {
      const fresh = await runSecurityScan({ repositoryId });
      setScan(fresh);
      setCategory("All");
      setSeverity("All");
      const past =
        (await getSecurityHistory(repositoryId).catch(() => null))?.scans || [];
      setHistory(past);
      setCached("security", repositoryId, { scan: fresh, history: past });
    } catch (err) {
      setError(err.message);
      // The backend records a failed scan, so the history should show it.
      setHistory((await getSecurityHistory(repositoryId).catch(() => null))?.scans || []);
    } finally {
      setBusy(false);
    }
  }

  const findings = scan?.findings || [];
  const visible = findings.filter(
    (f) =>
      (category === "All" || f.category === category) &&
      (severity === "All" || f.severity === severity)
  );
  const activeCategories = Object.entries(scan?.category_counts || {}).filter(
    ([, count]) => count > 0
  );

  return (
    <div className="mt-10">
      <SectionTitle
        hint={status?.installed ? `Semgrep ${status.version}` : "Semgrep"}
      >
        Security Risk Assessment
      </SectionTitle>

      {error && <ErrorNote onDismiss={() => setError("")}>{error}</ErrorNote>}

      {status && !status.installed ? (
        <NotInstalled hint={status.install_hint} />
      ) : (
        <>
          <Card className="mb-4">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">
                  {scan
                    ? headline(scan)
                    : loading
                      ? "Loading the last scan…"
                      : "This repository has not been scanned"}
                </h3>
                <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-500 dark:text-slate-400">
                  Semgrep searches the code for patterns associated with
                  injection, authentication, access control, misconfiguration
                  and data exposure. It reads one file at a time, so results are{" "}
                  <strong className="font-semibold text-slate-700 dark:text-slate-200">
                    potential issues to review
                  </strong>
                  , not confirmed vulnerabilities — and it will miss things.
                </p>

                {scan?.status === "completed" && (
                  <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    <Badge tone={scan.severity_counts.high ? "red" : "slate"}>
                      {scan.severity_counts.high} high
                    </Badge>
                    <Badge tone={scan.severity_counts.medium ? "amber" : "slate"}>
                      {scan.severity_counts.medium} medium
                    </Badge>
                    <Badge tone="slate">{scan.severity_counts.low} low</Badge>
                    <span className="text-xs text-slate-400 dark:text-slate-500">
                      {scan.files_scanned} file
                      {scan.files_scanned === 1 ? "" : "s"} ·{" "}
                      {scan.rules_matched} rule
                      {scan.rules_matched === 1 ? "" : "s"} matched ·{" "}
                      {(scan.duration_ms / 1000).toFixed(0)}s ·{" "}
                      {timeAgo(scan.finished_at)}
                    </span>
                  </div>
                )}
              </div>

              <Button onClick={scanNow} disabled={busy || !repositoryId}>
                {busy ? "Scanning…" : scan ? "Re-scan" : "Run Scan"}
              </Button>
            </div>

            {busy && (
              <div className="mt-4 flex items-center gap-3 border-t border-slate-100 pt-4 dark:border-white/5">
                <Spinner className="h-4 w-4 text-indigo-500" />
                <span className="text-sm text-slate-500 dark:text-slate-400">
                  Running Semgrep — this takes a minute or more on a large
                  repository. Leave the page open.
                </span>
              </div>
            )}

            {/* Zero findings over zero files is not a clean result. */}
            {scan?.status === "completed" && scan.files_scanned === 0 && (
              <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                No files were analysed, so this is not a clean result — there
                was simply nothing to scan. Re-import the repository.
              </p>
            )}

            {scan?.status === "failed" && (
              <p className="mt-4 rounded-lg bg-rose-50 px-3 py-2 text-xs leading-relaxed text-rose-800 dark:bg-rose-500/10 dark:text-rose-200">
                The last scan failed: {scan.error_message || "no detail recorded"}
              </p>
            )}

            {scan?.partial_errors?.length > 0 && (
              <p className="mt-3 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
                {scan.partial_errors.length} file
                {scan.partial_errors.length === 1 ? "" : "s"} could not be parsed
                and {scan.partial_errors.length === 1 ? "was" : "were"} skipped,
                so coverage is incomplete.
              </p>
            )}
          </Card>

          {scan?.status === "completed" && findings.length > 0 && (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <Filter
                  label="Category"
                  options={["All", ...activeCategories.map(([name]) => name)]}
                  counts={Object.fromEntries(activeCategories)}
                  total={findings.length}
                  value={category}
                  onChange={setCategory}
                />
                <span className="mx-1 hidden h-4 w-px bg-slate-200 sm:block dark:bg-white/10" />
                <Filter
                  label="Severity"
                  options={["All", "high", "medium", "low"]}
                  counts={scan.severity_counts}
                  total={findings.length}
                  value={severity}
                  onChange={setSeverity}
                />
              </div>

              <div className="space-y-2.5">
                {visible.map((finding, index) => (
                  <FindingCard
                    key={finding.fingerprint || index}
                    finding={finding}
                    open={expanded === (finding.fingerprint || index)}
                    onToggle={() =>
                      setExpanded(
                        expanded === (finding.fingerprint || index)
                          ? null
                          : finding.fingerprint || index
                      )
                    }
                  />
                ))}
                {visible.length === 0 && (
                  <Card>
                    <p className="text-sm text-slate-500 dark:text-slate-400">
                      No findings match this filter.
                    </p>
                  </Card>
                )}
              </div>
            </>
          )}

          {scan?.status === "completed" &&
            findings.length === 0 &&
            scan.files_scanned > 0 && (
              <Card>
                <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                  Semgrep flagged nothing across {scan.files_scanned} files.
                  That is a good sign, but not proof the code is secure — these
                  rules cover known patterns only.
                </p>
              </Card>
            )}

          {history.length > 1 && (
            <details className="mt-4">
              <summary className="cursor-pointer text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300">
                Scan history ({history.length})
              </summary>
              <ul className="mt-2 divide-y divide-slate-100 rounded-lg bg-slate-50/60 dark:divide-white/5 dark:bg-white/5">
                {history.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                  >
                    <span className="text-slate-500 dark:text-slate-400">
                      {timeAgo(item.finished_at)}
                    </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {item.status === "failed" ? (
                        <span className="text-rose-600 dark:text-rose-300">failed</span>
                      ) : (
                        <>
                          {item.total_findings} findings · {item.files_scanned} files ·{" "}
                          {(item.duration_ms / 1000).toFixed(0)}s
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          <p className="mt-4 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
            Scanned with Semgrep Community Edition
            {scan?.configs ? ` using ${scan.configs}` : ""}. Findings are
            pattern matches: some are false positives, and a clean scan is not a
            security guarantee. Check each one against the code before acting.
          </p>
        </>
      )}
    </div>
  );
}

function headline(scan) {
  if (scan.status === "failed") return "The last scan did not finish";
  if (scan.files_scanned === 0) return "Nothing was scanned";
  if (scan.total_findings === 0) return "No patterns flagged";
  const high = scan.severity_counts.high;
  if (high > 0) {
    return `${high} high-severity finding${high === 1 ? "" : "s"} to review`;
  }
  return `${scan.total_findings} finding${
    scan.total_findings === 1 ? "" : "s"
  } to review`;
}

function Filter({ label, options, counts, total, value, onChange }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {/* Both rows offer an "All", so without this the toolbar reads
          "All 3 ... All 3" and neither one says what it clears. */}
      <span className="mr-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
        {label}
      </span>
      {options.map((option) => {
        const count = option === "All" ? total : counts[option] ?? 0;
        const active = value === option;
        return (
          <button
            key={option}
            onClick={() => onChange(option)}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
              active
                ? "bg-indigo-600 text-white"
                : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-white/10 dark:text-slate-300 dark:hover:bg-white/15"
            }`}
          >
            {option} <span className="opacity-70">{count}</span>
          </button>
        );
      })}
    </div>
  );
}

function FindingCard({ finding, open, onToggle }) {
  const level = SEVERITY[finding.severity] || SEVERITY.low;

  return (
    <Card padded={false} className="overflow-hidden">
      <div className="flex">
        <div className={`w-1 shrink-0 ${level.edge}`} aria-hidden="true" />
        <div className="min-w-0 flex-1 px-4 py-3">
          <button
            onClick={onToggle}
            className="flex w-full items-start justify-between gap-3 text-left"
          >
            <span className="min-w-0">
              <span className="flex items-center gap-2">
                <span className={`h-2 w-2 shrink-0 rounded-full ${level.dot}`} />
                <span className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">
                  {finding.category}
                </span>
                {finding.confidence && (
                  <span className="text-[10px] uppercase tracking-wide text-slate-400 dark:text-slate-500">
                    {finding.confidence} confidence
                  </span>
                )}
              </span>
              <span className="mt-1 block break-all font-mono text-xs text-slate-500 dark:text-slate-400">
                {finding.file_path}:{finding.start_line}
              </span>
            </span>
            <Badge tone={level.tone}>{level.label}</Badge>
          </button>

          <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            {open ? finding.message : truncate(finding.message, 150)}
          </p>

          {open && (
            <div className="mt-3 space-y-3 border-t border-slate-100 pt-3 dark:border-white/5">
              {finding.code_snippet && (
                <Block label="Code">
                  <pre className="scroll-thin overflow-x-auto rounded-lg bg-slate-50 p-2.5 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-white/5 dark:text-slate-200">
                    {finding.code_snippet}
                  </pre>
                </Block>
              )}
              {finding.recommendation && (
                <Block label="Semgrep's suggested fix">
                  <pre className="scroll-thin overflow-x-auto rounded-lg bg-emerald-50 p-2.5 font-mono text-[11px] leading-relaxed text-emerald-900 dark:bg-emerald-500/10 dark:text-emerald-200">
                    {finding.recommendation}
                  </pre>
                </Block>
              )}
              <dl className="grid gap-1.5 text-xs sm:grid-cols-2">
                <Meta label="Rule" value={finding.check_id} mono />
                {finding.cwe && <Meta label="CWE" value={finding.cwe} />}
                {finding.owasp && <Meta label="OWASP" value={finding.owasp} />}
              </dl>
            </div>
          )}

          {!open && (
            <button
              onClick={onToggle}
              className="mt-1.5 text-xs font-medium text-indigo-600 hover:underline dark:text-indigo-300"
            >
              Show details
            </button>
          )}
        </div>
      </div>
    </Card>
  );
}

function truncate(text, max) {
  return !text || text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`;
}

function Block({ label, children }) {
  return (
    <div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
        {label}
      </div>
      {children}
    </div>
  );
}

function Meta({ label, value, mono = false }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
        {label}
      </dt>
      <dd
        className={`break-all text-slate-600 dark:text-slate-300 ${
          mono ? "font-mono text-[11px]" : ""
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

function NotInstalled({ hint }) {
  return (
    <Card>
      <h3 className="text-base font-bold text-slate-800 dark:text-slate-100">
        Semgrep is not installed
      </h3>
      <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-slate-500 dark:text-slate-400">
        Security scanning needs the Semgrep CLI. The six repository health
        checks above do not, and still work.
      </p>
      <pre className="scroll-thin mt-3 overflow-x-auto rounded-lg bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700 dark:bg-white/5 dark:text-slate-200">
        {hint ||
          "python -m venv backend/.venv-semgrep\nbackend/.venv-semgrep/Scripts/python.exe -m pip install semgrep"}
      </pre>
    </Card>
  );
}
