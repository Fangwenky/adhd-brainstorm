import type { ProviderProfile } from "@adhd-brainstorm/shared";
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
import { decryptSecret, encryptSecret } from "../crypto/secretVault.js";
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
  setupOwnerPassword,
  validateAndNormalizeApiBaseUrl,
} from "../sync/authClient.js";
import { SyncEngine, type SyncEngineSnapshot } from "../sync/syncEngine.js";

export interface SyncRuntimeConfig {
  readonly apiBaseUrl?: string;
  readonly pollIntervalMs?: number;
  readonly debounceMs?: number;
}

export interface SyncNowResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface UseCloudAndModelRuntimeOptions {
  readonly storage: StorageAdapter;
  readonly fetchImpl?: typeof fetch;
  readonly syncConfig?: SyncRuntimeConfig;
  readonly onNavigate?: (url: string) => void;
  readonly onRemoteDataApplied: () => Promise<void>;
  readonly onFlushPendingPersistence?: () => Promise<void>;
  readonly getEnablePromptCache?: () => boolean;
  readonly onStreamEvent: (event: StreamCoordinatorEvent) => void;
}

const OFFLINE_AUTH_STATUS: CloudAuthStatus = {
  reachable: false,
  initialized: false,
  authenticated: false,
  hasEnvPassword: false,
};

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
    a.hasEnvPassword === b.hasEnvPassword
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
  onNavigate,
  onRemoteDataApplied,
  onFlushPendingPersistence,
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

  const syncEngineRef = useRef<SyncEngine | null>(null);
  const syncEngineBaseUrlRef = useRef<string | null>(null);
  const syncUnsubRef = useRef<(() => void) | null>(null);
  const streamCoordinatorRef = useRef<StreamCoordinator | null>(null);
  const probeControllerRef = useRef<AbortController | null>(null);
  const onRemoteDataAppliedRef = useRef(onRemoteDataApplied);
  onRemoteDataAppliedRef.current = onRemoteDataApplied;
  const onFlushPendingPersistenceRef = useRef(onFlushPendingPersistence);
  onFlushPendingPersistenceRef.current = onFlushPendingPersistence;
  const onStreamEventRef = useRef(onStreamEvent);
  onStreamEventRef.current = onStreamEvent;
  const getEnablePromptCacheRef = useRef(getEnablePromptCache);
  getEnablePromptCacheRef.current = getEnablePromptCache;
  const authStatusRef = useRef(authStatus);
  authStatusRef.current = authStatus;
  const apiBaseUrlRef = useRef(apiBaseUrl);
  apiBaseUrlRef.current = apiBaseUrl;

  const refreshProfilesAndOutbox = useCallback(async () => {
    const [rawProfiles, secretIds, outboxCount] = await Promise.all([
      storage.listEntities("provider_profiles"),
      storage.listLocalSecretProfileIds(),
      storage.countOutbox(),
    ]);
    const domainProfiles = rawProfiles.map(syncProviderProfileToDomain);
    const secretSet = new Set(secretIds);
    setProviderProfiles(domainProfiles);
    setLocalSecretProfileIds(secretSet);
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
        ...(syncConfig?.debounceMs !== undefined ? { debounceMs: syncConfig.debounceMs } : {}),
        ...(syncConfig?.pollIntervalMs !== undefined
          ? { pollIntervalMs: syncConfig.pollIntervalMs }
          : {}),
      });
      syncEngineRef.current = engine;
      syncEngineBaseUrlRef.current = normalizedUrl;
      setSyncSnapshot(engine.getSnapshot());
      syncUnsubRef.current = engine.subscribe((event) => {
        setSyncSnapshot(event.snapshot);
        setPendingOutboxCount(event.snapshot.pendingOutboxCount);
        if (event.type === "state_changed" && event.nextState === "auth_required") {
          if (crossOrigin) {
            clearCrossOriginAuthToken(normalizedUrl);
          }
          setAuthStatus((prev) => (prev.authenticated ? { ...prev, authenticated: false } : prev));
        }
        if (
          (event.type === "pull_completed" && event.appliedCount > 0) ||
          event.type === "full_resync_completed" ||
          (event.type === "push_completed" && event.conflictCount > 0)
        ) {
          void onRemoteDataAppliedRef.current().catch((err: unknown) => {
            console.error("[useCloudAndModelRuntime] Failed to apply remote state:", err);
          });
          void refreshProfilesAndOutbox().catch((err: unknown) => {
            console.error("[useCloudAndModelRuntime] Failed to refresh profiles/outbox:", err);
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
      fetchImpl,
      refreshProfilesAndOutbox,
      stopSyncEngine,
      storage,
      syncConfig?.debounceMs,
      syncConfig?.pollIntervalMs,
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
        if (!sameAuthStatus(authStatusRef.current, OFFLINE_AUTH_STATUS)) {
          setAuthStatus(OFFLINE_AUTH_STATUS);
        }
        return OFFLINE_AUTH_STATUS;
      }
      const normalizedUrl = validated.value;
      const nextStatus = await probeCloudAuthStatus(normalizedUrl, fetchImpl, signal);
      if (signal?.aborted) {
        return nextStatus;
      }
      if (!sameAuthStatus(authStatusRef.current, nextStatus)) {
        setAuthStatus(nextStatus);
      }
      if (nextStatus.reachable && nextStatus.authenticated) {
        await startSyncEngine(normalizedUrl, { triggerImmediateSync: true });
      } else {
        stopSyncEngine();
      }
      return nextStatus;
    },
    [fetchImpl, startSyncEngine, stopSyncEngine],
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
            encryptedSecret = await encryptSecret(effectiveKey, input.e2eePassphrase);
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
        const plaintext = await decryptSecret(rec.encrypted_secret, passphrase);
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

  const handleSetupPassword = useCallback(
    async (password: string): Promise<AuthActionResult> => {
      const currentBaseUrl = apiBaseUrlRef.current;
      const res = await setupOwnerPassword(password, currentBaseUrl, fetchImpl);
      if (res.ok) {
        setAuthStatus({
          reachable: true,
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
        });
        await startSyncEngine(currentBaseUrl, { triggerImmediateSync: true });
      }
      return res;
    },
    [fetchImpl, startSyncEngine],
  );

  const handleLogin = useCallback(
    async (password: string): Promise<AuthActionResult> => {
      const currentBaseUrl = apiBaseUrlRef.current;
      const res = await loginOwnerPassword(password, currentBaseUrl, fetchImpl);
      if (res.ok) {
        setAuthStatus((prev) => ({
          ...prev,
          reachable: true,
          initialized: true,
          authenticated: true,
        }));
        await startSyncEngine(currentBaseUrl, { triggerImmediateSync: true });
      }
      return res;
    },
    [fetchImpl, startSyncEngine],
  );

  const handleLogout = useCallback(async () => {
    const currentBaseUrl = apiBaseUrlRef.current;
    try {
      await logoutOwnerSession(currentBaseUrl, fetchImpl);
    } finally {
      clearCrossOriginAuthToken(currentBaseUrl);
      stopSyncEngine();
      setAuthStatus((prev) => ({ ...prev, authenticated: false }));
    }
  }, [fetchImpl, stopSyncEngine]);

  const handleChangePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<AuthActionResult> => {
      const currentBaseUrl = apiBaseUrlRef.current;
      return await changeOwnerPassword(currentPassword, newPassword, currentBaseUrl, fetchImpl);
    },
    [fetchImpl],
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
    connectOpenRouter,
    handleSetupPassword,
    handleLogin,
    handleLogout,
    handleChangePassword,
    handleSyncNow,
    handleReprobe,
  };
}
