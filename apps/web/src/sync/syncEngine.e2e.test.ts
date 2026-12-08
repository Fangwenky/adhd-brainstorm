// @vitest-environment node
import {
  createTimelineTaskItem,
  type SyncNodeRecord,
  type TimelineTaskNode,
} from "@adhd-brainstorm/shared";
import { afterEach, describe, expect, it } from "vitest";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import { syncNodeRecordToCanvasNode } from "../adapters/storage.js";
import { DEMO_SEED_TIMESTAMP } from "../data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  resetDemoDatasetInStorage,
  seedDemoDatasetIntoStorage,
} from "../persistence/spatialPersistence.js";
import { SyncEngine } from "./syncEngine.js";

interface ApiAppLike {
  fetch(request: Request, env: Record<string, unknown>): Response | Promise<Response>;
}

interface SqliteD1HandleLike {
  readonly db: unknown;
  readonly sqlite: { exec(sql: string): void };
  close(): void;
}

async function loadRealApiHarness(): Promise<{
  createApp: (options?: { now?: () => number }) => ApiAppLike;
  createTestD1Database: () => SqliteD1HandleLike;
}> {
  const apiAppPath = new URL("../../../api/src/app.ts", import.meta.url).pathname;
  const sqliteHelperPath = new URL("../../../api/src/test/sqlite-d1.ts", import.meta.url).pathname;
  const [appMod, sqliteMod] = await Promise.all([
    import(/* @vite-ignore */ apiAppPath),
    import(/* @vite-ignore */ sqliteHelperPath),
  ]);
  return {
    createApp: appMod.createApp as (options?: { now?: () => number }) => ApiAppLike,
    createTestD1Database: sqliteMod.createTestD1Database as () => SqliteD1HandleLike,
  };
}

function createApiFetchBridge(app: ApiAppLike, env: Record<string, unknown>): typeof fetch {
  return async (input, init) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const fullUrl = rawUrl.startsWith("http") ? rawUrl : `https://sync.test${rawUrl}`;
    const request = new Request(fullUrl, init);
    return app.fetch(request, env);
  };
}

function makeNode(
  id: string,
  overrides: Partial<SyncNodeRecord> = {},
): Omit<
  SyncNodeRecord,
  "created_at" | "updated_at" | "deleted_at" | "client_rev" | "client_id" | "seq"
