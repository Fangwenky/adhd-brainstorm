import {
  DEFAULT_USER_SETTINGS_ID,
  type ProviderProfile,
  parseSyncedUserSettingsJson,
  type SyncedUserSettings,
} from "@adhd-brainstorm/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  beginOpenRouterOAuth,
  DEFAULT_WORKER_PROXY_PATH,
  handleOpenRouterOAuthCallback,
  OPENROUTER_API_BASE_URL,
} from "../adapters/model/index.js";
import {
  generateStorageId,
  providerProfileToSyncRecord,
  type StorageAdapter,
  syncProviderProfileToDomain,
} from "../adapters/storage.js";
import type { AvailableModelOption } from "../components/AiBranchCard.js";
import type { SaveProviderProfileInput } from "../components/ModelDrawer.js";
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
import { StreamCoordinator, type StreamCoordinatorEvent } from "../stream/streamCoordinator.js";
import {
  type AuthActionResult,
  type CloudAuthStatus,
  changeOwnerPassword,
  clearCrossOriginAuthToken,
  getCrossOriginAuthToken,
  isCrossOriginApiBaseUrl,
  loginOwnerPassword,
  logoutOwnerSession,
  probeCloudAuthStatus,
  setOwnerUsername,
  setupOwnerPassword,
  validateAndNormalizeApiBaseUrl,
} from "../sync/authClient.js";
import { SyncEngine, type SyncEngineSnapshot } from "../sync/syncEngine.js";
import type { TabSyncChannel } from "../sync/tabSyncChannel.js";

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

function readInitialSyncedSettings(defaultProfileId: string | null = null): SyncedUserSettings {
  const local = loadLocalPreferences();
  return {
    theme: local.theme,
    enablePromptCache: local.enablePromptCache,
    defaultNewWorkspaceCardKind: local.defaultNewWorkspaceCardKind,
    motionPreference: local.motionPreference,
    atlasFloatEnabled: local.atlasFloatEnabled,
    defaultProfileId,
  };
}

function hasPersistedLocalPreferences(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.localStorage.getItem(LOCAL_PREFERENCES_STORAGE_KEY) !== null;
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
  });
}

