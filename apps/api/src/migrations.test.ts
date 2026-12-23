import {
  DEFAULT_USER_SETTINGS_ID,
  type SyncPullResponse,
  type SyncPushResponse,
  type SyncSnapshotResponse,
} from "@adhd-brainstorm/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type Bindings, createApp } from "./app.js";
import { hashPassword } from "./auth.js";
import {
  createTestD1Database,
  type TestD1Handle,
  V02_MIGRATION_SQL,
  V03_MIGRATION_SQL,
  V04_MIGRATION_SQL,
} from "./test/sqlite-d1.js";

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
    expect(pulledLegacyWs?.default_card_kind).toBe("note");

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

describe("Cloudflare D1 0003_v03_sync_settings.sql 3-generation lossless migration & v0.3 auth/sync", () => {
  const handles: TestD1Handle[] = [];

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.close();
    }
  });

  it("0003 migration has zero BEGIN/COMMIT statements and never touches existing tables, meta, or sync_state", () => {
    const sqlWithoutComments = V03_MIGRATION_SQL.replace(/--[^\n]*/g, "");
    expect(sqlWithoutComments).not.toMatch(/\bBEGIN\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bCOMMIT\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bROLLBACK\b/i);
    expect(sqlWithoutComments).not.toMatch(
      /\b(ALTER|DROP|UPDATE|DELETE|INSERT)\b[^;]*\b(meta|sync_state|workspaces|workspace_links|nodes|edges|provider_profiles|sync_ops_seen)\b/i,
    );
  });

  it("migrates 0001 -> 0002 -> 0003 losslessly with legacy password-only login, username binding, user_settings sync, pull headSeq short-circuit, and atomic change-password re-encryption", async () => {
    // 1. Seed realistic v0.1 production state (real PBKDF2 hash WITHOUT auth_username, last_seq=42)
    const handle = createTestD1Database({ schemaVersion: "v0.1" });
    handles.push(handle);
    const { sqlite, db } = handle;

    const legacyPassword = "prod-legacy-master-password";
    const legacyPasswordHash = await hashPassword(legacyPassword);
    sqlite
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
      .run("auth_password_hash", legacyPasswordHash, 1_700_000_000_000);
    sqlite
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
      .run("auth_token_version", "1", 1_700_000_000_000);
    sqlite.prepare("UPDATE sync_state SET last_seq = 42, min_valid_seq = 5 WHERE id = 1").run();

    sqlite
      .prepare(
        `INSERT INTO workspaces (
          id, title, summary, x, y, theme_token, pinned, viewport_json,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "ws-v01-legacy",
        "v0.1 原生画布",
        "跨三代迁移不丢数据",
        40,
        60,
        "paper",
        1,
        '{"x":0,"y":0,"zoom":1}',
        1_000,
        2_000,
        null,
        2,
        "client-v01",
        10,
      );

    sqlite
      .prepare(
        `INSERT INTO nodes (
          id, workspace_id, kind, parent_id, x, y, width, height,
          title, prompt, content, summary, source_selection_json,
          timeline_json, ai_meta_json, collapsed,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "node-v01-note",
        "ws-v01-legacy",
        "note",
        null,
        10,
        20,
        340,
        null,
        "三代保留笔记",
        "",
        "v0.1 原始正文",
        "v0.1 原始正文",
        null,
        null,
        null,
        0,
        1_100,
        2_100,
        null,
        1,
        "client-v01",
        11,
      );

    sqlite
      .prepare(
        `INSERT INTO edges (
          id, workspace_id, source_node_id, target_node_id, kind, label,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "edge-v01-1",
        "ws-v01-legacy",
        "node-v01-note",
        "node-v02-table",
        "cross_link",
        "跨代关联",
        1_200,
        2_200,
        null,
        1,
        "client-v01",
        12,
      );

    sqlite
      .prepare(
        `INSERT INTO provider_profiles (
          id, name, adapter_kind, base_url, default_model, config_json,
          encrypted_secret, sync_scope, created_at, updated_at, deleted_at,
          client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "prof-v01-cloud",
        "OpenAI Legacy",
        "openai_compat",
        "https://api.openai.com/v1",
        "gpt-4o-mini",
        "{}",
        null,
        "cloud",
        1_300,
        2_300,
        null,
        1,
        "client-v01",
        13,
      );

    // 2. Apply 0002_v02_schema.sql and insert v0.2 table + is_root + default_card_kind data
    sqlite.exec(V02_MIGRATION_SQL);
    sqlite
      .prepare("UPDATE workspaces SET default_card_kind = 'table' WHERE id = 'ws-v01-legacy'")
      .run();
    const v02TableJson = JSON.stringify({
      columns: [
        { id: "c1", label: "阶段" },
        { id: "c2", label: "状态" },
      ],
      rows: [{ id: "r1", cells: { c1: "v0.2", c2: "已上线" } }],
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
        "node-v02-table",
        "ws-v01-legacy",
        "table",
        null,
        240,
        80,
        460,
        null,
        "v0.2 表格卡",
        "",
        "",
        "2 列 × 1 行",
        null,
        null,
        null,
        v02TableJson,
        1,
        0,
        3_000,
        3_000,
        null,
        1,
        "client-v02",
        42,
      );

    // 3. Apply 0003_v03_sync_settings.sql verbatim and assert 0 rows lost + meta/sync_state intact
    sqlite.exec(V03_MIGRATION_SQL);

    expect(
      (
        sqlite.prepare("SELECT value FROM meta WHERE key = 'auth_password_hash'").get() as {
          value: string;
        }
      ).value,
    ).toBe(legacyPasswordHash);
    expect(
      sqlite.prepare("SELECT last_seq, min_valid_seq FROM sync_state WHERE id = 1").get(),
    ).toEqual({ last_seq: 42, min_valid_seq: 5 });
    expect((sqlite.prepare("SELECT COUNT(*) AS c FROM workspaces").get() as { c: number }).c).toBe(
      1,
    );
    expect((sqlite.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number }).c).toBe(2);
    expect((sqlite.prepare("SELECT COUNT(*) AS c FROM edges").get() as { c: number }).c).toBe(1);
    expect(
      (sqlite.prepare("SELECT COUNT(*) AS c FROM provider_profiles").get() as { c: number }).c,
    ).toBe(1);

    let clock = 1_700_000_500_000;
    const app = createApp({ now: () => clock });
    const env: Bindings = {
      DB: db,
      ALLOWED_ORIGINS: "tauri://localhost",
    };

    // 4. Unauthenticated /api/auth/status must NOT enumerate username or vaultSalt
    const unauthedStatus = await app.request("https://worker.example/api/auth/status", {}, env);
    expect(unauthedStatus.status).toBe(200);
    expect(await unauthedStatus.json()).toEqual({
      initialized: true,
      authenticated: false,
      hasEnvPassword: false,
      hasUsername: false,
      username: null,
      vaultSalt: null,
    });

    // 5. Legacy password-only login succeeds 200 OK and lazily creates & returns vaultSalt
    const legacyLogin = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: legacyPassword, client: "desktop" }),
      },
      env,
    );
    expect(legacyLogin.status).toBe(200);
    const legacyLoginBody = (await legacyLogin.json()) as {
      ok: boolean;
      token: string;
      hasUsername: boolean;
      username: string | null;
      vaultSalt: string;
    };
    expect(legacyLoginBody.ok).toBe(true);
    expect(legacyLoginBody.hasUsername).toBe(false);
    expect(legacyLoginBody.username).toBeNull();
    expect(legacyLoginBody.vaultSalt).toBeTruthy();

    const authHeaders = {
      "content-type": "application/json",
      authorization: `Bearer ${legacyLoginBody.token}`,
    };

    // Authenticated status returns the persisted vaultSalt
    const authedStatus = await app.request(
      "https://worker.example/api/auth/status",
      { headers: { authorization: `Bearer ${legacyLoginBody.token}` } },
      env,
    );
    expect(await authedStatus.json()).toEqual({
      initialized: true,
      authenticated: true,
      hasEnvPassword: false,
      hasUsername: false,
      username: null,
      vaultSalt: legacyLoginBody.vaultSalt,
    });

    // 6. Bind username on legacy DB (authenticated session alone suffices for first-time binding)
    const badUsernameRes = await app.request(
      "https://worker.example/api/auth/set-username",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ username: "bad user with spaces" }),
      },
      env,
    );
    expect(badUsernameRes.status).toBe(400);

    const bindUsernameRes = await app.request(
      "https://worker.example/api/auth/set-username",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ username: "  FangOwner  " }),
      },
      env,
    );
    expect(bindUsernameRes.status).toBe(200);
    expect(await bindUsernameRes.json()).toEqual({
      ok: true,
      hasUsername: true,
      username: "FangOwner",
    });

    // Unauthenticated status now reports hasUsername: true, STILL without leaking username or vaultSalt!
    const unauthedAfterBind = await app.request("https://worker.example/api/auth/status", {}, env);
    expect(await unauthedAfterBind.json()).toEqual({
      initialized: true,
      authenticated: false,
      hasEnvPassword: false,
      hasUsername: true,
      username: null,
      vaultSalt: null,
    });

    // Subsequent login requires BOTH username (case-insensitive) and password; uniform 401 & 429 lockout
    const missingUserLogin = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: legacyPassword }),
      },
      env,
    );
    expect(missingUserLogin.status).toBe(401);
    const wrongUserBody = (await missingUserLogin.json()) as { error: string };
    expect(wrongUserBody.error).toBe("Invalid username or password");

    const wrongPassLogin = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "fangowner", password: "wrong-password" }),
      },
      env,
    );
    expect(wrongPassLogin.status).toBe(401);
    expect((await wrongPassLogin.json()) as { error: string }).toEqual(wrongUserBody);

    // 3 more failures -> 5th consecutive failure triggers 429 lockout
    for (let i = 0; i < 2; i += 1) {
      const r = await app.request(
        "https://worker.example/api/auth/login",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ username: "wrong-user", password: legacyPassword }),
        },
        env,
      );
      expect(r.status).toBe(401);
    }
    const fifthFailure = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "wrong-user", password: legacyPassword }),
      },
      env,
    );
    expect(fifthFailure.status).toBe(429);

    // Advance past 60s lockout and verify case-insensitive trimmed username + password succeeds
    clock += 61_000;
    const goodUserLogin = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          username: "  fangowner ",
          password: legacyPassword,
          client: "desktop",
        }),
      },
      env,
    );
    expect(goodUserLogin.status).toBe(200);
    const goodLoginBody = (await goodUserLogin.json()) as {
      ok: boolean;
      token: string;
      hasUsername: boolean;
      username: string;
      vaultSalt: string;
    };
    expect(goodLoginBody.username).toBe("FangOwner");
    expect(goodLoginBody.vaultSalt).toBe(legacyLoginBody.vaultSalt);

    // Changing an already-set username requires currentPassword
    const changeUsernameNoPass = await app.request(
      "https://worker.example/api/auth/set-username",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ username: "new_owner" }),
      },
      env,
    );
    expect(changeUsernameNoPass.status).toBe(400);

    const changeUsernameWrongPass = await app.request(
      "https://worker.example/api/auth/set-username",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ username: "new_owner", currentPassword: "nope" }),
      },
      env,
    );
    expect(changeUsernameWrongPass.status).toBe(401);

    // Env-managed OWNER_USERNAME rejects set-username with 409 Conflict
    const envManagedUserRes = await app.request(
      "https://worker.example/api/auth/set-username",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ username: "new_owner", currentPassword: legacyPassword }),
      },
      { ...env, OWNER_USERNAME: "env_admin" },
    );
    expect(envManagedUserRes.status).toBe(409);

    // 7. user_settings round-trip through /api/sync/{push,pull,snapshot} + fail-closed rejections
    const validSettings = {
      theme: "star",
      enablePromptCache: false,
      defaultNewWorkspaceCardKind: "note",
      motionPreference: "reduced",
      atlasFloatEnabled: false,
      defaultProfileId: "prof-v01-cloud",
    };

    // Reject plaintext secret key and prototype pollution key in user_settings
    for (const badSettingsJson of [
      JSON.stringify({ ...validSettings, apiKey: "sk-leaked-in-settings" }),
      `{"theme":"paper","enablePromptCache":true,"defaultNewWorkspaceCardKind":"note","motionPreference":"system","atlasFloatEnabled":true,"defaultProfileId":null,"__proto__":{"polluted":true}}`,
    ]) {
      const badSettingsPush = await app.request(
        "https://worker.example/api/sync/push",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            clientId: "client-v03",
            ops: [
              {
                opId: `op-bad-settings-${badSettingsJson.length}`,
                entity: "user_settings",
                id: DEFAULT_USER_SETTINGS_ID,
                record: { settings_json: badSettingsJson },
                updatedAt: 50_000,
                clientRev: 1,
                deletedAt: null,
              },
            ],
          }),
        },
        env,
      );
      expect(badSettingsPush.status).toBe(400);
    }

    // Push valid user_settings + a v2 encrypted secret on prof-v01-cloud
    const initialV2Envelope = JSON.stringify({
      v: 2,
      salt: legacyLoginBody.vaultSalt,
      iv: "MTIzNDU2Nzg5MDEy",
      ct: "Y2lwaGVydGV4dDEyMzQ1Njc4OTAxMjM0NTY=",
    });

    const pushV03Res = await app.request(
      "https://worker.example/api/sync/push",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          clientId: "client-v03",
          ops: [
            {
              opId: "op-v03-settings-1",
              entity: "user_settings",
              id: DEFAULT_USER_SETTINGS_ID,
              record: { settings_json: JSON.stringify(validSettings) },
              updatedAt: 50_001,
              clientRev: 1,
              deletedAt: null,
            },
            {
              opId: "op-v03-prof-v2",
              entity: "provider_profiles",
              id: "prof-v01-cloud",
              record: {
                name: "OpenAI Legacy",
                adapter_kind: "openai_compat",
                base_url: "https://api.openai.com/v1",
                default_model: "gpt-4o-mini",
                config_json: "{}",
                encrypted_secret: initialV2Envelope,
                sync_scope: "cloud",
              },
              updatedAt: 50_002,
              clientRev: 2,
              deletedAt: null,
            },
          ],
        }),
      },
      env,
    );
    expect(pushV03Res.status).toBe(200);
    const pushV03Body = (await pushV03Res.json()) as SyncPushResponse;
    expect(pushV03Body.accepted).toHaveLength(2);
    expect(pushV03Body.serverSeq).toBe(44);

    // Pull & Snapshot return user_settings cleanly
    const pullSettingsRes = await app.request(
      "https://worker.example/api/sync/pull?cursor=42&limit=50",
      { headers: authHeaders },
      env,
    );
    expect(pullSettingsRes.status).toBe(200);
    const pullSettingsBody = (await pullSettingsRes.json()) as SyncPullResponse;
    expect(pullSettingsBody.headSeq).toBe(44);
    expect(pullSettingsBody.changes.user_settings).toHaveLength(1);
    expect(JSON.parse(pullSettingsBody.changes.user_settings?.[0]?.settings_json ?? "{}")).toEqual({
      ...validSettings,
      fontScale: "standard",
    });

    const snapV03Res = await app.request(
      "https://worker.example/api/sync/snapshot",
      { headers: authHeaders },
      env,
    );
    expect(snapV03Res.status).toBe(200);
    const snapV03Body = (await snapV03Res.json()) as SyncSnapshotResponse;
    expect(snapV03Body.changes.user_settings).toHaveLength(1);
    expect(snapV03Body.changes.workspaces.map((w) => w.id)).toContain("ws-v01-legacy");
    expect(snapV03Body.changes.nodes.map((n) => n.id)).toEqual(
      expect.arrayContaining(["node-v01-note", "node-v02-table"]),
    );

    // 8. Verify GET /api/sync/pull with cursor >= headSeq short-circuits via single-row sync_state query!
    const originalPrepare = db.prepare.bind(db);
    const originalBatch = db.batch.bind(db);
    const recordedSqls: string[] = [];
    let batchCalls = 0;
    const instrumentedDb = {
      ...db,
      prepare(sql: string) {
        recordedSqls.push(sql);
        return originalPrepare(sql);
      },
      batch(stmts: D1PreparedStatement[]) {
        batchCalls += 1;
        return originalBatch(stmts);
      },
    } as unknown as D1Database;

    const shortCircuitPull = await app.request(
      "https://worker.example/api/sync/pull?cursor=44&limit=50",
      { headers: authHeaders },
      { ...env, DB: instrumentedDb },
    );
    expect(shortCircuitPull.status).toBe(200);
    const shortCircuitBody = (await shortCircuitPull.json()) as SyncPullResponse;
    expect(shortCircuitBody).toEqual({
      headSeq: 44,
      nextCursor: 44,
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
    expect(batchCalls).toBe(0);
    const entityTablePattern =
      /\bFROM\s+(workspaces|workspace_links|nodes|edges|provider_profiles|user_settings|chat_messages)\b/i;
    expect(recordedSqls.some((sql) => entityTablePattern.test(sql))).toBe(false);
    expect(recordedSqls.some((sql) => /FROM\s+sync_state\b/i.test(sql))).toBe(true);

    // 9. POST /api/auth/change-password fail-closed rejections leave hash, salt, token_version, and ciphertexts UNTOUCHED
    const nextSaltBytes = new Uint8Array(32).fill(7);
    const nextVaultSalt = btoa(String.fromCharCode(...nextSaltBytes));
    const wrongSaltBytes = new Uint8Array(32).fill(9);
    const wrongVaultSalt = btoa(String.fromCharCode(...wrongSaltBytes));

    // 9a. Reject plaintext secret stuffed in reencryptedSecrets
    const badPlaintextChange = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          currentPassword: legacyPassword,
          newPassword: "brand-new-v03-password",
          newVaultSalt: nextVaultSalt,
          reencryptedSecrets: [{ profileId: "prof-v01-cloud", encryptedSecret: "sk-plaintext" }],
        }),
      },
      env,
    );
    expect(badPlaintextChange.status).toBe(400);

    // 9b. Reject salt mismatch inside v2 envelope
    const badSaltChange = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          currentPassword: legacyPassword,
          newPassword: "brand-new-v03-password",
          newVaultSalt: nextVaultSalt,
          reencryptedSecrets: [
            {
              profileId: "prof-v01-cloud",
              encryptedSecret: JSON.stringify({
                v: 2,
                salt: wrongVaultSalt,
                iv: "MTIzNDU2Nzg5MDEy",
                ct: "bmV3Y2lwaGVydGV4dDEyMzQ1Njc4OTAxMjM=",
              }),
            },
          ],
        }),
      },
      env,
    );
    expect(badSaltChange.status).toBe(400);

    // 9c. Reject omitting active v2 profile when rotating password
    const missingProfileChange = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          currentPassword: legacyPassword,
          newPassword: "brand-new-v03-password",
          newVaultSalt: nextVaultSalt,
          reencryptedSecrets: [],
        }),
      },
      env,
    );
    expect(missingProfileChange.status).toBe(400);

    // Assert old hash, vaultSalt, token_version, and ciphertext are 100% untouched after all 3 rejected attempts
    expect(
      (
        sqlite.prepare("SELECT value FROM meta WHERE key = 'auth_password_hash'").get() as {
          value: string;
        }
      ).value,
    ).toBe(legacyPasswordHash);
    expect(
      (
        sqlite.prepare("SELECT value FROM meta WHERE key = 'auth_vault_salt'").get() as {
          value: string;
        }
      ).value,
    ).toBe(legacyLoginBody.vaultSalt);
    expect(
      (
        sqlite.prepare("SELECT value FROM meta WHERE key = 'auth_token_version'").get() as {
          value: string;
        }
      ).value,
    ).toBe("1");
    expect(
      (
        sqlite
          .prepare("SELECT encrypted_secret FROM provider_profiles WHERE id = 'prof-v01-cloud'")
          .get() as { encrypted_secret: string }
      ).encrypted_secret,
    ).toBe(initialV2Envelope);

    // 10. Valid atomic POST /api/auth/change-password rotates password + salt + token_version + re-encrypted profiles
    const rotatedV2Envelope = JSON.stringify({
      v: 2,
      salt: nextVaultSalt,
      iv: "OTg3NjU0MzIxMDk4",
      ct: "cm90YXRlZGNpcGhlcnRleHQxMjM0NTY3ODkw",
    });

    const atomicChangeRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          currentPassword: legacyPassword,
          newPassword: "brand-new-v03-password",
          newVaultSalt: nextVaultSalt,
          reencryptedSecrets: [{ profileId: "prof-v01-cloud", encryptedSecret: rotatedV2Envelope }],
          client: "desktop",
        }),
      },
      env,
    );
    expect(atomicChangeRes.status).toBe(200);
    const atomicChangeBody = (await atomicChangeRes.json()) as {
      ok: boolean;
      token: string;
      vaultSalt: string;
      reencryptedCount: number;
      serverSeq: number;
    };
    expect(atomicChangeBody.ok).toBe(true);
    expect(atomicChangeBody.vaultSalt).toBe(nextVaultSalt);
    expect(atomicChangeBody.reencryptedCount).toBe(1);
    expect(atomicChangeBody.serverSeq).toBe(45);

    // Old token immediately returns 401!
    const oldTokenPull = await app.request(
      "https://worker.example/api/sync/pull?cursor=44&limit=50",
      { headers: authHeaders },
      env,
    );
    expect(oldTokenPull.status).toBe(401);

    // Another device with fresh token pulls the re-encrypted provider_profile at bumped seq=45!
    const rotatedPull = await app.request(
      "https://worker.example/api/sync/pull?cursor=44&limit=50",
      { headers: { authorization: `Bearer ${atomicChangeBody.token}` } },
      env,
    );
    expect(rotatedPull.status).toBe(200);
    const rotatedPullBody = (await rotatedPull.json()) as SyncPullResponse;
    expect(rotatedPullBody.headSeq).toBe(45);
    const pulledRotatedProfile = rotatedPullBody.changes.provider_profiles.find(
      (p) => p.id === "prof-v01-cloud",
    );
    expect(pulledRotatedProfile?.encrypted_secret).toBe(rotatedV2Envelope);
    expect(pulledRotatedProfile?.seq).toBe(45);
  });
});

