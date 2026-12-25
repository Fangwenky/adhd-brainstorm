import {
  DEFAULT_SYNCED_RESEARCH_SETTINGS,
  DEFAULT_SYNCED_USER_SETTINGS,
  DEFAULT_USER_SETTINGS_ID,
  type DefaultAgentMode,
  type EncryptedSecretEnvelope,
  isDefaultAgentMode,
  isSearchProviderId,
  normalizeSyncedResearchSettings,
  type ProviderProfile,
  parseSyncedUserSettingsJson,
  type SearchProviderId,
  type SyncedResearchSettings,
  type SyncedUserSettings,
} from "@adhd-brainstorm/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  beginOpenRouterOAuth,
  DEFAULT_WORKER_PROXY_PATH,
  executeNativeStreamHttpAsResponse,
  handleOpenRouterOAuthCallback,
  type ModelConnectionTestResult,
  type ModelTestAdapterKind,
  OPENROUTER_API_BASE_URL,
  testModelConnection,
} from "../adapters/model/index.js";
import {
  generateStorageId,
  type OutboxAck,
  providerProfileToSyncRecord,
  type StorageAdapter,
  syncProviderProfileToDomain,
} from "../adapters/storage.js";
import type { AvailableModelOption } from "../components/AiBranchCard.js";
import { LOCAL_TRIAL_STORAGE_KEY } from "../components/AuthGateModal.js";
import { CHAT_CHIP_USER_MSG_IDS_KEY } from "../components/BrainstormChatPanel.js";
import type { SaveProviderProfileInput } from "../components/ModelDrawer.js";
import type {
  ResearchSearchTestResult,
  ResearchSettingsSaveResult,
  SaveResearchSettingsInput,
  TestResearchSearchInput,
} from "../components/ResearchSettingsSection.js";
import {
  MasterKeyStore,
  migrateLegacyVaultSecretsWithPassphrase,
  prepareAtomicPasswordChangeReencryption,
  upgradeSamePasswordLegacySecrets,
} from "../crypto/masterKeyStore.js";
import {
  decryptSecret,
  decryptSecretWithMasterKey,
  deriveMasterKey,
  encryptSecret,
  encryptSecretWithMasterKey,
  getEncryptedSecretVersion,
} from "../crypto/secretVault.js";
import {
  LOCAL_PREFERENCES_STORAGE_KEY,
  loadLocalPreferences,
  saveLocalPreferences,
} from "../persistence/localPreferences.js";
import {
  clearBoundServerConfig,
  hydrateServerConfigFromNative,
  loadServerConfigSync,
  normalizeServerUrlInput,
  removeRecentServerUrl,
  setNativeOfflineModeChosen,
  setPersistedApiBaseUrl,
} from "../persistence/serverConfigStore.js";
import { getPlatformBridge, isNativeRuntime } from "../platform/index.js";
import {
  type ConcreteSearchProviderId,
  type ResearchClientContext,
  testResearchProviderConnection,
} from "../research/researchClient.js";
import { StreamCoordinator, type StreamCoordinatorEvent } from "../stream/streamCoordinator.js";
import {
  type AuthActionResult,
  type CloudAuthStatus,
  changeOwnerPassword,
  clearCrossOriginAuthToken,
  getCrossOriginAuthToken,
  hydrateNativeAuthTokens,
  isCrossOriginApiBaseUrl,
  loginOwnerPassword,
  logoutOwnerSession,
  probeCloudAuthStatus,
  setOwnerUsername,
  setupOwnerPassword,
  validateAndNormalizeApiBaseUrl,
} from "../sync/authClient.js";
import { SyncEngine, type SyncEngineSnapshot } from "../sync/syncEngine.js";
import type { TabSyncAuthReason, TabSyncChannel } from "../sync/tabSyncChannel.js";

export interface SyncRuntimeConfig {
  readonly apiBaseUrl?: string;
  readonly pollIntervalMs?: number;
  readonly debounceMs?: number;
}

export interface SyncNowResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface LegacyVaultMigrationResult {
  readonly ok: boolean;
  readonly migratedCount: number;
  readonly failedProfileIds: string[];
  readonly error?: string;
}

export interface UseCloudAndModelRuntimeOptions {
  readonly storage: StorageAdapter;
  readonly fetchImpl?: typeof fetch;
  readonly syncConfig?: SyncRuntimeConfig;
  readonly tabSyncChannel?: TabSyncChannel | null;
  readonly onNavigate?: (url: string) => void;
  readonly onRemoteDataApplied: () => Promise<void>;
  readonly onFlushPendingPersistence?: () => Promise<void>;
  readonly onBeforeClearLocalData?: () => Promise<void>;
  readonly onLocalDataCleared?: () => Promise<void> | void;
  readonly onSessionBoundaryReset?: () => void;
  readonly onSyncedSettingsApplied?: (settings: SyncedUserSettings) => void;
  readonly getBusyIds?: () => ReadonlySet<string>;
  readonly getEnablePromptCache?: () => boolean;
  readonly onStreamEvent: (event: StreamCoordinatorEvent) => void;
}

/**
 * Pure non-interrupting hydration merge guard (Planner §3.2):
 * Merges incoming remote entities onto current UI state while skipping any entity IDs
 * currently in `busyIds` (editing / dragging / streaming), returning those skipped IDs
 * as `deferredIds` so they can be cleanly re-hydrated once the user finishes interacting.
 */
export function mergeEntitiesPreservingBusy<T extends { readonly id: string }>(options: {
  readonly current: readonly T[];
  readonly incoming: readonly T[];
  readonly busyIds: ReadonlySet<string>;
}): {
  readonly merged: T[];
  readonly deferredIds: string[];
} {
  if (options.busyIds.size === 0) {
    return { merged: [...options.incoming], deferredIds: [] };
  }

  const currentById = new Map<string, T>();
  for (const item of options.current) {
    currentById.set(item.id, item);
  }
  const incomingById = new Map<string, T>();
  for (const item of options.incoming) {
    incomingById.set(item.id, item);
  }

  const deferredSet = new Set<string>();
  const merged: T[] = [];
  const emittedIds = new Set<string>();

  for (const incomingItem of options.incoming) {
    if (options.busyIds.has(incomingItem.id)) {
      deferredSet.add(incomingItem.id);
      const localVersion = currentById.get(incomingItem.id);
      if (localVersion) {
        merged.push(localVersion);
        emittedIds.add(localVersion.id);
        continue;
      }
    }
    merged.push(incomingItem);
    emittedIds.add(incomingItem.id);
  }

  // If a currently-busy local entity was deleted remotely, preserve it temporarily in UI
  // and record its ID in `deferredIds` so editing/dragging/streaming is never abruptly torn down.
  for (const currentItem of options.current) {
    if (
      !emittedIds.has(currentItem.id) &&
      options.busyIds.has(currentItem.id) &&
      !incomingById.has(currentItem.id)
    ) {
      deferredSet.add(currentItem.id);
      merged.push(currentItem);
      emittedIds.add(currentItem.id);
    }
  }

  return {
    merged,
    deferredIds: Array.from(deferredSet),
  };
}

const OFFLINE_AUTH_STATUS: CloudAuthStatus = {
  reachable: false,
  initialized: false,
  authenticated: false,
  hasEnvPassword: false,
  hasUsername: false,
  username: null,
  vaultSalt: null,
};

const SESSION_EXPIRES_STORAGE_KEY = "adhd_brainstorm_session_expires_v1";
const DISMISSED_LEGACY_VAULT_STORAGE_KEY = "adhd_brainstorm_dismissed_legacy_vault_v1";
export const LOCAL_RESEARCH_PREFS_STORAGE_KEY = "adhd_brainstorm_research_prefs_v1";
export const RESEARCH_LOCAL_SECRET_PREFIX = "research:";
const CONCRETE_SEARCH_PROVIDER_IDS: readonly ConcreteSearchProviderId[] = [
  "tavily",
  "brave",
  "exa",
  "serper",
  "jina",
];
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

function isConcreteSearchProviderId(value: string): value is ConcreteSearchProviderId {
  return (CONCRETE_SEARCH_PROVIDER_IDS as readonly string[]).includes(value);
}

function getResearchLocalSecretId(provider: ConcreteSearchProviderId): string {
  return `${RESEARCH_LOCAL_SECRET_PREFIX}${provider}`;
}

function loadLocalResearchPreferences(): {
  readonly defaultSearchProvider: SearchProviderId;
  readonly defaultAgentMode: DefaultAgentMode;
} | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    return {
      defaultSearchProvider: isSearchProviderId(rec.defaultSearchProvider)
        ? rec.defaultSearchProvider
        : DEFAULT_SYNCED_RESEARCH_SETTINGS.defaultSearchProvider,
      defaultAgentMode: isDefaultAgentMode(rec.defaultAgentMode)
        ? rec.defaultAgentMode
        : (DEFAULT_SYNCED_RESEARCH_SETTINGS.defaultAgentMode ?? "fast"),
    };
  } catch {
    return null;
  }
}

function saveLocalResearchPreferences(research: SyncedResearchSettings): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(
      LOCAL_RESEARCH_PREFS_STORAGE_KEY,
      JSON.stringify({
        defaultSearchProvider: research.defaultSearchProvider,
        defaultAgentMode: research.defaultAgentMode ?? "fast",
      }),
    );
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function extractVaultConcreteProviderIdsFromJson(settingsJson: string): ConcreteSearchProviderId[] {
  try {
    const parsed: unknown = JSON.parse(settingsJson);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return [];
    }
    const research = (parsed as Record<string, unknown>).research;
    if (typeof research !== "object" || research === null || Array.isArray(research)) {
      return [];
    }
    const vault = (research as Record<string, unknown>).encryptedProviderVault;
    if (typeof vault !== "object" || vault === null || Array.isArray(vault)) {
      return [];
    }
    return Object.keys(vault).filter(isConcreteSearchProviderId);
  } catch {
    return [];
  }
}

function hasActiveV2ResearchVaultEntries(settingsJson: string): boolean {
  const parsed = parseSyncedUserSettingsJson(settingsJson);
  const vault = parsed?.research?.encryptedProviderVault;
  if (!vault) {
    return false;
  }
  return Object.values(vault).some((env) => env.v === 2);
}

function supportsModelNativeWebSearch(profile: ProviderProfile | null): boolean {
  if (!profile) {
    return false;
  }
  if (profile.adapterKind === "gemini") {
    return true;
  }
  if (
    profile.adapterKind === "openrouter_oauth" ||
    profile.baseUrl.toLowerCase().includes("openrouter.ai")
  ) {
    return true;
  }
  if (profile.adapterKind === "anthropic") {
    return true;
  }
  return false;
}

function readStoredSessionExpiresAt(): number | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(SESSION_EXPIRES_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredSessionExpiresAt(expiresAt: number | null): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (expiresAt === null) {
      window.localStorage.removeItem(SESSION_EXPIRES_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SESSION_EXPIRES_STORAGE_KEY, String(expiresAt));
    }
  } catch {
    // Ignore storage errors
  }
}

function readDismissedLegacyVaultIds(): Set<string> {
  if (typeof window === "undefined") {
    return new Set();
  }
  try {
    const raw = window.localStorage.getItem(DISMISSED_LEGACY_VAULT_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === "string" && id.length > 0));
  } catch {
    return new Set();
  }
}

function writeDismissedLegacyVaultIds(ids: ReadonlySet<string>): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    if (ids.size === 0) {
      window.localStorage.removeItem(DISMISSED_LEGACY_VAULT_STORAGE_KEY);
    } else {
      window.localStorage.setItem(
        DISMISSED_LEGACY_VAULT_STORAGE_KEY,
        JSON.stringify(Array.from(ids)),
      );
    }
  } catch {
    // Ignore storage errors
  }
}

function readInitialSyncedSettings(defaultProfileId: string | null = null): SyncedUserSettings {
  const local = loadLocalPreferences();
  const localResearch = loadLocalResearchPreferences();
  return {
    theme: local.theme,
    enablePromptCache: local.enablePromptCache,
    defaultNewWorkspaceCardKind: local.defaultNewWorkspaceCardKind,
    motionPreference: local.motionPreference,
    atlasFloatEnabled: local.atlasFloatEnabled,
    defaultProfileId,
    fontScale: local.fontScale,
    ...(localResearch ? { research: localResearch } : {}),
  };
}

function hasPersistedLocalPreferences(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return (
      window.localStorage.getItem(LOCAL_PREFERENCES_STORAGE_KEY) !== null ||
      window.localStorage.getItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY) !== null
    );
  } catch {
    return false;
  }
}

function mirrorSyncedSettingsToLocalPreferences(settings: SyncedUserSettings): void {
  saveLocalPreferences({
    theme: settings.theme,
    enablePromptCache: settings.enablePromptCache,
    defaultNewWorkspaceCardKind: settings.defaultNewWorkspaceCardKind,
    motionPreference: settings.motionPreference,
    atlasFloatEnabled: settings.atlasFloatEnabled,
    fontScale: settings.fontScale,
  });
}

function sameEncryptedSecretEnvelope(
  a: EncryptedSecretEnvelope,
  b: EncryptedSecretEnvelope,
): boolean {
  return a.v === b.v && a.salt === b.salt && a.iv === b.iv && a.ct === b.ct;
}

function sameSyncedResearchSettings(
  a: SyncedResearchSettings | undefined,
  b: SyncedResearchSettings | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  const normA = normalizeSyncedResearchSettings(a);
  const normB = normalizeSyncedResearchSettings(b);
  if (
    normA.defaultSearchProvider !== normB.defaultSearchProvider ||
    normA.defaultAgentMode !== normB.defaultAgentMode
  ) {
    return false;
  }
  const vaultA = normA.encryptedProviderVault;
  const vaultB = normB.encryptedProviderVault;
  if (vaultA === vaultB) {
    return true;
  }
  if (vaultA === undefined || vaultB === undefined) {
    return false;
  }
  const keysA = Object.keys(vaultA);
  const keysB = Object.keys(vaultB);
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    const envA = vaultA[key];
    const envB = vaultB[key];
    if (!envA || !envB || !sameEncryptedSecretEnvelope(envA, envB)) {
      return false;
    }
  }
  return true;
}

export function sameSyncedSettings(a: SyncedUserSettings, b: SyncedUserSettings): boolean {
  return (
    a.theme === b.theme &&
    a.enablePromptCache === b.enablePromptCache &&
    a.defaultNewWorkspaceCardKind === b.defaultNewWorkspaceCardKind &&
    a.motionPreference === b.motionPreference &&
    a.atlasFloatEnabled === b.atlasFloatEnabled &&
    a.defaultProfileId === b.defaultProfileId &&
    a.fontScale === b.fontScale &&
    sameSyncedResearchSettings(a.research, b.research)
  );
}

type OpenRouterCallbackOutcome =
  | { readonly ok: true; readonly profileId: string }
  | { readonly ok: false; readonly error: string };

/**
 * Module-level cache keyed by `(StorageAdapter, rawSearch)` so React 19 `<StrictMode>`
 * unmount/remount attaches to the EXACT same in-flight PKCE exchange Promise instead of
 * cancelling it or re-running after `sessionStorage` was already consumed.
 */
const openRouterCallbackCache = new WeakMap<
  StorageAdapter,
  Map<string, Promise<OpenRouterCallbackOutcome>>
>();

function buildCleanedOAuthUrl(location: Location): string {
  const params = new URLSearchParams(location.search);
  params.delete("code");
  params.delete("state");
  const remaining = params.toString();
  const searchPart = remaining.length > 0 ? `?${remaining}` : "";
  const hashPart = location.hash || "";
  return `/${searchPart}${hashPart}`;
}

