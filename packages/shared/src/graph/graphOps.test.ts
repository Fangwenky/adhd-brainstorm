import { describe, expect, it } from "vitest";
import {
  type CanvasEdge,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createTableData,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
} from "../schema/domain.js";
import { isValidTableJson } from "../sync/protocol.js";
import { wouldCreateCycle } from "./context.js";
import {
  type BrainstormTurnUndoEntry,
  createBrainstormTurnExecutor,
  executeGraphOps,
  type GraphOp,
  type GraphOpsState,
  redoBrainstormTurn,
  remapBrainstormTurnUndoEntry,
  undoBrainstormTurn,
} from "./graphOps.js";

function makeDeterministicGenerators(startTime = 10_000) {
  let clock = startTime;
  let seq = 0;
  return {
    now: () => {
      clock += 10;
      return clock;
    },
    generateId: (prefix: "node" | "edge" | "item") => {
      seq += 1;
      return `${prefix}-gen-${seq}`;
    },
  };
}

function makeInitialState(): GraphOpsState {
  const n1 = createNoteNode({
    id: "uuid-root",
    workspaceId: "ws-1",
    title: "分布式锁选型",
    content: "核心诉求：互斥与高可用。",
    isRoot: true,
    createdAt: 1_000,
    updatedAt: 1_000,
  });
  const n2 = createNoteNode({
    id: "uuid-redis",
    workspaceId: "ws-1",
    parentId: "uuid-root",
    title: "Redis",
    content: "单实例 SET NX PX。",
    createdAt: 1_100,
    updatedAt: 1_100,
  });
  const n3 = createNoteNode({
    id: "uuid-child",
    workspaceId: "ws-1",
    parentId: "uuid-redis",
    title: "Redlock 争议",
    content: "GC 停顿与时钟漂移。",
    createdAt: 1_200,
    updatedAt: 1_200,
  });
  const e1 = createCanvasEdge({
    id: "edge-root-redis",
    workspaceId: "ws-1",
    sourceNodeId: "uuid-root",
    targetNodeId: "uuid-redis",
    kind: "branch",
    label: "方案",
    createdAt: 1_100,
    updatedAt: 1_100,
  });
  const e2 = createCanvasEdge({
    id: "edge-redis-child",
    workspaceId: "ws-1",
    sourceNodeId: "uuid-redis",
    targetNodeId: "uuid-child",
    kind: "branch",
    createdAt: 1_200,
    updatedAt: 1_200,
  });
  return {
    workspaceId: "ws-1",
    nodes: [n1, n2, n3],
    edges: [e1, e2],
  };
}

