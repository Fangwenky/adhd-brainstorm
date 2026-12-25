import { describe, expect, it } from "vitest";
import {
  type CanvasEdge,
  type CanvasNode,
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createTableData,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
} from "../schema/domain.js";
import {
  DEFAULT_READ_NODES_MAX_COUNT,
  executeInspectBranchTool,
  executeReadNodesTool,
  executeSearchWorkspaceTool,
} from "./readOnlyTools.js";

const WS = "ws-readonly";

function makeSampleGraph(): {
  readonly nodes: CanvasNode[];
  readonly edges: CanvasEdge[];
  readonly aliasToRealId: Record<string, string>;
  readonly realIdToAlias: Record<string, string>;
} {
  const root = createNoteNode({
    id: "node-root",
    workspaceId: WS,
    title: "Local-First 架构调研",
    content: "围绕同步引擎、存储方案与端到端加密展开系统研究。",
    isRoot: true,
    parentId: null,
  });

  const syncHub = createNoteNode({
    id: "node-sync",
    workspaceId: WS,
    title: "同步引擎",
    content: "",
    parentId: "node-root",
  });

  const crdtLeaf = createNoteNode({
    id: "node-crdt",
    workspaceId: WS,
    title: "CRDT 无冲突合并",
    content: "Yjs 与 Automerge 支持离线协作合并，适合多端弱网同步场景。",
    parentId: "node-sync",
    aiMeta: {
      providerId: "p1",
      model: "claude-sonnet-4",
      status: "completed",
      timestampLabel: "10:00",
      keyPoints: ["无需中心锁", "支持离线合并"],
      sources: [
        {
          url: "https://inkandswitch.com/local-first/",
          title: "Local-First Software",
          siteName: "inkandswitch.com",
        },
        {
          url: "javascript:alert(1)",
          title: "Malicious",
        },
      ],
    },
  });

  const deepLeaf = createNoteNode({
    id: "node-deep",
    workspaceId: WS,
    title: "压缩与快照 GC",
    content: "定期做状态快照归档，防止操作日志无限膨胀。",
    parentId: "node-crdt",
  });

  const tableNode = createTableNode({
    id: "node-table",
    workspaceId: WS,
    title: "存储引擎对比表",
    parentId: "node-root",
    table: createTableData({
      columns: [
        { id: "c1", label: "引擎" },
        { id: "c2", label: "离线能力" },
      ],
      rows: [
        { id: "r1", cells: { c1: "SQLite WASM", c2: "极强" } },
        { id: "r2", cells: { c1: "IndexedDB", c2: "原生支持" } },
      ],
    }),
  });

  const timelineNode = createTimelineTaskNode({
    id: "node-timeline",
    workspaceId: WS,
    title: "v1.2 实施路线图",
    parentId: "node-root",
    timeline: {
      lane: "主线",
      items: [
        createTimelineTaskItem({ id: "t1", title: "完成协议契约冻结", status: "done" }),
        createTimelineTaskItem({ id: "t2", title: "接入联网调研", status: "doing" }),
      ],
    },
  });

  const legacyAiNode = createAiBranchNode({
    id: "node-legacy-ai",
    workspaceId: WS,
    title: "旧版 AI 卡片",
    prompt: "CRDT 与 OT 区别",
    content: "OT 需要中心服务器做操作转换，而 CRDT 天然可交换。",
    parentId: "node-sync",
  });

  const deletedNode = createNoteNode({
    id: "node-deleted",
    workspaceId: WS,
    title: "已删除节点",
    content: "不应该被搜到或读取",
    parentId: "node-root",
    deletedAt: 1_700_000_000_000,
  });

  const nodes: CanvasNode[] = [
    root,
    syncHub,
    crdtLeaf,
    deepLeaf,
    tableNode,
    timelineNode,
    legacyAiNode,
    deletedNode,
  ];

  const edges: CanvasEdge[] = [
    createCanvasEdge({
      id: "e-1",
      workspaceId: WS,
      sourceNodeId: "node-root",
      targetNodeId: "node-sync",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-2",
      workspaceId: WS,
      sourceNodeId: "node-sync",
      targetNodeId: "node-crdt",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-3",
      workspaceId: WS,
      sourceNodeId: "node-crdt",
      targetNodeId: "node-deep",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-cross-1",
      workspaceId: WS,
      sourceNodeId: "node-crdt",
      targetNodeId: "node-table",
      kind: "cross_link",
      label: "依赖",
    }),
    createCanvasEdge({
      id: "e-cross-deleted",
      workspaceId: WS,
      sourceNodeId: "node-crdt",
      targetNodeId: "node-deleted",
      kind: "cross_link",
      label: "废弃",
    }),
  ];

  const aliasToRealId: Record<string, string> = {
    N1: "node-root",
    N2: "node-sync",
    N3: "node-crdt",
    N4: "node-deep",
    N5: "node-table",
    N6: "node-timeline",
    N7: "node-legacy-ai",
  };
  const realIdToAlias: Record<string, string> = Object.fromEntries(
    Object.entries(aliasToRealId).map(([alias, id]) => [id, alias]),
  );

  return { nodes, edges, aliasToRealId, realIdToAlias };
}