function getOrStartOpenRouterCallback(
  storage: StorageAdapter,
  rawSearch: string,
  fetchImpl?: typeof fetch,
): Promise<OpenRouterCallbackOutcome> {
  let bySearch = openRouterCallbackCache.get(storage);
  if (!bySearch) {
    bySearch = new Map<string, Promise<OpenRouterCallbackOutcome>>();
    openRouterCallbackCache.set(storage, bySearch);
  }
  const existing = bySearch.get(rawSearch);
  if (existing) {
    return existing;
  }

  const run: Promise<OpenRouterCallbackOutcome> = (async () => {
    try {
      const result = await handleOpenRouterOAuthCallback({
        callbackUrlOrParams: rawSearch,
        storage,
        ...(fetchImpl ? { fetchImpl } : {}),
      });

      const existingProfile = await storage.getEntity("provider_profiles", result.profileId);
      if (!existingProfile || existingProfile.deleted_at !== null) {
        const now = Date.now();
        await storage.putEntity("provider_profiles", {
          id: result.profileId,
          name: "OpenRouter",
          adapter_kind: "openrouter_oauth",
          base_url: OPENROUTER_API_BASE_URL,
          default_model: "openai/gpt-4o-mini",
          config_json: JSON.stringify({ isDefault: true }),
          encrypted_secret: null,
          sync_scope: "local_only",
          created_at: now,
          updated_at: now,
          deleted_at: null,
        });
      }

      return { ok: true, profileId: result.profileId } as const;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "OpenRouter 授权回调处理失败";
      return { ok: false, error: msg } as const;
    } finally {
      if (typeof window !== "undefined" && window.location.pathname === "/oauth/openrouter") {
        window.history.replaceState({}, "", buildCleanedOAuthUrl(window.location));
      }
    }
  })();

  bySearch.set(rawSearch, run);
  return run;
}

function resolveInitialApiBaseUrl(raw: string | undefined): string {
  if (raw !== undefined) {
    const validated = validateAndNormalizeApiBaseUrl(raw);
    return validated.ok ? validated.value : "";
  }
  if (isNativeRuntime()) {
    const stored = loadServerConfigSync().apiBaseUrl;
    if (stored.length > 0) {
      return stored;
    }
    const envDefault =
      typeof import.meta !== "undefined" &&
      typeof (import.meta.env as Record<string, unknown> | undefined)?.VITE_DEFAULT_API_BASE_URL ===
        "string"
        ? String((import.meta.env as Record<string, unknown>).VITE_DEFAULT_API_BASE_URL)
        : "";
    const normalizedEnv = normalizeServerUrlInput(envDefault);
    return normalizedEnv.ok ? normalizedEnv.value : "";
  }
  return "";
}

function sameAuthStatus(a: CloudAuthStatus, b: CloudAuthStatus): boolean {
  return (
    a.reachable === b.reachable &&
    a.initialized === b.initialized &&
    a.authenticated === b.authenticated &&
    a.hasEnvPassword === b.hasEnvPassword &&
    a.hasUsername === b.hasUsername &&
    a.username === b.username &&
    a.vaultSalt === b.vaultSalt
  );
}

function resolveDefaultProfileId(
  profiles: readonly ProviderProfile[],
  secretIds: ReadonlySet<string>,
  currentDefaultId: string | null,
): string | null {
  if (currentDefaultId && profiles.some((p) => p.id === currentDefaultId && secretIds.has(p.id))) {
    return currentDefaultId;
  }
  const markedDefault = profiles.find((p) => p.config.isDefault === true && secretIds.has(p.id));
  if (markedDefault) {
    return markedDefault.id;
  }
  const firstReady = profiles.find((p) => secretIds.has(p.id));
  return firstReady?.id ?? null;
}

type MergeableSyncEntity = "workspaces" | "nodes" | "edges" | "workspace_links" | "chat_messages";

async function enqueueActiveEntitiesForMerge<E extends MergeableSyncEntity>(
  storage: StorageAdapter,
  entity: E,
  existingOutboxKeys: ReadonlySet<string>,
): Promise<void> {
  const records = await storage.listEntities(entity);
  for (const rec of records) {
    if (rec.deleted_at !== null) {
      continue;
    }
    if (existingOutboxKeys.has(`${entity}:${rec.id}`)) {
      continue;
    }
    // Preserve true entity timestamp (+1ms monotonic bump) for fair LWW merge and reset seq for new server.
    await storage.putEntity(entity, { ...rec, seq: 0 }, { now: rec.updated_at });
  }
}

