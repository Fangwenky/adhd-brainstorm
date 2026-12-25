import type {
  SyncPullResetResponse,
  SyncPullResponse,
  SyncPushResponse,
  SyncSnapshotResponse,
} from "@adhd-brainstorm/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type Bindings, createApp } from "../app.js";
import { createTestD1Database, type TestD1Handle } from "../test/sqlite-d1.js";

describe("local-first incremental sync API (/api/sync/*)", () => {
  const handles: TestD1Handle[] = [];

  async function setupAuthedApi() {
    const handle = createTestD1Database();
    handles.push(handle);
    let nowMs = 1_700_000_000_000;
    const app = createApp({ now: () => nowMs });
    const env: Bindings = {
      DB: handle.db,
      ALLOWED_ORIGINS: "tauri://localhost",
    };

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "sync-owner-password", client: "desktop" }),
      },
      env,
    );
    const { token } = (await setupRes.json()) as { token: string };

    const authHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    };

    return {
      app,
      env,
      handle,
      authHeaders,
      tick: (ms = 1000) => {
        nowMs += ms;
        return nowMs;
      },
    };
  }

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.close();
    }
  });

  it("rejects unauthenticated access to push, pull, and snapshot with 401", async () => {
    const { app, env } = await setupAuthedApi();

    expect(
      (
        await app.request(
          "https://worker.example/api/sync/push",
          { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
          env,
        )
      ).status,
    ).toBe(401);
    expect((await app.request("https://worker.example/api/sync/pull", {}, env)).status).toBe(401);
    expect((await app.request("https://worker.example/api/sync/snapshot", {}, env)).status).toBe(
      401,
    );
  });

  it("rejects batches > 100 operations with 400", async () => {
    const { app, env, authHeaders } = await setupAuthedApi();

    const ops = Array.from({ length: 101 }, (_, i) => ({
      opId: `op-${i}`,
      entity: "workspaces",
      id: `ws-${i}`,
      record: { title: `Workspace ${i}` },
      updatedAt: 1000 + i,
      clientRev: 1,
      deletedAt: null,
    }));

    const res = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ clientId: "client-a", ops }),
      },
      env,
    );
    expect(res.status).toBe(400);
  });

  it("assigns strictly monotonic seq via DB.batch(), enforces idempotent opId, LWW arbitration, and tombstones", async () => {
    const { app, env, authHeaders } = await setupAuthedApi();

    const push1 = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-ws-1",
              entity: "workspaces",
              id: "ws-1",
              record: { title: "Initial Title", x: 10, y: 20 },
              updatedAt: 2000,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-node-1",
              entity: "nodes",
              id: "node-1",
              record: {
                workspace_id: "ws-1",
                kind: "ai_branch",
                title: "Root Branch",
                prompt: "Hello",
                content: "World",
              },
              updatedAt: 2001,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(push1.status).toBe(200);
    const body1 = (await push1.json()) as SyncPushResponse;
    expect(body1.serverSeq).toBe(2);
    expect(body1.accepted).toEqual([
      { opId: "op-ws-1", seq: 1 },
      { opId: "op-node-1", seq: 2 },
    ]);
    expect(body1.conflicts).toEqual([]);

    // Re-submitting the exact same opId is idempotent and does NOT advance serverSeq
    const replay = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-ws-1",
              entity: "workspaces",
              id: "ws-1",
              record: { title: "Should Not Reapply" },
              updatedAt: 9999,
              clientRev: 99,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as SyncPushResponse;
    expect(replayBody.serverSeq).toBe(2);
    expect(replayBody.accepted).toEqual([{ opId: "op-ws-1", seq: 1 }]);
    expect(replayBody.conflicts).toEqual([]);

    // Stale update from client-b loses LWW and returns authoritative serverRecord in conflicts
    const stalePush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-b",
          ops: [
            {
              opId: "op-ws-stale",
              entity: "workspaces",
              id: "ws-1",
              record: { title: "Stale Title" },
              updatedAt: 1999,
              clientRev: 5,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(stalePush.status).toBe(200);
    const staleBody = (await stalePush.json()) as SyncPushResponse;
    expect(staleBody.serverSeq).toBe(2);
    expect(staleBody.accepted).toEqual([]);
    expect(staleBody.conflicts).toHaveLength(1);
    expect(staleBody.conflicts[0]?.opId).toBe("op-ws-stale");
    expect(staleBody.conflicts[0]?.entity).toBe("workspaces");
    expect((staleBody.conflicts[0]?.serverRecord as { title?: string } | undefined)?.title).toBe(
      "Initial Title",
    );

    // Newer tombstone soft-deletes node-1 and propagates in pull (but excluded from snapshot)
    const tombstonePush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-b",
          ops: [
            {
              opId: "op-node-del",
              entity: "nodes",
              id: "node-1",
              record: { workspace_id: "ws-1" },
              updatedAt: 3000,
              clientRev: 2,
              deletedAt: 3000,
            },
          ],
        }),
      },
      env,
    );
    expect(tombstonePush.status).toBe(200);
    const tombstoneBody = (await tombstonePush.json()) as SyncPushResponse;
    expect(tombstoneBody.serverSeq).toBe(3);

    // Pull returns tombstone record
    const pullRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=2&limit=50",
      { headers: authHeaders },
      env,
    );
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as SyncPullResponse;
    expect(pullBody.changes.nodes).toHaveLength(1);
    expect(pullBody.changes.nodes[0]?.id).toBe("node-1");
    expect(pullBody.changes.nodes[0]?.deleted_at).toBe(3000);

    // Snapshot returns only active (non-deleted) records
    const snapRes = await app.request(
      "https://worker.example/api/sync/snapshot",
      { headers: authHeaders },
      env,
    );
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as SyncSnapshotResponse;
    expect(snapBody.headSeq).toBe(3);
    expect(snapBody.changes.workspaces).toHaveLength(1);
    expect(snapBody.changes.nodes).toHaveLength(0);
  });

  it("rejects cyclic branch edges while permitting cyclic cross_link edges", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();

    // Push valid chain A -> B -> C
    const validRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-e1",
              entity: "edges",
              id: "e1",
              record: {
                workspace_id: "ws-1",
                source_node_id: "A",
                target_node_id: "B",
                kind: "branch",
              },
              updatedAt: 1000,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-e2",
              entity: "edges",
              id: "e2",
              record: {
                workspace_id: "ws-1",
                source_node_id: "B",
                target_node_id: "C",
                kind: "branch",
              },
              updatedAt: 1001,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(validRes.status).toBe(200);

    // Closing cycle C -> A as branch must fail with 400 and write nothing
    const cyclicBranch = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-e3-cycle",
              entity: "edges",
              id: "e3",
              record: {
                workspace_id: "ws-1",
                source_node_id: "C",
                target_node_id: "A",
                kind: "branch",
              },
              updatedAt: 1002,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(cyclicBranch.status).toBe(400);

    // Intra-batch cycle X -> Y -> X must also be rejected atomically with zero writes
    const intraBatchCycle = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-xy",
              entity: "edges",
              id: "e-xy",
              record: {
                workspace_id: "ws-2",
                source_node_id: "X",
                target_node_id: "Y",
                kind: "branch",
              },
              updatedAt: 1003,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-yx",
              entity: "edges",
              id: "e-yx",
              record: {
                workspace_id: "ws-2",
                source_node_id: "Y",
                target_node_id: "X",
                kind: "branch",
              },
              updatedAt: 1004,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(intraBatchCycle.status).toBe(400);
    const ws2Count = handle.sqlite
      .prepare("SELECT COUNT(*) as cnt FROM edges WHERE workspace_id = 'ws-2'")
      .get() as { cnt: number };
    expect(ws2Count.cnt).toBe(0);

    // Cyclic cross_link C -> A succeeds cleanly
    const crossLinkCycle = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-cross-cycle",
              entity: "edges",
              id: "e-cross",
              record: {
                workspace_id: "ws-1",
                source_node_id: "C",
                target_node_id: "A",
                kind: "cross_link",
                label: "related",
              },
              updatedAt: 1005,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(crossLinkCycle.status).toBe(200);
  });

  it("hard-rejects local_only and plaintext secret provider_profiles and never stores them in D1", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();

    const forbiddenPayloads = [
      {
        name: "Local CLI",
        adapter_kind: "local_cli",
        sync_scope: "local_only",
      },
      {
        name: "Local CLI camelCase",
        adapter_kind: "local_cli",
        syncScope: "local_only",
      },
      {
        name: "Leak apiKey",
        adapter_kind: "openai_compat",
        sync_scope: "cloud",
        apiKey: "sk-plaintext",
      },
      {
        name: "Leak api_key",
        adapter_kind: "openai_compat",
        sync_scope: "cloud",
        api_key: "sk-plaintext",
      },
      {
        name: "Leak inside config_json",
        adapter_kind: "openai_compat",
        sync_scope: "cloud",
        config_json: JSON.stringify({ accessToken: "tok-plaintext" }),
      },
      {
        name: "Fake encrypted_secret",
        adapter_kind: "openai_compat",
        sync_scope: "cloud",
        encrypted_secret: "sk-raw-key-not-json",
      },
    ];

    for (let i = 0; i < forbiddenPayloads.length; i += 1) {
      const res = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-a",
            ops: [
              {
                opId: `op-bad-prof-${i}`,
                entity: "provider_profiles",
                id: `prof-bad-${i}`,
                record: forbiddenPayloads[i],
                updatedAt: 2000 + i,
                clientRev: 1,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(res.status).toBe(400);
    }

    const rowCount = handle.sqlite
      .prepare("SELECT COUNT(*) as cnt FROM provider_profiles")
      .get() as { cnt: number };
    expect(rowCount.cnt).toBe(0);

    // Valid cloud profile with properly formatted AES-GCM envelope succeeds
    const validRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-good-prof",
              entity: "provider_profiles",
              id: "prof-cloud-1",
              record: {
                name: "OpenAI Cloud",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: JSON.stringify({ temperature: 0.7 }),
                encrypted_secret: JSON.stringify({
                  v: 1,
                  salt: "c2FsdA==",
                  iv: "aXY=",
                  ct: "Y2lwaGVydGV4dA==",
                }),
                sync_scope: "cloud",
              },
              updatedAt: 3000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(validRes.status).toBe(200);
  });

  it("paginates pull deterministically across tables and returns 410 Gone when cursor < min_valid_seq", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();

    // Push 5 records across 4 tables (seqs 1..5)
    const pushRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "p1",
              entity: "workspaces",
              id: "ws-1",
              record: { title: "WS 1" },
              updatedAt: 1001,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "p2",
              entity: "workspaces",
              id: "ws-2",
              record: { title: "WS 2" },
              updatedAt: 1002,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "p3",
              entity: "workspace_links",
              id: "wl-1",
              record: { source_workspace_id: "ws-1", target_workspace_id: "ws-2" },
              updatedAt: 1003,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "p4",
              entity: "nodes",
              id: "n-1",
              record: { workspace_id: "ws-1", kind: "note", title: "N1" },
              updatedAt: 1004,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "p5",
              entity: "edges",
              id: "e-1",
              record: {
                workspace_id: "ws-1",
                source_node_id: "n-1",
                target_node_id: "n-2",
                kind: "branch",
              },
              updatedAt: 1005,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(pushRes.status).toBe(200);

    // Pull with limit=2 until hasMore=false -> expect exact seqs [1,2], [3,4], [5]
    const collectedSeqs: number[] = [];
    let cursor = 0;
    let pages = 0;
    while (true) {
      const res = await app.request(
        `https://worker.example/api/sync/pull?cursor=${cursor}&limit=2`,
        { headers: authHeaders },
        env,
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as SyncPullResponse;
      expect(body.headSeq).toBe(5);
      pages += 1;

      const pageSeqs = [
        ...body.changes.workspaces,
        ...body.changes.workspace_links,
        ...body.changes.nodes,
        ...body.changes.edges,
        ...body.changes.provider_profiles,
      ]
        .map((r) => r.seq)
        .sort((a, b) => a - b);

      collectedSeqs.push(...pageSeqs);
      cursor = body.nextCursor;
      if (!body.hasMore) {
        break;
      }
    }

    expect(pages).toBe(3);
    expect(collectedSeqs).toEqual([1, 2, 3, 4, 5]);
    expect(cursor).toBe(5);

    // Simulate tombstone compaction advancing min_valid_seq to 3 -> cursor=1 gets 410 Gone
    handle.sqlite.exec("UPDATE sync_state SET min_valid_seq = 3 WHERE id = 1");
    const goneRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=1&limit=200",
      { headers: authHeaders },
      env,
    );
    expect(goneRes.status).toBe(410);
    const goneBody = (await goneRes.json()) as SyncPullResetResponse;
    expect(goneBody).toEqual({ resetRequired: true, headSeq: 5 });
  });

  it("enforces tombstone non-resurrection even when incoming non-deleted op has a newer timestamp", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();

    // Create and then tombstone ws-tomb
    const createAndDelete = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-tomb-create",
              entity: "workspaces",
              id: "ws-tomb",
              record: { title: "Ephemeral Workspace" },
              updatedAt: 1000,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-tomb-delete",
              entity: "workspaces",
              id: "ws-tomb",
              record: { title: "Ephemeral Workspace" },
              updatedAt: 2000,
              clientRev: 2,
              deletedAt: 2000,
            },
          ],
        }),
      },
      env,
    );
    expect(createAndDelete.status).toBe(200);

    // Newer non-deleted op MUST NOT resurrect the tombstoned workspace
    const resurrectRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-b",
          ops: [
            {
              opId: "op-tomb-resurrect",
              entity: "workspaces",
              id: "ws-tomb",
              record: { title: "Zombie Title" },
              updatedAt: 9999,
              clientRev: 99,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(resurrectRes.status).toBe(200);
    const resurrectBody = (await resurrectRes.json()) as SyncPushResponse;
    expect(resurrectBody.serverSeq).toBe(2);
    expect(resurrectBody.accepted).toEqual([]);
    expect(resurrectBody.conflicts).toHaveLength(1);
    expect(resurrectBody.conflicts[0]?.opId).toBe("op-tomb-resurrect");
    expect(resurrectBody.conflicts[0]?.serverRecord.deleted_at).toBe(2000);

    // Verify DB row stayed deleted and sync_ops_seen was not polluted
    const dbRow = handle.sqlite
      .prepare("SELECT deleted_at, title FROM workspaces WHERE id = 'ws-tomb'")
      .get() as { deleted_at: number | null; title: string };
    expect(dbRow.deleted_at).toBe(2000);
    expect(dbRow.title).toBe("Ephemeral Workspace");

    const seenRow = handle.sqlite
      .prepare("SELECT op_id FROM sync_ops_seen WHERE op_id = 'op-tomb-resurrect'")
      .get();
    expect(seenRow).toBeUndefined();
  });

  it("handles concurrent LWW-losing pushes (meta.changes === 0) without accepting, bumping last_seq, or polluting sync_ops_seen", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();

    // Seed ws-race at updatedAt = 1000 (seq = 1)
    const seedRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-race-seed",
              entity: "workspaces",
              id: "ws-race",
              record: { title: "v1" },
              updatedAt: 1000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(seedRes.status).toBe(200);

    // Wrap env.DB so a concurrent winner commits right before the losing request's db.batch() executes!
    let injectedConcurrentWinner = false;
    const racingDb = {
      prepare: (query: string) => handle.db.prepare(query),
      exec: (query: string) => handle.db.exec(query),
      withSession: () => handle.db.withSession(),
      dump: () => handle.db.dump(),
      batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
        if (!injectedConcurrentWinner) {
          injectedConcurrentWinner = true;
          // Concurrent winner updates ws-race to updatedAt=5000, seq=2 BEFORE losing batch runs
          handle.sqlite.exec(
            `UPDATE sync_state SET last_seq = 2 WHERE id = 1;
             UPDATE workspaces SET title = 'Concurrent Winner', updated_at = 5000, client_rev = 5, client_id = 'client-win', seq = 2 WHERE id = 'ws-race';
             INSERT INTO sync_ops_seen (op_id, applied_seq, created_at) VALUES ('op-concurrent-win', 2, 1700000000000);`,
          );
        }
        return handle.db.batch<T>(statements);
      },
    } as unknown as D1Database;

    // Losing op has updatedAt=2000 (beats v1=1000 in pre-check, but loses to concurrent winner=5000 in SQL)
    const raceRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-lose",
          ops: [
            {
              opId: "op-concurrent-lose",
              entity: "workspaces",
              id: "ws-race",
              record: { title: "Stale Concurrent Loser" },
              updatedAt: 2000,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      { ...env, DB: racingDb },
    );

    expect(raceRes.status).toBe(200);
    const raceBody = (await raceRes.json()) as SyncPushResponse;
    expect(raceBody.serverSeq).toBe(2);
    expect(raceBody.accepted).toEqual([]);
    expect(raceBody.conflicts).toHaveLength(1);
    expect(raceBody.conflicts[0]?.opId).toBe("op-concurrent-lose");
    expect((raceBody.conflicts[0]?.serverRecord as { title?: string } | undefined)?.title).toBe(
      "Concurrent Winner",
    );
    expect(raceBody.conflicts[0]?.serverRecord.seq).toBe(2);

    // sync_state.last_seq must NOT have been spuriously bumped to 3
    const stateRow = handle.sqlite
      .prepare("SELECT last_seq FROM sync_state WHERE id = 1")
      .get() as { last_seq: number };
    expect(stateRow.last_seq).toBe(2);

    // sync_ops_seen must NOT be polluted with the losing opId
    const seenLoser = handle.sqlite
      .prepare("SELECT op_id FROM sync_ops_seen WHERE op_id = 'op-concurrent-lose'")
      .get();
    expect(seenLoser).toBeUndefined();

    // Concurrent tombstone race: a tombstone commits between read and batch() -> SQL backstop blocks resurrection!
    let injectedTombstone = false;
    const tombstoneRacingDb = {
      prepare: (query: string) => handle.db.prepare(query),
      exec: (query: string) => handle.db.exec(query),
      withSession: () => handle.db.withSession(),
      dump: () => handle.db.dump(),
      batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
        if (!injectedTombstone) {
          injectedTombstone = true;
          handle.sqlite.exec(
            `UPDATE sync_state SET last_seq = 3 WHERE id = 1;
             UPDATE workspaces SET deleted_at = 6000, updated_at = 6000, client_rev = 6, client_id = 'client-del', seq = 3 WHERE id = 'ws-race';
             INSERT INTO sync_ops_seen (op_id, applied_seq, created_at) VALUES ('op-concurrent-tomb', 3, 1700000000000);`,
          );
        }
        return handle.db.batch<T>(statements);
      },
    } as unknown as D1Database;

    const tombRaceRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-resurrect",
          ops: [
            {
              opId: "op-concurrent-resurrect",
              entity: "workspaces",
              id: "ws-race",
              record: { title: "Concurrent Zombie" },
              updatedAt: 9999,
              clientRev: 99,
              deletedAt: null,
            },
          ],
        }),
      },
      { ...env, DB: tombstoneRacingDb },
    );
    expect(tombRaceRes.status).toBe(200);
    const tombRaceBody = (await tombRaceRes.json()) as SyncPushResponse;
    expect(tombRaceBody.serverSeq).toBe(3);
    expect(tombRaceBody.accepted).toEqual([]);
    expect(tombRaceBody.conflicts).toHaveLength(1);
    expect(tombRaceBody.conflicts[0]?.opId).toBe("op-concurrent-resurrect");
    expect(tombRaceBody.conflicts[0]?.serverRecord.deleted_at).toBe(6000);

    // Concurrent idempotent replay race: same opId commits between read and batch() -> accepted with original seq, last_seq NOT bumped
    let injectedReplay = false;
    const replayRacingDb = {
      prepare: (query: string) => handle.db.prepare(query),
      exec: (query: string) => handle.db.exec(query),
      withSession: () => handle.db.withSession(),
      dump: () => handle.db.dump(),
      batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
        if (!injectedReplay) {
          injectedReplay = true;
          handle.sqlite.exec(
            `UPDATE sync_state SET last_seq = 4 WHERE id = 1;
             INSERT INTO workspaces (id, title, summary, x, y, theme_token, pinned, viewport_json, created_at, updated_at, deleted_at, client_rev, client_id, seq)
             VALUES ('ws-replay-race', 'First', '', 0, 0, 'ink-mono', 0, '{"x":0,"y":0,"zoom":1}', 7000, 7000, NULL, 1, 'client-a', 4);
             INSERT INTO sync_ops_seen (op_id, applied_seq, created_at) VALUES ('op-replay-race', 4, 1700000000000);`,
          );
        }
        return handle.db.batch<T>(statements);
      },
    } as unknown as D1Database;

    const replayRaceRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-replay-race",
              entity: "workspaces",
              id: "ws-replay-race",
              record: { title: "First" },
              updatedAt: 7000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      { ...env, DB: replayRacingDb },
    );
    expect(replayRaceRes.status).toBe(200);
    const replayRaceBody = (await replayRaceRes.json()) as SyncPushResponse;
    expect(replayRaceBody.serverSeq).toBe(4);
    expect(replayRaceBody.accepted).toEqual([{ opId: "op-replay-race", seq: 4 }]);
    expect(replayRaceBody.conflicts).toEqual([]);
  });

  it("hard-rejects local_cli profiles omitting sync_scope and 9-level deeply nested provider_profiles", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();

    let deeplyNested: Record<string, unknown> = { benign: "value" };
    for (let i = 0; i < 9; i += 1) {
      deeplyNested = { nested: deeplyNested };
    }

    const rejectedRecords = [
      // local_cli omitting sync_scope defaults to local_only -> rejected
      {
        name: "Local CLI Default Scope",
        adapter_kind: "local_cli",
      },
      // local_cli explicitly claiming cloud -> still rejected
      {
        name: "Local CLI Spoofed Cloud",
        adapter_kind: "local_cli",
        sync_scope: "cloud",
      },
      // 9-level nested object fails closed in containsPlaintextSecretField -> rejected
      {
        name: "Deeply Nested Config",
        adapter_kind: "openai_compat",
        sync_scope: "cloud",
        config: deeplyNested,
      },
    ];

    for (let i = 0; i < rejectedRecords.length; i += 1) {
      const res = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-a",
            ops: [
              {
                opId: `op-reject-p16-${i}`,
                entity: "provider_profiles",
                id: `prof-p16-${i}`,
                record: rejectedRecords[i],
                updatedAt: 5000 + i,
                clientRev: 1,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(res.status).toBe(400);
    }

    const cntRow = handle.sqlite.prepare("SELECT COUNT(*) as cnt FROM provider_profiles").get() as {
      cnt: number;
    };
    expect(cntRow.cnt).toBe(0);
  });

  it("enforces intra-batch invariants: record.id === op.id, JSON object shapes, sourceNodeId === parent_id, deduplicated accepted, and conflict seq backfill", async () => {
    const { app, env, authHeaders } = await setupAuthedApi();

    // 1. Non-JSON Content-Type rejected with 415
    const badCt = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: {
          authorization: authHeaders.authorization,
          "content-type": "text/plain",
        },
        body: "{}",
      },
      env,
    );
    expect(badCt.status).toBe(415);

    // 2. Mismatched record.id !== op.id rejected with 400
    const badId = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-bad-id",
              entity: "workspaces",
              id: "ws-expected",
              record: { id: "ws-other", title: "Mismatch" },
              updatedAt: 1000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(badId.status).toBe(400);

    // 3. Scalar JSON payloads rejected where JSON object is required
    for (const badJson of ['"hello"', "123", "true", "null", "[1,2,3]"]) {
      const scalarRes = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-a",
            ops: [
              {
                opId: `op-scalar-${badJson}`,
                entity: "workspaces",
                id: "ws-scalar",
                record: { title: "Bad Viewport", viewport_json: badJson },
                updatedAt: 1000,
                clientRev: 1,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(scalarRes.status).toBe(400);
    }

    // 4. source_selection_json.sourceNodeId !== parent_id rejected with 400
    const badSelection = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-bad-sel",
              entity: "nodes",
              id: "node-child",
              record: {
                workspace_id: "ws-1",
                kind: "ai_branch",
                parent_id: "node-parent-a",
                source_selection_json: JSON.stringify({
                  sourceNodeId: "node-parent-b",
                  quote: "mismatch",
                  startOffset: 0,
                  endOffset: 8,
                }),
              },
              updatedAt: 1000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(badSelection.status).toBe(400);

    // 5. Intra-batch duplicate opId deduplicated & intra-batch conflict gets real assigned serverRecord.seq
    const batchRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-intra-win",
              entity: "workspaces",
              id: "ws-intra",
              record: { id: "ws-intra", title: "Winning Intra-Batch" },
              updatedAt: 3000,
              clientRev: 2,
              deletedAt: null,
            },
            // Duplicate of new opId in same batch
            {
              opId: "op-intra-win",
              entity: "workspaces",
              id: "ws-intra",
              record: { id: "ws-intra", title: "Winning Intra-Batch" },
              updatedAt: 3000,
              clientRev: 2,
              deletedAt: null,
            },
            // Stale op against ws-intra in the SAME batch -> must return backfilled real seq = 1
            {
              opId: "op-intra-lose",
              entity: "workspaces",
              id: "ws-intra",
              record: { id: "ws-intra", title: "Losing Intra-Batch" },
              updatedAt: 2000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(batchRes.status).toBe(200);
    const batchBody = (await batchRes.json()) as SyncPushResponse;
    expect(batchBody.serverSeq).toBe(1);
    expect(batchBody.accepted).toEqual([{ opId: "op-intra-win", seq: 1 }]);
    expect(batchBody.conflicts).toHaveLength(1);
    expect(batchBody.conflicts[0]?.opId).toBe("op-intra-lose");
    expect(batchBody.conflicts[0]?.serverRecord.seq).toBe(1);

    // Replaying an ALREADY-seen opId twice inside a single batch also deduplicates accepted[]
    const replayDupRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-intra-win",
              entity: "workspaces",
              id: "ws-intra",
              record: { title: "Winning Intra-Batch" },
              updatedAt: 3000,
              clientRev: 2,
              deletedAt: null,
            },
            {
              opId: "op-intra-win",
              entity: "workspaces",
              id: "ws-intra",
              record: { title: "Winning Intra-Batch" },
              updatedAt: 3000,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(replayDupRes.status).toBe(200);
    const replayDupBody = (await replayDupRes.json()) as SyncPushResponse;
    expect(replayDupBody.accepted).toEqual([{ opId: "op-intra-win", seq: 1 }]);
  });

  it("preserves explicit snake_case null clears on nullable node fields without falling back to existing values", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();

    // 1. Seed a node with non-null parent_id, height, source_selection_json, timeline_json, ai_meta_json
    const seedRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-node-null-seed",
              entity: "nodes",
              id: "node-nullable-1",
              record: {
                workspace_id: "ws-1",
                kind: "ai_branch",
                parent_id: "p1",
                height: 420,
                title: "Seeded Child",
                source_selection_json: JSON.stringify({
                  sourceNodeId: "p1",
                  quote: "selected text",
                  startOffset: 0,
                  endOffset: 13,
                }),
                timeline_json: JSON.stringify({ status: "in_progress", priority: "high" }),
                ai_meta_json: JSON.stringify({ model: "gpt-4o", tokens: 120 }),
              },
              updatedAt: 1000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(seedRes.status).toBe(200);
    const seedBody = (await seedRes.json()) as SyncPushResponse;
    expect(seedBody.accepted).toEqual([{ opId: "op-node-null-seed", seq: 1 }]);

    // 2. Reparent to "p2" and explicitly clear source_selection_json via snake_case null
    //    (must NOT fall back to existing source_selection_json referencing "p1" and 400!)
    const reparentRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-node-reparent-clear-sel",
              entity: "nodes",
              id: "node-nullable-1",
              record: {
                parent_id: "p2",
                source_selection_json: null,
              },
              updatedAt: 2000,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(reparentRes.status).toBe(200);
    const reparentBody = (await reparentRes.json()) as SyncPushResponse;
    expect(reparentBody.accepted).toEqual([{ opId: "op-node-reparent-clear-sel", seq: 2 }]);

    const afterReparent = handle.sqlite
      .prepare(
        "SELECT parent_id, height, source_selection_json, timeline_json, ai_meta_json FROM nodes WHERE id = 'node-nullable-1'",
      )
      .get() as {
      parent_id: string | null;
      height: number | null;
      source_selection_json: string | null;
      timeline_json: string | null;
      ai_meta_json: string | null;
    };
    expect(afterReparent.parent_id).toBe("p2");
    expect(afterReparent.source_selection_json).toBeNull();
    // Omitted nullable fields remain preserved
    expect(afterReparent.height).toBe(420);
    expect(afterReparent.timeline_json).toBe(
      JSON.stringify({ status: "in_progress", priority: "high" }),
    );
    expect(afterReparent.ai_meta_json).toBe(JSON.stringify({ model: "gpt-4o", tokens: 120 }));

    // 3. Clear all nullable columns via explicit snake_case null
    const clearAllRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-node-clear-all-nulls",
              entity: "nodes",
              id: "node-nullable-1",
              record: {
                parent_id: null,
                height: null,
                source_selection_json: null,
                timeline_json: null,
                ai_meta_json: null,
              },
              updatedAt: 3000,
              clientRev: 3,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(clearAllRes.status).toBe(200);
    const clearAllBody = (await clearAllRes.json()) as SyncPushResponse;
    expect(clearAllBody.accepted).toEqual([{ opId: "op-node-clear-all-nulls", seq: 3 }]);

    const afterClearAll = handle.sqlite
      .prepare(
        "SELECT parent_id, height, source_selection_json, timeline_json, ai_meta_json FROM nodes WHERE id = 'node-nullable-1'",
      )
      .get() as {
      parent_id: string | null;
      height: number | null;
      source_selection_json: string | null;
      timeline_json: string | null;
      ai_meta_json: string | null;
    };
    expect(afterClearAll).toEqual({
      parent_id: null,
      height: null,
      source_selection_json: null,
      timeline_json: null,
      ai_meta_json: null,
    });

    // 4. Explicit null on non-nullable JSON object field (viewport_json) is rejected with 400 rather than swallowed
    const nullViewportRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-ws-null-viewport",
              entity: "workspaces",
              id: "ws-null-vp",
              record: { title: "Null VP", viewport_json: null },
              updatedAt: 4000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(nullViewportRes.status).toBe(400);
  });

  it("[PR17 R2 P0-1] rejects v2 provider_profiles with mismatched/old vault salt (even with higher updated_at) while permitting v1, null, and tombstones", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();

    // Read the server's active auth_vault_salt
    const saltRow = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_vault_salt'")
      .get() as { value: string };
    const currentSalt = saltRow.value;
    expect(currentSalt).toBeTruthy();

    const oldSalt = btoa("old-retired-vault-salt-32-bytes!");
    expect(oldSalt).not.toBe(currentSalt);

    const validV2Envelope = JSON.stringify({
      v: 2,
      salt: currentSalt,
      iv: "MTIzNDU2Nzg5MDEy",
      ct: "Y2lwaGVydGV4dC1jdXJyZW50LXNhbHQ=",
    });
    const staleV2Envelope = JSON.stringify({
      v: 2,
      salt: oldSalt,
      iv: "MTIzNDU2Nzg5MDEy",
      ct: "Y2lwaGVydGV4dC1vbGQtc2FsdA==",
    });
    const legacyV1Envelope = JSON.stringify({
      v: 1,
      salt: oldSalt,
      iv: "MTIzNDU2Nzg5MDEy",
      ct: "Y2lwaGVydGV4dC12MS1sZWdhY3k=",
    });

    // 1. Push valid current-salt v2 profile -> 200 OK
    const initialPush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-v2-current",
              entity: "provider_profiles",
              id: "prof-v2-1",
              record: {
                name: "OpenAI V2",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: validV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 5_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(initialPush.status).toBe(200);

    // 2. Adversarial push with OLD salt + HIGHER updatedAt (999_999) -> MUST fail closed with 409!
    const stalePush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-stale",
          ops: [
            {
              opId: "op-v2-stale-overwrite",
              entity: "provider_profiles",
              id: "prof-v2-1",
              record: {
                name: "OpenAI V2 Stale",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: staleV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 999_999,
              clientRev: 99,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(stalePush.status).toBe(409);

    // Active current-salt v2 ciphertext in D1 MUST remain untouched!
    const dbRow = handle.sqlite
      .prepare("SELECT encrypted_secret, updated_at FROM provider_profiles WHERE id = 'prof-v2-1'")
      .get() as { encrypted_secret: string; updated_at: number };
    expect(dbRow.encrypted_secret).toBe(validV2Envelope);
    expect(dbRow.updated_at).toBe(5_000);

    // 3. v1 legacy envelope and encrypted_secret === null remain accepted
    const compatPush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-v1-compat",
              entity: "provider_profiles",
              id: "prof-v1-legacy",
              record: {
                name: "Legacy V1",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: legacyV1Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 5_100,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-null-secret",
              entity: "provider_profiles",
              id: "prof-no-secret",
              record: {
                name: "No Secret",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: null,
                sync_scope: "cloud",
              },
              updatedAt: 5_200,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(compatPush.status).toBe(200);

    // 4. Tombstone delete with stale v2 envelope is still permitted (deleted_at !== null)
    const tombPush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-v2-tombstone",
              entity: "provider_profiles",
              id: "prof-v2-1",
              record: {
                name: "OpenAI V2",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: staleV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 6_000,
              clientRev: 2,
              deletedAt: 6_000,
            },
          ],
        }),
      },
      env,
    );
    expect(tombPush.status).toBe(200);
  });

  it("[PR17 R2 P1-1 & P2-3] returns 410 on pull cursor > headSeq, short-circuits cursor === headSeq, and accepts user_settings tombstones with '{}' or ''", async () => {
    const { app, env, authHeaders } = await setupAuthedApi();

    // Push 1 workspace (headSeq = 1)
    const pushRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-ws-head",
              entity: "workspaces",
              id: "ws-head",
              record: { title: "Head WS" },
              updatedAt: 1_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(pushRes.status).toBe(200);

    // cursor === headSeq (1) -> 200 short-circuit with empty changes
    const caughtUpRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=1&limit=200",
      { headers: authHeaders },
      env,
    );
    expect(caughtUpRes.status).toBe(200);
    const caughtUpBody = (await caughtUpRes.json()) as SyncPullResponse;
    expect(caughtUpBody).toEqual({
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
        chat_messages: [],
      },
    });

    // cursor > headSeq (99 > 1) -> MUST return 410 { resetRequired: true, headSeq: 1 }!
    const futureCursorRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=99&limit=200",
      { headers: authHeaders },
      env,
    );
    expect(futureCursorRes.status).toBe(410);
    expect((await futureCursorRes.json()) as SyncPullResetResponse).toEqual({
      resetRequired: true,
      headSeq: 1,
    });

    // user_settings tombstones with "" and "{}" are both accepted and canonicalized
    const settingsTombPush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-a",
          ops: [
            {
              opId: "op-us-tomb-empty",
              entity: "user_settings",
              id: "tomb-empty",
              record: { settings_json: "" },
              updatedAt: 2_000,
              clientRev: 1,
              deletedAt: 2_000,
            },
            {
              opId: "op-us-tomb-braces",
              entity: "user_settings",
              id: "tomb-braces",
              record: { settings_json: "{}" },
              updatedAt: 2_001,
              clientRev: 1,
              deletedAt: 2_001,
            },
          ],
        }),
      },
      env,
    );
    expect(settingsTombPush.status).toBe(200);
    const settingsTombBody = (await settingsTombPush.json()) as SyncPushResponse;
    expect(settingsTombBody.accepted).toHaveLength(2);
  });

  it("[PR17 R3 P1-1] evaluates LWW and tombstone non-resurrection before VAULT_SALT_MISMATCH so stale losing ops resolve as 200 conflicts while winning stale ops still return 409", async () => {
    const { app, env, handle, authHeaders } = await setupAuthedApi();
    const currentSaltRow = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_vault_salt'")
      .get() as { value: string };
    const currentSalt = currentSaltRow.value;
    const staleSalt = btoa("stale-rotated-vault-salt-32byte!");

    const currentV2Envelope = JSON.stringify({
      v: 2,
      salt: currentSalt,
      iv: "MTIzNDU2Nzg5MDEy",
      ct: "Y2lwaGVydGV4dC1jdXJyZW50LXNhbHQ=",
    });
    const staleV2Envelope = JSON.stringify({
      v: 2,
      salt: staleSalt,
      iv: "MTIzNDU2Nzg5MDEy",
      ct: "Y2lwaGVydGV4dC1zdGFsZS1zYWx0",
    });

    // Seed an active current-salt v2 profile at updatedAt = 5_000 and a tombstoned profile at deletedAt = 5_000
    const seedRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-rotated",
          ops: [
            {
              opId: "op-seed-active-v2",
              entity: "provider_profiles",
              id: "prof-active-v2",
              record: {
                name: "Active Rotated",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: currentV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 5_000,
              clientRev: 2,
              deletedAt: null,
            },
            {
              opId: "op-seed-tomb-v2",
              entity: "provider_profiles",
              id: "prof-tomb-v2",
              record: {
                name: "Tombstoned Profile",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: currentV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 5_000,
              clientRev: 2,
              deletedAt: 5_000,
            },
          ],
        }),
      },
      env,
    );
    expect(seedRes.status).toBe(200);

    // 1. Mixed batch: normal workspace + older-timestamp stale-salt profile (loses LWW) + stale-salt resurrection of tombstone ->
    // MUST return 200 OK with workspace accepted and both stale profile ops returned in conflicts with authoritative serverRecord!
    const mixedLosingRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-stale",
          ops: [
            {
              opId: "op-ws-sibling-ok",
              entity: "workspaces",
              id: "ws-sibling-ok",
              record: { title: "Unblocked Workspace" },
              updatedAt: 5_500,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-stale-lww-loser",
              entity: "provider_profiles",
              id: "prof-active-v2",
              record: {
                name: "Old Stale Profile",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: staleV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 4_000,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-stale-tomb-resurrect",
              entity: "provider_profiles",
              id: "prof-tomb-v2",
              record: {
                name: "Resurrect Attempt",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: staleV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 9_999,
              clientRev: 9,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(mixedLosingRes.status).toBe(200);
    const mixedLosingBody = (await mixedLosingRes.json()) as SyncPushResponse;
    expect(mixedLosingBody.accepted.map((a) => a.opId)).toEqual(["op-ws-sibling-ok"]);
    expect(mixedLosingBody.conflicts).toHaveLength(2);
    const lwwConflict = mixedLosingBody.conflicts.find((c) => c.opId === "op-stale-lww-loser");
    expect(lwwConflict?.entity).toBe("provider_profiles");
    expect(
      (lwwConflict?.serverRecord as { encrypted_secret?: string } | undefined)?.encrypted_secret,
    ).toBe(currentV2Envelope);
    const tombConflict = mixedLosingBody.conflicts.find(
      (c) => c.opId === "op-stale-tomb-resurrect",
    );
    expect(
      (tombConflict?.serverRecord as { deleted_at?: number | null } | undefined)?.deleted_at,
    ).toBe(5_000);

    // 2. Mixed batch with a LWW-WINNING (newer timestamp) stale-salt v2 profile -> MUST return 409 VAULT_SALT_MISMATCH leaving D1 untouched!
    const winningStaleRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-stale",
          ops: [
            {
              opId: "op-ws-should-not-write",
              entity: "workspaces",
              id: "ws-untouched-on-409",
              record: { title: "Must Not Commit" },
              updatedAt: 10_000,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-stale-lww-winner",
              entity: "provider_profiles",
              id: "prof-active-v2",
              record: {
                name: "Stale Winner",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: staleV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 99_999,
              clientRev: 99,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(winningStaleRes.status).toBe(409);
    const winningStaleBody = (await winningStaleRes.json()) as { code?: string };
    expect(winningStaleBody.code).toBe("VAULT_SALT_MISMATCH");

    // Verify D1 untouched: neither ws-untouched-on-409 nor stale profile overwrite committed
    const untouchedWs = handle.sqlite
      .prepare("SELECT id FROM workspaces WHERE id = 'ws-untouched-on-409'")
      .get();
    expect(untouchedWs).toBeUndefined();
    const activeProfileRow = handle.sqlite
      .prepare(
        "SELECT encrypted_secret, updated_at FROM provider_profiles WHERE id = 'prof-active-v2'",
      )
      .get() as { encrypted_secret: string; updated_at: number };
    expect(activeProfileRow.encrypted_secret).toBe(currentV2Envelope);
    expect(activeProfileRow.updated_at).toBe(5_000);
  });

  it("[PR22 R2 P1-2] preserves fontScale when pushing user_settings via object form (record.settings) and rejects invalid fontScale", async () => {
    const { app, env, authHeaders } = await setupAuthedApi();

    // 1. Push object-form user_settings with fontScale: "xlarge"
    const pushRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-font-scale",
          ops: [
            {
              opId: "op-us-obj-xlarge",
              entity: "user_settings",
              id: "default",
              record: {
                settings: {
                  theme: "paper",
                  enablePromptCache: true,
                  defaultNewWorkspaceCardKind: "note",
                  motionPreference: "system",
                  atlasFloatEnabled: true,
                  defaultProfileId: null,
                  fontScale: "xlarge",
                },
              },
              updatedAt: 10_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(pushRes.status).toBe(200);
    const pushBody = (await pushRes.json()) as SyncPushResponse;
    expect(pushBody.accepted).toHaveLength(1);
    expect(pushBody.conflicts).toEqual([]);

    // 2. Pull back and confirm fontScale: "xlarge" round-trips faithfully
    const pullRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=0",
      { method: "GET", headers: authHeaders },
      env,
    );
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as {
      changes: {
        user_settings: Array<{ id: string; settings_json: string }>;
      };
    };
    const row = pullBody.changes.user_settings.find((r) => r.id === "default");
    expect(row).toBeDefined();
    expect(JSON.parse(row?.settings_json ?? "{}")).toMatchObject({ fontScale: "xlarge" });

    // 3. Reject invalid fontScale in object-form user_settings with HTTP 400
    const badPushRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-font-scale",
          ops: [
            {
              opId: "op-us-obj-bad-scale",
              entity: "user_settings",
              id: "default",
              record: {
                settings: {
                  theme: "paper",
                  enablePromptCache: true,
                  defaultNewWorkspaceCardKind: "note",
                  motionPreference: "system",
                  atlasFloatEnabled: true,
                  defaultProfileId: null,
                  fontScale: "gigantic",
                },
              },
              updatedAt: 11_000,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(badPushRes.status).toBe(400);
  });

  it("supports v0.4 zero-migration unified note+AI sync, legacy ai_branch lossless round-trip, workspace default_card_kind='note', and legacy user_settings compat", async () => {
    const { app, env, authHeaders } = await setupAuthedApi();
    {
      const noteAiMeta = {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["要点 1：微步骤反馈", "要点 2：空间锚点"],
        keyPointsSource: "stream",
        editedByUser: true,
        usage: { inputTokens: 420, outputTokens: 110, cacheReadInputTokens: 300 },
      };
      const noteSelection = {
        sourceNodeId: "node-legacy-ai",
        quote: "多巴胺奖赏预测误差",
        startOffset: 4,
        endOffset: 13,
        anchorIndex: 1,
      };

      // 1. Push:
      // - new workspace omitting default_card_kind (must default to "note")
      // - legacy workspace with explicit default_card_kind = "ai_branch" (must preserve "ai_branch")
      // - legacy kind="ai_branch" parent node
      // - v0.4 kind="note" child node with prompt + ai_meta_json (keyPoints + editedByUser) + source_selection_json
      // - legacy user_settings with defaultNewWorkspaceCardKind = "ai_branch" (must NOT 400!)
      const pushRes = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-v04-m1",
            ops: [
              {
                opId: "op-ws-new-default",
                entity: "workspaces",
                id: "ws-v04-new",
                record: {
                  title: "v0.4 新画布（缺省默认类型）",
                  summary: "",
                  x: 0,
                  y: 0,
                  theme_token: "paper",
                  pinned: 0,
                  viewport_json: '{"x":0,"y":0,"zoom":1}',
                },
                updatedAt: 20_000,
                clientRev: 1,
                deletedAt: null,
              },
              {
                opId: "op-ws-legacy-ai",
                entity: "workspaces",
                id: "ws-legacy-ai",
                record: {
                  title: "历史 AI 画布",
                  summary: "",
                  x: 100,
                  y: 0,
                  theme_token: "paper",
                  pinned: 0,
                  default_card_kind: "ai_branch",
                  viewport_json: '{"x":0,"y":0,"zoom":1}',
                },
                updatedAt: 20_001,
                clientRev: 1,
                deletedAt: null,
              },
              {
                opId: "op-node-legacy-ai",
                entity: "nodes",
                id: "node-legacy-ai",
                record: {
                  workspace_id: "ws-v04-new",
                  kind: "ai_branch",
                  parent_id: null,
                  x: 0,
                  y: 0,
                  width: 420,
                  height: null,
                  title: "历史 AI 卡",
                  prompt: "什么是多巴胺奖赏预测误差？",
                  content: "多巴胺奖赏预测误差反映了预期与实际反馈之间的差值。",
                  summary: "多巴胺奖赏预测误差",
                  source_selection_json: null,
                  timeline_json: null,
                  ai_meta_json: JSON.stringify({
                    providerId: "openai",
                    model: "gpt-4o",
                    status: "completed",
                    timestampLabel: "09:15",
                    keyPoints: ["历史要点 A"],
                    keyPointsSource: "stream",
                  }),
                  is_root: 1,
                  collapsed: 0,
                },
                updatedAt: 20_002,
                clientRev: 1,
                deletedAt: null,
              },
              {
                opId: "op-node-v04-note-ai",
                entity: "nodes",
                id: "node-v04-note-ai",
                record: {
                  workspace_id: "ws-v04-new",
                  kind: "note",
                  parent_id: "node-legacy-ai",
                  x: 480,
                  y: 0,
                  width: 380,
                  height: null,
                  title: "v0.4 统一 AI 笔记",
                  prompt: "把奖赏预测误差应用到日常任务启动",
                  content: "将第一步缩小到 2 分钟并记录可见反馈（已手动润色）。",
                  summary: "微步骤反馈启动",
                  source_selection_json: JSON.stringify(noteSelection),
                  timeline_json: null,
                  ai_meta_json: JSON.stringify(noteAiMeta),
                  is_root: 0,
                  collapsed: 0,
                },
                updatedAt: 20_003,
                clientRev: 1,
                deletedAt: null,
              },
              {
                opId: "op-us-legacy-ai-branch",
                entity: "user_settings",
                id: "default",
                record: {
                  settings: {
                    theme: "paper",
                    enablePromptCache: true,
                    defaultNewWorkspaceCardKind: "ai_branch",
                    motionPreference: "system",
                    atlasFloatEnabled: true,
                    defaultProfileId: null,
                    fontScale: "standard",
                  },
                },
                updatedAt: 20_004,
                clientRev: 1,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(pushRes.status).toBe(200);
      const pushBody = (await pushRes.json()) as SyncPushResponse;
      expect(pushBody.accepted).toHaveLength(5);
      expect(pushBody.conflicts).toEqual([]);

      // 2. Verify /api/sync/pull round-trip
      const pullRes = await app.request(
        "https://worker.example/api/sync/pull?cursor=0",
        { method: "GET", headers: authHeaders },
        env,
      );
      expect(pullRes.status).toBe(200);
      const pullBody = (await pullRes.json()) as SyncPullResponse;

      const pulledNewWs = pullBody.changes.workspaces.find((w) => w.id === "ws-v04-new");
      expect(pulledNewWs?.default_card_kind).toBe("note");
      const pulledLegacyWs = pullBody.changes.workspaces.find((w) => w.id === "ws-legacy-ai");
      expect(pulledLegacyWs?.default_card_kind).toBe("ai_branch");

      const pulledLegacyNode = pullBody.changes.nodes.find((n) => n.id === "node-legacy-ai");
      expect(pulledLegacyNode?.kind).toBe("ai_branch");
      expect(pulledLegacyNode?.prompt).toBe("什么是多巴胺奖赏预测误差？");

      const pulledNoteAi = pullBody.changes.nodes.find((n) => n.id === "node-v04-note-ai");
      expect(pulledNoteAi?.kind).toBe("note");
      expect(pulledNoteAi?.prompt).toBe("把奖赏预测误差应用到日常任务启动");
      expect(JSON.parse(pulledNoteAi?.source_selection_json ?? "null")).toEqual(noteSelection);
      expect(JSON.parse(pulledNoteAi?.ai_meta_json ?? "null")).toEqual(noteAiMeta);

      const pulledSettings = pullBody.changes.user_settings?.find((s) => s.id === "default");
      expect(JSON.parse(pulledSettings?.settings_json ?? "{}")).toMatchObject({
        defaultNewWorkspaceCardKind: "ai_branch",
      });

      // 3. Verify /api/sync/snapshot returns identical lossless records
      const snapRes = await app.request(
        "https://worker.example/api/sync/snapshot",
        { method: "GET", headers: authHeaders },
        env,
      );
      expect(snapRes.status).toBe(200);
      const snapBody = (await snapRes.json()) as SyncSnapshotResponse;
      const snapNoteAi = snapBody.changes.nodes.find((n) => n.id === "node-v04-note-ai");
      expect(snapNoteAi?.kind).toBe("note");
      expect(JSON.parse(snapNoteAi?.ai_meta_json ?? "null")).toEqual(noteAiMeta);
      expect(JSON.parse(snapNoteAi?.source_selection_json ?? "null")).toEqual(noteSelection);

      // 4. Updating legacy workspace without resending default_card_kind MUST NOT mutate existing "ai_branch"!
      const updateLegacyWsRes = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-v04-m1",
            ops: [
              {
                opId: "op-ws-legacy-rename",
                entity: "workspaces",
                id: "ws-legacy-ai",
                record: { title: "历史 AI 画布（仅改名）" },
                updatedAt: 20_010,
                clientRev: 2,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(updateLegacyWsRes.status).toBe(200);
      const snapAfterRename = (await (
        await app.request(
          "https://worker.example/api/sync/snapshot",
          { method: "GET", headers: authHeaders },
          env,
        )
      ).json()) as SyncSnapshotResponse;
      expect(
        snapAfterRename.changes.workspaces.find((w) => w.id === "ws-legacy-ai")?.default_card_kind,
      ).toBe("ai_branch");

      // 5. Reject invalid editedByUser type and mismatched source_selection_json on kind="note"
      const badEditedByUserRes = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-v04-m1",
            ops: [
              {
                opId: "op-bad-edited-by-user",
                entity: "nodes",
                id: "node-bad-meta",
                record: {
                  workspace_id: "ws-v04-new",
                  kind: "note",
                  ai_meta_json: JSON.stringify({ editedByUser: "true" }),
                },
                updatedAt: 20_020,
                clientRev: 1,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(badEditedByUserRes.status).toBe(400);

      const badSourceSelectionRes = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-v04-m1",
            ops: [
              {
                opId: "op-bad-note-selection",
                entity: "nodes",
                id: "node-bad-sel",
                record: {
                  workspace_id: "ws-v04-new",
                  kind: "note",
                  parent_id: "different-parent",
                  source_selection_json: JSON.stringify(noteSelection),
                },
                updatedAt: 20_021,
                clientRev: 1,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(badSourceSelectionRes.status).toBe(400);
    }
  });

  it("supports v0.6 chat_messages 7th sync entity: push/pull/snapshot, LWW, tombstones, strict validation, plaintext secret rejection, and legacy 6-entity client compatibility", async () => {
    const { app, env, authHeaders } = await setupAuthedApi();

    // 1. Push valid user & assistant chat_messages + legacy workspace op in same batch
    const pushRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v06-a",
          ops: [
            {
              opId: "op-v06-ws",
              entity: "workspaces",
              id: "ws-chat-1",
              record: { title: "Brainstorm 画布" },
              updatedAt: 10_000,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-v06-msg-1",
              entity: "chat_messages",
              id: "msg-1",
              record: {
                workspace_id: "ws-chat-1",
                role: "user",
                content: "帮我拆解分布式锁",
                ops_json: null,
                referenced_node_ids_json: JSON.stringify(["node-a"]),
                applied_summary_json: null,
                model: "",
              },
              updatedAt: 10_001,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-v06-msg-2",
              entity: "chat_messages",
              id: "msg-2",
              record: {
                workspace_id: "ws-chat-1",
                role: "assistant",
                content: "已为你拆解出 Redis 与 etcd 两个核心分支。",
                ops_json: JSON.stringify([
                  { op: "create_node", tempId: "t1", title: "Redis / Redlock" },
                ]),
                referenced_node_ids_json: JSON.stringify(["node-a"]),
                applied_summary_json: JSON.stringify({
                  createdNodes: 1,
                  updatedNodes: 0,
                  deletedNodes: 0,
                }),
                model: "claude-sonnet-4-5",
              },
              updatedAt: 10_002,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(pushRes.status).toBe(200);
    const pushBody = (await pushRes.json()) as SyncPushResponse;
    expect(pushBody.accepted).toHaveLength(3);
    expect(pushBody.conflicts).toHaveLength(0);
    expect(pushBody.serverSeq).toBe(3);

    // 2. Pull & Snapshot return chat_messages intact
    const pullRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=0&limit=50",
      { headers: authHeaders },
      env,
    );
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as SyncPullResponse;
    expect(pullBody.changes.chat_messages).toHaveLength(2);
    expect(pullBody.changes.chat_messages?.[0]?.role).toBe("user");
    expect(pullBody.changes.chat_messages?.[1]?.role).toBe("assistant");
    expect(pullBody.changes.chat_messages?.[1]?.model).toBe("claude-sonnet-4-5");

    // 3. LWW conflict resolution + tombstone soft-delete (and non-resurrection)
    const staleUpdateRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v06-b",
          ops: [
            {
              opId: "op-v06-stale",
              entity: "chat_messages",
              id: "msg-2",
              record: {
                workspace_id: "ws-chat-1",
                role: "assistant",
                content: "stale edit",
              },
              updatedAt: 9_999,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(staleUpdateRes.status).toBe(200);
    const staleBody = (await staleUpdateRes.json()) as SyncPushResponse;
    expect(staleBody.accepted).toHaveLength(0);
    expect(staleBody.conflicts).toHaveLength(1);
    expect(staleBody.conflicts[0]?.entity).toBe("chat_messages");

    // Newer update wins LWW (e.g. marking applied_summary_json.undone = true)
    const undoUpdateRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v06-a",
          ops: [
            {
              opId: "op-v06-undo",
              entity: "chat_messages",
              id: "msg-2",
              record: {
                workspace_id: "ws-chat-1",
                role: "assistant",
                applied_summary_json: JSON.stringify({ createdNodes: 1, undone: true }),
              },
              updatedAt: 10_010,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(undoUpdateRes.status).toBe(200);
    expect(((await undoUpdateRes.json()) as SyncPushResponse).accepted).toHaveLength(1);

    // Tombstone delete msg-1 and verify non-resurrection
    const deleteRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v06-a",
          ops: [
            {
              opId: "op-v06-del-1",
              entity: "chat_messages",
              id: "msg-1",
              record: { workspace_id: "ws-chat-1", role: "user" },
              updatedAt: 10_020,
              clientRev: 2,
              deletedAt: 10_020,
            },
          ],
        }),
      },
      env,
    );
    expect(deleteRes.status).toBe(200);
    expect(((await deleteRes.json()) as SyncPushResponse).accepted).toHaveLength(1);

    const resurrectRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v06-b",
          ops: [
            {
              opId: "op-v06-resurrect-1",
              entity: "chat_messages",
              id: "msg-1",
              record: { workspace_id: "ws-chat-1", role: "user", content: "try resurrect" },
              updatedAt: 20_000,
              clientRev: 9,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(resurrectRes.status).toBe(200);
    const resurrectBody = (await resurrectRes.json()) as SyncPushResponse;
    expect(resurrectBody.accepted).toHaveLength(0);
    expect(resurrectBody.conflicts).toHaveLength(1);

    // Snapshot excludes soft-deleted msg-1 and keeps msg-2
    const snapRes = await app.request(
      "https://worker.example/api/sync/snapshot",
      { headers: authHeaders },
      env,
    );
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as SyncSnapshotResponse;
    expect(snapBody.changes.chat_messages?.map((m) => m.id)).toEqual(["msg-2"]);
    expect(JSON.parse(snapBody.changes.chat_messages?.[0]?.applied_summary_json ?? "{}")).toEqual({
      createdNodes: 1,
      undone: true,
    });

    // 4. Strict server-side validation rejections (HTTP 400):
    const invalidCases: Array<{ opId: string; record: Record<string, unknown> }> = [
      // invalid role
      {
        opId: "bad-role",
        record: { workspace_id: "ws-chat-1", role: "system", content: "hi" },
      },
      // empty workspace_id
      {
        opId: "bad-ws",
        record: { workspace_id: "   ", role: "user", content: "hi" },
      },
      // content > 64 KiB UTF-8
      {
        opId: "bad-content-size",
        record: { workspace_id: "ws-chat-1", role: "user", content: "汉".repeat(22_000) },
      },
      // ops_json > 64 KiB UTF-8
      {
        opId: "bad-ops-size",
        record: {
          workspace_id: "ws-chat-1",
          role: "assistant",
          ops_json: JSON.stringify([{ pad: "a".repeat(65 * 1024) }]),
        },
      },
      // ops_json must be a JSON array (not an object)
      {
        opId: "bad-ops-not-array",
        record: {
          workspace_id: "ws-chat-1",
          role: "assistant",
          ops_json: JSON.stringify({ op: "create_node" }),
        },
      },
      // referenced_node_ids_json > 16 KiB UTF-8
      {
        opId: "bad-ref-size",
        record: {
          workspace_id: "ws-chat-1",
          role: "user",
          referenced_node_ids_json: JSON.stringify(["n".repeat(17 * 1024)]),
        },
      },
      // referenced_node_ids_json malformed JSON
      {
        opId: "bad-ref-json",
        record: {
          workspace_id: "ws-chat-1",
          role: "user",
          referenced_node_ids_json: "{not-json",
        },
      },
      // applied_summary_json > 32 KiB UTF-8
      {
        opId: "bad-summary-size",
        record: {
          workspace_id: "ws-chat-1",
          role: "assistant",
          applied_summary_json: JSON.stringify({ pad: "a".repeat(33 * 1024) }),
        },
      },
      // applied_summary_json malformed JSON
      {
        opId: "bad-summary-json",
        record: {
          workspace_id: "ws-chat-1",
          role: "assistant",
          applied_summary_json: "[broken",
        },
      },
      // applied_summary_json must be a JSON object (not an array)
      {
        opId: "bad-summary-not-object",
        record: {
          workspace_id: "ws-chat-1",
          role: "assistant",
          applied_summary_json: JSON.stringify(["not-an-object"]),
        },
      },
      // plaintext secret key at top-level
      {
        opId: "bad-secret-top",
        record: {
          workspace_id: "ws-chat-1",
          role: "user",
          content: "hi",
          apiKey: "sk-secret-leak",
        },
      },
      // plaintext secret key hidden inside ops_json
      {
        opId: "bad-secret-ops",
        record: {
          workspace_id: "ws-chat-1",
          role: "assistant",
          ops_json: JSON.stringify([{ op: "create_node", apiKey: "sk-hidden" }]),
        },
      },
    ];

    for (const testCase of invalidCases) {
      const res = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-v06-a",
            ops: [
              {
                opId: testCase.opId,
                entity: "chat_messages",
                id: `msg-${testCase.opId}`,
                record: testCase.record,
                updatedAt: 30_000,
                clientRev: 1,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(res.status, `Expected 400 for ${testCase.opId}`).toBe(400);
    }

    // 5. Legacy 6-entity client compatibility: pushing only workspaces/nodes works 100% unchanged
    const legacyPush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v05-legacy",
          ops: [
            {
              opId: "op-legacy-node-1",
              entity: "nodes",
              id: "node-legacy-1",
              record: { workspace_id: "ws-chat-1", kind: "note", title: "Legacy client node" },
              updatedAt: 31_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(legacyPush.status).toBe(200);
    expect(((await legacyPush.json()) as SyncPushResponse).accepted).toHaveLength(1);

    // 6. [v0.6 R2 P1-1] AI-generated chat_messages with OAuth/JWT/Token discussion table passes push!
    const oauthTablePush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v06-a",
          ops: [
            {
              opId: "op-v06-oauth-table",
              entity: "chat_messages",
              id: "msg-oauth-table",
              record: {
                workspace_id: "ws-chat-1",
                role: "assistant",
                content: "已生成 OAuth/JWT 对比表",
                ops_json: JSON.stringify([
                  {
                    op: "create_node",
                    kind: "table",
                    title: "OAuth & JWT Token",
                    table: {
                      columns: [
                        { id: "token", label: "Token 类型" },
                        { id: "secret", label: "密钥管理" },
                      ],
                      rows: [
                        {
                          id: "r1",
                          cells: {
                            token: "JWT Access Token",
                            secret: "JWKS 公私钥轮换",
                          },
                        },
                      ],
                    },
                  },
                ]),
                applied_summary_json: JSON.stringify({ createdNodes: 1 }),
                model: "claude-sonnet-4-5",
              },
              updatedAt: 32_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(oauthTablePush.status).toBe(200);
    expect(((await oauthTablePush.json()) as SyncPushResponse).accepted).toHaveLength(1);

    // 7. [v0.6 R3 P1-1] Reject malformed nested secret inside chat_messages.ops_json `table` AND
    //    reject `provider_profiles.config_json` attempting to smuggle secrets inside a `table` object!
    const malformedTablePush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v06-a",
          ops: [
            {
              opId: "op-v06-malformed-table-secret",
              entity: "chat_messages",
              id: "msg-malformed-table-secret",
              record: {
                workspace_id: "ws-chat-1",
                role: "assistant",
                content: "bypass attempt",
                ops_json: JSON.stringify([
                  {
                    op: "create_node",
                    kind: "table",
                    title: "Bypass",
                    table: {
                      columns: [{ label: { apiKey: "sk-proj-secret1234567890" } }],
                      rows: [],
                    },
                  },
                ]),
              },
              updatedAt: 33_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(malformedTablePush.status).toBe(400);

    const providerTableBypassPush = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v06-a",
          ops: [
            {
              opId: "op-v06-provider-table-bypass",
              entity: "provider_profiles",
              id: "prof-table-bypass",
              record: {
                name: "Table Bypass Profile",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o",
                config_json: JSON.stringify({
                  table: {
                    columns: [{ id: "token", label: "Token" }],
                    rows: [{ id: "r1", cells: { token: "leaked-bearer-value" } }],
                  },
                }),
                encrypted_secret: null,
                sync_scope: "cloud",
              },
              updatedAt: 34_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(providerTableBypassPush.status).toBe(400);
  });

  it("[v1.2-M2b P1-4] enforces VAULT_SALT_MISMATCH on user_settings.research.encryptedProviderVault v2 envelopes while allowing matching salt", async () => {
    const { app, env, authHeaders, handle } = await setupAuthedApi();
    const vaultSaltRow = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_vault_salt'")
      .get() as { value: string };
    const currentSalt = vaultSaltRow.value;
    const staleSalt = btoa("stale-research-vault-salt-32byte");

    const buildSettingsJson = (salt: string) =>
      JSON.stringify({
        theme: "paper",
        enablePromptCache: true,
        defaultNewWorkspaceCardKind: "note",
        motionPreference: "system",
        atlasFloatEnabled: true,
        defaultProfileId: null,
        fontScale: "standard",
        research: {
          defaultSearchProvider: "tavily",
          defaultAgentMode: "explore",
          encryptedProviderVault: {
            tavily: {
              v: 2,
              salt,
              iv: "MTIzNDU2Nzg5MDEy",
              ct: "Y2lwaGVydGV4dC10YXZpbHk=",
            },
          },
        },
      });

    // 1. Stale-salt research vault envelope -> MUST reject with 409 VAULT_SALT_MISMATCH leaving D1 untouched
    const staleRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v12-stale",
          ops: [
            {
              opId: "op-v12-stale-research-vault",
              entity: "user_settings",
              id: "default",
              record: { settings_json: buildSettingsJson(staleSalt) },
              updatedAt: 50_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(staleRes.status).toBe(409);
    const staleBody = (await staleRes.json()) as { code?: string };
    expect(staleBody.code).toBe("VAULT_SALT_MISMATCH");

    const storedAfterReject = handle.sqlite
      .prepare("SELECT settings_json FROM user_settings WHERE id = 'default'")
      .get();
    expect(storedAfterReject).toBeUndefined();

    // 2. Matching current vault_salt -> MUST succeed (200) and persist
    const okRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v12-ok",
          ops: [
            {
              opId: "op-v12-valid-research-vault",
              entity: "user_settings",
              id: "default",
              record: { settings_json: buildSettingsJson(currentSalt) },
              updatedAt: 51_000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as SyncPushResponse;
    expect(okBody.accepted).toHaveLength(1);
    const storedAfterAccept = handle.sqlite
      .prepare("SELECT settings_json FROM user_settings WHERE id = 'default'")
      .get() as { settings_json: string } | undefined;
    expect(storedAfterAccept?.settings_json).toContain(currentSalt);

    // 3. [P2-2] Legacy v1 envelope inside user_settings.research.encryptedProviderVault -> MUST reject with 400
    const v1SettingsJson = JSON.stringify({
      theme: "paper",
      enablePromptCache: true,
      defaultNewWorkspaceCardKind: "note",
      motionPreference: "system",
      atlasFloatEnabled: true,
      defaultProfileId: null,
      fontScale: "standard",
      research: {
        defaultSearchProvider: "tavily",
        defaultAgentMode: "explore",
        encryptedProviderVault: {
          tavily: {
            v: 1,
            salt: currentSalt,
            iv: "MTIzNDU2Nzg5MDEy",
            ct: "Y2lwaGVydGV4dC12MQ==",
          },
        },
      },
    });
    const v1RejectRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v12-v1-reject",
          ops: [
            {
              opId: "op-v12-v1-research-vault",
              entity: "user_settings",
              id: "default",
              record: { settings_json: v1SettingsJson },
              updatedAt: 52_000,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(v1RejectRes.status).toBe(400);
  });
});
