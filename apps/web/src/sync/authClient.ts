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

export type ApiBaseUrlValidationResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

const CROSS_ORIGIN_TOKEN_STORAGE_KEY = "adhd_brainstorm_worker_tokens_v1";
const crossOriginTokens = new Map<string, string>();

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

/**
 * Strictly validates and normalizes a custom Worker API base URL.
 *
 * - Empty/whitespace returns `""` (same-origin default).
 * - Allows ONLY `https://` OR loopback `http://localhost`, `http://127.0.0.1`, `http://[::1]`.
 * - Rejects `javascript:`, non-loopback `http://`, userinfo (`user:pass@`), query strings (`?`),
 *   and hash fragments (`#`).
 */
export function validateAndNormalizeApiBaseUrl(
  apiBaseUrl: string | undefined,
): ApiBaseUrlValidationResult {
  if (!apiBaseUrl || apiBaseUrl.trim().length === 0) {
    return { ok: true, value: "" };
  }
  const trimmed = apiBaseUrl.trim();

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      ok: false,
      error: "Worker 地址格式无效（仅支持 https:// 或本地 http://localhost）",
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      ok: false,
      error: "Worker 地址协议不受支持（仅允许 https:// 或本地 loopback http://）",
    };
  }

  if (parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname)) {
    return {
      ok: false,
      error: "非本地 Worker 地址必须使用 https:// 协议",
    };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      ok: false,
      error: "Worker 地址不能包含用户名或密码凭据",
    };
  }

  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    return {
      ok: false,
      error: "Worker 地址不能包含查询参数（?）或锚点（#）",
    };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, "");
  const normalized =
    normalizedPath.length > 0 && normalizedPath !== "/"
      ? `${parsed.origin}${normalizedPath}`
      : parsed.origin;
  return { ok: true, value: normalized };
}

export function isCrossOriginApiBaseUrl(normalizedBaseUrl: string): boolean {
  if (!normalizedBaseUrl) {
    return false;
  }
  if (
    typeof window === "undefined" ||
    typeof window.location?.origin !== "string" ||
    window.location.origin === "null" ||
    window.location.origin.trim().length === 0
  ) {
    return true;
  }
  try {
    return new URL(normalizedBaseUrl).origin !== window.location.origin;
  } catch {
    return true;
  }
}

