import { describe, expect, it } from "vitest";
import {
  type CanvasEdge,
  createCanvasEdge,
  createNoteNode,
  createTableData,
} from "../schema/domain.js";
import {
  executeGraphOps,
  type GraphOpsState,
  redoBrainstormTurn,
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
});
