"use client";

// Shared by /login and /signup. One component because the two forms differ
// only in their labels and one extra field - duplicating them would let the
// two drift apart, which is how a sign-up page ends up with weaker validation
// than the sign-in page beside it.

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { useAuth } from "@/components/AuthContext";
import { Button, Card, ErrorNote, Input, Spinner } from "@/components/ui";

export default function AuthForm({ mode }) {
  const isSignUp = mode === "signup";
  const router = useRouter();
  const { signIn, signUp } = useAuth();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [claimed, setClaimed] = useState(null);

  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = isSignUp
        ? await signUp(email, password, displayName)
        : await signIn(email, password);

      // The very first account adopts everything indexed before sign-in
      // existed. Worth saying out loud, so the repositories appearing in the
      // sidebar are not a surprise.
      const total = Object.values(result?.claimed || {}).reduce((a, b) => a + b, 0);
      if (total > 0) {
        // Shown until the user clicks on. It auto-dismissed at first, which
        // meant the one person who needed to read it - the owner of all that
        // existing work - could miss it entirely.
        setClaimed(result.claimed);
        return;
      }
      router.replace("/");
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  if (claimed) {
    return (
      <Card>
        <h2 className="text-lg font-bold text-slate-800 dark:text-slate-100">
          Welcome — your account is ready
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          This is the first account on this server, so it has adopted the work
          that was already here:{" "}
          <strong className="font-semibold">
            {claimed.repositories} repositories
          </strong>{" "}
          and{" "}
          <strong className="font-semibold">
            {claimed.conversations} conversations
          </strong>
          .
        </p>
        <p className="mt-2 text-xs text-slate-400 dark:text-slate-500">
          Accounts created after this one start empty, and cannot see any of
          it.
        </p>
        <Button className="mt-5" onClick={() => router.replace("/")}>
          Continue to Projects →
        </Button>
      </Card>
    );
  }

  return (
    <Card className="p-6 sm:p-7">
      <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">
        {isSignUp ? "Create an account" : "Sign in"}
      </h1>
      <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
        {isSignUp
          ? "Your repositories, chats and scans stay private to your account."
          : "Welcome back."}
      </p>

      <form onSubmit={submit} className="mt-6">
        {isSignUp && (
          <label className="mb-4 block">
            <span className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">
              Name <span className="font-normal text-slate-400">(optional)</span>
            </span>
            <Input
              className="py-2.5"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Jiya"
              autoComplete="name"
            />
          </label>
        )}

        <label className="mb-4 block">
          <span className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">
            Email
          </span>
          <Input
            className="py-2.5"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            required
          />
        </label>

        <label className="block">
          <span className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">
            Password
          </span>
          <Input
            className="py-2.5"
            type={show ? "text" : "password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={isSignUp ? "At least 8 characters" : ""}
            autoComplete={isSignUp ? "new-password" : "current-password"}
            required
          />
        </label>

        <button
          type="button"
          onClick={() => setShow(!show)}
          className="mt-2 text-xs text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-700 dark:text-slate-400 dark:decoration-slate-600 dark:hover:text-slate-200"
        >
          {show ? "Hide password" : "Show password"}
        </button>

        {isSignUp && (
          <p className="mt-3 text-xs leading-relaxed text-slate-400 dark:text-slate-500">
            A long passphrase beats a short complicated one. Your password is
            stored only as a salted PBKDF2 hash — it cannot be read back, and
            it is never logged.
          </p>
        )}

        {error && <ErrorNote onDismiss={() => setError("")}>{error}</ErrorNote>}

        <Button
          type="submit"
          disabled={busy || !email.trim() || !password}
          className="mt-6 w-full justify-center py-2.5"
        >
          {busy && <Spinner />}
          {busy
            ? isSignUp
              ? "Creating account…"
              : "Signing in…"
            : isSignUp
              ? "Create account"
              : "Sign in"}
        </Button>
      </form>

      <p className="mt-5 text-center text-sm text-slate-500 dark:text-slate-400">
        {isSignUp ? "Already have an account? " : "No account yet? "}
        <Link
          href={isSignUp ? "/login" : "/signup"}
          className="font-medium text-indigo-600 hover:underline dark:text-indigo-300"
        >
          {isSignUp ? "Sign in" : "Create one"}
        </Link>
      </p>
    </Card>
  );
}
