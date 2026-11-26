"use client";

// Who is signed in, and the token every API call carries.
//
// The token lives in localStorage rather than an httpOnly cookie. A cookie
// would be the stronger choice - script on the page cannot read one, so an
// XSS bug cannot steal it - but it needs the API and the UI to share a site,
// and here they are two origins on two ports. This is the honest trade for a
// local project: convenient, and not what you would ship to the public web.

import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";

import {
  getMe,
  login as apiLogin,
  register as apiRegister,
  setAuthToken,
  setUnauthorizedHandler,
} from "@/lib/api";
import { clearAllCaches } from "@/lib/cache";

const TOKEN_KEY = "reposense-token";
const PUBLIC_ROUTES = ["/login", "/signup"];

const AuthContext = createContext({
  user: null,
  loading: true,
  signIn: async () => {},
  signUp: async () => {},
  signOut: () => {},
});

export const useAuth = () => useContext(AuthContext);

function readToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Private window or blocked storage: the session still works until reload.
  }
}

export function AuthProvider({ children }) {
  const router = useRouter();
  const pathname = usePathname();

  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // Restore a session on load. The token is checked against the server rather
  // than trusted: it may be expired, or signed with a key the server no
  // longer has, and both of those must land the user on the sign-in page
  // rather than in a half-working app.
  useEffect(() => {
    const token = readToken();
    // Synchronous on purpose: with no token there is nothing to wait for, and
    // leaving `loading` true for an extra frame shows "Loading..." to someone
    // who should already be looking at the sign-in form.
    if (!token) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoading(false);
      return;
    }
    setAuthToken(token);
    getMe()
      .then(setUser)
      .catch(() => {
        writeToken(null);
        setAuthToken(null);
      })
      .finally(() => setLoading(false));
  }, []);

  // Anything outside the sign-in pages requires an account.
  useEffect(() => {
    if (loading || user) return;
    if (!PUBLIC_ROUTES.includes(pathname)) router.replace("/login");
  }, [loading, user, pathname, router]);

  const adopt = useCallback((result) => {
    writeToken(result.token);
    setAuthToken(result.token);
    // Cached results belong to whoever was signed in a moment ago.
    clearAllCaches();
    setUser(result.user);
    return result;
  }, []);

  const signIn = useCallback(
    async (email, password) => adopt(await apiLogin({ email, password })),
    [adopt]
  );

  const signUp = useCallback(
    async (email, password, displayName) =>
      adopt(await apiRegister({ email, password, displayName })),
    [adopt]
  );

  // Any 401 from any call means the token is no longer good. Sign out rather
  // than leaving the user in a UI where every panel fails silently.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      writeToken(null);
      setAuthToken(null);
      clearAllCaches();
      setUser(null);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  const signOut = useCallback(() => {
    writeToken(null);
    setAuthToken(null);
    clearAllCaches();
    setUser(null);
    // Replace, not push: Back must not return to a signed-in screen.
    router.replace("/login");
  }, [router]);

  return (
    <AuthContext.Provider value={{ user, loading, signIn, signUp, signOut }}>
      {children}
    </AuthContext.Provider>
  );
}