describe("Pure-function Graph Ops executor & tombstone-safe atomic undo/redo", () => {
  it("executes all 8 + 1 primitives with tempId chaining, short-alias resolution, and UUID resolution", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators();

    const tableData = createTableData({
      columns: [
        { id: "c1", label: "维度" },
        { id: "c2", label: "Redis" },
        { id: "c3", label: "etcd" },
      ],
      rows: [{ id: "r1", cells: { c1: "一致性", c2: "AP", c3: "CP" } }],
    });

    const result = executeGraphOps(
      initial,
      [
        // 1. create_node (note, tempId, alias parentId)
        {
          op: "create_node",
          tempId: "t1",
          parentId: "N1",
          title: "etcd / ZooKeeper",
          content: "基于 Raft 租约的强一致锁。",
          keyPoints: ["CP 强一致", "吞吐较低"],
          edgeLabel: "强一致方案",
        },
        // 2. create_node (table, chained to tempId t1)
        {
          op: "create_node",
          tempId: "t2",
          kind: "table",
          parentId: "t1",
          title: "选型对比表",
          table: tableData,
        },
        // 3. create_node (timeline_task)
        {
          op: "create_node",
          tempId: "t3",
          kind: "timeline_task",
          parentId: "N1",
          title: "压测排期",
          timelineItems: [
            { title: "搭建 Redis 压测", status: "doing", priority: "high" },
            { title: "搭建 etcd 压测", status: "todo", priority: "medium" },
          ],
        },
        // 4. update_node (append mode using alias N2)
        {
          op: "update_node",
          nodeId: "N2",
          mode: "append",
          title: "Redis / Redlock",
          content: "补充：需配合 fencing token。",
          keyPoints: ["毫秒级延迟"],
        },
        // 5. connect_nodes (cross_link between alias N2 and tempId t1)
        {
          op: "connect_nodes",
          sourceId: "N2",
          targetId: "t1",
          kind: "cross_link",
          label: "对比",
        },
        // 6. reparent_node (move N3 under t1)
        {
          op: "reparent_node",
          nodeId: "N3",
          newParentId: "t1",
          edgeLabel: "风险",
        },
        // 7. convert_node_kind (convert uuid-child to timeline_task via real UUID)
        {
          op: "convert_node_kind",
          nodeId: "uuid-child",
          targetKind: "timeline_task",
        },
        // 8. set_root (mark t1 as root)
        {
          op: "set_root",
          nodeId: "t1",
          isRoot: true,
        },
        // 9. disconnect_nodes (remove cross_link N2 -> t1)
        {
          op: "disconnect_nodes",
          sourceId: "N2",
          targetId: "t1",
        },
        // 10. organize_layout
        {
          op: "organize_layout",
          scope: "group",
          rootNodeId: "N1",
        },
      ],
      {
        aliasToRealId: { N1: "uuid-root", N2: "uuid-redis", N3: "uuid-child" },
        now,
        generateId,
        defaultModel: "claude-sonnet-4-5",
      },
    );

    // Immutability check: original state untouched
    expect(initial.nodes).toHaveLength(3);
    expect(initial.nodes[1]?.title).toBe("Redis");

    const t1RealId = result.tempIdToRealId.t1 ?? "";
    const t2RealId = result.tempIdToRealId.t2 ?? "";
    const t3RealId = result.tempIdToRealId.t3 ?? "";
    expect(t1RealId).toBeTruthy();
    expect(t2RealId).toBeTruthy();
    expect(t3RealId).toBeTruthy();

    const byId = new Map(result.state.nodes.map((n) => [n.id, n]));
    expect(byId.get(t1RealId)?.isRoot).toBe(true);
    expect(byId.get(t1RealId)?.aiMeta?.keyPoints).toEqual(["CP 强一致", "吞吐较低"]);
    expect(byId.get(t2RealId)?.kind).toBe("table");
    const t3Node = byId.get(t3RealId);
    expect(t3Node?.kind).toBe("timeline_task");
    if (t3Node?.kind === "timeline_task") {
      expect(t3Node.timeline.items).toHaveLength(2);
    }

    const updatedRedis = byId.get("uuid-redis");
    expect(updatedRedis?.title).toBe("Redis / Redlock");
    expect(updatedRedis?.content).toBe("单实例 SET NX PX。\n\n补充：需配合 fencing token。");
    expect(updatedRedis?.aiMeta?.keyPoints).toEqual(["毫秒级延迟"]);

    const movedChild = byId.get("uuid-child");
    expect(movedChild?.parentId).toBe(t1RealId);
    expect(movedChild?.kind).toBe("timeline_task");

    // Cross-link N2 -> t1 was created then soft-deleted by disconnect_nodes
    const crossEdges = result.state.edges.filter((e) => e.kind === "cross_link");
    expect(crossEdges).toHaveLength(1);
    expect(crossEdges[0]?.deletedAt).not.toBeNull();

    // Receipt summary assertions
    expect(result.summary.createdNodes).toBe(3);
    expect(result.summary.skippedOps).toBe(0);
    expect(result.summary.layoutRequest).toEqual({ scope: "group", rootNodeId: "uuid-root" });
    expect(result.summary.entries.some((e) => e.symbol === "+" && e.nodeId === t1RealId)).toBe(
      true,
    );
    expect(
      result.summary.entries.some(
        (e) => e.symbol === "↻" && e.description === "Redis → Redis / Redlock",
      ),
    ).toBe(true);
    expect(result.summary.entries.some((e) => e.symbol === "~")).toBe(true);
    expect(result.summary.entries.some((e) => e.symbol === "−")).toBe(true);
  });

  it("enforces safety guards: skips hallucinated/deleted IDs, respects busyIds, rejects reparent cycles, and downgrades cyclic branch connects to cross_link", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators();

    const result = executeGraphOps(
      initial,
      [
        // Hallucinated ID -> skipped safely
        { op: "update_node", nodeId: "N999", title: "Ghost" },
        // Busy node -> skipped with reason "busy"
        { op: "update_node", nodeId: "N2", title: "Should not overwrite user edit" },
        { op: "delete_node", nodeId: "N2" },
        // Reparent cycle: uuid-root -> uuid-redis -> uuid-child, moving root under child creates cycle -> rejected
        { op: "reparent_node", nodeId: "N1", newParentId: "N3" },
        // Cyclic connect_nodes(branch): N3 -> N1 would create cycle -> safely degrades to cross_link!
        { op: "connect_nodes", sourceId: "N3", targetId: "N1", kind: "branch", label: "反馈" },
        // Self-loop -> skipped
        { op: "connect_nodes", sourceId: "N1", targetId: "N1", kind: "cross_link" },
      ],
      {
        aliasToRealId: { N1: "uuid-root", N2: "uuid-redis", N3: "uuid-child" },
        busyIds: new Set(["uuid-redis"]),
        now,
        generateId,
      },
    );

    // Busy node uuid-redis is 100% untouched
    const redis = result.state.nodes.find((n) => n.id === "uuid-redis");
    expect(redis?.title).toBe("Redis");
    expect(redis?.deletedAt).toBeNull();

    // Root was NOT reparented under child
    const root = result.state.nodes.find((n) => n.id === "uuid-root");
    expect(root?.parentId).toBeNull();

    // Cyclic branch connect degraded safely to cross_link
    const degradedEdge = result.state.edges.find(
      (e) =>
        e.sourceNodeId === "uuid-child" && e.targetNodeId === "uuid-root" && e.deletedAt === null,
    );
    expect(degradedEdge?.kind).toBe("cross_link");
    expect(degradedEdge?.label).toBe("反馈");

    expect(result.summary.skipped.map((s) => s.reason)).toEqual([
      "not_found",
      "busy",
      "busy",
      "cycle",
      "self_loop",
    ]);
    expect(result.summary.skipped[1]?.targetId).toBe("uuid-redis");
  });

  it("handles delete_node cascade: false vs cascade: true accurately", () => {
    const initial = makeInitialState();
    const g1 = makeDeterministicGenerators();

    // 1. cascade: false (default) deletes ONLY uuid-redis and detaches uuid-child cleanly
    const nonCascade = executeGraphOps(initial, [{ op: "delete_node", nodeId: "uuid-redis" }], g1);
    const activeNonCascade = nonCascade.state.nodes.filter((n) => n.deletedAt === null);
    expect(activeNonCascade.map((n) => n.id).sort()).toEqual(["uuid-child", "uuid-root"]);
    expect(activeNonCascade.find((n) => n.id === "uuid-child")?.parentId).toBeNull();
    // Both incident edges to uuid-redis were soft-deleted
    expect(nonCascade.state.edges.filter((e) => e.deletedAt === null)).toHaveLength(0);

    // 2. cascade: true deletes uuid-redis AND its descendant uuid-child
    const g2 = makeDeterministicGenerators();
    const cascade = executeGraphOps(
      initial,
      [{ op: "delete_node", nodeId: "uuid-redis", cascade: true }],
      g2,
    );
    const activeCascade = cascade.state.nodes.filter((n) => n.deletedAt === null);
    expect(activeCascade.map((n) => n.id)).toEqual(["uuid-root"]);
    expect(cascade.summary.deletedNodes).toBe(2);
  });

  it("supports full lossless apply -> undo -> redo with tombstone-safe fresh UUID allocation & child/edge remapping", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators(20_000);

    // Turn performs: create new node, update root, AND delete uuid-redis (which has surviving child uuid-child and 2 edges!)
    const applied = executeGraphOps(
      initial,
      [
        {
          op: "create_node",
          tempId: "t1",
          parentId: "uuid-root",
          title: "新增分支",
          content: "新内容",
        },
        {
          op: "update_node",
          nodeId: "uuid-root",
          title: "分布式锁选型（已更新）",
        },
        {
          op: "delete_node",
          nodeId: "uuid-redis",
          cascade: false,
        },
      ],
      { now, generateId },
    );

    const createdNodeId = applied.tempIdToRealId.t1 ?? "";
    expect(createdNodeId).toBeTruthy();
    expect(applied.state.nodes.find((n) => n.id === "uuid-redis")?.deletedAt).not.toBeNull();
    expect(applied.state.nodes.find((n) => n.id === "uuid-child")?.parentId).toBeNull();

    // --- UNDO ---
    const undone = undoBrainstormTurn(applied.state, applied.undoEntry, { now, generateId });
    expect(undone.partial).toBe(false);

    // 1. Created node & its edge are soft-deleted
    expect(undone.state.nodes.find((n) => n.id === createdNodeId)?.deletedAt).not.toBeNull();
    const createdEdgeId = applied.undoEntry.createdEdgeIds[0] ?? "";
    expect(createdEdgeId).toBeTruthy();
    expect(undone.state.edges.find((e) => e.id === createdEdgeId)?.deletedAt).not.toBeNull();

    // 2. Modified root node restored to original title with monotonically bumped updatedAt
    const restoredRoot = undone.state.nodes.find((n) => n.id === "uuid-root");
    const appliedRoot = applied.state.nodes.find((n) => n.id === "uuid-root");
    expect(restoredRoot?.title).toBe("分布式锁选型");
    expect(restoredRoot?.updatedAt ?? 0).toBeGreaterThan(appliedRoot?.updatedAt ?? 0);

    // 3. Tombstone-safe restoration: old uuid-redis stays TOMBSTONED; restored Redis gets a FRESH UUID!
    const oldRedisTombstone = undone.state.nodes.find((n) => n.id === "uuid-redis");
    expect(oldRedisTombstone?.deletedAt).not.toBeNull();

    const freshRedisId = undone.restoredNodeIdMap["uuid-redis"];
    expect(freshRedisId).toBeTruthy();
    expect(freshRedisId).not.toBe("uuid-redis");

    const freshRedis = undone.state.nodes.find((n) => n.id === freshRedisId);
    expect(freshRedis?.deletedAt).toBeNull();
    expect(freshRedis?.title).toBe("Redis");
    expect(freshRedis?.parentId).toBe("uuid-root");

    // 4. Surviving child uuid-child's parentId was remapped to freshRedisId!
    const survivingChild = undone.state.nodes.find((n) => n.id === "uuid-child");
    expect(survivingChild?.parentId).toBe(freshRedisId);

    // 5. Both incident edges restored with FRESH UUIDs and remapped endpoints (old edges stay tombstoned!)
    expect(undone.state.edges.find((e) => e.id === "edge-root-redis")?.deletedAt).not.toBeNull();
    expect(undone.state.edges.find((e) => e.id === "edge-redis-child")?.deletedAt).not.toBeNull();

    const activeEdgesAfterUndo = undone.state.edges.filter((e) => e.deletedAt === null);
    expect(activeEdgesAfterUndo).toHaveLength(2);
    expect(
      activeEdgesAfterUndo.some(
        (e: CanvasEdge) => e.sourceNodeId === "uuid-root" && e.targetNodeId === freshRedisId,
      ),
    ).toBe(true);
    expect(
      activeEdgesAfterUndo.some(
        (e: CanvasEdge) => e.sourceNodeId === freshRedisId && e.targetNodeId === "uuid-child",
      ),
    ).toBe(true);

    // --- REDO ---
    const redone = redoBrainstormTurn(undone.state, undone.redoEntry, { now, generateId });
    expect(redone.partial).toBe(false);

    // 1. Created node re-appears with a FRESH UUID (never resurrecting tombstoned createdNodeId!)
    expect(redone.state.nodes.find((n) => n.id === createdNodeId)?.deletedAt).not.toBeNull();
    const redoCreatedId = redone.redoNodeIdMap[createdNodeId];
    expect(redoCreatedId).toBeTruthy();
    expect(redoCreatedId).not.toBe(createdNodeId);
    const redoCreatedNode = redone.state.nodes.find((n) => n.id === redoCreatedId);
    expect(redoCreatedNode?.deletedAt).toBeNull();
    expect(redoCreatedNode?.title).toBe("新增分支");
    expect(redoCreatedNode?.parentId).toBe("uuid-root");

    // 2. Root title re-applied
    expect(redone.state.nodes.find((n) => n.id === "uuid-root")?.title).toBe(
      "分布式锁选型（已更新）",
    );

    // 3. Restored freshRedis is soft-deleted again, and surviving child detached!
    expect(redone.state.nodes.find((n) => n.id === freshRedisId)?.deletedAt).not.toBeNull();
    expect(redone.state.nodes.find((n) => n.id === "uuid-child")?.parentId).toBeNull();

    // Active nodes after redo match post-apply topology 100%
    const activeNodesAfterRedo = redone.state.nodes.filter((n) => n.deletedAt === null);
    expect(activeNodesAfterRedo.map((n) => n.title).sort()).toEqual([
      "Redlock 争议",
      "分布式锁选型（已更新）",
      "新增分支",
    ]);
    const activeEdgesAfterRedo = redone.state.edges.filter((e) => e.deletedAt === null);
    expect(activeEdgesAfterRedo).toHaveLength(1);
    expect(activeEdgesAfterRedo[0]?.sourceNodeId).toBe("uuid-root");
    expect(activeEdgesAfterRedo[0]?.targetNodeId).toBe(redoCreatedId);
  });

  it("supports partial undo when a node was manually modified after the turn", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators(30_000);

    const applied = executeGraphOps(
      initial,
      [
        { op: "update_node", nodeId: "uuid-root", title: "AI 改过的标题" },
        { op: "update_node", nodeId: "uuid-redis", title: "AI 改过的 Redis" },
      ],
      { now, generateId },
    );

    // User manually edits uuid-root AFTER the turn completed (bumping updatedAt)
    const userEditedState: GraphOpsState = {
      ...applied.state,
      nodes: applied.state.nodes.map((n) =>
        n.id === "uuid-root"
          ? { ...n, title: "用户亲手改的标题", updatedAt: n.updatedAt + 5_000 }
          : n,
      ),
    };

    const undone = undoBrainstormTurn(userEditedState, applied.undoEntry, { now, generateId });
    expect(undone.partial).toBe(true);
    expect(undone.skippedModifiedNodeIds).toEqual(["uuid-root"]);
    // Manually edited uuid-root is preserved; untouched uuid-redis is cleanly restored!
    expect(undone.state.nodes.find((n) => n.id === "uuid-root")?.title).toBe("用户亲手改的标题");
    expect(undone.state.nodes.find((n) => n.id === "uuid-redis")?.title).toBe("Redis");
  });

  it("[v0.6 R2 P0-1/P1-4] enforces table 0-column rejection, 256KiB cap fitting, GFM fallback, and blocks table sidecars on non-table nodes", () => {
    const initial = makeInitialState();
    const tlNode = createTimelineTaskNode({
      id: "uuid-tl",
      workspaceId: "ws-1",
      title: "里程碑",
      createdAt: 1_300,
      updatedAt: 1_300,
    });
    const stateWithTl: GraphOpsState = {
      ...initial,
      nodes: [...initial.nodes, tlNode],
    };
    const { now, generateId } = makeDeterministicGenerators(40_000);

    // Oversized > 256 KiB table
    const hugeTable = {
      columns: [
        { id: "token", label: "Token" },
        { id: "note", label: "Note" },
      ],
      rows: Array.from({ length: 180 }, (_, idx) => ({
        id: `row-${idx + 1}`,
        cells: { token: "汉".repeat(500), note: `row-${idx + 1}` },
      })),
    };
    expect(new TextEncoder().encode(JSON.stringify(hugeTable)).byteLength).toBeGreaterThan(
      256 * 1024,
    );

    const validSmallTable = createTableData({
      columns: [{ id: "c1", label: "Col" }],
      rows: [{ id: "r1", cells: { c1: "Val" } }],
    });

    const result = executeGraphOps(
      stateWithTl,
      [
        // 1. 0-column table rejected cleanly (no RangeError)
        {
          op: "create_node",
          kind: "table",
          title: "零列表格",
          table: { columns: [], rows: [] },
        },
        // 2. Oversized > 256 KiB table trimmed & normalized cleanly
        {
          op: "create_node",
          tempId: "t_huge",
          kind: "table",
          title: "超大表格",
          table: hugeTable,
        },
        // 3. GFM Markdown fallback when kind === "table" omits op.table
        {
          op: "create_node",
          tempId: "t_gfm",
          kind: "table",
          title: "GFM 表格",
          content: "| 方案 | 延迟 |\n| --- | --- |\n| Redis | 1ms |\n| etcd | 5ms |",
        },
        // 4. update_node with ONLY table on note node -> rejected cleanly without attaching table sidecar
        {
          op: "update_node",
          nodeId: "uuid-root",
          table: validSmallTable,
        },
        // 5. update_node with title + table on timeline_task -> applies title, ignores table without attaching sidecar
        {
          op: "update_node",
          nodeId: "uuid-tl",
          title: "里程碑 v2",
          table: validSmallTable,
        },
      ],
      { now, generateId },
    );

    // 0-column create_node and table-only update on note were skipped with invalid_op
    expect(result.summary.skipped.map((s) => s.reason)).toEqual(["invalid_op", "invalid_op"]);

    // Oversized table trimmed to <= 256 KiB and column IDs normalized to col-1/col-2
    const hugeNode = result.state.nodes.find((n) => n.id === result.tempIdToRealId.t_huge);
    expect(hugeNode?.kind).toBe("table");
    if (hugeNode?.kind === "table") {
      expect(hugeNode.table.columns.map((c) => c.id)).toEqual(["col-1", "col-2"]);
      expect(isValidTableJson(JSON.stringify(hugeNode.table))).toBe(true);
    }

    // GFM table fallback parsed valid TableData
    const gfmNode = result.state.nodes.find((n) => n.id === result.tempIdToRealId.t_gfm);
    expect(gfmNode?.kind).toBe("table");
    if (gfmNode?.kind === "table") {
      expect(gfmNode.table.columns.map((c) => c.label)).toEqual(["方案", "延迟"]);
      expect(gfmNode.table.rows).toHaveLength(2);
      expect(isValidTableJson(JSON.stringify(gfmNode.table))).toBe(true);
    }

    // Neither note nor timeline_task got a table sidecar attached!
    expect(result.state.nodes.find((n) => n.id === "uuid-root")?.table).toBeUndefined();
    const updatedTl = result.state.nodes.find((n) => n.id === "uuid-tl");
    expect(updatedTl?.title).toBe("里程碑 v2");
    expect(updatedTl?.table).toBeUndefined();
  });

  it("[v0.6 R2 P0-2] undoBrainstormTurn preserves zero dangling parentId and zero active edges to tombstones with external child, external edge, and skipped modified target", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators(50_000);

    // Turn creates node t1 under uuid-root, and reparents uuid-child under t1
    const applied = executeGraphOps(
      initial,
      [
        { op: "create_node", tempId: "t1", parentId: "uuid-root", title: "新节点 T1" },
        { op: "reparent_node", nodeId: "uuid-child", newParentId: "t1" },
      ],
      { now, generateId },
    );
    const t1Id = applied.tempIdToRealId.t1 ?? "";
    expect(t1Id).toBeTruthy();

    // External user actions AFTER the turn:
    // 1) Adds external child node under t1 + external branch edge t1 -> ext-child
    // 2) Adds external cross_link edge ext-link touching t1
    // 3) Modifies uuid-child externally so uuid-child is SKIPPED during undo!
    const extChild = createNoteNode({
      id: "ext-child",
      workspaceId: "ws-1",
      parentId: t1Id,
      title: "外部子节点",
      sourceSelection: createSourceSelection({
        sourceNodeId: t1Id,
        quote: "quote",
        startOffset: 0,
        endOffset: 5,
      }),
      createdAt: 60_000,
      updatedAt: 60_000,
    });
    const extBranchEdge = createCanvasEdge({
      id: "ext-edge-branch",
      workspaceId: "ws-1",
      sourceNodeId: t1Id,
      targetNodeId: "ext-child",
      kind: "branch",
      createdAt: 60_000,
      updatedAt: 60_000,
    });
    const extCrossEdge = createCanvasEdge({
      id: "ext-edge-cross",
      workspaceId: "ws-1",
      sourceNodeId: t1Id,
      targetNodeId: "uuid-redis",
      kind: "cross_link",
      label: "外部连线",
      createdAt: 60_010,
      updatedAt: 60_010,
    });

    const mutatedState: GraphOpsState = {
      workspaceId: "ws-1",
      nodes: [
        ...applied.state.nodes.map((n) =>
          n.id === "uuid-child" ? { ...n, title: "用户改过的子节点", updatedAt: 65_000 } : n,
        ),
        extChild,
      ],
      edges: [...applied.state.edges, extBranchEdge, extCrossEdge],
    };

    const undone = undoBrainstormTurn(mutatedState, applied.undoEntry, { now, generateId });
    expect(undone.partial).toBe(true);
    expect(undone.skippedModifiedNodeIds).toEqual(["uuid-child"]);

    const activeNodeIds = new Set(
      undone.state.nodes.filter((n) => n.deletedAt === null).map((n) => n.id),
    );
    // t1 was soft-deleted
    expect(activeNodeIds.has(t1Id)).toBe(false);

    // ZERO active edges pointing to any tombstoned node!
    const activeEdges = undone.state.edges.filter((e) => e.deletedAt === null);
    for (const e of activeEdges) {
      expect(activeNodeIds.has(e.sourceNodeId)).toBe(true);
      expect(activeNodeIds.has(e.targetNodeId)).toBe(true);
    }
    expect(undone.state.edges.find((e) => e.id === "ext-edge-branch")?.deletedAt).not.toBeNull();
    expect(undone.state.edges.find((e) => e.id === "ext-edge-cross")?.deletedAt).not.toBeNull();

    // ZERO dangling parentId across ALL active nodes (including ext-child AND skipped uuid-child!)
    for (const n of undone.state.nodes.filter((x) => x.deletedAt === null)) {
      if (n.parentId !== null) {
        expect(activeNodeIds.has(n.parentId)).toBe(true);
      }
      if (n.sourceSelection) {
        expect(n.sourceSelection.sourceNodeId).toBe(n.parentId);
      }
    }
    const extChildAfter = undone.state.nodes.find((n) => n.id === "ext-child");
    expect(extChildAfter?.parentId).toBeNull();
    expect(extChildAfter?.sourceSelection).toBeNull();
    expect(extChildAfter?.updatedAt ?? 0).toBeGreaterThan(60_000);

    // Skipped uuid-child did NOT get an old conflicting incoming branch edge restored onto it!
    const incomingToSkipped = activeEdges.filter(
      (e) => e.kind === "branch" && e.targetNodeId === "uuid-child",
    );
    expect(incomingToSkipped).toHaveLength(0);
  });

  it("[v0.6 R2 P0-3] redoBrainstormTurn avoids duplicate edges, detaches surviving children on re-delete, and preserves incoming branch edges of skipped restored nodes", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators(70_000);

    // Turn creates t1 under uuid-root AND deletes uuid-redis (cascade: false)
    const applied = executeGraphOps(
      initial,
      [
        { op: "create_node", tempId: "t1", parentId: "uuid-root", title: "新分支 T1" },
        { op: "delete_node", nodeId: "uuid-redis", cascade: false },
      ],
      { now, generateId },
    );
    const t1Id = applied.tempIdToRealId.t1 ?? "";
    expect(t1Id).toBeTruthy();

    // Modify t1 externally so t1 AND its incoming branch edge (uuid-root -> t1) survive undo!
    const stateWithModifiedT1: GraphOpsState = {
      ...applied.state,
      nodes: applied.state.nodes.map((n) =>
        n.id === t1Id ? { ...n, title: "用户改过 T1", updatedAt: n.updatedAt + 1_000 } : n,
      ),
    };

    const undone = undoBrainstormTurn(stateWithModifiedT1, applied.undoEntry, { now, generateId });
    const freshRedisId = undone.restoredNodeIdMap["uuid-redis"] ?? "";
    expect(freshRedisId).toBeTruthy();
    // Because uuid-root -> t1 survived undo, redoEntry.createdEdgeIds must NOT contain it!
    expect(undone.redoEntry.createdEdgeIds).toHaveLength(0);

    // Case A: Add an external child under freshRedisId before redo -> redo re-deletes freshRedisId and detaches external child!
    const extChildOfRestored = createNoteNode({
      id: "ext-child-of-restored",
      workspaceId: "ws-1",
      parentId: freshRedisId,
      title: "挂在恢复节点下的子卡",
      createdAt: 80_000,
      updatedAt: 80_000,
    });
    const stateBeforeRedoA: GraphOpsState = {
      ...undone.state,
      nodes: [...undone.state.nodes, extChildOfRestored],
    };
    const redoneA = redoBrainstormTurn(stateBeforeRedoA, undone.redoEntry, { now, generateId });
    // Zero duplicate active branch edges into t1
    const activeRootToT1 = redoneA.state.edges.filter(
      (e) =>
        e.deletedAt === null &&
        e.kind === "branch" &&
        e.sourceNodeId === "uuid-root" &&
        e.targetNodeId === t1Id,
    );
    expect(activeRootToT1).toHaveLength(1);
    // Surviving external child of re-deleted freshRedisId was detached cleanly
    expect(redoneA.state.nodes.find((n) => n.id === freshRedisId)?.deletedAt).not.toBeNull();
    expect(redoneA.state.nodes.find((n) => n.id === "ext-child-of-restored")?.parentId).toBeNull();

    // Case B: User manually edits restored freshRedisId before redo -> redo SKIPS deleting it and PRESERVES its incoming branch edge!
    const stateBeforeRedoB: GraphOpsState = {
      ...undone.state,
      nodes: undone.state.nodes.map((n) =>
        n.id === freshRedisId
          ? { ...n, title: "用户编辑了恢复的 Redis", updatedAt: n.updatedAt + 2_000 }
          : n,
      ),
    };
    const redoneB = redoBrainstormTurn(stateBeforeRedoB, undone.redoEntry, { now, generateId });
    expect(redoneB.partial).toBe(true);
    expect(redoneB.skippedModifiedNodeIds).toContain(freshRedisId);
    expect(redoneB.state.nodes.find((n) => n.id === freshRedisId)?.deletedAt).toBeNull();
    // Incoming branch edge uuid-root -> freshRedisId MUST be preserved!
    const preservedIncoming = redoneB.state.edges.filter(
      (e) =>
        e.deletedAt === null &&
        e.kind === "branch" &&
        e.sourceNodeId === "uuid-root" &&
        e.targetNodeId === freshRedisId,
    );
    expect(preservedIncoming).toHaveLength(1);
  });

  it("[v0.6 R2 P0-4] enforces DAG cycle avoidance, active-parent check, and sourceSelection.sourceNodeId remapping on undo & redo", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators(90_000);

    // 1. Cycle avoidance on undo: reparent uuid-child -> null (removes edge-redis-child),
    //    then externally add reverse branch edge uuid-child -> uuid-redis, then undo!
    const appliedReparent = executeGraphOps(
      initial,
      [{ op: "reparent_node", nodeId: "uuid-child", newParentId: null }],
      { now, generateId },
    );
    const reverseBranch = createCanvasEdge({
      id: "ext-reverse-branch",
      workspaceId: "ws-1",
      sourceNodeId: "uuid-child",
      targetNodeId: "uuid-redis",
      kind: "branch",
      createdAt: 95_000,
      updatedAt: 95_000,
    });
    const stateWithReverse: GraphOpsState = {
      ...appliedReparent.state,
      edges: [...appliedReparent.state.edges, reverseBranch],
    };
    const undoneCycleSafe = undoBrainstormTurn(stateWithReverse, appliedReparent.undoEntry, {
      now,
      generateId,
    });
    // Restoring uuid-redis -> uuid-child would form a cycle with ext-reverse-branch -> MUST be skipped!
    const activeBranchesUndo = undoneCycleSafe.state.edges.filter(
      (e) => e.deletedAt === null && e.kind === "branch",
    );
    expect(
      activeBranchesUndo.some(
        (e) => e.sourceNodeId === "uuid-redis" && e.targetNodeId === "uuid-child",
      ),
    ).toBe(false);
    expect(wouldCreateCycle(activeBranchesUndo, "uuid-redis", "uuid-child")).toBe(true);
    expect(undoneCycleSafe.state.nodes.find((n) => n.id === "uuid-child")?.parentId).toBeNull();

    // 2. Dead-parent detachment & sourceSelection.sourceNodeId remapping on redo:
    const appliedWithCreated = executeGraphOps(
      initial,
      [
        { op: "create_node", tempId: "t1", parentId: "uuid-root", title: "父卡 T1" },
        { op: "reparent_node", nodeId: "uuid-child", newParentId: "t1" },
      ],
      { now, generateId },
    );
    const t1Id = appliedWithCreated.tempIdToRealId.t1 ?? "";
    expect(t1Id).toBeTruthy();
    const origChildAfter = appliedWithCreated.undoEntry.afterNodes["uuid-child"];
    if (!origChildAfter) {
      throw new Error("Expected uuid-child in afterNodes");
    }
    // Inject sourceSelection pointing to t1Id on uuid-child's afterNodes snapshot to verify redo remapping!
    const entryWithSelection = {
      ...appliedWithCreated.undoEntry,
      afterNodes: {
        ...appliedWithCreated.undoEntry.afterNodes,
        "uuid-child": {
          ...origChildAfter,
          sourceSelection: createSourceSelection({
            sourceNodeId: t1Id,
            quote: "quoted text",
            startOffset: 0,
            endOffset: 11,
          }),
        },
      },
    };
    const undoneSel = undoBrainstormTurn(appliedWithCreated.state, entryWithSelection, {
      now,
      generateId,
    });
    const redoneSel = redoBrainstormTurn(undoneSel.state, undoneSel.redoEntry, {
      now,
      generateId,
    });
    const freshT1Id = redoneSel.redoNodeIdMap[t1Id] ?? "";
    expect(freshT1Id).toBeTruthy();
    expect(freshT1Id).not.toBe(t1Id);
    const childAfterRedo = redoneSel.state.nodes.find((n) => n.id === "uuid-child");
    expect(childAfterRedo?.parentId).toBe(freshT1Id);
    expect(childAfterRedo?.sourceSelection?.sourceNodeId).toBe(freshT1Id);

    // 3. Dead-parent detachment when external deletion removed uuid-root before redo
    const stateWithDeadRoot: GraphOpsState = {
      ...undoneSel.state,
      nodes: undoneSel.state.nodes.map((n) =>
        n.id === "uuid-root" ? { ...n, deletedAt: 99_000, updatedAt: 99_000 } : n,
      ),
    };
    const redoneDeadParent = redoBrainstormTurn(stateWithDeadRoot, undoneSel.redoEntry, {
      now,
      generateId,
    });
    const recreatedT1 = redoneDeadParent.state.nodes.find(
      (n) => n.id === redoneDeadParent.redoNodeIdMap[t1Id],
    );
    expect(recreatedT1?.parentId).toBeNull();
  });

  it("[v0.6 R2 P0-5] remapBrainstormTurnUndoEntry supports multi-turn chained undo -> redo -> undo without orphaned nodes or tombstone resurrection", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators(100_000);

    // Turn 1: creates node A under uuid-root
    const turn1 = executeGraphOps(
      initial,
      [{ op: "create_node", tempId: "tA", parentId: "uuid-root", title: "Turn 1 Node A" }],
      { now, generateId },
    );
    const nodeAId = turn1.tempIdToRealId.tA ?? "";
    expect(nodeAId).toBeTruthy();

    // Turn 2: deletes node A
    const turn2 = executeGraphOps(turn1.state, [{ op: "delete_node", nodeId: nodeAId }], {
      now,
      generateId,
    });
    expect(turn2.state.nodes.find((n) => n.id === nodeAId)?.deletedAt).not.toBeNull();

    // Undo Turn 2 -> restores A as fresh UUID A' (never resurrects tombstoned A!)
    const undoT2 = undoBrainstormTurn(turn2.state, turn2.undoEntry, { now, generateId });
    const nodeAPrimeId = undoT2.restoredNodeIdMap[nodeAId] ?? "";
    expect(nodeAPrimeId).toBeTruthy();
    expect(nodeAPrimeId).not.toBe(nodeAId);
    expect(undoT2.state.nodes.find((n) => n.id === nodeAId)?.deletedAt).not.toBeNull();
    expect(undoT2.state.nodes.find((n) => n.id === nodeAPrimeId)?.deletedAt).toBeNull();

    // Propagate fresh UUID A' & post-undo baseline onto Turn 1's undoEntry -> Undo Turn 1 cleanly soft-deletes A'!
    const remappedTurn1Undo = remapBrainstormTurnUndoEntry(
      turn1.undoEntry,
      undoT2.restoredNodeIdMap,
      undoT2.restoredEdgeIdMap,
      { postState: undoT2.state },
    );
    const undoT1 = undoBrainstormTurn(undoT2.state, remappedTurn1Undo, { now, generateId });
    expect(undoT1.partial).toBe(false);
    expect(undoT1.state.nodes.find((n) => n.id === nodeAPrimeId)?.deletedAt).not.toBeNull();
    expect(
      undoT1.state.nodes
        .filter((n) => n.deletedAt === null)
        .map((n) => n.id)
        .sort(),
    ).toEqual(["uuid-child", "uuid-redis", "uuid-root"]);

    // Full chained Redo T1 -> Redo T2 -> Undo T2 -> Undo T1!
    const redoT1 = redoBrainstormTurn(undoT1.state, undoT1.redoEntry, { now, generateId });
    const nodeADoublePrimeId = redoT1.redoNodeIdMap[nodeAPrimeId] ?? "";
    expect(nodeADoublePrimeId).toBeTruthy();
    expect(nodeADoublePrimeId).not.toBe(nodeAPrimeId);
    expect(redoT1.state.nodes.find((n) => n.id === nodeADoublePrimeId)?.deletedAt).toBeNull();

    const remappedTurn2Redo = remapBrainstormTurnUndoEntry(
      undoT2.redoEntry,
      redoT1.redoNodeIdMap,
      redoT1.redoEdgeIdMap,
      { postState: redoT1.state },
    );
    const redoT2 = redoBrainstormTurn(redoT1.state, remappedTurn2Redo, { now, generateId });
    expect(redoT2.partial).toBe(false);
    expect(redoT2.state.nodes.find((n) => n.id === nodeADoublePrimeId)?.deletedAt).not.toBeNull();

    // Undo T2 again -> Undo T1 again!
    const undoT2Again = undoBrainstormTurn(redoT2.state, redoT2.undoEntry, { now, generateId });
    const nodeATriplePrimeId = undoT2Again.restoredNodeIdMap[nodeADoublePrimeId] ?? "";
    expect(nodeATriplePrimeId).toBeTruthy();
    expect(undoT2Again.state.nodes.find((n) => n.id === nodeATriplePrimeId)?.deletedAt).toBeNull();

    const remappedTurn1UndoAgain = remapBrainstormTurnUndoEntry(
      redoT1.undoEntry,
      undoT2Again.restoredNodeIdMap,
      undoT2Again.restoredEdgeIdMap,
      { postState: undoT2Again.state },
    );
    const undoT1Again = undoBrainstormTurn(undoT2Again.state, remappedTurn1UndoAgain, {
      now,
      generateId,
    });
    expect(undoT1Again.partial).toBe(false);
    expect(
      undoT1Again.state.nodes.find((n) => n.id === nodeATriplePrimeId)?.deletedAt,
    ).not.toBeNull();
    // All previous tombstones remain tombstoned (ZERO resurrection!)
    expect(undoT1Again.state.nodes.find((n) => n.id === nodeAId)?.deletedAt).not.toBeNull();
    expect(undoT1Again.state.nodes.find((n) => n.id === nodeAPrimeId)?.deletedAt).not.toBeNull();
    expect(
      undoT1Again.state.nodes.find((n) => n.id === nodeADoublePrimeId)?.deletedAt,
    ).not.toBeNull();
  });

  it("[v0.6 R2 P1-7/P1-8/P1-9/P2-4] covers append empty-content preservation, full busyIds protection, tempId Map collision/prototype guards, connect/reparent polish, and edge undo skipExternallyModified", () => {
    const initial = makeInitialState();
    const standalone = createNoteNode({
      id: "uuid-free",
      workspaceId: "ws-1",
      parentId: null,
      title: "独立卡",
      content: "原有正文",
      createdAt: 1_300,
      updatedAt: 1_300,
    });
    const baseState: GraphOpsState = {
      ...initial,
      nodes: [...initial.nodes, standalone],
    };

    // 1. P1-7: update_node(mode: "append", content: "" / whitespace) preserves existing.content
    const g1 = makeDeterministicGenerators(110_000);
    const appendEmpty = executeGraphOps(
      baseState,
      [
        { op: "update_node", nodeId: "uuid-free", mode: "append", content: "" },
        { op: "update_node", nodeId: "uuid-free", mode: "append", content: "   \n  " },
      ],
      g1,
    );
    expect(appendEmpty.state.nodes.find((n) => n.id === "uuid-free")?.content).toBe("原有正文");

    // 2. P1-8 & P2-4: Full busyIds protection across connect_nodes, disconnect_nodes, delete_node(cascade:false/true)
    //    with deduplicated skippedOps for busy descendants!
    const g2 = makeDeterministicGenerators(120_000);
    const busyRes = executeGraphOps(
      baseState,
      [
        // connect_nodes(branch) into busy target uuid-free -> skipped BEFORE creating edge
        { op: "connect_nodes", sourceId: "uuid-root", targetId: "uuid-free", kind: "branch" },
        // disconnect_nodes(branch) whose target uuid-child is busy -> skipped BEFORE deleting edge
        { op: "disconnect_nodes", sourceId: "uuid-redis", targetId: "uuid-child" },
        // delete_node(cascade: false) on parent uuid-redis whose active child uuid-child is busy -> skipped cleanly
        { op: "delete_node", nodeId: "uuid-redis", cascade: false },
        // delete_node(cascade: true) on uuid-root whose descendant uuid-child is busy -> skipped ONCE (deduplicated!)
        { op: "delete_node", nodeId: "uuid-root", cascade: true },
      ],
      { ...g2, busyIds: new Set(["uuid-free", "uuid-child"]) },
    );
    expect(busyRes.summary.skipped.map((s) => s.reason)).toEqual(["busy", "busy", "busy", "busy"]);
    // Zero busy mutations, zero broken parentId <-> branch edge invariants!
    expect(busyRes.state.nodes.find((n) => n.id === "uuid-free")?.parentId).toBeNull();
    expect(busyRes.state.nodes.find((n) => n.id === "uuid-child")?.parentId).toBe("uuid-redis");
    expect(busyRes.state.nodes.find((n) => n.id === "uuid-redis")?.deletedAt).toBeNull();
    expect(busyRes.state.nodes.find((n) => n.id === "uuid-root")?.deletedAt).toBeNull();
    expect(busyRes.state.edges.find((e) => e.id === "edge-redis-child")?.deletedAt).toBeNull();
    expect(
      busyRes.state.edges.some((e) => e.deletedAt === null && e.targetNodeId === "uuid-free"),
    ).toBe(false);

    // 3. P1-9: tempId Map prototype-key & collision protection
    const g3 = makeDeterministicGenerators(130_000);
    const tempRes = executeGraphOps(
      baseState,
      [
        { op: "create_node", tempId: "__proto__", title: "Proto Attempt" },
        { op: "create_node", tempId: "constructor", title: "Constructor Attempt" },
        { op: "create_node", tempId: "N1", title: "Alias Collision" },
        { op: "create_node", tempId: "uuid-root", title: "UUID Collision" },
        { op: "create_node", tempId: "t1", title: "First t1" },
        { op: "create_node", tempId: "t1", title: "Duplicate t1" },
      ],
      { ...g3, aliasToRealId: { N1: "uuid-root" } },
    );
    expect(Object.hasOwn(tempRes.tempIdToRealId, "__proto__")).toBe(false);
    expect(Object.hasOwn(tempRes.tempIdToRealId, "constructor")).toBe(false);
    expect(Object.hasOwn(tempRes.tempIdToRealId, "N1")).toBe(false);
    expect(Object.hasOwn(tempRes.tempIdToRealId, "uuid-root")).toBe(false);
    const firstT1 = tempRes.state.nodes.find((n) => n.title === "First t1");
    expect(tempRes.tempIdToRealId.t1).toBe(firstT1?.id);

    // 4. P2-4: connect_nodes cross_link does NOT overwrite branch label; no second branch parent;
    //    reparent_node same parent preserves edge ID & label (or updates label in place);
    //    undo/redo respects skipExternallyModified on modified edges!
    const g4 = makeDeterministicGenerators(140_000);
    const polishRes = executeGraphOps(
      baseState,
      [
        // cross_link between uuid-root and uuid-redis must NOT overwrite existing branch label "方案"
        {
          op: "connect_nodes",
          sourceId: "uuid-root",
          targetId: "uuid-redis",
          kind: "cross_link",
          label: "覆盖尝试",
        },
        // branch connect into uuid-redis (which already has parent uuid-root) must NOT create a 2nd branch edge
        {
          op: "connect_nodes",
          sourceId: "uuid-free",
          targetId: "uuid-redis",
          kind: "branch",
          label: "第二个父节点",
        },
        // reparent_node to SAME parent without edgeLabel -> preserves edge-root-redis and label "方案"
        {
          op: "reparent_node",
          nodeId: "uuid-redis",
          newParentId: "uuid-root",
        },
        // reparent_node to SAME parent WITH edgeLabel -> updates label in place without deleting/recreating edge
        {
          op: "reparent_node",
          nodeId: "uuid-redis",
          newParentId: "uuid-root",
          edgeLabel: "核心方案",
        },
      ],
      g4,
    );
    expect(polishRes.summary.skipped.map((s) => s.reason)).toEqual(["duplicate", "duplicate"]);
    const edgeRootRedis = polishRes.state.edges.find((e) => e.id === "edge-root-redis");
    expect(edgeRootRedis?.deletedAt).toBeNull();
    expect(edgeRootRedis?.label).toBe("核心方案");

    // External edge edit after turn -> undoBrainstormTurn respects skipExternallyModified on edges!
    const edgeExternallyEditedState: GraphOpsState = {
      ...polishRes.state,
      edges: polishRes.state.edges.map((e) =>
        e.id === "edge-root-redis"
          ? { ...e, label: "用户手动改的标签", updatedAt: e.updatedAt + 5_000 }
          : e,
      ),
    };
    const undoneEdgeSkip = undoBrainstormTurn(edgeExternallyEditedState, polishRes.undoEntry, g4);
    expect(undoneEdgeSkip.state.edges.find((e) => e.id === "edge-root-redis")?.label).toBe(
      "用户手动改的标签",
    );
  });

  it("[v0.6 R3 P1-2] syncs multi-turn baseline timestamps on no-delete edits while strictly protecting manual edits after tombstone restore", () => {
    // 1. No-delete multi-turn modification chain:
    //    Turn 1 edits root -> Turn 2 edits root -> Undo Turn 2 -> sync Turn 1 entry with postState
    //    -> Undo Turn 1 with skipExternallyModified: true restores root cleanly to pre-T1 state!
    const initial1 = makeInitialState();
    const g1 = makeDeterministicGenerators(200_000);

    const turn1Edit = executeGraphOps(
      initial1,
      [{ op: "update_node", nodeId: "uuid-root", title: "Root T1", content: "Content T1" }],
      g1,
    );
    const turn2Edit = executeGraphOps(
      turn1Edit.state,
      [{ op: "update_node", nodeId: "uuid-root", title: "Root T2", content: "Content T2" }],
      g1,
    );

    const undoT2Edit = undoBrainstormTurn(turn2Edit.state, turn2Edit.undoEntry, g1);
    expect(undoT2Edit.partial).toBe(false);
    expect(undoT2Edit.state.nodes.find((n) => n.id === "uuid-root")?.title).toBe("Root T1");

    const syncedTurn1Undo = remapBrainstormTurnUndoEntry(
      turn1Edit.undoEntry,
      undoT2Edit.restoredNodeIdMap,
      undoT2Edit.restoredEdgeIdMap,
      { postState: undoT2Edit.state },
    );
    const undoT1Edit = undoBrainstormTurn(undoT2Edit.state, syncedTurn1Undo, {
      ...g1,
      skipExternallyModified: true,
    });
    expect(undoT1Edit.partial).toBe(false);
    expect(undoT1Edit.skippedModifiedNodeIds).toEqual([]);
    expect(undoT1Edit.state.nodes.find((n) => n.id === "uuid-root")?.title).toBe("分布式锁选型");
    expect(undoT1Edit.state.nodes.find((n) => n.id === "uuid-root")?.content).toBe(
      "核心诉求：互斥与高可用。",
    );

    // 2. Manual edit protection after tombstone restore (NO blanket remappedNodeIds exemption!):
    //    Turn 1 creates A -> Turn 2 deletes A -> Undo Turn 2 restores A as A' -> sync Turn 1 entry
    //    -> User manually edits A' (bumping A'.updatedAt) -> Undo Turn 1 with skipExternallyModified: true
    //    MUST still skip deleting user-edited A'!
    const initial2 = makeInitialState();
    const g2 = makeDeterministicGenerators(210_000);

    const turn1Create = executeGraphOps(
      initial2,
      [{ op: "create_node", tempId: "tA", parentId: "uuid-root", title: "AI Card A" }],
      g2,
    );
    const nodeAId = turn1Create.tempIdToRealId.tA ?? "";
    expect(nodeAId).toBeTruthy();

    const turn2Delete = executeGraphOps(
      turn1Create.state,
      [{ op: "delete_node", nodeId: nodeAId }],
      g2,
    );
    const undoT2Restore = undoBrainstormTurn(turn2Delete.state, turn2Delete.undoEntry, g2);
    const nodeAPrimeId = undoT2Restore.restoredNodeIdMap[nodeAId] ?? "";
    expect(nodeAPrimeId).toBeTruthy();
    expect(nodeAPrimeId).not.toBe(nodeAId);

    const syncedTurn1Create = remapBrainstormTurnUndoEntry(
      turn1Create.undoEntry,
      undoT2Restore.restoredNodeIdMap,
      undoT2Restore.restoredEdgeIdMap,
      { postState: undoT2Restore.state },
    );

    // User manually edits restored A' before Undoing Turn 1
    const userEditedState: GraphOpsState = {
      ...undoT2Restore.state,
      nodes: undoT2Restore.state.nodes.map((n) =>
        n.id === nodeAPrimeId
          ? {
              ...n,
              title: "User Manually Edited A'",
              content: "Important human notes",
              updatedAt: n.updatedAt + 5_000,
            }
          : n,
      ),
    };

    const undoT1Protected = undoBrainstormTurn(userEditedState, syncedTurn1Create, {
      ...g2,
      skipExternallyModified: true,
    });
    expect(undoT1Protected.partial).toBe(true);
    expect(undoT1Protected.skippedModifiedNodeIds).toEqual([nodeAPrimeId]);
    const survivingAPrime = undoT1Protected.state.nodes.find((n) => n.id === nodeAPrimeId);
    expect(survivingAPrime?.deletedAt).toBeNull();
    expect(survivingAPrime?.title).toBe("User Manually Edited A'");
    expect(survivingAPrime?.content).toBe("Important human notes");
  });

  it("[v0.6 R3 P1-3] redoBrainstormTurn Step 3b records detached surviving children so re-undoing restores U.parentId === A''", () => {
    const initial = makeInitialState();
    const { now, generateId } = makeDeterministicGenerators(220_000);

    // Turn 1 deletes uuid-child (node A)
    const turn1 = executeGraphOps(initial, [{ op: "delete_node", nodeId: "uuid-child" }], {
      now,
      generateId,
    });
    expect(turn1.state.nodes.find((n) => n.id === "uuid-child")?.deletedAt).not.toBeNull();

    // Undo Turn 1 -> restores A as fresh UUID A'
    const undoT1 = undoBrainstormTurn(turn1.state, turn1.undoEntry, { now, generateId });
    const nodeAPrimeId = undoT1.restoredNodeIdMap["uuid-child"] ?? "";
    expect(nodeAPrimeId).toBeTruthy();

    // User manually adds child U under restored A' with branch edge A' -> U
    const userChildU = createNoteNode({
      id: "uuid-user-u",
      workspaceId: "ws-1",
      parentId: nodeAPrimeId,
      title: "User Child U",
      content: "Added under A'",
      createdAt: now(),
      updatedAt: now(),
    });
    const userBranchEdge = createCanvasEdge({
      id: "edge-aprime-u",
      workspaceId: "ws-1",
      sourceNodeId: nodeAPrimeId,
      targetNodeId: userChildU.id,
      kind: "branch",
      label: "手动子节点",
      createdAt: now(),
      updatedAt: now(),
    });
    const stateWithUserChild: GraphOpsState = {
      ...undoT1.state,
      nodes: [...undoT1.state.nodes, userChildU],
      edges: [...undoT1.state.edges, userBranchEdge],
    };

    // Redo Turn 1 -> re-deletes A' (detaching U so U.parentId becomes null and edge A' -> U is soft-deleted)
    const redoT1 = redoBrainstormTurn(stateWithUserChild, undoT1.redoEntry, { now, generateId });
    expect(redoT1.state.nodes.find((n) => n.id === nodeAPrimeId)?.deletedAt).not.toBeNull();
    expect(redoT1.state.nodes.find((n) => n.id === userChildU.id)?.parentId).toBeNull();
    expect(redoT1.state.edges.find((e) => e.id === userBranchEdge.id)?.deletedAt).not.toBeNull();
    expect(redoT1.undoEntry.previousNodes[userChildU.id]?.parentId).toBe(nodeAPrimeId);
    expect(redoT1.undoEntry.afterNodes[userChildU.id]?.parentId).toBeNull();

    // Undo Turn 1 again -> restores A'' AND branch edge A'' -> U AND U.parentId === A''!
    const undoT1Again = undoBrainstormTurn(redoT1.state, redoT1.undoEntry, { now, generateId });
    const nodeADoublePrimeId = undoT1Again.restoredNodeIdMap[nodeAPrimeId] ?? "";
    expect(nodeADoublePrimeId).toBeTruthy();
    expect(nodeADoublePrimeId).not.toBe(nodeAPrimeId);

    const restoredEdgeToU = undoT1Again.state.edges.find(
      (e) =>
        e.deletedAt === null &&
        e.kind === "branch" &&
        e.sourceNodeId === nodeADoublePrimeId &&
        e.targetNodeId === userChildU.id,
    );
    expect(restoredEdgeToU).toBeDefined();
    expect(undoT1Again.state.nodes.find((n) => n.id === userChildU.id)?.parentId).toBe(
      nodeADoublePrimeId,
    );
  });

  it("[v0.6 R3 P2-3] aligns target node.parentId with existing active incoming branch edge when skipExternallyModified: false skips restoring a conflicting branch edge", () => {
    const initial = makeInitialState();
    const altParent = createNoteNode({
      id: "uuid-alt-parent",
      workspaceId: "ws-1",
      parentId: null,
      title: "External Parent",
      createdAt: 1_400,
      updatedAt: 1_400,
    });
    const baseState: GraphOpsState = {
      ...initial,
      nodes: [...initial.nodes, altParent],
    };
    const { now, generateId } = makeDeterministicGenerators(230_000);

    // Turn 1 reparents uuid-child from uuid-redis to uuid-root
    const turn1 = executeGraphOps(
      baseState,
      [{ op: "reparent_node", nodeId: "uuid-child", newParentId: "uuid-root" }],
      { now, generateId },
    );
    expect(turn1.state.nodes.find((n) => n.id === "uuid-child")?.parentId).toBe("uuid-root");

    // External reparent moves uuid-child to uuid-alt-parent (deletes Turn 1's branch edge and adds alt -> child)
    const externalEdge = createCanvasEdge({
      id: "edge-alt-child",
      workspaceId: "ws-1",
      sourceNodeId: "uuid-alt-parent",
      targetNodeId: "uuid-child",
      kind: "branch",
      createdAt: now(),
      updatedAt: now(),
    });
    const externallyReparentedState: GraphOpsState = {
      ...turn1.state,
      nodes: turn1.state.nodes.map((n) =>
        n.id === "uuid-child"
          ? { ...n, parentId: "uuid-alt-parent", updatedAt: n.updatedAt + 2_000 }
          : n,
      ),
      edges: [
        ...turn1.state.edges.map((e) =>
          e.deletedAt === null && e.kind === "branch" && e.targetNodeId === "uuid-child"
            ? { ...e, deletedAt: now(), updatedAt: now() }
            : e,
        ),
        externalEdge,
      ],
    };

    // Undo with skipExternallyModified: false -> skips restoring old uuid-redis -> uuid-child edge
    // because edge-alt-child is active, AND aligns uuid-child.parentId to "uuid-alt-parent"!
    const forcedUndo = undoBrainstormTurn(externallyReparentedState, turn1.undoEntry, {
      now,
      generateId,
      skipExternallyModified: false,
    });
    const activeIncomingAfterUndo = forcedUndo.state.edges.filter(
      (e) => e.deletedAt === null && e.kind === "branch" && e.targetNodeId === "uuid-child",
    );
    expect(activeIncomingAfterUndo).toHaveLength(1);
    expect(activeIncomingAfterUndo[0]?.sourceNodeId).toBe("uuid-alt-parent");
    expect(forcedUndo.state.nodes.find((n) => n.id === "uuid-child")?.parentId).toBe(
      "uuid-alt-parent",
    );

    // Also verify redoBrainstormTurn with skipExternallyModified: false aligns parentId!
    const cleanUndo = undoBrainstormTurn(turn1.state, turn1.undoEntry, { now, generateId });
    const extBeforeRedoEdge = createCanvasEdge({
      id: "edge-alt-child-redo",
      workspaceId: "ws-1",
      sourceNodeId: "uuid-alt-parent",
      targetNodeId: "uuid-child",
      kind: "branch",
      createdAt: now(),
      updatedAt: now(),
    });
    const stateBeforeForcedRedo: GraphOpsState = {
      ...cleanUndo.state,
      nodes: cleanUndo.state.nodes.map((n) =>
        n.id === "uuid-child"
          ? { ...n, parentId: "uuid-alt-parent", updatedAt: n.updatedAt + 2_000 }
          : n,
      ),
      edges: [
        ...cleanUndo.state.edges.map((e) =>
          e.deletedAt === null && e.kind === "branch" && e.targetNodeId === "uuid-child"
            ? { ...e, deletedAt: now(), updatedAt: now() }
            : e,
        ),
        extBeforeRedoEdge,
      ],
    };
    const forcedRedo = redoBrainstormTurn(stateBeforeForcedRedo, cleanUndo.redoEntry, {
      now,
      generateId,
      skipExternallyModified: false,
    });
    const activeIncomingAfterRedo = forcedRedo.state.edges.filter(
      (e) => e.deletedAt === null && e.kind === "branch" && e.targetNodeId === "uuid-child",
    );
    expect(activeIncomingAfterRedo).toHaveLength(1);
    expect(activeIncomingAfterRedo[0]?.sourceNodeId).toBe("uuid-alt-parent");
    expect(forcedRedo.state.nodes.find((n) => n.id === "uuid-child")?.parentId).toBe(
      "uuid-alt-parent",
    );
  });

  it("[v0.6-M2 R2 P1-9] skips organize_layout with scope 'group' and missing rootNodeId as invalid_op", () => {
    const initial = makeInitialState();
    const gens = makeDeterministicGenerators(230_000);
    const res = executeGraphOps(initial, [{ op: "organize_layout", scope: "group" }], gens);

    expect(res.summary.layoutRequest).toBeUndefined();
    expect(res.summary.skippedOps).toBe(1);
    expect(res.summary.skipped[0]?.reason).toBe("invalid_op");
    expect(res.summary.skipped[0]?.detail).toContain("rootNodeId");
  });

  it("[v0.7-M1 D3] resolves mangled aliases ([N2], N2|note, N2|d1|ch:0|LEAF|body:0c, #N2, (N2), （N2）, @N2), unique titles, and protects prototype keys", () => {
    const root = createNoteNode({
      id: "uuid-root",
      workspaceId: "ws-1",
      title: "Agent Harness",
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const mod1 = createNoteNode({
      id: "uuid-mod-1",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "任务契约",
      createdAt: 1_100,
      updatedAt: 1_100,
    });
    const dupTitleA = createNoteNode({
      id: "uuid-ambig-1",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "重复标题",
      createdAt: 1_200,
      updatedAt: 1_200,
    });
    const dupTitleB = createNoteNode({
      id: "uuid-ambig-2",
      workspaceId: "ws-1",
      parentId: "uuid-mod-1",
      title: "重复标题",
      createdAt: 1_300,
      updatedAt: 1_300,
    });
    const deletedUnique = createNoteNode({
      id: "uuid-deleted",
      workspaceId: "ws-1",
      title: "已删除标题",
      createdAt: 1_400,
      updatedAt: 1_500,
      deletedAt: 1_500,
    });

    const state: GraphOpsState = {
      workspaceId: "ws-1",
      nodes: [root, mod1, dupTitleA, dupTitleB, deletedUnique],
      edges: [],
    };
    const aliasToRealId = { N1: "uuid-root", N2: "uuid-mod-1" };
    const gens = makeDeterministicGenerators(240_000);

    const mangledForms = [
      "[N2]",
      "N2|note",
      "N2|d1|HUB|ch:3",
      "[N2|d2|LEAF|note:64c]",
      "N2|d1|ch:0|LEAF|body:0c",
      "[N2|root|d0|ch:3|body:120c]",
      "#N2",
      "(N2)",
      "（N2）",
      "@N2",
      "任务契约", // unique active title fallback
    ];

    const ops: GraphOp[] = [
      ...mangledForms.map((parentId, idx) => ({
        op: "create_node" as const,
        tempId: `m${idx}`,
        parentId,
        title: `子节点 ${idx + 1}`,
        content: `内容 ${idx + 1}`,
      })),
      // Ambiguous title (>=2 active nodes) -> must be skipped (not_found)!
      { op: "create_node", parentId: "重复标题", title: "不应挂载到歧义父节点" },
      // Deleted unique title -> must be skipped (not_found)!
      { op: "create_node", parentId: "已删除标题", title: "不应挂载到已删父节点" },
      // Prototype keys (raw & bracketed) -> must be skipped (not_found)!
      { op: "update_node", nodeId: "__proto__", title: "Bad" },
      { op: "update_node", nodeId: "[__proto__]", title: "Bad" },
      { op: "update_node", nodeId: "constructor", title: "Bad" },
    ];

    const res = executeGraphOps(state, ops, { ...gens, aliasToRealId });
    expect(res.summary.createdNodes).toBe(mangledForms.length);
    expect(res.summary.skippedOps).toBe(5);
    expect(res.summary.skipped.every((s) => s.reason === "not_found")).toBe(true);

    const createdChildren = res.state.nodes.filter((n) => n.title.startsWith("子节点 "));
    expect(createdChildren).toHaveLength(mangledForms.length);
    expect(createdChildren.every((n) => n.parentId === "uuid-mod-1")).toBe(true);
  });

  it("[v0.7-M1 D3] merges same-parent duplicate create_node into existing sibling with tempId child chaining, full undo->redo closure, and busyIds protection", () => {
    const root = createNoteNode({
      id: "uuid-root",
      workspaceId: "ws-1",
      title: "Agent Harness",
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const existingSibling = createNoteNode({
      id: "uuid-sib",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "Context  Assembly",
      content: "原始上下文说明。",
      aiMeta: {
        providerId: "p1",
        model: "m1",
        status: "completed",
        timestampLabel: "",
        keyPoints: ["要点 A"],
      },
      createdAt: 1_100,
      updatedAt: 1_100,
    });
    const busySibling = createNoteNode({
      id: "uuid-busy-sib",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "锁定模块",
      content: "用户正在编辑。",
      createdAt: 1_200,
      updatedAt: 1_200,
    });

    const initial: GraphOpsState = {
      workspaceId: "ws-1",
      nodes: [root, existingSibling, busySibling],
      edges: [
        createCanvasEdge({
          id: "e-root-sib",
          workspaceId: "ws-1",
          sourceNodeId: "uuid-root",
          targetNodeId: "uuid-sib",
          kind: "branch",
          createdAt: 1_100,
          updatedAt: 1_100,
        }),
      ],
    };

    const gens = makeDeterministicGenerators(250_000);
    const ops: GraphOp[] = [
      // Same parent & normalized title ("context assembly") -> merges into uuid-sib & binds tempId "t_ctx" -> "uuid-sib"
      {
        op: "create_node",
        tempId: "t_ctx",
        parentId: "N1",
        title: "  context assembly ",
        keyPoints: ["要点 A", "要点 B"],
        content: "新增的上下文分层治理机制。",
      },
      // Subsequent child references tempId "t_ctx" -> MUST attach to uuid-sib!
      {
        op: "create_node",
        tempId: "t_child",
        parentId: "t_ctx",
        title: "工作记忆压缩",
        content: "超过 8 轮自动压缩早期轮次。",
      },
      // Cross link from merged tempId "t_ctx" to "t_child" -> resolves cleanly!
      {
        op: "connect_nodes",
        sourceId: "t_child",
        targetId: "N1",
        kind: "cross_link",
        label: "服务于",
      },
      // Duplicate sibling that is currently busy -> MUST skip with reason "busy" and NOT create twin!
      {
        op: "create_node",
        tempId: "t_busy",
        parentId: "N1",
        title: "锁定模块",
        content: "不应覆盖",
      },
      // Same title under a DIFFERENT parent (t_ctx / uuid-sib) -> MUST create a distinct node!
      {
        op: "create_node",
        tempId: "t_diff_parent",
        parentId: "t_ctx",
        title: "Context Assembly",
        content: "不同父节点下的同名子卡。",
      },
    ];

    const res = executeGraphOps(initial, ops, {
      ...gens,
      aliasToRealId: { N1: "uuid-root", N2: "uuid-sib", N3: "uuid-busy-sib" },
      busyIds: new Set(["uuid-busy-sib"]),
    });

    // 1 merged update + 2 real creates (t_child, t_diff_parent) + 1 busy skip
    expect(res.summary.updatedNodes).toBe(1);
    expect(res.summary.createdNodes).toBe(2);
    expect(res.summary.skippedOps).toBe(1);
    expect(res.summary.skipped[0]).toMatchObject({ reason: "busy", targetId: "uuid-busy-sib" });
    expect(res.tempIdToRealId.t_ctx).toBe("uuid-sib");

    // No duplicate twins under uuid-root!
    const rootChildren = res.state.nodes.filter(
      (n) => n.deletedAt === null && n.parentId === "uuid-root",
    );
    expect(rootChildren).toHaveLength(2);

    const mergedSib = res.state.nodes.find((n) => n.id === "uuid-sib");
    expect(mergedSib?.aiMeta?.keyPoints).toEqual(["要点 A", "要点 B"]);
    expect(mergedSib?.content).toBe("原始上下文说明。\n\n新增的上下文分层治理机制。");

    const chainedChild = res.state.nodes.find((n) => n.title === "工作记忆压缩");
    expect(chainedChild?.parentId).toBe("uuid-sib");

    // Busy sibling untouched
    expect(res.state.nodes.find((n) => n.id === "uuid-busy-sib")?.content).toBe("用户正在编辑。");

    // Full atomic undo -> redo closure!
    const undone = undoBrainstormTurn(res.state, res.undoEntry, gens);
    const sibAfterUndo = undone.state.nodes.find((n) => n.id === "uuid-sib");
    expect(sibAfterUndo?.content).toBe("原始上下文说明。");
    expect(sibAfterUndo?.aiMeta?.keyPoints).toEqual(["要点 A"]);
    expect(undone.state.nodes.filter((n) => n.deletedAt === null)).toHaveLength(3);

    const redone = redoBrainstormTurn(undone.state, undone.redoEntry, gens);
    const sibAfterRedo = redone.state.nodes.find((n) => n.id === "uuid-sib");
    expect(sibAfterRedo?.content).toBe("原始上下文说明。\n\n新增的上下文分层治理机制。");
    expect(sibAfterRedo?.aiMeta?.keyPoints).toEqual(["要点 A", "要点 B"]);
    expect(redone.state.nodes.filter((n) => n.deletedAt === null)).toHaveLength(5);
  });

  it("[v0.7-M1 R2 P1-2 & P2-3] requires matching visible kind for create_node dedup, supports timelineItems append and table GFM fallback, and guards non-note keyPoints", () => {
    const root = createNoteNode({
      id: "uuid-root",
      workspaceId: "ws-1",
      title: "Root",
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const noteSib = createNoteNode({
      id: "uuid-note",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "方案对比",
      content: "文字分析。",
      createdAt: 1_100,
      updatedAt: 1_100,
    });
    const tableSib = createTableNode({
      id: "uuid-table",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "性能基准",
      table: createTableData({
        columns: [
          { id: "col-1", label: "引擎" },
          { id: "col-2", label: "QPS" },
        ],
        rows: [{ id: "row-1", cells: { "col-1": "A", "col-2": "100" } }],
      }),
      createdAt: 1_200,
      updatedAt: 1_200,
    });
    const timelineSib = createTimelineTaskNode({
      id: "uuid-tl",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "发布排期",
      timeline: {
        lane: "发布排期",
        items: [
          createTimelineTaskItem({
            id: "item-1",
            title: "灰度验证",
            status: "done",
            priority: "high",
          }),
        ],
      },
      createdAt: 1_300,
      updatedAt: 1_300,
    });

    const initial: GraphOpsState = {
      workspaceId: "ws-1",
      nodes: [root, noteSib, tableSib, timelineSib],
      edges: [],
    };
    const gens = makeDeterministicGenerators(260_000);
    const ops: GraphOp[] = [
      // 1. Creating a table with the same title as an existing note MUST NOT merge cross-kind!
      {
        op: "create_node",
        tempId: "t_tbl_new",
        parentId: "N1",
        kind: "table",
        title: "方案对比",
        table: createTableData({
          columns: [
            { id: "c1", label: "方案" },
            { id: "c2", label: "延迟" },
          ],
          rows: [{ id: "r1", cells: { c1: "Redis", c2: "1ms" } }],
        }),
      },
      // 2. Creating a table matching an existing table sibling with GFM content fallback (no op.table)
      {
        op: "create_node",
        parentId: "N1",
        kind: "table",
        title: "性能基准",
        content: "| 引擎 | QPS |\n| --- | --- |\n| B | 500 |\n| C | 900 |",
        keyPoints: ["不应写入 table aiMeta"],
      },
      // 3. Creating a timeline_task matching an existing timeline_task sibling appends non-dup items & updates summary
      {
        op: "create_node",
        parentId: "N1",
        kind: "timeline_task",
        title: "发布排期",
        timelineItems: [
          { title: "灰度验证", status: "todo" }, // duplicate title -> skipped
          { title: "全量上线", status: "doing", priority: "high" },
        ],
        keyPoints: ["不应写入 timeline aiMeta"],
      },
    ];

    const res = executeGraphOps(initial, ops, {
      ...gens,
      aliasToRealId: { N1: "uuid-root", N2: "uuid-note", N3: "uuid-table", N4: "uuid-tl" },
    });

    expect(res.summary.createdNodes).toBe(1);
    expect(res.summary.updatedNodes).toBe(2);

    // Note sibling untouched, brand new table node created with title "方案对比"
    const sameTitleNodes = res.state.nodes.filter(
      (n) => n.deletedAt === null && n.title === "方案对比",
    );
    expect(sameTitleNodes).toHaveLength(2);
    expect(sameTitleNodes.map((n) => n.kind).sort()).toEqual(["note", "table"]);

    // Table sibling updated via GFM fallback without writing aiMeta.keyPoints
    const mergedTable = res.state.nodes.find((n) => n.id === "uuid-table");
    expect(mergedTable?.kind).toBe("table");
    if (mergedTable?.kind === "table") {
      expect(mergedTable.table.rows).toHaveLength(2);
      expect(mergedTable.table.rows[1]?.cells["col-2"]).toBe("900");
      expect(mergedTable.aiMeta?.keyPoints).toBeUndefined();
    }

    // Timeline sibling appended non-duplicate item & recomputed summary without writing aiMeta.keyPoints
    const mergedTl = res.state.nodes.find((n) => n.id === "uuid-tl");
    expect(mergedTl?.kind).toBe("timeline_task");
    if (mergedTl?.kind === "timeline_task") {
      expect(mergedTl.timeline.items.map((i) => i.title)).toEqual(["灰度验证", "全量上线"]);
      expect(mergedTl.summary).toContain("2 项任务");
      expect(mergedTl.summary).toContain("1 进行中");
      expect(mergedTl.aiMeta?.keyPoints).toBeUndefined();
    }
  });

  it("[v0.7-M1 R2 P1-5 & P2-3 & P2-6] resolves L1 tree outline aliases, whitespace-collapsed unique titles, real UUIDs, and preserves copy-on-write identity for untouched nodes", () => {
    const root = createNoteNode({
      id: "uuid-root-1",
      workspaceId: "ws-1",
      title: "01 | 核心架构",
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const mod = createNoteNode({
      id: "uuid-mod-2",
      workspaceId: "ws-1",
      parentId: "uuid-root-1",
      title: "任务\n  契约",
      createdAt: 1_100,
      updatedAt: 1_100,
    });
    const untouched = createNoteNode({
      id: "uuid-untouched",
      workspaceId: "ws-1",
      parentId: "uuid-root-1",
      title: "未改动节点",
      createdAt: 1_200,
      updatedAt: 1_200,
    });
    const untouchedEdge = createCanvasEdge({
      id: "edge-untouched",
      workspaceId: "ws-1",
      sourceNodeId: "uuid-root-1",
      targetNodeId: "uuid-untouched",
      kind: "branch",
      createdAt: 1_200,
      updatedAt: 1_200,
    });

    const state: GraphOpsState = {
      workspaceId: "ws-1",
      nodes: [root, mod, untouched],
      edges: [untouchedEdge],
    };
    const aliasToRealId = { N1: "uuid-root-1", N2: "uuid-mod-2", N3: "uuid-untouched" };
    const gens = makeDeterministicGenerators(270_000);

    const outlineMangledForms = [
      "[N2|d1|ch:0|LEAF|body:0c] 01 | 任务契约",
      "[N2] 任务契约",
      "N2: 任务契约",
      "N2 任务契约",
      "- [N2]",
      "* [N2|note] 任务契约",
      "【N2】",
      "uuid-mod-2", // exact real UUID preserved
      "任务 契约", // whitespace-collapsed unique title match against "任务\n  契约"
    ];

    const ops: GraphOp[] = [
      ...outlineMangledForms.map((parentId, idx) => ({
        op: "create_node" as const,
        tempId: `c${idx}`,
        parentId,
        title: `子项 ${idx + 1}`,
      })),
      // Real title containing `|` resolves cleanly via unique title fallback!
      {
        op: "create_node",
        parentId: "01 | 核心架构",
        title: "挂在含竖线标题节点下",
      },
    ];

    const res = executeGraphOps(state, ops, { ...gens, aliasToRealId });
    expect(res.summary.createdNodes).toBe(outlineMangledForms.length + 1);
    expect(res.summary.skippedOps).toBe(0);
    for (let idx = 0; idx < outlineMangledForms.length; idx += 1) {
      const child = res.state.nodes.find((n) => n.title === `子项 ${idx + 1}`);
      expect(child?.parentId).toBe("uuid-mod-2");
    }
    expect(res.state.nodes.find((n) => n.title === "挂在含竖线标题节点下")?.parentId).toBe(
      "uuid-root-1",
    );

    // Copy-on-write verification: untouched nodes & edges keep exact reference identity!
    expect(res.state.nodes.find((n) => n.id === "uuid-untouched")).toBe(untouched);
    expect(res.state.edges.find((e) => e.id === "edge-untouched")).toBe(untouchedEdge);
  });

  it("[v0.7-M2] supports executor.updateAliasMap between steps with tempId reset and single atomic undo/redo across steps", () => {
    const root = createNoteNode({
      id: "uuid-root",
      workspaceId: "ws-ms",
      title: "Root",
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const initial: GraphOpsState = { workspaceId: "ws-ms", nodes: [root], edges: [] };
    const gens = makeDeterministicGenerators(280_000);
    const executor = createBrainstormTurnExecutor("ws-ms", {
      ...gens,
      aliasToRealId: { N1: "uuid-root" },
    });

    // Step 1: creates t1 under N1
    const s1 = executor.apply(initial, {
      op: "create_node",
      tempId: "t1",
      parentId: "N1",
      title: "Step 1 Node",
    });
    expect(s1.applied).toBe(true);
    const step1NodeId = s1.createdNodeIds[0];
    expect(step1NodeId).toBeDefined();

    // Refresh alias map for Step 2 (Step 1 node now has real alias N2, and t1 is freed for Step 2!)
    executor.updateAliasMap({ N1: "uuid-root", N2: step1NodeId ?? "" });

    // Step 2: reuses tempId "t1" AND cross-links to Step 1's node via fresh alias "N2"!
    const s2a = executor.apply(s1.state, {
      op: "create_node",
      tempId: "t1",
      parentId: "N1",
      title: "Step 2 Node",
    });
    expect(s2a.applied).toBe(true);
    const step2NodeId = s2a.createdNodeIds[0];
    expect(step2NodeId).not.toBe(step1NodeId);

    const s2b = executor.apply(s2a.state, {
      op: "connect_nodes",
      sourceId: "t1",
      targetId: "N2",
      kind: "cross_link",
      label: "依赖",
    });
    expect(s2b.applied).toBe(true);
    const crossEdge = s2b.state.edges.find((e) => e.kind === "cross_link");
    expect(crossEdge?.sourceNodeId).toBe(step2NodeId);
    expect(crossEdge?.targetNodeId).toBe(step1NodeId);

    const finalized = executor.finalize(s2b.state);
    expect(finalized.undoEntry.createdNodeIds).toHaveLength(2);
    expect(finalized.undoEntry.createdEdgeIds).toHaveLength(3);

    // 1 single undo atomically reverts BOTH Step 1 and Step 2!
    const undone = undoBrainstormTurn(finalized.state, finalized.undoEntry, gens);
    expect(undone.state.nodes.filter((n) => n.deletedAt === null)).toHaveLength(1);
    expect(undone.state.edges.filter((e) => e.deletedAt === null)).toHaveLength(0);

    // 1 single redo atomically restores BOTH Step 1 and Step 2!
    const redone = redoBrainstormTurn(undone.state, undone.redoEntry, gens);
    expect(redone.state.nodes.filter((n) => n.deletedAt === null)).toHaveLength(3);
    expect(redone.state.edges.filter((e) => e.deletedAt === null)).toHaveLength(3);
  });

  it("[v0.7-M2 R2 P1-5] treats zero-delta update_node and dedup-merged create_node as idempotent no-ops while keeping tempId chaining", () => {
    const root = createNoteNode({
      id: "uuid-root",
      workspaceId: "ws-1",
      title: "核心主题",
      content: "已有正文内容",
      aiMeta: {
        providerId: "p1",
        model: "m1",
        status: "completed",
        timestampLabel: "",
        keyPoints: ["要点 1", "要点 2"],
      },
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const child = createNoteNode({
      id: "uuid-child",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "模块 A",
      content: "模块 A 正文",
      aiMeta: {
        providerId: "p1",
        model: "m1",
        status: "completed",
        timestampLabel: "",
        keyPoints: ["机制 A"],
      },
      createdAt: 1_100,
      updatedAt: 1_100,
    });
    const tableNode = createTableNode({
      id: "uuid-tbl",
      workspaceId: "ws-1",
      parentId: "uuid-root",
      title: "对比表",
      table: createTableData({
        columns: [
          { id: "col-1", label: "方案" },
          { id: "col-2", label: "延迟" },
        ],
        rows: [{ id: "row-1", cells: { "col-1": "A", "col-2": "1ms" } }],
      }),
      createdAt: 1_200,
      updatedAt: 1_200,
    });

    const initial: GraphOpsState = {
      workspaceId: "ws-1",
      nodes: [root, child, tableNode],
      edges: [],
    };
    const gens = makeDeterministicGenerators(280_000);
    const aliasToRealId = { N1: "uuid-root", N2: "uuid-child", N3: "uuid-tbl" };

    const executor = createBrainstormTurnExecutor("ws-1", { ...gens, aliasToRealId });

    // 1. Identical update_node -> pure zero-delta no-op (state reference preserved, updatedAt untouched!)
    const u1 = executor.apply(initial, {
      op: "update_node",
      nodeId: "N1",
      title: "核心主题",
      content: "已有正文内容",
      keyPoints: ["要点 1", "要点 2"],
    });
    expect(u1.applied).toBe(true);
    expect(u1.state).toBe(initial);
    expect(u1.updatedNodeIds).toEqual([]);
    expect(u1.state.nodes.find((n) => n.id === "uuid-root")?.updatedAt).toBe(1_000);

    // 2. Identical table update_node -> zero-delta no-op
    const u2 = executor.apply(u1.state, {
      op: "update_node",
      nodeId: "N3",
      table: createTableData({
        columns: [
          { id: "col-1", label: "方案" },
          { id: "col-2", label: "延迟" },
        ],
        rows: [{ id: "row-1", cells: { "col-1": "A", "col-2": "1ms" } }],
      }),
    });
    expect(u2.applied).toBe(true);
    expect(u2.state).toBe(initial);
    expect(u2.updatedNodeIds).toEqual([]);

    // 3. Same-parent dedup create_node with zero new content/keyPoints -> zero-delta no-op YET still binds tempId!
    const d1 = executor.apply(u2.state, {
      op: "create_node",
      tempId: "t_dup",
      parentId: "N1",
      title: "模块 A",
      content: "模块 A 正文",
      keyPoints: ["机制 A"],
    });
    expect(d1.applied).toBe(true);
    expect(d1.state).toBe(initial);
    expect(d1.createdNodeIds).toEqual([]);
    expect(d1.updatedNodeIds).toEqual([]);
    expect(d1.state.nodes.find((n) => n.id === "uuid-child")?.updatedAt).toBe(1_100);
    expect(executor.getTempIdMap().t_dup).toBe("uuid-child");

    // 4. Subsequent child referencing t_dup STILL chains onto uuid-child cleanly!
    const c1 = executor.apply(d1.state, {
      op: "create_node",
      tempId: "t_sub",
      parentId: "t_dup",
      title: "子机制 A1",
      content: "真实新增子机制",
    });
    expect(c1.applied).toBe(true);
    expect(c1.createdNodeIds).toHaveLength(1);
    const finalized = executor.finalize(c1.state);
    expect(finalized.summary.createdNodes).toBe(1);
    expect(finalized.summary.updatedNodes).toBe(0); // ZERO fake updates!
    expect(finalized.summary.entries).toHaveLength(1);
    expect(finalized.state.nodes.find((n) => n.title === "子机制 A1")?.parentId).toBe("uuid-child");
    expect(finalized.undoEntry.previousNodes).toEqual({});
  });

  it("[v1.2-M2a R2 P2-5] preserves valid sources/timelineItems on non-table update_node with table payload and never emits pinnedUpdates=true for deleted/inactive nodes on undo/redo", () => {
    const noteNode = createNoteNode({
      id: "n-note",
      workspaceId: "ws-p25",
      title: "普通笔记",
      content: "正文",
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const timelineNode = createTimelineTaskNode({
      id: "n-tl",
      workspaceId: "ws-p25",
      title: "路线图",
      timeline: { lane: "路线图", items: [] },
      createdAt: 1_010,
      updatedAt: 1_010,
    });
    const dummyTable = createTableData({
      columns: [{ id: "col-1", label: "列" }],
      rows: [{ id: "row-1", cells: { "col-1": "值" } }],
    });

    const gens = makeDeterministicGenerators(2_000);
    const executor = createBrainstormTurnExecutor("ws-p25", gens);
    const state0: GraphOpsState = {
      workspaceId: "ws-p25",
      nodes: [noteNode, timelineNode],
      edges: [],
    };

    // 1. Non-table note with table + valid sources -> applies sources cleanly instead of skipping!
    const r1 = executor.apply(state0, {
      op: "update_node",
      nodeId: "n-note",
      table: dummyTable,
      sources: [{ url: "https://example.org/spec", title: "Spec Doc" }],
    });
    expect(r1.applied).toBe(true);
    expect(r1.updatedNodeIds).toEqual(["n-note"]);
    expect(r1.state.nodes.find((n) => n.id === "n-note")?.aiMeta?.sources?.[0]?.url).toBe(
      "https://example.org/spec",
    );

    // 2. Non-table timeline_task with table + valid timelineItems -> applies timelineItems cleanly!
    const r2 = executor.apply(r1.state, {
      op: "update_node",
      nodeId: "n-tl",
      table: dummyTable,
      timelineItems: [{ title: "里程碑 M1", status: "todo", priority: "high" }],
    });
    expect(r2.applied).toBe(true);
    expect(r2.updatedNodeIds).toEqual(["n-tl"]);
    const updatedTl = r2.state.nodes.find((n) => n.id === "n-tl");
    expect(updatedTl?.kind === "timeline_task" && updatedTl.timeline.items).toHaveLength(1);

    // 3. Non-table note with ONLY table (no other valid fields) -> still skipped as invalid_op
    const r3 = executor.apply(r2.state, {
      op: "update_node",
      nodeId: "n-note",
      table: dummyTable,
    });
    expect(r3.applied).toBe(false);
    expect(r3.skipped?.reason).toBe("invalid_op");

    // 4. undoBrainstormTurn / redoBrainstormTurn never emit pinnedUpdates[id]=true for inactive/deleted nodes
    const activeNode = createNoteNode({
      id: "n-alive",
      workspaceId: "ws-p25",
      title: "存活节点",
      x: 100,
      y: 100,
      createdAt: 1_000,
      updatedAt: 2_000,
    });
    const deadNode = createNoteNode({
      id: "n-dead",
      workspaceId: "ws-p25",
      title: "已删除节点",
      x: 200,
      y: 200,
      createdAt: 1_000,
      updatedAt: 3_000,
      deletedAt: 3_000,
    });
    const undoEntry: BrainstormTurnUndoEntry = {
      turnId: "t-pin",
      workspaceId: "ws-p25",
      appliedAt: 2_000,
      createdNodeIds: [],
      createdEdgeIds: [],
      createdNodesSnapshot: {},
      createdEdgesSnapshot: {},
      previousNodes: {
        "n-alive": { ...activeNode, x: 0, y: 0, updatedAt: 1_000 },
      },
      afterNodes: {
        "n-alive": activeNode,
      },
      previousEdges: {},
      afterEdges: {},
      deletedNodes: [],
      deletedEdges: [],
      previousPinned: {
        "n-alive": true,
        "n-dead": true,
        "n-missing": true,
      },
      afterPinned: {
        "n-alive": false,
        "n-dead": false,
        "n-missing": false,
      },
    };
    const undoRes = undoBrainstormTurn(
      { workspaceId: "ws-p25", nodes: [activeNode, deadNode], edges: [] },
      undoEntry,
      { now: () => 4_000, generateId: gens.generateId },
    );
    expect(undoRes.pinnedUpdates).toEqual({ "n-alive": true });
    expect(undoRes.pinnedUpdates?.["n-dead"]).toBeUndefined();
    expect(undoRes.pinnedUpdates?.["n-missing"]).toBeUndefined();

    // Redo with dead node having afterPinned=true also omits inactive node!
    const redoEntryWithDead: BrainstormTurnUndoEntry = {
      ...undoRes.redoEntry,
      previousPinned: { "n-alive": true, "n-dead": false },
      afterPinned: { "n-alive": false, "n-dead": true },
    };
    const redoRes = redoBrainstormTurn(undoRes.state, redoEntryWithDead, {
      now: () => 5_000,
      generateId: gens.generateId,
    });
    expect(redoRes.pinnedUpdates).toEqual({ "n-alive": false });
    expect(redoRes.pinnedUpdates?.["n-dead"]).toBeUndefined();
  });
});
