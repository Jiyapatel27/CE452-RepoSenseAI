"use client";

// Per-repository page results that survive navigation.
//
// Every page under the sidebar unmounts as soon as the user clicks another
// one, so anything kept in component state is thrown away and recomputed on
// the way back. On the Risk page that meant re-running the entire analysis -
// four API calls and a full chunk scan - every single visit. On the README
// page it meant discarding a draft the model had just spent ten seconds
// writing, so the user had to press Generate again to get the same document.
//
// Deliberately in memory only. A hard refresh clears it, which is the right
// default for derived data: it can never silently serve a stale result from a
// previous session. Anything that genuinely must outlive the tab belongs in
// the database, the way security scans do.

const store = new Map();

const key = (kind, repositoryId) => `${kind}:${repositoryId}`;

export function getCached(kind, repositoryId) {
  if (!repositoryId) return null;
  return store.get(key(kind, repositoryId)) ?? null;
}

/** Stores and returns the value, so a caller can cache and use in one line. */
export function setCached(kind, repositoryId, value) {
  if (repositoryId) store.set(key(kind, repositoryId), value);
  return value;
}

/**
 * Drop everything held for one repository.
 *
 * Called when a repository is re-analysed: its files, chunks and vectors have
 * all just been replaced, so every cached result derived from the old copy is
 * wrong. Without this, re-importing a project would keep showing the previous
 * import's health checks.
 */
export function clearRepoCache(repositoryId) {
  if (!repositoryId) return;
  const suffix = `:${repositoryId}`;
  for (const existing of [...store.keys()]) {
    if (existing.endsWith(suffix)) store.delete(existing);
  }
}

/** Drop everything. Called on sign-in and sign-out: cached results belong to
 *  the account that fetched them, and must never survive into another one. */
export function clearAllCaches() {
  store.clear();
}
