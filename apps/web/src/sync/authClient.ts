import { detectNativePlatform, getPlatformBridge, isNativeRuntime } from "../platform/index.js";

export interface CloudAuthStatus {
  readonly reachable: boolean;
  readonly initialized: boolean;
  readonly authenticated: boolean;
  readonly hasEnvPassword: boolean;
  readonly hasUsername: boolean;
  readonly username: string | null;
  readonly vaultSalt: string | null;
  readonly serverVersion?: string | null;
}

export interface AuthActionResult {
  readonly ok: boolean;
  readonly status?: number;
  readonly error?: string;
  readonly expiresAt?: number;
  readonly hasUsername?: boolean;
  readonly username?: string | null;
  readonly vaultSalt?: string | null;
  readonly reencryptedCount?: number;
  readonly serverSeq?: number;
}

export interface ReencryptedSecretPayload {
  readonly profileId: string;
  readonly encryptedSecret: string;
}

export interface ReencryptedUserSettingsPayload {
  readonly id: string;
  readonly settingsJson: string;
}

export interface ChangePasswordAuthOptions {
  readonly newVaultSalt?: string;
  readonly reencryptedSecrets?: readonly ReencryptedSecretPayload[];
  readonly reencryptedSettings?: readonly ReencryptedUserSettingsPayload[];
}

export type ApiBaseUrlValidationResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

const CROSS_ORIGIN_TOKEN_STORAGE_KEY = "adhd_brainstorm_worker_tokens_v1";
const NATIVE_TOKEN_SECURE_STORAGE_KEY = "adhd_brainstorm_native_worker_tokens_v1";
const crossOriginTokens = new Map<string, string>();
let nativeTokenPersistQueue: Promise<void> = Promise.resolve();
let nativeTokensHydrated = false;

const UNREACHABLE_AUTH_STATUS: CloudAuthStatus = {
  reachable: false,
  initialized: false,
  authenticated: false,
  hasEnvPassword: false,
  hasUsername: false,
  username: null,
  vaultSalt: null,
};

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

function persistNativeTokensMap(): void {
  if (!isNativeRuntime()) {
    return;
  }
  const snapshot: Record<string, string> = {};
  for (const [k, v] of crossOriginTokens.entries()) {
    if (v.trim().length > 0) {
      snapshot[k] = v;
    }
  }
  nativeTokenPersistQueue = nativeTokenPersistQueue
    .then(async () => {
      const storage = getPlatformBridge().secureStorage;
      if (Object.keys(snapshot).length === 0) {
        await storage.remove(NATIVE_TOKEN_SECURE_STORAGE_KEY);
      } else {
        await storage.set(NATIVE_TOKEN_SECURE_STORAGE_KEY, JSON.stringify(snapshot));
      }
    })
    .catch(() => {
      // Ignore transient native secureStorage failures; in-memory map remains authoritative.
    });
}

export function flushNativeAuthTokenPersistenceForTest(): Promise<void> {
  return nativeTokenPersistQueue;
}

/**
 * Hydrates persisted Bearer session tokens from native `PlatformBridge.secureStorage` into memory
 * before initial cloud status probing so native apps stay signed in across cold restarts.
 * Web runtime is an immediate no-op (100% zero regression).
 */
export async function hydrateNativeAuthTokens(): Promise<void> {
  if (!isNativeRuntime()) {
    return;
  }
  try {
    const raw = await getPlatformBridge().secureStorage.get(NATIVE_TOKEN_SECURE_STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isPlainRecord(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string" && v.trim().length > 0 && !crossOriginTokens.has(k)) {
            crossOriginTokens.set(k, v.trim());
          }
        }
      }
    }
  } catch {
    // Ignore malformed or unavailable native secureStorage state.
  } finally {
    nativeTokensHydrated = true;
  }
}

export function isNativeAuthTokensHydrated(): boolean {
  return !isNativeRuntime() || nativeTokensHydrated;
}

