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
import { SyncEngine, type SyncEngineState } from "./syncEngine.js";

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
      "edges",
      "local_outbox",
      "local_secrets",
      "nodes",
      "provider_profiles",
      "sync_meta",
      "workspace_links",
      "workspaces",
    ]);
    expect(createdStores.get("nodes")?.indexes).toContain("by_workspace");
    expect(createdStores.get("edges")?.indexes).toContain("by_workspace");
    expect(createdStores.get("local_outbox")?.indexes).toContain("by_enqueued_at");
    await idb.close();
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
});
