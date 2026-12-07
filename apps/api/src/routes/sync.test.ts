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
});
