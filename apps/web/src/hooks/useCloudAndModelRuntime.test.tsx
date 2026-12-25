import {
  DEFAULT_SYNCED_USER_SETTINGS,
  DEFAULT_USER_SETTINGS_ID,
  type EncryptedSecretEnvelope,
  type SyncedUserSettings,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@adhd-brainstorm/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import { MasterKeyStore } from "../crypto/masterKeyStore.js";
import {
  decryptSecretWithMasterKey,
  deriveMasterKey,
  encryptSecret,
  encryptSecretWithMasterKey,
  generateVaultSaltBase64,
} from "../crypto/secretVault.js";
import {
  LOCAL_PREFERENCES_STORAGE_KEY,
  loadLocalPreferences,
  saveLocalPreferences,
} from "../persistence/localPreferences.js";
import {
  clearAllCrossOriginAuthTokens,
  getCrossOriginAuthToken,
  setCrossOriginAuthToken,
} from "../sync/authClient.js";
import { TabSyncChannel } from "../sync/tabSyncChannel.js";
import {
  LOCAL_RESEARCH_PREFS_STORAGE_KEY,
  mergeEntitiesPreservingBusy,
  sameSyncedSettings,
  useCloudAndModelRuntime,
} from "./useCloudAndModelRuntime.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("useCloudAndModelRuntime v0.3 E2EE, user_settings sync & non-interrupting hydration guard", () => {
  afterEach(() => {
    window.localStorage.removeItem(LOCAL_PREFERENCES_STORAGE_KEY);
    window.localStorage.removeItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY);
    clearAllCrossOriginAuthTokens();
    vi.restoreAllMocks();
  });

  it("mergeEntitiesPreservingBusy skips active busyIds (editing/dragging/streaming) and defers updates and remote deletions cleanly", () => {
    const current = [
      { id: "n-editing", title: "Local Draft Title" },
      { id: "n-dragging", title: "Local Drag Pos" },
      { id: "n-idle", title: "Old Idle" },
      { id: "n-streaming", title: "In-flight AI Answer" },
    ];
    const incoming = [
      { id: "n-editing", title: "Remote Overwrite Attempt" },
      { id: "n-dragging", title: "Remote Drag Attempt" },
      { id: "n-idle", title: "Remote Updated Idle" },
      { id: "n-new", title: "Brand New Remote Card" },
      // Notice: n-streaming was deleted remotely while streaming!
    ];
    const busyIds = new Set(["n-editing", "n-dragging", "n-streaming"]);

    const { merged, deferredIds } = mergeEntitiesPreservingBusy({ current, incoming, busyIds });

    expect(merged.find((item) => item.id === "n-editing")?.title).toBe("Local Draft Title");
    expect(merged.find((item) => item.id === "n-dragging")?.title).toBe("Local Drag Pos");
    expect(merged.find((item) => item.id === "n-streaming")?.title).toBe("In-flight AI Answer");
    expect(merged.find((item) => item.id === "n-idle")?.title).toBe("Remote Updated Idle");
    expect(merged.find((item) => item.id === "n-new")?.title).toBe("Brand New Remote Card");
    expect(deferredIds.sort()).toEqual(["n-dragging", "n-editing", "n-streaming"]);

    // Once busyIds are cleared, incoming state converges completely
    const afterRelease = mergeEntitiesPreservingBusy({
      current: merged,
      incoming,
      busyIds: new Set(),
    });
    expect(afterRelease.deferredIds).toEqual([]);
    expect(afterRelease.merged).toEqual(incoming);
  });

  it("derives & persists non-extractable CryptoKey on login, auto-decrypts v2 keys across reload without passphrase prompt, syncs user_settings, guards busyIds, and wipes vault_keys on logout", async () => {
    const storage = new MemoryStorage({ clientId: "web-v03-client" });
    const vaultSalt = generateVaultSaltBase64(32);
    const loginPassword = "v03-master-password";
    const remoteMasterKey = await deriveMasterKey(loginPassword, vaultSalt);
    const remoteV2Secret = await encryptSecretWithMasterKey(
      "sk-cloud-v2-auto-unlocked",
      remoteMasterKey,
      vaultSalt,
    );
    const legacyDifferentPassSecret = await encryptSecret("sk-legacy-v1-secret", "old-vault-pass");

    const remoteSettings: SyncedUserSettings = {
      theme: "star",
      enablePromptCache: false,
      defaultNewWorkspaceCardKind: "note",
      motionPreference: "reduced",
      atlasFloatEnabled: false,
      defaultProfileId: "prof-v2-cloud",
      fontScale: "large",
    };

    // Start with local prefs different from remote -> first login remote must win & mirror to localStorage!
    saveLocalPreferences({
      theme: "paper",
      enablePromptCache: true,
      defaultNewWorkspaceCardKind: "ai_branch",
      motionPreference: "system",
      atlasFloatEnabled: true,
      fontScale: "standard",
    });

    let authenticated = false;
    const currentSalt = vaultSalt;
    let pullVersion = 1;
    const pushedSettingsPayloads: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated,
          hasEnvPassword: false,
          hasUsername: true,
          username: authenticated ? "owner_v3" : null,
          vaultSalt: authenticated ? currentSalt : null,
        });
      }
      if (url.endsWith("/api/auth/login")) {
        authenticated = true;
        return jsonResponse({
          ok: true,
          expiresAt: Date.now() + 86_400_000,
          hasUsername: true,
          username: "owner_v3",
          vaultSalt: currentSalt,
        });
      }
      if (url.endsWith("/api/auth/logout")) {
        authenticated = false;
        return jsonResponse({ ok: true });
      }
      if (url.includes("/api/sync/pull")) {
        const parsedUrl = new URL(url, "https://app.test");
        const cursor = Number(parsedUrl.searchParams.get("cursor") ?? "0");
        if (cursor >= pullVersion) {
          return jsonResponse({
            headSeq: pullVersion,
            nextCursor: pullVersion,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
              user_settings: [],
            },
          } satisfies SyncPullResponse);
        }
        return jsonResponse({
          headSeq: pullVersion,
          nextCursor: pullVersion,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes:
              pullVersion >= 3
                ? [
                    {
                      id: "node-active-edit",
                      workspace_id: "ws-1",
                      kind: "note",
                      parent_id: null,
                      x: 10,
                      y: 20,
                      width: 340,
                      height: null,
                      title: "Remote concurrent edit",
                      prompt: "",
                      content: "Remote update while busy",
                      summary: "Remote update",
                      source_selection_json: null,
                      timeline_json: null,
                      ai_meta_json: null,
                      table_json: null,
                      is_root: 0,
                      collapsed: 0,
                      created_at: 1_000,
                      updated_at: 99_999,
                      deleted_at: null,
                      client_rev: 3,
                      client_id: "remote-device",
                      seq: pullVersion,
                    },
                  ]
                : [],
            edges: [],
            provider_profiles: [
              {
                id: "prof-v2-cloud",
                name: "Cloud V2",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: JSON.stringify({ isDefault: true }),
                encrypted_secret: remoteV2Secret,
                sync_scope: "cloud",
                created_at: 1_000,
                updated_at: 1_000,
                deleted_at: null,
                client_rev: 1,
                client_id: "remote",
                seq: 1,
              },
              {
                id: "prof-v1-legacy",
                name: "Legacy V1",
                adapter_kind: "anthropic",
                base_url: "https://api.anthropic.com",
                default_model: "claude-sonnet-4-20250514",
                config_json: "{}",
                encrypted_secret: legacyDifferentPassSecret,
                sync_scope: "cloud",
                created_at: 1_001,
                updated_at: 1_001,
                deleted_at: null,
                client_rev: 1,
                client_id: "remote",
                seq: 1,
              },
            ],
            user_settings: [
              {
                id: DEFAULT_USER_SETTINGS_ID,
                settings_json: JSON.stringify(remoteSettings),
                created_at: 1_002,
                updated_at: 1_002,
                deleted_at: null,
                client_rev: 1,
                client_id: "remote",
                seq: 1,
              },
            ],
          },
        } satisfies SyncPullResponse);
      }
      if (url.includes("/api/sync/push")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops?: Array<{ opId: string; entity: string; record: Record<string, unknown> }>;
        };
        for (const op of body.ops ?? []) {
          if (op.entity === "user_settings" && typeof op.record.settings_json === "string") {
            pushedSettingsPayloads.push(op.record.settings_json);
          }
        }
        pullVersion += 1;
        return jsonResponse({
          serverSeq: pullVersion,
          accepted: (body.ops ?? []).map((op) => ({ opId: op.opId, seq: pullVersion })),
          conflicts: [],
        } satisfies SyncPushResponse);
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const onRemoteDataApplied = vi.fn(async () => {});
    const onSyncedSettingsApplied = vi.fn();

    // 1. First session: mount -> login -> derives non-extractable CryptoKey, auto-decrypts v2, mirrors remote settings
    const firstMount = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 50 },
        tabSyncChannel: null,
        onRemoteDataApplied,
        onSyncedSettingsApplied,
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(firstMount.result.current.authStatus.reachable).toBe(true);
    });

    await act(async () => {
      const loginRes = await firstMount.result.current.handleLogin(loginPassword, "owner_v3");
      expect(loginRes.ok).toBe(true);
    });

    await waitFor(() => {
      expect(firstMount.result.current.masterKeyReady).toBe(true);
    });

    // v2 cloud profile was automatically decrypted with ZERO extra passphrase prompt!
    expect(await storage.getLocalSecret("prof-v2-cloud")).toBe("sk-cloud-v2-auto-unlocked");
    // Mismatched v1 legacy profile is surfaced for one-time migration UI
    expect(firstMount.result.current.legacyVaultProfileIds).toEqual(["prof-v1-legacy"]);
    // Remote user_settings won on first login and mirrored back to localPreferences localStorage
    expect(firstMount.result.current.syncedSettings).toEqual(remoteSettings);
    expect(loadLocalPreferences()).toEqual({
      theme: "star",
      enablePromptCache: false,
      defaultNewWorkspaceCardKind: "note",
      motionPreference: "reduced",
      atlasFloatEnabled: false,
      fontScale: "large",
    });

    // Migrate legacy v1 profile using its old vault passphrase -> upgraded to v2!
    await act(async () => {
      const mig = await firstMount.result.current.migrateLegacyVaultSecrets("old-vault-pass");
      expect(mig.ok).toBe(true);
      expect(mig.migratedCount).toBe(1);
      expect(mig.failedProfileIds).toEqual([]);
    });
    expect(await storage.getLocalSecret("prof-v1-legacy")).toBe("sk-legacy-v1-secret");
    const migratedProfileRec = await storage.getEntity("provider_profiles", "prof-v1-legacy");
    expect(migratedProfileRec?.encrypted_secret).toBeTruthy();
    const persistedVaultKey = await storage.getVaultKey("owner_master_key");
    expect(persistedVaultKey?.key.extractable).toBe(false);
    expect(
      await decryptSecretWithMasterKey(
        migratedProfileRec?.encrypted_secret ?? "",
        persistedVaultKey?.key as CryptoKey,
      ),
    ).toBe("sk-legacy-v1-secret");

    // Local setting mutation mirrors to localStorage AND writes user_settings["default"] to outbox
    await act(async () => {
      await firstMount.result.current.updateSyncedSettings({ theme: "paper" });
    });
    expect(loadLocalPreferences().theme).toBe("paper");
    await act(async () => {
      await firstMount.result.current.syncEngineRef.current?.flushNow();
    });
    expect(pushedSettingsPayloads.some((raw) => JSON.parse(raw).theme === "paper")).toBe(true);

    // Non-interrupting busyIds / deferredHydrationIds guard test
    const appliedBeforeBusy = onRemoteDataApplied.mock.calls.length;
    act(() => {
      firstMount.result.current.markEntityBusy("node-active-edit");
    });
    pullVersion = 3;
    await act(async () => {
      await firstMount.result.current.syncEngineRef.current?.syncNow();
    });
    await waitFor(() => {
      expect(firstMount.result.current.deferredHydrationIds.has("node-active-edit")).toBe(true);
    });
    expect(onRemoteDataApplied.mock.calls.length).toBe(appliedBeforeBusy);
    // Remote record WAS still safely persisted into IDB even though UI hydration was deferred!
    expect((await storage.getEntity("nodes", "node-active-edit"))?.content).toBe(
      "Remote update while busy",
    );

    // Releasing the busy lock automatically flushes deferred hydration
    act(() => {
      firstMount.result.current.releaseEntityBusy("node-active-edit");
    });
    await waitFor(() => {
      expect(onRemoteDataApplied.mock.calls.length).toBeGreaterThan(appliedBeforeBusy);
    });
    expect(firstMount.result.current.deferredHydrationIds.size).toBe(0);

    // Unmount first session & clear cached local secret to simulate fresh browser reload with valid cookie!
    firstMount.unmount();
    await storage.deleteLocalSecret("prof-v2-cloud");
    expect(await storage.getLocalSecret("prof-v2-cloud")).toBeNull();

    // 2. Simulated reload: fresh hook mount sees authenticated: true + vaultSalt -> auto-loads CryptoKey from vault_keys -> auto-decrypts!
    const secondMount = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 50 },
        tabSyncChannel: null,
        onRemoteDataApplied,
        onStreamEvent: () => {},
      }),
    );

    await waitFor(async () => {
      expect(secondMount.result.current.masterKeyReady).toBe(true);
      expect(await storage.getLocalSecret("prof-v2-cloud")).toBe("sk-cloud-v2-auto-unlocked");
    });

    // 3. Logout wipes vault_keys AND cached cloud secrets!
    await act(async () => {
      await secondMount.result.current.handleLogout();
    });
    expect(secondMount.result.current.masterKeyReady).toBe(false);
    expect(await storage.getVaultKey("owner_master_key")).toBeNull();
    expect(await storage.getLocalSecret("prof-v2-cloud")).toBeNull();
    secondMount.unmount();
  });

  it("promotes existing localStorage preferences to user_settings['default'] on first login when cloud has no user_settings", async () => {
    const storage = new MemoryStorage({ clientId: "web-promote-local" });
    const vaultSalt = generateVaultSaltBase64(32);

    saveLocalPreferences({
      theme: "star",
      enablePromptCache: false,
      defaultNewWorkspaceCardKind: "table",
      motionPreference: "full",
      atlasFloatEnabled: false,
      fontScale: "compact",
    });

    let authenticated = false;
    const pushedSettings: SyncedUserSettings[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: authenticated ? vaultSalt : null,
        });
      }
      if (url.endsWith("/api/auth/login")) {
        authenticated = true;
        return jsonResponse({
          ok: true,
          expiresAt: Date.now() + 86_400_000,
          hasUsername: false,
          username: null,
          vaultSalt,
        });
      }
      if (url.includes("/api/sync/pull")) {
        return jsonResponse({
          headSeq: 0,
          nextCursor: 0,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        } satisfies SyncPullResponse);
      }
      if (url.includes("/api/sync/push")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops?: Array<{ opId: string; entity: string; record: Record<string, unknown> }>;
        };
        for (const op of body.ops ?? []) {
          if (op.entity === "user_settings" && typeof op.record.settings_json === "string") {
            pushedSettings.push(JSON.parse(op.record.settings_json) as SyncedUserSettings);
          }
        }
        return jsonResponse({
          serverSeq: 1,
          accepted: (body.ops ?? []).map((op) => ({ opId: op.opId, seq: 1 })),
          conflicts: [],
        } satisfies SyncPushResponse);
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 50 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.authStatus.reachable).toBe(true);
    });

    await act(async () => {
      const res = await result.current.handleLogin("legacy-owner-pass");
      expect(res.ok).toBe(true);
    });

    await act(async () => {
      await result.current.syncEngineRef.current?.flushNow();
    });

    const localRec = await storage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID);
    expect(localRec).not.toBeNull();
    expect(pushedSettings).toContainEqual({
      theme: "star",
      enablePromptCache: false,
      defaultNewWorkspaceCardKind: "table",
      motionPreference: "full",
      atlasFloatEnabled: false,
      defaultProfileId: null,
      fontScale: "compact",
    });
    unmount();
  });

  it("[PR17 R2 P0-1 & P1-3] flushes/aligns before password change, updates local IDB with skipOutbox and clears stale outbox, and rotates sibling tab without logout", async () => {
    const sharedStorage = new MemoryStorage({ clientId: "shared-tabs-idb" });
    const oldSalt = generateVaultSaltBase64(32);
    const oldKey = await deriveMasterKey("old-pass-123", oldSalt);
    await sharedStorage.putVaultKey({
      id: "owner_master_key",
      vaultSalt: oldSalt,
      key: oldKey,
      updatedAt: 1000,
    });

    const v2OldCipher = await encryptSecretWithMasterKey("sk-cloud-api-key-1", oldKey, oldSalt);
    // Create a pending local cloud provider_profile in outbox BEFORE password rotation
    await sharedStorage.putEntity("provider_profiles", {
      id: "prof-cloud-rot",
      name: "OpenAI Rotatable",
      adapter_kind: "openai_compat",
      base_url: "https://api.openai.com/v1",
      default_model: "gpt-4o-mini",
      config_json: "{}",
      encrypted_secret: v2OldCipher,
      sync_scope: "cloud",
      created_at: 1000,
      updated_at: 1000,
      deleted_at: null,
    });
    await sharedStorage.setLocalSecret("prof-cloud-rot", "sk-cloud-api-key-1");
    expect(await sharedStorage.countOutbox()).toBe(1);

    const peers = new Set<{ onmessage: ((ev: MessageEvent<unknown>) => void) | null }>();
    const sharedChannelFactory = () => {
      const peer = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage(message: unknown) {
          for (const target of peers) {
            if (target.onmessage) {
              target.onmessage({ data: message } as MessageEvent<unknown>);
            }
          }
        },
        close() {
          peers.delete(peer);
        },
      };
      peers.add(peer);
      return peer;
    };
    const channelA = new TabSyncChannel({ tabId: "tab-a", channelFactory: sharedChannelFactory });
    const channelB = new TabSyncChannel({ tabId: "tab-b", channelFactory: sharedChannelFactory });

    let serverSalt = oldSalt;
    let serverSeq = 0;
    const pushedEvents: string[] = [];
    let rotatedSecretOnServer: string | null = null;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: true,
          username: "owner",
          vaultSalt: serverSalt,
        });
      }
      if (url.includes("/api/sync/push")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops?: Array<{
            opId: string;
            entity: string;
            id: string;
            record: Record<string, unknown>;
          }>;
        };
        for (const op of body.ops ?? []) {
          pushedEvents.push(`${op.entity}:${op.id}`);
        }
        serverSeq += body.ops?.length ?? 0;
        return jsonResponse({
          serverSeq,
          accepted: (body.ops ?? []).map((op, i) => ({
            opId: op.opId,
            seq: serverSeq - (body.ops?.length ?? 1) + i + 1,
          })),
          conflicts: [],
        } satisfies SyncPushResponse);
      }
      if (url.includes("/api/sync/pull")) {
        return jsonResponse({
          headSeq: serverSeq,
          nextCursor: serverSeq,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        } satisfies SyncPullResponse);
      }
      if (url.endsWith("/api/auth/change-password")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          newVaultSalt: string;
          reencryptedSecrets: Array<{ profileId: string; encryptedSecret: string }>;
        };
        // Pre-rotation flush MUST have pushed the pending profile BEFORE change-password ran!
        expect(pushedEvents).toContain("provider_profiles:prof-cloud-rot");
        expect(body.reencryptedSecrets).toHaveLength(1);
        serverSalt = body.newVaultSalt;
        rotatedSecretOnServer = body.reencryptedSecrets[0]?.encryptedSecret ?? null;
        serverSeq += 1;
        return jsonResponse({
          ok: true,
          expiresAt: Date.now() + 86_400_000,
          vaultSalt: serverSalt,
          reencryptedCount: 1,
          serverSeq,
        });
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const tabA = renderHook(() =>
      useCloudAndModelRuntime({
        storage: sharedStorage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: channelA,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );
    const tabB = renderHook(() =>
      useCloudAndModelRuntime({
        storage: sharedStorage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: channelB,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(tabA.result.current.masterKeyReady).toBe(true);
      expect(tabB.result.current.masterKeyReady).toBe(true);
    });

    // Tab A rotates password -> pre-flushes, updates local IDB with skipOutbox, broadcasts vault_rotated
    await act(async () => {
      const res = await tabA.result.current.handleChangePassword("old-pass-123", "new-pass-456");
      expect(res.ok).toBe(true);
    });

    expect(serverSalt).not.toBe(oldSalt);
    expect(rotatedSecretOnServer).toBeTruthy();

    // Local IDB MUST have the newly re-encrypted ciphertext and ZERO pending outbox entries!
    const localAfterRot = await sharedStorage.getEntity("provider_profiles", "prof-cloud-rot");
    expect(localAfterRot?.encrypted_secret).toBe(rotatedSecretOnServer);
    expect(await sharedStorage.countOutbox()).toBe(0);

    // Decrypting with the rotated key succeeds cleanly
    const nextKey = await deriveMasterKey("new-pass-456", serverSalt);
    expect(
      await decryptSecretWithMasterKey(localAfterRot?.encrypted_secret ?? "", nextKey, serverSalt),
    ).toBe("sk-cloud-api-key-1");

    // Sibling Tab B MUST NOT be logged out — it re-probes and reloads the rotated salt/key!
    await waitFor(() => {
      expect(tabB.result.current.authStatus.authenticated).toBe(true);
      expect(tabB.result.current.authStatus.vaultSalt).toBe(serverSalt);
      expect(tabB.result.current.masterKeyReady).toBe(true);
    });

    tabA.unmount();
    tabB.unmount();
    channelA.close();
    channelB.close();
  });

  it("[PR17 R2 P1-5 & P1-6] advances authEpoch across handlers, wipes vault_keys & cloud local_secrets on setApiBaseUrl and unauthenticated startup probe", async () => {
    const storage = new MemoryStorage({ clientId: "wipe-client" });
    const salt = generateVaultSaltBase64(32);
    const key = await deriveMasterKey("session-pass-123", salt);
    const encrypted = await encryptSecretWithMasterKey("sk-cloud-secret", key, salt);

    await storage.putVaultKey({
      id: "owner_master_key",
      vaultSalt: salt,
      key,
      updatedAt: 1000,
    });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-cloud-cached",
        name: "Cloud Cached",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: "{}",
        encrypted_secret: encrypted,
        sync_scope: "cloud",
        created_at: 1000,
        updated_at: 1000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-cloud-cached", "sk-cloud-secret");
    // Local-only profile secret MUST NOT be wiped on unauthenticated probe/baseUrl switch
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-local-only",
        name: "Local Only",
        adapter_kind: "openrouter_oauth",
        base_url: "https://openrouter.ai/api/v1",
        default_model: "openai/gpt-4o-mini",
        config_json: "{}",
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 1000,
        updated_at: 1000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-local-only", "sk-local-keep");

    // 1. Startup probe responds reachable: true, authenticated: false -> MUST wipe vault_keys & cached cloud secret!
    const delayedLoginBox: { resolve: ((resp: Response) => void) | null } = { resolve: null };
    const mockFetch: typeof fetch = (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return Promise.resolve(
          jsonResponse({
            initialized: true,
            authenticated: false,
            hasEnvPassword: false,
            hasUsername: false,
            username: null,
            vaultSalt: null,
          }),
        );
      }
      if (url.endsWith("/api/auth/login")) {
        return new Promise<Response>((resolve) => {
          delayedLoginBox.resolve = resolve;
        });
      }
      return Promise.resolve(jsonResponse({ error: "Not found" }, 404));
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 50 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(async () => {
      expect(result.current.authStatus.reachable).toBe(true);
      expect(result.current.authStatus.authenticated).toBe(false);
      expect(await storage.getVaultKey("owner_master_key")).toBeNull();
      expect(await storage.getLocalSecret("prof-cloud-cached")).toBeNull();
    });
    // Local-only secret stays intact!
    expect(await storage.getLocalSecret("prof-local-only")).toBe("sk-local-keep");

    // 2. Start an in-flight handleLogin, then switch setApiBaseUrl BEFORE login resolves ->
    // stale login MUST NOT mutate authStatus, vault_keys, or start a zombie SyncEngine!
    await storage.putVaultKey({
      id: "owner_master_key",
      vaultSalt: salt,
      key,
      updatedAt: 2000,
    });
    await storage.setLocalSecret("prof-cloud-cached", "sk-cloud-secret");

    let loginPromise!: Promise<unknown>;
    act(() => {
      loginPromise = result.current.handleLogin("session-pass-123");
    });

    await waitFor(() => {
      expect(delayedLoginBox.resolve).not.toBeNull();
    });

    act(() => {
      const switched = result.current.setApiBaseUrl("https://other-worker.example");
      expect(switched.ok).toBe(true);
    });

    // Resolve the stale login from the old URL
    delayedLoginBox.resolve?.(
      jsonResponse({
        ok: true,
        expiresAt: Date.now() + 86_400_000,
        hasUsername: true,
        username: "stale_user",
        vaultSalt: salt,
      }),
    );
    await act(async () => {
      await loginPromise;
    });

    // Stale login MUST NOT have authenticated the new URL or left stale secrets behind!
    await waitFor(async () => {
      expect(result.current.authStatus.authenticated).toBe(false);
      expect(result.current.authStatus.username).toBeNull();
      expect(result.current.masterKeyReady).toBe(false);
      expect(result.current.syncEngineRef.current).toBeNull();
      expect(await storage.getVaultKey("owner_master_key")).toBeNull();
      expect(await storage.getLocalSecret("prof-cloud-cached")).toBeNull();
    });
    unmount();
  });

  it("[PR17 R2 P1-8] never drops deferred remote refreshes across overlapping busy entities and supports external flushDeferredHydration", async () => {
    const storage = new MemoryStorage({ clientId: "busy-overlap" });
    let pullRound = 0;
    const externalBusy = new Set<string>();
    let remoteAppliedCalls = 0;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: null,
        });
      }
      if (url.includes("/api/sync/pull")) {
        pullRound += 1;
        return jsonResponse({
          headSeq: pullRound,
          nextCursor: pullRound,
          hasMore: false,
          changes: {
            workspaces: [
              {
                id: "ws-remote",
                title: `Remote Title v${pullRound}`,
                summary: "",
                x: 0,
                y: 0,
                theme_token: "paper",
                pinned: 0,
                default_card_kind: "ai_branch",
                viewport_json: '{"x":0,"y":0,"zoom":1}',
                created_at: 1000,
                updated_at: 1000 + pullRound * 100,
                deleted_at: null,
                client_rev: pullRound,
                client_id: "remote-device",
                seq: pullRound,
              },
            ],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        } satisfies SyncPullResponse);
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 50 },
        tabSyncChannel: null,
        getBusyIds: () => externalBusy,
        onRemoteDataApplied: async () => {
          remoteAppliedCalls += 1;
        },
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.syncEngineRef.current).not.toBeNull();
      expect(remoteAppliedCalls).toBe(1);
    });

    // 1. Overlapping busy locks A -> B -> C: remote refresh deferred while A & B busy,
    // then C becomes busy before B releases; flushing MUST happen when C releases!
    act(() => {
      result.current.markEntityBusy("ent-A");
      result.current.markEntityBusy("ent-B");
    });

    await act(async () => {
      await result.current.handleSyncNow();
    });
    expect(remoteAppliedCalls).toBe(1); // Deferred!

    act(() => {
      result.current.markEntityBusy("ent-C");
      result.current.releaseEntityBusy("ent-A");
      result.current.releaseEntityBusy("ent-B");
    });
    // Still busy on C -> MUST NOT flush yet!
    expect(remoteAppliedCalls).toBe(1);

    act(() => {
      result.current.releaseEntityBusy("ent-C");
    });
    await waitFor(() => {
      expect(remoteAppliedCalls).toBe(2); // Flushed cleanly when last overlapping lock released!
    });

    // 2. External getBusyIds lock + explicit flushDeferredHydration()
    externalBusy.add("ext-stream-1");
    await act(async () => {
      await result.current.handleSyncNow();
    });
    expect(remoteAppliedCalls).toBe(2); // Deferred by external lock

    // While external lock still held, flushDeferredHydration returns false
    await act(async () => {
      expect(await result.current.flushDeferredHydration()).toBe(false);
    });
    expect(remoteAppliedCalls).toBe(2);

    externalBusy.clear();
    await act(async () => {
      expect(await result.current.flushDeferredHydration()).toBe(true);
    });
    expect(remoteAppliedCalls).toBe(3);

    unmount();
  });

  it("[PR17 R2 P1-9 & P1-10] never promotes local preferences when initial pull fails, preserves activeProfile on missing remote defaultProfileId, and syncs defaultProfileId only for cloud profiles", async () => {
    const storage = new MemoryStorage({ clientId: "settings-guard" });
    saveLocalPreferences({
      theme: "star",
      enablePromptCache: false,
      defaultNewWorkspaceCardKind: "table",
      motionPreference: "reduced",
      atlasFloatEnabled: false,
      fontScale: "standard",
    });

    let pullShouldFail = true;
    const salt = generateVaultSaltBase64(32);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: null,
        });
      }
      if (url.endsWith("/api/auth/login")) {
        return jsonResponse({
          ok: true,
          expiresAt: Date.now() + 86_400_000,
          hasUsername: false,
          username: null,
          vaultSalt: salt,
        });
      }
      if (url.includes("/api/sync/pull")) {
        if (pullShouldFail) {
          return jsonResponse({ error: "Upstream D1 transient 503" }, 503);
        }
        return jsonResponse({
          headSeq: 2,
          nextCursor: 2,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [
              {
                id: DEFAULT_USER_SETTINGS_ID,
                settings_json: JSON.stringify({
                  theme: "paper",
                  enablePromptCache: true,
                  defaultNewWorkspaceCardKind: "ai_branch",
                  motionPreference: "system",
                  atlasFloatEnabled: true,
                  defaultProfileId: "prof-deleted-ghost",
                  fontScale: "standard",
                } satisfies SyncedUserSettings),
                created_at: 1000,
                updated_at: Date.now() + 60_000,
                deleted_at: null,
                client_rev: 1,
                client_id: "remote-device",
                seq: 2,
              },
            ],
          },
        } satisfies SyncPullResponse);
      }
      if (url.includes("/api/sync/push")) {
        return jsonResponse({
          serverSeq: 3,
          accepted: [],
          conflicts: [],
        } satisfies SyncPushResponse);
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.authStatus.reachable).toBe(true);
    });

    // P1-9: Login when initial pull returns 503 -> MUST NOT promote local preferences into user_settings!
    await act(async () => {
      const loginRes = await result.current.handleLogin("owner-pass-p19");
      expect(loginRes.ok).toBe(true);
    });
    expect(await storage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID)).toBeNull();

    // P1-10: Create a valid cloud profile & a local-only profile
    await act(async () => {
      const saveCloud = await result.current.saveProfile({
        id: "prof-cloud-valid",
        name: "Valid Cloud",
        adapterKind: "openai_compat",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4o-mini",
        apiKey: "sk-cloud-valid-key",
        useProxy: true,
        setAsDefault: true,
        enableE2eeSync: true,
        e2eePassphrase: "",
      });
      expect(saveCloud.ok).toBe(true);
    });
    expect(result.current.activeProfile?.id).toBe("prof-cloud-valid");
    expect(result.current.syncedSettings.defaultProfileId).toBe("prof-cloud-valid");

    // Pull remote user_settings pointing to non-existent "prof-deleted-ghost" ->
    // MUST NOT clobber activeProfile to null!
    pullShouldFail = false;
    await act(async () => {
      await result.current.handleSyncNow();
    });
    await waitFor(() => {
      expect(result.current.syncedSettings.theme).toBe("paper");
    });
    expect(result.current.activeProfile?.id).toBe("prof-cloud-valid");

    // Save a local-only profile as default -> syncedSettings.defaultProfileId MUST become null (never leak local ID)
    await act(async () => {
      const saveLocal = await result.current.saveProfile({
        id: "prof-local-only",
        name: "Local Only",
        adapterKind: "openai_compat",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4o-mini",
        apiKey: "sk-local-key",
        useProxy: true,
        setAsDefault: true,
        enableE2eeSync: false,
        e2eePassphrase: "",
      });
      expect(saveLocal.ok).toBe(true);
    });
    expect(result.current.activeProfile?.id).toBe("prof-local-only");
    expect(result.current.syncedSettings.defaultProfileId).toBeNull();

    // Switch default back to cloud profile -> syncedSettings.defaultProfileId becomes "prof-cloud-valid"
    act(() => {
      result.current.setDefaultProfile("prof-cloud-valid");
    });
    await waitFor(() => {
      expect(result.current.syncedSettings.defaultProfileId).toBe("prof-cloud-valid");
    });

    // Delete the default cloud profile -> syncedSettings.defaultProfileId clears to null
    await act(async () => {
      await result.current.deleteProfile("prof-cloud-valid");
    });
    expect(result.current.syncedSettings.defaultProfileId).toBeNull();

    unmount();
  });

  it("[PR17 R3 P1-2] cross-origin Tab B receiving vault_rotated clears only its own Bearer token and memory ref without wiping Tab A's shared IDB vault_keys or local_secrets", async () => {
    const crossOriginUrl = "https://cross-origin-worker.example";
    const sharedStorage = new MemoryStorage({ clientId: "shared-cross-origin-idb" });

    const oldSalt = generateVaultSaltBase64(32);
    const newSalt = generateVaultSaltBase64(32);
    const oldKey = await deriveMasterKey("old-pass-123", oldSalt);
    const newKey = await deriveMasterKey("new-pass-456", newSalt);
    const oldCipher = await encryptSecretWithMasterKey("sk-cross-secret", oldKey, oldSalt);
    const newCipher = await encryptSecretWithMasterKey("sk-cross-secret", newKey, newSalt);

    // Seed shared IDB with initial oldSalt key + cloud profile + local_secrets
    await sharedStorage.putVaultKey({
      id: "owner_master_key",
      vaultSalt: oldSalt,
      key: oldKey,
      updatedAt: 1_000,
    });
    await sharedStorage.putEntity(
      "provider_profiles",
      {
        id: "prof-cross-1",
        name: "Cross Origin Cloud Profile",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: "{}",
        encrypted_secret: oldCipher,
        sync_scope: "cloud",
        created_at: 1_000,
        updated_at: 1_000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await sharedStorage.setLocalSecret("prof-cross-1", "sk-cross-secret");

    // Seed Tab B's per-tab cross-origin Bearer token in sessionStorage
    setCrossOriginAuthToken(crossOriginUrl, "tab-b-old-token");

    const peers = new Set<{ onmessage: ((ev: MessageEvent<unknown>) => void) | null }>();
    const sharedChannelFactory = () => {
      const peer = {
        onmessage: null as ((ev: MessageEvent<unknown>) => void) | null,
        postMessage(message: unknown) {
          for (const target of peers) {
            if (target.onmessage) {
              target.onmessage({ data: message } as MessageEvent<unknown>);
            }
          }
        },
        close() {
          peers.delete(peer);
        },
      };
      peers.add(peer);
      return peer;
    };
    const channelA = new TabSyncChannel({ tabId: "tab-a", channelFactory: sharedChannelFactory });
    const channelB = new TabSyncChannel({ tabId: "tab-b", channelFactory: sharedChannelFactory });

    let serverRotated = false;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const authHeader =
        init?.headers instanceof Headers
          ? init.headers.get("Authorization")
          : (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url.endsWith("/api/auth/status")) {
        // Before rotation, Tab B's old Bearer token is valid; after rotation, only Tab A's new token is valid
        const isAuthed = !serverRotated && authHeader === "Bearer tab-b-old-token";
        return jsonResponse({
          initialized: true,
          authenticated: isAuthed,
          hasEnvPassword: false,
          hasUsername: true,
          username: isAuthed ? "owner" : null,
          vaultSalt: isAuthed ? oldSalt : null,
        });
      }
      if (url.includes("/api/sync/pull")) {
        return jsonResponse({
          headSeq: 1,
          nextCursor: 1,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        } satisfies SyncPullResponse);
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const tabB = renderHook(() =>
      useCloudAndModelRuntime({
        storage: sharedStorage,
        fetchImpl: mockFetch,
        syncConfig: { apiBaseUrl: crossOriginUrl, pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: channelB,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(tabB.result.current.authStatus.authenticated).toBe(true);
      expect(tabB.result.current.masterKeyReady).toBe(true);
      expect(tabB.result.current.syncEngineRef.current).not.toBeNull();
    });

    // Simulate Tab A completing cross-origin password rotation:
    // server invalidates old tokens, Tab A saves newSalt vault_keys & updated ciphertext into shared IDB,
    // keeps decrypted local_secrets intact, and broadcasts "vault_rotated".
    serverRotated = true;
    await sharedStorage.putVaultKey({
      id: "owner_master_key",
      vaultSalt: newSalt,
      key: newKey,
      updatedAt: 2_000,
    });
    await sharedStorage.putEntity(
      "provider_profiles",
      {
        id: "prof-cross-1",
        name: "Cross Origin Cloud Profile",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: "{}",
        encrypted_secret: newCipher,
        sync_scope: "cloud",
        created_at: 1_000,
        updated_at: 2_000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );

    act(() => {
      channelA.broadcast("vault_rotated");
    });

    // Tab B MUST clear its own Bearer token & memory ref, stop its SyncEngine, and become unauthenticated...
    await waitFor(() => {
      expect(tabB.result.current.authStatus.authenticated).toBe(false);
      expect(tabB.result.current.masterKeyReady).toBe(false);
      expect(tabB.result.current.syncEngineRef.current).toBeNull();
    });
    expect(getCrossOriginAuthToken(crossOriginUrl)).toBeNull();

    // ...while Tab A's newly rotated vault_keys and local_secrets in shared IDB remain 100% intact!
    const vaultKeyAfter = await sharedStorage.getVaultKey("owner_master_key");
    expect(vaultKeyAfter?.vaultSalt).toBe(newSalt);
    expect(vaultKeyAfter?.key).toBe(newKey);
    expect(await sharedStorage.getLocalSecret("prof-cross-1")).toBe("sk-cross-secret");

    tabB.unmount();
    channelA.close();
    channelB.close();
  });

  it("[PR17 R3 P1-3] advances authEpoch on handleReprobe/vault_rotated and serializes probe cleanup via pendingCleanupRef so stale cleanups or login callbacks never wipe/overwrite rotated keys", async () => {
    const storage = new MemoryStorage({ clientId: "reprobe-epoch-race" });
    const oldSalt = generateVaultSaltBase64(32);
    const rotatedSalt = generateVaultSaltBase64(32);
    const oldKey = await deriveMasterKey("old-race-pass", oldSalt);
    const rotatedKey = await deriveMasterKey("rotated-race-pass", rotatedSalt);

    await storage.putVaultKey({
      id: "owner_master_key",
      vaultSalt: oldSalt,
      key: oldKey,
      updatedAt: 1_000,
    });

    // Pause the first clearVaultKeys() call (from unauthenticated startup probe cleanup)
    const cleanupPause: { release: (() => void) | null; entered: boolean } = {
      release: null,
      entered: false,
    };
    const originalClearVaultKeys = storage.clearVaultKeys.bind(storage);
    let interceptedOnce = false;
    storage.clearVaultKeys = async () => {
      if (!interceptedOnce) {
        interceptedOnce = true;
        cleanupPause.entered = true;
        await new Promise<void>((resolve) => {
          cleanupPause.release = resolve;
        });
      }
      return originalClearVaultKeys();
    };

    let serverAuthed = false;
    let activeSalt: string | null = null;
    const delayedLogin: { resolve: ((resp: Response) => void) | null } = { resolve: null };

    const mockFetch: typeof fetch = (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return Promise.resolve(
          jsonResponse({
            initialized: true,
            authenticated: serverAuthed,
            hasEnvPassword: false,
            hasUsername: true,
            username: serverAuthed ? "owner" : null,
            vaultSalt: activeSalt,
          }),
        );
      }
      if (url.endsWith("/api/auth/login")) {
        return new Promise<Response>((resolve) => {
          delayedLogin.resolve = resolve;
        });
      }
      if (url.includes("/api/sync/pull")) {
        return Promise.resolve(
          jsonResponse({
            headSeq: 0,
            nextCursor: 0,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
              user_settings: [],
            },
          } satisfies SyncPullResponse),
        );
      }
      return Promise.resolve(jsonResponse({ error: "Not found" }, 404));
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    // Wait until the unauthenticated startup probe enters pendingCleanupRef (paused in clearVaultKeys)
    await waitFor(() => {
      expect(cleanupPause.entered).toBe(true);
    });

    // Now simulate rotation completing on server & calling handleReprobe while the stale cleanup is in flight:
    // handleReprobe MUST advance authEpoch and wait for pendingCleanupRef BEFORE probing/loading rotatedKey!
    serverAuthed = true;
    activeSalt = rotatedSalt;
    let reprobePromise!: Promise<unknown>;
    act(() => {
      reprobePromise = result.current.handleReprobe();
    });

    // Release the old cleanup -> it finishes clearing the old key, then write rotatedKey as if Tab A saved it,
    // and let handleReprobe load rotatedKey cleanly without being wiped!
    cleanupPause.release?.();
    await new Promise((r) => setTimeout(r, 0));
    await storage.putVaultKey({
      id: "owner_master_key",
      vaultSalt: rotatedSalt,
      key: rotatedKey,
      updatedAt: 2_000,
    });
    await act(async () => {
      await reprobePromise;
    });

    // Ensure rotatedKey is still intact in IDB and loaded cleanly (never wiped by stale probe cleanup)
    const keyAfterReprobe = await storage.getVaultKey("owner_master_key");
    expect(keyAfterReprobe?.vaultSalt).toBe(rotatedSalt);
    expect(result.current.authStatus.authenticated).toBe(true);
    expect(result.current.authStatus.vaultSalt).toBe(rotatedSalt);

    // Part 2: Start an in-flight handleLogin with oldSalt, then invoke handleReprobe BEFORE login resolves ->
    // handleReprobe advances authEpoch so the stale login callback NEVER overwrites rotatedSalt/rotatedKey!
    let staleLoginPromise!: Promise<unknown>;
    act(() => {
      staleLoginPromise = result.current.handleLogin("old-race-pass");
    });
    await waitFor(() => {
      expect(delayedLogin.resolve).not.toBeNull();
    });

    await act(async () => {
      await result.current.handleReprobe();
    });

    // Now resolve the stale login returning oldSalt
    delayedLogin.resolve?.(
      jsonResponse({
        ok: true,
        expiresAt: Date.now() + 86_400_000,
        hasUsername: true,
        username: "stale-owner",
        vaultSalt: oldSalt,
      }),
    );
    await act(async () => {
      await staleLoginPromise;
    });

    expect(result.current.authStatus.vaultSalt).toBe(rotatedSalt);
    expect(result.current.masterKeyReady).toBe(true);
    expect((await storage.getVaultKey("owner_master_key"))?.vaultSalt).toBe(rotatedSalt);

    unmount();
  });

  it("[PR17 R3 P2-3] handleChangePassword fails closed when pre-rotation sync does not converge or provider_profiles outbox remains pending", async () => {
    const storage = new MemoryStorage({ clientId: "rotate-fail-closed" });
    const salt = generateVaultSaltBase64(32);
    const key = await deriveMasterKey("current-pass-123", salt);
    const encrypted = await encryptSecretWithMasterKey("sk-pending-profile", key, salt);

    await storage.putVaultKey({
      id: "owner_master_key",
      vaultSalt: salt,
      key,
      updatedAt: 1_000,
    });
    await storage.putEntity("provider_profiles", {
      id: "prof-pending-outbox",
      name: "Pending Profile",
      adapter_kind: "openai_compat",
      base_url: "https://api.openai.com/v1",
      default_model: "gpt-4o-mini",
      config_json: "{}",
      encrypted_secret: encrypted,
      sync_scope: "cloud",
      created_at: 1_000,
      updated_at: 1_000,
      deleted_at: null,
    });
    await storage.setLocalSecret("prof-pending-outbox", "sk-pending-profile");

    let changePasswordCalled = false;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: true,
          username: "owner",
          vaultSalt: salt,
        });
      }
      if (url.includes("/api/sync/pull")) {
        return jsonResponse({
          headSeq: 1,
          nextCursor: 1,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        } satisfies SyncPullResponse);
      }
      if (url.includes("/api/sync/push")) {
        // Simulate server outage preventing pre-rotation push convergence
        return jsonResponse({ error: "D1 temporary unavailable" }, 503);
      }
      if (url.endsWith("/api/auth/change-password")) {
        changePasswordCalled = true;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.authStatus.authenticated).toBe(true);
      expect(result.current.masterKeyReady).toBe(true);
    });

    let changeResult!: { readonly ok: boolean; readonly error?: string };
    await act(async () => {
      changeResult = await result.current.handleChangePassword("current-pass-123", "new-pass-456");
    });

    expect(changeResult.ok).toBe(false);
    expect(changeResult.error).toContain("同步");
    expect(changePasswordCalled).toBe(false);
    expect(await storage.countOutbox()).toBe(1);

    unmount();
  });

  it("[PR17 R3 P2-4] handleSetUsername advances authEpoch and finalizePostAuthVaultAndSync guards setLocalSecret after putEntity on concurrent logout", async () => {
    const storage = new MemoryStorage({ clientId: "p2-4-epoch-guard" });
    const salt = generateVaultSaltBase64(32);
    const loginPassword = "owner-upgrade-pass";
    const legacyV1Secret = await encryptSecret("sk-legacy-v1-secret", loginPassword);

    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-legacy-v1",
        name: "Legacy V1 Profile",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: "{}",
        encrypted_secret: legacyV1Secret,
        sync_scope: "cloud",
        created_at: 1_000,
        updated_at: 1_000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );

    const delayedUsername: { resolve: ((resp: Response) => void) | null } = { resolve: null };
    const mockFetch: typeof fetch = (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return Promise.resolve(
          jsonResponse({
            initialized: true,
            authenticated: true,
            hasEnvPassword: false,
            hasUsername: false,
            username: null,
            vaultSalt: salt,
          }),
        );
      }
      if (url.endsWith("/api/auth/set-username")) {
        return new Promise<Response>((resolve) => {
          delayedUsername.resolve = resolve;
        });
      }
      if (url.endsWith("/api/auth/logout")) {
        return Promise.resolve(jsonResponse({ ok: true }));
      }
      if (url.endsWith("/api/auth/login")) {
        return Promise.resolve(
          jsonResponse({
            ok: true,
            expiresAt: Date.now() + 86_400_000,
            hasUsername: true,
            username: "owner",
            vaultSalt: salt,
          }),
        );
      }
      if (url.includes("/api/sync/pull")) {
        return Promise.resolve(
          jsonResponse({
            headSeq: 0,
            nextCursor: 0,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
              user_settings: [],
            },
          } satisfies SyncPullResponse),
        );
      }
      if (url.includes("/api/sync/push")) {
        return Promise.resolve(
          jsonResponse({
            serverSeq: 1,
            accepted: [],
            conflicts: [],
          } satisfies SyncPushResponse),
        );
      }
      return Promise.resolve(jsonResponse({ error: "Not found" }, 404));
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.authStatus.authenticated).toBe(true);
    });

    // 1. handleSetUsername paused in flight while handleLogout fires -> stale username MUST NOT be committed!
    let usernamePromise!: Promise<unknown>;
    act(() => {
      usernamePromise = result.current.handleSetUsername("stale_name");
    });
    await waitFor(() => {
      expect(delayedUsername.resolve).not.toBeNull();
    });

    await act(async () => {
      await result.current.handleLogout();
    });

    delayedUsername.resolve?.(jsonResponse({ ok: true, username: "stale_name" }));
    await act(async () => {
      await usernamePromise;
    });
    expect(result.current.authStatus.authenticated).toBe(false);
    expect(result.current.authStatus.username).toBeNull();

    // 2. finalizePostAuthVaultAndSync: logout occurring between putEntity and setLocalSecret
    // MUST prevent writing stray plaintext into local_secrets!
    const setLocalSecretSpy = vi.spyOn(storage, "setLocalSecret");
    const originalPutEntity = storage.putEntity.bind(storage);
    let interceptedUpgradePut = false;
    storage.putEntity = (async (entity, record, options) => {
      const res = await originalPutEntity(entity, record as never, options);
      if (entity === "provider_profiles" && !interceptedUpgradePut) {
        interceptedUpgradePut = true;
        // Trigger logout right as putEntity finishes, BEFORE setLocalSecret runs!
        await result.current.handleLogout();
      }
      return res;
    }) as typeof storage.putEntity;

    await act(async () => {
      await result.current.handleLogin(loginPassword);
    });

    expect(interceptedUpgradePut).toBe(true);
    expect(setLocalSecretSpy).not.toHaveBeenCalledWith("prof-legacy-v1", "sk-legacy-v1-secret");
    expect(await storage.getLocalSecret("prof-legacy-v1")).toBeNull();

    unmount();
  });

  it("[v1.2 R2 P1-3] deep-compares research settings in sameSyncedSettings and applies research-only cloud pull updates", async () => {
    const envA: EncryptedSecretEnvelope = {
      v: 2,
      salt: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
      iv: "aXYxMmJ5dGVz",
      ct: "Y2lwaGVydGV4dEE=",
    };
    const envB: EncryptedSecretEnvelope = {
      v: 2,
      salt: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
      iv: "aXYxMmJ5dGVz",
      ct: "Y2lwaGVydGV4dEI=",
    };

    const baseResearch = {
      defaultSearchProvider: "tavily" as const,
      defaultAgentMode: "fast" as const,
      encryptedProviderVault: {
        tavily: envA,
        serper: envB,
      },
    };
    const base: SyncedUserSettings = {
      ...DEFAULT_SYNCED_USER_SETTINGS,
      research: baseResearch,
    };

    // Normalized equivalence: omitted defaultAgentMode === "fast", empty vault === omitted, key order invariant
    expect(
      sameSyncedSettings({ ...DEFAULT_SYNCED_USER_SETTINGS }, { ...DEFAULT_SYNCED_USER_SETTINGS }),
    ).toBe(true);
    expect(
      sameSyncedSettings(base, {
        ...DEFAULT_SYNCED_USER_SETTINGS,
        research: {
          defaultSearchProvider: "tavily",
          encryptedProviderVault: {
            serper: { ...envB },
            tavily: { ...envA },
          },
        },
      }),
    ).toBe(true);
    expect(
      sameSyncedSettings(
        {
          ...DEFAULT_SYNCED_USER_SETTINGS,
          research: { defaultSearchProvider: "auto" },
        },
        {
          ...DEFAULT_SYNCED_USER_SETTINGS,
          research: {
            defaultSearchProvider: "auto",
            defaultAgentMode: "fast",
            encryptedProviderVault: {},
          },
        },
      ),
    ).toBe(true);

    // Every research mutation MUST return false so cloud updates are never silently skipped
    expect(sameSyncedSettings({ ...DEFAULT_SYNCED_USER_SETTINGS }, base)).toBe(false);
    expect(
      sameSyncedSettings(base, {
        ...base,
        research: { ...baseResearch, defaultSearchProvider: "brave" },
      }),
    ).toBe(false);
    expect(
      sameSyncedSettings(base, {
        ...base,
        research: { ...baseResearch, defaultAgentMode: "explore" },
      }),
    ).toBe(false);
    expect(
      sameSyncedSettings(base, {
        ...base,
        research: {
          ...baseResearch,
          encryptedProviderVault: {
            tavily: { ...envA, ct: "Y2lwaGVydGV4dEM=" },
            serper: envB,
          },
        },
      }),
    ).toBe(false);
    expect(
      sameSyncedSettings(base, {
        ...base,
        research: {
          ...baseResearch,
          encryptedProviderVault: {
            tavily: envA,
          },
        },
      }),
    ).toBe(false);

    // End-to-end hook check: remote sync pulls a research-only update while all non-research fields stay identical
    const storage = new MemoryStorage({ clientId: "research-sync-client" });
    const salt = generateVaultSaltBase64(32);
    let remoteSettings: SyncedUserSettings = {
      ...DEFAULT_SYNCED_USER_SETTINGS,
      research: {
        defaultSearchProvider: "auto",
        defaultAgentMode: "fast",
      },
    };
    let pullSeq = 1;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: true,
          username: "owner_research",
          vaultSalt: salt,
        });
      }
      if (url.includes("/api/sync/pull")) {
        const parsedUrl = new URL(url, "https://app.test");
        const cursor = Number(parsedUrl.searchParams.get("cursor") ?? "0");
        if (cursor >= pullSeq) {
          return jsonResponse({
            headSeq: pullSeq,
            nextCursor: pullSeq,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
              user_settings: [],
            },
          } satisfies SyncPullResponse);
        }
        return jsonResponse({
          headSeq: pullSeq,
          nextCursor: pullSeq,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [
              {
                id: DEFAULT_USER_SETTINGS_ID,
                settings_json: JSON.stringify(remoteSettings),
                created_at: 1_000,
                updated_at: 1_000 + pullSeq * 1_000,
                deleted_at: null,
                client_rev: pullSeq,
                client_id: "remote-device",
                seq: pullSeq,
              },
            ],
          },
        } satisfies SyncPullResponse);
      }
      if (url.includes("/api/sync/push")) {
        return jsonResponse({
          serverSeq: pullSeq,
          accepted: [],
          conflicts: [],
        } satisfies SyncPushResponse);
      }
      return jsonResponse({ error: "Not found" }, 404);
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.syncedSettings.research).toEqual({
        defaultSearchProvider: "auto",
        defaultAgentMode: "fast",
      });
    });

    // Advance remote cloud settings changing ONLY `research` (provider + mode + encryptedProviderVault)
    remoteSettings = {
      ...DEFAULT_SYNCED_USER_SETTINGS,
      research: {
        defaultSearchProvider: "serper",
        defaultAgentMode: "explore",
        encryptedProviderVault: {
          serper: envB,
        },
      },
    };
    pullSeq = 2;

    await act(async () => {
      await result.current.handleSyncNow();
    });

    await waitFor(() => {
      expect(result.current.syncedSettings.research).toEqual({
        defaultSearchProvider: "serper",
        defaultAgentMode: "explore",
        encryptedProviderVault: {
          serper: envB,
        },
      });
    });

    unmount();
  });

  it("[v1.2-M2b R2 P0-1 & P2-3] purges cold-start 401 disk-only research keys, zeroes in-memory cache on cross-origin 401, and hides undecryptable keys after logout", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p01-coldstart" });
    const salt = generateVaultSaltBase64(32);
    const masterKey = await deriveMasterKey("cold-start-pass-123", salt);
    const encryptedTavily = JSON.parse(
      await encryptSecretWithMasterKey("tvly-coldstart-secret", masterKey, salt),
    ) as EncryptedSecretEnvelope;

    // Seed persisted user_settings with cloud research vault AND local plaintext secret BEFORE mounting (cold start)
    await storage.putEntity(
      "user_settings",
      {
        id: DEFAULT_USER_SETTINGS_ID,
        settings_json: JSON.stringify({
          ...DEFAULT_SYNCED_USER_SETTINGS,
          research: {
            defaultSearchProvider: "tavily",
            defaultAgentMode: "explore",
            encryptedProviderVault: { tavily: encryptedTavily },
          },
        }),
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("research:tavily", "tvly-coldstart-secret");

    // Cold-start probe returns unauthenticated (e.g. expired cookie / 401)
    const mockFetchSameOrigin: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: true,
          username: null,
          vaultSalt: null,
        });
      }
      return jsonResponse({ error: "Unauthorized" }, 401);
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetchSameOrigin,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(async () => {
      expect(result.current.authProbeSettled).toBe(true);
      expect(await storage.getLocalSecret("research:tavily")).toBeNull();
    });
    // Both in-memory cache and savedResearchKeyProviders MUST be empty (do NOT display "已配密钥" for undecryptable cloud ciphertext)
    expect(result.current.getResearchClientContext().apiKeys).toEqual({});
    expect(result.current.savedResearchKeyProviders.has("tavily")).toBe(false);
    unmount();

    // Part B: Cross-origin 401 (`clearSharedStorage: false`) STILL zeroes in-memory research key cache & savedResearchKeyProviders!
    const crossOriginStorage = new MemoryStorage({ clientId: "r2-p01-cross-origin" });
    await crossOriginStorage.setLocalSecret("research:brave", "BSA-cross-origin-key");
    const crossBase = "https://cross-origin.example.com";
    setCrossOriginAuthToken(crossBase, "stale-bearer-token");

    const { result: crossRes, unmount: unmountCross } = renderHook(() =>
      useCloudAndModelRuntime({
        storage: crossOriginStorage,
        fetchImpl: mockFetchSameOrigin,
        syncConfig: { apiBaseUrl: crossBase, pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(crossRes.current.authProbeSettled).toBe(true);
      expect(crossRes.current.getResearchClientContext().apiKeys).toEqual({});
      expect(crossRes.current.savedResearchKeyProviders.size).toBe(0);
    });
    // Shared storage stays untouched for sibling tabs in cross-origin mode
    expect(await crossOriginStorage.getLocalSecret("research:brave")).toBe("BSA-cross-origin-key");
    unmountCross();
  });

  it("[v1.2-M2b R2 P0-1] isolates offline research keys & prefs on server switch, unbind, and cloud_only deferred sync", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p01-switch-server" });
    const saltB = generateVaultSaltBase64(32);
    const serverA = "https://server-a.example.com";
    const serverB = "https://server-b.example.com";
    const pushedSettings: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: null,
        });
      }
      if (url.endsWith("/api/auth/login")) {
        return jsonResponse({
          ok: true,
          token: "bearer-server-b",
          expiresAt: Date.now() + 86_400_000,
          hasUsername: false,
          username: null,
          vaultSalt: saltB,
        });
      }
      if (url.includes("/api/sync/pull")) {
        return jsonResponse({
          headSeq: 0,
          nextCursor: 0,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        } satisfies SyncPullResponse);
      }
      if (url.endsWith("/api/sync/push")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops: Array<{ opId: string; entity: string; record: Record<string, unknown> }>;
        };
        for (const op of body.ops) {
          if (op.entity === "user_settings" && typeof op.record.settings_json === "string") {
            pushedSettings.push(op.record.settings_json);
          }
        }
        return jsonResponse({
          serverSeq: 1,
          accepted: body.ops.map((op, i) => ({ opId: op.opId, seq: i + 1 })),
          conflicts: [],
        } satisfies SyncPushResponse);
      }
      return jsonResponse({ ok: true });
    };

    const { result, unmount } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { apiBaseUrl: serverA, pollIntervalMs: 0, debounceMs: 5 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.authProbeSettled).toBe(true);
    });

    // Account A saves an offline Tavily key while unauthenticated on serverA
    await act(async () => {
      const saved = await result.current.saveResearchSettings({
        defaultSearchProvider: "tavily",
        defaultAgentMode: "explore",
        keyProvider: "tavily",
        apiKey: "tvly-account-a-offline-secret",
      });
      expect(saved.ok).toBe(true);
    });
    expect(await storage.getLocalSecret("research:tavily")).toBe("tvly-account-a-offline-secret");
    expect(window.localStorage.getItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY)).not.toBeNull();

    // Switch directly to serverB via handleLogin({ baseUrl: serverB }) -> MUST purge Account A's offline key BEFORE login/promotion!
    await act(async () => {
      const loginRes = await result.current.handleLogin("server-b-password-123", undefined, {
        baseUrl: serverB,
      });
      expect(loginRes.ok).toBe(true);
    });

    expect(await storage.getLocalSecret("research:tavily")).toBeNull();
    expect(window.localStorage.getItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY)).toBeNull();
    // Account A's key MUST NOT have been promoted into Account B's cloud vault!
    const storedOnB = await storage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID);
    expect(storedOnB?.settings_json ?? "").not.toContain("encryptedProviderVault");
    expect(pushedSettings.join("\n")).not.toContain("encryptedProviderVault");

    // Save a new key on serverB, then unbind server -> MUST unconditionally clear all local research secrets & prefs!
    await act(async () => {
      const savedB = await result.current.saveResearchSettings({
        defaultSearchProvider: "exa",
        keyProvider: "exa",
        apiKey: "exa-account-b-secret",
      });
      expect(savedB.ok).toBe(true);
    });
    expect(await storage.getLocalSecret("research:exa")).toBe("exa-account-b-secret");

    await act(async () => {
      await result.current.handleUnbindServer({ clearLocalData: false });
    });
    expect(await storage.getLocalSecret("research:exa")).toBeNull();
    expect(window.localStorage.getItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY)).toBeNull();
    expect(result.current.getResearchClientContext().apiKeys).toEqual({});

    // Test deferred cloud_only sync clears local research secrets, cache & prefs
    await act(async () => {
      await result.current.saveResearchSettings({
        defaultSearchProvider: "serper",
        keyProvider: "serper",
        apiKey: "serper-local-trial-secret",
      });
    });
    await act(async () => {
      const deferredLogin = await result.current.handleLogin("server-b-password-123", undefined, {
        baseUrl: serverB,
        deferSync: true,
      });
      expect(deferredLogin.ok).toBe(true);
    });
    await act(async () => {
      await result.current.completeDeferredCloudSync("cloud_only");
    });
    expect(await storage.getLocalSecret("research:serper")).toBeNull();
    expect(window.localStorage.getItem(LOCAL_RESEARCH_PREFS_STORAGE_KEY)).toBeNull();
    expect(result.current.getResearchClientContext().apiKeys).toEqual({});

    unmount();
  });

  it("[v1.2-M2b R2 P1-1 & P1-2] fails closed when saving research key with locked vault, guards promotion on initialSyncSucceeded, and promotes on probeAndMaybeStartSync", async () => {
    const salt = generateVaultSaltBase64(32);

    // Part A: Authenticated with masterKey === null (vault locked / missing master key in IDB) -> fail-closed!
    const lockedStorage = new MemoryStorage({ clientId: "r2-p11-locked" });
    const mockLockedFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: salt,
        });
      }
      if (url.includes("/api/sync/pull")) {
        return jsonResponse({
          headSeq: 0,
          nextCursor: 0,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        } satisfies SyncPullResponse);
      }
      return jsonResponse({ serverSeq: 0, accepted: [], conflicts: [] });
    };

    const { result: lockedRes, unmount: unmountLocked } = renderHook(() =>
      useCloudAndModelRuntime({
        storage: lockedStorage,
        fetchImpl: mockLockedFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(lockedRes.current.authStatus.authenticated).toBe(true);
      expect(lockedRes.current.masterKeyReady).toBe(false);
    });

    await act(async () => {
      const saveRes = await lockedRes.current.saveResearchSettings({
        defaultSearchProvider: "tavily",
        keyProvider: "tavily",
        apiKey: "tvly-must-not-write-when-locked",
      });
      expect(saveRes.ok).toBe(false);
      expect(saveRes.error).toContain("解锁");
    });
    // Must NOT have written plaintext to local_secrets when fail-closed!
    expect(await lockedStorage.getLocalSecret("research:tavily")).toBeNull();
    unmountLocked();

    // Part B: P1-2 initialSyncSucceeded guard prevents promotion when initial sync fails!
    const failSyncStorage = new MemoryStorage({ clientId: "r2-p12-fail-sync" });
    await failSyncStorage.setLocalSecret("research:tavily", "tvly-offline-pending");
    const mockFailSyncFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return jsonResponse({
          initialized: true,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: null,
        });
      }
      if (url.endsWith("/api/auth/login")) {
        return jsonResponse({
          ok: true,
          expiresAt: Date.now() + 86_400_000,
          hasUsername: false,
          username: null,
          vaultSalt: salt,
        });
      }
      // Sync pull fails with 503 -> initialSyncSucceeded MUST be false!
      return jsonResponse({ error: "Service unavailable" }, 503);
    };

    const { result: failSyncRes, unmount: unmountFailSync } = renderHook(() =>
      useCloudAndModelRuntime({
        storage: failSyncStorage,
        fetchImpl: mockFailSyncFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );
    await waitFor(() => expect(failSyncRes.current.authProbeSettled).toBe(true));

    await act(async () => {
      const loginRes = await failSyncRes.current.handleLogin("owner-pass-123");
      expect(loginRes.ok).toBe(true);
    });
    // Because initial sync failed, user_settings MUST NOT be written with a promotion LWW overwrite!
    expect(await failSyncStorage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID)).toBeNull();
    unmountFailSync();

    // Part C: P1-1 probeAndMaybeStartSync promotes offline key once initial sync succeeds with unlocked masterKey!
    const probeStorage = new MemoryStorage({ clientId: "r2-p11-probe-promote" });
    const masterKey = await deriveMasterKey("probe-pass-123", salt);
    await new MasterKeyStore(probeStorage).saveMasterKey(masterKey, salt);
    await probeStorage.setLocalSecret("research:tavily", "tvly-probe-offline-key");

    const { result: probeRes, unmount: unmountProbe } = renderHook(() =>
      useCloudAndModelRuntime({
        storage: probeStorage,
        fetchImpl: mockLockedFetch,
        syncConfig: { pollIntervalMs: 0, debounceMs: 60_000 },
        tabSyncChannel: null,
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(async () => {
      expect(probeRes.current.masterKeyReady).toBe(true);
      const promotedRec = await probeStorage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID);
      expect(promotedRec).not.toBeNull();
      expect(promotedRec?.settings_json).toContain("encryptedProviderVault");
      expect(promotedRec?.settings_json).toContain("tavily");
    });
    unmountProbe();
  });
});
