"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

import { useAuth } from "@/components/AuthContext";
import { shortName, useRepo } from "@/components/RepoContext";
import { ThemeToggle } from "@/components/theme";
import { getHealth } from "@/lib/api";

// Top-level nav, then the pages scoped to the selected repository.
//
// Only pages that EXIST are listed. The reference design shipped menu items
// leading to "Step 2 Placeholder" screens, which reads as unfinished - so
// Architecture gets added here when it is built, not now.
const PROJECT_PAGES = [
  { href: "/overview", label: "Overview", icon: IconGauge },
  { href: "/chat", label: "AI Insights", icon: IconSpark },
  { href: "/risk", label: "Risk Analysis", icon: IconShield },
  { href: "/readme", label: "Docs", icon: IconDoc },
  { href: "/dashboard", label: "Analytics", icon: IconChart },
];

export default function Shell({ children }) {
  const pathname = usePathname();
  const [health, setHealth] = useState(null);
  const [navOpen, setNavOpen] = useState(false);
  const { repositories, currentRepo, setCurrentRepo } = useRepo();
  const { user, signOut } = useAuth();

  // Polled, not re-fetched on every navigation. This drives only the status
  // footer, and /health has to reach Qdrant - when Qdrant is down that call
  // blocks for about four seconds on a connection timeout, which made every
  // single page change feel broken. A timer also means a dependency going
  // down is noticed while the user sits on one page, which the old version
  // could not do.
  useEffect(() => {
    let alive = true;
    const poll = () =>
      getHealth()
        .then((result) => alive && setHealth(result))
        .catch((error) => alive && setHealth({ unreachable: error.message }));

    poll();
    const timer = setInterval(poll, 30_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  // A drawer left open across navigation would cover the page just requested.
  useEffect(() => setNavOpen(false), [pathname]);

  return (
    <div className="lg:flex lg:min-h-screen">
      {/* Below lg the 288px sidebar would leave ~100px of content on a phone,
          so it becomes a drawer behind this bar. */}
      <div className="panel sticky top-0 z-30 flex items-center justify-between border-b border-black/5 px-4 py-3 lg:hidden dark:border-white/10">
        <Link href="/" className="whitespace-nowrap text-xl font-extrabold tracking-tight">
          <span className="brand-gradient">RepoSense AI</span>
        </Link>
        <div className="flex items-center gap-1">
          <ThemeToggle />
          <button
            onClick={() => setNavOpen(true)}
            aria-label="Open navigation"
            className="rounded-lg px-2 py-1 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
          >
            ☰
          </button>
        </div>
      </div>

      {navOpen && (
        <button
          aria-label="Close navigation"
          onClick={() => setNavOpen(false)}
          className="fixed inset-0 z-40 bg-slate-900/30 lg:hidden"
        />
      )}

      <aside
        className={`panel fixed inset-y-0 left-0 z-50 flex w-72 shrink-0 flex-col border-r border-black/5 transition-transform lg:static lg:z-auto lg:translate-x-0 dark:border-white/10 ${
          navOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="hidden items-start justify-between px-6 py-7 lg:flex">
          <Link href="/" className="block">
            <div className="whitespace-nowrap text-[28px] font-extrabold leading-none tracking-tight">
              <span className="brand-gradient">RepoSense AI</span>
            </div>
            <div className="mt-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-400 dark:text-slate-500">
              Repository understanding
            </div>
          </Link>
          <ThemeToggle />
        </div>

        <div className="flex items-center justify-between px-6 py-4 lg:hidden">
          <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">Menu</span>
          <button
            onClick={() => setNavOpen(false)}
            className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            aria-label="Close navigation"
          >
            ✕
          </button>
        </div>

        <nav className="scroll-thin flex-1 overflow-y-auto px-3 pb-2">
          <NavLink href="/" active={pathname === "/"} icon={IconFolder}>
            Projects
          </NavLink>

          {currentRepo && (
            <>
              <div className="mt-5 px-3.5 pb-1.5">
                <div className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-400 dark:text-slate-500">
                  Current project
                </div>
                {/* A select rather than a label: switching project is the most
                    common action here, so it should not need a detour to the
                    Projects page. */}
                <select
                  value={currentRepo}
                  onChange={(event) => setCurrentRepo(event.target.value)}
                  aria-label="Current project"
                  className="-ml-0.5 mt-1 w-full cursor-pointer appearance-none truncate bg-transparent pr-4 text-sm font-bold text-slate-800 focus:outline-none dark:text-slate-100"
                >
                  {repositories.map((repo) => (
                    <option key={repo.id} value={repo.id}>
                      {shortName(repo.id)}
                    </option>
                  ))}
                </select>
              </div>

              {PROJECT_PAGES.map((item) => (
                <NavLink
                  key={item.href}
                  href={item.href}
                  active={pathname.startsWith(item.href)}
                  icon={item.icon}
                >
                  {item.label}
                </NavLink>
              ))}
            </>
          )}
        </nav>

        <div className="border-t border-black/5 px-3 py-2 dark:border-white/10">
          <NavLink href="/settings" active={pathname.startsWith("/settings")} icon={IconCog}>
            Settings
          </NavLink>

          {user && (
            <div className="mt-1 flex items-center gap-2 rounded-xl px-3.5 py-2">
              <div
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-xs font-bold uppercase text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-200"
                aria-hidden="true"
              >
                {(user.display_name || user.email).slice(0, 1)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">
                  {user.display_name || user.email}
                </div>
                <div className="truncate text-[11px] text-slate-400 dark:text-slate-500">
                  {user.email}
                </div>
              </div>
              <button
                onClick={signOut}
                className="shrink-0 rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-200"
              >
                Sign out
              </button>
            </div>
          )}
        </div>

        <HealthFooter health={health} />
      </aside>

      <main className="min-w-0 flex-1">{children}</main>
    </div>
  );
}

function NavLink({ href, active, icon: Icon, children }) {
  return (
    <Link
      href={href}
      className={`mb-1 flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-[15px] transition-all ${
        active
          ? "bg-white font-semibold text-indigo-700 shadow-sm ring-1 ring-indigo-100 dark:bg-white/10 dark:text-indigo-200 dark:ring-white/10"
          : "text-slate-600 hover:bg-white/70 dark:text-slate-300 dark:hover:bg-white/5"
      }`}
    >
      <Icon
        className={`h-4 w-4 shrink-0 ${
          active ? "text-indigo-500 dark:text-indigo-300" : "text-slate-400 dark:text-slate-500"
        }`}
      />
      {children}
    </Link>
  );
}

function HealthFooter({ health }) {
  if (!health) {
    return <div className="border-t border-black/5 px-6 py-4 dark:border-white/10" />;
  }

  const problems = [];
  if (health.unreachable) {
    problems.push("Backend offline");
  } else {
    if (!health.qdrant?.reachable) problems.push("Qdrant offline");
    if (!health.groq?.configured) problems.push("No Groq key");
  }
  const ok = problems.length === 0;

  return (
    <div className="border-t border-black/5 px-6 py-4 dark:border-white/10">
      <div className="flex items-center gap-2">
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
            ok ? "bg-emerald-500" : "bg-amber-500"
          }`}
        />
        <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
          {ok ? "All systems ready" : problems.join(" · ")}
        </span>
      </div>

      {/* Actionable, not just a status light - each failure has a one-line fix. */}
      {!ok && (
        <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400 dark:text-slate-500">
          {health.unreachable
            ? "Run .\\run_dev.ps1 in backend/"
            : !health.qdrant?.reachable
              ? "Run docker compose up -d"
              : "Add GROQ_API_KEY to backend/.env"}
        </p>
      )}

      {ok && (
        <p className="mt-1.5 text-[11px] text-slate-400 dark:text-slate-500">
          {health.qdrant.points} vectors indexed
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ icons */
/* Inline SVG rather than an icon package: a handful of icons do not justify a
   dependency, and these inherit currentColor. */

function IconFolder({ className }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

function IconGauge({ className }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4z" />
      <path d="M13.4 10.6 18 6M4 18a9 9 0 1 1 16 0" />
    </svg>
  );
}

function IconSpark({ className }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
      <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" />
      <path d="M18 16l.8 2.2L21 19l-2.2.8L18 22l-.8-2.2L15 19l2.2-.8z" />
    </svg>
  );
}

function IconShield({ className }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      <path d="M12 3l7 3v5.5c0 4.3-2.9 8.2-7 9.5-4.1-1.3-7-5.2-7-9.5V6z" />
      <path d="M12 9v3.5M12 16h.01" />
    </svg>
  );
}

function IconDoc({ className }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h4" />
    </svg>
  );
}

function IconChart({ className }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
    </svg>
  );
}

function IconCog({ className }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </svg>
  );
}