export function useCloudAndModelRuntime({
  storage,
  fetchImpl,
  syncConfig,
  tabSyncChannel,
  onNavigate,
  onRemoteDataApplied,
  onFlushPendingPersistence,
  onBeforeClearLocalData,
  onLocalDataCleared,
  onSessionBoundaryReset,
  onSyncedSettingsApplied,
  getBusyIds,
  getEnablePromptCache,
  onStreamEvent,
}: UseCloudAndModelRuntimeOptions) {
  const [apiBaseUrl, setApiBaseUrlState] = useState<string>(() =>
    resolveInitialApiBaseUrl(syncConfig?.apiBaseUrl),
  );
  const [nativeHydrated, setNativeHydrated] = useState<boolean>(() => !isNativeRuntime());
  const [recentServerUrls, setRecentServerUrls] = useState<readonly string[]>(() =>
    isNativeRuntime() ? loadServerConfigSync().recentServerUrls : [],
  );
  const [nativeOfflineMode, setNativeOfflineMode] = useState<boolean>(() =>
    isNativeRuntime() ? loadServerConfigSync().offlineModeChosen : false,
  );
  const [authStatus, setAuthStatus] = useState<CloudAuthStatus>(OFFLINE_AUTH_STATUS);
  const [authProbeSettled, setAuthProbeSettled] = useState<boolean>(false);
  const [sessionExpiresAt, setSessionExpiresAt] = useState<number | null>(() =>
    readStoredSessionExpiresAt(),
  );
  const [dismissedLegacyVaultIds, setDismissedLegacyVaultIds] = useState<ReadonlySet<string>>(() =>
    readDismissedLegacyVaultIds(),
  );
  const [syncSnapshot, setSyncSnapshot] = useState<SyncEngineSnapshot | null>(null);
  const [initialCloudSyncSettled, setInitialCloudSyncSettled] = useState<boolean>(false);
  const [pendingOutboxCount, setPendingOutboxCount] = useState<number>(0);

  const [providerProfiles, setProviderProfiles] = useState<ProviderProfile[]>([]);
  const [localSecretProfileIds, setLocalSecretProfileIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [defaultProfileId, setDefaultProfileIdState] = useState<string | null>(null);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);

  const [masterKeyReady, setMasterKeyReady] = useState<boolean>(false);
  const [legacyVaultProfileIds, setLegacyVaultProfileIds] = useState<string[]>([]);
  const [syncedSettings, setSyncedSettings] = useState<SyncedUserSettings>(() =>
    readInitialSyncedSettings(null),
  );
  const [savedResearchKeyProviders, setSavedResearchKeyProviders] = useState<
    ReadonlySet<SearchProviderId>
  >(() => new Set());
  const researchApiKeysCacheRef = useRef<Partial<Record<ConcreteSearchProviderId, string>>>({});
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deferredHydrationIds, setDeferredHydrationIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const masterKeyStore = useMemo(() => new MasterKeyStore(storage), [storage]);
  const masterKeyRef = useRef<CryptoKey | null>(null);
  const authEpochRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const skipNextAutoProbeForBaseUrlRef = useRef<string | null>(null);
  const deferredSyncRef = useRef<{
    readonly password: string;
    readonly nextStatus: CloudAuthStatus;
    readonly baseUrl: string;
    readonly epoch: number;
    readonly broadcastVaultRotation: boolean;
    readonly derivedKey: CryptoKey | null;
  } | null>(null);
  const syncEngineRef = useRef<SyncEngine | null>(null);
  const syncEngineBaseUrlRef = useRef<string | null>(null);
  const syncUnsubRef = useRef<(() => void) | null>(null);
  const streamCoordinatorRef = useRef<StreamCoordinator | null>(null);
  const probeControllerRef = useRef<AbortController | null>(null);
  const onRemoteDataAppliedRef = useRef(onRemoteDataApplied);
  onRemoteDataAppliedRef.current = onRemoteDataApplied;
  const onFlushPendingPersistenceRef = useRef(onFlushPendingPersistence);
  onFlushPendingPersistenceRef.current = onFlushPendingPersistence;
  const onBeforeClearLocalDataRef = useRef(onBeforeClearLocalData);
  onBeforeClearLocalDataRef.current = onBeforeClearLocalData;
  const onLocalDataClearedRef = useRef(onLocalDataCleared);
  onLocalDataClearedRef.current = onLocalDataCleared;
  const onSessionBoundaryResetRef = useRef(onSessionBoundaryReset);
  onSessionBoundaryResetRef.current = onSessionBoundaryReset;
  const onSyncedSettingsAppliedRef = useRef(onSyncedSettingsApplied);
  onSyncedSettingsAppliedRef.current = onSyncedSettingsApplied;
  const getBusyIdsRef = useRef(getBusyIds);
  getBusyIdsRef.current = getBusyIds;
  const onStreamEventRef = useRef(onStreamEvent);
  onStreamEventRef.current = onStreamEvent;
  const getEnablePromptCacheRef = useRef(getEnablePromptCache);
  getEnablePromptCacheRef.current = getEnablePromptCache;
  const authStatusRef = useRef(authStatus);
  authStatusRef.current = authStatus;
  const apiBaseUrlRef = useRef(apiBaseUrl);
  apiBaseUrlRef.current = apiBaseUrl;
  const defaultProfileIdRef = useRef(defaultProfileId);
  defaultProfileIdRef.current = defaultProfileId;
  const syncedSettingsRef = useRef(syncedSettings);
  syncedSettingsRef.current = syncedSettings;
  const busyIdsRef = useRef<Set<string>>(new Set());
  const deferredHydrationIdsRef = useRef<Set<string>>(new Set());
  const hasPendingDeferredHydrationRef = useRef<boolean>(false);
  const pendingCleanupRef = useRef<Promise<void> | null>(null);
  const reprobeRef = useRef<((overrideBaseUrl?: string) => Promise<CloudAuthStatus>) | null>(null);

  const commitAuthStatus = useCallback((next: CloudAuthStatus) => {
    if (!sameAuthStatus(authStatusRef.current, next)) {
      authStatusRef.current = next;
      setAuthStatus(next);
    }
  }, []);

  const isCurrentAuthContext = useCallback((epoch: number, expectedBaseUrl: string): boolean => {
    return (
      isMountedRef.current &&
      authEpochRef.current === epoch &&
      apiBaseUrlRef.current === expectedBaseUrl
    );
  }, []);

  const getCombinedBusyIds = useCallback((): ReadonlySet<string> => {
    const external = getBusyIdsRef.current?.();
    if (!external || external.size === 0) {
      return busyIdsRef.current;
    }
    const merged = new Set<string>(busyIdsRef.current);
    for (const id of external) {
      merged.add(id);
    }
    return merged;
  }, []);

  const markEntityBusy = useCallback((id: string) => {
    if (!id || busyIdsRef.current.has(id)) {
      return;
    }
    const next = new Set(busyIdsRef.current);
    next.add(id);
    busyIdsRef.current = next;
    setBusyIds(next);
  }, []);

  const flushDeferredHydration = useCallback(async (): Promise<boolean> => {
    if (!hasPendingDeferredHydrationRef.current) {
      return false;
    }
    if (getCombinedBusyIds().size > 0) {
      return false;
    }
    hasPendingDeferredHydrationRef.current = false;
    if (deferredHydrationIdsRef.current.size > 0) {
      const empty = new Set<string>();
      deferredHydrationIdsRef.current = empty;
      setDeferredHydrationIds(empty);
    }
    await onRemoteDataAppliedRef.current();
    return true;
  }, [getCombinedBusyIds]);

  const triggerRemoteDataAppliedGuarded = useCallback(
    async (affectedIds?: readonly string[]) => {
      const activeBusy = getCombinedBusyIds();
      if (activeBusy.size > 0) {
        const deferredToAdd =
          affectedIds && affectedIds.length > 0
            ? affectedIds.filter((id) => activeBusy.has(id))
            : Array.from(activeBusy);
        if (deferredToAdd.length > 0) {
          hasPendingDeferredHydrationRef.current = true;
          const nextDeferred = new Set(deferredHydrationIdsRef.current);
          let changed = false;
          for (const id of deferredToAdd) {
            if (!nextDeferred.has(id)) {
              nextDeferred.add(id);
              changed = true;
            }
          }
          if (changed) {
            deferredHydrationIdsRef.current = nextDeferred;
            setDeferredHydrationIds(nextDeferred);
          }
          // If callers didn't provide per-entity granularity and busy locks are active,
          // defer the UI re-hydration until busy locks release (IDB already has the remote rows).
          if (!affectedIds || deferredToAdd.length === affectedIds.length) {
            return;
          }
        }
      }
      await onRemoteDataAppliedRef.current();
    },
    [getCombinedBusyIds],
  );

  const releaseEntityBusy = useCallback(
    (id: string) => {
      if (!busyIdsRef.current.has(id)) {
        return;
      }
      const nextBusy = new Set(busyIdsRef.current);
      nextBusy.delete(id);
      busyIdsRef.current = nextBusy;
      setBusyIds(nextBusy);

      if (deferredHydrationIdsRef.current.has(id)) {
        const nextDeferred = new Set(deferredHydrationIdsRef.current);
        nextDeferred.delete(id);
        deferredHydrationIdsRef.current = nextDeferred;
        setDeferredHydrationIds(nextDeferred);
      }

      if (hasPendingDeferredHydrationRef.current && getCombinedBusyIds().size === 0) {
        void flushDeferredHydration().catch((err: unknown) => {
          console.error("[useCloudAndModelRuntime] Failed to flush deferred hydration:", err);
        });
      }
    },
    [flushDeferredHydration, getCombinedBusyIds],
  );

  const refreshProfilesAndOutbox = useCallback(async () => {
    const [rawProfiles, secretIds, outboxCount] = await Promise.all([
      storage.listEntities("provider_profiles"),
      storage.listLocalSecretProfileIds(),
      storage.countOutbox(),
    ]);
    const domainProfiles = rawProfiles.map(syncProviderProfileToDomain);
    const secretSet = new Set(secretIds);
    const v1ProfileIds = rawProfiles
      .filter(
        (rec) => rec.deleted_at === null && getEncryptedSecretVersion(rec.encrypted_secret) === 1,
      )
      .map((rec) => rec.id);

    setProviderProfiles(domainProfiles);
    setLocalSecretProfileIds(secretSet);
    setLegacyVaultProfileIds(v1ProfileIds);
    setDefaultProfileIdState((prev) => resolveDefaultProfileId(domainProfiles, secretSet, prev));
    if (syncEngineRef.current) {
      const engine = syncEngineRef.current;
      const enginePending = await engine.refreshPendingOutboxCount();
      if (syncEngineRef.current === engine) {
        setSyncSnapshot(engine.getSnapshot());
        setPendingOutboxCount(enginePending);
        return;
      }
    }
    setPendingOutboxCount(outboxCount);
  }, [storage]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      authEpochRef.current += 1;
    };
  }, []);

  const refreshResearchKeyCache = useCallback(
    async (settingsOverride?: SyncedUserSettings) => {
      const epoch = authEpochRef.current;
      const targetSettings = settingsOverride ?? syncedSettingsRef.current;
      const nextKeys: Partial<Record<ConcreteSearchProviderId, string>> = {};
      const nextProviders = new Set<SearchProviderId>();
      const vault = targetSettings.research?.encryptedProviderVault;
      const vaultDecryptable = authStatusRef.current.authenticated && masterKeyRef.current !== null;
      if (vault && vaultDecryptable) {
        for (const key of Object.keys(vault)) {
          if (isSearchProviderId(key)) {
            nextProviders.add(key);
          }
        }
      }
      for (const provider of CONCRETE_SEARCH_PROVIDER_IDS) {
        try {
          const secret = await storage.getLocalSecret(getResearchLocalSecretId(provider));
          if (authEpochRef.current !== epoch) {
            return researchApiKeysCacheRef.current;
          }
          if (secret && secret.trim().length > 0) {
            nextKeys[provider] = secret.trim();
            nextProviders.add(provider);
          }
        } catch {
          // Ignore individual storage read errors
        }
      }
      if (authEpochRef.current !== epoch) {
        return researchApiKeysCacheRef.current;
      }
      researchApiKeysCacheRef.current = nextKeys;
      if (isMountedRef.current) {
        setSavedResearchKeyProviders(nextProviders);
      }
      return nextKeys;
    },
    [storage],
  );

  useEffect(() => {
    void refreshResearchKeyCache();
  }, [refreshResearchKeyCache]);

  const autoDecryptV2ResearchVault = useCallback(
    async (
      masterKey: CryptoKey | null,
      expectedAuthEpoch?: number,
      expectedVaultSalt?: string | null,
    ) => {
      if (!masterKey) {
        return;
      }
      const epoch = expectedAuthEpoch ?? authEpochRef.current;
      const saltToEnforce =
        expectedVaultSalt !== undefined
          ? (expectedVaultSalt ?? undefined)
          : (authStatusRef.current.vaultSalt ?? undefined);
      const settingsRec = await storage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID);
      if (
        !isMountedRef.current ||
        authEpochRef.current !== epoch ||
        masterKeyRef.current !== masterKey
      ) {
        return;
      }
      if (!settingsRec || settingsRec.deleted_at !== null) {
        return;
      }
      const parsed = parseSyncedUserSettingsJson(settingsRec.settings_json);
      const vault = parsed?.research?.encryptedProviderVault;
      if (!vault) {
        return;
      }
      let decryptedAny = false;
      for (const [providerKey, envelope] of Object.entries(vault)) {
        if (!isConcreteSearchProviderId(providerKey) || envelope.v !== 2) {
          continue;
        }
        try {
          const plaintext = await decryptSecretWithMasterKey(
            JSON.stringify(envelope),
            masterKey,
            saltToEnforce,
          );
          if (
            !isMountedRef.current ||
            authEpochRef.current !== epoch ||
            masterKeyRef.current !== masterKey
          ) {
            return;
          }
          const secretId = getResearchLocalSecretId(providerKey);
          const existingLocal = await storage.getLocalSecret(secretId);
          if (
            !isMountedRef.current ||
            authEpochRef.current !== epoch ||
            masterKeyRef.current !== masterKey
          ) {
            return;
          }
          if (existingLocal !== plaintext) {
            await storage.setLocalSecret(secretId, plaintext);
            decryptedAny = true;
          }
        } catch {
          // Master key or vault salt mismatch for this research key; skip cleanly.
        }
      }
      if (decryptedAny && isMountedRef.current && authEpochRef.current === epoch) {
        await refreshResearchKeyCache(parsed);
      }
    },
    [refreshResearchKeyCache, storage],
  );

  const autoDecryptV2Profiles = useCallback(
    async (
      masterKey: CryptoKey | null,
      expectedAuthEpoch?: number,
      expectedVaultSalt?: string | null,
    ) => {
      if (!masterKey) {
        return;
      }
      const epoch = expectedAuthEpoch ?? authEpochRef.current;
      const saltToEnforce =
        expectedVaultSalt !== undefined
          ? (expectedVaultSalt ?? undefined)
          : (authStatusRef.current.vaultSalt ?? undefined);
      const rawProfiles = await storage.listEntities("provider_profiles");
      if (
        !isMountedRef.current ||
        authEpochRef.current !== epoch ||
        masterKeyRef.current !== masterKey
      ) {
        return;
      }
      let decryptedAny = false;
      for (const rec of rawProfiles) {
        if (rec.deleted_at !== null || !rec.encrypted_secret) {
          continue;
        }
        if (getEncryptedSecretVersion(rec.encrypted_secret) !== 2) {
          continue;
        }
        try {
          const plaintext = await decryptSecretWithMasterKey(
            rec.encrypted_secret,
            masterKey,
            saltToEnforce,
          );
          if (
            !isMountedRef.current ||
            authEpochRef.current !== epoch ||
            masterKeyRef.current !== masterKey
          ) {
            return;
          }
          const existingLocal = await storage.getLocalSecret(rec.id);
          if (
            !isMountedRef.current ||
            authEpochRef.current !== epoch ||
            masterKeyRef.current !== masterKey
          ) {
            return;
          }
          if (existingLocal !== plaintext) {
            await storage.setLocalSecret(rec.id, plaintext);
            decryptedAny = true;
          }
        } catch {
          // Master key or vault salt mismatch for this record; skip cleanly without throwing.
        }
      }
      await autoDecryptV2ResearchVault(masterKey, epoch, saltToEnforce);
      if (decryptedAny && isMountedRef.current && authEpochRef.current === epoch) {
        await refreshProfilesAndOutbox();
      }
    },
    [autoDecryptV2ResearchVault, refreshProfilesAndOutbox, storage],
  );

  const clearCachedCloudSecretsAndVaultKey = useCallback(
    async (
      expectedAuthEpoch?: number,
      options?: {
        readonly clearSharedStorage?: boolean;
        readonly clearAllResearchSecrets?: boolean;
      },
    ) => {
      const epoch = expectedAuthEpoch ?? authEpochRef.current;
      if (authEpochRef.current !== epoch) {
        return;
      }
      masterKeyRef.current = null;
      researchApiKeysCacheRef.current = {};
      if (isMountedRef.current) {
        setMasterKeyReady(false);
        setSavedResearchKeyProviders(new Set());
      }
      if (options?.clearSharedStorage === false) {
        return;
      }
      await masterKeyStore.clear().catch(() => {});
      if (authEpochRef.current !== epoch) {
        return;
      }
      try {
        const [rawProfiles, rawUserSettings] = await Promise.all([
          storage.listEntities("provider_profiles", {
            includeDeleted: true,
          }),
          storage.listEntities("user_settings", {
            includeDeleted: true,
          }),
        ]);
        if (authEpochRef.current !== epoch) {
          return;
        }
        for (const rec of rawProfiles) {
          if (rec.sync_scope === "cloud" && rec.encrypted_secret !== null) {
            await storage.deleteLocalSecret(rec.id);
            if (authEpochRef.current !== epoch) {
              return;
            }
          }
        }
        const providersToClear = new Set<ConcreteSearchProviderId>();
        if (options?.clearAllResearchSecrets) {
          for (const provider of CONCRETE_SEARCH_PROVIDER_IDS) {
            providersToClear.add(provider);
          }
          if (typeof window !== "undefined") {
            try {
              window.localStorage.removeItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY);
            } catch {
              // Ignore storage access errors
            }
          }
          if (syncedSettingsRef.current.research !== undefined) {
            const { research: _dropped, ...restSettings } = syncedSettingsRef.current;
            syncedSettingsRef.current = restSettings;
            if (isMountedRef.current) {
              setSyncedSettings(restSettings);
            }
          }
        } else {
          const memVault = syncedSettingsRef.current.research?.encryptedProviderVault;
          if (memVault) {
            for (const providerKey of Object.keys(memVault)) {
              if (isConcreteSearchProviderId(providerKey)) {
                providersToClear.add(providerKey);
              }
            }
          }
          for (const settingsRec of rawUserSettings) {
            for (const providerKey of extractVaultConcreteProviderIdsFromJson(
              settingsRec.settings_json,
            )) {
              providersToClear.add(providerKey);
            }
          }
        }
        for (const providerKey of providersToClear) {
          await storage.deleteLocalSecret(getResearchLocalSecretId(providerKey));
          if (authEpochRef.current !== epoch) {
            return;
          }
        }
        if (authEpochRef.current === epoch) {
          await refreshResearchKeyCache();
        }
        if (isMountedRef.current && authEpochRef.current === epoch) {
          await refreshProfilesAndOutbox();
        }
      } catch {
        // Best-effort cleanup on auth revocation/logout.
      }
    },
    [masterKeyStore, refreshProfilesAndOutbox, refreshResearchKeyCache, storage],
  );

  const scheduleCachedCloudSecretsCleanup = useCallback(
    (
      epoch: number,
      options?: {
        readonly clearSharedStorage?: boolean;
        readonly clearAllResearchSecrets?: boolean;
        readonly resetSyncCursor?: boolean;
      },
    ): Promise<void> => {
      const prevCleanup = pendingCleanupRef.current;
      const cleanup = (async () => {
        if (prevCleanup) {
          await prevCleanup.catch(() => {});
        }
        await clearCachedCloudSecretsAndVaultKey(epoch, options);
        if (options?.resetSyncCursor && authEpochRef.current === epoch) {
          await storage
            .updateSyncMeta({
              cursor: 0,
              lastSyncAt: null,
              lastPushAt: null,
              lastPullAt: null,
            })
            .catch(() => {});
        }
      })();
      pendingCleanupRef.current = cleanup;
      void cleanup.finally(() => {
        if (pendingCleanupRef.current === cleanup) {
          pendingCleanupRef.current = null;
        }
      });
      return cleanup;
    },
    [clearCachedCloudSecretsAndVaultKey, storage],
  );

  const reconcileUserSettingsFromStorage = useCallback(
    async (options?: {
      readonly promoteLocalIfAbsent?: boolean;
      readonly expectedAuthEpoch?: number;
    }) => {
      const epoch = options?.expectedAuthEpoch ?? authEpochRef.current;
      const existing = await storage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID);
      if (!isMountedRef.current || authEpochRef.current !== epoch) {
        return;
      }
      if (existing && existing.deleted_at === null) {
        const parsed = parseSyncedUserSettingsJson(existing.settings_json);
        if (parsed) {
          mirrorSyncedSettingsToLocalPreferences(parsed);
          if (parsed.research) {
            saveLocalResearchPreferences(parsed.research);
          }
          if (!sameSyncedSettings(syncedSettingsRef.current, parsed)) {
            syncedSettingsRef.current = parsed;
            setSyncedSettings(parsed);
          }
          await refreshResearchKeyCache(parsed);
          if (!isMountedRef.current || authEpochRef.current !== epoch) {
            return;
          }
          const [rawProfiles, secretIds] = await Promise.all([
            storage.listEntities("provider_profiles"),
            storage.listLocalSecretProfileIds(),
          ]);
          if (!isMountedRef.current || authEpochRef.current !== epoch) {
            return;
          }
          const domainProfiles = rawProfiles.map(syncProviderProfileToDomain);
          const secretSet = new Set(secretIds);
          const candidateId = parsed.defaultProfileId;
          const canAdoptRemoteDefault =
            candidateId !== null &&
            domainProfiles.some((p) => p.id === candidateId && secretSet.has(p.id));
          setDefaultProfileIdState((prev) =>
            canAdoptRemoteDefault
              ? candidateId
              : resolveDefaultProfileId(domainProfiles, secretSet, prev),
          );
          onSyncedSettingsAppliedRef.current?.(parsed);
          return;
        }
      }

      const syncSnap = syncEngineRef.current?.getSnapshot() ?? null;
      const initialSyncSucceeded =
        syncSnap !== null &&
        syncSnap.lastSyncAt !== null &&
        syncSnap.state === "idle" &&
        syncSnap.lastError === null;

      if (
        options?.promoteLocalIfAbsent &&
        existing === null &&
        authStatusRef.current.authenticated &&
        initialSyncSucceeded &&
        hasPersistedLocalPreferences()
      ) {
        const currentDefaultId = defaultProfileIdRef.current;
        let syncedDefaultProfileId: string | null = null;
        if (currentDefaultId) {
          const defaultProfileRecord = await storage.getEntity(
            "provider_profiles",
            currentDefaultId,
          );
          if (!isMountedRef.current || authEpochRef.current !== epoch) {
            return;
          }
          if (
            defaultProfileRecord &&
            defaultProfileRecord.deleted_at === null &&
            defaultProfileRecord.sync_scope === "cloud"
          ) {
            syncedDefaultProfileId = defaultProfileRecord.id;
          }
        }
        const localSettings = readInitialSyncedSettings(syncedDefaultProfileId);
        syncedSettingsRef.current = localSettings;
        setSyncedSettings(localSettings);
        await storage.putEntity("user_settings", {
          id: DEFAULT_USER_SETTINGS_ID,
          settings_json: JSON.stringify(localSettings),
        });
        if (!isMountedRef.current || authEpochRef.current !== epoch) {
          return;
        }
        if (syncEngineRef.current) {
          await syncEngineRef.current.notifyLocalMutation();
        } else {
          setPendingOutboxCount(await storage.countOutbox());
        }
      }
    },
    [refreshResearchKeyCache, storage],
  );

  const stopSyncEngine = useCallback(() => {
    if (syncUnsubRef.current) {
      syncUnsubRef.current();
      syncUnsubRef.current = null;
    }
    if (syncEngineRef.current) {
      syncEngineRef.current.stop();
      syncEngineRef.current = null;
    }
    syncEngineBaseUrlRef.current = null;
    setSyncSnapshot(null);
    setInitialCloudSyncSettled(false);
  }, []);

  const startSyncEngine = useCallback(
    async (
      baseUrl: string,
      options?: {
        readonly triggerImmediateSync?: boolean;
        readonly expectedAuthEpoch?: number;
        readonly expectedBaseUrl?: string;
      },
    ) => {
      const validated = validateAndNormalizeApiBaseUrl(baseUrl);
      if (!validated.ok) {
        stopSyncEngine();
        return;
      }
      const normalizedUrl = validated.value;
      const isEngineContextStale = (): boolean =>
        !isMountedRef.current ||
        (options?.expectedAuthEpoch !== undefined &&
          authEpochRef.current !== options.expectedAuthEpoch) ||
        (options?.expectedBaseUrl !== undefined &&
          apiBaseUrlRef.current !== options.expectedBaseUrl);

      if (isEngineContextStale()) {
        return;
      }

      if (syncEngineRef.current && syncEngineBaseUrlRef.current !== normalizedUrl) {
        stopSyncEngine();
      }

      if (syncEngineRef.current) {
        const existingEngine = syncEngineRef.current;
        await existingEngine.resumeAfterAuth();
        if (isEngineContextStale()) {
          if (syncEngineRef.current === existingEngine) {
            stopSyncEngine();
          }
          return;
        }
        if (syncEngineRef.current === existingEngine) {
          setSyncSnapshot(existingEngine.getSnapshot());
          setPendingOutboxCount(existingEngine.getSnapshot().pendingOutboxCount);
        }
        return;
      }

      const crossOrigin = isCrossOriginApiBaseUrl(normalizedUrl);
      const handleAuthRevoked = (options?: {
        readonly clearSharedStorage?: boolean;
        readonly stopEngine?: boolean;
      }): void => {
        const prev = authStatusRef.current;
        const shouldClearShared =
          options?.clearSharedStorage ?? (!crossOrigin || isNativeRuntime());
        const alreadyRevoked =
          !prev.authenticated && prev.vaultSalt === null && masterKeyRef.current === null;
        if (alreadyRevoked && !shouldClearShared) {
          researchApiKeysCacheRef.current = {};
          if (isMountedRef.current) {
            setSavedResearchKeyProviders(new Set());
          }
          if (options?.stopEngine) {
            stopSyncEngine();
          }
          return;
        }
        authEpochRef.current += 1;
        const nextEpoch = authEpochRef.current;
        probeControllerRef.current?.abort();
        probeControllerRef.current = null;
        if (crossOrigin) {
          clearCrossOriginAuthToken(normalizedUrl);
        }
        if (options?.stopEngine) {
          stopSyncEngine();
        }
        commitAuthStatus({
          ...prev,
          authenticated: false,
          username: null,
          vaultSalt: null,
        });
        onSessionBoundaryResetRef.current?.();
        void scheduleCachedCloudSecretsCleanup(nextEpoch, {
          clearSharedStorage: shouldClearShared,
        });
      };

      const engine = new SyncEngine({
        storage,
        apiBaseUrl: normalizedUrl,
        credentials: crossOrigin ? "omit" : "same-origin",
        ...(crossOrigin
          ? {
              getAuthHeaders: (): Record<string, string> => {
                const token = getCrossOriginAuthToken(normalizedUrl);
                return token ? { Authorization: `Bearer ${token}` } : {};
              },
            }
          : {}),
        ...(fetchImpl ? { fetchImpl } : {}),
        ...(tabSyncChannel !== undefined ? { tabSyncChannel } : {}),
        ...(syncConfig?.debounceMs !== undefined ? { debounceMs: syncConfig.debounceMs } : {}),
        ...(syncConfig?.pollIntervalMs !== undefined
          ? { pollIntervalMs: syncConfig.pollIntervalMs }
          : {}),
        onCrossTabDataChanged: async () => {
          await triggerRemoteDataAppliedGuarded();
          await autoDecryptV2Profiles(masterKeyRef.current);
          await refreshProfilesAndOutbox();
          await reconcileUserSettingsFromStorage({ promoteLocalIfAbsent: false });
        },
        onCrossTabAuthChanged: async (reason: TabSyncAuthReason) => {
          if (reason === "vault_rotated") {
            // Advance authEpoch immediately and abort any in-flight probe so stale PBKDF2 or
            // probe callbacks can never overwrite the newly rotated key.
            authEpochRef.current += 1;
            const rotationEpoch = authEpochRef.current;
            probeControllerRef.current?.abort();
            probeControllerRef.current = null;
            // Immediately drop the retired in-memory master key so this tab can never encrypt
            // with the old salt while re-probing and loading the rotated key from vault_keys.
            masterKeyRef.current = null;
            if (isMountedRef.current) {
              setMasterKeyReady(false);
            }
            if (crossOrigin) {
              // Cross-origin mode stores per-tab Bearer tokens in sessionStorage while sharing
              // IndexedDB across tabs: clear ONLY this tab's Bearer token and stop its own
              // SyncEngine so Tab A's freshly saved shared vault_keys & local_secrets stay intact.
              clearCrossOriginAuthToken(normalizedUrl);
              stopSyncEngine();
            }
            if (pendingCleanupRef.current) {
              await pendingCleanupRef.current;
              if (!isCurrentAuthContext(rotationEpoch, normalizedUrl)) {
                return;
              }
            }
            if (reprobeRef.current) {
              await reprobeRef.current(normalizedUrl);
            }
            return;
          }
          handleAuthRevoked({ clearSharedStorage: true });
        },
      });
      syncEngineRef.current = engine;
      syncEngineBaseUrlRef.current = normalizedUrl;
      setInitialCloudSyncSettled(false);
      setSyncSnapshot(engine.getSnapshot());
      let pendingRemoteApply: Promise<void> = Promise.resolve();
      syncUnsubRef.current = engine.subscribe((event) => {
        if (syncEngineRef.current !== engine) {
          return;
        }
        setSyncSnapshot(event.snapshot);
        setPendingOutboxCount(event.snapshot.pendingOutboxCount);
        if (event.type === "state_changed" && event.nextState === "auth_required") {
          handleAuthRevoked({
            clearSharedStorage: !crossOrigin || isNativeRuntime(),
            stopEngine: crossOrigin,
          });
        }
        if (
          (event.type === "pull_completed" && event.appliedCount > 0) ||
          event.type === "full_resync_completed" ||
          (event.type === "push_completed" && event.conflictCount > 0)
        ) {
          const applyTask = triggerRemoteDataAppliedGuarded()
            .catch((err: unknown) => {
              console.error("[useCloudAndModelRuntime] Failed to apply remote state:", err);
            })
            .finally(() => {
              if (
                (event.type === "pull_completed" || event.type === "full_resync_completed") &&
                syncEngineRef.current === engine &&
                isMountedRef.current
              ) {
                setInitialCloudSyncSettled(true);
              }
            });
          pendingRemoteApply = pendingRemoteApply.then(() => applyTask);
          void (async () => {
            await autoDecryptV2Profiles(masterKeyRef.current);
            await refreshProfilesAndOutbox();
            await reconcileUserSettingsFromStorage({ promoteLocalIfAbsent: false });
          })().catch((err: unknown) => {
            console.error("[useCloudAndModelRuntime] Failed to refresh profiles/settings:", err);
          });
        } else if (event.type === "pull_completed" && event.appliedCount === 0) {
          if (syncEngineRef.current === engine && isMountedRef.current) {
            setInitialCloudSyncSettled(true);
          }
        }
      });
      await engine.start();
      if (isEngineContextStale() || syncEngineRef.current !== engine) {
        if (syncEngineRef.current === engine) {
          stopSyncEngine();
        } else {
          engine.stop();
        }
        return;
      }
      setSyncSnapshot(engine.getSnapshot());
      setPendingOutboxCount(engine.getSnapshot().pendingOutboxCount);
      if (options?.triggerImmediateSync) {
        await engine.syncNow();
        await pendingRemoteApply;
        if (isEngineContextStale() || syncEngineRef.current !== engine) {
          if (syncEngineRef.current === engine) {
            stopSyncEngine();
          }
          return;
        }
        setSyncSnapshot(engine.getSnapshot());
        setPendingOutboxCount(engine.getSnapshot().pendingOutboxCount);
        setInitialCloudSyncSettled(true);
      }
    },
    [
      autoDecryptV2Profiles,
      commitAuthStatus,
      fetchImpl,
      isCurrentAuthContext,
      reconcileUserSettingsFromStorage,
      refreshProfilesAndOutbox,
      scheduleCachedCloudSecretsCleanup,
      stopSyncEngine,
      storage,
      syncConfig?.debounceMs,
      syncConfig?.pollIntervalMs,
      tabSyncChannel,
      triggerRemoteDataAppliedGuarded,
    ],
  );

  const getProxyUrl = useCallback((): string | undefined => {
    const currentBaseUrl = apiBaseUrlRef.current.trim();
    if (currentBaseUrl.length > 0) {
      return `${currentBaseUrl}${DEFAULT_WORKER_PROXY_PATH}`;
    }
    if (isNativeRuntime()) {
      return undefined;
    }
    if (
      typeof window === "undefined" ||
      window.location?.protocol === "http:" ||
      window.location?.protocol === "https:"
    ) {
      return DEFAULT_WORKER_PROXY_PATH;
    }
    return undefined;
  }, []);

  const getAuthToken = useCallback((): string | null => {
    return getCrossOriginAuthToken(apiBaseUrlRef.current);
  }, []);

  const resolveProfileSecret = useCallback(
    async (profileId: string): Promise<string | null> => {
      const local = await storage.getLocalSecret(profileId);
      if (local && local.trim().length > 0) {
        return local;
      }
      const rec = await storage.getEntity("provider_profiles", profileId);
      if (
        rec &&
        rec.deleted_at === null &&
        rec.encrypted_secret &&
        getEncryptedSecretVersion(rec.encrypted_secret) === 2 &&
        masterKeyRef.current
      ) {
        try {
          const plaintext = await decryptSecretWithMasterKey(
            rec.encrypted_secret,
            masterKeyRef.current,
            authStatusRef.current.vaultSalt ?? undefined,
          );
          await storage.setLocalSecret(profileId, plaintext);
          return plaintext;
        } catch {
          return null;
        }
      }
      return local;
    },
    [storage],
  );

  // Lifecycle-managed StreamCoordinator (cleanly disposed on unmount or storage/fetchImpl change).
  // Resolves proxy URL and cross-origin auth token lazily at dispatch time so auth transitions,
  // password changes, URL updates, or background 401s NEVER tear down active AI streams.
  useEffect(() => {
    const coordinator = new StreamCoordinator({
      storage,
      resolveSecret: resolveProfileSecret,
      getProxyUrl,
      getAuthToken,
      getEnablePromptCache: () =>
        getEnablePromptCacheRef.current ? getEnablePromptCacheRef.current() : true,
      ...(fetchImpl ? { fetchImpl } : {}),
      onRequestSyncPush: async () => {
        if (onFlushPendingPersistenceRef.current) {
          await onFlushPendingPersistenceRef.current().catch(() => {});
        }
        if (syncEngineRef.current) {
          await syncEngineRef.current.flushNow();
        } else {
          const count = await storage.countOutbox();
          setPendingOutboxCount(count);
        }
      },
    });
    streamCoordinatorRef.current = coordinator;
    const unsub = coordinator.subscribe((event) => {
      onStreamEventRef.current(event);
    });
    return () => {
      unsub();
      coordinator.dispose();
      if (streamCoordinatorRef.current === coordinator) {
        streamCoordinatorRef.current = null;
      }
    };
  }, [fetchImpl, getAuthToken, getProxyUrl, resolveProfileSecret, storage]);

  const notifyLocalMutation = useCallback(async () => {
    if (syncEngineRef.current) {
      await syncEngineRef.current.notifyLocalMutation();
    } else {
      const count = await storage.countOutbox();
      setPendingOutboxCount(count);
    }
  }, [storage]);

  const promoteOfflineResearchKeysToCloudVault = useCallback(
    async (masterKey: CryptoKey, vaultSalt: string, epoch: number) => {
      const syncSnap = syncEngineRef.current?.getSnapshot() ?? null;
      const initialSyncSucceeded =
        syncSnap !== null &&
        syncSnap.lastSyncAt !== null &&
        syncSnap.state === "idle" &&
        syncSnap.lastError === null;
      if (!initialSyncSucceeded || !authStatusRef.current.authenticated) {
        return;
      }

      const localKeys: Partial<Record<ConcreteSearchProviderId, string>> = {};
      for (const provider of CONCRETE_SEARCH_PROVIDER_IDS) {
        const secret = await storage.getLocalSecret(getResearchLocalSecretId(provider));
        if (!isMountedRef.current || authEpochRef.current !== epoch) {
          return;
        }
        if (secret && secret.trim().length > 0) {
          localKeys[provider] = secret.trim();
        }
      }
      const localProviderEntries = Object.entries(localKeys) as Array<
        [ConcreteSearchProviderId, string]
      >;
      if (localProviderEntries.length === 0) {
        return;
      }

      const existingRec = await storage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID);
      if (!isMountedRef.current || authEpochRef.current !== epoch) {
        return;
      }
      const baseSettings =
        existingRec && existingRec.deleted_at === null
          ? (parseSyncedUserSettingsJson(existingRec.settings_json) ?? syncedSettingsRef.current)
          : syncedSettingsRef.current;
      const baseResearch = normalizeSyncedResearchSettings(baseSettings.research);
      const nextVault: Record<string, EncryptedSecretEnvelope> = {
        ...(baseResearch.encryptedProviderVault ?? {}),
      };

      let changed = false;
      for (const [provider, plaintext] of localProviderEntries) {
        if (nextVault[provider]) {
          continue;
        }
        const encryptedJson = await encryptSecretWithMasterKey(plaintext, masterKey, vaultSalt);
        if (!isMountedRef.current || authEpochRef.current !== epoch) {
          return;
        }
        nextVault[provider] = JSON.parse(encryptedJson) as EncryptedSecretEnvelope;
        changed = true;
      }
      if (!changed) {
        return;
      }

      const nextResearch: SyncedResearchSettings = {
        defaultSearchProvider: baseResearch.defaultSearchProvider,
        ...(baseResearch.defaultAgentMode !== undefined
          ? { defaultAgentMode: baseResearch.defaultAgentMode }
          : {}),
        encryptedProviderVault: nextVault,
      };
      const nextSettings: SyncedUserSettings = {
        ...baseSettings,
        research: nextResearch,
      };
      syncedSettingsRef.current = nextSettings;
      setSyncedSettings(nextSettings);
      saveLocalResearchPreferences(nextResearch);
      await storage.putEntity("user_settings", {
        id: DEFAULT_USER_SETTINGS_ID,
        settings_json: JSON.stringify(nextSettings),
      });
      if (!isMountedRef.current || authEpochRef.current !== epoch) {
        return;
      }
      await refreshResearchKeyCache(nextSettings);
      if (!isMountedRef.current || authEpochRef.current !== epoch) {
        return;
      }
      await notifyLocalMutation();
    },
    [notifyLocalMutation, refreshResearchKeyCache, storage],
  );

  // Silent cloud auth probe on mount / apiBaseUrl change
  const probeAndMaybeStartSync = useCallback(
    async (baseUrl: string, signal?: AbortSignal) => {
      const validated = validateAndNormalizeApiBaseUrl(baseUrl);
      if (!validated.ok) {
        stopSyncEngine();
        masterKeyRef.current = null;
        setMasterKeyReady(false);
        commitAuthStatus(OFFLINE_AUTH_STATUS);
        setAuthProbeSettled(true);
        return OFFLINE_AUTH_STATUS;
      }
      const probeEpoch = authEpochRef.current;
      const normalizedUrl = validated.value;
      if (isNativeRuntime() && normalizedUrl.length === 0) {
        stopSyncEngine();
        masterKeyRef.current = null;
        setMasterKeyReady(false);
        commitAuthStatus(OFFLINE_AUTH_STATUS);
        setAuthProbeSettled(true);
        return OFFLINE_AUTH_STATUS;
      }
      if (pendingCleanupRef.current) {
        await pendingCleanupRef.current;
        if (signal?.aborted || !isCurrentAuthContext(probeEpoch, normalizedUrl)) {
          return authStatusRef.current;
        }
      }
      const nextStatus = await probeCloudAuthStatus(normalizedUrl, fetchImpl, signal);
      if (signal?.aborted || !isCurrentAuthContext(probeEpoch, normalizedUrl)) {
        return nextStatus;
      }
      commitAuthStatus(nextStatus);
      setAuthProbeSettled(true);
      if (nextStatus.reachable && nextStatus.authenticated) {
        const storedExpiry = readStoredSessionExpiresAt();
        if (storedExpiry === null) {
          const fallbackExpiry = Date.now() + THIRTY_DAYS_MS;
          writeStoredSessionExpiresAt(fallbackExpiry);
          setSessionExpiresAt(fallbackExpiry);
        } else {
          setSessionExpiresAt(storedExpiry);
        }
        if (nextStatus.vaultSalt) {
          const loadedKey = await masterKeyStore.loadMasterKey(nextStatus.vaultSalt);
          if (signal?.aborted || !isCurrentAuthContext(probeEpoch, normalizedUrl)) {
            return nextStatus;
          }
          masterKeyRef.current = loadedKey;
          setMasterKeyReady(loadedKey !== null);
          if (loadedKey) {
            await autoDecryptV2Profiles(loadedKey, probeEpoch, nextStatus.vaultSalt);
          }
        } else {
          masterKeyRef.current = null;
          setMasterKeyReady(false);
        }
        if (signal?.aborted || !isCurrentAuthContext(probeEpoch, normalizedUrl)) {
          return nextStatus;
        }
        await startSyncEngine(normalizedUrl, {
          triggerImmediateSync: true,
          expectedAuthEpoch: probeEpoch,
          expectedBaseUrl: normalizedUrl,
        });
        if (signal?.aborted || !isCurrentAuthContext(probeEpoch, normalizedUrl)) {
          return nextStatus;
        }
        await autoDecryptV2Profiles(masterKeyRef.current, probeEpoch, nextStatus.vaultSalt);
        if (signal?.aborted || !isCurrentAuthContext(probeEpoch, normalizedUrl)) {
          return nextStatus;
        }
        await refreshProfilesAndOutbox();
        if (signal?.aborted || !isCurrentAuthContext(probeEpoch, normalizedUrl)) {
          return nextStatus;
        }
        await reconcileUserSettingsFromStorage({
          promoteLocalIfAbsent: true,
          expectedAuthEpoch: probeEpoch,
        });
        if (
          masterKeyRef.current &&
          nextStatus.vaultSalt &&
          !signal?.aborted &&
          isCurrentAuthContext(probeEpoch, normalizedUrl)
        ) {
          await promoteOfflineResearchKeysToCloudVault(
            masterKeyRef.current,
            nextStatus.vaultSalt,
            probeEpoch,
          );
        }
      } else {
        stopSyncEngine();
        if (nextStatus.reachable) {
          const crossOrigin = isCrossOriginApiBaseUrl(normalizedUrl);
          if (crossOrigin) {
            clearCrossOriginAuthToken(normalizedUrl);
          }
          await scheduleCachedCloudSecretsCleanup(probeEpoch, {
            clearSharedStorage: !crossOrigin || isNativeRuntime(),
          });
        } else {
          masterKeyRef.current = null;
          setMasterKeyReady(false);
        }
      }
      return nextStatus;
    },
    [
      autoDecryptV2Profiles,
      commitAuthStatus,
      fetchImpl,
      isCurrentAuthContext,
      masterKeyStore,
      promoteOfflineResearchKeysToCloudVault,
      reconcileUserSettingsFromStorage,
      refreshProfilesAndOutbox,
      scheduleCachedCloudSecretsCleanup,
      startSyncEngine,
      stopSyncEngine,
    ],
  );

  // Cold-start native hydration: load persisted Bearer tokens + server config from secureStorage
  // BEFORE running the initial cloud auth probe so native apps stay signed in without flashing login.
  useEffect(() => {
    if (!isNativeRuntime()) {
      return;
    }
    let active = true;
    void (async () => {
      await hydrateNativeAuthTokens();
      const hydratedConfig = await hydrateServerConfigFromNative();
      if (!active) {
        return;
      }
      setRecentServerUrls(hydratedConfig.recentServerUrls);
      setNativeOfflineMode(hydratedConfig.offlineModeChosen);
      if (
        syncConfig?.apiBaseUrl === undefined &&
        hydratedConfig.apiBaseUrl.length > 0 &&
        apiBaseUrlRef.current.length === 0
      ) {
        apiBaseUrlRef.current = hydratedConfig.apiBaseUrl;
        setApiBaseUrlState(hydratedConfig.apiBaseUrl);
      }
      setNativeHydrated(true);
    })();
    return () => {
      active = false;
    };
  }, [syncConfig?.apiBaseUrl]);

  useEffect(() => {
    if (!nativeHydrated) {
      return;
    }
    if (skipNextAutoProbeForBaseUrlRef.current === apiBaseUrl) {
      skipNextAutoProbeForBaseUrlRef.current = null;
      return;
    }
    probeControllerRef.current?.abort();
    const controller = new AbortController();
    probeControllerRef.current = controller;
    void probeAndMaybeStartSync(apiBaseUrl, controller.signal).catch((err: unknown) => {
      console.error("[useCloudAndModelRuntime] Auth probe failed:", err);
    });
    return () => {
      controller.abort();
      if (probeControllerRef.current === controller) {
        probeControllerRef.current = null;
      }
      stopSyncEngine();
    };
  }, [apiBaseUrl, nativeHydrated, probeAndMaybeStartSync, stopSyncEngine]);

  // OpenRouter PKCE OAuth callback boot handler (`/oauth/openrouter?code=...&state=...`)
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    if (window.location.pathname !== "/oauth/openrouter") {
      return;
    }
    const rawSearch = window.location.search;
    if (!rawSearch) {
      return;
    }

    let active = true;
    const callbackPromise = getOrStartOpenRouterCallback(storage, rawSearch, fetchImpl);
    void callbackPromise
      .then(async (outcome) => {
        if (!active) return;
        if (outcome.ok) {
          await refreshProfilesAndOutbox().catch((err: unknown) => {
            console.error("[useCloudAndModelRuntime] OAuth profile refresh failed:", err);
          });
          if (!active) return;
          setDefaultProfileIdState(outcome.profileId);
          setOauthNotice("OpenRouter PKCE 授权成功，受限 API Key 已安全保存至本机。");
        } else {
          setOauthNotice(`OpenRouter 授权失败：${outcome.error}`);
        }
      })
      .catch((err: unknown) => {
        if (!active) return;
        const msg = err instanceof Error ? err.message : "OpenRouter 授权回调处理失败";
        setOauthNotice(`OpenRouter 授权失败：${msg}`);
      });

    return () => {
      active = false;
    };
  }, [fetchImpl, refreshProfilesAndOutbox, storage]);

  const updateSyncedSettings = useCallback(
    async (patch: Partial<SyncedUserSettings>) => {
      const next: SyncedUserSettings = {
        ...syncedSettingsRef.current,
        ...patch,
      };
      syncedSettingsRef.current = next;
      setSyncedSettings(next);
      const hasLocalPreferencePatch =
        patch.theme !== undefined ||
        patch.enablePromptCache !== undefined ||
        patch.defaultNewWorkspaceCardKind !== undefined ||
        patch.motionPreference !== undefined ||
        patch.atlasFloatEnabled !== undefined ||
        patch.fontScale !== undefined;
      if (hasLocalPreferencePatch) {
        mirrorSyncedSettingsToLocalPreferences(next);
      }
      if (patch.research !== undefined) {
        saveLocalResearchPreferences(normalizeSyncedResearchSettings(patch.research));
      }
      onSyncedSettingsAppliedRef.current?.(next);

      if (authStatusRef.current.authenticated || syncEngineRef.current !== null) {
        await storage.putEntity("user_settings", {
          id: DEFAULT_USER_SETTINGS_ID,
          settings_json: JSON.stringify(next),
        });
        await notifyLocalMutation();
      }
    },
    [notifyLocalMutation, storage],
  );

  const saveProfile = useCallback(
    async (input: SaveProviderProfileInput): Promise<{ ok: boolean; error?: string }> => {
      try {
        const profileId = input.id ?? generateStorageId("prof");
        const existing = input.id ? await storage.getEntity("provider_profiles", input.id) : null;
        const existingSecret = input.id ? await storage.getLocalSecret(input.id) : null;
        const effectiveKey = input.apiKey.trim() || existingSecret || "";

        if (input.enableE2eeSync && effectiveKey.length === 0) {
          return { ok: false, error: "开启端到端加密同步前请先填写 API Key" };
        }

        let encryptedSecret: string | null = null;
        let syncScope: "cloud" | "local_only" = "local_only";

        if (input.enableE2eeSync) {
          try {
            const hasExplicitPassphrase = input.e2eePassphrase.trim().length > 0;
            const currentVaultSalt = authStatusRef.current.vaultSalt;
            if (!hasExplicitPassphrase && masterKeyRef.current && currentVaultSalt) {
              encryptedSecret = await encryptSecretWithMasterKey(
                effectiveKey,
                masterKeyRef.current,
                currentVaultSalt,
              );
            } else {
              encryptedSecret = await encryptSecret(effectiveKey, input.e2eePassphrase);
            }
            syncScope = "cloud";
          } catch (err) {
            return {
              ok: false,
              error: err instanceof Error ? err.message : "密钥加密失败",
            };
          }
        } else if (
          existing &&
          input.apiKey.trim().length === 0 &&
          existing.encrypted_secret !== null &&
          existing.sync_scope === "cloud"
        ) {
          // P2-5: Preserve existing encrypted_secret & cloud sync_scope when editing profile
          // metadata without providing a new API key (e.g. after skipping legacy v1 migration).
          encryptedSecret = existing.encrypted_secret;
          syncScope = existing.sync_scope;
        }

        if (effectiveKey.length > 0) {
          await storage.setLocalSecret(profileId, effectiveKey);
        }

        const now = Date.now();
        const domainProfile: ProviderProfile = {
          id: profileId,
          name: input.name,
          adapterKind: input.adapterKind,
          baseUrl: input.baseUrl,
          defaultModel: input.defaultModel,
          config: {
            useProxy: input.useProxy,
            isDefault: input.setAsDefault,
          },
          encryptedSecret,
          syncScope,
          createdAt: existing?.created_at ?? now,
          updatedAt: now,
          deletedAt: null,
        };

        const record = providerProfileToSyncRecord(domainProfile);
        await storage.putEntity("provider_profiles", record);
        await refreshProfilesAndOutbox();
        if (input.setAsDefault && effectiveKey.length > 0) {
          setDefaultProfileIdState(profileId);
          const nextCloudDefaultId = syncScope === "cloud" ? profileId : null;
          if (syncedSettingsRef.current.defaultProfileId !== nextCloudDefaultId) {
            await updateSyncedSettings({ defaultProfileId: nextCloudDefaultId });
          }
        } else if (
          syncedSettingsRef.current.defaultProfileId === profileId &&
          syncScope !== "cloud"
        ) {
          await updateSyncedSettings({ defaultProfileId: null });
        }
        await notifyLocalMutation();
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "保存模型配置失败",
        };
      }
    },
    [notifyLocalMutation, refreshProfilesAndOutbox, storage, updateSyncedSettings],
  );

  const deleteProfile = useCallback(
    async (profileId: string) => {
      await storage.deleteEntity("provider_profiles", profileId);
      await storage.deleteLocalSecret(profileId);
      await refreshProfilesAndOutbox();
      if (syncedSettingsRef.current.defaultProfileId === profileId) {
        await updateSyncedSettings({ defaultProfileId: null });
      }
      await notifyLocalMutation();
    },
    [notifyLocalMutation, refreshProfilesAndOutbox, storage, updateSyncedSettings],
  );

  const setDefaultProfile = useCallback(
    (profileId: string) => {
      setDefaultProfileIdState(profileId);
      void (async () => {
        try {
          const profiles = await storage.listEntities("provider_profiles");
          const targetProfile = profiles.find((rec) => rec.id === profileId);
          for (const rec of profiles) {
            const domain = syncProviderProfileToDomain(rec);
            const shouldBeDefault = rec.id === profileId;
            if ((domain.config.isDefault === true) !== shouldBeDefault) {
              await storage.putEntity("provider_profiles", {
                ...rec,
                config_json: JSON.stringify({ ...domain.config, isDefault: shouldBeDefault }),
              });
            }
          }
          await refreshProfilesAndOutbox();
          const nextCloudDefaultId =
            targetProfile &&
            targetProfile.deleted_at === null &&
            targetProfile.sync_scope === "cloud"
              ? targetProfile.id
              : null;
          if (syncedSettingsRef.current.defaultProfileId !== nextCloudDefaultId) {
            await updateSyncedSettings({ defaultProfileId: nextCloudDefaultId });
          }
          await notifyLocalMutation();
        } catch (err) {
          console.error("[useCloudAndModelRuntime] Failed to update default profile:", err);
        }
      })();
    },
    [notifyLocalMutation, refreshProfilesAndOutbox, storage, updateSyncedSettings],
  );

  const unlockEncryptedSecret = useCallback(
    async (profileId: string, passphrase: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        const rec = await storage.getEntity("provider_profiles", profileId);
        if (!rec?.encrypted_secret) {
          return { ok: false, error: "该配置档没有端到端加密密钥" };
        }
        const version = getEncryptedSecretVersion(rec.encrypted_secret);
        let plaintext: string;
        if (version === 2 && masterKeyRef.current) {
          plaintext = await decryptSecretWithMasterKey(
            rec.encrypted_secret,
            masterKeyRef.current,
            authStatusRef.current.vaultSalt ?? undefined,
          );
        } else {
          plaintext = await decryptSecret(rec.encrypted_secret, passphrase);
        }
        await storage.setLocalSecret(profileId, plaintext);
        await refreshProfilesAndOutbox();
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "解密失败，请核对口令",
        };
      }
    },
    [refreshProfilesAndOutbox, storage],
  );

  const migrateLegacyVaultSecrets = useCallback(
    async (legacyPassphrase: string): Promise<LegacyVaultMigrationResult> => {
      const currentMasterKey = masterKeyRef.current;
      const currentVaultSalt = authStatusRef.current.vaultSalt;
      if (!currentMasterKey || !currentVaultSalt) {
        return {
          ok: false,
          migratedCount: 0,
          failedProfileIds: legacyVaultProfileIds,
          error: "主密钥尚未就绪，请先重新登录",
        };
      }

      try {
        const rawProfiles = await storage.listEntities("provider_profiles");
        const { migrated, failedProfileIds } = await migrateLegacyVaultSecretsWithPassphrase({
          legacyPassphrase,
          masterKey: currentMasterKey,
          vaultSalt: currentVaultSalt,
          profiles: rawProfiles,
        });

        for (const entry of migrated) {
          const existing = await storage.getEntity("provider_profiles", entry.profileId);
          if (existing && existing.deleted_at === null) {
            await storage.putEntity("provider_profiles", {
              ...existing,
              encrypted_secret: entry.encryptedSecret,
              sync_scope: "cloud",
            });
            await storage.setLocalSecret(entry.profileId, entry.plaintext);
          }
        }

        await refreshProfilesAndOutbox();
        if (migrated.length > 0) {
          await notifyLocalMutation();
        }
        return {
          ok: migrated.length > 0 || failedProfileIds.length === 0,
          migratedCount: migrated.length,
          failedProfileIds,
          ...(migrated.length === 0 && failedProfileIds.length > 0
            ? { error: "旧版加密口令不正确，未能解密任何配置档" }
            : {}),
        };
      } catch (err) {
        return {
          ok: false,
          migratedCount: 0,
          failedProfileIds: legacyVaultProfileIds,
          error: err instanceof Error ? err.message : "迁移旧版加密密钥失败",
        };
      }
    },
    [legacyVaultProfileIds, notifyLocalMutation, refreshProfilesAndOutbox, storage],
  );

  const connectOpenRouter = useCallback(
    async (input: {
      readonly profileId?: string;
      readonly name: string;
      readonly defaultModel: string;
    }): Promise<{ ok: boolean; error?: string }> => {
      try {
        const profileId = input.profileId ?? generateStorageId("prof_openrouter");
        const now = Date.now();
        await storage.putEntity("provider_profiles", {
          id: profileId,
          name: input.name || "OpenRouter",
          adapter_kind: "openrouter_oauth",
          base_url: OPENROUTER_API_BASE_URL,
          default_model: input.defaultModel || "openai/gpt-4o-mini",
          config_json: JSON.stringify({ isDefault: true }),
          encrypted_secret: null,
          sync_scope: "local_only",
          created_at: now,
          updated_at: now,
          deleted_at: null,
        });
        await refreshProfilesAndOutbox();

        const result = await beginOpenRouterOAuth({
          callbackUrl: "/oauth/openrouter",
          profileId,
        });
        if (onNavigate) {
          onNavigate(result.authUrl);
        } else if (typeof window !== "undefined") {
          window.location.assign(result.authUrl);
        }
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "无法生成 OpenRouter 授权链接",
        };
      }
    },
    [onNavigate, refreshProfilesAndOutbox, storage],
  );

  const runPostAuthSyncSteps = useCallback(
    async (
      password: string,
      nextStatus: CloudAuthStatus,
      currentBaseUrl: string,
      epoch: number,
      broadcastVaultRotation: boolean,
      derivedKey: CryptoKey | null,
    ) => {
      if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
        return;
      }
      const vaultSalt = nextStatus.vaultSalt;

      await startSyncEngine(currentBaseUrl, {
        triggerImmediateSync: true,
        expectedAuthEpoch: epoch,
        expectedBaseUrl: currentBaseUrl,
      });
      if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
        return;
      }

      if (broadcastVaultRotation && vaultSalt) {
        syncEngineRef.current?.broadcastVaultRotated();
      }

      if (derivedKey && vaultSalt) {
        const rawProfiles = await storage.listEntities("provider_profiles");
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return;
        }
        const { upgraded, failedProfileIds } = await upgradeSamePasswordLegacySecrets({
          password,
          masterKey: derivedKey,
          vaultSalt,
          profiles: rawProfiles,
        });
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return;
        }
        for (const entry of upgraded) {
          const existing = await storage.getEntity("provider_profiles", entry.profileId);
          if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
            return;
          }
          if (existing && existing.deleted_at === null) {
            await storage.putEntity("provider_profiles", {
              ...existing,
              encrypted_secret: entry.encryptedSecret,
              sync_scope: "cloud",
            });
            if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
              return;
            }
            await storage.setLocalSecret(entry.profileId, entry.plaintext);
          }
        }
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return;
        }
        setLegacyVaultProfileIds(failedProfileIds);
        await autoDecryptV2Profiles(derivedKey, epoch, vaultSalt);
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return;
        }
        await refreshProfilesAndOutbox();
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return;
        }
        if (upgraded.length > 0) {
          await notifyLocalMutation();
          if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
            return;
          }
        }
      }

      await reconcileUserSettingsFromStorage({
        promoteLocalIfAbsent: true,
        expectedAuthEpoch: epoch,
      });
      if (derivedKey && vaultSalt && isCurrentAuthContext(epoch, currentBaseUrl)) {
        await autoDecryptV2ResearchVault(derivedKey, epoch, vaultSalt);
        if (isCurrentAuthContext(epoch, currentBaseUrl)) {
          await promoteOfflineResearchKeysToCloudVault(derivedKey, vaultSalt, epoch);
        }
      }
    },
    [
      autoDecryptV2Profiles,
      autoDecryptV2ResearchVault,
      isCurrentAuthContext,
      notifyLocalMutation,
      promoteOfflineResearchKeysToCloudVault,
      reconcileUserSettingsFromStorage,
      refreshProfilesAndOutbox,
      startSyncEngine,
      storage,
    ],
  );

  const finalizePostAuthVaultAndSync = useCallback(
    async (
      password: string,
      nextStatus: CloudAuthStatus,
      currentBaseUrl: string,
      epoch: number,
      broadcastVaultRotation: boolean,
      options?: { readonly deferSync?: boolean },
    ) => {
      if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
        return;
      }
      const vaultSalt = nextStatus.vaultSalt;
      let derivedKey: CryptoKey | null = null;
      if (vaultSalt) {
        derivedKey = await deriveMasterKey(password, vaultSalt);
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return;
        }
        await masterKeyStore.saveMasterKey(derivedKey, vaultSalt);
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return;
        }
        masterKeyRef.current = derivedKey;
        setMasterKeyReady(true);
      } else {
        masterKeyRef.current = null;
        setMasterKeyReady(false);
      }
      commitAuthStatus(nextStatus);
      setAuthProbeSettled(true);

      if (options?.deferSync) {
        deferredSyncRef.current = {
          password,
          nextStatus,
          baseUrl: currentBaseUrl,
          epoch,
          broadcastVaultRotation,
          derivedKey,
        };
        return;
      }

      deferredSyncRef.current = null;
      await runPostAuthSyncSteps(
        password,
        nextStatus,
        currentBaseUrl,
        epoch,
        broadcastVaultRotation,
        derivedKey,
      );
    },
    [commitAuthStatus, isCurrentAuthContext, masterKeyStore, runPostAuthSyncSteps],
  );

  const completeDeferredCloudSync = useCallback(
    async (strategy: "merge" | "cloud_only"): Promise<void> => {
      const pending = deferredSyncRef.current;
      deferredSyncRef.current = null;
      if (!pending) {
        return;
      }
      if (!isCurrentAuthContext(pending.epoch, pending.baseUrl)) {
        return;
      }
      try {
        if (strategy === "merge") {
          if (onFlushPendingPersistenceRef.current) {
            await onFlushPendingPersistenceRef.current().catch(() => {});
          }
          await storage.updateSyncMeta({
            cursor: 0,
            lastSyncAt: null,
            lastPushAt: null,
            lastPullAt: null,
          });
          const existingOutbox = await storage.listOutbox();
          const existingKeys = new Set<string>(existingOutbox.map((entry) => entry.key));
          await enqueueActiveEntitiesForMerge(storage, "workspaces", existingKeys);
          await enqueueActiveEntitiesForMerge(storage, "nodes", existingKeys);
          await enqueueActiveEntitiesForMerge(storage, "edges", existingKeys);
          await enqueueActiveEntitiesForMerge(storage, "workspace_links", existingKeys);
          await enqueueActiveEntitiesForMerge(storage, "chat_messages", existingKeys);
          await refreshProfilesAndOutbox();
        } else {
          await streamCoordinatorRef.current?.abortAllAndWait();
          try {
            if (onBeforeClearLocalDataRef.current) {
              await onBeforeClearLocalDataRef.current();
            } else if (onFlushPendingPersistenceRef.current) {
              await onFlushPendingPersistenceRef.current().catch(() => {});
            }
            await storage.clearAllLocalData();
            for (const provider of CONCRETE_SEARCH_PROVIDER_IDS) {
              await storage.deleteLocalSecret(getResearchLocalSecretId(provider)).catch(() => {});
            }
            if (typeof window !== "undefined") {
              try {
                window.localStorage.removeItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY);
              } catch {
                // Ignore storage access errors
              }
            }
            researchApiKeysCacheRef.current = {};
            if (isMountedRef.current) {
              setSavedResearchKeyProviders(new Set());
              const { research: _droppedResearch, ...restSettings } = syncedSettingsRef.current;
              syncedSettingsRef.current = restSettings;
              setSyncedSettings(restSettings);
            }
            if (pending.derivedKey && pending.nextStatus.vaultSalt) {
              await masterKeyStore.saveMasterKey(pending.derivedKey, pending.nextStatus.vaultSalt);
              masterKeyRef.current = pending.derivedKey;
              setMasterKeyReady(true);
            }
            await refreshProfilesAndOutbox();
          } finally {
            if (onLocalDataClearedRef.current) {
              await onLocalDataClearedRef.current();
            }
          }
        }
        await runPostAuthSyncSteps(
          pending.password,
          pending.nextStatus,
          pending.baseUrl,
          pending.epoch,
          pending.broadcastVaultRotation,
          pending.derivedKey,
        );
      } catch (err) {
        if (isCurrentAuthContext(pending.epoch, pending.baseUrl)) {
          deferredSyncRef.current = pending;
        }
        throw err;
      }
    },
    [isCurrentAuthContext, masterKeyStore, refreshProfilesAndOutbox, runPostAuthSyncSteps, storage],
  );

  const handleSetupPassword = useCallback(
    async (
      password: string,
      username?: string,
      options?: { readonly baseUrl?: string; readonly deferSync?: boolean },
    ): Promise<AuthActionResult> => {
      const previousBaseUrl = apiBaseUrlRef.current;
      let targetBaseUrl = previousBaseUrl;
      if (options?.baseUrl !== undefined) {
        const normalized = normalizeServerUrlInput(options.baseUrl);
        if (!normalized.ok) {
          return { ok: false, error: normalized.error };
        }
        targetBaseUrl = normalized.value;
      }
      const isSwitchingServer = targetBaseUrl !== previousBaseUrl;
      const preEpoch = authEpochRef.current;
      const previousSalt = authStatusRef.current.vaultSalt;

      if (pendingCleanupRef.current) {
        await pendingCleanupRef.current;
        if (
          !isMountedRef.current ||
          authEpochRef.current !== preEpoch ||
          apiBaseUrlRef.current !== previousBaseUrl
        ) {
          return { ok: false, error: "操作已被更新的认证状态取消" };
        }
      }

      const res = await setupOwnerPassword(
        password,
        targetBaseUrl,
        fetchImpl,
        username !== undefined ? { username } : undefined,
      );
      if (
        !isMountedRef.current ||
        authEpochRef.current !== preEpoch ||
        apiBaseUrlRef.current !== previousBaseUrl
      ) {
        return res;
      }
      if (!res.ok) {
        return res;
      }

      authEpochRef.current += 1;
      const epoch = authEpochRef.current;
      probeControllerRef.current?.abort();
      probeControllerRef.current = null;

      if (isSwitchingServer) {
        stopSyncEngine();
        onSessionBoundaryResetRef.current?.();
        if (previousBaseUrl) {
          clearCrossOriginAuthToken(previousBaseUrl);
        }
        await clearCachedCloudSecretsAndVaultKey(epoch, {
          clearSharedStorage: true,
          clearAllResearchSecrets: true,
        });
        if (!isMountedRef.current || authEpochRef.current !== epoch) {
          return res;
        }
        await storage
          .updateSyncMeta({
            cursor: 0,
            lastSyncAt: null,
            lastPushAt: null,
            lastPullAt: null,
          })
          .catch(() => {});
        apiBaseUrlRef.current = targetBaseUrl;
        skipNextAutoProbeForBaseUrlRef.current = targetBaseUrl;
        setApiBaseUrlState(targetBaseUrl);
      }

      if (isNativeRuntime() && targetBaseUrl.length > 0) {
        const saved = setPersistedApiBaseUrl(targetBaseUrl);
        if (saved.ok) {
          setRecentServerUrls(saved.config.recentServerUrls);
          setNativeOfflineMode(false);
        }
      }
      const resolvedExpiry = res.expiresAt ?? Date.now() + THIRTY_DAYS_MS;
      writeStoredSessionExpiresAt(resolvedExpiry);
      setSessionExpiresAt(resolvedExpiry);
      const nextStatus: CloudAuthStatus = {
        reachable: true,
        initialized: true,
        authenticated: true,
        hasEnvPassword: false,
        hasUsername: res.hasUsername ?? Boolean(username && username.trim().length > 0),
        username: res.username ?? (username?.trim() || null),
        vaultSalt: res.vaultSalt ?? null,
      };
      await finalizePostAuthVaultAndSync(
        password,
        nextStatus,
        targetBaseUrl,
        epoch,
        Boolean(nextStatus.vaultSalt && nextStatus.vaultSalt !== previousSalt),
        options?.deferSync ? { deferSync: true } : undefined,
      );
      return res;
    },
    [
      clearCachedCloudSecretsAndVaultKey,
      fetchImpl,
      finalizePostAuthVaultAndSync,
      stopSyncEngine,
      storage,
    ],
  );

  const handleLogin = useCallback(
    async (
      password: string,
      username?: string,
      options?: { readonly baseUrl?: string; readonly deferSync?: boolean },
    ): Promise<AuthActionResult> => {
      const previousBaseUrl = apiBaseUrlRef.current;
      let targetBaseUrl = previousBaseUrl;
      if (options?.baseUrl !== undefined) {
        const normalized = normalizeServerUrlInput(options.baseUrl);
        if (!normalized.ok) {
          return { ok: false, error: normalized.error };
        }
        targetBaseUrl = normalized.value;
      }
      const isSwitchingServer = targetBaseUrl !== previousBaseUrl;
      const preEpoch = authEpochRef.current;
      const previousSalt = authStatusRef.current.vaultSalt;

      if (pendingCleanupRef.current) {
        await pendingCleanupRef.current;
        if (
          !isMountedRef.current ||
          authEpochRef.current !== preEpoch ||
          apiBaseUrlRef.current !== previousBaseUrl
        ) {
          return { ok: false, error: "操作已被更新的认证状态取消" };
        }
      }

      const res = await loginOwnerPassword(
        password,
        targetBaseUrl,
        fetchImpl,
        username !== undefined ? { username } : undefined,
      );
      if (
        !isMountedRef.current ||
        authEpochRef.current !== preEpoch ||
        apiBaseUrlRef.current !== previousBaseUrl
      ) {
        return res;
      }
      if (!res.ok) {
        return res;
      }

      authEpochRef.current += 1;
      const epoch = authEpochRef.current;
      probeControllerRef.current?.abort();
      probeControllerRef.current = null;

      if (isSwitchingServer) {
        stopSyncEngine();
        onSessionBoundaryResetRef.current?.();
        if (previousBaseUrl) {
          clearCrossOriginAuthToken(previousBaseUrl);
        }
        await clearCachedCloudSecretsAndVaultKey(epoch, {
          clearSharedStorage: true,
          clearAllResearchSecrets: true,
        });
        if (!isMountedRef.current || authEpochRef.current !== epoch) {
          return res;
        }
        await storage
          .updateSyncMeta({
            cursor: 0,
            lastSyncAt: null,
            lastPushAt: null,
            lastPullAt: null,
          })
          .catch(() => {});
        apiBaseUrlRef.current = targetBaseUrl;
        skipNextAutoProbeForBaseUrlRef.current = targetBaseUrl;
        setApiBaseUrlState(targetBaseUrl);
      }

      if (isNativeRuntime() && targetBaseUrl.length > 0) {
        const saved = setPersistedApiBaseUrl(targetBaseUrl);
        if (saved.ok) {
          setRecentServerUrls(saved.config.recentServerUrls);
          setNativeOfflineMode(false);
        }
      }
      const resolvedExpiry = res.expiresAt ?? Date.now() + THIRTY_DAYS_MS;
      writeStoredSessionExpiresAt(resolvedExpiry);
      setSessionExpiresAt(resolvedExpiry);
      const prev = isSwitchingServer ? OFFLINE_AUTH_STATUS : authStatusRef.current;
      const nextStatus: CloudAuthStatus = {
        ...prev,
        reachable: true,
        initialized: true,
        authenticated: true,
        hasEnvPassword: isSwitchingServer ? false : prev.hasEnvPassword,
        hasUsername:
          res.hasUsername ??
          (isSwitchingServer ? Boolean(username && username.trim().length > 0) : prev.hasUsername),
        username:
          res.username !== undefined
            ? res.username
            : isSwitchingServer
              ? username?.trim() || null
              : prev.username,
        vaultSalt:
          res.vaultSalt !== undefined ? res.vaultSalt : isSwitchingServer ? null : prev.vaultSalt,
      };
      await finalizePostAuthVaultAndSync(
        password,
        nextStatus,
        targetBaseUrl,
        epoch,
        Boolean(nextStatus.vaultSalt && nextStatus.vaultSalt !== previousSalt),
        options?.deferSync ? { deferSync: true } : undefined,
      );
      return res;
    },
    [
      clearCachedCloudSecretsAndVaultKey,
      fetchImpl,
      finalizePostAuthVaultAndSync,
      stopSyncEngine,
      storage,
    ],
  );

  const handleSetUsername = useCallback(
    async (username: string, currentPassword?: string): Promise<AuthActionResult> => {
      authEpochRef.current += 1;
      const epoch = authEpochRef.current;
      probeControllerRef.current?.abort();
      probeControllerRef.current = null;
      const currentBaseUrl = apiBaseUrlRef.current;
      const res = await setOwnerUsername(username, currentPassword, currentBaseUrl, fetchImpl);
      if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
        return res;
      }
      if (res.ok) {
        commitAuthStatus({
          ...authStatusRef.current,
          hasUsername: true,
          username: res.username ?? username.trim(),
        });
      }
      return res;
    },
    [commitAuthStatus, fetchImpl, isCurrentAuthContext],
  );

  const dismissLegacyVaultMigration = useCallback(() => {
    setDismissedLegacyVaultIds((prev) => {
      const next = new Set(prev);
      for (const id of legacyVaultProfileIds) {
        next.add(id);
      }
      writeDismissedLegacyVaultIds(next);
      return next;
    });
  }, [legacyVaultProfileIds]);

  const handleLogout = useCallback(
    async (options?: { readonly clearLocalData?: boolean }) => {
      const currentBaseUrl = apiBaseUrlRef.current;
      // Immediately invalidate any in-flight startup probe / login / auto-decrypt / settings reconcile.
      authEpochRef.current += 1;
      const epoch = authEpochRef.current;
      probeControllerRef.current?.abort();
      probeControllerRef.current = null;
      syncEngineRef.current?.broadcastAuthChanged("logged_out");
      stopSyncEngine();
      // Clear any stale busy / deferred hydration markers on logout (P0-4)
      if (busyIdsRef.current.size > 0) {
        const emptyBusy = new Set<string>();
        busyIdsRef.current = emptyBusy;
        setBusyIds(emptyBusy);
      }
      hasPendingDeferredHydrationRef.current = false;
      if (deferredHydrationIdsRef.current.size > 0) {
        const emptyDeferred = new Set<string>();
        deferredHydrationIdsRef.current = emptyDeferred;
        setDeferredHydrationIds(emptyDeferred);
      }
      masterKeyRef.current = null;
      setMasterKeyReady(false);
      writeStoredSessionExpiresAt(null);
      setSessionExpiresAt(null);
      clearCrossOriginAuthToken(currentBaseUrl);
      onSessionBoundaryResetRef.current?.();

      if (options?.clearLocalData) {
        // P1-5: Chain the entire clearLocalData wipe onto pendingCleanupRef BEFORE calling
        // commitAuthStatus(false), so AuthGateModal is only revealed after IDB wipe completes
        // and any concurrent handleLogin / handleSetupPassword strictly awaits the wipe!
        const prevCleanup = pendingCleanupRef.current;
        const clearCleanup = (async () => {
          if (prevCleanup) {
            await prevCleanup.catch(() => {});
          }
          try {
            await logoutOwnerSession(currentBaseUrl, fetchImpl);
          } catch {
            // Best-effort server logout; still wipe local data when requested.
          }
          try {
            // P0-3 & P1-5: Abort ALL active AI streams (branch & table) and drain pending write queues
            // BEFORE wiping local stores so no late chunk or async write resurrects deleted rows!
            await streamCoordinatorRef.current?.abortAllAndWait();
            if (onBeforeClearLocalDataRef.current) {
              await onBeforeClearLocalDataRef.current();
            } else if (onFlushPendingPersistenceRef.current) {
              await onFlushPendingPersistenceRef.current().catch(() => {});
            }
            await storage.clearAllLocalData();
            await masterKeyStore.clear().catch(() => {});
            if (typeof window !== "undefined") {
              try {
                window.localStorage.removeItem(LOCAL_PREFERENCES_STORAGE_KEY);
                window.localStorage.removeItem(LOCAL_TRIAL_STORAGE_KEY);
                window.localStorage.removeItem(DISMISSED_LEGACY_VAULT_STORAGE_KEY);
                window.localStorage.removeItem(SESSION_EXPIRES_STORAGE_KEY);
                window.localStorage.removeItem(CHAT_CHIP_USER_MSG_IDS_KEY);
                window.localStorage.removeItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY);
              } catch {
                // Ignore storage access errors
              }
            }
            researchApiKeysCacheRef.current = {};
            if (isMountedRef.current) {
              setDismissedLegacyVaultIds(new Set());
              setLegacyVaultProfileIds([]);
              setSavedResearchKeyProviders(new Set());
              const resetSettings: SyncedUserSettings = { ...DEFAULT_SYNCED_USER_SETTINGS };
              syncedSettingsRef.current = resetSettings;
              setSyncedSettings(resetSettings);
            }
            await refreshProfilesAndOutbox();
          } catch (err) {
            console.error("[useCloudAndModelRuntime] Failed to clear local data on logout:", err);
          } finally {
            if (onLocalDataClearedRef.current) {
              try {
                await onLocalDataClearedRef.current();
              } catch (err) {
                console.error("[useCloudAndModelRuntime] Failed in onLocalDataCleared:", err);
              }
            }
            if (isMountedRef.current && apiBaseUrlRef.current === currentBaseUrl) {
              commitAuthStatus({
                ...authStatusRef.current,
                authenticated: false,
                username: null,
                vaultSalt: null,
              });
            }
          }
        })();
        pendingCleanupRef.current = clearCleanup;
        void clearCleanup.finally(() => {
          if (pendingCleanupRef.current === clearCleanup) {
            pendingCleanupRef.current = null;
          }
        });
        await clearCleanup;
        return;
      }

      commitAuthStatus({
        ...authStatusRef.current,
        authenticated: false,
        username: null,
        vaultSalt: null,
      });
      try {
        await logoutOwnerSession(currentBaseUrl, fetchImpl);
      } finally {
        if (authEpochRef.current === epoch && apiBaseUrlRef.current === currentBaseUrl) {
          await scheduleCachedCloudSecretsCleanup(epoch);
        }
      }
    },
    [
      commitAuthStatus,
      fetchImpl,
      masterKeyStore,
      refreshProfilesAndOutbox,
      scheduleCachedCloudSecretsCleanup,
      stopSyncEngine,
      storage,
    ],
  );

  const handleChangePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<AuthActionResult> => {
      authEpochRef.current += 1;
      const epoch = authEpochRef.current;
      probeControllerRef.current?.abort();
      probeControllerRef.current = null;
      const currentBaseUrl = apiBaseUrlRef.current;

      // Flush local persistence & align local provider_profiles with D1 BEFORE re-encrypting.
      if (onFlushPendingPersistenceRef.current) {
        await onFlushPendingPersistenceRef.current().catch(() => {});
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return { ok: false, error: "操作已被更新的认证状态取消" };
        }
      }
      if (syncEngineRef.current) {
        await syncEngineRef.current.flushNow();
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return { ok: false, error: "操作已被更新的认证状态取消" };
        }
        await syncEngineRef.current.syncNow();
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return { ok: false, error: "操作已被更新的认证状态取消" };
        }
        const preRotationSnap = syncEngineRef.current.getSnapshot();
        if (preRotationSnap.state === "auth_required") {
          return { ok: false, error: "登录会话已失效，请重新登录后再修改密码" };
        }
        if (
          preRotationSnap.state === "offline" ||
          preRotationSnap.state === "backoff" ||
          preRotationSnap.lastError !== null
        ) {
          return {
            ok: false,
            error: "云端同步尚未完成或存在同步异常，请先完成同步后再修改密码",
          };
        }
      }
      const pendingOutboxBeforeRotation = await storage.listOutbox();
      if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
        return { ok: false, error: "操作已被更新的认证状态取消" };
      }
      if (
        pendingOutboxBeforeRotation.some(
          (entry) => entry.entity === "provider_profiles" || entry.entity === "user_settings",
        )
      ) {
        return {
          ok: false,
          error: "仍有未同步到云端的模型或联网研究配置变更，请先完成同步后再修改密码",
        };
      }

      const [rawProfiles, rawUserSettings] = await Promise.all([
        storage.listEntities("provider_profiles"),
        storage.listEntities("user_settings"),
      ]);
      if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
        return { ok: false, error: "操作已被更新的认证状态取消" };
      }
      const hasActiveV2Profiles = rawProfiles.some(
        (rec) => rec.deleted_at === null && getEncryptedSecretVersion(rec.encrypted_secret) === 2,
      );
      const hasActiveV2ResearchVault = rawUserSettings.some(
        (rec) => rec.deleted_at === null && hasActiveV2ResearchVaultEntries(rec.settings_json),
      );

      let prepared: Awaited<ReturnType<typeof prepareAtomicPasswordChangeReencryption>> | null =
        null;
      if (hasActiveV2Profiles || hasActiveV2ResearchVault || masterKeyRef.current !== null) {
        try {
          prepared = await prepareAtomicPasswordChangeReencryption({
            currentMasterKey: masterKeyRef.current,
            ...(authStatusRef.current.vaultSalt
              ? { currentVaultSalt: authStatusRef.current.vaultSalt }
              : {}),
            newPassword,
            profiles: rawProfiles,
            userSettings: rawUserSettings,
          });
        } catch (err) {
          return {
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : "无法解密现有云端加密密钥，已中止修改密码以防丢失密钥",
          };
        }
      }
      if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
        return { ok: false, error: "操作已被更新的认证状态取消" };
      }

      const res = await changeOwnerPassword(
        currentPassword,
        newPassword,
        currentBaseUrl,
        fetchImpl,
        prepared
          ? {
              newVaultSalt: prepared.newVaultSalt,
              reencryptedSecrets: prepared.reencryptedSecrets,
              ...(prepared.reencryptedSettings.length > 0
                ? { reencryptedSettings: prepared.reencryptedSettings }
                : {}),
            }
          : undefined,
      );
      if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
        return res;
      }

      if (res.ok) {
        const resolvedSalt = res.vaultSalt ?? prepared?.newVaultSalt ?? null;
        let nextKey: CryptoKey | null = null;
        if (resolvedSalt) {
          nextKey =
            prepared && prepared.newVaultSalt === resolvedSalt
              ? prepared.nextMasterKey
              : await deriveMasterKey(newPassword, resolvedSalt);
          if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
            return res;
          }
        }

        // Align local IDB provider_profiles & user_settings directly with the newly re-encrypted v2
        // ciphertexts (skipOutbox: true) and remove any stale outbox entries so an old-salt
        // outbox op can NEVER push after vault rotation.
        if (
          prepared &&
          (prepared.reencryptedSecrets.length > 0 || prepared.reencryptedSettings.length > 0)
        ) {
          const rotatedProfileIds = new Set<string>();
          for (const entry of prepared.reencryptedSecrets) {
            rotatedProfileIds.add(entry.profileId);
            const existing = await storage.getEntity("provider_profiles", entry.profileId);
            if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
              return res;
            }
            if (existing && existing.deleted_at === null) {
              await storage.putEntity(
                "provider_profiles",
                {
                  ...existing,
                  encrypted_secret: entry.encryptedSecret,
                  ...(res.serverSeq !== undefined ? { seq: res.serverSeq } : {}),
                },
                {
                  skipOutbox: true,
                  now: existing.updated_at + 1,
                },
              );
            }
          }

          const rotatedSettingsIds = new Set<string>();
          for (const entry of prepared.reencryptedSettings) {
            rotatedSettingsIds.add(entry.id);
            const existing = await storage.getEntity("user_settings", entry.id);
            if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
              return res;
            }
            if (existing && existing.deleted_at === null) {
              await storage.putEntity(
                "user_settings",
                {
                  ...existing,
                  settings_json: entry.settingsJson,
                  ...(res.serverSeq !== undefined ? { seq: res.serverSeq } : {}),
                },
                {
                  skipOutbox: true,
                  now: existing.updated_at + 1,
                },
              );
              if (entry.id === DEFAULT_USER_SETTINGS_ID) {
                const parsedUpdated = parseSyncedUserSettingsJson(entry.settingsJson);
                if (parsedUpdated) {
                  syncedSettingsRef.current = parsedUpdated;
                  setSyncedSettings(parsedUpdated);
                }
              }
            }
          }

          const outboxEntries = await storage.listOutbox();
          if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
            return res;
          }
          const staleAcks: OutboxAck[] = outboxEntries
            .filter(
              (entry) =>
                (entry.entity === "provider_profiles" && rotatedProfileIds.has(entry.id)) ||
                (entry.entity === "user_settings" && rotatedSettingsIds.has(entry.id)),
            )
            .map((entry) => ({
              opId: entry.opId,
              entity: entry.entity,
              id: entry.id,
              updatedAt: entry.updatedAt,
              clientRev: entry.clientRev,
            }));
          if (staleAcks.length > 0) {
            await storage.acknowledgeOutboxEntries(staleAcks);
            if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
              return res;
            }
          }
        }

        if (resolvedSalt && nextKey) {
          await masterKeyStore.saveMasterKey(nextKey, resolvedSalt);
          if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
            return res;
          }
          masterKeyRef.current = nextKey;
          setMasterKeyReady(true);
        }
        commitAuthStatus({
          ...authStatusRef.current,
          vaultSalt: resolvedSalt,
        });

        // Notify sibling tabs so they reload the rotated master key instead of using the retired key.
        syncEngineRef.current?.broadcastVaultRotated();

        await refreshProfilesAndOutbox();
        if (!isCurrentAuthContext(epoch, currentBaseUrl)) {
          return res;
        }
        if (syncEngineRef.current) {
          await syncEngineRef.current.syncNow();
        }
      }

      return res;
    },
    [
      commitAuthStatus,
      fetchImpl,
      isCurrentAuthContext,
      masterKeyStore,
      refreshProfilesAndOutbox,
      storage,
    ],
  );

  const handleSyncNow = useCallback(async (): Promise<SyncNowResult> => {
    const engine = syncEngineRef.current;
    if (!engine) {
      return { ok: false, error: "同步引擎尚未启动，请先连接并解锁云端服务" };
    }
    try {
      await engine.syncNow();
      const snapshot = engine.getSnapshot();
      setSyncSnapshot(snapshot);
      setPendingOutboxCount(snapshot.pendingOutboxCount);
      if (snapshot.state === "auth_required") {
        return { ok: false, error: "登录会话已失效，请重新解锁云端知识库" };
      }
      if (snapshot.state === "offline") {
        return { ok: false, error: "当前处于离线状态，无法完成云端同步" };
      }
      if (snapshot.state === "backoff" || snapshot.lastError) {
        return { ok: false, error: snapshot.lastError ?? "云端同步失败，已进入重试退避" };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "云端同步失败",
      };
    }
  }, []);

  const setApiBaseUrl = useCallback(
    (
      nextUrl: string,
    ): { readonly ok: boolean; readonly error?: string; readonly value?: string } => {
      const validated = isNativeRuntime()
        ? normalizeServerUrlInput(nextUrl)
        : validateAndNormalizeApiBaseUrl(nextUrl);
      if (!validated.ok) {
        return { ok: false, error: validated.error };
      }
      if (isNativeRuntime()) {
        const saved = setPersistedApiBaseUrl(validated.value);
        if (saved.ok) {
          setRecentServerUrls(saved.config.recentServerUrls);
          setNativeOfflineMode(saved.config.offlineModeChosen);
        }
      }
      if (validated.value !== apiBaseUrlRef.current) {
        const previousBaseUrl = apiBaseUrlRef.current;
        authEpochRef.current += 1;
        const epoch = authEpochRef.current;
        deferredSyncRef.current = null;
        probeControllerRef.current?.abort();
        probeControllerRef.current = null;
        stopSyncEngine();
        onSessionBoundaryResetRef.current?.();
        if (previousBaseUrl) {
          clearCrossOriginAuthToken(previousBaseUrl);
        }
        writeStoredSessionExpiresAt(null);
        setSessionExpiresAt(null);
        commitAuthStatus(OFFLINE_AUTH_STATUS);
        void scheduleCachedCloudSecretsCleanup(epoch, {
          clearSharedStorage: true,
          clearAllResearchSecrets: true,
          resetSyncCursor: true,
        });
        apiBaseUrlRef.current = validated.value;
        setApiBaseUrlState(validated.value);
      }
      return { ok: true, value: validated.value };
    },
    [commitAuthStatus, scheduleCachedCloudSecretsCleanup, stopSyncEngine],
  );

  const chooseNativeOfflineMode = useCallback(() => {
    if (!isNativeRuntime()) {
      return;
    }
    const next = setNativeOfflineModeChosen(true);
    setNativeOfflineMode(next.offlineModeChosen);
    setRecentServerUrls(next.recentServerUrls);
    if (apiBaseUrlRef.current !== next.apiBaseUrl) {
      stopSyncEngine();
      onSessionBoundaryResetRef.current?.();
      apiBaseUrlRef.current = next.apiBaseUrl;
      setApiBaseUrlState(next.apiBaseUrl);
      commitAuthStatus(OFFLINE_AUTH_STATUS);
      setAuthProbeSettled(true);
    }
  }, [commitAuthStatus, stopSyncEngine]);

  const removeRecentServer = useCallback((url: string) => {
    const next = removeRecentServerUrl(url);
    setRecentServerUrls(next.recentServerUrls);
  }, []);

  const handleUnbindServer = useCallback(
    async (options?: { readonly clearLocalData?: boolean }): Promise<void> => {
      const previousBaseUrl = apiBaseUrlRef.current;
      deferredSyncRef.current = null;
      await handleLogout({ clearLocalData: options?.clearLocalData });
      if (previousBaseUrl) {
        clearCrossOriginAuthToken(previousBaseUrl);
      }
      if (!options?.clearLocalData) {
        await scheduleCachedCloudSecretsCleanup(authEpochRef.current, {
          clearSharedStorage: true,
          clearAllResearchSecrets: true,
        });
        await storage
          .updateSyncMeta({
            cursor: 0,
            lastSyncAt: null,
            lastPushAt: null,
            lastPullAt: null,
          })
          .catch(() => {});
      }
      if (isNativeRuntime()) {
        const next = clearBoundServerConfig();
        setRecentServerUrls(next.recentServerUrls);
        setNativeOfflineMode(next.offlineModeChosen);
      }
      apiBaseUrlRef.current = "";
      setApiBaseUrlState("");
      commitAuthStatus(OFFLINE_AUTH_STATUS);
      setAuthProbeSettled(true);
    },
    [commitAuthStatus, handleLogout, scheduleCachedCloudSecretsCleanup, storage],
  );

  const handleReprobe = useCallback(
    async (overrideBaseUrl?: string): Promise<CloudAuthStatus> => {
      const targetUrl = overrideBaseUrl !== undefined ? overrideBaseUrl : apiBaseUrlRef.current;
      const validatedTarget = validateAndNormalizeApiBaseUrl(targetUrl);
      const expectedBaseUrl = validatedTarget.ok ? validatedTarget.value : apiBaseUrlRef.current;
      authEpochRef.current += 1;
      const epoch = authEpochRef.current;
      probeControllerRef.current?.abort();
      const controller = new AbortController();
      probeControllerRef.current = controller;
      try {
        if (pendingCleanupRef.current) {
          await pendingCleanupRef.current;
          if (controller.signal.aborted || !isCurrentAuthContext(epoch, expectedBaseUrl)) {
            return authStatusRef.current;
          }
        }
        return await probeAndMaybeStartSync(targetUrl, controller.signal);
      } finally {
        if (probeControllerRef.current === controller) {
          probeControllerRef.current = null;
        }
      }
    },
    [isCurrentAuthContext, probeAndMaybeStartSync],
  );
  reprobeRef.current = handleReprobe;

  const activeProfile = useMemo(() => {
    if (!defaultProfileId) {
      return null;
    }
    const found = providerProfiles.find((p) => p.id === defaultProfileId);
    if (!found || !localSecretProfileIds.has(found.id)) {
      return null;
    }
    return found;
  }, [defaultProfileId, localSecretProfileIds, providerProfiles]);

  const availableModels = useMemo<AvailableModelOption[]>(() => {
    return providerProfiles
      .filter((p) => localSecretProfileIds.has(p.id) && p.adapterKind !== "local_cli")
      .map((p) => ({
        profileId: p.id,
        name: p.name,
        model: p.defaultModel || p.name,
      }));
  }, [localSecretProfileIds, providerProfiles]);

  const testProfileConnection = useCallback(
    async (input: {
      readonly profileId?: string;
      readonly adapterKind: ModelTestAdapterKind;
      readonly baseUrl: string;
      readonly model: string;
      readonly apiKey: string;
      readonly useProxy: boolean;
      readonly signal?: AbortSignal;
    }): Promise<ModelConnectionTestResult> => {
      let effectiveKey = input.apiKey.trim();
      if (effectiveKey.length === 0 && input.profileId) {
        const stored = await storage.getLocalSecret(input.profileId);
        if (stored && stored.trim().length > 0) {
          effectiveKey = stored.trim();
        }
      }

      const currentBaseUrl = apiBaseUrlRef.current.trim();
      const resolvedProxyUrl =
        currentBaseUrl.length > 0
          ? `${currentBaseUrl}${DEFAULT_WORKER_PROXY_PATH}`
          : isNativeRuntime()
            ? null
            : typeof window === "undefined" ||
                window.location?.protocol === "http:" ||
                window.location?.protocol === "https:"
              ? DEFAULT_WORKER_PROXY_PATH
              : null;
      const authToken = getCrossOriginAuthToken(apiBaseUrlRef.current);

      return testModelConnection({
        adapterKind: input.adapterKind,
        baseUrl: input.baseUrl,
        model: input.model,
        apiKey: effectiveKey,
        useProxy: input.useProxy,
        proxyUrl: resolvedProxyUrl,
        fallbackProxyUrl: isNativeRuntime() ? null : resolvedProxyUrl,
        authToken,
        fetchImpl,
        signal: input.signal,
      });
    },
    [fetchImpl, storage],
  );

  const visibleLegacyVaultProfileIds = useMemo(
    () => legacyVaultProfileIds.filter((id) => !dismissedLegacyVaultIds.has(id)),
    [dismissedLegacyVaultIds, legacyVaultProfileIds],
  );

  const researchSettings = useMemo<SyncedResearchSettings>(
    () => normalizeSyncedResearchSettings(syncedSettings.research),
    [syncedSettings.research],
  );

  const buildResearchHttpFetch = useCallback((): typeof fetch | undefined => {
    if (fetchImpl) {
      return fetchImpl;
    }
    if (isNativeRuntime()) {
      const bridge = getPlatformBridge();
      return (input: RequestInfo | URL, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        return executeNativeStreamHttpAsResponse(url, init ?? {}, bridge);
      };
    }
    return undefined;
  }, [fetchImpl]);

  const getResearchClientContext = useCallback((): ResearchClientContext => {
    const active = normalizeSyncedResearchSettings(syncedSettingsRef.current.research);
    const httpFetch = buildResearchHttpFetch();
    const authToken = getCrossOriginAuthToken(apiBaseUrlRef.current);
    const selectedProfile =
      defaultProfileIdRef.current !== null
        ? (providerProfiles.find((p) => p.id === defaultProfileIdRef.current) ?? null)
        : null;
    return {
      provider: active.defaultSearchProvider,
      apiKeys: { ...researchApiKeysCacheRef.current },
      hasNativeHttp: isNativeRuntime(),
      apiBaseUrl: apiBaseUrlRef.current,
      isAuthenticated: authStatusRef.current.authenticated,
      authToken,
      supportsProviderNativeWebSearch: supportsModelNativeWebSearch(selectedProfile),
      ...(httpFetch ? { httpFetch } : {}),
    };
  }, [buildResearchHttpFetch, providerProfiles]);

  const saveResearchSettings = useCallback(
    async (input: SaveResearchSettingsInput): Promise<ResearchSettingsSaveResult> => {
      try {
        const saveEpoch = authEpochRef.current;
        const currentResearch = normalizeSyncedResearchSettings(syncedSettingsRef.current.research);
        const nextVault: Record<string, EncryptedSecretEnvelope> = {
          ...(currentResearch.encryptedProviderVault ?? {}),
        };
        const targetKeyProvider =
          input.keyProvider && isConcreteSearchProviderId(input.keyProvider)
            ? input.keyProvider
            : null;
        const trimmedKey = input.apiKey?.trim() ?? "";

        if (targetKeyProvider) {
          if (input.clearApiKey) {
            await storage.deleteLocalSecret(getResearchLocalSecretId(targetKeyProvider));
            if (!isMountedRef.current || authEpochRef.current !== saveEpoch) {
              return { ok: false, error: "认证状态已变更，保存已取消" };
            }
            delete nextVault[targetKeyProvider];
          } else if (trimmedKey.length > 0) {
            const isAuthenticated = authStatusRef.current.authenticated;
            const currentVaultSalt = authStatusRef.current.vaultSalt;
            if (isAuthenticated) {
              if (!masterKeyRef.current || !currentVaultSalt) {
                return {
                  ok: false,
                  error: "云端保险库尚未解锁，请先重新登录或解锁后再保存搜索 API Key",
                };
              }
              const encryptedJson = await encryptSecretWithMasterKey(
                trimmedKey,
                masterKeyRef.current,
                currentVaultSalt,
              );
              if (!isMountedRef.current || authEpochRef.current !== saveEpoch) {
                return { ok: false, error: "认证状态已变更，保存已取消" };
              }
              nextVault[targetKeyProvider] = JSON.parse(encryptedJson) as EncryptedSecretEnvelope;
            }
            await storage.setLocalSecret(getResearchLocalSecretId(targetKeyProvider), trimmedKey);
            if (!isMountedRef.current || authEpochRef.current !== saveEpoch) {
              return { ok: false, error: "认证状态已变更，保存已取消" };
            }
          }
        }

        if (!isMountedRef.current || authEpochRef.current !== saveEpoch) {
          return { ok: false, error: "认证状态已变更，保存已取消" };
        }
        const nextResearch: SyncedResearchSettings = {
          defaultSearchProvider: input.defaultSearchProvider,
          defaultAgentMode: input.defaultAgentMode ?? currentResearch.defaultAgentMode ?? "fast",
          ...(Object.keys(nextVault).length > 0 ? { encryptedProviderVault: nextVault } : {}),
        };
        await updateSyncedSettings({ research: nextResearch });
        if (!isMountedRef.current || authEpochRef.current !== saveEpoch) {
          return { ok: false, error: "认证状态已变更，保存已取消" };
        }
        await refreshResearchKeyCache({
          ...syncedSettingsRef.current,
          research: nextResearch,
        });
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "保存联网研究配置失败",
        };
      }
    },
    [refreshResearchKeyCache, storage, updateSyncedSettings],
  );

  const updateDefaultAgentMode = useCallback(
    async (mode: DefaultAgentMode): Promise<void> => {
      const currentResearch = normalizeSyncedResearchSettings(syncedSettingsRef.current.research);
      if (currentResearch.defaultAgentMode === mode) {
        return;
      }
      const nextResearch: SyncedResearchSettings = {
        ...currentResearch,
        defaultAgentMode: mode,
      };
      await updateSyncedSettings({ research: nextResearch });
    },
    [updateSyncedSettings],
  );

  const testResearchSearch = useCallback(
    async (input: TestResearchSearchInput): Promise<ResearchSearchTestResult> => {
      const keys = await refreshResearchKeyCache();
      const baseContext = getResearchClientContext();
      const inlineKey = input.apiKey?.trim() ?? "";
      const effectiveApiKey =
        inlineKey.length > 0
          ? inlineKey
          : isConcreteSearchProviderId(input.provider)
            ? (keys[input.provider] ?? null)
            : null;
      const mergedKeys: Partial<Record<ConcreteSearchProviderId, string>> = {
        ...keys,
        ...(inlineKey.length > 0 && isConcreteSearchProviderId(input.provider)
          ? { [input.provider]: inlineKey }
          : {}),
      };
      const result = await testResearchProviderConnection({
        ...baseContext,
        provider: input.provider,
        apiKey: effectiveApiKey,
        apiKeys: mergedKeys,
      });
      if (result.ok) {
        return {
          ok: true,
          resultCount: result.resultCount,
          latencyMs: result.latencyMs,
          ...(result.useProviderNativeWebSearch ? { message: result.message } : {}),
        };
      }
      return {
        ok: false,
        error: result.hint ? `${result.message}（${result.hint}）` : result.message,
      };
    },
    [getResearchClientContext, refreshResearchKeyCache],
  );

  return {
    apiBaseUrl,
    setApiBaseUrl,
    nativeHydrated,
    recentServerUrls,
    nativeOfflineMode,
    chooseNativeOfflineMode,
    removeRecentServer,
    handleUnbindServer,
    completeDeferredCloudSync,
    authStatus,
    authProbeSettled,
    sessionExpiresAt,
    username: authStatus.username,
    hasUsername: authStatus.hasUsername,
    vaultSalt: authStatus.vaultSalt,
    masterKeyReady,
    legacyVaultProfileIds: visibleLegacyVaultProfileIds,
    dismissLegacyVaultMigration,
    syncedSettings,
    researchSettings,
    savedResearchKeyProviders,
    saveResearchSettings,
    updateDefaultAgentMode,
    testResearchSearch,
    getResearchClientContext,
    refreshResearchKeyCache,
    updateSyncedSettings,
    busyIds,
    getBusyIds: getCombinedBusyIds,
    deferredHydrationIds,
    markEntityBusy,
    releaseEntityBusy,
    flushDeferredHydration,
    getProxyUrl,
    getAuthToken,
    resolveProfileSecret,
    syncSnapshot,
    initialCloudSyncSettled,
    pendingOutboxCount,
    providerProfiles,
    localSecretProfileIds,
    defaultProfileId,
    activeProfile,
    availableModels,
    oauthNotice,
    syncEngineRef,
    streamCoordinatorRef,
    refreshProfilesAndOutbox,
    notifyLocalMutation,
    saveProfile,
    deleteProfile,
    setDefaultProfile,
    testProfileConnection,
    unlockEncryptedSecret,
    migrateLegacyVaultSecrets,
    connectOpenRouter,
    handleSetupPassword,
    handleLogin,
    handleSetUsername,
    setUsername: handleSetUsername,
    handleLogout,
    handleChangePassword,
    changePassword: handleChangePassword,
    handleSyncNow,
    handleReprobe,
  };
}
