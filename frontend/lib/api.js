// Client for the RepoSense AI backend.
//
// The backend has two error shapes and the UI needs a readable message from
// both:
//   * our own errors -> { error, message, detail }
//   * FastAPI 422s   -> { detail: [ { loc, msg, type }, ... ] }

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

function readError(status, data) {
  if (data && typeof data.message === "string") {
    return data.detail ? `${data.message} (${data.detail})` : data.message;
  }
  if (Array.isArray(data?.detail)) {
    return data.detail.map((d) => d.msg).join("; ");
  }
  if (typeof data?.detail === "string") return data.detail;
  return `Request failed with status ${status}`;
}

// Held in a module variable so every call picks it up without each caller
// having to pass it. AuthContext owns it; this module only reads it.
let authToken = null;

export function setAuthToken(token) {
  authToken = token || null;
}

/** Called when the server rejects our token, so the UI can sign out. */
let onUnauthorized = () => {};
export function setUnauthorizedHandler(handler) {
  onUnauthorized = handler || (() => {});
}

async function request(path, { method = "GET", body, skipAuth = false } = {}) {
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  if (authToken && !skipAuth) headers.Authorization = `Bearer ${authToken}`;

  let response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method,
      headers: Object.keys(headers).length ? headers : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    // fetch only rejects on network-level failures, which in practice means
    // the backend is not running.
    throw new Error(
      `Cannot reach the backend at ${API_URL}. Is the server running?`
    );
  }

  if (response.status === 204) return null;

  const data = await response.json().catch(() => null);
  if (response.status === 401 && !skipAuth) {
    // An expired or revoked token. Tell the app to sign out rather than
    // leaving the user clicking a UI where nothing will ever load.
    onUnauthorized();
  }
  if (!response.ok) throw new Error(readError(response.status, data));
  return data;
}

// ------------------------------------------------------------------ auth
export const register = ({ email, password, displayName = "" }) =>
  request("/api/auth/register", {
    method: "POST",
    body: { email, password, display_name: displayName },
    skipAuth: true,
  });

export const login = ({ email, password }) =>
  request("/api/auth/login", {
    method: "POST",
    body: { email, password },
    skipAuth: true,
  });

export const getMe = () => request("/api/auth/me");

// ---------------------------------------------------------------- system
export const getHealth = () => request("/health");

// ---------------------------------------------------------------- repos
export const analyzeRepository = ({ repositoryUrl, githubToken }) =>
  request("/api/repository/analyze", {
    method: "POST",
    body: {
      repository_url: repositoryUrl,
      // Omitted rather than sent empty, so the backend falls back to the
      // server-side GITHUB_TOKEN.
      ...(githubToken ? { github_token: githubToken } : {}),
      auto_index: true,
    },
  });

export const listRepositoryFiles = ({ repositoryId, limit = 1000, offset = 0 }) =>
  request(
    `/api/repository/files?repository_id=${encodeURIComponent(
      repositoryId
    )}&limit=${limit}&offset=${offset}`
  );

export const getRepositoryFile = ({ repositoryId, filePath }) =>
  request(
    `/api/repository/file?repository_id=${encodeURIComponent(
      repositoryId
    )}&file_path=${encodeURIComponent(filePath)}`
  );

// Chunks are re-generated from disk on every call, so the page size is kept at
// the backend maximum to avoid paying for that walk more than once.
export const getRepositoryChunks = ({ repositoryId, limit = 200, offset = 0 }) =>
  request(
    `/api/repository/chunks?repository_id=${encodeURIComponent(
      repositoryId
    )}&limit=${limit}&offset=${offset}`
  );

export const getRepositoryStatus = (repositoryId) =>
  request(
    `/api/repository/status${
      repositoryId ? `?repository_id=${encodeURIComponent(repositoryId)}` : ""
    }`
  );

// ---------------------------------------------------------------- search
export const searchRepository = ({ repositoryId, query, topK = 5 }) =>
  request("/api/search", {
    method: "POST",
    body: { repository_id: repositoryId, query, top_k: topK },
  });

// ---------------------------------------------------------- conversations
export const listConversations = (repositoryId) =>
  request(
    `/api/conversations${
      repositoryId ? `?repository_id=${encodeURIComponent(repositoryId)}` : ""
    }`
  );

export const getConversation = (id) => request(`/api/conversations/${id}`);

export const startConversation = ({ repositoryId, question }) =>
  request("/api/conversations", {
    method: "POST",
    body: { repository_id: repositoryId, question },
  });

export const sendMessage = ({ conversationId, question }) =>
  request(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    body: { question },
  });

export const renameConversation = ({ id, title }) =>
  request(`/api/conversations/${id}`, { method: "PATCH", body: { title } });

export const deleteConversation = (id) =>
  request(`/api/conversations/${id}`, { method: "DELETE" });

// -------------------------------------------------------------- generate
// No vector search behind this one: a README describes structure, which the
// backend reads exactly off disk. Expect several seconds.
export const generateReadme = ({ repositoryId }) =>
  request("/api/generate/readme", {
    method: "POST",
    body: { repository_id: repositoryId },
  });

// -------------------------------------------------------------- security
// Semgrep scanning. Separate from the health checks in lib/risk.js: those are
// computed in the browser, these shell out to a real static analyser.
export const getSecurityStatus = () => request("/api/security/status");

export const getLatestSecurityScan = (repositoryId) =>
  request(
    `/api/security/latest?repository_id=${encodeURIComponent(repositoryId)}`
  );

export const getSecurityHistory = (repositoryId) =>
  request(
    `/api/security/history?repository_id=${encodeURIComponent(repositoryId)}`
  );

// Minutes, not seconds, on a large repository - the caller must show progress.
export const runSecurityScan = ({ repositoryId }) =>
  request("/api/security/scan", {
    method: "POST",
    body: { repository_id: repositoryId },
  });

// ------------------------------------------------------------- analytics
export const getAnalytics = () => request("/api/analytics/overview");

export { API_URL };
