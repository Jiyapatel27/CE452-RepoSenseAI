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
      <div className="flex min-h-screen flex-col">
        <header className="flex items-center justify-between px-5 py-5 sm:px-8">
          <Link href="/login" className="whitespace-nowrap text-xl font-extrabold tracking-tight">
            <span className="brand-gradient">RepoSense AI</span>
          </Link>
          <ThemeToggle />
        </header>
        <main className="flex flex-1 items-start justify-center px-4 pb-16 pt-4 sm:items-center sm:pt-0">
          <div className="w-full max-w-md">{children}</div>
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