describe("Cloudflare D1 0004_v06_brainstorm_chat.sql 4-generation lossless migration", () => {
  const handles: TestD1Handle[] = [];

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.close();
    }
  });

  it("0004 migration is purely additive with zero BEGIN/COMMIT statements and never touches existing tables", () => {
    const sqlWithoutComments = V04_MIGRATION_SQL.replace(/--[^\n]*/g, "");
    expect(sqlWithoutComments).not.toMatch(/\bBEGIN\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bCOMMIT\b/i);
    expect(sqlWithoutComments).not.toMatch(/\bROLLBACK\b/i);
    expect(sqlWithoutComments).not.toMatch(
      /\b(ALTER|DROP|UPDATE|DELETE|INSERT)\b[^;]*\b(meta|sync_state|workspaces|workspace_links|nodes|edges|provider_profiles|user_settings|sync_ops_seen)\b/i,
    );
    expect(sqlWithoutComments).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+chat_messages/i);
    expect(sqlWithoutComments).toMatch(
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_chat_messages_ws/i,
    );
    expect(sqlWithoutComments).toMatch(
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_chat_messages_seq/i,
    );
  });

  it("migrates sequentially 0001 -> 0002 -> 0003 -> 0004 losslessly, is idempotent, and enforces chat_messages schema & indexes", () => {
    // 1. Start at v0.1 (`0001_init.sql`)
    const handle = createTestD1Database({ schemaVersion: "v0.1" });
    handles.push(handle);
    const { sqlite } = handle;

    // Seed realistic v0.1 production state
    sqlite
      .prepare("INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
      .run("auth_password_hash", "pbkdf2:sha256:v1:salt:hash", 1_700_000_000_000);
    sqlite.prepare("UPDATE sync_state SET last_seq = 50, min_valid_seq = 2 WHERE id = 1").run();

    sqlite
      .prepare(
        `INSERT INTO workspaces (
          id, title, summary, x, y, theme_token, pinned, viewport_json,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "ws-4gen-1",
        "分布式架构头脑风暴",
        "4-gen migration workspace",
        10,
        20,
        "paper",
        1,
        '{"x":0,"y":0,"zoom":0.9}',
        1_000,
        2_000,
        null,
        2,
        "client-v01",
        10,
      );

    sqlite
      .prepare(
        `INSERT INTO nodes (
          id, workspace_id, kind, parent_id, x, y, width, height,
          title, prompt, content, summary, source_selection_json,
          timeline_json, ai_meta_json, collapsed,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "node-4gen-note",
        "ws-4gen-1",
        "note",
        null,
        0,
        0,
        340,
        null,
        "核心主题",
        "",
        "原始笔记内容",
        "原始笔记内容",
        null,
        null,
        null,
        0,
        1_100,
        2_100,
        null,
        1,
        "client-v01",
        11,
      );

    sqlite
      .prepare(
        `INSERT INTO edges (
          id, workspace_id, source_node_id, target_node_id, kind, label,
          created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "edge-4gen-1",
        "ws-4gen-1",
        "node-4gen-note",
        "node-4gen-table",
        "cross_link",
        "对比",
        1_200,
        2_200,
        null,
        1,
        "client-v01",
        12,
      );

    sqlite
      .prepare(
        `INSERT INTO provider_profiles (
          id, name, adapter_kind, base_url, default_model, config_json,
          encrypted_secret, sync_scope, created_at, updated_at, deleted_at,
          client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "model-4gen-1",
        "Claude Sonnet",
        "anthropic",
        "https://api.anthropic.com",
        "claude-sonnet-4-5",
        "{}",
        null,
        "cloud",
        1_300,
        2_300,
        null,
        1,
        "client-v01",
        13,
      );

    // 2. Apply 0002_v02_schema.sql and seed a v0.2 table node
    sqlite.exec(V02_MIGRATION_SQL);
    const tableJson = JSON.stringify({
      columns: [
        { id: "c1", label: "方案" },
        { id: "c2", label: "延迟" },
      ],
      rows: [{ id: "r1", cells: { c1: "Redis", c2: "1ms" } }],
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
        "node-4gen-table",
        "ws-4gen-1",
        "table",
        "node-4gen-note",
        420,
        0,
        480,
        null,
        "方案对比",
        "",
        "",
        "2 列 × 1 行",
        null,
        null,
        null,
        tableJson,
        0,
        0,
        3_000,
        3_000,
        null,
        1,
        "client-v02",
        20,
      );

    // 3. Apply 0003_v03_sync_settings.sql and seed user_settings
    sqlite.exec(V03_MIGRATION_SQL);
    const settingsJson = JSON.stringify({
      theme: "star",
      enablePromptCache: true,
      defaultNewWorkspaceCardKind: "note",
      motionPreference: "system",
      atlasFloatEnabled: true,
      defaultProfileId: "model-4gen-1",
      fontScale: "standard",
    });
    sqlite
      .prepare(
        `INSERT INTO user_settings (
          id, settings_json, created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(DEFAULT_USER_SETTINGS_ID, settingsJson, 4_000, 4_000, null, 1, "client-v03", 30);

    // 4. Apply 0004_v06_brainstorm_chat.sql verbatim AND re-apply to verify idempotency
    sqlite.exec(V04_MIGRATION_SQL);
    sqlite.exec(V04_MIGRATION_SQL);

    // 5. Assert 100% of pre-existing rows across all prior tables remain untouched
    expect(
      sqlite.prepare("SELECT last_seq, min_valid_seq FROM sync_state WHERE id = 1").get(),
    ).toEqual({ last_seq: 50, min_valid_seq: 2 });
    expect(
      (
        sqlite.prepare("SELECT value FROM meta WHERE key = 'auth_password_hash'").get() as {
          value: string;
        }
      ).value,
    ).toBe("pbkdf2:sha256:v1:salt:hash");

    expect(sqlite.prepare("SELECT id, title FROM workspaces ORDER BY id").all()).toEqual([
      { id: "ws-4gen-1", title: "分布式架构头脑风暴" },
    ]);
    expect(sqlite.prepare("SELECT id, kind, table_json FROM nodes ORDER BY id").all()).toEqual([
      { id: "node-4gen-note", kind: "note", table_json: null },
      { id: "node-4gen-table", kind: "table", table_json: tableJson },
    ]);
    expect(sqlite.prepare("SELECT id, kind, label FROM edges ORDER BY id").all()).toEqual([
      { id: "edge-4gen-1", kind: "cross_link", label: "对比" },
    ]);
    expect(sqlite.prepare("SELECT id, settings_json FROM user_settings ORDER BY id").all()).toEqual(
      [{ id: DEFAULT_USER_SETTINGS_ID, settings_json: settingsJson }],
    );
    expect(
      sqlite.prepare("SELECT id, default_model FROM provider_profiles ORDER BY id").all(),
    ).toEqual([{ id: "model-4gen-1", default_model: "claude-sonnet-4-5" }]);

    // 6. Assert chat_messages indexes exist
    const chatIndexes = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'chat_messages'")
      .all() as Array<{ name: string }>;
    const chatIndexNames = new Set(chatIndexes.map((idx) => idx.name));
    expect(chatIndexNames.has("idx_chat_messages_ws")).toBe(true);
    expect(chatIndexNames.has("idx_chat_messages_seq")).toBe(true);

    // 7. Assert chat_messages accepts 'user' and 'assistant' rows and rejects invalid roles via CHECK
    const insertChat = sqlite.prepare(
      `INSERT INTO chat_messages (
        id, workspace_id, role, content, ops_json, referenced_node_ids_json,
        applied_summary_json, model, created_at, updated_at, deleted_at,
        client_rev, client_id, seq
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertChat.run(
      "msg-user-1",
      "ws-4gen-1",
      "user",
      "@核心主题 拆解成两个分支",
      null,
      JSON.stringify(["node-4gen-note"]),
      null,
      "",
      5_000,
      5_000,
      null,
      1,
      "client-v06",
      51,
    );
    insertChat.run(
      "msg-assistant-1",
      "ws-4gen-1",
      "assistant",
      "已按互斥与容错拆解两个分支。",
      JSON.stringify([{ op: "create_node", tempId: "t1", title: "互斥原语" }]),
      JSON.stringify(["node-4gen-note"]),
      JSON.stringify({ createdNodes: 1, updatedNodes: 0, deletedNodes: 0 }),
      "claude-sonnet-4-5",
      5_001,
      5_001,
      null,
      1,
      "client-v06",
      52,
    );

    const chatRows = sqlite
      .prepare("SELECT id, role, content, model FROM chat_messages ORDER BY created_at ASC")
      .all();
    expect(chatRows).toEqual([
      {
        id: "msg-user-1",
        role: "user",
        content: "@核心主题 拆解成两个分支",
        model: "",
      },
      {
        id: "msg-assistant-1",
        role: "assistant",
        content: "已按互斥与容错拆解两个分支。",
        model: "claude-sonnet-4-5",
      },
    ]);

    expect(() =>
      insertChat.run(
        "msg-invalid-role",
        "ws-4gen-1",
        "system",
        "Should fail CHECK constraint",
        null,
        null,
        null,
        "",
        5_002,
        5_002,
        null,
        1,
        "client-v06",
        53,
      ),
    ).toThrow(/CHECK constraint failed/i);
  });
});