describe("executeReadNodesTool", () => {
  it("reads full details across note, table, timeline, and sanitized citations while reporting missing/deleted IDs", () => {
    const { nodes, edges, aliasToRealId, realIdToAlias } = makeSampleGraph();

    const result = executeReadNodesTool({
      nodes,
      edges,
      nodeIds: ["N3", "N5", "N6", "N3", "node-deleted", "N999", "N999"],
      aliasToRealId,
      realIdToAlias,
    });

    expect(result.nodes).toHaveLength(3);
    expect(result.missingIds).toEqual(["node-deleted", "N999"]);

    const crdt = result.nodes[0];
    expect(crdt?.nodeId).toBe("node-crdt");
    expect(crdt?.alias).toBe("N3");
    expect(crdt?.kind).toBe("note");
    expect(crdt?.contentTruncated).toBe(false);
    expect(crdt?.keyPoints).toEqual(["无需中心锁", "支持离线合并"]);
    // Malicious javascript: citation must be stripped
    expect(crdt?.sources).toEqual([
      {
        url: "https://inkandswitch.com/local-first/",
        title: "Local-First Software",
        siteName: "inkandswitch.com",
      },
    ]);

    const table = result.nodes[1];
    expect(table?.kind).toBe("table");
    expect(table?.table?.columns).toHaveLength(2);
    expect(table?.table?.rows).toHaveLength(2);

    const timeline = result.nodes[2];
    expect(timeline?.kind).toBe("timeline_task");
    expect(timeline?.timeline?.items).toHaveLength(2);
  });

  it("truncates long content safely without splitting UTF-16 surrogate pairs and respects includeContent=false", () => {
    const emojiNode = createNoteNode({
      id: "n-emoji",
      workspaceId: WS,
      title: "Emoji Node",
      content: "A😀B😀C😀D",
    });

    const truncated = executeReadNodesTool({
      nodes: [emojiNode],
      edges: [],
      nodeIds: ["n-emoji"],
      maxCharsPerNode: 2, // index 1 is high surrogate of 😀 -> must back off to "A"
    });
    expect(truncated.nodes[0]?.content).toBe("A");
    expect(truncated.nodes[0]?.contentTruncated).toBe(true);

    const noBody = executeReadNodesTool({
      nodes: [emojiNode],
      edges: [],
      nodeIds: ["n-emoji"],
      includeContent: false,
    });
    expect(noBody.nodes[0]?.content).toBeUndefined();
    expect(noBody.nodes[0]?.contentTruncated).toBeUndefined();
  });

  it("caps single-call node reads to prevent oversized payloads", () => {
    const manyNodes = Array.from({ length: 30 }, (_, idx) =>
      createNoteNode({
        id: `n-${idx}`,
        workspaceId: WS,
        title: `Card ${idx}`,
      }),
    );

    const result = executeReadNodesTool({
      nodes: manyNodes,
      edges: [],
      nodeIds: manyNodes.map((n) => n.id),
    });

    expect(result.nodes).toHaveLength(DEFAULT_READ_NODES_MAX_COUNT);
    expect(result.missingIds).toEqual([]);
  });
});

