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

import { useAuth } from "@/components/AuthContext";
import { getRepositoryStatus } from "@/lib/api";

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
  const { user, loading: authLoading } = useAuth();
  const [repositories, setRepositories] = useState([]);
  const [currentRepo, setCurrentRepoState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // From /api/repository/status, not /health: /health is public, so it
  // deliberately no longer says which repositories exist. This one is scoped
  // to the signed-in account by the backend.
  const loadRepositories = useCallback(async () => {
    const status = await getRepositoryStatus();
    const entries = (status?.repositories || []).map((repo) => ({
      id: repo.repository_id,
      chunks: repo.total_chunks || 0,
    }));
    setRepositories(entries);
    return entries;
  }, []);

  useEffect(() => {
    // No account means no token to call with, and nothing to show. This reset
    // is synchronous on purpose: on sign-out the previous account's list must
    // be gone before anything renders again, never one frame later.
    if (!user) {
      /* eslint-disable react-hooks/set-state-in-effect */
      setRepositories([]);
      setCurrentRepoState(null);
      setLoading(authLoading);
      /* eslint-enable react-hooks/set-state-in-effect */
      return;
    }

    setLoading(true);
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
    // params is intentionally read once - later navigation inside the app
    // should not override a selection the user made in the sidebar. It re-runs
    // when the account changes, because the repository list changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, authLoading]);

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
