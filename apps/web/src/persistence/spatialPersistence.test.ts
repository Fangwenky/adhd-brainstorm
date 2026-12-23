import {
  convertNodeKind,
  createAiBranchNode,
  createNoteNode,
  createSourceSelection,
  createTableNode,
  createTimelineTaskItem,
  createWorkspace,
  type SyncNodeRecord,
  type SyncWorkspaceRecord,
  type TimelineTaskNode,
} from "@adhd-brainstorm/shared";
import { describe, expect, it, vi } from "vitest";
import { IndexedDBStorage } from "../adapters/indexedDbStorage.js";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import {
  formatClockLabel,
  prepareLocalEntityWrite,
  StorageSecurityError,
  sanitizeChatMessageRecord,
  syncNodeRecordToCanvasNode,
} from "../adapters/storage.js";
import { createDemoDataset, DEMO_SEED_TIMESTAMP } from "../data/demoDataset.js";
import {
  DEFAULT_LOCAL_PREFERENCES,
  LOCAL_PREFERENCES_STORAGE_KEY,
  loadLocalPreferences,
  saveLocalPreferences,
} from "./localPreferences.js";
import {
  canvasNodeToSyncInput,
  loadSpatialStateFromStorage,
  migrateLegacyDemoSatellites,
  resetDemoDatasetInStorage,
  seedDemoDatasetIntoStorage,
  syncWorkspaceToDomain,
  workspaceToSyncInput,
} from "./spatialPersistence.js";