describe("executeSearchWorkspaceTool", () => {
  it("searches titles, content, tables, timelines, and legacy ai_branch nodes with kind filter and limit", () => {
    const { nodes, realIdToAlias } = makeSampleGraph();

    const crdtHits = executeSearchWorkspaceTool({
      nodes,
      query: "CRDT",
      realIdToAlias,
    });
    expect(crdtHits.totalMatches).toBe(2);
    expect(crdtHits.hits.map((h) => h.alias)).toContain("N3");
    expect(crdtHits.hits.map((h) => h.alias)).toContain("N7");
    expect(crdtHits.hits.every((h) => h.kind === "note")).toBe(true);

    // Filter by kinds: ["note"] still includes legacy ai_branch
    const noteOnly = executeSearchWorkspaceTool({
      nodes,
      query: "CRDT",
      kinds: ["note"],
      limit: 1,
      realIdToAlias,
    });
    expect(noteOnly.totalMatches).toBe(2);
    expect(noteOnly.hits).toHaveLength(1);

    // Search inside table cells
    const tableHits = executeSearchWorkspaceTool({
      nodes,
      query: "SQLite",
      kinds: ["table"],
      realIdToAlias,
    });
    expect(tableHits.totalMatches).toBe(1);
    expect(tableHits.hits[0]?.alias).toBe("N5");
    expect(tableHits.hits[0]?.snippet).toContain("SQLite");

    // Search inside timeline items
    const timelineHits = executeSearchWorkspaceTool({
      nodes,
      query: "协议契约",
      kinds: ["timeline_task"],
      realIdToAlias,
    });
    expect(timelineHits.totalMatches).toBe(1);
    expect(timelineHits.hits[0]?.alias).toBe("N6");

    // Deleted nodes are never returned
    const deletedHits = executeSearchWorkspaceTool({
      nodes,
      query: "不应该被搜到",
      realIdToAlias,
    });
    expect(deletedHits.totalMatches).toBe(0);
    expect(deletedHits.hits).toEqual([]);
  });
});

