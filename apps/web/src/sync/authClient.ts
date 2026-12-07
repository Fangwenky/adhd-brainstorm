export interface CloudAuthStatus {
  readonly reachable: boolean;
  readonly initialized: boolean;
  readonly authenticated: boolean;
  readonly hasEnvPassword: boolean;
}

export interface AuthActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

function normalizeBaseUrl(apiBaseUrl: string | undefined): string {
  if (!apiBaseUrl) {
    return "";
  }
  return apiBaseUrl.trim().replace(/\/+$/, "");
}

function resolveFetch(fetchImpl?: typeof fetch): typeof fetch | null {
  if (fetchImpl) {
    return fetchImpl;
  }
  if (typeof globalThis.fetch === "function") {
    return (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init);
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Lightweight silent probe against `GET /api/auth/status`.
 * Never throws and cleanly reports `{ reachable: false }` when running in static preview / offline.
 */
export async function probeCloudAuthStatus(
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal,
): Promise<CloudAuthStatus> {
  const fetcher = resolveFetch(fetchImpl);
  if (!fetcher) {
    return { reachable: false, initialized: false, authenticated: false, hasEnvPassword: false };
  }

  const url = `${normalizeBaseUrl(apiBaseUrl)}/api/auth/status`;
  try {
    const response = await fetcher(url, {
      method: "GET",
      credentials: "include",
      headers: { Accept: "application/json" },
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) {
      return { reachable: false, initialized: false, authenticated: false, hasEnvPassword: false };
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return { reachable: false, initialized: false, authenticated: false, hasEnvPassword: false };
    }
    const parsed: unknown = await response.json();
    if (
      !isPlainRecord(parsed) ||
      typeof parsed.initialized !== "boolean" ||
      typeof parsed.authenticated !== "boolean"
    ) {
      return { reachable: false, initialized: false, authenticated: false, hasEnvPassword: false };
    }
    return {
      reachable: true,
      initialized: parsed.initialized,
      authenticated: parsed.authenticated,
      hasEnvPassword: parsed.hasEnvPassword === true,
    };
  } catch {
    return { reachable: false, initialized: false, authenticated: false, hasEnvPassword: false };
  }
}

async function postAuthJson(
  path: string,
  body: Record<string, unknown> | null,
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<AuthActionResult> {
  const fetcher = resolveFetch(fetchImpl);
  if (!fetcher) {
    return { ok: false, error: "当前环境不支持网络请求" };
  }

  const url = `${normalizeBaseUrl(apiBaseUrl)}${path}`;
  try {
    const response = await fetcher(url, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      ...(body !== null ? { body: JSON.stringify(body) } : {}),
    });
    if (response.ok) {
      return { ok: true };
    }
    let detail = `请求失败 (HTTP ${response.status})`;
    try {
      const parsed: unknown = await response.json();
      if (isPlainRecord(parsed) && typeof parsed.error === "string" && parsed.error.trim()) {
        detail = parsed.error.trim();
      }
    } catch {
      // Ignore non-JSON error body
    }
    return { ok: false, error: detail };
  } catch {
    return { ok: false, error: "无法连接到云端 Worker 服务" };
  }
}

export function setupOwnerPassword(
  password: string,
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<AuthActionResult> {
  return postAuthJson("/api/auth/setup", { password }, apiBaseUrl, fetchImpl);
}

export function loginOwnerPassword(
  password: string,
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<AuthActionResult> {
  return postAuthJson("/api/auth/login", { password }, apiBaseUrl, fetchImpl);
}

export function logoutOwnerSession(
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<AuthActionResult> {
  return postAuthJson("/api/auth/logout", null, apiBaseUrl, fetchImpl);
}

export function changeOwnerPassword(
  currentPassword: string,
  newPassword: string,
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<AuthActionResult> {
  return postAuthJson(
    "/api/auth/change-password",
    { currentPassword, newPassword },
    apiBaseUrl,
    fetchImpl,
  );
}
