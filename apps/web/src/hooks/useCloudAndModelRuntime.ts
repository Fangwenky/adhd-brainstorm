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
  loginOwnerPassword,
  logoutOwnerSession,
  probeCloudAuthStatus,
  setupOwnerPassword,
} from "../sync/authClient.js";
import { SyncEngine, type SyncEngineSnapshot } from "../sync/syncEngine.js";

export interface SyncRuntimeConfig {
  readonly apiBaseUrl?: string;
  readonly pollIntervalMs?: number;
  readonly debounceMs?: number;
}

export interface UseCloudAndModelRuntimeOptions {
  readonly storage: StorageAdapter;
  readonly fetchImpl?: typeof fetch;
  readonly syncConfig?: SyncRuntimeConfig;
  readonly onNavigate?: (url: string) => void;
  readonly onRemoteDataApplied: () => Promise<void>;
  readonly onStreamEvent: (event: StreamCoordinatorEvent) => void;
}

const OFFLINE_AUTH_STATUS: CloudAuthStatus = {
  reachable: false,
  initialized: false,
  authenticated: false,
  hasEnvPassword: false,
};

function normalizeBaseUrl(raw: string | undefined): string {
  if (!raw) {
    return "";
  }
  return raw.trim().replace(/\/+$/, "");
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
  onStreamEvent,
}: UseCloudAndModelRuntimeOptions) {
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(() =>
    normalizeBaseUrl(syncConfig?.apiBaseUrl),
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
  const syncUnsubRef = useRef<(() => void) | null>(null);
  const streamCoordinatorRef = useRef<StreamCoordinator | null>(null);
  const oauthHandledSearchRef = useRef<string | null>(null);
  const onRemoteDataAppliedRef = useRef(onRemoteDataApplied);
  onRemoteDataAppliedRef.current = onRemoteDataApplied;
  const onStreamEventRef = useRef(onStreamEvent);
  onStreamEventRef.current = onStreamEvent;
  const authStatusRef = useRef(authStatus);
  authStatusRef.current = authStatus;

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
    setSyncSnapshot(null);
  }, []);

  const startSyncEngine = useCallback(
    async (baseUrl: string) => {
      if (syncEngineRef.current) {
        await syncEngineRef.current.resumeAfterAuth();
        return;
      }
      const engine = new SyncEngine({
        storage,
        apiBaseUrl: baseUrl,
        ...(fetchImpl ? { fetchImpl } : {}),
        ...(syncConfig?.debounceMs !== undefined ? { debounceMs: syncConfig.debounceMs } : {}),
        ...(syncConfig?.pollIntervalMs !== undefined
          ? { pollIntervalMs: syncConfig.pollIntervalMs }
          : {}),
      });
      syncEngineRef.current = engine;
      setSyncSnapshot(engine.getSnapshot());
      syncUnsubRef.current = engine.subscribe((event) => {
        setSyncSnapshot(event.snapshot);
        setPendingOutboxCount(event.snapshot.pendingOutboxCount);
        if (event.type === "state_changed" && event.nextState === "auth_required") {
          setAuthStatus((prev) => (prev.authenticated ? { ...prev, authenticated: false } : prev));
        }
        if (
          event.type === "pull_completed" ||
          event.type === "full_resync_completed" ||
          (event.type === "push_completed" && event.conflictCount > 0)
        ) {
          void onRemoteDataAppliedRef.current();
          void refreshProfilesAndOutbox();
        }
      });
      await engine.start();
      if (syncEngineRef.current === engine) {
        setSyncSnapshot(engine.getSnapshot());
        setPendingOutboxCount(engine.getSnapshot().pendingOutboxCount);
      }
    },
    [
      fetchImpl,
      refreshProfilesAndOutbox,
      storage,
      syncConfig?.debounceMs,
      syncConfig?.pollIntervalMs,
    ],
  );

  // Lifecycle-managed StreamCoordinator (cleanly disposed on unmount or dependency change)
  useEffect(() => {
    const proxyUrl = apiBaseUrl
      ? `${apiBaseUrl}${DEFAULT_WORKER_PROXY_PATH}`
      : DEFAULT_WORKER_PROXY_PATH;
    const coordinator = new StreamCoordinator({
      storage,
      proxyUrl,
      ...(fetchImpl ? { fetchImpl } : {}),
      onRequestSyncPush: async () => {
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
  }, [apiBaseUrl, fetchImpl, storage]);

  // Cleanly stop SyncEngine on unmount
  useEffect(() => {
    return () => {
      stopSyncEngine();
    };
  }, [stopSyncEngine]);

  // Silent cloud auth probe on mount / apiBaseUrl change
  const probeAndMaybeStartSync = useCallback(
    async (baseUrl: string, signal?: AbortSignal) => {
      const nextStatus = await probeCloudAuthStatus(baseUrl, fetchImpl, signal);
      if (signal?.aborted) {
        return nextStatus;
      }
      if (!sameAuthStatus(authStatusRef.current, nextStatus)) {
        setAuthStatus(nextStatus);
      }
      if (nextStatus.reachable && nextStatus.authenticated) {
        await startSyncEngine(baseUrl);
      } else {
        stopSyncEngine();
      }
      return nextStatus;
    },
    [fetchImpl, startSyncEngine, stopSyncEngine],
  );

  useEffect(() => {
    const controller = new AbortController();
    void probeAndMaybeStartSync(apiBaseUrl, controller.signal);
    return () => {
      controller.abort();
    };
  }, [apiBaseUrl, probeAndMaybeStartSync]);

  // OpenRouter PKCE OAuth callback boot handler (`/oauth/openrouter?code=...&state=...`)
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    if (window.location.pathname !== "/oauth/openrouter") {
      return;
    }
    const rawSearch = window.location.search;
    if (!rawSearch || oauthHandledSearchRef.current === rawSearch) {
      return;
    }
    oauthHandledSearchRef.current = rawSearch;

    let cancelled = false;
    void (async () => {
      try {
        const result = await handleOpenRouterOAuthCallback({
          callbackUrlOrParams: rawSearch,
          storage,
          ...(fetchImpl ? { fetchImpl } : {}),
        });
        if (cancelled) return;

        const existing = await storage.getEntity("provider_profiles", result.profileId);
        if (!existing || existing.deleted_at !== null) {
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
        await refreshProfilesAndOutbox();
        setDefaultProfileIdState(result.profileId);
        setOauthNotice("OpenRouter PKCE 授权成功，受限 API Key 已安全保存至本机。");
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : "OpenRouter 授权回调处理失败";
          setOauthNotice(`OpenRouter 授权失败：${msg}`);
        }
      } finally {
        window.history.replaceState({}, "", "/");
      }
    })();

    return () => {
      cancelled = true;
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
      })();
    },
    [notifyLocalMutation, refreshProfilesAndOutbox, storage],
  );

  const unlockEncryptedSecret = useCallback(
    async (profileId: string, passphrase: string): Promise<{ ok: boolean; error?: string }> => {
      const rec = await storage.getEntity("provider_profiles", profileId);
      if (!rec?.encrypted_secret) {
        return { ok: false, error: "该配置档没有端到端加密密钥" };
      }
      try {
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

      try {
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
      const res = await setupOwnerPassword(password, apiBaseUrl, fetchImpl);
      if (res.ok) {
        setAuthStatus({
          reachable: true,
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
        });
        await startSyncEngine(apiBaseUrl);
      }
      return res;
    },
    [apiBaseUrl, fetchImpl, startSyncEngine],
  );

  const handleLogin = useCallback(
    async (password: string): Promise<AuthActionResult> => {
      const res = await loginOwnerPassword(password, apiBaseUrl, fetchImpl);
      if (res.ok) {
        setAuthStatus((prev) => ({
          ...prev,
          reachable: true,
          initialized: true,
          authenticated: true,
        }));
        await startSyncEngine(apiBaseUrl);
      }
      return res;
    },
    [apiBaseUrl, fetchImpl, startSyncEngine],
  );

  const handleLogout = useCallback(async () => {
    await logoutOwnerSession(apiBaseUrl, fetchImpl);
    stopSyncEngine();
    setAuthStatus((prev) => ({ ...prev, authenticated: false }));
  }, [apiBaseUrl, fetchImpl, stopSyncEngine]);

  const handleChangePassword = useCallback(
    async (currentPassword: string, newPassword: string): Promise<AuthActionResult> => {
      return changeOwnerPassword(currentPassword, newPassword, apiBaseUrl, fetchImpl);
    },
    [apiBaseUrl, fetchImpl],
  );

  const handleSyncNow = useCallback(async () => {
    if (syncEngineRef.current) {
      await syncEngineRef.current.syncNow();
    }
  }, []);

  const handleReprobe = useCallback(async () => {
    await probeAndMaybeStartSync(apiBaseUrl);
  }, [apiBaseUrl, probeAndMaybeStartSync]);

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
    setApiBaseUrl: (nextUrl: string) => setApiBaseUrl(normalizeBaseUrl(nextUrl)),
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
