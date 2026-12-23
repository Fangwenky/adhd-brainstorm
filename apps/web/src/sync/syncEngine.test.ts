import type {
  SyncNodeRecord,
  SyncProviderProfileRecord,
  SyncPullResponse,
  SyncPushRequest,
  SyncPushResponse,
  SyncSnapshotResponse,
} from "@adhd-brainstorm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IndexedDBStorage } from "../adapters/indexedDbStorage.js";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import { StorageSecurityError } from "../adapters/storage.js";
import { encryptSecret } from "../crypto/secretVault.js";
import {
  DEFAULT_DEBOUNCE_MS,
  DEFAULT_POLL_INTERVAL_MS,
  SyncEngine,
  type SyncEngineState,
} from "./syncEngine.js";
import {
  type BroadcastChannelFactory,
  type BroadcastChannelLike,
  TabSyncChannel,
} from "./tabSyncChannel.js";

function makeNodeInput(
  id: string,
  overrides: Partial<SyncNodeRecord> = {},
): Omit<
  SyncNodeRecord,
  "created_at" | "updated_at" | "deleted_at" | "client_rev" | "client_id" | "seq"
> &
  Partial<SyncNodeRecord> {
  return {
    id,
    workspace_id: "ws-1",
    kind: "ai_branch",
    parent_id: null,
    x: 100,
    y: 200,
    width: 360,
    height: null,
    title: `Node ${id}`,
    prompt: `Prompt ${id}`,
    content: `Content ${id}`,
    summary: `Summary ${id}`,
    source_selection_json: null,
    timeline_json: null,
    ai_meta_json: null,
    collapsed: 0,
    ...overrides,
  };
}

function makeProfileInput(
  id: string,
  overrides: Partial<SyncProviderProfileRecord> & Record<string, unknown> = {},
): SyncProviderProfileRecord {
  return {
    id,
    name: `Profile ${id}`,
    adapter_kind: "openai_compat",
    base_url: "https://api.openai.com/v1",
    default_model: "gpt-4o-mini",
    config_json: "{}",
    encrypted_secret: null,
    sync_scope: "cloud",
    created_at: 1_000,
    updated_at: 1_000,
    deleted_at: null,
    client_rev: 1,
    client_id: "client-a",
    seq: 0,
    ...overrides,
  } as SyncProviderProfileRecord;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function emptyChanges() {
  return {
    workspaces: [],
    workspace_links: [],
    nodes: [],
    edges: [],
    provider_profiles: [],
  };
}

class MockEventTarget {
  readonly listeners = new Map<string, Set<() => void>>();

  addEventListener(type: string, listener: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener();
    }
  }

  totalListenerCount(): number {
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }
}