function readSessionTokenMap(): Record<string, string> {
  if (typeof globalThis.sessionStorage === "undefined") {
    return {};
  }
  try {
    const raw = globalThis.sessionStorage.getItem(CROSS_ORIGIN_TOKEN_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim().length > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeSessionTokenMap(entries: Record<string, string>): void {
  if (typeof globalThis.sessionStorage === "undefined") {
    return;
  }
  try {
    if (Object.keys(entries).length === 0) {
      globalThis.sessionStorage.removeItem(CROSS_ORIGIN_TOKEN_STORAGE_KEY);
    } else {
      globalThis.sessionStorage.setItem(CROSS_ORIGIN_TOKEN_STORAGE_KEY, JSON.stringify(entries));
    }
  } catch {
    // Ignore storage quota or privacy-mode errors; in-memory map remains authoritative.
  }
}

export function getCrossOriginAuthToken(apiBaseUrl: string | undefined): string | null {
  const validated = validateAndNormalizeApiBaseUrl(apiBaseUrl);
  if (!validated.ok || !validated.value || !isCrossOriginApiBaseUrl(validated.value)) {
    return null;
  }
  const inMem = crossOriginTokens.get(validated.value);
  if (inMem) {
    return inMem;
  }
  const stored = readSessionTokenMap()[validated.value];
  if (stored) {
    crossOriginTokens.set(validated.value, stored);
    return stored;
  }
  return null;
}

export function setCrossOriginAuthToken(apiBaseUrl: string | undefined, token: string): void {
  const validated = validateAndNormalizeApiBaseUrl(apiBaseUrl);
  const trimmed = token.trim();
  if (!validated.ok || !validated.value || !trimmed) {
    return;
  }
  crossOriginTokens.set(validated.value, trimmed);
  const map = readSessionTokenMap();
  map[validated.value] = trimmed;
  writeSessionTokenMap(map);
}

export function clearCrossOriginAuthToken(apiBaseUrl: string | undefined): void {
  const validated = validateAndNormalizeApiBaseUrl(apiBaseUrl);
  if (!validated.ok || !validated.value) {
    return;
  }
  crossOriginTokens.delete(validated.value);
  const map = readSessionTokenMap();
  if (validated.value in map) {
    delete map[validated.value];
    writeSessionTokenMap(map);
  }
}

export function clearAllCrossOriginAuthTokens(): void {
  crossOriginTokens.clear();
  writeSessionTokenMap({});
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

  const validated = validateAndNormalizeApiBaseUrl(apiBaseUrl);
  if (!validated.ok) {
    return { reachable: false, initialized: false, authenticated: false, hasEnvPassword: false };
  }

  const baseUrl = validated.value;
  const crossOrigin = isCrossOriginApiBaseUrl(baseUrl);
  const bearerToken = crossOrigin ? getCrossOriginAuthToken(baseUrl) : null;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }

  const url = `${baseUrl}/api/auth/status`;
  try {
    const response = await fetcher(url, {
      method: "GET",
      credentials: crossOrigin ? "omit" : "same-origin",
      headers,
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
    if (crossOrigin && !parsed.authenticated && bearerToken) {
      clearCrossOriginAuthToken(baseUrl);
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
  options?: {
    readonly includeDesktopClientOnCrossOrigin?: boolean;
    readonly clearTokenOnSuccess?: boolean;
  },
): Promise<AuthActionResult> {
  const fetcher = resolveFetch(fetchImpl);
  if (!fetcher) {
    return { ok: false, error: "当前环境不支持网络请求" };
  }

  const validated = validateAndNormalizeApiBaseUrl(apiBaseUrl);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }

  const baseUrl = validated.value;
  const crossOrigin = isCrossOriginApiBaseUrl(baseUrl);
  const bearerToken = crossOrigin ? getCrossOriginAuthToken(baseUrl) : null;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }

  const effectiveBody =
    body !== null && crossOrigin && options?.includeDesktopClientOnCrossOrigin
      ? { ...body, client: "desktop" }
      : body;

  const url = `${baseUrl}${path}`;
  try {
    const response = await fetcher(url, {
      method: "POST",
      credentials: crossOrigin ? "omit" : "same-origin",
      headers,
      ...(effectiveBody !== null ? { body: JSON.stringify(effectiveBody) } : {}),
    });
    if (response.ok) {
      if (crossOrigin && options?.clearTokenOnSuccess) {
        clearCrossOriginAuthToken(baseUrl);
      } else if (crossOrigin && options?.includeDesktopClientOnCrossOrigin) {
        let parsed: unknown = null;
        try {
          parsed = await response.json();
        } catch {
          return {
            ok: false,
            error:
              "云端 Worker 未返回有效的跨源会话令牌（token），请检查 Worker 版本与 ALLOWED_ORIGINS 配置",
          };
        }
        if (!isPlainRecord(parsed) || typeof parsed.token !== "string" || !parsed.token.trim()) {
          return {
            ok: false,
            error:
              "云端 Worker 未返回有效的跨源会话令牌（token），请检查 Worker 版本与 ALLOWED_ORIGINS 配置",
          };
        }
        setCrossOriginAuthToken(baseUrl, parsed.token.trim());
      }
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
  return postAuthJson("/api/auth/setup", { password }, apiBaseUrl, fetchImpl, {
    includeDesktopClientOnCrossOrigin: true,
  });
}

export function loginOwnerPassword(
  password: string,
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<AuthActionResult> {
  return postAuthJson("/api/auth/login", { password }, apiBaseUrl, fetchImpl, {
    includeDesktopClientOnCrossOrigin: true,
  });
}

export function logoutOwnerSession(
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<AuthActionResult> {
  return postAuthJson("/api/auth/logout", null, apiBaseUrl, fetchImpl, {
    clearTokenOnSuccess: true,
  });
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
    {
      includeDesktopClientOnCrossOrigin: true,
    },
  );
}