describe("spatialPersistence demo seed LWW, insert-if-absent, tombstone safety, and hydration", () => {
  it("preserves pre-populated cloud-edited node E and never resurrects tombstoned demo nodes during seedDemoDatasetIntoStorage", async () => {
    let clock = 1_770_000_050_000;
    const storage = new MemoryStorage({ clientId: "device-b", now: () => clock });
    const dataset = createDemoDataset();
    const demoE = dataset.workspaceContent["ws-hub-0"]?.nodes.find(
      (n): n is TimelineTaskNode => n.id === "E" && n.kind === "timeline_task",
    );
    const demoD = dataset.workspaceContent["ws-hub-0"]?.nodes.find((n) => n.id === "D");
    if (!demoE || !demoD) {
      throw new Error("Expected demo nodes E and D in ws-hub-0");
    }

    // Simulate early Pull writing cloud-edited node E (4 tasks) AND tombstoned node D while workspaces is still empty
    const cloudEditedE: SyncNodeRecord = {
      ...canvasNodeToSyncInput({
        ...demoE,
        timeline: {
          ...demoE.timeline,
          items: [
            ...demoE.timeline.items,
            createTimelineTaskItem({
              id: "task-4",
              title: "云端先落盘的新任务",
              status: "doing",
              startRatio: 0.45,
              endRatio: 0.88,
            }),
          ],
        },
      }),
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: 1_770_000_010_000,
      deleted_at: null,
      client_rev: 2,
      client_id: "device-a",
      seq: 42,
    };

    const tombstonedD: SyncNodeRecord = {
      ...canvasNodeToSyncInput(demoD),
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: 1_770_000_020_000,
      deleted_at: 1_770_000_020_000,
      client_rev: 3,
      client_id: "device-a",
      seq: 43,
    };

    await storage.applyRemoteChanges({ nodes: [cloudEditedE, tombstonedD] }, { nextCursor: 43 });
    expect(await storage.listEntities("workspaces")).toHaveLength(0);

    // Run seedDemoDatasetIntoStorage — MUST insert missing demo records with DEMO_SEED_TIMESTAMP,
    // NEVER overwrite pre-existing cloud node E, and NEVER resurrect tombstoned node D!
    const seedResult = await seedDemoDatasetIntoStorage(storage, dataset);
    expect(seedResult.skippedExistingCount).toBe(2);
    expect(seedResult.insertedCount).toBeGreaterThan(0);

    expect((await storage.listEntities("workspaces")).length).toBeGreaterThan(0);
    expect(await storage.countOutbox()).toBe(0);

    const persistedE = await storage.getEntity("nodes", "E");
    expect(persistedE).not.toBeNull();
    if (!persistedE) {
      throw new Error("Expected node E to remain in storage");
    }
    expect(persistedE.updated_at).toBe(1_770_000_010_000);
    expect(persistedE.seq).toBe(42);
    const hydratedE = syncNodeRecordToCanvasNode(persistedE) as TimelineTaskNode;
    expect(hydratedE.timeline.items).toHaveLength(4);
    expect(hydratedE.timeline.items.find((t) => t.id === "task-4")?.status).toBe("doing");

    const persistedD = await storage.getEntity("nodes", "D");
    expect(persistedD?.deleted_at).toBe(1_770_000_020_000);
    const activeNodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
    expect(activeNodes.some((n) => n.id === "D")).toBe(false);

    // Newly inserted demo sibling node A gets exact DEMO_SEED_TIMESTAMP
    const persistedA = await storage.getEntity("nodes", "A");
    expect(persistedA).not.toBeNull();
    if (!persistedA) {
      throw new Error("Expected node A to be seeded into storage");
    }
    expect(persistedA.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    expect(persistedA.created_at).toBe(DEMO_SEED_TIMESTAMP);

    // Subsequent local user edit to seeded node A advances timestamp monotonically to current clock and enqueues outbox
    clock = 1_770_000_099_000;
    const editedA = await storage.putEntity("nodes", {
      ...persistedA,
      content: "用户真实编辑后的内容",
    });
    expect(editedA.record.updated_at).toBe(1_770_000_099_000);
    expect(editedA.outboxEntry).not.toBeNull();
    expect(await storage.countOutbox()).toBe(1);
  });

  it("preserves explicit historical timestamp in prepareLocalEntityWrite for new skipOutbox records and stamps DEMO_SEED_TIMESTAMP on resetDemoDatasetInStorage", async () => {
    const dataset = createDemoDataset();
    const demoA = dataset.workspaceContent["ws-hub-0"]?.nodes.find((n) => n.id === "A");
    if (!demoA) {
      throw new Error("Expected demo node A in ws-hub-0");
    }
    expect(demoA.createdAt).toBe(DEMO_SEED_TIMESTAMP);
    expect(demoA.updatedAt).toBe(DEMO_SEED_TIMESTAMP);

    // Direct prepareLocalEntityWrite with skipOutbox=true & !existing preserves input.updated_at even when now is later
    const prepared = prepareLocalEntityWrite(
      "nodes",
      canvasNodeToSyncInput(demoA),
      undefined,
      undefined,
      "client-unit",
      1_770_000_999_000,
      true,
    );
    expect(prepared.record.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    expect(prepared.record.created_at).toBe(DEMO_SEED_TIMESTAMP);
    expect(prepared.outboxEntry).toBeNull();

    // Explicit resetDemoDatasetInStorage stamps all entities with DEMO_SEED_TIMESTAMP and keeps outbox drained
    const storage = new MemoryStorage({ clientId: "reset-lww", now: () => 1_770_000_500_000 });
    await seedDemoDatasetIntoStorage(storage, dataset);
    const seededA = await storage.getEntity("nodes", "A");
    if (!seededA) {
      throw new Error("Expected seeded node A");
    }
    await storage.putEntity("nodes", {
      ...seededA,
      content: "临时本地修改",
    });
    await storage.saveChatMessage({
      id: "chat-stale-1",
      workspace_id: "ws-hub-0",
      role: "user",
      content: "重置前残留的聊天记录",
      ops_json: null,
      referenced_node_ids_json: null,
      applied_summary_json: null,
      model: "",
    });
    expect(await storage.listChatMessages("ws-hub-0")).toHaveLength(1);
    expect(await storage.countOutbox()).toBe(2);

    await resetDemoDatasetInStorage(storage, dataset);
    expect(await storage.countOutbox()).toBe(0);
    expect(await storage.listChatMessages("ws-hub-0")).toHaveLength(0);
    expect(await storage.listEntities("chat_messages", { includeDeleted: true })).toHaveLength(0);
    expect((await storage.getEntity("nodes", "A"))?.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    expect((await storage.getEntity("workspaces", "ws-hub-0"))?.updated_at).toBe(
      DEMO_SEED_TIMESTAMP,
    );

    // [v0.6 R2 P2-2] sanitizeChatMessageRecord rejects missing/undefined workspace_id (never coerces to "undefined")
    expect(() =>
      sanitizeChatMessageRecord({
        id: "chat-bad-ws",
        workspace_id: undefined as unknown as string,
        role: "user",
        content: "",
        ops_json: null,
        referenced_node_ids_json: null,
        applied_summary_json: null,
        model: "",
        created_at: 1000,
        updated_at: 1000,
        deleted_at: 1000,
        client_rev: 1,
        client_id: "c1",
        seq: 0,
      }),
    ).toThrow(StorageSecurityError);
  });

  it("replaces stale transient streaming timestampLabels on hydration when aiMeta.status is completed or aborted", () => {
    const completedAt = new Date(2026, 4, 10, 9, 7, 0).getTime();
    const updatedAt = new Date(2026, 4, 10, 16, 45, 0).getTime();

    const makeAiRecord = (
      aiMeta: Record<string, unknown>,
      recordUpdatedAt = updatedAt,
    ): SyncNodeRecord => ({
      id: "ai-reload-test",
      workspace_id: "ws-hub-0",
      kind: "ai_branch",
      parent_id: "A",
      x: 100,
      y: 100,
      width: 400,
      height: null,
      title: "Test Prompt",
      prompt: "Test Prompt",
      content: "Persisted SSE reply",
      summary: "Persisted SSE reply",
      source_selection_json: null,
      timeline_json: null,
      ai_meta_json: JSON.stringify(aiMeta),
      collapsed: 0,
      created_at: completedAt - 5_000,
      updated_at: recordUpdatedAt,
      deleted_at: null,
      client_rev: 2,
      client_id: "device-a",
      seq: 5,
    });

    // Completed with stale "排队中" + completedAt -> uses completedAt HH:MM
    const fromCompletedAt = syncNodeRecordToCanvasNode(
      makeAiRecord({
        providerId: "p-1",
        model: "mock-gpt-4o-stream",
        status: "completed",
        timestampLabel: "排队中",
        completedAt,
      }),
    );
    expect(fromCompletedAt.kind).toBe("ai_branch");
    if (fromCompletedAt.kind === "ai_branch") {
      expect(fromCompletedAt.aiMeta.timestampLabel).toBe(formatClockLabel(completedAt));
      expect(fromCompletedAt.aiMeta.timestampLabel).toBe("09:07");
    }

    // Completed with stale "生成中" / "等待中" / "" and NO completedAt -> falls back to record.updated_at HH:MM
    for (const staleLabel of ["排队中", "生成中", "等待中", ""]) {
      const hydrated = syncNodeRecordToCanvasNode(
        makeAiRecord({
          providerId: "p-1",
          model: "mock-gpt-4o-stream",
          status: "completed",
          timestampLabel: staleLabel,
        }),
      );
      expect(hydrated.kind === "ai_branch" && hydrated.aiMeta.timestampLabel).toBe("16:45");
    }

    // Aborted with stale "排队中" -> falls back to record.updated_at HH:MM
    const abortedHydrated = syncNodeRecordToCanvasNode(
      makeAiRecord({
        providerId: "p-1",
        model: "mock-gpt-4o-stream",
        status: "aborted",
        timestampLabel: "排队中",
      }),
    );
    expect(abortedHydrated.kind === "ai_branch" && abortedHydrated.aiMeta.timestampLabel).toBe(
      "16:45",
    );

    // Active queued/streaming cards keep their transient labels untouched
    const stillQueued = syncNodeRecordToCanvasNode(
      makeAiRecord({
        providerId: "p-1",
        model: "mock-gpt-4o-stream",
        status: "queued",
        timestampLabel: "排队中",
      }),
    );
    expect(stillQueued.kind === "ai_branch" && stillQueued.aiMeta.timestampLabel).toBe("排队中");

    // Existing valid HH:MM label on completed card is preserved
    const validCompleted = syncNodeRecordToCanvasNode(
      makeAiRecord({
        providerId: "p-1",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "14:02",
        completedAt,
      }),
    );
    expect(validCompleted.kind === "ai_branch" && validCompleted.aiMeta.timestampLabel).toBe(
      "14:02",
    );
  });

  it("[PR7 R2 P1-1] enforces atomic onlyIfAbsent in MemoryStorage & IndexedDBStorage and eliminates getEntity->putEntity TOCTOU race", async () => {
    const dataset = createDemoDataset();
    const demoE = dataset.workspaceContent["ws-hub-0"]?.nodes.find(
      (n): n is TimelineTaskNode => n.id === "E" && n.kind === "timeline_task",
    );
    if (!demoE) {
      throw new Error("Expected demo node E in ws-hub-0");
    }

    const cloudEditedE: SyncNodeRecord = {
      ...canvasNodeToSyncInput({
        ...demoE,
        timeline: {
          ...demoE.timeline,
          items: [
            ...demoE.timeline.items,
            createTimelineTaskItem({
              id: "task-concurrent",
              title: "并发拉取落盘的任务",
              status: "doing",
              startRatio: 0.5,
              endRatio: 0.9,
            }),
          ],
        },
      }),
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: 1_770_000_030_000,
      deleted_at: null,
      client_rev: 4,
      client_id: "device-remote",
      seq: 77,
    };

    const makeFakeIdb = () => {
      const stores = new Map<
        string,
        { keyPath: string; rows: Map<string, Record<string, unknown>> }
      >();
      let entityWrites = 0;
      let outboxWrites = 0;
      let outboxDeletes = 0;
      let readwriteTxCount = 0;

      const makeReq = <T>(getValue: () => T) => {
        const req: Record<string, unknown> = { result: undefined, error: null };
        queueMicrotask(() => {
          req.result = getValue();
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req as unknown as IDBRequest<T>;
      };

      const factory = {
        open: () => {
          const openReq: Record<string, unknown> = { result: undefined, error: null };
          queueMicrotask(() => {
            const db = {
              objectStoreNames: { contains: (name: string) => stores.has(name) },
              createObjectStore: (name: string, opts: { keyPath: string }) => {
                if (!stores.has(name)) {
                  stores.set(name, { keyPath: opts.keyPath, rows: new Map() });
                }
                return { createIndex: () => ({}) };
              },
              transaction: (_names: string[], mode?: string) => {
                if (mode === "readwrite") {
                  readwriteTxCount += 1;
                }
                const tx: Record<string, unknown> = {
                  oncomplete: null,
                  onerror: null,
                  onabort: null,
                  error: null,
                  abort: () => {
                    queueMicrotask(() => (tx.onabort as (() => void) | undefined)?.());
                  },
                  objectStore: (storeName: string) => {
                    const store = stores.get(storeName);
                    if (!store) {
                      throw new Error(`Missing store ${storeName}`);
                    }
                    const keyPath = store.keyPath;
                    return {
                      indexNames: { contains: () => false },
                      get: (key: string) => makeReq(() => store.rows.get(key)),
                      getAll: () => makeReq(() => Array.from(store.rows.values())),
                      count: () => makeReq(() => store.rows.size),
                      put: (value: Record<string, unknown>) => {
                        if (storeName === "nodes") entityWrites += 1;
                        if (storeName === "local_outbox") outboxWrites += 1;
                        const key = String(value[keyPath]);
                        store.rows.set(key, { ...value });
                        return makeReq(() => key);
                      },
                      delete: (key: string) => {
                        if (storeName === "local_outbox") outboxDeletes += 1;
                        store.rows.delete(key);
                        return makeReq(() => undefined);
                      },
                      clear: () => {
                        store.rows.clear();
                        return makeReq(() => undefined);
                      },
                    };
                  },
                };
                setTimeout(() => {
                  (tx.oncomplete as (() => void) | undefined)?.();
                }, 0);
                return tx;
              },
              close: () => {},
            };
            openReq.result = db;
            if (stores.size === 0) {
              (openReq.onupgradeneeded as (() => void) | undefined)?.();
            }
            (openReq.onsuccess as (() => void) | undefined)?.();
          });
          return openReq as unknown as IDBOpenDBRequest;
        },
      } as unknown as IDBFactory;

      return {
        factory,
        stores,
        resetCounters: () => {
          entityWrites = 0;
          outboxWrites = 0;
          outboxDeletes = 0;
          readwriteTxCount = 0;
        },
        counts: () => ({ entityWrites, outboxWrites, outboxDeletes, readwriteTxCount }),
      };
    };

    // 1. Direct atomic onlyIfAbsent verification on BOTH MemoryStorage and IndexedDBStorage
    const fakeIdb = makeFakeIdb();
    const adapters = [
      {
        name: "memory",
        storage: new MemoryStorage({
          clientId: "mem-only-if-absent",
          now: () => 1_770_000_999_000,
        }),
      },
      {
        name: "idb",
        storage: new IndexedDBStorage({
          indexedDB: fakeIdb.factory,
          clientId: "idb-only-if-absent",
          now: () => 1_770_000_999_000,
        }),
      },
    ] as const;

    for (const { name, storage } of adapters) {
      await storage.applyRemoteChanges({ nodes: [cloudEditedE] }, { nextCursor: 77 });
      if (name === "idb") {
        fakeIdb.resetCounters();
      }

      const attempt = await storage.putEntity("nodes", canvasNodeToSyncInput(demoE), {
        onlyIfAbsent: true,
        skipOutbox: true,
        now: DEMO_SEED_TIMESTAMP,
      });

      expect(attempt.skipped).toBe(true);
      expect(attempt.outboxEntry).toBeNull();
      expect(attempt.record.updated_at).toBe(1_770_000_030_000);
      expect(attempt.record.seq).toBe(77);
      expect(
        (syncNodeRecordToCanvasNode(attempt.record) as TimelineTaskNode).timeline.items,
      ).toHaveLength(4);

      if (name === "idb") {
        expect(fakeIdb.counts()).toEqual({
          entityWrites: 0,
          outboxWrites: 0,
          outboxDeletes: 0,
          readwriteTxCount: 1,
        });
      }

      const storedAfter = await storage.getEntity("nodes", "E");
      expect(storedAfter?.updated_at).toBe(1_770_000_030_000);
      expect(storedAfter?.seq).toBe(77);
      expect(await storage.countOutbox()).toBe(0);

      // Edge case: only a pending outbox entry exists (no entity row) -> skips cleanly without mutating storage
      if (name === "idb") {
        const outboxStore = fakeIdb.stores.get("local_outbox");
        const orphanOutboxRecord: SyncNodeRecord = {
          ...cloudEditedE,
          id: "orphan-outbox-node",
        };
        outboxStore?.rows.set("nodes:orphan-outbox-node", {
          key: "nodes:orphan-outbox-node",
          opId: "op_orphan",
          entity: "nodes",
          id: "orphan-outbox-node",
          record: orphanOutboxRecord,
          updatedAt: orphanOutboxRecord.updated_at,
          clientRev: orphanOutboxRecord.client_rev,
          deletedAt: null,
          enqueuedAt: orphanOutboxRecord.updated_at,
        });
        fakeIdb.resetCounters();
        const orphanAttempt = await storage.putEntity(
          "nodes",
          canvasNodeToSyncInput({ ...demoE, id: "orphan-outbox-node" }),
          {
            onlyIfAbsent: true,
            skipOutbox: true,
            now: DEMO_SEED_TIMESTAMP,
          },
        );
        expect(orphanAttempt.skipped).toBe(true);
        expect(orphanAttempt.outboxEntry).toBeNull();
        expect(orphanAttempt.record.id).toBe("orphan-outbox-node");
        expect(orphanAttempt.record.updated_at).toBe(1_770_000_030_000);
        expect(fakeIdb.counts()).toEqual({
          entityWrites: 0,
          outboxWrites: 0,
          outboxDeletes: 0,
          readwriteTxCount: 1,
        });
        expect(await storage.getEntity("nodes", "orphan-outbox-node")).toBeNull();
      }

      await storage.close();
    }

    // 2. Concurrent cloud pull inserting node E mid-seed: seedDemoDatasetIntoStorage uses atomic
    // putEntity(..., { onlyIfAbsent: true }) without getEntity->putEntity TOCTOU and reports skippedExistingCount > 0.
    const raceStorage = new MemoryStorage({
      clientId: "race-client",
      now: () => 1_770_000_999_000,
    });
    const getEntitySpy = vi.spyOn(raceStorage, "getEntity");
    const origPut = raceStorage.putEntity.bind(raceStorage);
    let injectedConcurrentCloudE = false;

    vi.spyOn(raceStorage, "putEntity").mockImplementation(async (entity, input, options) => {
      if (entity === "nodes" && input.id === "E" && !injectedConcurrentCloudE) {
        injectedConcurrentCloudE = true;
        // Simulate an early pull committing cloud node E immediately before seed's putEntity executes
        await raceStorage.applyRemoteChanges({ nodes: [cloudEditedE] }, { nextCursor: 77 });
      }
      return origPut(entity, input, options);
    });

    const seedResult = await seedDemoDatasetIntoStorage(raceStorage, dataset);
    expect(getEntitySpy).not.toHaveBeenCalled();
    expect(seedResult.skippedExistingCount).toBe(1);
    expect(seedResult.insertedCount).toBeGreaterThan(0);
    expect(await raceStorage.countOutbox()).toBe(0);

    const persistedE = await raceStorage.getEntity("nodes", "E");
    expect(persistedE).not.toBeNull();
    if (!persistedE) {
      throw new Error("Expected concurrently pulled node E to be preserved");
    }
    expect(persistedE.updated_at).toBe(1_770_000_030_000);
    expect(persistedE.seq).toBe(77);
    expect(
      (syncNodeRecordToCanvasNode(persistedE) as TimelineTaskNode).timeline.items,
    ).toHaveLength(4);
  });

  it("[PR10 R2 P0-1] preserves user-touched legacy satellites (edited node/edge, seq>0, or non-preset ID) and physically purges untouched pure-local satellites with 0 outbox entries & 0 tombstones in MemoryStorage & IndexedDBStorage", async () => {
    const makeFakeIdbFactory = () => {
      const stores = new Map<
        string,
        { keyPath: string; rows: Map<string, Record<string, unknown>> }
      >();
      const makeReq = <T>(getValue: () => T) => {
        const req: Record<string, unknown> = { result: undefined, error: null };
        queueMicrotask(() => {
          req.result = getValue();
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req as unknown as IDBRequest<T>;
      };
      return {
        open: () => {
          const openReq: Record<string, unknown> = { result: undefined, error: null };
          queueMicrotask(() => {
            const db = {
              objectStoreNames: { contains: (name: string) => stores.has(name) },
              createObjectStore: (name: string, opts: { keyPath: string }) => {
                if (!stores.has(name)) {
                  stores.set(name, { keyPath: opts.keyPath, rows: new Map() });
                }
                return { createIndex: () => ({}) };
              },
              transaction: () => {
                const tx: Record<string, unknown> = {
                  oncomplete: null,
                  onerror: null,
                  onabort: null,
                  error: null,
                  abort: () => {
                    queueMicrotask(() => (tx.onabort as (() => void) | undefined)?.());
                  },
                  objectStore: (storeName: string) => {
                    const store = stores.get(storeName);
                    if (!store) throw new Error(`Missing store ${storeName}`);
                    const keyPath = store.keyPath;
                    return {
                      indexNames: { contains: () => false },
                      get: (key: string) => makeReq(() => store.rows.get(key)),
                      getAll: () => makeReq(() => Array.from(store.rows.values())),
                      count: () => makeReq(() => store.rows.size),
                      put: (value: Record<string, unknown>) => {
                        const key = String(value[keyPath]);
                        store.rows.set(key, { ...value });
                        return makeReq(() => key);
                      },
                      delete: (key: string) => {
                        store.rows.delete(key);
                        return makeReq(() => undefined);
                      },
                      clear: () => {
                        store.rows.clear();
                        return makeReq(() => undefined);
                      },
                    };
                  },
                };
                setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 0);
                return tx;
              },
              close: () => {},
            };
            openReq.result = db;
            if (stores.size === 0) {
              (openReq.onupgradeneeded as (() => void) | undefined)?.();
            }
            (openReq.onsuccess as (() => void) | undefined)?.();
          });
          return openReq as unknown as IDBOpenDBRequest;
        },
      } as unknown as IDBFactory;
    };

    const adapters = [
      {
        name: "MemoryStorage",
        storage: new MemoryStorage({ clientId: "p0-1-mem" }),
      },
      {
        name: "IndexedDBStorage",
        storage: new IndexedDBStorage({
          indexedDB: makeFakeIdbFactory(),
          clientId: "p0-1-idb",
        }),
      },
    ] as const;

    const makeSatWs = (
      id: string,
      overrides: Partial<{ updated_at: number; seq: number }> = {},
    ) => ({
      id,
      title: `卫星 ${id}`,
      summary: "",
      x: 100,
      y: 100,
      theme_token: "paper" as const,
      pinned: 0,
      viewport_json: "{}",
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: overrides.updated_at ?? DEMO_SEED_TIMESTAMP,
      deleted_at: null,
      seq: overrides.seq ?? 0,
    });

    const makeSatNode = (
      wsId: string,
      id: string,
      overrides: Partial<{ updated_at: number; deleted_at: number | null; seq: number }> = {},
    ) => ({
      id,
      workspace_id: wsId,
      kind: "note" as const,
      parent_id: null,
      x: 0,
      y: 0,
      width: 340,
      height: null,
      title: "笔记",
      prompt: "",
      content: "内容",
      summary: "内容",
      source_selection_json: null,
      timeline_json: null,
      ai_meta_json: null,
      collapsed: 0,
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: overrides.updated_at ?? DEMO_SEED_TIMESTAMP,
      deleted_at: overrides.deleted_at ?? null,
      seq: overrides.seq ?? 0,
    });

    const makeSatEdge = (
      wsId: string,
      id: string,
      overrides: Partial<{ updated_at: number; seq: number }> = {},
    ) => ({
      id,
      workspace_id: wsId,
      source_node_id: `${wsId}-root`,
      target_node_id: `${wsId}-b1`,
      kind: "branch" as const,
      label: "",
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: overrides.updated_at ?? DEMO_SEED_TIMESTAMP,
      deleted_at: null,
      seq: overrides.seq ?? 0,
    });

    for (const { storage } of adapters) {
      // 1. Completely untouched pure-local satellite ws-0-0 (seq=0, preset node/edge/link) -> MUST be physically purged!
      await storage.putEntity("workspaces", makeSatWs("ws-0-0"), { skipOutbox: true });
      await storage.putEntity("nodes", makeSatNode("ws-0-0", "ws-0-0-root"), { skipOutbox: true });
      await storage.putEntity("edges", makeSatEdge("ws-0-0", "ws-0-0-e1"), { skipOutbox: true });
      await storage.putEntity(
        "workspace_links",
        {
          id: "link-ws-hub-0-ws-0-0",
          source_workspace_id: "ws-hub-0",
          target_workspace_id: "ws-0-0",
          label: "",
          weight: 1,
          created_at: DEMO_SEED_TIMESTAMP,
          updated_at: DEMO_SEED_TIMESTAMP,
          deleted_at: null,
          seq: 0,
        },
        { skipOutbox: true },
      );
      await storage.putEntity(
        "workspace_links",
        {
          id: "weak-link-0",
          source_workspace_id: "ws-hub-0",
          target_workspace_id: "ws-hub-1",
          label: "",
          weight: 0.45,
          created_at: DEMO_SEED_TIMESTAMP,
          updated_at: DEMO_SEED_TIMESTAMP,
          deleted_at: null,
          seq: 0,
        },
        { skipOutbox: true },
      );

      // 2. Satellite ws-0-1: untouched workspace row, BUT contains a user-edited node -> MUST be preserved intact!
      await storage.putEntity("workspaces", makeSatWs("ws-0-1"), { skipOutbox: true });
      await storage.putEntity(
        "nodes",
        makeSatNode("ws-0-1", "ws-0-1-n1", { updated_at: DEMO_SEED_TIMESTAMP + 10_000 }),
        { skipOutbox: true },
      );
      await storage.putEntity(
        "workspace_links",
        {
          id: "link-ws-hub-0-ws-0-1",
          source_workspace_id: "ws-hub-0",
          target_workspace_id: "ws-0-1",
          label: "",
          weight: 1,
          created_at: DEMO_SEED_TIMESTAMP,
          updated_at: DEMO_SEED_TIMESTAMP,
          deleted_at: null,
          seq: 0,
        },
        { skipOutbox: true },
      );

      // 3. Satellite ws-0-2: untouched workspace row, BUT contains a non-preset user-created note ID -> MUST be preserved intact!
      await storage.putEntity("workspaces", makeSatWs("ws-0-2"), { skipOutbox: true });
      await storage.putEntity("nodes", makeSatNode("ws-0-2", "note_user_custom_1"), {
        skipOutbox: true,
      });

      // 4. Satellite ws-0-3: untouched workspace row, BUT contains a cloud-synced edge (seq > 0) -> MUST be preserved intact!
      await storage.putEntity("workspaces", makeSatWs("ws-0-3"), { skipOutbox: true });
      await storage.putEntity("edges", makeSatEdge("ws-0-3", "ws-0-3-e1", { seq: 15 }), {
        skipOutbox: true,
      });

      // 5. Satellite ws-0-4: untouched workspace row, BUT workspace itself has seq > 0 -> MUST be preserved intact!
      await storage.putEntity("workspaces", makeSatWs("ws-0-4", { seq: 8 }), { skipOutbox: true });

      expect(await storage.countOutbox()).toBe(0);

      const purgedCount = await migrateLegacyDemoSatellites(storage);
      // ws-0-0 + ws-0-0-root + ws-0-0-e1 + link-ws-hub-0-ws-0-0 + weak-link-0 = 5 physical purges
      expect(purgedCount).toBe(5);

      // ZERO outbox entries & ZERO tombstones written!
      expect(await storage.countOutbox()).toBe(0);
      expect(await storage.getEntity("workspaces", "ws-0-0")).toBeNull();
      expect(await storage.getEntity("nodes", "ws-0-0-root")).toBeNull();
      expect(await storage.getEntity("edges", "ws-0-0-e1")).toBeNull();
      expect(await storage.getEntity("workspace_links", "link-ws-hub-0-ws-0-0")).toBeNull();
      expect(await storage.getEntity("workspace_links", "weak-link-0")).toBeNull();

      const allWsWithDeleted = await storage.listEntities("workspaces", { includeDeleted: true });
      expect(allWsWithDeleted.some((w) => w.deleted_at !== null)).toBe(false);

      // All 4 user-touched / cloud-synced satellites and their contents & links are preserved intact!
      expect((await storage.getEntity("workspaces", "ws-0-1"))?.deleted_at).toBeNull();
      expect((await storage.getEntity("nodes", "ws-0-1-n1"))?.deleted_at).toBeNull();
      expect(
        (await storage.getEntity("workspace_links", "link-ws-hub-0-ws-0-1"))?.deleted_at,
      ).toBeNull();
      expect((await storage.getEntity("workspaces", "ws-0-2"))?.deleted_at).toBeNull();
      expect((await storage.getEntity("nodes", "note_user_custom_1"))?.deleted_at).toBeNull();
      expect((await storage.getEntity("workspaces", "ws-0-3"))?.deleted_at).toBeNull();
      expect((await storage.getEntity("edges", "ws-0-3-e1"))?.deleted_at).toBeNull();
      expect((await storage.getEntity("workspaces", "ws-0-4"))?.deleted_at).toBeNull();

      await storage.close();
    }
  });

  it("[PR10 R3 P1-1] enforces atomic group precondition in purgeLocalEntities (MemoryStorage & IndexedDBStorage): skips entire satellite group if any record has modified updated_at, seq>0, or pending outbox entry, and never deletes local_outbox", async () => {
    const makeFakeIdbFactory = () => {
      const stores = new Map<
        string,
        { keyPath: string; rows: Map<string, Record<string, unknown>> }
      >();
      let outboxDeletes = 0;

      const makeReq = <T>(getValue: () => T) => {
        const req: Record<string, unknown> = { result: undefined, error: null };
        queueMicrotask(() => {
          req.result = getValue();
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req as unknown as IDBRequest<T>;
      };

      const factory = {
        open: () => {
          const openReq: Record<string, unknown> = { result: undefined, error: null };
          queueMicrotask(() => {
            const db = {
              objectStoreNames: { contains: (name: string) => stores.has(name) },
              createObjectStore: (name: string, opts: { keyPath: string }) => {
                if (!stores.has(name)) {
                  stores.set(name, { keyPath: opts.keyPath, rows: new Map() });
                }
                return { createIndex: () => ({}) };
              },
              transaction: () => {
                const tx: Record<string, unknown> = {
                  oncomplete: null,
                  onerror: null,
                  onabort: null,
                  error: null,
                  abort: () => {
                    queueMicrotask(() => (tx.onabort as (() => void) | undefined)?.());
                  },
                  objectStore: (storeName: string) => {
                    const store = stores.get(storeName);
                    if (!store) throw new Error(`Missing store ${storeName}`);
                    const keyPath = store.keyPath;
                    return {
                      indexNames: { contains: () => false },
                      get: (key: string) => makeReq(() => store.rows.get(key)),
                      getAll: () => makeReq(() => Array.from(store.rows.values())),
                      count: () => makeReq(() => store.rows.size),
                      put: (value: Record<string, unknown>) => {
                        const key = String(value[keyPath]);
                        store.rows.set(key, { ...value });
                        return makeReq(() => key);
                      },
                      delete: (key: string) => {
                        if (storeName === "local_outbox") outboxDeletes += 1;
                        store.rows.delete(key);
                        return makeReq(() => undefined);
                      },
                      clear: () => {
                        store.rows.clear();
                        return makeReq(() => undefined);
                      },
                    };
                  },
                };
                setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 0);
                return tx;
              },
              close: () => {},
            };
            openReq.result = db;
            if (stores.size === 0) {
              (openReq.onupgradeneeded as (() => void) | undefined)?.();
            }
            (openReq.onsuccess as (() => void) | undefined)?.();
          });
          return openReq as unknown as IDBOpenDBRequest;
        },
      } as unknown as IDBFactory;

      return { factory, getOutboxDeletes: () => outboxDeletes };
    };

    const fakeIdb = makeFakeIdbFactory();
    const adapters = [
      {
        name: "MemoryStorage",
        storage: new MemoryStorage({ clientId: "r3-p1-1-mem", now: () => 1_770_000_000_000 }),
      },
      {
        name: "IndexedDBStorage",
        storage: new IndexedDBStorage({
          indexedDB: fakeIdb.factory,
          clientId: "r3-p1-1-idb",
          now: () => 1_770_000_000_000,
        }),
      },
    ] as const;

    const makeWs = (id: string, overrides: Partial<{ updated_at: number; seq: number }> = {}) => ({
      id,
      title: `卫星 ${id}`,
      summary: "",
      x: 100,
      y: 100,
      theme_token: "paper" as const,
      pinned: 0,
      viewport_json: "{}",
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: overrides.updated_at ?? DEMO_SEED_TIMESTAMP,
      deleted_at: null,
      seq: overrides.seq ?? 0,
    });

    const makeNode = (
      wsId: string,
      id: string,
      overrides: Partial<{ updated_at: number; seq: number }> = {},
    ) => ({
      id,
      workspace_id: wsId,
      kind: "note" as const,
      parent_id: null,
      x: 0,
      y: 0,
      width: 340,
      height: null,
      title: "笔记",
      prompt: "",
      content: "内容",
      summary: "内容",
      source_selection_json: null,
      timeline_json: null,
      ai_meta_json: null,
      collapsed: 0,
      created_at: DEMO_SEED_TIMESTAMP,
      updated_at: overrides.updated_at ?? DEMO_SEED_TIMESTAMP,
      deleted_at: null,
      seq: overrides.seq ?? 0,
    });

    for (const { name, storage } of adapters) {
      // Case A: Direct purgeLocalEntities group where node has modified updated_at -> skip ENTIRE group (0 deleted)
      await storage.putEntity("workspaces", makeWs("ws-1-0"), { skipOutbox: true });
      await storage.putEntity(
        "nodes",
        makeNode("ws-1-0", "ws-1-0-root", { updated_at: DEMO_SEED_TIMESTAMP + 5_000 }),
        { skipOutbox: true },
      );
      const purgedA = await storage.purgeLocalEntities(
        [
          { entity: "workspaces", id: "ws-1-0" },
          { entity: "nodes", id: "ws-1-0-root" },
        ],
        { expectedUpdatedAt: DEMO_SEED_TIMESTAMP, onlyIfUntouchedSeed: true },
      );
      expect(purgedA).toBe(0);
      expect(await storage.getEntity("workspaces", "ws-1-0")).not.toBeNull();
      expect(await storage.getEntity("nodes", "ws-1-0-root")).not.toBeNull();

      // Case B: Direct purgeLocalEntities group where node has seq > 0 (early pull) -> skip ENTIRE group (0 deleted)
      await storage.putEntity("workspaces", makeWs("ws-1-1"), { skipOutbox: true });
      await storage.putEntity("nodes", makeNode("ws-1-1", "ws-1-1-root", { seq: 12 }), {
        skipOutbox: true,
      });
      const purgedB = await storage.purgeLocalEntities(
        [
          { entity: "workspaces", id: "ws-1-1" },
          { entity: "nodes", id: "ws-1-1-root" },
        ],
        { expectedUpdatedAt: DEMO_SEED_TIMESTAMP, onlyIfUntouchedSeed: true },
      );
      expect(purgedB).toBe(0);
      expect(await storage.getEntity("workspaces", "ws-1-1")).not.toBeNull();
      expect(await storage.getEntity("nodes", "ws-1-1-root")).not.toBeNull();

      // Case C: Direct purgeLocalEntities group where node is present in local_outbox -> skip ENTIRE group AND preserve local_outbox!
      await storage.putEntity("workspaces", makeWs("ws-1-2"), { skipOutbox: true });
      await storage.putEntity("nodes", makeNode("ws-1-2", "ws-1-2-root"), {
        skipOutbox: false,
        now: DEMO_SEED_TIMESTAMP,
      });
      expect(await storage.countOutbox()).toBe(1);
      const purgedC = await storage.purgeLocalEntities(
        [
          { entity: "workspaces", id: "ws-1-2" },
          { entity: "nodes", id: "ws-1-2-root" },
        ],
        { expectedUpdatedAt: DEMO_SEED_TIMESTAMP, onlyIfUntouchedSeed: true },
      );
      expect(purgedC).toBe(0);
      expect(await storage.getEntity("workspaces", "ws-1-2")).not.toBeNull();
      expect(await storage.getEntity("nodes", "ws-1-2-root")).not.toBeNull();
      expect(await storage.countOutbox()).toBe(1);

      // Case D: TOCTOU race during migrateLegacyDemoSatellites!
      // Both ws-2-0 and ws-2-1 look untouched during listEntities(), then BEFORE purgeLocalEntities runs
      // on ws-2-0, a concurrent user edit writes to ws-2-0-root (creating an outbox entry).
      // -> ws-2-0's ENTIRE group MUST be skipped cleanly (0 rows deleted, outbox intact),
      // while ws-2-1's independent group IS still purged cleanly!
      await storage.putEntity("workspaces", makeWs("ws-2-0"), { skipOutbox: true });
      await storage.putEntity("nodes", makeNode("ws-2-0", "ws-2-0-root"), { skipOutbox: true });
      await storage.putEntity("workspaces", makeWs("ws-2-1"), { skipOutbox: true });
      await storage.putEntity("nodes", makeNode("ws-2-1", "ws-2-1-root"), { skipOutbox: true });

      const origPurge = storage.purgeLocalEntities.bind(storage);
      let injectedRace = false;
      vi.spyOn(storage, "purgeLocalEntities").mockImplementation(async (targets, options) => {
        if (!injectedRace && targets.some((t) => t.id === "ws-2-0")) {
          injectedRace = true;
          // Simulate concurrent user edit landing right between listEntities() and purgeLocalEntities()
          await storage.putEntity(
            "nodes",
            { ...makeNode("ws-2-0", "ws-2-0-root"), content: "并发编辑的新内容" },
            { skipOutbox: false },
          );
        }
        return origPurge(targets, options);
      });

      const migrated = await migrateLegacyDemoSatellites(storage);
      // Only ws-2-1 + ws-2-1-root (2 rows) are purged; ws-2-0 + ws-2-0-root are preserved atomically!
      expect(migrated).toBe(2);
      expect(await storage.getEntity("workspaces", "ws-2-0")).not.toBeNull();
      expect((await storage.getEntity("nodes", "ws-2-0-root"))?.content).toBe("并发编辑的新内容");
      expect(await storage.getEntity("workspaces", "ws-2-1")).toBeNull();
      expect(await storage.getEntity("nodes", "ws-2-1-root")).toBeNull();
      // Both outbox entries (ws-1-2-root + ws-2-0-root) remain strictly untouched!
      expect(await storage.countOutbox()).toBe(2);

      if (name === "IndexedDBStorage") {
        expect(fakeIdb.getOutboxDeletes()).toBe(0);
      }

      await storage.close();
    }
  });

  it("normalizes legacy v0.1 records on read without wiping storage and round-trips v0.2 table/isRoot/defaultCardKind/aiMeta", async () => {
    const storage = new MemoryStorage({ clientId: "v02-compat-client", now: () => 5000 });

    // Simulate legacy v0.1 remote records missing default_card_kind, is_root, and table_json
    const legacyWs: SyncWorkspaceRecord = {
      id: "ws-legacy-v01",
      title: "旧版画布",
      summary: "历史数据",
      x: 10,
      y: 20,
      theme_token: "paper",
      pinned: 0,
      viewport_json: '{"x":0,"y":0,"zoom":0.8}',
      created_at: 1000,
      updated_at: 1000,
      deleted_at: null,
      client_rev: 1,
      client_id: "old-client",
      seq: 5,
    };
    const legacyNode: SyncNodeRecord = {
      id: "node-legacy-v01",
      workspace_id: "ws-legacy-v01",
      kind: "note",
      parent_id: null,
      x: 0,
      y: 0,
      width: 340,
      height: null,
      title: "旧笔记",
      prompt: "",
      content: "旧内容",
      summary: "旧内容",
      source_selection_json: null,
      timeline_json: null,
      ai_meta_json: null,
      collapsed: 0,
      created_at: 1100,
      updated_at: 1100,
      deleted_at: null,
      client_rev: 1,
      client_id: "old-client",
      seq: 6,
    };

    await storage.applyRemoteChanges({
      workspaces: [legacyWs],
      nodes: [legacyNode],
    });

    const readWs = await storage.getEntity("workspaces", "ws-legacy-v01");
    expect(readWs?.default_card_kind).toBe("note");
    const readNode = await storage.getEntity("nodes", "node-legacy-v01");
    expect(readNode?.is_root).toBe(0);
    expect(readNode?.table_json).toBeNull();

    // Write v0.2 entities: workspace with defaultCardKind="table", rooted TableNode, and AI node with keyPoints + cache usage
    const v02Ws = createWorkspace({
      id: "ws-v02",
      title: "v0.2 表格画布",
      defaultCardKind: "table",
      createdAt: 2000,
      updatedAt: 2000,
    });
    const v02Table = createTableNode({
      id: "node-v02-table",
      workspaceId: "ws-v02",
      title: "方案表",
      isRoot: true,
      table: {
        columns: [
          { id: "c1", label: "维度" },
          { id: "c2", label: "结论", align: "right" },
        ],
        rows: [{ id: "r1", cells: { c1: "兼容", c2: "无损" } }],
      },
      createdAt: 2100,
      updatedAt: 2100,
    });
    const v02Ai = createAiBranchNode({
      id: "node-v02-ai",
      workspaceId: "ws-v02",
      prompt: "总结",
      content: "完整正文",
      isRoot: true,
      collapsed: true,
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["要点 1", "要点 2"],
        keyPointsSource: "stream",
        usage: {
          inputTokens: 1000,
          outputTokens: 300,
          cacheReadInputTokens: 800,
          cacheCreationInputTokens: 0,
        },
      },
      createdAt: 2200,
      updatedAt: 2200,
    });

    await storage.putEntity("workspaces", workspaceToSyncInput(v02Ws));
    await storage.putEntity("nodes", canvasNodeToSyncInput(v02Table));
    await storage.putEntity("nodes", canvasNodeToSyncInput(v02Ai));

    const hydrated = await loadSpatialStateFromStorage(storage);
    const loadedLegacyWs = hydrated.workspaces.find((w) => w.id === "ws-legacy-v01");
    expect(loadedLegacyWs?.defaultCardKind).toBe("note");
    const loadedV02Ws = hydrated.workspaces.find((w) => w.id === "ws-v02");
    expect(loadedV02Ws?.defaultCardKind).toBe("table");

    const loadedNodes = hydrated.workspaceContent["ws-v02"]?.nodes ?? [];
    const loadedTable = loadedNodes.find((n) => n.id === "node-v02-table");
    expect(loadedTable?.kind).toBe("table");
    expect(loadedTable?.isRoot).toBe(true);
    if (loadedTable?.kind === "table") {
      expect(loadedTable.table).toEqual(v02Table.table);
    }

    const loadedAi = loadedNodes.find((n) => n.id === "node-v02-ai");
    expect(loadedAi?.kind).toBe("ai_branch");
    expect(loadedAi?.isRoot).toBe(true);
    expect(loadedAi?.collapsed).toBe(true);
    if (loadedAi?.kind === "ai_branch") {
      expect(loadedAi.aiMeta.keyPoints).toEqual(["要点 1", "要点 2"]);
      expect(loadedAi.aiMeta.keyPointsSource).toBe("stream");
      expect(loadedAi.aiMeta.usage).toEqual({
        inputTokens: 1000,
        outputTokens: 300,
        cacheReadInputTokens: 800,
        cacheCreationInputTokens: 0,
      });
    }
  });

  it("[PR11 R2 P2-5/P2-1] normalizes bare legacy v0.1 IndexedDB records read-only (0 write tx, 0 outbox, untouched updated_at) and round-trips ai_branch -> note -> reload -> ai_branch sidecars losslessly", async () => {
    const stores = new Map<
      string,
      { keyPath: string; rows: Map<string, Record<string, unknown>> }
    >();
    let readwriteTxCount = 0;
    let entityPutCount = 0;

    const makeReq = <T>(getValue: () => T) => {
      const req: Record<string, unknown> = { result: undefined, error: null };
      queueMicrotask(() => {
        req.result = getValue();
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req as unknown as IDBRequest<T>;
    };

    const fakeFactory = {
      open: () => {
        const openReq: Record<string, unknown> = { result: undefined, error: null };
        queueMicrotask(() => {
          const db = {
            objectStoreNames: { contains: (name: string) => stores.has(name) },
            createObjectStore: (name: string, opts: { keyPath: string }) => {
              if (!stores.has(name)) {
                stores.set(name, { keyPath: opts.keyPath, rows: new Map() });
              }
              return { createIndex: () => ({}) };
            },
            transaction: (_names: string[], mode?: string) => {
              if (mode === "readwrite") {
                readwriteTxCount += 1;
              }
              const tx: Record<string, unknown> = {
                oncomplete: null,
                onerror: null,
                onabort: null,
                error: null,
                abort: () => {
                  queueMicrotask(() => (tx.onabort as (() => void) | undefined)?.());
                },
                objectStore: (storeName: string) => {
                  const store = stores.get(storeName);
                  if (!store) throw new Error(`Missing store ${storeName}`);
                  const keyPath = store.keyPath;
                  return {
                    indexNames: { contains: () => false },
                    get: (key: string) => makeReq(() => store.rows.get(key)),
                    getAll: () => makeReq(() => Array.from(store.rows.values())),
                    count: () => makeReq(() => store.rows.size),
                    put: (value: Record<string, unknown>) => {
                      entityPutCount += 1;
                      const key = String(value[keyPath]);
                      store.rows.set(key, { ...value });
                      return makeReq(() => key);
                    },
                    delete: (key: string) => {
                      store.rows.delete(key);
                      return makeReq(() => undefined);
                    },
                    clear: () => {
                      store.rows.clear();
                      return makeReq(() => undefined);
                    },
                  };
                },
              };
              setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 0);
              return tx;
            },
            close: () => {},
          };
          openReq.result = db;
          if (stores.size === 0) {
            (openReq.onupgradeneeded as (() => void) | undefined)?.();
          }
          (openReq.onsuccess as (() => void) | undefined)?.();
        });
        return openReq as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;

    const idbStorage = new IndexedDBStorage({
      indexedDB: fakeFactory,
      clientId: "v01-readonly-check",
      now: () => 9_999_999,
    });

    // Open DB once to create object stores, then inject BARE legacy v0.1 rows directly into IDB stores
    // (omitting default_card_kind, is_root, table_json completely — mimicking pre-v0.2 browser storage!)
    await idbStorage.listEntities("workspaces");
    const bareV01WsUpdatedAt = 1_700_000_001_000;
    const bareV01NodeUpdatedAt = 1_700_000_002_000;

    stores.get("workspaces")?.rows.set("ws-bare-v01", {
      id: "ws-bare-v01",
      title: "原生 v0.1 画布",
      summary: "旧摘要",
      x: 0,
      y: 0,
      theme_token: "paper",
      pinned: 0,
      viewport_json: '{"x":0,"y":0,"zoom":0.8}',
      created_at: bareV01WsUpdatedAt,
      updated_at: bareV01WsUpdatedAt,
      deleted_at: null,
      client_rev: 1,
      client_id: "old-device",
      seq: 12,
    });
    stores.get("nodes")?.rows.set("node-bare-v01", {
      id: "node-bare-v01",
      workspace_id: "ws-bare-v01",
      kind: "note",
      parent_id: null,
      x: 10,
      y: 20,
      width: 340,
      height: null,
      title: "原生 v0.1 笔记",
      prompt: "",
      content: "内容",
      summary: "内容",
      source_selection_json: null,
      timeline_json: null,
      ai_meta_json: null,
      collapsed: 0,
      created_at: bareV01NodeUpdatedAt,
      updated_at: bareV01NodeUpdatedAt,
      deleted_at: null,
      client_rev: 1,
      client_id: "old-device",
      seq: 13,
    });

    readwriteTxCount = 0;
    entityPutCount = 0;

    // 1. Read-only hydration & direct entity reads MUST produce 0 write transactions, 0 outbox entries, and untouched updated_at!
    const wsRead = await idbStorage.getEntity("workspaces", "ws-bare-v01");
    const nodeRead = await idbStorage.getEntity("nodes", "node-bare-v01");
    const hydratedV01 = await loadSpatialStateFromStorage(idbStorage);

    expect(readwriteTxCount).toBe(0);
    expect(entityPutCount).toBe(0);
    expect(await idbStorage.countOutbox()).toBe(0);
    expect(wsRead?.default_card_kind).toBe("note");
    expect(wsRead?.updated_at).toBe(bareV01WsUpdatedAt);
    expect(nodeRead?.is_root).toBe(0);
    expect(nodeRead?.table_json).toBeNull();
    expect(nodeRead?.updated_at).toBe(bareV01NodeUpdatedAt);
    expect(hydratedV01.workspaces[0]?.defaultCardKind).toBe("note");
    expect(hydratedV01.workspaceContent["ws-bare-v01"]?.nodes[0]?.isRoot).toBe(false);
    // Underlying raw IDB row updated_at was NEVER modified!
    expect(stores.get("workspaces")?.rows.get("ws-bare-v01")?.updated_at).toBe(bareV01WsUpdatedAt);
    expect(stores.get("nodes")?.rows.get("node-bare-v01")?.updated_at).toBe(bareV01NodeUpdatedAt);

    // 2. onlyIfAbsent return branch ALSO normalizes bare legacy v0.1 records
    const skippedAttempt = await idbStorage.putEntity(
      "nodes",
      canvasNodeToSyncInput(
        createTableNode({ id: "node-bare-v01", workspaceId: "ws-bare-v01", title: "Ignored" }),
      ),
      { onlyIfAbsent: true, skipOutbox: true },
    );
    expect(skippedAttempt.skipped).toBe(true);
    expect(skippedAttempt.record.is_root).toBe(0);
    expect(skippedAttempt.record.table_json).toBeNull();

    // 3. [P2-5/P2-1] ai_branch -> note (with extraAiMeta) -> storage reload -> ai_branch lossless sidecar round-trip!
    const parentNote = createTableNode({
      id: "parent-root",
      workspaceId: "ws-bare-v01",
      title: "父卡片",
      isRoot: true,
    });
    const originalAi = createAiBranchNode({
      id: "ai-sidecar-rt",
      workspaceId: "ws-bare-v01",
      parentId: "parent-root",
      sourceSelection: createSourceSelection({
        sourceNodeId: "parent-root",
        quote: "多巴胺信号",
        startOffset: 0,
        endOffset: 5,
      }),
      prompt: "如何设计低阻力启动？",
      content: "把第一步缩小到 2 分钟并立即给视觉反馈。",
      isRoot: false,
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "11:20",
        keyPoints: ["缩小到 2 分钟", "即时视觉反馈"],
        keyPointsSource: "stream",
        usage: { inputTokens: 900, outputTokens: 210, cacheReadInputTokens: 700 },
      },
      createdAt: 3000,
      updatedAt: 3000,
    });

    const convertedToNote = convertNodeKind(originalAi, "note", { now: 4000 });
    await idbStorage.putEntity("nodes", canvasNodeToSyncInput(parentNote));
    await idbStorage.putEntity(
      "nodes",
      canvasNodeToSyncInput(convertedToNote, { thinking: "内部推理链摘要" }),
    );

    // Reload completely from storage
    const reloaded = await loadSpatialStateFromStorage(idbStorage);
    const reloadedNote = reloaded.workspaceContent["ws-bare-v01"]?.nodes.find(
      (n) => n.id === "ai-sidecar-rt",
    );
    expect(reloadedNote?.kind).toBe("note");
    expect(reloadedNote?.aiMeta?.thinking).toBe("内部推理链摘要");
    expect(reloaded.thinkingByNodeId["ai-sidecar-rt"]).toBe("内部推理链摘要");
    expect(reloadedNote?.aiMeta?.keyPoints).toEqual(["缩小到 2 分钟", "即时视觉反馈"]);
    expect(reloadedNote?.sourceSelection).toEqual(originalAi.sourceSelection);

    // Convert back (legacy targetKind="ai_branch" normalizes to "note" in v0.4) -> 100% lossless!
    if (!reloadedNote) {
      throw new Error("Expected reloaded note node");
    }
    const restoredAi = convertNodeKind(reloadedNote, "ai_branch", { now: 5000 });
    expect(restoredAi.kind).toBe("note");
    expect(restoredAi.prompt).toBe(originalAi.prompt);
    expect(restoredAi.content).toBe(originalAi.content);
    expect(restoredAi.sourceSelection).toEqual(originalAi.sourceSelection);
    expect(restoredAi.aiMeta?.keyPoints).toEqual(originalAi.aiMeta.keyPoints);
    expect(restoredAi.aiMeta?.usage).toEqual(originalAi.aiMeta.usage);
    expect(restoredAi.aiMeta?.thinking).toBe("内部推理链摘要");

    await idbStorage.close();
  });

  it("losslessly persists and hydrates v0.4 unified note nodes (prompt, sourceSelection, aiMeta with editedByUser/keyPoints/usage) and normalizes localPreferences", async () => {
    const storage = new MemoryStorage({ clientId: "client-v04-persist", now: () => 9_000 });
    const ws = createWorkspace({ id: "ws-v04-p", title: "v0.4 持久化画布", createdAt: 1000 });
    expect(ws.defaultCardKind).toBe("note");

    const sel = createSourceSelection({
      sourceNodeId: "parent-note",
      quote: "微步骤锚点",
      startOffset: 3,
      endOffset: 8,
      anchorIndex: 1,
    });
    const parentNote = createNoteNode({
      id: "parent-note",
      workspaceId: ws.id,
      title: "父笔记",
      content: "包含微步骤锚点的正文",
      createdAt: 1100,
    });
    const aiNote = createNoteNode({
      id: "child-ai-note",
      workspaceId: ws.id,
      parentId: "parent-note",
      title: "已充实笔记",
      prompt: "把微步骤锚点展开成行动方案",
      content: "经过用户二次编辑的 AI 回答正文。",
      sourceSelection: sel,
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        thinking: "简短思考链",
        keyPoints: ["行动 1", "行动 2"],
        keyPointsSource: "stream",
        editedByUser: true,
        usage: { inputTokens: 210, outputTokens: 80, cacheReadInputTokens: 150 },
      },
      createdAt: 1200,
    });

    await storage.putEntity("workspaces", workspaceToSyncInput(ws));
    await storage.putEntity("nodes", canvasNodeToSyncInput(parentNote));
    await storage.putEntity("nodes", canvasNodeToSyncInput(aiNote));

    const hydrated = await loadSpatialStateFromStorage(storage);
    const loadedWs = hydrated.workspaces.find((w) => w.id === ws.id);
    expect(loadedWs?.defaultCardKind).toBe("note");

    const loadedChild = hydrated.workspaceContent[ws.id]?.nodes.find(
      (n) => n.id === "child-ai-note",
    );
    expect(loadedChild?.kind).toBe("note");
    expect(loadedChild?.prompt).toBe(aiNote.prompt);
    expect(loadedChild?.content).toBe(aiNote.content);
    expect(loadedChild?.sourceSelection).toEqual(sel);
    expect(loadedChild?.aiMeta).toEqual(aiNote.aiMeta);
    expect(loadedChild?.aiMeta?.editedByUser).toBe(true);
    expect(hydrated.thinkingByNodeId["child-ai-note"]).toBe("简短思考链");

    // syncWorkspaceToDomain defaults missing default_card_kind to "note"
    const wsFromMissingKind = syncWorkspaceToDomain(
      {
        id: "ws-missing-kind",
        title: "缺省默认类型画布",
        summary: "",
        x: 0,
        y: 0,
        theme_token: "paper",
        pinned: 0,
        viewport_json: '{"x":0,"y":0,"zoom":1}',
        created_at: 1000,
        updated_at: 1000,
        deleted_at: null,
        client_rev: 1,
        client_id: "c1",
        seq: 1,
      },
      0,
    );
    expect(wsFromMissingKind.defaultCardKind).toBe("note");

    // prepareLocalEntityWrite defaults missing default_card_kind to "note" on new writes,
    // while preserving explicit legacy "ai_branch" records untouched!
    const preparedNewWs = prepareLocalEntityWrite(
      "workspaces",
      {
        id: "ws-prep-default",
        title: "缺省写入画布",
        summary: "",
        x: 0,
        y: 0,
        theme_token: "paper",
        pinned: 0,
        viewport_json: '{"x":0,"y":0,"zoom":1}',
      },
      undefined,
      undefined,
      "c1",
      10_000,
      false,
    );
    expect(preparedNewWs.record.default_card_kind).toBe("note");

    const legacyAiWsRecord: SyncWorkspaceRecord = {
      id: "ws-legacy-explicit-ai",
      title: "历史 AI 画布",
      summary: "",
      x: 0,
      y: 0,
      theme_token: "paper",
      pinned: 0,
      default_card_kind: "ai_branch",
      viewport_json: '{"x":0,"y":0,"zoom":1}',
      created_at: 1000,
      updated_at: 1000,
      deleted_at: null,
      client_rev: 1,
      client_id: "c1",
      seq: 1,
    };
    await storage.applyRemoteChanges({ workspaces: [legacyAiWsRecord] });
    const readLegacyAiWs = await storage.getEntity("workspaces", "ws-legacy-explicit-ai");
    expect(readLegacyAiWs?.default_card_kind).toBe("ai_branch");

    const preparedUpdateLegacyWs = prepareLocalEntityWrite(
      "workspaces",
      {
        id: "ws-legacy-explicit-ai",
        title: "重命名历史 AI 画布",
        summary: "",
        x: 0,
        y: 0,
        theme_token: "paper",
        pinned: 0,
        viewport_json: '{"x":0,"y":0,"zoom":1}',
      },
      legacyAiWsRecord,
      undefined,
      "c1",
      11_000,
      false,
    );
    expect(preparedUpdateLegacyWs.record.default_card_kind).toBe("ai_branch");

    // localPreferences defaults to "note" and normalizes stored legacy "ai_branch" -> "note"
    expect(DEFAULT_LOCAL_PREFERENCES.defaultNewWorkspaceCardKind).toBe("note");
    const prevRaw = window.localStorage.getItem(LOCAL_PREFERENCES_STORAGE_KEY);
    try {
      window.localStorage.setItem(
        LOCAL_PREFERENCES_STORAGE_KEY,
        JSON.stringify({
          ...DEFAULT_LOCAL_PREFERENCES,
          defaultNewWorkspaceCardKind: "ai_branch",
        }),
      );
      expect(loadLocalPreferences().defaultNewWorkspaceCardKind).toBe("note");

      saveLocalPreferences({
        ...DEFAULT_LOCAL_PREFERENCES,
        defaultNewWorkspaceCardKind: "table",
      });
      expect(loadLocalPreferences().defaultNewWorkspaceCardKind).toBe("table");
    } finally {
      if (prevRaw === null) {
        window.localStorage.removeItem(LOCAL_PREFERENCES_STORAGE_KEY);
      } else {
        window.localStorage.setItem(LOCAL_PREFERENCES_STORAGE_KEY, prevRaw);
      }
    }
  });
});