describe("StorageAdapter outbox & provider security invariants", () => {
  it("coalesces rapid updates to the same (entity, id) with monotonic updatedAt, incrementing clientRev, and fresh opId", async () => {
    let clock = 5_000;
    const storage = new MemoryStorage({ clientId: "client-a", now: () => clock });

    const first = await storage.putEntity("nodes", makeNodeInput("n-1", { x: 10 }));
    // Simulate clock moving backwards (skew) during rapid drag
    clock = 4_000;
    const second = await storage.putEntity("nodes", makeNodeInput("n-1", { x: 25 }));
    clock = 4_000;
    const third = await storage.putEntity("nodes", makeNodeInput("n-1", { x: 50 }));

    expect(second.record.updated_at).toBeGreaterThan(first.record.updated_at);
    expect(third.record.updated_at).toBeGreaterThan(second.record.updated_at);
    expect(first.record.client_rev).toBe(1);
    expect(second.record.client_rev).toBe(2);
    expect(third.record.client_rev).toBe(3);

    expect(first.outboxEntry?.opId).toBeTruthy();
    expect(second.outboxEntry?.opId).not.toBe(first.outboxEntry?.opId);
    expect(third.outboxEntry?.opId).not.toBe(second.outboxEntry?.opId);

    const outbox = await storage.listOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.opId).toBe(third.outboxEntry?.opId);
    expect(outbox[0]?.clientRev).toBe(3);
    expect((outbox[0]?.record as SyncNodeRecord | undefined)?.x).toBe(50);
  });

  it("never enqueues local_only or local_cli provider_profiles and strips plaintext secret fields", async () => {
    const storage = new MemoryStorage({ clientId: "client-a", now: () => 1_000 });

    const localOnly = await storage.putEntity(
      "provider_profiles",
      makeProfileInput("p-local-only", { sync_scope: "local_only" }),
    );
    expect(localOnly.outboxEntry).toBeNull();

    const localCli = await storage.putEntity(
      "provider_profiles",
      makeProfileInput("p-local-cli", { adapter_kind: "local_cli", sync_scope: "cloud" }),
    );
    expect(localCli.outboxEntry).toBeNull();

    const withPlaintextSecrets = await storage.putEntity(
      "provider_profiles",
      makeProfileInput("p-cloud", {
        apiKey: "sk-must-be-stripped",
        secret: "raw-secret",
        config_json: JSON.stringify({ temperature: 0.7, token: "leaked-token", api_key: "sk-2" }),
      }),
    );

    expect(withPlaintextSecrets.outboxEntry).not.toBeNull();
    const storedProfile = await storage.getEntity("provider_profiles", "p-cloud");
    expect(storedProfile).not.toBeNull();
    expect(JSON.stringify(storedProfile)).not.toContain("sk-must-be-stripped");
    expect(JSON.stringify(storedProfile)).not.toContain("raw-secret");
    expect(JSON.stringify(storedProfile)).not.toContain("leaked-token");
    expect(JSON.stringify(withPlaintextSecrets.outboxEntry)).not.toContain("sk-must-be-stripped");
    expect(JSON.parse(storedProfile?.config_json ?? "{}")).toEqual({ temperature: 0.7 });

    // Only p-cloud entered outbox; local_only & local_cli stayed strictly local
    const outbox = await storage.listOutbox();
    expect(outbox.map((e) => e.id)).toEqual(["p-cloud"]);

    // Reject plaintext stuffed into encrypted_secret (fail-closed)
    await expect(
      storage.putEntity(
        "provider_profiles",
        makeProfileInput("p-bad-enc", { encrypted_secret: "sk-not-encrypted" }),
      ),
    ).rejects.toBeInstanceOf(StorageSecurityError);

    // Valid encrypted_secret envelope is accepted into outbox
    const encryptedEnvelope = await encryptSecret("sk-valid-key", "owner-passphrase");
    const withEncrypted = await storage.putEntity(
      "provider_profiles",
      makeProfileInput("p-enc", { encrypted_secret: encryptedEnvelope }),
    );
    expect(withEncrypted.outboxEntry).not.toBeNull();
  });

  it("supports skipOutbox writes and keeps local_secrets isolated from outbox", async () => {
    const storage = new MemoryStorage({ clientId: "client-a", now: () => 2_000 });

    const checkpoint = await storage.putEntity("nodes", makeNodeInput("n-stream"), {
      skipOutbox: true,
    });
    expect(checkpoint.outboxEntry).toBeNull();
    expect(await storage.getEntity("nodes", "n-stream")).not.toBeNull();
    expect(await storage.countOutbox()).toBe(0);

    await storage.setLocalSecret("p-cloud", "sk-local-only-key");
    expect(await storage.getLocalSecret("p-cloud")).toBe("sk-local-only-key");
    expect(await storage.countOutbox()).toBe(0);
  });

  it("creates expected schema stores and indexes in IndexedDBStorage onupgradeneeded", async () => {
    const createdStores = new Map<string, { keyPath: string; indexes: string[] }>();

    const fakeFactory = {
      open: (_name: string, _version: number) => {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          const fakeDb = {
            objectStoreNames: {
              contains: (storeName: string) => createdStores.has(storeName),
            },
            createObjectStore: (storeName: string, opts: { keyPath: string }) => {
              const info = { keyPath: opts.keyPath, indexes: [] as string[] };
              createdStores.set(storeName, info);
              return {
                createIndex: (idxName: string) => {
                  info.indexes.push(idxName);
                },
              };
            },
            transaction: () => {
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  get: () => {
                    const r: Record<string, unknown> = { result: undefined };
                    queueMicrotask(() => (r.onsuccess as (() => void) | undefined)?.());
                    return r;
                  },
                  put: () => {
                    setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 0);
                  },
                }),
              };
              return tx;
            },
            close: () => {},
          };
          req.result = fakeDb;
          (req.onupgradeneeded as (() => void) | undefined)?.();
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const idb = new IndexedDBStorage({ indexedDB: fakeFactory, clientId: "idb-client" });
    const meta = await idb.getSyncMeta();
    expect(meta.clientId).toBe("idb-client");
    expect(Array.from(createdStores.keys()).sort()).toEqual([
      "chat_messages",
      "edges",
      "local_outbox",
      "local_secrets",
      "nodes",
      "provider_profiles",
      "sync_meta",
      "user_settings",
      "vault_keys",
      "workspace_links",
      "workspaces",
    ]);
    expect(createdStores.get("nodes")?.indexes).toContain("by_workspace");
    expect(createdStores.get("edges")?.indexes).toContain("by_workspace");
    expect(createdStores.get("chat_messages")?.indexes).toContain("by_workspace");
    expect(createdStores.get("local_outbox")?.indexes).toContain("by_enqueued_at");
    await idb.close();
  });

  it("410 Gone snapshot rebuild preserves local_only & local_cli profiles, overlays winning local_outbox edits, and prunes losing outbox entries (MemoryStorage & IndexedDBStorage)", async () => {
    const buildFakeIdbFactory = (): { factory: IDBFactory; txCounts: Record<string, number> } => {
      const storeMaps = new Map<string, Map<string, unknown>>();
      const txCounts: Record<string, number> = {};

      const makeReq = <T>(result: T) => {
        const req: Record<string, unknown> = { result };
        queueMicrotask(() => (req.onsuccess as (() => void) | undefined)?.());
        return req as unknown as IDBRequest<T>;
      };

      const factory = {
        open: () => {
          const openReq: Record<string, unknown> = {};
          queueMicrotask(() => {
            const db = {
              objectStoreNames: {
                contains: (name: string) => storeMaps.has(name),
              },
              createObjectStore: (name: string) => {
                if (!storeMaps.has(name)) {
                  storeMaps.set(name, new Map());
                }
                return { createIndex: () => {} };
              },
              transaction: (storeNames: string[], mode: string) => {
                const txKey = `${mode}:${[...storeNames].sort().join(",")}`;
                txCounts[txKey] = (txCounts[txKey] ?? 0) + 1;
                const tx: Record<string, unknown> = {};
                let pendingOps = 0;
                const scheduleComplete = () => {
                  if (pendingOps === 0) {
                    setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 0);
                  }
                };
                const wrapReq = <T>(result: T) => {
                  pendingOps += 1;
                  const req: Record<string, unknown> = { result };
                  queueMicrotask(() => {
                    (req.onsuccess as (() => void) | undefined)?.();
                    pendingOps -= 1;
                    scheduleComplete();
                  });
                  return req as unknown as IDBRequest<T>;
                };
                tx.abort = () => {};
                tx.objectStore = (name: string) => {
                  let map = storeMaps.get(name);
                  if (!map) {
                    map = new Map();
                    storeMaps.set(name, map);
                  }
                  const keyField =
                    name === "local_secrets"
                      ? "profileId"
                      : name === "local_outbox" || name === "sync_meta"
                        ? "key"
                        : "id";
                  return {
                    indexNames: { contains: () => false },
                    get: (k: string) => wrapReq(map?.get(k)),
                    getAll: () => wrapReq(Array.from(map?.values() ?? [])),
                    count: () => wrapReq(map?.size ?? 0),
                    clear: () => {
                      map?.clear();
                      scheduleComplete();
                    },
                    put: (val: Record<string, unknown>) => {
                      map?.set(String(val[keyField]), structuredClone(val));
                      scheduleComplete();
                      return makeReq(val[keyField]);
                    },
                    delete: (k: string) => {
                      map?.delete(k);
                      scheduleComplete();
                      return makeReq(undefined);
                    },
                  };
                };
                return tx;
              },
              close: () => {},
            };
            openReq.result = db;
            (openReq.onupgradeneeded as (() => void) | undefined)?.();
            (openReq.onsuccess as (() => void) | undefined)?.();
          });
          return openReq as unknown as IDBOpenDBRequest;
        },
      } as unknown as IDBFactory;

      return { factory, txCounts };
    };

    const runScenario = async (storage: MemoryStorage | IndexedDBStorage) => {
      // Seed local_only and local_cli profiles (must NEVER be wiped on 410 snapshot rebuild)
      await storage.putEntity(
        "provider_profiles",
        makeProfileInput("p-local-cli", { adapter_kind: "local_cli", sync_scope: "local_only" }),
        { now: 1_000 },
      );
      await storage.putEntity(
        "provider_profiles",
        makeProfileInput("p-local-only", {
          adapter_kind: "openai_compat",
          sync_scope: "local_only",
        }),
        { now: 1_000 },
      );

      // Pending offline edits in local_outbox:
      // 1) n-offline-new: absent from snapshot -> must be overlaid & kept in outbox
      await storage.putEntity("nodes", makeNodeInput("n-offline-new", { content: "offline-new" }), {
        now: 5_000,
      });
      // 2) n-offline-wins: newer than snapshot (10_000 > 4_000) -> must be overlaid & kept in outbox
      await storage.putEntity(
        "nodes",
        makeNodeInput("n-offline-wins", { content: "local-newer" }),
        { now: 10_000 },
      );
      // 3) n-snapshot-wins: older than snapshot (2_000 < 20_000) -> snapshot wins & outbox pruned
      await storage.putEntity(
        "nodes",
        makeNodeInput("n-snapshot-wins", { content: "local-stale" }),
        { now: 2_000 },
      );
      // 4) n-snapshot-tombstone: non-deleted local edit vs snapshot tombstone -> tombstone wins & outbox pruned
      await storage.putEntity(
        "nodes",
        makeNodeInput("n-snapshot-tombstone", { content: "local-resurrect" }),
        { now: 50_000 },
      );

      await storage.replaceAllSyncedEntities(
        {
          ...emptyChanges(),
          nodes: [
            {
              ...makeNodeInput("n-offline-wins", { content: "snapshot-older" }),
              created_at: 1_000,
              updated_at: 4_000,
              deleted_at: null,
              client_rev: 1,
              client_id: "server",
              seq: 10,
            },
            {
              ...makeNodeInput("n-snapshot-wins", { content: "snapshot-newer" }),
              created_at: 1_000,
              updated_at: 20_000,
              deleted_at: null,
              client_rev: 3,
              client_id: "server",
              seq: 11,
            },
            {
              ...makeNodeInput("n-snapshot-tombstone", { content: "deleted" }),
              created_at: 1_000,
              updated_at: 3_000,
              deleted_at: 3_000,
              client_rev: 2,
              client_id: "server",
              seq: 12,
            },
          ],
          provider_profiles: [
            makeProfileInput("p-cloud-snap", { sync_scope: "cloud", updated_at: 5_000, seq: 13 }),
          ],
        },
        { headSeq: 13, syncedAt: 99_000 },
      );

      // Local profiles survived!
      expect((await storage.getEntity("provider_profiles", "p-local-cli"))?.adapter_kind).toBe(
        "local_cli",
      );
      expect((await storage.getEntity("provider_profiles", "p-local-only"))?.sync_scope).toBe(
        "local_only",
      );
      expect((await storage.getEntity("provider_profiles", "p-cloud-snap"))?.sync_scope).toBe(
        "cloud",
      );

      // Winning outbox entries overlaid, losing outbox entries pruned
      expect((await storage.getEntity("nodes", "n-offline-new"))?.content).toBe("offline-new");
      expect((await storage.getEntity("nodes", "n-offline-wins"))?.content).toBe("local-newer");
      expect((await storage.getEntity("nodes", "n-snapshot-wins"))?.content).toBe("snapshot-newer");
      expect((await storage.getEntity("nodes", "n-snapshot-tombstone"))?.deleted_at).toBe(3_000);

      const remainingOutboxIds = (await storage.listOutbox()).map((e) => e.id).sort();
      expect(remainingOutboxIds).toEqual(["n-offline-new", "n-offline-wins"]);
    };

    const mem = new MemoryStorage({ clientId: "client-mem" });
    await runScenario(mem);

    const { factory, txCounts } = buildFakeIdbFactory();
    const idb = new IndexedDBStorage({ indexedDB: factory, clientId: "client-idb" });
    await runScenario(idb);

    // Also verify IndexedDBStorage.deleteEntity runs in a single atomic readwrite transaction
    const readCountBeforeDelete = Object.entries(txCounts)
      .filter(([k]) => k.startsWith("readonly:"))
      .reduce((acc, [, v]) => acc + v, 0);
    const delResult = await idb.deleteEntity("nodes", "n-offline-new", { now: 12_000 });
    expect(delResult?.record.deleted_at).not.toBeNull();
    const readCountAfterDelete = Object.entries(txCounts)
      .filter(([k]) => k.startsWith("readonly:"))
      .reduce((acc, [, v]) => acc + v, 0);
    expect(readCountAfterDelete).toBe(readCountBeforeDelete);
    await idb.close();
  });

  it("prevents permanent split-brain when stale offline local delete is rejected by newer active server edit in applyConflictRecord", async () => {
    const storage = new MemoryStorage({ clientId: "client-a" });
    await storage.putEntity("nodes", makeNodeInput("n-split", { content: "initial" }), {
      now: 1_000,
      skipOutbox: true,
    });
    const deleted = await storage.deleteEntity("nodes", "n-split", { now: 10_000 });
    expect(deleted?.record.deleted_at).toBe(10_000);
    expect(deleted?.outboxEntry).not.toBeNull();

    const newerActiveServerRecord: SyncNodeRecord = {
      ...makeNodeInput("n-split", { content: "newer-active-remote-edit" }),
      created_at: 1_000,
      updated_at: 50_000,
      deleted_at: null,
      client_rev: 5,
      client_id: "client-b",
      seq: 20,
    };

    await storage.applyConflictRecord(
      {
        opId: deleted?.outboxEntry?.opId ?? "",
        entity: "nodes",
        serverRecord: newerActiveServerRecord,
      },
      deleted?.outboxEntry ?? undefined,
    );

    const converged = await storage.getEntity("nodes", "n-split");
    expect(converged?.deleted_at).toBeNull();
    expect(converged?.content).toBe("newer-active-remote-edit");
    expect(await storage.countOutbox()).toBe(0);

    // Tombstone that already won on server (not in outbox) MUST STILL resist resurrection
    await storage.applyRemoteChanges({
      nodes: [
        {
          ...makeNodeInput("n-server-del", { content: "gone" }),
          created_at: 1_000,
          updated_at: 2_000,
          deleted_at: 2_000,
          client_rev: 2,
          client_id: "server",
          seq: 21,
        },
      ],
    });
    await storage.applyConflictRecord({
      opId: "op-unrelated",
      entity: "nodes",
      serverRecord: {
        ...makeNodeInput("n-server-del", { content: "stale-active" }),
        created_at: 1_000,
        updated_at: 99_000,
        deleted_at: null,
        client_rev: 99,
        client_id: "client-z",
        seq: 22,
      },
    });
    expect((await storage.getEntity("nodes", "n-server-del"))?.deleted_at).toBe(2_000);
  });

  it("refuses resurrection when a lagging non-deleted putEntity runs after local deleteEntity", async () => {
    const storage = new MemoryStorage({ clientId: "client-a" });
    await storage.putEntity("nodes", makeNodeInput("n-del", { content: "v1" }), { now: 1_000 });
    const deleted = await storage.deleteEntity("nodes", "n-del", { now: 5_000 });
    expect(deleted?.record.deleted_at).toBe(5_000);
    const deleteOpId = deleted?.outboxEntry?.opId;

    // Lagging debounced non-deleted write arrives later
    const lagging = await storage.putEntity(
      "nodes",
      makeNodeInput("n-del", { content: "stale-debounced-edit", deleted_at: null }),
      { now: 6_000 },
    );

    expect(lagging.record.deleted_at).toBe(5_000);
    expect(lagging.record.content).toBe("v1");
    expect(lagging.outboxEntry).toBeNull();

    const stored = await storage.getEntity("nodes", "n-del");
    expect(stored?.deleted_at).toBe(5_000);
    const outbox = await storage.listOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.opId).toBe(deleteOpId);
    expect(outbox[0]?.deletedAt).toBe(5_000);
  });
});

