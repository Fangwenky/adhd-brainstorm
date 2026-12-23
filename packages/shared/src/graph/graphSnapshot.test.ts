import { describe, expect, it } from "vitest";
import {
  type CanvasEdge,
  type CanvasNode,
  createCanvasEdge,
  createNoteNode,
  createTableData,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
} from "../schema/domain.js";
import { DEFAULT_GRAPH_SNAPSHOT_MAX_CHARS, serializeWorkspaceGraphForAi } from "./graphSnapshot.js";

describe("Budgeted short-alias canvas snapshot serializer", () => {
  it("assigns deterministic N1..Nk aliases sorted by (createdAt ASC, id ASC) and excludes soft-deleted nodes/edges", () => {
    const nLate = createNoteNode({
      id: "uuid-b",
      workspaceId: "ws-1",
      title: "Later Node",
      createdAt: 2_000,
      updatedAt: 2_000,
    });
    const nEarlyB = createNoteNode({
      id: "uuid-a2",
      workspaceId: "ws-1",
      title: "Early Tie B",
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const nEarlyA = createNoteNode({
      id: "uuid-a1",
      workspaceId: "ws-1",
      title: "Early Tie A",
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const nDeleted = createNoteNode({
      id: "uuid-deleted",
      workspaceId: "ws-1",
      title: "Tombstone Node",
      createdAt: 500,
      updatedAt: 900,
      deletedAt: 900,
    });

    const snap = serializeWorkspaceGraphForAi([nLate, nDeleted, nEarlyB, nEarlyA], []);

    expect(snap.aliasToRealId).toEqual({
      N1: "uuid-a1",
      N2: "uuid-a2",
      N3: "uuid-b",
    });
    expect(snap.realIdToAlias).toEqual({
      "uuid-a1": "N1",
      "uuid-a2": "N2",
      "uuid-b": "N3",
    });
    expect(snap.promptText).not.toContain("Tombstone Node");
    expect(snap.charCount).toBe(snap.promptText.length);
  });

  it("formats Tier 1 (note, table GFM, timeline_task), Tier 2 compact summaries, and Tier 3 edges with labels", () => {
    const rootNote = createNoteNode({
      id: "n-root",
      workspaceId: "ws-1",
      title: "分布式锁设计",
      content: "需要权衡吞吐与一致性，并处理时钟漂移。",
      isRoot: true,
      aiMeta: {
        providerId: "p1",
        model: "claude",
        status: "completed",
        timestampLabel: "10:00",
        keyPoints: ["CP vs AP", "租约续期"],
      },
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const tableNeighbor = createTableNode({
      id: "n-table",
      workspaceId: "ws-1",
      parentId: "n-root",
      title: "方案对比表",
      table: createTableData({
        columns: [
          { id: "c1", label: "方案" },
          { id: "c2", label: "延迟" },
        ],
        rows: [
          { id: "r1", cells: { c1: "Redis", c2: "1ms" } },
          { id: "r2", cells: { c1: "etcd", c2: "5ms" } },
        ],
      }),
      createdAt: 1_100,
      updatedAt: 1_100,
    });
    const timelineRef = createTimelineTaskNode({
      id: "n-tl",
      workspaceId: "ws-1",
      title: "落地计划",
      timeline: {
        lane: "落地计划",
        items: [
          createTimelineTaskItem({
            id: "i1",
            title: "压测 Redis",
            status: "doing",
            priority: "high",
          }),
          createTimelineTaskItem({
            id: "i2",
            title: "灰度上线",
            status: "todo",
            priority: "medium",
          }),
        ],
      },
      createdAt: 1_200,
      updatedAt: 1_200,
    });
    const distantNote = createNoteNode({
      id: "n-far",
      workspaceId: "ws-1",
      title: "监控告警",
      aiMeta: {
        providerId: "p1",
        model: "claude",
        status: "completed",
        timestampLabel: "10:05",
        keyPoints: ["死锁检测", "锁持有超时"],
      },
      createdAt: 1_300,
      updatedAt: 1_300,
    });

    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "n-root",
        targetNodeId: "n-table",
        kind: "branch",
        label: "拆解",
        createdAt: 1_100,
        updatedAt: 1_100,
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "n-table",
        targetNodeId: "n-far",
        kind: "cross_link",
        label: "依赖",
        createdAt: 1_300,
        updatedAt: 1_300,
      }),
    ];

    const snap = serializeWorkspaceGraphForAi(
      [rootNote, tableNeighbor, timelineRef, distantNote],
      edges,
      {
        selectedNodeId: "n-root",
        referencedNodeIds: ["n-tl"],
      },
    );

    // Tier 1 includes selected (n-root), its 1-hop neighbor (n-table), and @ref (n-tl)
    expect(snap.tier1NodeIds).toEqual(["n-root", "n-table", "n-tl"]);
    expect(snap.promptText).toContain("[N1|note|root] 分布式锁设计");
    expect(snap.promptText).toContain("要点: CP vs AP; 租约续期");
    expect(snap.promptText).toContain("| 方案 | 延迟 |");
    expect(snap.promptText).toContain("[N3|timeline_task|@ref] 落地计划");
    expect(snap.promptText).toContain("- [doing] 压测 Redis (high)");
    // Tier 2 has distantNote compact summary
    expect(snap.promptText).toContain("[N4|note] 监控告警 :: 死锁检测; 锁持有超时");
    // Tier 3 has compact edges with labels
    expect(snap.promptText).toContain("N1->N2(branch:拆解)");
    expect(snap.promptText).toContain("N2--N4(cross:依赖)");
    expect(snap.truncated).toBe(false);
  });

  it("never drops @referencedNodeIds under tight compression and keeps a realistic 100-node graph strictly <= 7,000 chars", () => {
    const nodes: CanvasNode[] = [];
    const edges: CanvasEdge[] = [];

    // Build a realistic 100-node multi-group graph with rich prose, keyPoints, tables, and 120 edges
    for (let i = 0; i < 100; i += 1) {
      const id = `uuid-node-${String(i + 1).padStart(3, "0")}`;
      const parentIdx = i === 0 ? null : Math.floor((i - 1) / 3);
      const parentId =
        parentIdx !== null ? `uuid-node-${String(parentIdx + 1).padStart(3, "0")}` : null;

      nodes.push(
        createNoteNode({
          id,
          workspaceId: "ws-bench",
          parentId,
          isRoot: i === 0 || i === 50,
          title: `架构议题卡片 ${i + 1}：高并发与容错权衡`,
          content: `这是第 ${i + 1} 张节点的详细分析正文。`.repeat(30),
          aiMeta: {
            providerId: "anthropic",
            model: "claude-sonnet",
            status: "completed",
            timestampLabel: "12:00",
            keyPoints: [
              `核心结论 ${i + 1}A：降低延迟抖动`,
              `核心结论 ${i + 1}B：保证数据最终一致性`,
            ],
          },
          createdAt: 10_000 + i * 10,
          updatedAt: 10_000 + i * 10,
        }),
      );

      if (parentId !== null) {
        edges.push(
          createCanvasEdge({
            id: `edge-b-${i}`,
            workspaceId: "ws-bench",
            sourceNodeId: parentId,
            targetNodeId: id,
            kind: "branch",
            label: i % 4 === 0 ? "拆解" : "",
            createdAt: 10_000 + i * 10,
            updatedAt: 10_000 + i * 10,
          }),
        );
      }
      if (i >= 5 && i % 5 === 0) {
        edges.push(
          createCanvasEdge({
            id: `edge-c-${i}`,
            workspaceId: "ws-bench",
            sourceNodeId: `uuid-node-${String(i - 4).padStart(3, "0")}`,
            targetNodeId: id,
            kind: "cross_link",
            label: "对比",
            createdAt: 20_000 + i * 10,
            updatedAt: 20_000 + i * 10,
          }),
        );
      }
    }

    const referencedIds = ["uuid-node-001", "uuid-node-042", "uuid-node-099"];
    const benchSnap = serializeWorkspaceGraphForAi(nodes, edges, {
      referencedNodeIds: referencedIds,
      selectedNodeId: "uuid-node-010",
    });

    expect(Object.keys(benchSnap.aliasToRealId)).toHaveLength(100);
    expect(benchSnap.charCount).toBe(benchSnap.promptText.length);
    expect(benchSnap.promptText.length).toBeLessThanOrEqual(DEFAULT_GRAPH_SNAPSHOT_MAX_CHARS);
    expect(benchSnap.truncated).toBe(true);

    // ALL @referencedNodeIds MUST survive compression intact!
    expect(benchSnap.promptText).toContain("[N1|note|root|@ref]");
    expect(benchSnap.promptText).toContain("[N42|note|@ref]");
    expect(benchSnap.promptText).toContain("[N99|note|@ref]");

    // Even under a super tight 1,200-char cap, length stays strictly <= 1,200 and keeps ALL @ref nodes!
    const tightSnap = serializeWorkspaceGraphForAi(nodes, edges, {
      maxChars: 1_200,
      referencedNodeIds: referencedIds,
      selectedNodeId: "uuid-node-010",
    });
    expect(tightSnap.promptText.length).toBeLessThanOrEqual(1_200);
    expect(tightSnap.promptText).toContain("[N1|note|root|@ref]");
    expect(tightSnap.promptText).toContain("[N42|note|@ref]");
    expect(tightSnap.promptText).toContain("[N99|note|@ref]");
  });

  it("[v0.6 R2 P1-10/P2-5/P2-6] enforces Stage 4 priority (ref > selected > neighbor), narrow @ref preservation, accurate omission & tier1NodeIds, NaN guard, empty truncation, and clean edge footer", () => {
    // 1. Empty workspace truncated under tiny maxChars returns truncated: true
    const emptyTruncated = serializeWorkspaceGraphForAi([], [], { maxChars: 5 });
    expect(emptyTruncated.truncated).toBe(true);
    expect(emptyTruncated.promptText.length).toBeLessThanOrEqual(5);

    const emptyUntruncated = serializeWorkspaceGraphForAi([], [], { maxChars: 100 });
    expect(emptyUntruncated.truncated).toBe(false);

    // 2. Build a graph with 1 @ref, 1 selectedNode (created later), 4 1-hop neighbors, and 2 tier2 nodes
    const nNeighbor1 = createNoteNode({
      id: "n-nbr-1",
      workspaceId: "ws-1",
      title: "First Neighbor With Very Long Title For Stage 4",
      content: "Body ".repeat(80),
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const nNeighbor2 = createNoteNode({
      id: "n-nbr-2",
      workspaceId: "ws-1",
      title: "Second Neighbor With Very Long Title For Stage 4",
      content: "Body ".repeat(80),
      createdAt: 1_100,
      updatedAt: 1_100,
    });
    const nSelected = createNoteNode({
      id: "n-selected",
      workspaceId: "ws-1",
      title: "Selected Focus Card",
      content: "Selected body ".repeat(80),
      createdAt: 1_200,
      updatedAt: 1_200,
    });
    const nRefA = createNoteNode({
      id: "n-ref-a",
      workspaceId: "ws-1",
      title: "Referenced Alpha Card",
      content: "Ref A body ".repeat(80),
      createdAt: 1_300,
      updatedAt: 1_300,
    });
    const nRefB = createNoteNode({
      id: "n-ref-b",
      workspaceId: "ws-1",
      title: "Referenced Beta Card",
      content: "Ref B body ".repeat(80),
      createdAt: 1_400,
      updatedAt: 1_400,
    });
    const nTier2 = createNoteNode({
      id: "n-t2",
      workspaceId: "ws-1",
      title: "Distant Node",
      content: "Far ".repeat(80),
      createdAt: 1_500,
      updatedAt: 1_500,
    });

    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "n-selected",
        targetNodeId: "n-nbr-1",
        kind: "branch",
        createdAt: 1_200,
        updatedAt: 1_200,
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "n-selected",
        targetNodeId: "n-nbr-2",
        kind: "branch",
        createdAt: 1_201,
        updatedAt: 1_201,
      }),
    ];

    const allNodes = [nNeighbor1, nNeighbor2, nSelected, nRefA, nRefB, nTier2];

    // Budget sized so refA, refB, and selected fit, while neighbors & tier2 are omitted:
    // Priority MUST pick selected (N3) ahead of earlier-created neighbors (N1, N2)!
    const prioritySnap = serializeWorkspaceGraphForAi(allNodes, edges, {
      maxChars: 210,
      referencedNodeIds: ["n-ref-a", "n-ref-b"],
      selectedNodeId: "n-selected",
    });
    expect(prioritySnap.promptText.length).toBeLessThanOrEqual(210);
    expect(prioritySnap.promptText).toContain("[N4|");
    expect(prioritySnap.promptText).toContain("[N5|");
    expect(prioritySnap.promptText).toContain("[N3|");
    // tier1NodeIds contains ONLY node IDs actually written into promptText!
    expect(prioritySnap.tier1NodeIds).toContain("n-ref-a");
    expect(prioritySnap.tier1NodeIds).toContain("n-ref-b");
    expect(prioritySnap.tier1NodeIds).toContain("n-selected");
    for (const writtenId of prioritySnap.tier1NodeIds) {
      const alias = prioritySnap.realIdToAlias[writtenId] ?? "";
      expect(prioritySnap.promptText).toContain(`[${alias}|`);
    }
    // Dropped non-ref Tier 1 neighbors are accurately counted in the omitted-node count!
    const droppedNonRefTier1 =
      2 - prioritySnap.tier1NodeIds.filter((id) => id.startsWith("n-nbr-")).length;
    const tier2Written = prioritySnap.promptText.includes("[N6]") ? 1 : 0;
    const expectedOmitted = droppedNonRefTier1 + (1 - tier2Written);
    expect(droppedNonRefTier1).toBe(2);
    expect(prioritySnap.promptText).toContain(`+${expectedOmitted} more nodes omitted`);

    // Tighter budget where 0 edges fit: # Edges must NOT prepend a leading ", " and omitted count = 3
    const zeroEdgeSnap = serializeWorkspaceGraphForAi(allNodes, edges, {
      maxChars: 155,
      referencedNodeIds: ["n-ref-a", "n-ref-b"],
      selectedNodeId: "n-selected",
    });
    expect(zeroEdgeSnap.promptText.length).toBeLessThanOrEqual(155);
    expect(zeroEdgeSnap.promptText).toContain("[N4|");
    expect(zeroEdgeSnap.promptText).toContain("[N5|");
    expect(zeroEdgeSnap.promptText).not.toContain("# Edges\n, ");
    if (zeroEdgeSnap.promptText.includes("# Edges\n")) {
      expect(zeroEdgeSnap.promptText).toContain("# Edges\n... (+2 more)");
    }

    // Extreme narrow maxChars: ALL [N#|@ref] identifiers preserved!
    const ultraNarrowSnap = serializeWorkspaceGraphForAi(allNodes, edges, {
      maxChars: 40,
      referencedNodeIds: ["n-ref-a", "n-ref-b"],
      selectedNodeId: "n-selected",
    });
    expect(ultraNarrowSnap.promptText.length).toBeLessThanOrEqual(40);
    expect(ultraNarrowSnap.promptText).toContain("[N4|@ref]");
    expect(ultraNarrowSnap.promptText).toContain("[N5|@ref]");
    expect(ultraNarrowSnap.tier1NodeIds).toEqual(["n-ref-a", "n-ref-b"]);

    // NaN / Infinity maxChars falls back safely to default 7_000
    const nanSnap = serializeWorkspaceGraphForAi(allNodes, edges, {
      maxChars: Number.NaN,
      referencedNodeIds: ["n-ref-a"],
    });
    expect(nanSnap.promptText.length).toBeLessThanOrEqual(DEFAULT_GRAPH_SNAPSHOT_MAX_CHARS);
    expect(nanSnap.promptText).toContain("[N4|note|@ref]");
  });

  it("[v0.6 R3 P2-1] normalizes non-finite createdAt values for deterministic alias sorting regardless of input order", () => {
    const validEarly = createNoteNode({
      id: "uuid-valid-1",
      workspaceId: "ws-1",
      title: "Valid Early",
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const validLate = createNoteNode({
      id: "uuid-valid-2",
      workspaceId: "ws-1",
      title: "Valid Late",
      createdAt: 2_000,
      updatedAt: 2_000,
    });
    const nanNodeB = createNoteNode({
      id: "uuid-malformed-b",
      workspaceId: "ws-1",
      title: "Malformed NaN B",
      createdAt: Number.NaN,
      updatedAt: 1_500,
    });
    const infNodeA = createNoteNode({
      id: "uuid-malformed-a",
      workspaceId: "ws-1",
      title: "Malformed Inf A",
      createdAt: Number.POSITIVE_INFINITY,
      updatedAt: 1_500,
    });
    const negInfNodeC = createNoteNode({
      id: "uuid-malformed-c",
      workspaceId: "ws-1",
      title: "Malformed -Inf C",
      createdAt: Number.NEGATIVE_INFINITY,
      updatedAt: 1_500,
    });

    const snap1 = serializeWorkspaceGraphForAi(
      [nanNodeB, validLate, negInfNodeC, validEarly, infNodeA],
      [],
    );
    const snap2 = serializeWorkspaceGraphForAi(
      [infNodeA, negInfNodeC, validEarly, nanNodeB, validLate],
      [],
    );

    const expectedAliases = {
      N1: "uuid-valid-1",
      N2: "uuid-valid-2",
      N3: "uuid-malformed-a",
      N4: "uuid-malformed-b",
      N5: "uuid-malformed-c",
    };
    expect(snap1.aliasToRealId).toEqual(expectedAliases);
    expect(snap2.aliasToRealId).toEqual(expectedAliases);
  });
});