> &
  Partial<SyncNodeRecord> {
  return {
    id,
    workspace_id: "ws-e2e",
    kind: "ai_branch",
    parent_id: null,
    x: 0,
    y: 0,
    width: 360,
    height: null,
    title: `Title ${id}`,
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

describe("SyncEngine real end-to-end integration against apps/api + SQLite D1", () => {
  const openHandles: SqliteD1HandleLike[] = [];

  afterEach(() => {
    while (openHandles.length > 0) {
      openHandles.pop()?.close();
    }
  });

  it("syncs two real SyncEngine clients through /api/auth/* and /api/sync/{push,pull,snapshot} including LWW conflict, tombstone propagation, and 410 Gone resync", async () => {
    const { createApp, createTestD1Database } = await loadRealApiHarness();
    const d1 = createTestD1Database();
    openHandles.push(d1);

    let serverClock = 1_700_000_000_000;
    const app = createApp({ now: () => serverClock });
    const env = { DB: d1.db };
    const apiFetch = createApiFetchBridge(app, env);

    // 1. Bootstrap real owner auth via POST /api/auth/setup (desktop Bearer token mode)
    const setupRes = await apiFetch("https://sync.test/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "owner-e2e-password-123", client: "desktop" }),
    });
    expect(setupRes.status).toBe(201);
    const setupJson = (await setupRes.json()) as { ok: boolean; token: string };
    expect(setupJson.ok).toBe(true);
    expect(setupJson.token.length).toBeGreaterThan(10);

    const authHeaders = () => ({ Authorization: `Bearer ${setupJson.token}` });

    // 2. Wire Client A and Client B against the real API
    let clockA = 1_700_000_001_000;
    let clockB = 1_700_000_002_000;
    const storageA = new MemoryStorage({ clientId: "client-a", now: () => (clockA += 100) });
    const storageB = new MemoryStorage({ clientId: "client-b", now: () => (clockB += 100) });

    const clientA = new SyncEngine({
      storage: storageA,
      apiBaseUrl: "https://sync.test",
      fetchImpl: apiFetch,
      getAuthHeaders: authHeaders,
      credentials: "omit",
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    const clientB = new SyncEngine({
      storage: storageB,
      apiBaseUrl: "https://sync.test",
      fetchImpl: apiFetch,
      getAuthHeaders: authHeaders,
      credentials: "omit",
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });

    await clientA.start();
    await clientB.start();

    // 3. Client A creates workspace + node + local_only profile (must NOT leak to cloud)
    await storageA.putEntity("workspaces", {
      id: "ws-e2e",
      title: "Brainstorm Alpha",
      summary: "E2E workspace",
      x: 10,
      y: 20,
      theme_token: "ink-mono",
      pinned: 0,
      viewport_json: '{"x":0,"y":0,"zoom":1}',
    });
    await storageA.putEntity("nodes", makeNode("node-1", { content: "Initial from Client A" }));
    await storageA.putEntity("provider_profiles", {
      id: "cli-local",
      name: "Local Claude CLI",
      adapter_kind: "local_cli",
      base_url: "",
      default_model: "claude",
      config_json: '{"cliBinary":"claude"}',
      encrypted_secret: null,
      sync_scope: "local_only",
    });

    await clientA.flushNow();
    expect(await storageA.countOutbox()).toBe(0);

    // 4. Client B pulls incremental changes and sees workspace + node, but NEVER cli-local
    await clientB.syncNow();
    expect((await storageB.getEntity("workspaces", "ws-e2e"))?.title).toBe("Brainstorm Alpha");
    expect((await storageB.getEntity("nodes", "node-1"))?.content).toBe("Initial from Client A");
    expect(await storageB.getEntity("provider_profiles", "cli-local")).toBeNull();

    // 5. LWW conflict resolution: Client B writes a newer timestamp and pushes first;
    //    Client A writes an older timestamp and pushes -> server returns conflict -> Client A converges!
    clockB = 1_700_000_050_000;
    await storageB.putEntity("nodes", makeNode("node-1", { content: "Winner from Client B" }));
    await clientB.flushNow();

    clockA = 1_700_000_010_000; // older than Client B's 50_000
    await storageA.putEntity("nodes", makeNode("node-1", { content: "Stale from Client A" }));
    await clientA.flushNow();

    expect((await storageA.getEntity("nodes", "node-1"))?.content).toBe("Winner from Client B");
    expect(await storageA.countOutbox()).toBe(0);

    // 6. Tombstone propagation & non-resurrection:
    //    Client B deletes node-1 and pushes; Client A tries to edit node-1 with even newer clock -> rejected!
    await storageB.putEntity("nodes", makeNode("node-2", { content: "Surviving node" }));
    await storageB.deleteEntity("nodes", "node-1");
    await clientB.flushNow();

    clockA = 1_700_000_999_000;
    await storageA.putEntity("nodes", makeNode("node-1", { content: "Resurrection attempt" }));
    await clientA.flushNow();

    const node1OnA = await storageA.getEntity("nodes", "node-1");
    expect(node1OnA?.deleted_at).not.toBeNull();
    expect((await storageA.getEntity("nodes", "node-2"))?.content).toBe("Surviving node");

    // 7. 410 Gone snapshot rebuild:
    //    Advance server `min_valid_seq` past a lagging Client C cursor (0) -> Client C automatically
    //    transitions to `full_resync`, fetches /api/sync/snapshot, and receives only active rows.
    serverClock += 1_000;
    d1.sqlite.exec("UPDATE sync_state SET min_valid_seq = last_seq WHERE id = 1");

    const storageC = new MemoryStorage({ clientId: "client-c" });
    await storageC.putEntity("nodes", makeNode("stale-local-only"), { skipOutbox: true });
    await storageC.setLocalSecret("p-secret", "sk-survives-resync");

    const clientCStates: string[] = [];
    const clientC = new SyncEngine({
      storage: storageC,
      apiBaseUrl: "https://sync.test",
      fetchImpl: apiFetch,
      getAuthHeaders: authHeaders,
      credentials: "omit",
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    clientC.subscribe((event) => {
      if (event.type === "state_changed") {
        clientCStates.push(event.nextState);
      }
    });

    await clientC.start();
    await clientC.syncNow();

    expect(clientCStates).toContain("full_resync");
    expect(clientC.getState()).toBe("idle");
    expect(await storageC.getEntity("nodes", "stale-local-only")).toBeNull();
    // Tombstoned node-1 is omitted from /api/sync/snapshot; surviving node-2 is rebuilt
    expect(await storageC.getEntity("nodes", "node-1")).toBeNull();
    expect((await storageC.getEntity("nodes", "node-2"))?.content).toBe("Surviving node");
    expect((await storageC.getEntity("workspaces", "ws-e2e"))?.title).toBe("Brainstorm Alpha");
    expect(await storageC.getLocalSecret("p-secret")).toBe("sk-survives-resync");
    expect((await storageC.getSyncMeta()).cursor).toBeGreaterThan(0);

    clientA.stop();
    clientB.stop();
    clientC.stop();
  });

  it("preserves Device A's cloud edits to pre-seeded demo node E when Device B seeds demo later and logs in (two-device LWW E2E)", async () => {
    const { createApp, createTestD1Database } = await loadRealApiHarness();
    const d1 = createTestD1Database();
    openHandles.push(d1);

    const T1 = 1_770_000_000_000;
    const T2 = T1 + 10_000;
    let serverClock = T1;
    const app = createApp({ now: () => serverClock });
    const env = { DB: d1.db };
    const apiFetch = createApiFetchBridge(app, env);

    // 1. Setup owner account on real apps/api + SQLite D1 (0001_init.sql)
    const setupRes = await apiFetch("https://sync.test/api/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "two-device-demo-password-123", client: "desktop" }),
    });
    expect(setupRes.status).toBe(201);
    const setupJson = (await setupRes.json()) as { ok: boolean; token: string };
    expect(setupJson.ok).toBe(true);

    // 2. Device A seeds demo at T1, edits pre-seeded timeline node E (adds 4th "doing" task), and pushes to D1
    const clockA = T1;
    const storageA = new MemoryStorage({ clientId: "device-a", now: () => clockA });
    await seedDemoDatasetIntoStorage(storageA);

    const seededEOnA = await storageA.getEntity("nodes", "E");
    expect(seededEOnA).not.toBeNull();
    expect(seededEOnA?.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    expect(await storageA.countOutbox()).toBe(0);

    const domainEOnA = syncNodeRecordToCanvasNode(seededEOnA as SyncNodeRecord) as TimelineTaskNode;
    expect(domainEOnA.kind).toBe("timeline_task");
    expect(domainEOnA.timeline.items).toHaveLength(3);

    const fourthTask = createTimelineTaskItem({
      id: "task-4",
      title: "双设备 LWW 同步回归验证",
      status: "doing",
      startRatio: 0.4,
      endRatio: 0.85,
    });
    const editedE: TimelineTaskNode = {
      ...domainEOnA,
      updatedAt: clockA,
      timeline: {
        ...domainEOnA.timeline,
        items: [...domainEOnA.timeline.items, fourthTask],
      },
    };
    const editResult = await storageA.putEntity("nodes", canvasNodeToSyncInput(editedE));
    expect(editResult.record.updated_at).toBe(T1);
    expect(editResult.record.updated_at).toBeGreaterThan(DEMO_SEED_TIMESTAMP);
    expect(await storageA.countOutbox()).toBe(1);

    const clientA = new SyncEngine({
      storage: storageA,
      apiBaseUrl: "https://sync.test",
      fetchImpl: apiFetch,
      getAuthHeaders: () => ({ Authorization: `Bearer ${setupJson.token}` }),
      credentials: "omit",
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    await clientA.start();
    await clientA.flushNow();
    expect(await storageA.countOutbox()).toBe(0);

    // 3. Device B boots fresh at a LATER clock T2 = T1 + 10_000, seeds demo BEFORE logging in
    let clockB = T2;
    serverClock = T2;
    const storageB = new MemoryStorage({ clientId: "device-b", now: () => clockB });
    await seedDemoDatasetIntoStorage(storageB);

    const seededEOnB = await storageB.getEntity("nodes", "E");
    expect(seededEOnB).not.toBeNull();
    expect(seededEOnB?.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    expect(await storageB.countOutbox()).toBe(0);

    // 4. Device B authenticates against the same D1 server and performs first-login pull
    const loginRes = await apiFetch("https://sync.test/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "two-device-demo-password-123", client: "desktop" }),
    });
    expect(loginRes.status).toBe(200);
    const loginJson = (await loginRes.json()) as { ok: boolean; token: string };
    expect(loginJson.ok).toBe(true);

    const clientB = new SyncEngine({
      storage: storageB,
      apiBaseUrl: "https://sync.test",
      fetchImpl: apiFetch,
      getAuthHeaders: () => ({ Authorization: `Bearer ${loginJson.token}` }),
      credentials: "omit",
      pollIntervalMs: 0,
      windowTarget: null,
      documentTarget: null,
    });
    await clientB.start();
    await clientB.syncNow();

    // 5. Assert Device B received Device A's edited node E (all 4 tasks including the new "doing" task)
    const syncedEOnB = await storageB.getEntity("nodes", "E");
    expect(syncedEOnB).not.toBeNull();
    expect(syncedEOnB?.updated_at).toBe(T1);
    const domainEOnB = syncNodeRecordToCanvasNode(syncedEOnB as SyncNodeRecord) as TimelineTaskNode;
    expect(domainEOnB.kind).toBe("timeline_task");
    expect(domainEOnB.timeline.items).toHaveLength(4);
    expect(domainEOnB.timeline.items.find((item) => item.id === "task-4")).toMatchObject({
      title: "双设备 LWW 同步回归验证",
      status: "doing",
    });

    // 6. Explicit resetDemoDatasetInStorage stamps DEMO_SEED_TIMESTAMP (not T2), so real cloud edits still win LWW
    clockB += 5_000;
    await resetDemoDatasetInStorage(storageB);
    const resetEOnB = await storageB.getEntity("nodes", "E");
    expect(resetEOnB?.updated_at).toBe(DEMO_SEED_TIMESTAMP);
    expect(await storageB.countOutbox()).toBe(0);

    clientA.stop();
    clientB.stop();
  });
});