describe("SyncEngine state machine", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("preserves newer local mutations written to the same entity while Push is in flight", async () => {
    let clock = 10_000;
    const storage = new MemoryStorage({ clientId: "client-a", now: () => (clock += 10) });

    const pushedBatches: SyncPushRequest[] = [];
    let releaseFirstPush!: () => void;
    let firstPushStarted!: () => void;
    const firstPushStartedPromise = new Promise<void>((resolve) => {
      firstPushStarted = resolve;
    });
    const firstPushGate = new Promise<void>((resolve) => {
      releaseFirstPush = resolve;
    });

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/sync/push")) {
        const body = JSON.parse(String(init?.body)) as SyncPushRequest;
        pushedBatches.push(body);
        if (pushedBatches.length === 1) {
          firstPushStarted();
          await firstPushGate;
          const res: SyncPushResponse = {
            serverSeq: 1,
            accepted: body.ops.map((op) => ({ opId: op.opId, seq: 1 })),
            conflicts: [],
          };
          return jsonResponse(res, 200);
        }
        const res: SyncPushResponse = {
          serverSeq: 2,
          accepted: body.ops.map((op) => ({ opId: op.opId, seq: 2 })),
          conflicts: [],
        };
        return jsonResponse(res, 200);
      }

      const pullRes: SyncPullResponse = {
        headSeq: 2,
        nextCursor: 2,
        hasMore: false,
        changes: emptyChanges(),
      };
      return jsonResponse(pullRes, 200);
    };

    const engine = new SyncEngine({
      storage,
      fetchImpl: fetchMock,
      debounceMs: 500,
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    await engine.start();

    const v1 = await storage.putEntity("nodes", makeNodeInput("n-1", { content: "v1" }));
    const flushPromise = engine.flushNow();

    // Wait until Push #1 is in flight with v1's opId
    await firstPushStartedPromise;
    expect(pushedBatches).toHaveLength(1);
    expect(pushedBatches[0]?.ops[0]?.opId).toBe(v1.outboxEntry?.opId);

    // Mutate the SAME node locally while Push #1 is still in flight
    const v2 = await storage.putEntity("nodes", makeNodeInput("n-1", { content: "v2-in-flight" }));
    expect(v2.outboxEntry?.opId).not.toBe(v1.outboxEntry?.opId);

    // Let Push #1 finish acknowledging v1 — v2 must NOT be deleted and must be pushed in Push #2!
    releaseFirstPush();
    await flushPromise;

    expect(pushedBatches).toHaveLength(2);
    expect(pushedBatches[1]?.ops[0]?.opId).toBe(v2.outboxEntry?.opId);
    expect(pushedBatches[1]?.ops[0]?.record?.content).toBe("v2-in-flight");
    expect(await storage.countOutbox()).toBe(0);
    expect((await storage.getEntity("nodes", "n-1"))?.content).toBe("v2-in-flight");

    engine.stop();
  });

  it("applies server conflicts authoritatively and enforces tombstone non-resurrection", async () => {
    const storage = new MemoryStorage({ clientId: "client-a", now: () => 20_000 });
    await storage.putEntity("nodes", makeNodeInput("n-conflict", { content: "local-stale" }));
    await storage.putEntity("nodes", makeNodeInput("n-tombstone", { content: "local-alive" }));

    const serverWinner: SyncNodeRecord = {
      ...makeNodeInput("n-conflict", { content: "server-winner" }),
      created_at: 10_000,
      updated_at: 30_000,
      deleted_at: null,
      client_rev: 5,
      client_id: "client-b",
      seq: 10,
    };
    const serverDeleted: SyncNodeRecord = {
      ...makeNodeInput("n-tombstone", { content: "deleted-on-server" }),
      created_at: 10_000,
      updated_at: 15_000,
      deleted_at: 15_000,
      client_rev: 2,
      client_id: "client-b",
      seq: 11,
    };

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/sync/push")) {
        const body = JSON.parse(String(init?.body)) as SyncPushRequest;
        const conflicts = body.ops.map((op) => ({
          opId: op.opId,
          entity: op.entity,
          serverRecord: op.id === "n-conflict" ? serverWinner : serverDeleted,
        }));
        return jsonResponse({ serverSeq: 11, accepted: [], conflicts } satisfies SyncPushResponse);
      }
      // Pull returns an older non-deleted record for n-tombstone — must NOT resurrect!
      const staleAlive: SyncNodeRecord = {
        ...serverDeleted,
        deleted_at: null,
        updated_at: 99_999,
        client_rev: 99,
        seq: 12,
      };
      return jsonResponse({
        headSeq: 12,
        nextCursor: 12,
        hasMore: false,
        changes: { ...emptyChanges(), nodes: [staleAlive] },
      } satisfies SyncPullResponse);
    };

    const engine = new SyncEngine({
      storage,
      fetchImpl: fetchMock,
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    await engine.start();
    await engine.flushNow();

    expect((await storage.getEntity("nodes", "n-conflict"))?.content).toBe("server-winner");
    const tombstoned = await storage.getEntity("nodes", "n-tombstone");
    expect(tombstoned?.deleted_at).toBe(15_000);
    expect(await storage.countOutbox()).toBe(0);

    engine.stop();
  });

  it("pages through multi-page Pull (hasMore: true -> false) advancing cursor", async () => {
    const storage = new MemoryStorage({ clientId: "client-a" });
    const pullCursors: number[] = [];

    const fetchMock: typeof fetch = async (input) => {
      const url = new URL(String(input), "https://sync.local");
      const cursor = Number(url.searchParams.get("cursor") ?? "0");
      pullCursors.push(cursor);

      if (cursor === 0) {
        return jsonResponse({
          headSeq: 3,
          nextCursor: 2,
          hasMore: true,
          changes: {
            ...emptyChanges(),
            nodes: [
              {
                ...makeNodeInput("n-1"),
                created_at: 1,
                updated_at: 1,
                deleted_at: null,
                client_rev: 1,
                client_id: "remote",
                seq: 1,
              },
              {
                ...makeNodeInput("n-2"),
                created_at: 2,
                updated_at: 2,
                deleted_at: null,
                client_rev: 1,
                client_id: "remote",
                seq: 2,
              },
            ],
          },
        } satisfies SyncPullResponse);
      }

      return jsonResponse({
        headSeq: 3,
        nextCursor: 3,
        hasMore: false,
        changes: {
          ...emptyChanges(),
          nodes: [
            {
              ...makeNodeInput("n-3"),
              created_at: 3,
              updated_at: 3,
              deleted_at: null,
              client_rev: 1,
              client_id: "remote",
              seq: 3,
            },
          ],
        },
      } satisfies SyncPullResponse);
    };

    const engine = new SyncEngine({
      storage,
      fetchImpl: fetchMock,
      pullLimit: 2,
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    await engine.start();
    await engine.syncNow();

    expect(pullCursors).toEqual([0, 2]);
    expect((await storage.getSyncMeta()).cursor).toBe(3);
    const nodes = await storage.listEntities("nodes");
    expect(nodes.map((n) => n.id)).toEqual(["n-1", "n-2", "n-3"]);
    expect(engine.getState()).toBe("idle");

    engine.stop();
  });

  it("handles 410 Gone by transitioning to full_resync via /api/sync/snapshot and preserving local_secrets", async () => {
    const storage = new MemoryStorage({ clientId: "client-a" });
    await storage.putEntity("nodes", makeNodeInput("n-obsolete"), { skipOutbox: true });
    await storage.setLocalSecret("p-1", "sk-preserved-secret");

    const states: SyncEngineState[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/api/sync/pull")) {
        return jsonResponse({ resetRequired: true, headSeq: 42 }, 410);
      }
      if (url.endsWith("/api/sync/snapshot")) {
        return jsonResponse({
          headSeq: 42,
          changes: {
            ...emptyChanges(),
            nodes: [
              {
                ...makeNodeInput("n-fresh", { title: "Fresh from Snapshot" }),
                created_at: 500,
                updated_at: 500,
                deleted_at: null,
                client_rev: 1,
                client_id: "server",
                seq: 42,
              },
            ],
          },
        } satisfies SyncSnapshotResponse);
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const engine = new SyncEngine({
      storage,
      fetchImpl: fetchMock,
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    engine.subscribe((event) => {
      if (event.type === "state_changed") {
        states.push(event.nextState);
      }
    });

    await engine.start();
    await engine.syncNow();

    expect(states).toContain("full_resync");
    expect(engine.getState()).toBe("idle");
    expect((await storage.getSyncMeta()).cursor).toBe(42);
    expect(await storage.getEntity("nodes", "n-obsolete")).toBeNull();
    expect((await storage.getEntity("nodes", "n-fresh"))?.title).toBe("Fresh from Snapshot");
    expect(await storage.getLocalSecret("p-1")).toBe("sk-preserved-secret");

    engine.stop();
  });

  it("pauses retries on HTTP 401 auth_required and recovers on resumeAfterAuth()", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage({ clientId: "client-a" });
    let authenticated = false;
    let requestCount = 0;

    const fetchMock: typeof fetch = async (input) => {
      requestCount += 1;
      if (!authenticated) {
        return jsonResponse({ error: "Unauthorized" }, 401);
      }
      const url = String(input);
      if (url.includes("/api/sync/pull")) {
        return jsonResponse({
          headSeq: 5,
          nextCursor: 5,
          hasMore: false,
          changes: emptyChanges(),
        } satisfies SyncPullResponse);
      }
      return jsonResponse({
        serverSeq: 5,
        accepted: [],
        conflicts: [],
      } satisfies SyncPushResponse);
    };

    const engine = new SyncEngine({
      storage,
      fetchImpl: fetchMock,
      debounceMs: 500,
      pollIntervalMs: 30_000,
      windowTarget: null,
      documentTarget: null,
    });
    await engine.start();
    await engine.syncNow();

    expect(engine.getState()).toBe("auth_required");
    const countAtAuthRequired = requestCount;

    // Local mutations and poll timers must NOT fire retries while in auth_required
    await engine.putEntity("nodes", makeNodeInput("n-waiting"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(requestCount).toBe(countAtAuthRequired);
    expect(engine.getState()).toBe("auth_required");

    // Re-authenticate and explicitly resume
    authenticated = true;
    await engine.resumeAfterAuth();

    expect(engine.getState()).toBe("idle");
    expect((await storage.getSyncMeta()).cursor).toBe(5);
    expect(requestCount).toBeGreaterThan(countAtAuthRequired);

    engine.stop();
  });

  it("strictly executes Pull first, then Push on offline -> online recovery", async () => {
    const storage = new MemoryStorage({ clientId: "client-a" });
    let online = false;
    const windowTarget = new MockEventTarget();
    const callOrder: string[] = [];

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/api/sync/pull")) {
        callOrder.push("pull");
        return jsonResponse({
          headSeq: 1,
          nextCursor: 1,
          hasMore: false,
          changes: emptyChanges(),
        } satisfies SyncPullResponse);
      }
      if (url.endsWith("/api/sync/push")) {
        callOrder.push("push");
        const body = JSON.parse(String(init?.body)) as SyncPushRequest;
        return jsonResponse({
          serverSeq: 1,
          accepted: body.ops.map((op) => ({ opId: op.opId, seq: 1 })),
          conflicts: [],
        } satisfies SyncPushResponse);
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const engine = new SyncEngine({
      storage,
      fetchImpl: fetchMock,
      isOnline: () => online,
      windowTarget,
      documentTarget: null,
      pollIntervalMs: 0,
    });
    await engine.start();
    expect(engine.getState()).toBe("offline");

    // Make an offline local mutation
    await engine.putEntity("nodes", makeNodeInput("n-offline-edit"));
    expect(callOrder).toEqual([]);

    // Come back online
    online = true;
    await engine.handleOnline();

    expect(callOrder).toEqual(["pull", "push"]);
    expect(engine.getState()).toBe("idle");
    expect(await storage.countOutbox()).toBe(0);

    engine.stop();
  });

  it("uses exponential backoff (1s -> 2s -> 4s -> 8s -> 16s -> 30s) and stop() leaves zero leaked timers or listeners", async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage({ clientId: "client-a" });
    const windowTarget = new MockEventTarget();
    const documentTarget = new MockEventTarget();

    const scheduledDelays: number[] = [];
    const activeTimeouts = new Set<ReturnType<typeof setTimeout>>();
    const activeIntervals = new Set<ReturnType<typeof setInterval>>();

    const timers = {
      setTimeout: (cb: () => void, ms: number) => {
        scheduledDelays.push(ms);
        const h = globalThis.setTimeout(() => {
          activeTimeouts.delete(h);
          cb();
        }, ms);
        activeTimeouts.add(h);
        return h;
      },
      clearTimeout: (h: ReturnType<typeof setTimeout>) => {
        activeTimeouts.delete(h);
        globalThis.clearTimeout(h);
      },
      setInterval: (cb: () => void, ms: number) => {
        const h = globalThis.setInterval(cb, ms);
        activeIntervals.add(h);
        return h;
      },
      clearInterval: (h: ReturnType<typeof setInterval>) => {
        activeIntervals.delete(h);
        globalThis.clearInterval(h);
      },
    };

    const fetchMock: typeof fetch = async () => jsonResponse({ error: "Service Unavailable" }, 503);

    const engine = new SyncEngine({
      storage,
      fetchImpl: fetchMock,
      backoffBaseMs: 1_000,
      backoffMaxMs: 30_000,
      pollIntervalMs: 30_000,
      windowTarget,
      documentTarget,
      timers,
    });
    await engine.start();
    expect(windowTarget.totalListenerCount()).toBe(3); // online, offline, focus
    expect(documentTarget.totalListenerCount()).toBe(1); // visibilitychange
    expect(activeIntervals.size).toBe(1);

    // Trigger initial failure -> schedules 1s backoff
    await engine.syncNow();
    expect(engine.getState()).toBe("backoff");

    // Advance through 6 consecutive backoff retries: 1s, 2s, 4s, 8s, 16s, 30s
    await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(8_000);
    await vi.advanceTimersByTimeAsync(16_000);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(scheduledDelays.slice(0, 7)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);

    // stop() must cleanly remove every timer and every listener
    engine.stop();
    expect(activeTimeouts.size).toBe(0);
    expect(activeIntervals.size).toBe(0);
    expect(windowTarget.totalListenerCount()).toBe(0);
    expect(documentTarget.totalListenerCount()).toBe(0);
  });

  it("never gets stuck in offline when handleOffline() is followed immediately by handleOnline() during an in-flight fetch", async () => {
    const storage = new MemoryStorage({ clientId: "client-flap" });
    await storage.putEntity("nodes", makeNodeInput("n-flap", { content: "pending" }));

    let online = true;
    let firstFetchStarted!: () => void;
    const firstFetchStartedPromise = new Promise<void>((resolve) => {
      firstFetchStarted = resolve;
    });
    const callOrder: string[] = [];
    let attempt = 0;

    const fetchMock: typeof fetch = async (input, init) => {
      const url = String(input);
      attempt += 1;
      if (attempt === 1) {
        firstFetchStarted();
        // Wait for abort signal to reject asynchronously like real fetch
        return await new Promise<Response>((_resolve, reject) => {
          const onAbort = () => {
            queueMicrotask(() => reject(new DOMException("Aborted", "AbortError")));
          };
          if (init?.signal?.aborted) {
            onAbort();
          } else {
            init?.signal?.addEventListener("abort", onAbort, { once: true });
          }
        });
      }
      if (url.includes("/api/sync/pull")) {
        callOrder.push("pull");
        return jsonResponse({
          headSeq: 1,
          nextCursor: 1,
          hasMore: false,
          changes: emptyChanges(),
        } satisfies SyncPullResponse);
      }
      if (url.endsWith("/api/sync/push")) {
        callOrder.push("push");
        const body = JSON.parse(String(init?.body)) as SyncPushRequest;
        return jsonResponse({
          serverSeq: 1,
          accepted: body.ops.map((op) => ({ opId: op.opId, seq: 1 })),
          conflicts: [],
        } satisfies SyncPushResponse);
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const engine = new SyncEngine({
      storage,
      fetchImpl: fetchMock,
      isOnline: () => online,
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    await engine.start();

    const firstCycle = engine.syncNow();
    await firstFetchStartedPromise;

    // Rapid offline -> online flap BEFORE aborted fetch finishes unwinding
    online = false;
    engine.handleOffline();
    expect(engine.getState()).toBe("offline");

    online = true;
    const onlineRecovery = engine.handleOnline();
    await Promise.all([firstCycle, onlineRecovery]);

    expect(engine.getState()).toBe("idle");
    expect(callOrder).toEqual(["pull", "push"]);
    expect(await storage.countOutbox()).toBe(0);
    engine.stop();
  });

  it("leaves zero listeners and zero 30s timers when stop() is called mid-start() before internal await resolves", async () => {
    const storage = new MemoryStorage({ clientId: "client-race" });
    let releaseMeta!: () => void;
    const metaGate = new Promise<void>((resolve) => {
      releaseMeta = resolve;
    });
    const origGetMeta = storage.getSyncMeta.bind(storage);
    storage.getSyncMeta = async () => {
      await metaGate;
      return origGetMeta();
    };

    const windowTarget = new MockEventTarget();
    const documentTarget = new MockEventTarget();
    const activeIntervals = new Set<ReturnType<typeof setInterval>>();
    const timers = {
      setTimeout: (cb: () => void, ms: number) => globalThis.setTimeout(cb, ms),
      clearTimeout: (h: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(h),
      setInterval: (cb: () => void, ms: number) => {
        const h = globalThis.setInterval(cb, ms);
        activeIntervals.add(h);
        return h;
      },
      clearInterval: (h: ReturnType<typeof setInterval>) => {
        activeIntervals.delete(h);
        globalThis.clearInterval(h);
      },
    };

    const engine = new SyncEngine({
      storage,
      pollIntervalMs: 30_000,
      windowTarget,
      documentTarget,
      timers,
    });

    const startPromise = engine.start();
    engine.stop();
    releaseMeta();
    await startPromise;

    expect(windowTarget.totalListenerCount()).toBe(0);
    expect(documentTarget.totalListenerCount()).toBe(0);
    expect(activeIntervals.size).toBe(0);
  });

  it("preserves non-null nextRetryAt during backoff, quarantines poison-pill 4xx ops without blocking outbox, executes pull_then_push on offline flushNow(), and respects 500ms debounce after periodic pull", async () => {
    vi.useFakeTimers();

    // 1. nextRetryAt is non-null during backoff
    const backoffStorage = new MemoryStorage({ clientId: "client-backoff-ts" });
    const backoffEngine = new SyncEngine({
      storage: backoffStorage,
      fetchImpl: async () => jsonResponse({ error: "Server error" }, 503),
      backoffBaseMs: 1_000,
      now: () => 50_000,
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    await backoffEngine.start();
    await backoffEngine.syncNow();
    expect(backoffEngine.getState()).toBe("backoff");
    expect(backoffEngine.getSnapshot().nextRetryAt).toBe(51_000);
    backoffEngine.stop();

    // 2. Poison-pill 4xx (HTTP 422) quarantine unblocks remaining healthy outbox entries
    const poisonStorage = new MemoryStorage({ clientId: "client-poison" });
    await poisonStorage.putEntity("nodes", makeNodeInput("n-poison", { content: "bad" }), {
      now: 1_000,
    });
    await poisonStorage.putEntity("nodes", makeNodeInput("n-good", { content: "good" }), {
      now: 2_000,
    });

    const acceptedIds: string[] = [];
    const poisonErrors: string[] = [];
    const poisonEngine = new SyncEngine({
      storage: poisonStorage,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/api/sync/push")) {
          const body = JSON.parse(String(init?.body)) as SyncPushRequest;
          if (body.ops.some((op) => op.id === "n-poison")) {
            return jsonResponse({ error: "Unprocessable op" }, 422);
          }
          for (const op of body.ops) {
            acceptedIds.push(op.id);
          }
          return jsonResponse({
            serverSeq: 1,
            accepted: body.ops.map((op) => ({ opId: op.opId, seq: 1 })),
            conflicts: [],
          } satisfies SyncPushResponse);
        }
        return jsonResponse({
          headSeq: 1,
          nextCursor: 1,
          hasMore: false,
          changes: emptyChanges(),
        } satisfies SyncPullResponse);
      },
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    poisonEngine.subscribe((ev) => {
      if (ev.type === "error") {
        poisonErrors.push(ev.message);
      }
    });
    await poisonEngine.start();
    await poisonEngine.flushNow();

    expect(acceptedIds).toEqual(["n-good"]);
    expect(await poisonStorage.countOutbox()).toBe(0);
    expect(poisonEngine.getState()).toBe("idle");
    expect(poisonErrors.some((m) => m.includes("Quarantined") && m.includes("422"))).toBe(true);
    poisonEngine.stop();

    // 3. flushNow() recovering from offline executes pull_then_push (pull first, then push)
    const recoverStorage = new MemoryStorage({ clientId: "client-recover" });
    let isOnline = false;
    const recoverOrder: string[] = [];
    const recoverEngine = new SyncEngine({
      storage: recoverStorage,
      isOnline: () => isOnline,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("/api/sync/pull")) {
          recoverOrder.push("pull");
          return jsonResponse({
            headSeq: 1,
            nextCursor: 1,
            hasMore: false,
            changes: emptyChanges(),
          } satisfies SyncPullResponse);
        }
        recoverOrder.push("push");
        const body = JSON.parse(String(init?.body)) as SyncPushRequest;
        return jsonResponse({
          serverSeq: 1,
          accepted: body.ops.map((op) => ({ opId: op.opId, seq: 1 })),
          conflicts: [],
        } satisfies SyncPushResponse);
      },
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    await recoverEngine.start();
    expect(recoverEngine.getState()).toBe("offline");
    await recoverEngine.putEntity("nodes", makeNodeInput("n-off"));
    isOnline = true;
    await recoverEngine.flushNow();
    expect(recoverOrder).toEqual(["pull", "push"]);
    expect(recoverEngine.getState()).toBe("idle");
    recoverEngine.stop();

    // 4. Periodic pull respects the 500ms push debounce rather than bypassing it
    const debounceStorage = new MemoryStorage({ clientId: "client-debounce" });
    const windowTarget = new MockEventTarget();
    const opsLog: string[] = [];
    const debounceEngine = new SyncEngine({
      storage: debounceStorage,
      debounceMs: 500,
      pollIntervalMs: 0,
      windowTarget,
      documentTarget: null,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("/api/sync/pull")) {
          opsLog.push("pull");
          return jsonResponse({
            headSeq: 0,
            nextCursor: 0,
            hasMore: false,
            changes: emptyChanges(),
          } satisfies SyncPullResponse);
        }
        opsLog.push("push");
        const body = JSON.parse(String(init?.body)) as SyncPushRequest;
        return jsonResponse({
          serverSeq: 1,
          accepted: body.ops.map((op) => ({ opId: op.opId, seq: 1 })),
          conflicts: [],
        } satisfies SyncPushResponse);
      },
    });
    await debounceEngine.start();
    // Write a mutation -> schedules 500ms debounced push
    await debounceEngine.putEntity("nodes", makeNodeInput("n-deb"));
    // Trigger focus (periodic pull) after 100ms -> should pull ONLY and NOT bypass 500ms push debounce!
    await vi.advanceTimersByTimeAsync(100);
    windowTarget.dispatch("focus");
    await vi.advanceTimersByTimeAsync(100);
    expect(opsLog).toEqual(["pull"]);
    // After remaining 300ms (total 500ms), debounced push fires!
    await vi.advanceTimersByTimeAsync(350);
    expect(opsLog).toContain("push");
    debounceEngine.stop();
  });

  it("preserves local_outbox intact and enters backoff on HTTP 403/404, and only quarantines 400/422 or single-op 413", async () => {
    // 1. HTTP 403 and HTTP 404 MUST enter backoff and NEVER delete local_outbox entries
    for (const status of [403, 404] as const) {
      const storage = new MemoryStorage({ clientId: `client-${status}` });
      await storage.putEntity("nodes", makeNodeInput("n-a", { content: "keep-a" }), { now: 1_000 });
      await storage.putEntity("nodes", makeNodeInput("n-b", { content: "keep-b" }), { now: 2_000 });

      let pushRequests = 0;
      const engine = new SyncEngine({
        storage,
        fetchImpl: async () => {
          pushRequests += 1;
          return jsonResponse({ error: `Transient HTTP ${status}` }, status);
        },
        backoffBaseMs: 60_000,
        pollIntervalMs: 0,
        windowTarget: null,
        documentTarget: null,
      });

      await engine.start();
      await engine.flushNow();

      expect(engine.getState()).toBe("backoff");
      expect(pushRequests).toBe(1);
      const remainingIds = (await storage.listOutbox()).map((e) => e.id).sort();
      expect(remainingIds).toEqual(["n-a", "n-b"]);
      engine.stop();
    }

    // 2. Multi-op batch returning 413 splits to single-op replay: normal ops succeed, single oversized op returning 413 is quarantined
    const storage413 = new MemoryStorage({ clientId: "client-413" });
    await storage413.putEntity("nodes", makeNodeInput("n-ok-1", { content: "small-1" }), {
      now: 1_000,
    });
    await storage413.putEntity("nodes", makeNodeInput("n-huge", { content: "oversized" }), {
      now: 2_000,
    });
    await storage413.putEntity("nodes", makeNodeInput("n-ok-2", { content: "small-2" }), {
      now: 3_000,
    });

    const acceptedIds: string[] = [];
    const errors: string[] = [];
    const engine413 = new SyncEngine({
      storage: storage413,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith("/api/sync/push")) {
          const body = JSON.parse(String(init?.body)) as SyncPushRequest;
          if (body.ops.length > 1) {
            return jsonResponse({ error: "Batch payload too large" }, 413);
          }
          if (body.ops[0]?.id === "n-huge") {
            return jsonResponse({ error: "Single op payload too large" }, 413);
          }
          for (const op of body.ops) {
            acceptedIds.push(op.id);
          }
          return jsonResponse({
            serverSeq: acceptedIds.length,
            accepted: body.ops.map((op) => ({ opId: op.opId, seq: acceptedIds.length })),
            conflicts: [],
          } satisfies SyncPushResponse);
        }
        return jsonResponse({
          headSeq: acceptedIds.length,
          nextCursor: acceptedIds.length,
          hasMore: false,
          changes: emptyChanges(),
        } satisfies SyncPullResponse);
      },
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    engine413.subscribe((ev) => {
      if (ev.type === "error") {
        errors.push(ev.message);
      }
    });

    await engine413.start();
    await engine413.flushNow();

    expect(acceptedIds.sort()).toEqual(["n-ok-1", "n-ok-2"]);
    expect(await storage413.countOutbox()).toBe(0);
    expect(engine413.getState()).toBe("idle");
    expect(
      errors.some((m) => m.includes("Quarantined") && m.includes("n-huge") && m.includes("413")),
    ).toBe(true);
    engine413.stop();
  });

  it("prevents stale cycles from clobbering state after stop() -> start() or handleOffline() during non-fetch storage awaits", async () => {
    // Case A: handleOffline() mid-storage-await must not transition back to pushing/idle or fire fetch
    const offlineStorage = new MemoryStorage({ clientId: "client-offline-await" });
    await offlineStorage.putEntity("nodes", makeNodeInput("n-1", { content: "hello" }), {
      now: 1_000,
    });

    let releaseListOutbox!: () => void;
    let listOutboxEntered!: () => void;
    const listOutboxEnteredPromise = new Promise<void>((resolve) => {
      listOutboxEntered = resolve;
    });
    const listOutboxGate = new Promise<void>((resolve) => {
      releaseListOutbox = resolve;
    });
    let pausedListOnce = false;
    const origListOutbox = offlineStorage.listOutbox.bind(offlineStorage);
    offlineStorage.listOutbox = async (limit?: number) => {
      if (!pausedListOnce) {
        pausedListOnce = true;
        listOutboxEntered();
        await listOutboxGate;
      }
      return origListOutbox(limit);
    };

    let offlineFetchCalls = 0;
    let isOnline = true;
    const offlineEngine = new SyncEngine({
      storage: offlineStorage,
      isOnline: () => isOnline,
      fetchImpl: async () => {
        offlineFetchCalls += 1;
        return jsonResponse({
          serverSeq: 1,
          accepted: [],
          conflicts: [],
        } satisfies SyncPushResponse);
      },
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });

    await offlineEngine.start();
    const pushPromise = offlineEngine.flushNow();
    await listOutboxEnteredPromise;

    isOnline = false;
    offlineEngine.handleOffline();
    expect(offlineEngine.getState()).toBe("offline");

    releaseListOutbox();
    await pushPromise;

    expect(offlineEngine.getState()).toBe("offline");
    expect(offlineFetchCalls).toBe(0);
    offlineEngine.stop();

    // Case B: stop() -> start() mid-storage-await must prevent the old epoch cycle from clobbering the new epoch
    const restartStorage = new MemoryStorage({ clientId: "client-epoch-restart" });
    await restartStorage.putEntity("nodes", makeNodeInput("n-2", { content: "epoch" }), {
      now: 1_000,
    });

    let releaseFirstEpoch!: () => void;
    let firstEpochEntered!: () => void;
    const firstEpochEnteredPromise = new Promise<void>((resolve) => {
      firstEpochEntered = resolve;
    });
    const firstEpochGate = new Promise<void>((resolve) => {
      releaseFirstEpoch = resolve;
    });
    let blockedOnce = false;
    const origRestartList = restartStorage.listOutbox.bind(restartStorage);
    restartStorage.listOutbox = async (limit?: number) => {
      if (!blockedOnce) {
        blockedOnce = true;
        firstEpochEntered();
        await firstEpochGate;
      }
      return origRestartList(limit);
    };

    let restartFetchCalls = 0;
    let restartOnline = true;
    const restartEngine = new SyncEngine({
      storage: restartStorage,
      isOnline: () => restartOnline,
      fetchImpl: async () => {
        restartFetchCalls += 1;
        return jsonResponse({
          serverSeq: 1,
          accepted: [],
          conflicts: [],
        } satisfies SyncPushResponse);
      },
      pollIntervalMs: 0,
      debounceMs: 60_000,
      windowTarget: null,
      documentTarget: null,
    });

    await restartEngine.start();
    const oldCyclePromise = restartEngine.flushNow();
    await firstEpochEnteredPromise;

    // Stop and restart in a new epoch (now offline so new epoch settles cleanly into "offline")
    restartEngine.stop();
    restartOnline = false;
    await restartEngine.start();
    expect(restartEngine.getState()).toBe("offline");

    // Release the stale epoch's storage await — it must exit cleanly without fetching or altering state
    releaseFirstEpoch();
    await oldCyclePromise;

    expect(restartEngine.getState()).toBe("offline");
    expect(restartFetchCalls).toBe(0);
    restartEngine.stop();
  });

  it("upgrades IndexedDBStorage from v1 to v2 losslessly (creates user_settings & vault_keys without touching existing v1 records)", async () => {
    // Pre-populate a v1 IndexedDB layout with existing records across v1 object stores
    const storeMaps = new Map<string, Map<string, unknown>>([
      [
        "workspaces",
        new Map([
          [
            "ws-v1",
            {
              id: "ws-v1",
              title: "Legacy V1 Canvas",
              summary: "Must survive v2 upgrade",
              x: 0,
              y: 0,
              theme_token: "paper",
              pinned: 0,
              viewport_json: '{"x":0,"y":0,"zoom":1}',
              created_at: 100,
              updated_at: 200,
              deleted_at: null,
              client_rev: 1,
              client_id: "c-v1",
              seq: 3,
            },
          ],
        ]),
      ],
      ["workspace_links", new Map()],
      [
        "nodes",
        new Map([
          [
            "n-v1",
            makeNodeInput("n-v1", {
              workspace_id: "ws-v1",
              content: "Preserved v1 node content",
              created_at: 110,
              updated_at: 210,
              deleted_at: null,
              client_rev: 2,
              client_id: "c-v1",
              seq: 4,
            }),
          ],
        ]),
      ],
      ["edges", new Map()],
      ["provider_profiles", new Map()],
      [
        "local_secrets",
        new Map([["prof-1", { profileId: "prof-1", secret: "sk-v1-local", updatedAt: 120 }]]),
      ],
      [
        "sync_meta",
        new Map([
          [
            "singleton",
            {
              key: "singleton",
              value: {
                clientId: "c-v1",
                cursor: 4,
                lastSyncAt: 300,
                lastPushAt: 300,
                lastPullAt: 300,
              },
            },
          ],
        ]),
      ],
      ["local_outbox", new Map()],
    ]);

    let openedVersion = 0;
    const newlyCreatedStores: string[] = [];
    const clearedStores: string[] = [];

    const v1ToV2Factory = {
      open: (_name: string, version: number) => {
        openedVersion = version;
        const openReq: Record<string, unknown> = {};
        queueMicrotask(() => {
          const db = {
            objectStoreNames: {
              contains: (storeName: string) => storeMaps.has(storeName),
            },
            createObjectStore: (storeName: string) => {
              newlyCreatedStores.push(storeName);
              storeMaps.set(storeName, new Map());
              return { createIndex: () => {} };
            },
            transaction: (storeNames: string[]) => {
              const tx: Record<string, unknown> = {};
              let pendingOps = 0;
              const scheduleComplete = () => {
                if (pendingOps === 0) {
                  setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 0);
                }
              };
              const wrapReq = <T>(result: T) => {
                pendingOps += 1;
                const req: Record<string, unknown> = { result };
                queueMicrotask(() => {
                  (req.onsuccess as (() => void) | undefined)?.();
                  pendingOps -= 1;
                  scheduleComplete();
                });
                return req as unknown as IDBRequest<T>;
              };
              tx.abort = () => {};
              tx.objectStore = (name: string) => {
                if (!storeNames.includes(name)) {
                  throw new Error(`Store ${name} not in tx`);
                }
                const map = storeMaps.get(name);
                const keyField =
                  name === "local_secrets"
                    ? "profileId"
                    : name === "local_outbox" || name === "sync_meta"
                      ? "key"
                      : "id";
                return {
                  indexNames: { contains: () => false },
                  get: (k: string) => wrapReq(map?.get(k)),
                  getAll: () => wrapReq(Array.from(map?.values() ?? [])),
                  count: () => wrapReq(map?.size ?? 0),
                  clear: () => {
                    clearedStores.push(name);
                    map?.clear();
                    scheduleComplete();
                  },
                  put: (val: Record<string, unknown>) => {
                    map?.set(String(val[keyField]), val);
                    scheduleComplete();
                    return wrapReq(val[keyField]);
                  },
                  delete: (k: string) => {
                    map?.delete(k);
                    scheduleComplete();
                    return wrapReq(undefined);
                  },
                };
              };
              return tx;
            },
            close: () => {},
          };
          openReq.result = db;
          (openReq.onupgradeneeded as (() => void) | undefined)?.();
          (openReq.onsuccess as (() => void) | undefined)?.();
        });
        return openReq as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const idb = new IndexedDBStorage({ indexedDB: v1ToV2Factory });
    const ws = await idb.getEntity("workspaces", "ws-v1");
    const node = await idb.getEntity("nodes", "n-v1");
    const secret = await idb.getLocalSecret("prof-1");
    const meta = await idb.getSyncMeta();

    expect(openedVersion).toBe(3);
    expect(newlyCreatedStores.sort()).toEqual(["chat_messages", "user_settings", "vault_keys"]);
    expect(clearedStores).toEqual([]);
    expect(ws?.title).toBe("Legacy V1 Canvas");
    expect(node?.content).toBe("Preserved v1 node content");
    expect(secret).toBe("sk-v1-local");
    expect(meta.cursor).toBe(4);
    await idb.close();
  });

  it("upgrades IndexedDBStorage from v2 to v3 losslessly (creates chat_messages store + by_workspace index without touching existing v2 records) and supports chat_messages CRUD & sync round-trip", async () => {
    const storeMaps = new Map<string, Map<string, unknown>>([
      [
        "workspaces",
        new Map([
          [
            "ws-v2",
            {
              id: "ws-v2",
              title: "Existing V2 Canvas",
              summary: "Must survive v3 upgrade",
              x: 0,
              y: 0,
              theme_token: "paper",
              pinned: 0,
              default_card_kind: "note",
              viewport_json: '{"x":0,"y":0,"zoom":1}',
              created_at: 100,
              updated_at: 200,
              deleted_at: null,
              client_rev: 1,
              client_id: "c-v2",
              seq: 3,
            },
          ],
        ]),
      ],
      ["workspace_links", new Map()],
      [
        "nodes",
        new Map([
          [
            "n-v2",
            makeNodeInput("n-v2", {
              workspace_id: "ws-v2",
              content: "Preserved v2 node",
              created_at: 110,
              updated_at: 210,
              deleted_at: null,
              client_rev: 1,
              client_id: "c-v2",
              seq: 4,
            }),
          ],
        ]),
      ],
      [
        "edges",
        new Map([
          [
            "e-v2",
            {
              id: "e-v2",
              workspace_id: "ws-v2",
              source_node_id: "n-v2",
              target_node_id: "n-v2-child",
              kind: "branch",
              label: "推导",
              created_at: 115,
              updated_at: 215,
              deleted_at: null,
              client_rev: 1,
              client_id: "c-v2",
              seq: 5,
            },
          ],
        ]),
      ],
      ["provider_profiles", new Map()],
      [
        "user_settings",
        new Map([
          [
            "default",
            {
              id: "default",
              settings_json: JSON.stringify({
                theme: "star",
                enablePromptCache: true,
                defaultNewWorkspaceCardKind: "note",
                motionPreference: "system",
                atlasFloatEnabled: true,
                defaultProfileId: null,
                fontScale: "standard",
              }),
              created_at: 120,
              updated_at: 220,
              deleted_at: null,
              client_rev: 1,
              client_id: "c-v2",
              seq: 6,
            },
          ],
        ]),
      ],
      ["local_secrets", new Map()],
      ["vault_keys", new Map()],
      [
        "sync_meta",
        new Map([
          [
            "singleton",
            {
              key: "singleton",
              value: {
                clientId: "c-v2",
                cursor: 6,
                lastSyncAt: 300,
                lastPushAt: 300,
                lastPullAt: 300,
              },
            },
          ],
        ]),
      ],
      ["local_outbox", new Map()],
    ]);

    let openedVersion = 0;
    const newlyCreatedStores: string[] = [];
    const createdIndexes = new Map<string, string[]>();
    const clearedStores: string[] = [];

    const v2ToV3Factory = {
      open: (_name: string, version: number) => {
        openedVersion = version;
        const openReq: Record<string, unknown> = {};
        queueMicrotask(() => {
          const db = {
            objectStoreNames: {
              contains: (storeName: string) => storeMaps.has(storeName),
            },
            createObjectStore: (storeName: string) => {
              newlyCreatedStores.push(storeName);
              storeMaps.set(storeName, new Map());
              createdIndexes.set(storeName, []);
              return {
                createIndex: (idxName: string) => {
                  createdIndexes.get(storeName)?.push(idxName);
                },
              };
            },
            transaction: (storeNames: string[]) => {
              const tx: Record<string, unknown> = {};
              let pendingOps = 0;
              const scheduleComplete = () => {
                if (pendingOps === 0) {
                  setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 0);
                }
              };
              const wrapReq = <T>(result: T) => {
                pendingOps += 1;
                const req: Record<string, unknown> = { result };
                queueMicrotask(() => {
                  (req.onsuccess as (() => void) | undefined)?.();
                  pendingOps -= 1;
                  scheduleComplete();
                });
                return req as unknown as IDBRequest<T>;
              };
              tx.abort = () => {};
              tx.objectStore = (name: string) => {
                if (!storeNames.includes(name)) {
                  throw new Error(`Store ${name} not in tx`);
                }
                const map = storeMaps.get(name);
                const keyField =
                  name === "local_secrets"
                    ? "profileId"
                    : name === "local_outbox" || name === "sync_meta"
                      ? "key"
                      : "id";
                const idxList = createdIndexes.get(name) ?? [];
                return {
                  indexNames: { contains: (idx: string) => idxList.includes(idx) },
                  index: (idx: string) => ({
                    getAll: (query: string) =>
                      wrapReq(
                        Array.from(map?.values() ?? []).filter((row) => {
                          if (idx === "by_workspace") {
                            return (row as { workspace_id?: string }).workspace_id === query;
                          }
                          return true;
                        }),
                      ),
                  }),
                  get: (k: string) => wrapReq(map?.get(k)),
                  getAll: () => wrapReq(Array.from(map?.values() ?? [])),
                  count: () => wrapReq(map?.size ?? 0),
                  clear: () => {
                    clearedStores.push(name);
                    map?.clear();
                    scheduleComplete();
                  },
                  put: (val: Record<string, unknown>) => {
                    map?.set(String(val[keyField]), val);
                    scheduleComplete();
                    return wrapReq(val[keyField]);
                  },
                  delete: (k: string) => {
                    map?.delete(k);
                    scheduleComplete();
                    return wrapReq(undefined);
                  },
                };
              };
              return tx;
            },
            close: () => {},
          };
          openReq.result = db;
          (openReq.onupgradeneeded as (() => void) | undefined)?.();
          (openReq.onsuccess as (() => void) | undefined)?.();
        });
        return openReq as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const idb = new IndexedDBStorage({ indexedDB: v2ToV3Factory, now: () => 5_000 });
    expect((await idb.getEntity("workspaces", "ws-v2"))?.title).toBe("Existing V2 Canvas");
    expect((await idb.getEntity("nodes", "n-v2"))?.content).toBe("Preserved v2 node");
    expect((await idb.getEntity("edges", "e-v2"))?.label).toBe("推导");
    expect(await idb.getEntity("user_settings", "default")).not.toBeNull();

    expect(openedVersion).toBe(3);
    expect(newlyCreatedStores).toEqual(["chat_messages"]);
    expect(createdIndexes.get("chat_messages")).toEqual(["by_workspace"]);
    expect(clearedStores).toEqual([]);

    // Exercise chat_messages CRUD + by_workspace query + outbox enqueue + soft delete + remote pull apply
    const saved1 = await idb.saveChatMessage({
      id: "chat-1",
      workspace_id: "ws-v2",
      role: "user",
      content: "帮我理清思路",
      ops_json: null,
      referenced_node_ids_json: JSON.stringify(["n-v2"]),
      applied_summary_json: null,
      model: "",
    });
    expect(saved1.outboxEntry?.entity).toBe("chat_messages");

    await idb.saveChatMessage({
      id: "chat-other-ws",
      workspace_id: "ws-other",
      role: "user",
      content: "另一个画布的对话",
      ops_json: null,
      referenced_node_ids_json: null,
      applied_summary_json: null,
      model: "",
    });

    const wsV2Messages = await idb.listChatMessages("ws-v2");
    expect(wsV2Messages.map((m) => m.id)).toEqual(["chat-1"]);

    // Apply remote assistant message via applyRemoteChanges
    const applied = await idb.applyRemoteChanges(
      {
        chat_messages: [
          {
            id: "chat-2",
            workspace_id: "ws-v2",
            role: "assistant",
            content: "已生成核心分支",
            ops_json: JSON.stringify([{ op: "create_node", title: "分支 A" }]),
            referenced_node_ids_json: null,
            applied_summary_json: JSON.stringify({ createdNodes: 1 }),
            model: "claude-sonnet",
            created_at: 5_001,
            updated_at: 5_001,
            deleted_at: null,
            client_rev: 1,
            client_id: "c-remote",
            seq: 7,
          },
        ],
      },
      { nextCursor: 7, syncedAt: 5_010 },
    );
    expect(applied).toBe(1);
    expect((await idb.listChatMessages("ws-v2")).map((m) => m.id)).toEqual(["chat-1", "chat-2"]);

    // Soft-delete chat-1 and verify hidden by default, visible with includeDeleted
    const deleted = await idb.deleteChatMessage("chat-1");
    expect(deleted?.record.deleted_at).not.toBeNull();
    expect((await idb.listChatMessages("ws-v2")).map((m) => m.id)).toEqual(["chat-2"]);
    expect((await idb.listChatMessages("ws-v2", { includeDeleted: true })).map((m) => m.id)).toEqual(
      ["chat-1", "chat-2"],
    );

    await idb.close();
  });

  it("enforces 280ms default push debounce, 4s visible polling, pauses polling when hidden, and pulls immediately on visible/focus/online", async () => {
    vi.useFakeTimers();
    try {
      expect(DEFAULT_DEBOUNCE_MS).toBe(280);
      expect(DEFAULT_POLL_INTERVAL_MS).toBe(4_000);

      const storage = new MemoryStorage({ clientId: "client-rt", now: () => 5_000 });
      const winTarget = new MockEventTarget();
      const docTarget = new MockEventTarget() as MockEventTarget & {
        visibilityState: string;
        hidden: boolean;
      };
      docTarget.visibilityState = "visible";
      docTarget.hidden = false;

      let pullCalls = 0;
      let pushCalls = 0;
      let online = true;

      const engine = new SyncEngine({
        storage,
        isOnline: () => online,
        windowTarget: winTarget,
        documentTarget: docTarget,
        tabSyncChannel: null,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.includes("/api/sync/push")) {
            pushCalls += 1;
            const payload = JSON.parse(String(init?.body ?? "{}")) as SyncPushRequest;
            return jsonResponse({
              serverSeq: pushCalls,
              accepted: payload.ops.map((op) => ({ opId: op.opId, seq: pushCalls })),
              conflicts: [],
            } satisfies SyncPushResponse);
          }
          pullCalls += 1;
          return jsonResponse({
            headSeq: pushCalls,
            nextCursor: pushCalls,
            hasMore: false,
            changes: emptyChanges(),
          } satisfies SyncPullResponse);
        },
      });

      await engine.start();

      // 1. Default 280ms push debounce: not fired at 250ms, fires at 280ms
      await engine.putEntity("nodes", makeNodeInput("n-rt-1"));
      await vi.advanceTimersByTimeAsync(250);
      expect(pushCalls).toBe(0);
      await vi.advanceTimersByTimeAsync(40);
      expect(pushCalls).toBe(1);

      // 2. Default 4s visible polling
      const pullsBeforePoll = pullCalls;
      await vi.advanceTimersByTimeAsync(4_000);
      expect(pullCalls).toBe(pullsBeforePoll + 1);

      // 3. Switching to document.hidden === true pauses poll timer completely (0 polls for 30s!)
      docTarget.visibilityState = "hidden";
      docTarget.hidden = true;
      docTarget.dispatch("visibilitychange");
      const pullsWhileHiddenStart = pullCalls;
      await vi.advanceTimersByTimeAsync(30_000);
      expect(pullCalls).toBe(pullsWhileHiddenStart);

      // 4. Returning to visible immediately triggers a pull and resumes 4s polling
      docTarget.visibilityState = "visible";
      docTarget.hidden = false;
      docTarget.dispatch("visibilitychange");
      await vi.advanceTimersByTimeAsync(10);
      expect(pullCalls).toBe(pullsWhileHiddenStart + 1);

      await vi.advanceTimersByTimeAsync(4_000);
      expect(pullCalls).toBe(pullsWhileHiddenStart + 2);

      // 5. Window focus triggers immediate pull
      const pullsBeforeFocus = pullCalls;
      winTarget.dispatch("focus");
      await vi.advanceTimersByTimeAsync(10);
      expect(pullCalls).toBe(pullsBeforeFocus + 1);

      // 6. Offline -> Online triggers immediate pull
      online = false;
      winTarget.dispatch("offline");
      expect(engine.getState()).toBe("offline");
      const pullsBeforeOnline = pullCalls;
      online = true;
      winTarget.dispatch("online");
      await vi.advanceTimersByTimeAsync(10);
      expect(pullCalls).toBe(pullsBeforeOnline + 1);

      engine.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("delivers 0ms BroadcastChannel cross-tab sync between two tabs with zero extra network calls and zero echo loops", async () => {
    // In-memory BroadcastChannel bus shared by Tab A and Tab B
    const peers = new Set<{
      onmessage: ((event: MessageEvent<unknown>) => void) | null;
      closed: boolean;
    }>();
    let totalBroadcastPosts = 0;

    const sharedChannelFactory: BroadcastChannelFactory = (): BroadcastChannelLike => {
      const peer = {
        onmessage: null as ((event: MessageEvent<unknown>) => void) | null,
        closed: false,
      };
      peers.add(peer);
      return {
        get onmessage() {
          return peer.onmessage;
        },
        set onmessage(fn) {
          peer.onmessage = fn;
        },
        postMessage(message: unknown) {
          totalBroadcastPosts += 1;
          for (const target of peers) {
            if (!target.closed && target.onmessage) {
              // Deliver even to self to prove TabSyncChannel filters its own senderTabId!
              target.onmessage({ data: structuredClone(message) } as MessageEvent<unknown>);
            }
          }
        },
        close() {
          peer.closed = true;
          peers.delete(peer);
        },
      };
    };

    const sharedStorage = new MemoryStorage({ clientId: "shared-browser-idb" });
    const channelA = new TabSyncChannel({ tabId: "tab-a", channelFactory: sharedChannelFactory });
    const channelB = new TabSyncChannel({ tabId: "tab-b", channelFactory: sharedChannelFactory });

    let tabAFetchCount = 0;
    let tabBFetchCount = 0;
    let tabADataEvents = 0;
    let tabBDataEvents = 0;
    let tabAAuthEvents = 0;
    let tabBAuthEvents = 0;

    const engineA = new SyncEngine({
      storage: sharedStorage,
      pollIntervalMs: 0,
      debounceMs: 60_000,
      windowTarget: null,
      documentTarget: null,
      tabSyncChannel: channelA,
      onCrossTabDataChanged: () => {
        tabADataEvents += 1;
      },
      onCrossTabAuthChanged: () => {
        tabAAuthEvents += 1;
      },
      fetchImpl: async () => {
        tabAFetchCount += 1;
        return jsonResponse({
          headSeq: 2,
          nextCursor: 2,
          hasMore: false,
          changes: {
            ...emptyChanges(),
            nodes: [
              {
                ...makeNodeInput("n-remote-tab"),
                created_at: 100,
                updated_at: 200,
                deleted_at: null,
                client_rev: 1,
                client_id: "remote-device",
                seq: 2,
              },
            ],
          },
        } satisfies SyncPullResponse);
      },
    });

    const engineB = new SyncEngine({
      storage: sharedStorage,
      pollIntervalMs: 0,
      debounceMs: 60_000,
      windowTarget: null,
      documentTarget: null,
      tabSyncChannel: channelB,
      onCrossTabDataChanged: () => {
        tabBDataEvents += 1;
      },
      onCrossTabAuthChanged: () => {
        tabBAuthEvents += 1;
      },
      fetchImpl: async () => {
        tabBFetchCount += 1;
        return jsonResponse({
          headSeq: 0,
          nextCursor: 0,
          hasMore: false,
          changes: emptyChanges(),
        } satisfies SyncPullResponse);
      },
    });

    await engineA.start();
    await engineB.start();

    // 1. Tab A writes a local mutation -> Tab B receives 0ms cross-tab notification with 0 network calls & 0 echo back to A
    await engineA.putEntity("nodes", makeNodeInput("n-tab-a", { content: "From Tab A" }));
    await new Promise((r) => setTimeout(r, 0));

    expect(tabBDataEvents).toBe(1);
    expect(tabADataEvents).toBe(0); // Self-message filtered, zero echo loop!
    expect(tabBFetchCount).toBe(0); // Read directly from shared IDB, zero network call!
    expect((await sharedStorage.getEntity("nodes", "n-tab-a"))?.content).toBe("From Tab A");

    // 2. Tab A pulls remote change -> Tab B notified immediately without extra fetch or echo
    const postsBeforePull = totalBroadcastPosts;
    await engineA.syncNow();
    await new Promise((r) => setTimeout(r, 0));

    expect(tabAFetchCount).toBeGreaterThanOrEqual(1);
    expect(tabBFetchCount).toBe(0);
    expect(tabBDataEvents).toBeGreaterThanOrEqual(2);
    expect(tabADataEvents).toBe(0);
    expect(totalBroadcastPosts).toBeLessThanOrEqual(postsBeforePull + 2);

    // 3. Tab A broadcasts auth_changed (logout / 401) -> Tab B transitions to auth_required WITHOUT echoing back!
    const postsBeforeAuth = totalBroadcastPosts;
    engineA.broadcastAuthChanged();
    await new Promise((r) => setTimeout(r, 0));

    expect(engineB.getState()).toBe("auth_required");
    expect(tabBAuthEvents).toBe(1);
    expect(tabAAuthEvents).toBe(0);
    expect(totalBroadcastPosts).toBe(postsBeforeAuth + 1); // Exactly 1 broadcast, 0 echo!

    engineA.stop();
    engineB.stop();
    channelA.close();
    channelB.close();
  });

  it("[PR17 R2 P1-3 & P1-4] distinguishes vault_rotated from logged_out and prevents an in-flight cycle from escaping auth_required on cross-tab logout", async () => {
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

    const storage = new MemoryStorage({ clientId: "shared-idb" });
    const channelA = new TabSyncChannel({ tabId: "tab-a", channelFactory: sharedChannelFactory });
    const channelB = new TabSyncChannel({ tabId: "tab-b", channelFactory: sharedChannelFactory });

    const tabBReasons: string[] = [];
    const inFlightBox: { resolve: ((resp: Response) => void) | null } = { resolve: null };
    let inFlightAborted = false;

    const engineA = new SyncEngine({
      storage,
      pollIntervalMs: 0,
      debounceMs: 60_000,
      windowTarget: null,
      documentTarget: null,
      tabSyncChannel: channelA,
      fetchImpl: async () =>
        jsonResponse({
          headSeq: 0,
          nextCursor: 0,
          hasMore: false,
          changes: emptyChanges(),
        } satisfies SyncPullResponse),
    });

    const engineB = new SyncEngine({
      storage,
      pollIntervalMs: 0,
      debounceMs: 60_000,
      windowTarget: null,
      documentTarget: null,
      tabSyncChannel: channelB,
      onCrossTabAuthChanged: (reason) => {
        tabBReasons.push(reason);
      },
      fetchImpl: (_url, init) =>
        new Promise<Response>((resolve, reject) => {
          inFlightBox.resolve = resolve;
          init?.signal?.addEventListener("abort", () => {
            inFlightAborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    });

    await engineA.start();
    await engineB.start();

    // 1. vault_rotated notifies Tab B with reason="vault_rotated" WITHOUT forcing auth_required!
    engineA.broadcastVaultRotated();
    await new Promise((r) => setTimeout(r, 0));
    expect(tabBReasons).toEqual(["vault_rotated"]);
    expect(engineB.getState()).toBe("idle");

    // 2. Start an in-flight pull on Tab B; while fetch is pending, Tab A broadcasts logout ->
    // Tab B MUST abort the fetch, enter auth_required, and NEVER escape back to idle/backoff!
    const pullPromise = engineB.syncNow();
    await new Promise((r) => setTimeout(r, 0));
    expect(engineB.getState()).toBe("pulling");

    engineA.broadcastAuthChanged("logged_out");
    expect(inFlightAborted).toBe(true);
    expect(engineB.getState()).toBe("auth_required");

    // Even if a mock fetch still tried to resolve, state MUST stay auth_required
    inFlightBox.resolve?.(
      jsonResponse({
        headSeq: 1,
        nextCursor: 1,
        hasMore: false,
        changes: emptyChanges(),
      } satisfies SyncPullResponse),
    );
    await pullPromise;
    await new Promise((r) => setTimeout(r, 0));
    expect(engineB.getState()).toBe("auth_required");
    expect(tabBReasons).toEqual(["vault_rotated", "logged_out"]);

    engineA.stop();
    engineB.stop();
    channelA.close();
    channelB.close();
  });

  it("[PR17 R2 P2-5 & P2-7] deduplicates simultaneous visibilitychange+focus pulls, restarts poll timer on offline flushNow, and preserves user_settings outbox on legacy snapshot", async () => {
    const storage = new MemoryStorage({ clientId: "fg-dedupe" });

    // P2-7: Legacy snapshot omitting user_settings MUST preserve pending user_settings outbox in MemoryStorage
    await storage.putEntity("user_settings", {
      id: "default",
      settings_json: JSON.stringify({
        theme: "star",
        enablePromptCache: true,
        defaultNewWorkspaceCardKind: "note",
        motionPreference: "system",
        atlasFloatEnabled: true,
        defaultProfileId: null,
      }),
    });
    expect(await storage.countOutbox()).toBe(1);
    await storage.replaceAllSyncedEntities(
      {
        workspaces: [],
        workspace_links: [],
        nodes: [],
        edges: [],
        provider_profiles: [],
      },
      { headSeq: 3, syncedAt: 5_000 },
    );
    expect(await storage.countOutbox()).toBe(1);
    expect(await storage.getEntity("user_settings", "default")).not.toBeNull();

    // P2-5: visibilitychange + focus in the same tick triggers only ONE pull, and flushNow from offline restarts poll timer
    const windowListeners = new Map<string, Set<() => void>>();
    const docListeners = new Map<string, Set<() => void>>();
    const windowTarget = {
      addEventListener(type: string, cb: () => void) {
        const set = windowListeners.get(type) ?? new Set();
        set.add(cb);
        windowListeners.set(type, set);
      },
      removeEventListener(type: string, cb: () => void) {
        windowListeners.get(type)?.delete(cb);
      },
    };
    const documentTarget = {
      hidden: false,
      visibilityState: "visible",
      addEventListener(type: string, cb: () => void) {
        const set = docListeners.get(type) ?? new Set();
        set.add(cb);
        docListeners.set(type, set);
      },
      removeEventListener(type: string, cb: () => void) {
        docListeners.get(type)?.delete(cb);
      },
    };

    let pollTimerActive = false;
    let pullCount = 0;
    let online = true;
    const fakeTimers = {
      setTimeout: (cb: () => void, ms: number) => globalThis.setTimeout(cb, ms),
      clearTimeout: (h: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(h),
      setInterval: (_cb: () => void, _ms: number) => {
        pollTimerActive = true;
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: (_h: ReturnType<typeof setInterval>) => {
        pollTimerActive = false;
      },
    };

    const storage2 = new MemoryStorage({ clientId: "fg-client" });
    const engine = new SyncEngine({
      storage: storage2,
      pollIntervalMs: 4_000,
      debounceMs: 60_000,
      windowTarget,
      documentTarget,
      tabSyncChannel: null,
      timers: fakeTimers,
      isOnline: () => online,
      fetchImpl: async (url) => {
        if (String(url).includes("/api/sync/pull")) {
          pullCount += 1;
        }
        return jsonResponse({
          headSeq: 0,
          nextCursor: 0,
          hasMore: false,
          changes: emptyChanges(),
        } satisfies SyncPullResponse);
      },
    });

    await engine.start();
    expect(pollTimerActive).toBe(true);

    // Fire visibilitychange and focus back-to-back synchronously
    for (const cb of docListeners.get("visibilitychange") ?? []) cb();
    for (const cb of windowListeners.get("focus") ?? []) cb();
    await new Promise((r) => setTimeout(r, 20));
    expect(pullCount).toBe(1);

    // Go offline (clears poll timer), come back online via flushNow -> poll timer MUST restart!
    online = false;
    engine.handleOffline();
    expect(pollTimerActive).toBe(false);
    online = true;
    await engine.flushNow();
    expect(pollTimerActive).toBe(true);

    engine.stop();
  });

  it("[PR17 R3 P1-1] handles 409 VAULT_SALT_MISMATCH via pull convergence first and isolates/quarantines only persistent offending ops without infinite backoff", async () => {
    // Part 1: 409 resolved via pull convergence (server has newer rotated profile that clears stale local outbox entry)
    const storage1 = new MemoryStorage({ clientId: "client-409-converge" });
    await storage1.putEntity(
      "workspaces",
      {
        id: "ws-ok-1",
        title: "Healthy WS 1",
        summary: "",
        x: 0,
        y: 0,
        theme_token: "paper",
        pinned: 0,
        default_card_kind: "ai_branch",
        viewport_json: '{"x":0,"y":0,"zoom":1}',
      },
      { now: 2_000 },
    );
    await storage1.putEntity(
      "provider_profiles",
      {
        id: "prof-stale-1",
        name: "Stale Local Profile",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: "{}",
        encrypted_secret: JSON.stringify({
          v: 2,
          salt: "b2xkLXNhbHQtMzItYnl0ZXM=",
          iv: "MTIzNDU2Nzg5MDEy",
          ct: "Y2lwaGVydGV4dA==",
        }),
        sync_scope: "cloud",
      },
      { now: 2_000 },
    );

    let pullCalls1 = 0;
    let pushCalls1 = 0;
    const accepted1: string[] = [];
    const errors1: string[] = [];

    const engine1 = new SyncEngine({
      storage: storage1,
      pollIntervalMs: 0,
      debounceMs: 60_000,
      windowTarget: null,
      documentTarget: null,
      tabSyncChannel: null,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("/api/sync/pull")) {
          pullCalls1 += 1;
          return jsonResponse({
            headSeq: 10,
            nextCursor: 10,
            hasMore: false,
            changes: {
              ...emptyChanges(),
              provider_profiles: [
                {
                  id: "prof-stale-1",
                  name: "Rotated Server Profile",
                  adapter_kind: "openai_compat",
                  base_url: "https://api.openai.com/v1",
                  default_model: "gpt-4o-mini",
                  config_json: "{}",
                  encrypted_secret: JSON.stringify({
                    v: 2,
                    salt: "bmV3LXNhbHQtMzItYnl0ZXM=",
                    iv: "MTIzNDU2Nzg5MDEy",
                    ct: "bmV3Y2lwaGVydGV4dA==",
                  }),
                  sync_scope: "cloud",
                  created_at: 1_000,
                  updated_at: 9_000,
                  deleted_at: null,
                  client_rev: 5,
                  client_id: "tab-a",
                  seq: 10,
                },
              ],
            },
          } satisfies SyncPullResponse);
        }
        if (url.endsWith("/api/sync/push")) {
          pushCalls1 += 1;
          const body = JSON.parse(String(init?.body)) as SyncPushRequest;
          if (body.ops.some((op) => op.entity === "provider_profiles")) {
            return jsonResponse({ error: "Vault salt mismatch", code: "VAULT_SALT_MISMATCH" }, 409);
          }
          for (const op of body.ops) {
            accepted1.push(`${op.entity}:${op.id}`);
          }
          return jsonResponse({
            serverSeq: 11,
            accepted: body.ops.map((op, i) => ({ opId: op.opId, seq: 11 + i })),
            conflicts: [],
          } satisfies SyncPushResponse);
        }
        return jsonResponse({ error: "Not found" }, 404);
      },
    });
    engine1.subscribe((ev) => {
      if (ev.type === "error") {
        errors1.push(ev.message);
      }
    });

    await engine1.start();
    await engine1.flushNow();

    expect(pullCalls1).toBeGreaterThanOrEqual(1);
    expect(pushCalls1).toBe(2); // Initial 409 + clean push of ws-ok-1 after pull cleared prof-stale-1
    expect(accepted1).toEqual(["workspaces:ws-ok-1"]);
    expect(await storage1.countOutbox()).toBe(0);
    expect(engine1.getState()).toBe("idle");
    expect(errors1).toEqual([]);
    engine1.stop();

    // Part 2: Persistent 409 (e.g. newly created profile with stale salt not cleared by pull) ->
    // pulls once to converge, then isolates & quarantines ONLY the offending provider_profiles op while
    // sibling workspaces/nodes/user_settings ops push cleanly without infinite backoff!
    const storage2 = new MemoryStorage({ clientId: "client-409-quarantine" });
    await storage2.putEntity(
      "workspaces",
      {
        id: "ws-ok-2",
        title: "Healthy WS 2",
        summary: "",
        x: 0,
        y: 0,
        theme_token: "paper",
        pinned: 0,
        default_card_kind: "ai_branch",
        viewport_json: '{"x":0,"y":0,"zoom":1}',
      },
      { now: 3_000 },
    );
    await storage2.putEntity(
      "provider_profiles",
      {
        id: "prof-new-stale",
        name: "Brand New Stale Salt Profile",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: "{}",
        encrypted_secret: JSON.stringify({
          v: 2,
          salt: "b2xkLXNhbHQtMzItYnl0ZXM=",
          iv: "MTIzNDU2Nzg5MDEy",
          ct: "Y2lwaGVydGV4dA==",
        }),
        sync_scope: "cloud",
      },
      { now: 3_001 },
    );
    await storage2.putEntity(
      "user_settings",
      {
        id: "default",
        settings_json: JSON.stringify({
          theme: "paper",
          enablePromptCache: true,
          defaultNewWorkspaceCardKind: "ai_branch",
          motionPreference: "system",
          atlasFloatEnabled: true,
          defaultProfileId: null,
        }),
      },
      { now: 3_002 },
    );

    let pullCalls2 = 0;
    const accepted2: string[] = [];
    const errors2: string[] = [];
    let seq2 = 5;

    const engine2 = new SyncEngine({
      storage: storage2,
      pollIntervalMs: 0,
      debounceMs: 60_000,
      windowTarget: null,
      documentTarget: null,
      tabSyncChannel: null,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.includes("/api/sync/pull")) {
          pullCalls2 += 1;
          return jsonResponse({
            headSeq: seq2,
            nextCursor: seq2,
            hasMore: false,
            changes: emptyChanges(),
          } satisfies SyncPullResponse);
        }
        if (url.endsWith("/api/sync/push")) {
          const body = JSON.parse(String(init?.body)) as SyncPushRequest;
          if (
            body.ops.some((op) => op.entity === "provider_profiles" && op.id === "prof-new-stale")
          ) {
            return jsonResponse({ error: "Vault salt mismatch", code: "VAULT_SALT_MISMATCH" }, 409);
          }
          for (const op of body.ops) {
            accepted2.push(`${op.entity}:${op.id}`);
          }
          const acceptedOps = body.ops.map((op) => {
            seq2 += 1;
            return { opId: op.opId, seq: seq2 };
          });
          return jsonResponse({
            serverSeq: seq2,
            accepted: acceptedOps,
            conflicts: [],
          } satisfies SyncPushResponse);
        }
        return jsonResponse({ error: "Not found" }, 404);
      },
    });
    engine2.subscribe((ev) => {
      if (ev.type === "error") {
        errors2.push(ev.message);
      }
    });

    await engine2.start();
    await engine2.flushNow();

    expect(pullCalls2).toBeGreaterThanOrEqual(1);
    expect(accepted2).toEqual(["workspaces:ws-ok-2", "user_settings:default"]);
    expect(await storage2.countOutbox()).toBe(0);
    expect(engine2.getState()).toBe("idle");
    expect(
      errors2.some(
        (m) => m.includes("Quarantined") && m.includes("prof-new-stale") && m.includes("409"),
      ),
    ).toBe(true);
    engine2.stop();
  });

  it("[PR17 R3 P2-1] handleOffline preserves auth_required so an offline -> online transition never bypasses auth_required or restarts polling", async () => {
    const storage = new MemoryStorage({ clientId: "auth-offline-guard" });
    let online = true;
    let pollTimerActive = false;
    let fetchCalls = 0;

    const fakeTimers = {
      setTimeout: (cb: () => void, ms: number) => globalThis.setTimeout(cb, ms),
      clearTimeout: (h: ReturnType<typeof setTimeout>) => globalThis.clearTimeout(h),
      setInterval: (_cb: () => void, _ms: number) => {
        pollTimerActive = true;
        return 1 as unknown as ReturnType<typeof setInterval>;
      },
      clearInterval: (_h: ReturnType<typeof setInterval>) => {
        pollTimerActive = false;
      },
    };

    const engine = new SyncEngine({
      storage,
      pollIntervalMs: 4_000,
      debounceMs: 60_000,
      windowTarget: null,
      documentTarget: null,
      tabSyncChannel: null,
      timers: fakeTimers,
      isOnline: () => online,
      fetchImpl: async () => {
        fetchCalls += 1;
        return jsonResponse({ error: "Unauthorized" }, 401);
      },
    });

    await engine.start();
    expect(pollTimerActive).toBe(true);

    // 401 -> enters auth_required and stops poll timer
    await engine.syncNow();
    expect(engine.getState()).toBe("auth_required");
    expect(pollTimerActive).toBe(false);
    const callsBeforeOffline = fetchCalls;

    // Going offline MUST preserve auth_required (NOT overwrite to offline)
    online = false;
    engine.handleOffline();
    expect(engine.getState()).toBe("auth_required");
    expect(pollTimerActive).toBe(false);

    // Coming back online MUST stay auth_required with zero fetches and poll timer still stopped
    online = true;
    await engine.handleOnline();
    expect(engine.getState()).toBe("auth_required");
    expect(pollTimerActive).toBe(false);
    expect(fetchCalls).toBe(callsBeforeOffline);

    engine.stop();
  });
});
