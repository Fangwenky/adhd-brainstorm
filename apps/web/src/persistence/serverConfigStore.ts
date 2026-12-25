import { getPlatformBridge, isNativeRuntime } from "../platform/index.js";
import {
  type ApiBaseUrlValidationResult,
  validateAndNormalizeApiBaseUrl,
} from "../sync/authClient.js";

export const SERVER_CONFIG_STORAGE_KEY = "adhd_brainstorm_server_config_v1";
export const NATIVE_SERVER_CONFIG_SECURE_KEY = "adhd_brainstorm_server_config_v1";
export const MAX_RECENT_SERVER_URLS = 3;

export interface NativeServerConfig {
  readonly apiBaseUrl: string;
  readonly recentServerUrls: readonly string[];
  readonly offlineModeChosen: boolean;
}

export const DEFAULT_NATIVE_SERVER_CONFIG: NativeServerConfig = {
  apiBaseUrl: "",
  recentServerUrls: [],
  offlineModeChosen: false,
};

const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Normalizes user-entered server URL input for native cloud connection:
 * - Empty/whitespace resolves to `""`.
 * - If no scheme is present (e.g. `adhd-brainstorm.fang.workers.dev`), automatically prepends `https://`.
 * - Strips trailing slashes.
 * - Allows ONLY `https://` or loopback `http://localhost` / `http://127.0.0.1` / `http://[::1]`.
 * - Rejects `javascript:`, `file:`, non-loopback `http://`, userinfo, query strings, and fragments.
 */
export function normalizeServerUrlInput(raw: string | undefined): ApiBaseUrlValidationResult {
  if (!raw || raw.trim().length === 0) {
    return { ok: true, value: "" };
  }
  const trimmed = raw.trim();
  const candidate = EXPLICIT_SCHEME_RE.test(trimmed) ? trimmed : `https://${trimmed}`;
  return validateAndNormalizeApiBaseUrl(candidate);
}

export function formatServerHostLabel(normalizedUrl: string): string {
  try {
    const parsed = new URL(normalizedUrl);
    return parsed.host || normalizedUrl;
  } catch {
    return normalizedUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  }
}

function sanitizeRecentUrls(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const normalized = normalizeServerUrlInput(item);
    if (!normalized.ok || !normalized.value) continue;
    if (!out.includes(normalized.value)) {
      out.push(normalized.value);
    }
    if (out.length >= MAX_RECENT_SERVER_URLS) {
      break;
    }
  }
  return out;
}

function parseServerConfigJson(raw: string | null): NativeServerConfig | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    const normalizedBase =
      typeof rec.apiBaseUrl === "string" ? normalizeServerUrlInput(rec.apiBaseUrl) : null;
    const apiBaseUrl = normalizedBase?.ok ? normalizedBase.value : "";
    const recentServerUrls = sanitizeRecentUrls(rec.recentServerUrls);
    const offlineModeChosen = rec.offlineModeChosen === true;
    return {
      apiBaseUrl,
      recentServerUrls,
      offlineModeChosen,
    };
  } catch {
    return null;
  }
}

function writeLocalStorageConfig(config: NativeServerConfig): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(SERVER_CONFIG_STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Ignore quota or private mode errors.
  }
}

let secureBackupQueue: Promise<void> = Promise.resolve();

function scheduleNativeSecureBackup(config: NativeServerConfig): void {
  if (!isNativeRuntime()) {
    return;
  }
  const serialized = JSON.stringify(config);
  secureBackupQueue = secureBackupQueue
    .then(async () => {
      await getPlatformBridge().secureStorage.set(NATIVE_SERVER_CONFIG_SECURE_KEY, serialized);
    })
    .catch(() => {
      // Best-effort backup; localStorage remains available.
    });
}

export function flushServerConfigBackupForTest(): Promise<void> {
  return secureBackupQueue;
}

export function loadServerConfigSync(): NativeServerConfig {
  if (typeof window === "undefined") {
    return DEFAULT_NATIVE_SERVER_CONFIG;
  }
  try {
    const parsed = parseServerConfigJson(window.localStorage.getItem(SERVER_CONFIG_STORAGE_KEY));
    if (parsed) {
      return parsed;
    }
  } catch {
    // Ignore localStorage read errors.
  }
  return DEFAULT_NATIVE_SERVER_CONFIG;
}

