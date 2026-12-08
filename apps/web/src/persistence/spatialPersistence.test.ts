import {
  createTimelineTaskItem,
  type SyncNodeRecord,
  type TimelineTaskNode,
} from "@adhd-brainstorm/shared";
import { describe, expect, it } from "vitest";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import {
  formatClockLabel,
  prepareLocalEntityWrite,
  syncNodeRecordToCanvasNode,
} from "../adapters/storage.js";
import { createDemoDataset, DEMO_SEED_TIMESTAMP } from "../data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  resetDemoDatasetInStorage,
  seedDemoDatasetIntoStorage,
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
    await seedDemoDatasetIntoStorage(storage, dataset);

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
    expect(await storage.countOutbox()).toBe(1);

    await resetDemoDatasetInStorage(storage, dataset);
    expect(await storage.countOutbox()).toBe(0);
    expect((await storage.getEntity("nodes", "A"))?.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    expect((await storage.getEntity("workspaces", "ws-hub-0"))?.updated_at).toBe(
      DEMO_SEED_TIMESTAMP,
    );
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
});