function sameSyncedSettings(a: SyncedUserSettings, b: SyncedUserSettings): boolean {
  return (
    a.theme === b.theme &&
    a.enablePromptCache === b.enablePromptCache &&
    a.defaultNewWorkspaceCardKind === b.defaultNewWorkspaceCardKind &&
    a.motionPreference === b.motionPreference &&
    a.atlasFloatEnabled === b.atlasFloatEnabled &&
    a.defaultProfileId === b.defaultProfileId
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
  const validated = validateAndNormalizeApiBaseUrl(raw);
  return validated.ok ? validated.value : "";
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

export function useCloudAndModelRuntime({
  storage,
  fetchImpl,
  syncConfig,
  tabSyncChannel,
  onNavigate,
  onRemoteDataApplied,
  onFlushPendingPersistence,
  onSyncedSettingsApplied,
  getBusyIds,
  getEnablePromptCache,
  onStreamEvent,
}: UseCloudAndModelRuntimeOptions) {
  const [apiBaseUrl, setApiBaseUrlState] = useState<string>(() =>
    resolveInitialApiBaseUrl(syncConfig?.apiBaseUrl),
  );
  const [authStatus, setAuthStatus] = useState<CloudAuthStatus>(OFFLINE_AUTH_STATUS);
  const [syncSnapshot, setSyncSnapshot] = useState<SyncEngineSnapshot | null>(null);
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
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deferredHydrationIds, setDeferredHydrationIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const masterKeyStore = useMemo(() => new MasterKeyStore(storage), [storage]);
  const masterKeyRef = useRef<CryptoKey | null>(null);
  const authEpochRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const syncEngineRef = useRef<SyncEngine | null>(null);
  const syncEngineBaseUrlRef = useRef<string | null>(null);
  const syncUnsubRef = useRef<(() => void) | null>(null);
  const streamCoordinatorRef = useRef<StreamCoordinator | null>(null);
  const probeControllerRef = useRef<AbortController | null>(null);
  const onRemoteDataAppliedRef = useRef(onRemoteDataApplied);
  onRemoteDataAppliedRef.current = onRemoteDataApplied;
  const onFlushPendingPersistenceRef = useRef(onFlushPendingPersistence);
  onFlushPendingPersistenceRef.current = onFlushPendingPersistence;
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

  const triggerRemoteDataAppliedGuarded = useCallback(
    async (affectedIds?: readonly string[]) => {
      const activeBusy = getCombinedBusyIds();
      if (activeBusy.size > 0) {
        const deferredToAdd =
          affectedIds && affectedIds.length > 0
            ? affectedIds.filter((id) => activeBusy.has(id))
            : Array.from(activeBusy);
        if (deferredToAdd.length > 0) {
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
        if (getCombinedBusyIds().size === 0) {
          void onRemoteDataAppliedRef.current().catch((err: unknown) => {
            console.error("[useCloudAndModelRuntime] Failed to flush deferred hydration:", err);
          });
        }
      }
    },
    [getCombinedBusyIds],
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

  const autoDecryptV2Profiles = useCallback(
    async (masterKey: CryptoKey | null, expectedAuthEpoch?: number) => {
      if (!masterKey) {
        return;
      }
      const epoch = expectedAuthEpoch ?? authEpochRef.current;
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
          const plaintext = await decryptSecretWithMasterKey(rec.encrypted_secret, masterKey);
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
          // Master key mismatch for this record; skip cleanly without throwing.
        }
      }
      if (decryptedAny && isMountedRef.current && authEpochRef.current === epoch) {
        await refreshProfilesAndOutbox();
      }
    },
    [refreshProfilesAndOutbox, storage],
  );

  const clearCachedCloudSecretsAndVaultKey = useCallback(async () => {
    masterKeyRef.current = null;
    setMasterKeyReady(false);
    await masterKeyStore.clear().catch(() => {});
    try {
      const rawProfiles = await storage.listEntities("provider_profiles", { includeDeleted: true });
      for (const rec of rawProfiles) {
        if (rec.sync_scope === "cloud" && rec.encrypted_secret !== null) {
          await storage.deleteLocalSecret(rec.id);
        }
      }
      await refreshProfilesAndOutbox();
    } catch {
      // Best-effort cleanup on auth revocation/logout.
    }
  }, [masterKeyStore, refreshProfilesAndOutbox, storage]);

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
          if (!sameSyncedSettings(syncedSettingsRef.current, parsed)) {
            syncedSettingsRef.current = parsed;
            setSyncedSettings(parsed);
          }
          if (parsed.defaultProfileId !== null) {
            setDefaultProfileIdState((prev) => parsed.defaultProfileId ?? prev);
          }
          onSyncedSettingsAppliedRef.current?.(parsed);
          return;
        }
      }

      if (
        options?.promoteLocalIfAbsent &&
        authStatusRef.current.authenticated &&
        hasPersistedLocalPreferences()
      ) {
        const localSettings = readInitialSyncedSettings(defaultProfileIdRef.current);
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
    [storage],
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
  }, []);

  const startSyncEngine = useCallback(
    async (baseUrl: string, options?: { readonly triggerImmediateSync?: boolean }) => {
      const validated = validateAndNormalizeApiBaseUrl(baseUrl);
      if (!validated.ok) {
        stopSyncEngine();
        return;
      }
      const normalizedUrl = validated.value;

      if (syncEngineRef.current && syncEngineBaseUrlRef.current !== normalizedUrl) {
        stopSyncEngine();
      }

      if (syncEngineRef.current) {
        await syncEngineRef.current.resumeAfterAuth();
        if (syncEngineRef.current) {
          setSyncSnapshot(syncEngineRef.current.getSnapshot());
          setPendingOutboxCount(syncEngineRef.current.getSnapshot().pendingOutboxCount);
        }
        return;
      }

      const crossOrigin = isCrossOriginApiBaseUrl(normalizedUrl);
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
        onCrossTabAuthChanged: async () => {
          authEpochRef.current += 1;
          if (crossOrigin) {
            clearCrossOriginAuthToken(normalizedUrl);
          }
          await clearCachedCloudSecretsAndVaultKey();
          setAuthStatus((prev) =>
            prev.authenticated || prev.vaultSalt !== null
              ? { ...prev, authenticated: false, username: null, vaultSalt: null }
              : prev,
          );
        },
      });
      syncEngineRef.current = engine;
      syncEngineBaseUrlRef.current = normalizedUrl;
      setSyncSnapshot(engine.getSnapshot());
      syncUnsubRef.current = engine.subscribe((event) => {
        setSyncSnapshot(event.snapshot);
        setPendingOutboxCount(event.snapshot.pendingOutboxCount);
        if (event.type === "state_changed" && event.nextState === "auth_required") {
          authEpochRef.current += 1;
          if (crossOrigin) {
            clearCrossOriginAuthToken(normalizedUrl);
          }
          void clearCachedCloudSecretsAndVaultKey();
          setAuthStatus((prev) =>
            prev.authenticated || prev.vaultSalt !== null
              ? { ...prev, authenticated: false, username: null, vaultSalt: null }
              : prev,
          );
        }
        if (
          (event.type === "pull_completed" && event.appliedCount > 0) ||
          event.type === "full_resync_completed" ||
          (event.type === "push_completed" && event.conflictCount > 0)
        ) {
          void triggerRemoteDataAppliedGuarded().catch((err: unknown) => {
            console.error("[useCloudAndModelRuntime] Failed to apply remote state:", err);
          });
          void (async () => {
            await autoDecryptV2Profiles(masterKeyRef.current);
            await refreshProfilesAndOutbox();
            await reconcileUserSettingsFromStorage({ promoteLocalIfAbsent: false });
          })().catch((err: unknown) => {
            console.error("[useCloudAndModelRuntime] Failed to refresh profiles/settings:", err);
          });
        }
      });
      await engine.start();
      if (syncEngineRef.current !== engine) {
        return;
      }
      setSyncSnapshot(engine.getSnapshot());
      setPendingOutboxCount(engine.getSnapshot().pendingOutboxCount);
      if (options?.triggerImmediateSync) {
        await engine.syncNow();
        if (syncEngineRef.current === engine) {
          setSyncSnapshot(engine.getSnapshot());
          setPendingOutboxCount(engine.getSnapshot().pendingOutboxCount);
        }
      }
    },
    [
      autoDecryptV2Profiles,
      clearCachedCloudSecretsAndVaultKey,
      fetchImpl,
      reconcileUserSettingsFromStorage,
      refreshProfilesAndOutbox,
      stopSyncEngine,
      storage,
      syncConfig?.debounceMs,
      syncConfig?.pollIntervalMs,
      tabSyncChannel,
      triggerRemoteDataAppliedGuarded,
    ],
  );

  // Lifecycle-managed StreamCoordinator (cleanly disposed on unmount or storage/fetchImpl change).
  // Resolves proxy URL and cross-origin auth token lazily at dispatch time so auth transitions,
  // password changes, URL updates, or background 401s NEVER tear down active AI streams.
  useEffect(() => {
    const coordinator = new StreamCoordinator({
      storage,
      getProxyUrl: () => {
        const currentBaseUrl = apiBaseUrlRef.current;
        return currentBaseUrl
          ? `${currentBaseUrl}${DEFAULT_WORKER_PROXY_PATH}`
          : DEFAULT_WORKER_PROXY_PATH;
      },
      getAuthToken: () => getCrossOriginAuthToken(apiBaseUrlRef.current),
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
  }, [fetchImpl, storage]);

  // Silent cloud auth probe on mount / apiBaseUrl change
  const probeAndMaybeStartSync = useCallback(
    async (baseUrl: string, signal?: AbortSignal) => {
      const validated = validateAndNormalizeApiBaseUrl(baseUrl);
      if (!validated.ok) {
        stopSyncEngine();
        masterKeyRef.current = null;
        setMasterKeyReady(false);
        if (!sameAuthStatus(authStatusRef.current, OFFLINE_AUTH_STATUS)) {
          setAuthStatus(OFFLINE_AUTH_STATUS);
        }
        return OFFLINE_AUTH_STATUS;
      }
      const probeEpoch = authEpochRef.current;
      const normalizedUrl = validated.value;
      const nextStatus = await probeCloudAuthStatus(normalizedUrl, fetchImpl, signal);
      if (signal?.aborted || !isMountedRef.current || authEpochRef.current !== probeEpoch) {
        return nextStatus;
      }
      if (!sameAuthStatus(authStatusRef.current, nextStatus)) {
        authStatusRef.current = nextStatus;
        setAuthStatus(nextStatus);
      }
      if (nextStatus.reachable && nextStatus.authenticated) {
        if (nextStatus.vaultSalt) {
          const loadedKey = await masterKeyStore.loadMasterKey(nextStatus.vaultSalt);
          if (signal?.aborted || !isMountedRef.current || authEpochRef.current !== probeEpoch) {
            return nextStatus;
          }
          masterKeyRef.current = loadedKey;
          setMasterKeyReady(loadedKey !== null);
          if (loadedKey) {
            await autoDecryptV2Profiles(loadedKey, probeEpoch);
          }
        } else {
          masterKeyRef.current = null;
          setMasterKeyReady(false);
        }
        if (signal?.aborted || !isMountedRef.current || authEpochRef.current !== probeEpoch) {
          return nextStatus;
        }
        await startSyncEngine(normalizedUrl, { triggerImmediateSync: true });
        if (signal?.aborted || !isMountedRef.current || authEpochRef.current !== probeEpoch) {
          return nextStatus;
        }
        await autoDecryptV2Profiles(masterKeyRef.current, probeEpoch);
        if (signal?.aborted || !isMountedRef.current || authEpochRef.current !== probeEpoch) {
          return nextStatus;
        }
        await refreshProfilesAndOutbox();
        if (signal?.aborted || !isMountedRef.current || authEpochRef.current !== probeEpoch) {
          return nextStatus;
        }
        await reconcileUserSettingsFromStorage({
          promoteLocalIfAbsent: true,
          expectedAuthEpoch: probeEpoch,
        });
      } else {
        stopSyncEngine();
        masterKeyRef.current = null;
        setMasterKeyReady(false);
      }
      return nextStatus;
    },
    [
      autoDecryptV2Profiles,
      fetchImpl,
      masterKeyStore,
      reconcileUserSettingsFromStorage,
      refreshProfilesAndOutbox,
      startSyncEngine,
      stopSyncEngine,
    ],
  );

  useEffect(() => {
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
  }, [apiBaseUrl, probeAndMaybeStartSync, stopSyncEngine]);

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

  const notifyLocalMutation = useCallback(async () => {
    if (syncEngineRef.current) {
      await syncEngineRef.current.notifyLocalMutation();
    } else {
      const count = await storage.countOutbox();
      setPendingOutboxCount(count);
    }
  }, [storage]);

  const updateSyncedSettings = useCallback(
    async (patch: Partial<SyncedUserSettings>) => {
      const next: SyncedUserSettings = {
        ...syncedSettingsRef.current,
        ...patch,
      };
      syncedSettingsRef.current = next;
      setSyncedSettings(next);
      mirrorSyncedSettingsToLocalPreferences(next);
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
    [notifyLocalMutation, refreshProfilesAndOutbox, storage],
  );

  const deleteProfile = useCallback(
    async (profileId: string) => {
      await storage.deleteEntity("provider_profiles", profileId);
      await storage.deleteLocalSecret(profileId);
      await refreshProfilesAndOutbox();
      await notifyLocalMutation();
    },
    [notifyLocalMutation, refreshProfilesAndOutbox, storage],
  );

  const setDefaultProfile = useCallback(
    (profileId: string) => {
      setDefaultProfileIdState(profileId);
      void (async () => {
        try {
          const profiles = await storage.listEntities("provider_profiles");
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
          await notifyLocalMutation();
        } catch (err) {
          console.error("[useCloudAndModelRuntime] Failed to update default profile:", err);
        }
      })();
    },
    [notifyLocalMutation, refreshProfilesAndOutbox, storage],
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
          plaintext = await decryptSecretWithMasterKey(rec.encrypted_secret, masterKeyRef.current);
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

  const finalizePostAuthVaultAndSync = useCallback(
    async (password: string, vaultSalt: string | null | undefined, currentBaseUrl: string) => {
      let derivedKey: CryptoKey | null = null;
      if (vaultSalt) {
        derivedKey = await deriveMasterKey(password, vaultSalt);
        await masterKeyStore.saveMasterKey(derivedKey, vaultSalt);
        masterKeyRef.current = derivedKey;
        setMasterKeyReady(true);
      } else {
        masterKeyRef.current = null;
        setMasterKeyReady(false);
      }

      await startSyncEngine(currentBaseUrl, { triggerImmediateSync: true });

      if (derivedKey && vaultSalt) {
        const rawProfiles = await storage.listEntities("provider_profiles");
        const { upgraded, failedProfileIds } = await upgradeSamePasswordLegacySecrets({
          password,
          masterKey: derivedKey,
          vaultSalt,
          profiles: rawProfiles,
        });
        for (const entry of upgraded) {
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
        setLegacyVaultProfileIds(failedProfileIds);
        await autoDecryptV2Profiles(derivedKey);
        await refreshProfilesAndOutbox();
        if (upgraded.length > 0) {
          await notifyLocalMutation();
        }
      }

      await reconcileUserSettingsFromStorage({ promoteLocalIfAbsent: true });
    },
    [
      autoDecryptV2Profiles,
      masterKeyStore,
      notifyLocalMutation,
      reconcileUserSettingsFromStorage,
      refreshProfilesAndOutbox,
      startSyncEngine,
      storage,
    ],
  );

  const handleSetupPassword = useCallback(
    async (password: string, username?: string): Promise<AuthActionResult> => {
      const currentBaseUrl = apiBaseUrlRef.current;
      const res = await setupOwnerPassword(
        password,
        currentBaseUrl,
        fetchImpl,
        username !== undefined ? { username } : undefined,
      );
      if (res.ok) {
        const nextStatus: CloudAuthStatus = {
          reachable: true,
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: res.hasUsername ?? Boolean(username && username.trim().length > 0),
          username: res.username ?? (username?.trim() || null),
          vaultSalt: res.vaultSalt ?? null,
        };
        authStatusRef.current = nextStatus;
        setAuthStatus(nextStatus);
        await finalizePostAuthVaultAndSync(password, nextStatus.vaultSalt, currentBaseUrl);
      }
      return res;
    },
    [fetchImpl, finalizePostAuthVaultAndSync],
  );

  const handleLogin = useCallback(
    async (password: string, username?: string): Promise<AuthActionResult> => {
      const currentBaseUrl = apiBaseUrlRef.current;
      const res = await loginOwnerPassword(
        password,
        currentBaseUrl,
        fetchImpl,
        username !== undefined ? { username } : undefined,
      );
      if (res.ok) {
        const prev = authStatusRef.current;
        const nextStatus: CloudAuthStatus = {
          ...prev,
          reachable: true,
          initialized: true,
          authenticated: true,
          hasUsername: res.hasUsername ?? prev.hasUsername,
          username: res.username !== undefined ? res.username : prev.username,
          vaultSalt: res.vaultSalt !== undefined ? res.vaultSalt : prev.vaultSalt,
        };
        authStatusRef.current = nextStatus;
        setAuthStatus(nextStatus);
        await finalizePostAuthVaultAndSync(password, nextStatus.vaultSalt, currentBaseUrl);
      }
      return res;
    },
    [fetchImpl, finalizePostAuthVaultAndSync],
  );

  const handleSetUsername = useCallback(
    async (username: string, currentPassword?: string): Promise<AuthActionResult> => {
      const currentBaseUrl = apiBaseUrlRef.current;
      const res = await setOwnerUsername(username, currentPassword, currentBaseUrl, fetchImpl);
      if (res.ok) {
        const nextStatus: CloudAuthStatus = {
          ...authStatusRef.current,
          hasUsername: true,
          username: res.username ?? username.trim(),
        };
        authStatusRef.current = nextStatus;
        setAuthStatus(nextStatus);
      }
      return res;
    },
    [fetchImpl],
  );

  const handleLogout = useCallback(async () => {
    const currentBaseUrl = apiBaseUrlRef.current;
    // Immediately invalidate any in-flight startup probe / auto-decrypt / settings reconcile.
    authEpochRef.current += 1;
    probeControllerRef.current?.abort();
    probeControllerRef.current = null;
    try {
      await logoutOwnerSession(currentBaseUrl, fetchImpl);
    } finally {
      clearCrossOriginAuthToken(currentBaseUrl);
      syncEngineRef.current?.broadcastAuthChanged();
      stopSyncEngine();
      await clearCachedCloudSecretsAndVaultKey();
      const nextStatus: CloudAuthStatus = {
        ...authStatusRef.current,
        authenticated: false,
        username: null,
        vaultSalt: null,
      };
      authStatusRef.current = nextStatus;
      setAuthStatus(nextStatus);
    }
  }, [clearCachedCloudSecretsAndVaultKey, fetchImpl, stopSyncEngine]);

  const handleChangePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<AuthActionResult> => {
      const currentBaseUrl = apiBaseUrlRef.current;
      const rawProfiles = await storage.listEntities("provider_profiles");
      const hasActiveV2Profiles = rawProfiles.some(
        (rec) => rec.deleted_at === null && getEncryptedSecretVersion(rec.encrypted_secret) === 2,
      );

      let prepared: Awaited<ReturnType<typeof prepareAtomicPasswordChangeReencryption>> | null =
        null;
      if (hasActiveV2Profiles || masterKeyRef.current !== null) {
        try {
          prepared = await prepareAtomicPasswordChangeReencryption({
            currentMasterKey: masterKeyRef.current,
            newPassword,
            profiles: rawProfiles,
          });
        } catch (err) {
          return {
            ok: false,
            error:
              err instanceof Error
                ? err.message
                : "无法解密现有云端模型密钥，已中止修改密码以防丢失密钥",
          };
        }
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
            }
          : undefined,
      );

      if (res.ok) {
        const resolvedSalt = res.vaultSalt ?? prepared?.newVaultSalt ?? null;
        if (resolvedSalt) {
          const nextKey =
            prepared && prepared.newVaultSalt === resolvedSalt
              ? prepared.nextMasterKey
              : await deriveMasterKey(newPassword, resolvedSalt);
          await masterKeyStore.saveMasterKey(nextKey, resolvedSalt);
          masterKeyRef.current = nextKey;
          setMasterKeyReady(true);
        }
        const nextStatus: CloudAuthStatus = {
          ...authStatusRef.current,
          vaultSalt: resolvedSalt,
        };
        authStatusRef.current = nextStatus;
        setAuthStatus(nextStatus);
        if (syncEngineRef.current) {
          await syncEngineRef.current.syncNow();
        }
      }

      return res;
    },
    [fetchImpl, masterKeyStore, storage],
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
      const validated = validateAndNormalizeApiBaseUrl(nextUrl);
      if (!validated.ok) {
        return { ok: false, error: validated.error };
      }
      if (validated.value !== apiBaseUrlRef.current) {
        stopSyncEngine();
        apiBaseUrlRef.current = validated.value;
        setApiBaseUrlState(validated.value);
      }
      return { ok: true, value: validated.value };
    },
    [stopSyncEngine],
  );

  const handleReprobe = useCallback(
    async (overrideBaseUrl?: string): Promise<CloudAuthStatus> => {
      const targetUrl = overrideBaseUrl !== undefined ? overrideBaseUrl : apiBaseUrlRef.current;
      probeControllerRef.current?.abort();
      const controller = new AbortController();
      probeControllerRef.current = controller;
      try {
        return await probeAndMaybeStartSync(targetUrl, controller.signal);
      } finally {
        if (probeControllerRef.current === controller) {
          probeControllerRef.current = null;
        }
      }
    },
    [probeAndMaybeStartSync],
  );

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

  return {
    apiBaseUrl,
    setApiBaseUrl,
    authStatus,
    username: authStatus.username,
    hasUsername: authStatus.hasUsername,
    vaultSalt: authStatus.vaultSalt,
    masterKeyReady,
    legacyVaultProfileIds,
    syncedSettings,
    updateSyncedSettings,
    busyIds,
    deferredHydrationIds,
    markEntityBusy,
    releaseEntityBusy,
    syncSnapshot,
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
