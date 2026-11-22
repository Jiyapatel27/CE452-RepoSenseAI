"use client";

import { createContext, useContext, useEffect, useState } from "react";

// `theme` is for logic only (e.g. deciding what toggle() does next). Anything
// VISIBLE must switch via CSS `dark:` classes, not this value: the theme is
// applied to <html> before hydration, so state-driven markup mismatches the
// server HTML. See the note on ThemeToggle.
const ThemeContext = createContext({ theme: "light", toggle: () => {} });

export const useTheme = () => useContext(ThemeContext);

/**
 * Runs before React hydrates, injected into <head>, so the correct theme is
 * on <html> at first paint. Without it a dark-mode user gets a white flash,
 * and the server-rendered markup disagrees with the client on first render.
 */
export const THEME_INIT_SCRIPT = `
(function () {
  try {
    var saved = localStorage.getItem("reposense-theme");
    var prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    document.documentElement.setAttribute(
      "data-theme",
      saved || (prefersDark ? "dark" : "light")
    );
  } catch (e) {
    document.documentElement.setAttribute("data-theme", "light");
  }
})();
`;

export function ThemeProvider({ children }) {
  // Starts as null, not "light": the real value lives on <html> (set by the
  // script above) and reading it during render would mismatch the server.
  const [theme, setTheme] = useState(null);

  useEffect(() => {
    setTheme(document.documentElement.getAttribute("data-theme") || "light");
  }, []);

  function toggle() {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    try {
      localStorage.setItem("reposense-theme", next);
    } catch {
      // Private windows and blocked site data - the theme still applies for
      // this visit, it just will not be remembered.
    }
  }

  return (
    <ThemeContext.Provider value={{ theme: theme ?? "light", toggle }}>
      {children}
    </ThemeContext.Provider>
  );
}

/**
 * Theme switcher.
 *
 * Both icons are always in the DOM and CSS picks which one shows, and the
 * label is fixed. That is deliberate: rendering the icon from React state made
 * the markup theme-dependent, and because RepoProvider suspends on
 * useSearchParams, React re-rendered this subtree after the theme effect had
 * run - so the server HTML (moon) and the client render (sun) disagreed and
 * hydration failed. With no theme-dependent rendering, a mismatch is
 * impossible, and the icon still switches instantly.
 */
export function ThemeToggle() {
  const { toggle } = useTheme();

  return (
    <button
      onClick={toggle}
      aria-label="Toggle light and dark theme"
      title="Toggle light and dark theme"
      className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
    >
      {/* Moon: shown in light mode, meaning "switch to dark". */}
      <svg
        viewBox="0 0 24 24"
        className="h-4 w-4 dark:hidden"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
      {/* Sun: shown in dark mode, meaning "switch to light". */}
      <svg
        viewBox="0 0 24 24"
        className="hidden h-4 w-4 dark:block"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      >
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
      </svg>
    </button>
  );
}