export function saveServerConfig(config: NativeServerConfig): NativeServerConfig {
  const normalizedBase = normalizeServerUrlInput(config.apiBaseUrl);
  const sanitized: NativeServerConfig = {
    apiBaseUrl: normalizedBase.ok ? normalizedBase.value : "",
    recentServerUrls: sanitizeRecentUrls(config.recentServerUrls),
    offlineModeChosen: config.offlineModeChosen === true,
  };
  writeLocalStorageConfig(sanitized);
  scheduleNativeSecureBackup(sanitized);
  return sanitized;
}

/**
 * Hydrates persisted server configuration from native secure storage (preventing WebKit ITP
 * storage eviction from losing configured server URL or recent history on macOS).
 */
export async function hydrateServerConfigFromNative(): Promise<NativeServerConfig> {
  const localConfig = loadServerConfigSync();
  if (!isNativeRuntime()) {
    return localConfig;
  }
  try {
    const raw = await getPlatformBridge().secureStorage.get(NATIVE_SERVER_CONFIG_SECURE_KEY);
    const nativeConfig = parseServerConfigJson(raw);
    if (!nativeConfig) {
      if (
        localConfig.apiBaseUrl.length > 0 ||
        localConfig.recentServerUrls.length > 0 ||
        localConfig.offlineModeChosen
      ) {
        scheduleNativeSecureBackup(localConfig);
      }
      return localConfig;
    }
    const mergedRecent = sanitizeRecentUrls([
      ...localConfig.recentServerUrls,
      ...nativeConfig.recentServerUrls,
    ]);
    const merged: NativeServerConfig = {
      apiBaseUrl: localConfig.apiBaseUrl || nativeConfig.apiBaseUrl,
      recentServerUrls: mergedRecent,
      offlineModeChosen: localConfig.offlineModeChosen || nativeConfig.offlineModeChosen,
    };
    writeLocalStorageConfig(merged);
    return merged;
  } catch {
    return localConfig;
  }
}

export function setPersistedApiBaseUrl(rawUrl: string): {
  readonly ok: boolean;
  readonly error?: string;
  readonly config: NativeServerConfig;
} {
  const normalized = normalizeServerUrlInput(rawUrl);
  const current = loadServerConfigSync();
  if (!normalized.ok) {
    return { ok: false, error: normalized.error, config: current };
  }
  const value = normalized.value;
  const nextRecent = value
    ? [value, ...current.recentServerUrls.filter((item) => item !== value)].slice(
        0,
        MAX_RECENT_SERVER_URLS,
      )
    : current.recentServerUrls;
  const next = saveServerConfig({
    apiBaseUrl: value,
    recentServerUrls: nextRecent,
    offlineModeChosen: value.length > 0 ? false : current.offlineModeChosen,
  });
  return { ok: true, config: next };
}

export function recordRecentServerUrl(rawUrl: string): NativeServerConfig {
  const current = loadServerConfigSync();
  const normalized = normalizeServerUrlInput(rawUrl);
  if (!normalized.ok || !normalized.value) {
    return current;
  }
  const value = normalized.value;
  const nextRecent = [value, ...current.recentServerUrls.filter((item) => item !== value)].slice(
    0,
    MAX_RECENT_SERVER_URLS,
  );
  return saveServerConfig({
    ...current,
    recentServerUrls: nextRecent,
  });
}

export function removeRecentServerUrl(urlToRemove: string): NativeServerConfig {
  const current = loadServerConfigSync();
  const normalized = normalizeServerUrlInput(urlToRemove);
  const target = normalized.ok ? normalized.value : urlToRemove.trim();
  const nextRecent = current.recentServerUrls.filter((item) => item !== target);
  return saveServerConfig({
    ...current,
    recentServerUrls: nextRecent,
  });
}

export function setNativeOfflineModeChosen(offline: boolean): NativeServerConfig {
  const current = loadServerConfigSync();
  return saveServerConfig({
    ...current,
    offlineModeChosen: offline,
  });
}

export function clearBoundServerConfig(): NativeServerConfig {
  const current = loadServerConfigSync();
  return saveServerConfig({
    apiBaseUrl: "",
    recentServerUrls: current.recentServerUrls,
    offlineModeChosen: false,
  });
}
