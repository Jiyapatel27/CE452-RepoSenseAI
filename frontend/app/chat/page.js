"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import AnswerText from "@/components/AnswerText";
import { shortName, useRepo } from "@/components/RepoContext";
import {
  Badge,
  Button,
  Empty,
  ErrorNote,
  FilePath,
  Input,
  Spinner,
} from "@/components/ui";
import {
  deleteConversation,
  getConversation,
  listConversations,
  sendMessage,
  startConversation,
} from "@/lib/api";

const SUGGESTIONS = [
  "Where is authentication implemented?",
  "Where is the database connection initialized?",
  "Which files handle API requests?",
  "How is a user created?",
];

export default function ChatPage() {
  // The repository now comes from the sidebar, so this page no longer keeps
  // its own copy - the two could previously disagree about the selection.
  const { currentRepo, loading: repoLoading } = useRepo();

  // Other pages hand a question over through `?q=`. It is pre-filled rather
  // than sent, so a reload cannot fire the same request again and the wording
  // stays editable.
  const searchParams = useSearchParams();
  const handedOver = searchParams.get("q");
  const prefilled = useRef(false);

  const [conversations, setConversations] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);

  const threadRef = useRef(null);

  useEffect(() => {
    if (!handedOver || prefilled.current) return;
    prefilled.current = true;
    setQuestion(handedOver);
  }, [handedOver]);

  useEffect(() => {
    if (!currentRepo) return;
    listConversations(currentRepo)
      .then((data) => setConversations(data.conversations))
      .catch(() => setConversations([]));
    // Switching repository invalidates the open thread - it belongs to the
    // previous one.
    setActiveId(null);
    setMessages([]);
    setError("");
  }, [currentRepo]);

  // Keep the newest message in view as the thread grows.
  useEffect(() => {
    threadRef.current?.scrollTo({
      top: threadRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages, busy]);

  async function openConversation(id) {
    setError("");
    setActiveId(id);
    setMessages([]);
    setHistoryOpen(false);
    try {
      const data = await getConversation(id);
      setMessages(data.messages);
    } catch (err) {
      setError(err.message);
    }
  }

  async function ask(text) {
    const trimmed = (text ?? question).trim();
    if (!trimmed || busy) return;

    setBusy(true);
    setError("");
    setQuestion("");

    // Show the question immediately; the stored version replaces this
    // optimistic entry once the answer arrives.
    const pending = {
      id: `pending-${Date.now()}`,
      role: "user",
      content: trimmed,
      sources: [],
    };
    setMessages((current) => [...current, pending]);

    try {
      const data = activeId
        ? await sendMessage({ conversationId: activeId, question: trimmed })
        : await startConversation({ repositoryId: currentRepo, question: trimmed });

      setActiveId(data.conversation.id);
      // Re-read the thread so ids and metadata match the server exactly.
      const full = await getConversation(data.conversation.id);
      setMessages(full.messages);

      const list = await listConversations(currentRepo);
      setConversations(list.conversations);
    } catch (err) {
      setError(err.message);
      setMessages((current) => current.filter((m) => m.id !== pending.id));
    } finally {
      setBusy(false);
    }
  }

  async function removeConversation(id, event) {
    event.stopPropagation();
    try {
      await deleteConversation(id);
      setConversations((current) => current.filter((c) => c.id !== id));
      if (activeId === id) {
        setActiveId(null);
        setMessages([]);
      }
    } catch (err) {
      setError(err.message);
    }
  }

  if (repoLoading) {
    return <div className="p-8 text-sm text-slate-400 dark:text-slate-500">Loading…</div>;
  }

  if (!currentRepo) {
    return (
      <div className="p-8">
        <Empty title="No repository indexed">
          Import one from the Projects page, then come back to ask questions.
        </Empty>
        <div className="mt-4 text-center">
          <Link href="/">
            <Button>Go to Projects</Button>
          </Link>
        </div>
      </div>
    );
  }

  return (
    // The mobile app bar takes ~49px, so a plain h-screen would push the
    // composer off the bottom on a phone.
    <div className="flex h-[calc(100vh-49px)] lg:h-screen">
      {historyOpen && (
        <button
          aria-label="Close history"
          onClick={() => setHistoryOpen(false)}
          className="fixed inset-0 z-20 bg-slate-900/30 md:hidden"
        />
      )}

      {/* ---------------- history ---------------- */}
      <div
        className={`panel fixed inset-y-0 left-0 z-30 flex w-64 shrink-0 flex-col border-r border-black/5 transition-transform md:static md:z-auto md:translate-x-0 dark:border-white/10 ${
          historyOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="border-b border-black/5 p-3 dark:border-white/10">
          <Button
            size="sm"
            variant="secondary"
            className="w-full"
            onClick={() => {
              setActiveId(null);
              setMessages([]);
              setError("");
              setHistoryOpen(false);
            }}
          >
            ＋ New chat
          </Button>
        </div>

        <div className="scroll-thin flex-1 overflow-y-auto p-2">
          <div className="px-2 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
            History
          </div>
          {conversations.length === 0 ? (
            <p className="px-2 py-3 text-xs text-slate-400 dark:text-slate-500">
              No conversations yet.
            </p>
          ) : (
            conversations.map((c) => (
              <button
                key={c.id}
                onClick={() => openConversation(c.id)}
                className={`group mb-0.5 block w-full rounded-lg px-2.5 py-2 text-left transition-colors ${
                  activeId === c.id
                    ? "bg-indigo-50 dark:bg-indigo-500/15"
                    : "hover:bg-black/5 dark:hover:bg-white/5"
                }`}
              >
                <div className="flex items-start justify-between gap-1">
                  <span
                    className={`line-clamp-2 text-xs ${
                      activeId === c.id
                        ? "font-medium text-indigo-800 dark:text-indigo-200"
                        : "text-slate-700 dark:text-slate-300"
                    }`}
                  >
                    {c.title}
                  </span>
                  <span
                    onClick={(e) => removeConversation(c.id, e)}
                    className="text-slate-300 opacity-0 transition-opacity hover:text-rose-500 group-hover:opacity-100 dark:text-slate-600"
                    title="Delete"
                  >
                    ✕
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400 dark:text-slate-500">
                  {Math.floor(c.message_count / 2)} question
                  {c.message_count === 2 ? "" : "s"}
                </div>
              </button>
            ))
          )}
        </div>
      </div>

      {/* ---------------- thread ---------------- */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-black/5 px-4 py-2 md:hidden dark:border-white/10">
          <button
            onClick={() => setHistoryOpen(true)}
            className="rounded-lg px-2.5 py-1 text-xs text-slate-600 ring-1 ring-slate-300 dark:text-slate-300 dark:ring-white/15"
          >
            ☰ History
          </button>
          <span className="truncate text-xs text-slate-400 dark:text-slate-500">
            {shortName(currentRepo)}
          </span>
        </div>

        <div ref={threadRef} className="scroll-thin flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-4 py-6 sm:px-8 sm:py-8">
            {messages.length === 0 ? (
              <div className="pt-10">
                <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-50">
                  Ask about {shortName(currentRepo)}
                </h1>
                <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
                  Answers come only from this repository&apos;s code. If it
                  isn&apos;t there, you&apos;ll be told so.
                </p>
                <div className="mt-6 grid gap-2">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      onClick={() => ask(s)}
                      className="surface surface-hover px-3.5 py-3 text-left text-sm text-slate-600 dark:text-slate-300"
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                {messages.map((message) => (
                  <Turn key={message.id} message={message} />
                ))}
                {busy && (
                  <div className="flex items-center gap-2 text-sm text-slate-400 dark:text-slate-500">
                    <Spinner />
                    Searching the codebase…
                  </div>
                )}
              </div>
            )}
            {error && <ErrorNote onDismiss={() => setError("")}>{error}</ErrorNote>}
          </div>
        </div>

        <div className="panel border-t border-black/5 px-4 py-3 sm:px-8 sm:py-4 dark:border-white/10">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              ask();
            }}
            className="mx-auto flex max-w-3xl gap-2"
          >
            <Input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={
                activeId ? "Ask a follow-up…" : "Ask a question about the code…"
              }
              disabled={busy}
              autoFocus={Boolean(handedOver)}
            />
            <Button type="submit" disabled={busy || !question.trim()}>
              Ask
            </Button>
          </form>
          {handedOver && !activeId && messages.length === 0 && (
            <p className="mx-auto mt-2 max-w-3xl text-[11px] text-indigo-500 dark:text-indigo-300">
              Question filled in for you — edit it if you like, then press
              Ask.
            </p>
          )}
          {activeId && (
            <p className="mx-auto mt-2 max-w-3xl text-[11px] text-slate-400 dark:text-slate-500">
              Follow-ups use the conversation for context — you can say
              &ldquo;it&rdquo; or &ldquo;that file&rdquo;.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Turn({ message }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2.5 text-sm text-white">
          {message.content}
        </div>
      </div>
    );
  }

  const cited = (message.sources || []).filter((s) => s.cited);

  return (
    <div className="animate-rise">
      <div className="surface rounded-bl-sm px-4 py-3.5">
        <AnswerText text={message.content} />

        {message.truncated && (
          <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
            This answer hit the length limit and may be cut off. Try a narrower
            question.
          </p>
        )}

        {cited.length > 0 && (
          <div className="mt-4 border-t border-slate-100 pt-3 dark:border-white/5">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400 dark:text-slate-500">
              Relevant files
            </div>
            <div className="flex flex-wrap gap-1.5">
              {cited.map((source, index) => (
                <FilePath key={index}>
                  {source.file_path}
                  {source.start_line ? `:${source.start_line}` : ""}
                </FilePath>
              ))}
            </div>
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2 text-[11px] text-slate-400 dark:text-slate-500">
          {message.refused && <Badge tone="amber">not found in repo</Badge>}
          {message.model && <span>{message.model}</span>}
          {message.context_chunks != null && <span>· {message.context_chunks} chunks</span>}
          {message.elapsed_ms != null && (
            <span>· {(message.elapsed_ms / 1000).toFixed(1)}s</span>
          )}
        </div>

        {/* The rewritten question explains why a follow-up retrieved what it did. */}
        {message.resolved_question && (
          <details className="mt-2">
            <summary className="cursor-pointer text-[11px] text-slate-400 dark:text-slate-500">
              Searched for a rewritten question
            </summary>
            <p className="mt-1 text-xs italic text-slate-500 dark:text-slate-400">
              “{message.resolved_question}”
            </p>
          </details>
        )}
      </div>
    </div>
  );
}