describe("executeInspectBranchTool", () => {
  it("traverses subtree with maxDepth, collapsed +N counts, pinned flags, and active cross_links", () => {
    const { nodes, edges, aliasToRealId, realIdToAlias } = makeSampleGraph();

    const full = executeInspectBranchTool({
      nodes,
      edges,
      rootNodeId: "N2",
      aliasToRealId,
      realIdToAlias,
      collapsedNodeIds: ["node-crdt"],
      pinnedNodeIds: ["node-sync"],
    });

    expect(full.found).toBe(true);
    expect(full.rootNodeId).toBe("node-sync");
    expect(full.rootAlias).toBe("N2");
    expect(full.totalDescendantCount).toBe(3); // crdt, deep, legacy-ai
    expect(full.truncatedByDepth).toBe(false);

    const syncEntry = full.nodes.find((n) => n.nodeId === "node-sync");
    const crdtEntry = full.nodes.find((n) => n.nodeId === "node-crdt");
    expect(syncEntry?.depth).toBe(0);
    expect(syncEntry?.pinned).toBe(true);
    expect(syncEntry?.directChildCount).toBe(2);
    expect(crdtEntry?.collapsed).toBe(true);
    expect(crdtEntry?.hiddenDescendantCount).toBe(1);
    expect(crdtEntry?.sourceCount).toBe(1);
    expect(crdtEntry?.pinned).toBe(false);

    // Active cross_link included; cross_link pointing to deleted node excluded
    expect(full.crossLinks).toEqual([
      {
        edgeId: "e-cross-1",
        sourceId: "node-crdt",
        sourceAlias: "N3",
        targetId: "node-table",
        targetAlias: "N5",
        label: "依赖",
      },
    ]);

    // Depth-bounded traversal flags truncatedByDepth while preserving true totalDescendantCount
    const shallow = executeInspectBranchTool({
      nodes,
      edges,
      rootNodeId: "N2",
      maxDepth: 1,
      aliasToRealId,
      realIdToAlias,
    });
    expect(shallow.truncatedByDepth).toBe(true);
    expect(shallow.totalDescendantCount).toBe(3);
    expect(shallow.nodes.every((n) => n.depth <= 1)).toBe(true);
    expect(shallow.nodes.some((n) => n.nodeId === "node-deep")).toBe(false);
  });

  it("terminates safely on dirty cycles in branch edges and parentId links", () => {
    const a = createNoteNode({ id: "a", workspaceId: WS, title: "A", parentId: "c" });
    const b = createNoteNode({ id: "b", workspaceId: WS, title: "B", parentId: "a" });
    const c = createNoteNode({ id: "c", workspaceId: WS, title: "C", parentId: "b" });

    const cyclicEdges: CanvasEdge[] = [
      createCanvasEdge({
        id: "ec-1",
        workspaceId: WS,
        sourceNodeId: "a",
        targetNodeId: "b",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "ec-2",
        workspaceId: WS,
        sourceNodeId: "b",
        targetNodeId: "c",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "ec-3",
        workspaceId: WS,
        sourceNodeId: "c",
        targetNodeId: "a",
        kind: "branch",
      }),
    ];

    const result = executeInspectBranchTool({
      nodes: [a, b, c],
      edges: cyclicEdges,
      rootNodeId: "a",
    });

    expect(result.found).toBe(true);
    expect(result.nodes.map((n) => n.nodeId)).toEqual(["a", "b", "c"]);
    expect(result.totalDescendantCount).toBe(2);
    expect(result.truncatedByDepth).toBe(false);
  });

  it("[P1-1] distinguishes card-level node.collapsed from subtree collapsedNodeIds and prunes leaf IDs", () => {
    const parentCardCollapsed = createNoteNode({
      id: "p-collapsed-card",
      workspaceId: WS,
      title: "Pure-title parent card",
      collapsed: true,
      parentId: null,
    });
    const childLeaf = createNoteNode({
      id: "c-leaf",
      workspaceId: WS,
      title: "Child leaf",
      collapsed: true,
      parentId: "p-collapsed-card",
    });

    const withoutSubtreeCollapse = executeInspectBranchTool({
      nodes: [parentCardCollapsed, childLeaf],
      edges: [],
      rootNodeId: "p-collapsed-card",
      collapsedNodeIds: [],
    });
    expect(withoutSubtreeCollapse.found).toBe(true);
    const parentEntry = withoutSubtreeCollapse.nodes.find((n) => n.nodeId === "p-collapsed-card");
    const leafEntry = withoutSubtreeCollapse.nodes.find((n) => n.nodeId === "c-leaf");
    expect(parentEntry?.collapsed).toBe(false);
    expect(parentEntry?.hiddenDescendantCount).toBe(0);
    expect(leafEntry?.collapsed).toBe(false);
    expect(leafEntry?.hiddenDescendantCount).toBe(0);

    // Passing a leaf ID in collapsedNodeIds must be pruned via prunedCollapsedIds
    const leafPassedAsCollapsed = executeInspectBranchTool({
      nodes: [parentCardCollapsed, childLeaf],
      edges: [],
      rootNodeId: "p-collapsed-card",
      collapsedNodeIds: ["c-leaf"],
    });
    expect(leafPassedAsCollapsed.nodes.find((n) => n.nodeId === "c-leaf")?.collapsed).toBe(false);
    expect(
      leafPassedAsCollapsed.nodes.find((n) => n.nodeId === "c-leaf")?.hiddenDescendantCount,
    ).toBe(0);
  });
});
