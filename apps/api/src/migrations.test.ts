import type {
  SyncPullResponse,
  SyncPushResponse,
  SyncSnapshotResponse,
} from "@adhd-brainstorm/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type Bindings, createApp } from "./app.js";
import { createTestD1Database, type TestD1Handle, V02_MIGRATION_SQL } from "./test/sqlite-d1.js";

describe("Cloudflare D1 0002_v02_schema.sql lossless migration & v0.2 sync compatibility", () => {
  const handles: TestD1Handle[] = [];

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.close();
    }
  });

  it("contains zero BEGIN/COMMIT transaction statements and never modifies meta or sync_state", () => {
    const sqlWithoutComments = V02_MIGRATION_SQL.replace(/--[^\n]*/g, "");
    expect(sqlWithoutComments).not.toMatch(/\bBEGIN\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bCOMMIT\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bROLLBACK\b/i);
    expect(sqlWithoutComments).not.toMatch(/\b(ALTER|DROP|UPDATE|DELETE|INSERT)\b[^;]*\bmeta\b/i);
    expect(sqlWithoutComments).not.toMatch(
      /\b(ALTER|DROP|UPDATE|DELETE|INSERT)\b[^;]*\bsync_state\b/i,
    );
  });

  it("migrates populated v0.1 production SQLite state to v0.2 with zero row loss and full API sync support", async () => {
    // 1. Initialize database strictly at v0.1 (`0001_init.sql` only)
    const handle = createTestD1Database({ schemaVersion: "v0.1" });
    handles.push(handle);
    const { sqlite, db } = handle;

    // 2. Seed realistic v0.1 production data: owner auth meta, sync_state=42, workspaces, all 3 node kinds,
    //    tombstones, edges, workspace_links, provider_profiles, sync_ops_seen
    sqlite
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
      .run("owner_password_hash", "pbkdf2:sha256:v1:prod-salt:prod-hash-xyz", 1_700_000_000_000);
    sqlite
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
      .run("jwt_secret", "prod-signing-secret-abc", 1_700_000_000_000);
    sqlite.prepare("UPDATE sync_state SET last_seq = 42, min_valid_seq = 5 WHERE id = 1").run();

    sqlite
      .prepare(
        `INSERT INTO workspaces (
          id, title, summary, x, y, theme_token, pinned, viewport_json,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "ws-prod-1",
        "注意力与 ADHD",
        "关于新奇刺激与执行功能的探索",
        120,
        -40,
        "paper",
        1,
        '{"x":10,"y":20,"zoom":0.85}',
        1000,
        2000,
        null,
        3,
        "client-v01",
        10,
      );
    sqlite
      .prepare(
        `INSERT INTO workspaces (
          id, title, summary, x, y, theme_token, pinned, viewport_json,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "ws-prod-deleted",
        "旧画布",
        "",
        0,
        0,
        "paper",
        0,
        '{"x":0,"y":0,"zoom":1}',
        900,
        1500,
        1500,
        2,
        "client-v01",
        11,
      );

    const insertV01Node = sqlite.prepare(
      `INSERT INTO nodes (
        id, workspace_id, kind, parent_id, x, y, width, height,
        title, prompt, content, summary, source_selection_json,
        timeline_json, ai_meta_json, collapsed,
        created_at, updated_at, deleted_at, client_rev, client_id, seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    insertV01Node.run(
      "node-ai-1",
      "ws-prod-1",
      "ai_branch",
      null,
      0,
      0,
      420,
      260,
      "为什么新奇刺激有效？",
      "为什么 ADHD 大脑更容易被新奇刺激吸引？",
      "因为奖赏预测误差会放大多巴胺瞬时释放。",
      "奖赏预测误差放大多巴胺",
      null,
      null,
      JSON.stringify({
        providerId: "p-1",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
      }),
      0,
      1100,
      2100,
      null,
      2,
      "client-v01",
      20,
    );
    insertV01Node.run(
      "node-note-1",
      "ws-prod-1",
      "note",
      "node-ai-1",
      460,
      20,
      340,
      null,
      "个人观察",
      "",
      "换个环境写代码确实更容易启动。",
      "换环境更容易启动",
      null,
      null,
      null,
      0,
      1200,
      2200,
      null,
      1,
      "client-v01",
      21,
    );
    insertV01Node.run(
      "node-tl-1",
      "ws-prod-1",
      "timeline_task",
      null,
      100,
      360,
      480,
      null,
      "本周计划",
      "",
      "",
      "1 项任务 · 1 进行中",
      null,
      JSON.stringify({
        lane: "本周计划",
        startAt: 1000,
        endAt: 2000,
        status: "doing",
        priority: "high",
        nowRatio: 0.4,
        axisLabels: ["一", "二", "三", "四", "五", "六", "日"],
        items: [
          {
            id: "i1",
            title: "整理文献",
            status: "doing",
            startRatio: 0.1,
            endRatio: 0.5,
            priority: "high",
          },
        ],
      }),
      null,
      0,
      1300,
      2300,
      null,
      1,
      "client-v01",
      22,
    );
    // Soft-deleted tombstone row MUST survive table rebuild intact
    insertV01Node.run(
      "node-tombstone-1",
      "ws-prod-1",
      "note",
      null,
      -200,
      -200,
      340,
      null,
      "已删草稿",
      "",
      "deleted content",
      "已删草稿",
      null,
      null,
      null,
      1,
      1400,
      2400,
      2400,
      3,
      "client-v01",
      23,
    );

    sqlite
      .prepare(
        `INSERT INTO edges (
          id, workspace_id, source_node_id, target_node_id, kind, label,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "edge-1",
        "ws-prod-1",
        "node-ai-1",
        "node-note-1",
        "branch",
        "衍生观察",
        1250,
        2250,
        null,
        1,
        "client-v01",
        24,
      );

    // 3. Execute migrations/0002_v02_schema.sql verbatim
    sqlite.exec(V02_MIGRATION_SQL);

    // 4. Verify zero data loss, untouched meta/sync_state, exact v0.2 defaults, and recreated indexes
    const ownerHash = sqlite
      .prepare("SELECT value FROM meta WHERE key = 'owner_password_hash'")
      .get() as { value: string };
    expect(ownerHash.value).toBe("pbkdf2:sha256:v1:prod-salt:prod-hash-xyz");

    const syncState = sqlite
      .prepare("SELECT last_seq, min_valid_seq FROM sync_state WHERE id = 1")
      .get() as { last_seq: number; min_valid_seq: number };
    expect(syncState).toEqual({ last_seq: 42, min_valid_seq: 5 });

    const wsRows = sqlite
      .prepare("SELECT id, title, default_card_kind, deleted_at FROM workspaces ORDER BY id")
      .all() as Array<{
      id: string;
      title: string;
      default_card_kind: string;
      deleted_at: number | null;
    }>;
    expect(wsRows).toHaveLength(2);
    expect(wsRows).toEqual([
      {
        id: "ws-prod-1",
        title: "注意力与 ADHD",
        default_card_kind: "ai_branch",
        deleted_at: null,
      },
      {
        id: "ws-prod-deleted",
        title: "旧画布",
        default_card_kind: "ai_branch",
        deleted_at: 1500,
      },
    ]);

    const nodeRows = sqlite
      .prepare(
        "SELECT id, kind, is_root, table_json, deleted_at, collapsed, seq FROM nodes ORDER BY seq",
      )
      .all() as Array<{
      id: string;
      kind: string;
      is_root: number;
      table_json: string | null;
      deleted_at: number | null;
      collapsed: number;
      seq: number;
    }>;
    expect(nodeRows).toHaveLength(4);
    for (const row of nodeRows) {
      expect(row.is_root).toBe(0);
      expect(row.table_json).toBeNull();
    }
    const tombstone = nodeRows.find((r) => r.id === "node-tombstone-1");
    expect(tombstone).toMatchObject({
      id: "node-tombstone-1",
      kind: "note",
      is_root: 0,
      table_json: null,
      deleted_at: 2400,
      collapsed: 1,
      seq: 23,
    });

    const nodeIndexes = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'nodes'")
      .all() as Array<{ name: string }>;
    const indexNames = new Set(nodeIndexes.map((idx) => idx.name));
    expect(indexNames.has("idx_nodes_ws")).toBe(true);
    expect(indexNames.has("idx_nodes_seq")).toBe(true);

    // 5. Verify direct SQL writes for new v0.2 fields (`table`, `is_root=1`, `default_card_kind='table'`)
    const sampleTableJson = JSON.stringify({
      columns: [
        { id: "col-1", label: "策略" },
        { id: "col-2", label: "原理" },
      ],
      rows: [{ id: "row-1", cells: { "col-1": "小块化", "col-2": "缩短奖赏延迟" } }],
    });
    sqlite
      .prepare(
        `INSERT INTO nodes (
          id, workspace_id, kind, parent_id, x, y, width, height,
          title, prompt, content, summary, source_selection_json,
          timeline_json, ai_meta_json, table_json, is_root, collapsed,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "node-sql-table-1",
        "ws-prod-1",
        "table",
        null,
        300,
        150,
        430,
        null,
        "学习策略对比",
        "",
        "",
        "2 列 × 1 行",
        null,
        null,
        null,
        sampleTableJson,
        1,
        0,
        3000,
        3000,
        null,
        1,
        "client-v02",
        42,
      );

    const insertedSqlTable = sqlite
      .prepare("SELECT kind, is_root, table_json FROM nodes WHERE id = 'node-sql-table-1'")
      .get() as { kind: string; is_root: number; table_json: string };
    expect(insertedSqlTable).toEqual({
      kind: "table",
      is_root: 1,
      table_json: sampleTableJson,
    });

    // 6. Verify /api/sync/{push,pull,snapshot} end-to-end against this migrated database!
    // Clear seeded meta so /api/auth/setup can issue a bearer token for testing sync endpoints
    // (after already asserting prod meta survived migration verbatim above).
    sqlite.prepare("DELETE FROM meta").run();
    const app = createApp({ now: () => 1_700_000_050_000 });
    const env: Bindings = {
      DB: db,
      ALLOWED_ORIGINS: "tauri://localhost",
    };

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "v02-test-password", client: "desktop" }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const { token } = (await setupRes.json()) as { token: string };
    const authHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    };

    // Push a v0.2 workspace (`default_card_kind='table'`), a v0.2 table root node, a v0.2 AI node with keyPoints/usage,
    // AND a legacy v0.1 client payload omitting `default_card_kind` / `is_root` / `table_json`.
    const pushRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v02",
          ops: [
            {
              opId: "op-v02-ws",
              entity: "workspaces",
              id: "ws-v02-table",
              record: {
                title: "表格专题画布",
                default_card_kind: "table",
              },
              updatedAt: 5000,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-v02-table-node",
              entity: "nodes",
              id: "node-v02-table",
              record: {
                workspace_id: "ws-v02-table",
                kind: "table",
                title: "对比表",
                is_root: 1,
                table_json: sampleTableJson,
              },
              updatedAt: 5001,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-v02-ai-node",
              entity: "nodes",
              id: "node-v02-ai",
              record: {
                workspace_id: "ws-v02-table",
                kind: "ai_branch",
                title: "要点问答",
                prompt: "总结要点",
                content: "完整 Markdown 正文",
                is_root: true,
                ai_meta_json: JSON.stringify({
                  providerId: "anthropic",
                  model: "claude-sonnet",
                  status: "completed",
                  timestampLabel: "11:00",
                  keyPoints: ["要点 A", "要点 B"],
                  keyPointsSource: "stream",
                  usage: {
                    inputTokens: 1200,
                    outputTokens: 350,
                    cacheReadInputTokens: 900,
                    cacheCreationInputTokens: 0,
                  },
                }),
              },
              updatedAt: 5002,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-v01-legacy-ws",
              entity: "workspaces",
              id: "ws-v01-compat",
              record: {
                title: "旧客户端推送画布",
              },
              updatedAt: 5003,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-v01-legacy-node",
              entity: "nodes",
              id: "node-v01-compat",
              record: {
                workspace_id: "ws-v01-compat",
                kind: "note",
                title: "旧客户端笔记",
                content: "不含 v0.2 字段",
              },
              updatedAt: 5004,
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
    expect(pushBody.conflicts).toHaveLength(0);
    expect(pushBody.serverSeq).toBe(47); // continued monotonically from 42!

    // Verify key-presence null safety: explicit `table_json: null` clears table_json rather than retaining old value
    const clearTableRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v02",
          ops: [
            {
              opId: "op-v02-clear-table",
              entity: "nodes",
              id: "node-v02-table",
              record: {
                workspace_id: "ws-v02-table",
                kind: "note",
                table_json: null,
                is_root: 0,
              },
              updatedAt: 5010,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(clearTableRes.status).toBe(200);

    // Pull since cursor=42 and verify all new v0.2 records + defaults
    const pullRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=42&limit=50",
      { headers: authHeaders },
      env,
    );
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as SyncPullResponse;
    expect(pullBody.headSeq).toBe(48);

    const pulledV02Ws = pullBody.changes.workspaces.find((w) => w.id === "ws-v02-table");
    expect(pulledV02Ws?.default_card_kind).toBe("table");
    const pulledLegacyWs = pullBody.changes.workspaces.find((w) => w.id === "ws-v01-compat");
    expect(pulledLegacyWs?.default_card_kind).toBe("ai_branch");

    const pulledClearedTable = pullBody.changes.nodes.find((n) => n.id === "node-v02-table");
    expect(pulledClearedTable?.table_json).toBeNull();
    expect(pulledClearedTable?.is_root).toBe(0);

    const pulledV02Ai = pullBody.changes.nodes.find((n) => n.id === "node-v02-ai");
    expect(pulledV02Ai?.is_root).toBe(1);
    expect(JSON.parse(pulledV02Ai?.ai_meta_json ?? "{}")).toMatchObject({
      keyPoints: ["要点 A", "要点 B"],
      keyPointsSource: "stream",
      usage: { inputTokens: 1200, cacheReadInputTokens: 900 },
    });

    const pulledLegacyNode = pullBody.changes.nodes.find((n) => n.id === "node-v01-compat");
    expect(pulledLegacyNode?.is_root).toBe(0);
    expect(pulledLegacyNode?.table_json).toBeNull();

    // Snapshot returns migrated v0.1 rows + new v0.2 rows (excluding tombstones)
    const snapRes = await app.request(
      "https://worker.example/api/sync/snapshot",
      { headers: authHeaders },
      env,
    );
    expect(snapRes.status).toBe(200);
    const snapBody = (await snapRes.json()) as SyncSnapshotResponse;
    expect(snapBody.headSeq).toBe(48);
    expect(snapBody.changes.workspaces.map((w) => w.id)).toContain("ws-prod-1");
    expect(snapBody.changes.workspaces.map((w) => w.id)).not.toContain("ws-prod-deleted");
    expect(snapBody.changes.nodes.map((n) => n.id)).toContain("node-ai-1");
    expect(snapBody.changes.nodes.map((n) => n.id)).toContain("node-sql-table-1");
    expect(snapBody.changes.nodes.map((n) => n.id)).not.toContain("node-tombstone-1");

    // Reject oversized table (> 20 columns) and invalid default_card_kind with 400
    const tooManyCols = {
      columns: Array.from({ length: 21 }, (_, i) => ({ id: `c-${i}`, label: `C${i}` })),
      rows: [],
    };
    const badTableRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v02",
          ops: [
            {
              opId: "op-bad-table",
              entity: "nodes",
              id: "node-bad-table",
              record: {
                workspace_id: "ws-v02-table",
                kind: "table",
                table_json: JSON.stringify(tooManyCols),
              },
              updatedAt: 6000,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(badTableRes.status).toBe(400);

    const badWsKindRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v02",
          ops: [
            {
              opId: "op-bad-ws-kind",
              entity: "workspaces",
              id: "ws-bad-kind",
              record: {
                title: "Invalid",
                default_card_kind: "spreadsheet",
              },
              updatedAt: 6001,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(badWsKindRes.status).toBe(400);
  });

  it("[PR11 R2 P2-5] preserves existing v0.2 workspace/node columns when a legacy v0.1 client pushes an UPDATE omitting v0.2 fields", async () => {
    const handle = createTestD1Database({ schemaVersion: "v0.2" });
    handles.push(handle);
    const app = createApp({ now: () => 1_700_000_100_000 });
    const env: Bindings = {
      DB: handle.db,
      ALLOWED_ORIGINS: "tauri://localhost",
    };

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "v02-legacy-update-pass", client: "desktop" }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const { token } = (await setupRes.json()) as { token: string };
    const authHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    };

    const existingTableJson = JSON.stringify({
      columns: [
        { id: "c1", label: "指标" },
        { id: "c2", label: "数值" },
      ],
      rows: [{ id: "r1", cells: { c1: "延迟", c2: "< 2ms" } }],
    });

    // 1. v0.2 client creates workspace (`default_card_kind="table"`) and rooted table node (`is_root=1`, `table_json`)
    const createRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v02",
          ops: [
            {
              opId: "op-create-ws",
              entity: "workspaces",
              id: "ws-v02-preserve",
              record: {
                title: "v0.2 原画布",
                default_card_kind: "table",
              },
              updatedAt: 10_000,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-create-node",
              entity: "nodes",
              id: "node-v02-preserve",
              record: {
                workspace_id: "ws-v02-preserve",
                kind: "table",
                title: "v0.2 原表格",
                is_root: 1,
                table_json: existingTableJson,
              },
              updatedAt: 10_001,
              clientRev: 1,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(createRes.status).toBe(200);

    // 2. Legacy v0.1 client pushes a newer UPDATE to BOTH rows, omitting `default_card_kind`, `is_root`, and `table_json`
    const legacyUpdateRes = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v01-legacy",
          ops: [
            {
              opId: "op-legacy-update-ws",
              entity: "workspaces",
              id: "ws-v02-preserve",
              record: {
                title: "旧客户端改名后的画布",
                summary: "旧客户端更新了摘要",
              },
              updatedAt: 20_000,
              clientRev: 2,
              deletedAt: null,
            },
            {
              opId: "op-legacy-update-node",
              entity: "nodes",
              id: "node-v02-preserve",
              record: {
                workspace_id: "ws-v02-preserve",
                title: "旧客户端改名后的节点",
                content: "旧客户端更新了文本",
              },
              updatedAt: 20_001,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(legacyUpdateRes.status).toBe(200);
    const legacyUpdateBody = (await legacyUpdateRes.json()) as SyncPushResponse;
    expect(legacyUpdateBody.accepted).toHaveLength(2);
    expect(legacyUpdateBody.conflicts).toHaveLength(0);

    // 3. Assert server applied the v0.1 title/summary/content edits WHILE preserving ALL v0.2 columns intact!
    const pullRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=0&limit=50",
      { headers: authHeaders },
      env,
    );
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as SyncPullResponse;

    const updatedWs = pullBody.changes.workspaces.find((w) => w.id === "ws-v02-preserve");
    expect(updatedWs?.title).toBe("旧客户端改名后的画布");
    expect(updatedWs?.summary).toBe("旧客户端更新了摘要");
    expect(updatedWs?.default_card_kind).toBe("table");

    const updatedNode = pullBody.changes.nodes.find((n) => n.id === "node-v02-preserve");
    expect(updatedNode?.title).toBe("旧客户端改名后的节点");
    expect(updatedNode?.content).toBe("旧客户端更新了文本");
    expect(updatedNode?.kind).toBe("table");
    expect(updatedNode?.is_root).toBe(1);
    expect(updatedNode?.table_json).toBe(existingTableJson);
  });
});
