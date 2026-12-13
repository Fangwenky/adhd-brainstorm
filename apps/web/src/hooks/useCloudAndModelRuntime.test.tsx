import {
  DEFAULT_USER_SETTINGS_ID,
  type SyncedUserSettings,
  type SyncPullResponse,
  type SyncPushResponse,
} from "@adhd-brainstorm/shared";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "../adapters/memoryStorage.js";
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
import { mergeEntitiesPreservingBusy, useCloudAndModelRuntime } from "./useCloudAndModelRuntime.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("useCloudAndModelRuntime v0.3 E2EE, user_settings sync & non-interrupting hydration guard", () => {
  afterEach(() => {
    window.localStorage.removeItem(LOCAL_PREFERENCES_STORAGE_KEY);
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
    };

    // Start with local prefs different from remote -> first login remote must win & mirror to localStorage!
    saveLocalPreferences({
      theme: "paper",
      enablePromptCache: true,
      defaultNewWorkspaceCardKind: "ai_branch",
      motionPreference: "system",
      atlasFloatEnabled: true,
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
    });
    unmount();
  });
});