export function __resetNativeAuthHydrationForTest(): void {
  nativeTokensHydrated = false;
  crossOriginTokens.clear();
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
  if (!isNativeRuntime()) {
    const stored = readSessionTokenMap()[validated.value];
    if (stored) {
      crossOriginTokens.set(validated.value, stored);
      return stored;
    }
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
  if (isNativeRuntime()) {
    persistNativeTokensMap();
    return;
  }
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
  if (isNativeRuntime()) {
    persistNativeTokensMap();
    return;
  }
  const map = readSessionTokenMap();
  if (validated.value in map) {
    delete map[validated.value];
    writeSessionTokenMap(map);
  }
}

export function clearAllCrossOriginAuthTokens(): void {
  crossOriginTokens.clear();
  if (isNativeRuntime()) {
    persistNativeTokensMap();
    return;
  }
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

function extractActionPayloadFields(
  parsed: Record<string, unknown>,
): Omit<AuthActionResult, "ok" | "error"> {
  return {
    ...(typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt)
      ? { expiresAt: parsed.expiresAt }
      : {}),
    ...(typeof parsed.hasUsername === "boolean" ? { hasUsername: parsed.hasUsername } : {}),
    ...(parsed.username === null || typeof parsed.username === "string"
      ? { username: parsed.username }
      : {}),
    ...(parsed.vaultSalt === null || typeof parsed.vaultSalt === "string"
      ? { vaultSalt: parsed.vaultSalt }
      : {}),
    ...(typeof parsed.reencryptedCount === "number" && Number.isFinite(parsed.reencryptedCount)
      ? { reencryptedCount: parsed.reencryptedCount }
      : {}),
    ...(typeof parsed.serverSeq === "number" && Number.isFinite(parsed.serverSeq)
      ? { serverSeq: parsed.serverSeq }
      : {}),
  };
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
    return UNREACHABLE_AUTH_STATUS;
  }

  const validated = validateAndNormalizeApiBaseUrl(apiBaseUrl);
  if (!validated.ok) {
    return UNREACHABLE_AUTH_STATUS;
  }

  const baseUrl = validated.value;
  if (isNativeRuntime() && baseUrl.length === 0) {
    return UNREACHABLE_AUTH_STATUS;
  }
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
      return UNREACHABLE_AUTH_STATUS;
    }
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return UNREACHABLE_AUTH_STATUS;
    }
    const parsed: unknown = await response.json();
    if (
      !isPlainRecord(parsed) ||
      typeof parsed.initialized !== "boolean" ||
      typeof parsed.authenticated !== "boolean"
    ) {
      return UNREACHABLE_AUTH_STATUS;
    }
    if (crossOrigin && !parsed.authenticated && bearerToken) {
      clearCrossOriginAuthToken(baseUrl);
    }
    const authenticated = parsed.authenticated;
    const serverVersion =
      typeof parsed.version === "string" && parsed.version.trim().length > 0
        ? parsed.version.trim()
        : undefined;
    return {
      reachable: true,
      initialized: parsed.initialized,
      authenticated,
      hasEnvPassword: parsed.hasEnvPassword === true,
      hasUsername: parsed.hasUsername === true,
      username:
        authenticated && typeof parsed.username === "string" && parsed.username.length > 0
          ? parsed.username
          : null,
      vaultSalt:
        authenticated && typeof parsed.vaultSalt === "string" && parsed.vaultSalt.length > 0
          ? parsed.vaultSalt
          : null,
      ...(serverVersion !== undefined ? { serverVersion } : {}),
    };
  } catch {
    return UNREACHABLE_AUTH_STATUS;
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
  if (isNativeRuntime() && baseUrl.length === 0) {
    return { ok: false, error: "尚未配置云端服务地址" };
  }
  const crossOrigin = isCrossOriginApiBaseUrl(baseUrl);
  const bearerToken = crossOrigin ? getCrossOriginAuthToken(baseUrl) : null;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`;
  }

  const clientTag = isNativeRuntime()
    ? detectNativePlatform() === "android"
      ? "mobile"
      : "native"
    : "desktop";

  const effectiveBody =
    body !== null && crossOrigin && options?.includeDesktopClientOnCrossOrigin
      ? { ...body, client: clientTag }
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
      let parsed: unknown = null;
      let parseFailed = false;
      try {
        parsed = await response.json();
      } catch {
        parseFailed = true;
      }

      if (crossOrigin && options?.clearTokenOnSuccess) {
        clearCrossOriginAuthToken(baseUrl);
      } else if (crossOrigin && options?.includeDesktopClientOnCrossOrigin) {
        if (
          parseFailed ||
          !isPlainRecord(parsed) ||
          typeof parsed.token !== "string" ||
          !parsed.token.trim()
        ) {
          return {
            ok: false,
            error:
              "云端 Worker 未返回有效的跨源会话令牌（token），请检查 Worker 版本与 ALLOWED_ORIGINS 配置",
          };
        }
        setCrossOriginAuthToken(baseUrl, parsed.token.trim());
      }

      const fields = isPlainRecord(parsed) ? extractActionPayloadFields(parsed) : {};
      return { ok: true, ...fields };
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
    return { ok: false, status: response.status, error: detail };
  } catch {
    return { ok: false, error: "无法连接到云端 Worker 服务" };
  }
}

export function setupOwnerPassword(
  password: string,
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
  options?: { readonly username?: string },
): Promise<AuthActionResult> {
  const payload: Record<string, unknown> = { password };
  if (options?.username !== undefined) {
    payload.username = options.username;
  }
  return postAuthJson("/api/auth/setup", payload, apiBaseUrl, fetchImpl, {
    includeDesktopClientOnCrossOrigin: true,
  });
}

export function loginOwnerPassword(
  password: string,
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
  options?: { readonly username?: string },
): Promise<AuthActionResult> {
  const payload: Record<string, unknown> = { password };
  if (options?.username !== undefined) {
    payload.username = options.username;
  }
  return postAuthJson("/api/auth/login", payload, apiBaseUrl, fetchImpl, {
    includeDesktopClientOnCrossOrigin: true,
  });
}

export function setOwnerUsername(
  username: string,
  currentPassword?: string,
  apiBaseUrl?: string,
  fetchImpl?: typeof fetch,
): Promise<AuthActionResult> {
  const payload: Record<string, unknown> = { username };
  if (currentPassword !== undefined) {
    payload.currentPassword = currentPassword;
  }
  return postAuthJson("/api/auth/set-username", payload, apiBaseUrl, fetchImpl);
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
  options?: ChangePasswordAuthOptions,
): Promise<AuthActionResult> {
  const payload: Record<string, unknown> = { currentPassword, newPassword };
  if (options?.newVaultSalt !== undefined) {
    payload.newVaultSalt = options.newVaultSalt;
  }
  if (options?.reencryptedSecrets !== undefined) {
    payload.reencryptedSecrets = options.reencryptedSecrets;
  }
  if (options?.reencryptedSettings !== undefined && options.reencryptedSettings.length > 0) {
    payload.reencryptedSettings = options.reencryptedSettings;
  }
  return postAuthJson("/api/auth/change-password", payload, apiBaseUrl, fetchImpl, {
    includeDesktopClientOnCrossOrigin: true,
  });
}
