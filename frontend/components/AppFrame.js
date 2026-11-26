"use client";

// Decides which chrome the page gets.
//
// The sign-in pages must not render the sidebar: it lists repositories and
// names the current project, none of which exist before someone signs in.

import Link from "next/link";
import { usePathname } from "next/navigation";

import { useAuth } from "@/components/AuthContext";
import Shell from "@/components/Shell";
import { ThemeToggle } from "@/components/theme";

const PUBLIC_ROUTES = ["/login", "/signup"];

export default function AppFrame({ children }) {
  const pathname = usePathname();
  const { user, loading } = useAuth();
  const isPublic = PUBLIC_ROUTES.includes(pathname);

  if (isPublic) {
    return (
      <div className="relative flex min-h-screen flex-col">
        {/* The toggle floats in the corner so it does not pull the brand off
            centre - the brand belongs directly above the card, not beside it. */}
        <div className="absolute right-4 top-4 sm:right-6 sm:top-6">
          <ThemeToggle />
        </div>

        <main className="flex flex-1 items-start justify-center px-4 pb-16 pt-12 sm:items-center sm:pt-0">
          <div className="w-full max-w-md">
            <div className="mb-7 text-center">
              <Link href="/login" className="inline-block">
                <span className="brand-gradient whitespace-nowrap text-4xl font-extrabold tracking-tight">
                  RepoSense AI
                </span>
              </Link>
              <div className="mt-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-400 dark:text-slate-500">
                Repository understanding
              </div>
            </div>
            {children}
          </div>
        </main>
      </div>
    );
  }

  // Restoring a session, or being redirected to /login. Render nothing rather
  // than a flash of the empty app - the redirect is already in flight.
  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-sm text-slate-400 dark:text-slate-500">
          {loading ? "Loading…" : "Redirecting to sign in…"}
        </div>
      </div>
    );
  }

  return <Shell>{children}</Shell>;
}
