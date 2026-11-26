"use client";

// The sidebar is scoped to one repository ("CURRENT PROJECT"), and every page
// under it reads the same selection. Holding that in one context avoids each
// page fetching the list and keeping its own copy, which previously let the
// Chat page and the Dashboard disagree about which repo was selected.

import { useSearchParams } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";

import { getHealth } from "@/lib/api";

const RepoContext = createContext({
  repositories: [],
  currentRepo: null,
  setCurrentRepo: () => {},
  refresh: async () => {},
  loading: true,
  error: "",
});

export const useRepo = () => useContext(RepoContext);

const STORAGE_KEY = "reposense-current-repo";

/** Last path segment: "jiya2406__weatherwise" -> "weatherwise". */
export function shortName(repositoryId) {
  if (!repositoryId) return "";
  const parts = repositoryId.split("__");
  return parts.length > 1 ? parts.slice(1).join("__") : repositoryId;
}

export function RepoProvider({ children }) {
  const params = useSearchParams();
  const [repositories, setRepositories] = useState([]);
  const [currentRepo, setCurrentRepoState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Qdrant is the authority on what can actually be searched, so the list
  // comes from there rather than from the in-memory store.
  const loadRepositories = useCallback(async () => {
    const health = await getHealth();
    const entries = Object.entries(health?.qdrant?.repositories || {}).map(
      ([id, chunks]) => ({ id, chunks })
    );
    setRepositories(entries);
    return entries;
  }, []);

  useEffect(() => {
    // set-state-in-effect is a false positive here: loadRepositories awaits
    // getHealth() before it touches state, so nothing is set synchronously
    // while this effect runs. The rule simply cannot see past the call.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadRepositories()
      .then((entries) => {
        // Precedence: ?repo= in the URL (a shared link), then the last choice,
        // then the biggest repository so a first visit is never empty.
        let saved = null;
        try {
          saved = localStorage.getItem(STORAGE_KEY);
        } catch {
          // Blocked site data - fall through to the default.
        }
        const fromUrl = params.get("repo");
        const known = (id) => entries.some((entry) => entry.id === id);
        const biggest = [...entries].sort((a, b) => b.chunks - a.chunks)[0];

        setCurrentRepoState(
          (known(fromUrl) && fromUrl) ||
            (known(saved) && saved) ||
            biggest?.id ||
            null
        );
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
    // params is intentionally read once on mount - later navigation inside the
    // app should not override a selection the user made in the sidebar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setCurrentRepo = useCallback((id) => {
    setCurrentRepoState(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
      // Not remembered across visits; still correct for this one.
    }
  }, []);

  /**
   * Re-read the repository list, then optionally select one of them.
   *
   * The sidebar renders one <option> per known repository, and that list was
   * previously fetched once when the provider mounted. A repository analysed
   * after that point had no <option> to match, so the <select> fell back to
   * displaying a different entry and the sidebar went on naming the previous
   * project until the page was reloaded by hand.
   */
  const refresh = useCallback(
    async (selectId) => {
      try {
        await loadRepositories();
      } catch {
        // The list is a convenience. A failed refresh must not discard the
        // selection the caller is making.
      }
      if (selectId) setCurrentRepo(selectId);
    },
    [loadRepositories, setCurrentRepo]
  );

  return (
    <RepoContext.Provider
      value={{
        repositories,
        currentRepo,
        setCurrentRepo,
        refresh,
        loading,
        error,
      }}
    >
      {children}
    </RepoContext.Provider>
  );
}
