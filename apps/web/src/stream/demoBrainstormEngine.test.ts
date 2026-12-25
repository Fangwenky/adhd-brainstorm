import {
  AUTO_LAYOUT_MIN_GAP_PX,
  BRAINSTORM_CHAT_MARKER,
  BRAINSTORM_END_OPS_MARKER,
  BRAINSTORM_OPS_MARKER,
  BRAINSTORM_STEP_INTENT_MARKER,
  BRAINSTORM_STEP_STATUS_CONTINUE_MARKER,
  BRAINSTORM_STEP_STATUS_DONE_MARKER,
  type CanvasEdge,
  type CanvasNode,
  computeRectAxisGap,
  createCanvasEdge,
  createNoteNode,
  estimateNodeSize,
  type NodeSizeInput,
  parseBrainstormStream,
  resolveLayoutNodeSize,
} from "@adhd-brainstorm/shared";
import { describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import { BrainstormController, type WorkspaceGraphData } from "./brainstormController.js";
import {
  buildDemoBrainstormScript,
  createDemoBrainstormAdapter,
  DEMO_BRAINSTORM_MODEL_ID,
  formatDemoBrainstormProtocol,
} from "./demoBrainstormEngine.js";

function assertZeroOverlap(nodes: readonly CanvasNode[]): void {
  const active = nodes.filter((n) => n.deletedAt === null);
  for (let i = 0; i < active.length; i += 1) {
    const a = active[i];
    if (!a) continue;
    const sa = resolveLayoutNodeSize(a);
    for (let j = i + 1; j < active.length; j += 1) {
      const b = active[j];
      if (!b) continue;
      const sb = resolveLayoutNodeSize(b);
      const gap = computeRectAxisGap(
        { x: a.x, y: a.y, width: sa.width, height: sa.height },
        { x: b.x, y: b.y, width: sb.width, height: sb.height },
      );
      expect(gap).toBeGreaterThanOrEqual(AUTO_LAYOUT_MIN_GAP_PX);
    }
  }
}

function nodeIsHub(node: CanvasNode, hubIdSet: ReadonlySet<string>): boolean {
  return node.isRoot || hubIdSet.has(node.id);
}

describe("demoBrainstormEngine — zero-key multi-turn pipeline integration", () => {
  it("runs 2 consecutive turns through the real BrainstormController + parser + graphOps + autoLayout + atomic undo/redo", async () => {
    const storage = new MemoryStorage();
    const workspaces = new Map<string, WorkspaceGraphData>([["ws-demo", { nodes: [], edges: [] }]]);
    const syncPushSpy = vi.fn();
    let tick = 10_000;
    let seq = 0;

    const controller = new BrainstormController({
      storage,
      demoAdapter: createDemoBrainstormAdapter({ chunkSize: 17, chunkDelayMs: 0 }),
      onRequestSyncPush: syncPushSpy,
      getWorkspaceGraph: (wsId) => workspaces.get(wsId),
      applyWorkspaceGraph: (wsId, next) => {
        workspaces.set(wsId, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      now: () => {
        tick += 10;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_demo_${seq}`;
      },
    });

    // Turn 1: Empty canvas -> v0.8 4-level pure-title tree (1 root + 3 L1 hubs + 4 L2 + 2 L3 leaves) + 2 labeled cross_links
    const turn1 = await controller.startTurn({
      workspaceId: "ws-demo",
      userMessage: "分布式缓存架构设计",
    }).done;

    expect(turn1.status).toBe("completed");
    expect(turn1.isDemo).toBe(true);
    expect(turn1.model).toBe(DEMO_BRAINSTORM_MODEL_ID);
    expect(turn1.chatText.length).toBeGreaterThan(0);
    expect(turn1.chatText.length).toBeLessThanOrEqual(80);
    expect(turn1.summary.createdNodes).toBe(10);
    expect(turn1.summary.createdEdges).toBe(11); // 9 unlabeled branch + 2 labeled cross_links
    expect(syncPushSpy).toHaveBeenCalledTimes(1);

    const afterTurn1 = workspaces.get("ws-demo");
    expect(afterTurn1).toBeDefined();
    const activeNodes1 = afterTurn1?.nodes.filter((n) => n.deletedAt === null) ?? [];
    const activeEdges1 = afterTurn1?.edges.filter((e) => e.deletedAt === null) ?? [];
    expect(activeNodes1).toHaveLength(10);
    const rootNodes1 = activeNodes1.filter((n) => n.isRoot);
    expect(rootNodes1).toHaveLength(1);
    const rootId1 = rootNodes1[0]?.id;
    const l1Nodes1 = activeNodes1.filter((n) => n.parentId === rootId1);
    const l1IdSet = new Set(l1Nodes1.map((n) => n.id));
    const l2Nodes1 = activeNodes1.filter((n) => n.parentId !== null && l1IdSet.has(n.parentId));
    const l2IdSet = new Set(l2Nodes1.map((n) => n.id));
    const l3Nodes1 = activeNodes1.filter((n) => n.parentId !== null && l2IdSet.has(n.parentId));
    expect(l1Nodes1).toHaveLength(3);
    expect(l2Nodes1).toHaveLength(4);
    expect(l3Nodes1).toHaveLength(2);
    // v0.8 invariant: ALL root/hub parent nodes are pure-title (zero keyPoints, zero body hoarding!)
    const hubIdSet1 = new Set(
      activeNodes1.map((n) => n.parentId).filter((pid): pid is string => pid !== null),
    );
    for (const node of activeNodes1) {
      expect(node.aiMeta?.keyPoints ?? []).toEqual([]);
      if (node.isRoot || hubIdSet1.has(node.id)) {
        expect(node.content.trim()).toBe("");
      }
    }
    // Key leaves carry concise valuable notes (lighting up M2 grey dot), while pure-title leaves stay empty
    const leafNodes1 = activeNodes1.filter((n) => !nodeIsHub(n, hubIdSet1));
    expect(leafNodes1.some((n) => n.content.trim().length > 0)).toBe(true);
    expect(leafNodes1.some((n) => n.content.trim().length === 0)).toBe(true);
    // v0.8 invariant: parent-child branch edges have ZERO label; cross_links carry short 2-4 char labels
    const branchEdges1 = activeEdges1.filter((e) => e.kind === "branch");
    expect(branchEdges1).toHaveLength(9);
    for (const be of branchEdges1) {
      expect(be.label).toBe("");
    }
    const crossLinks1 = activeEdges1.filter((e) => e.kind === "cross_link");
    expect(crossLinks1).toHaveLength(2);
    expect(crossLinks1.map((e) => e.label)).toEqual(["依赖", "制约"]);
    assertZeroOverlap(activeNodes1);

    // Turn 2: Contextual follow-up reading N1..N4 aliases -> branches atomic subnodes + comparison table + labeled cross_link ("对比") without hoarding into parent hub!
    const turn2 = await controller.startTurn({
      workspaceId: "ws-demo",
      userMessage: "细化缓存一致性并补充方案对比表",
    }).done;

    expect(turn2.status).toBe("completed");
    expect(turn2.isDemo).toBe(true);
    expect(turn2.chatText.length).toBeGreaterThan(0);
    expect(turn2.chatText.length).toBeLessThanOrEqual(80);
    expect(turn2.summary.createdNodes).toBeGreaterThanOrEqual(2);
    expect(syncPushSpy).toHaveBeenCalledTimes(2);

    const afterTurn2 = workspaces.get("ws-demo");
    const activeNodes2 = afterTurn2?.nodes.filter((n) => n.deletedAt === null) ?? [];
    const activeEdges2 = afterTurn2?.edges.filter((e) => e.deletedAt === null) ?? [];
    expect(activeNodes2.length).toBeGreaterThan(activeNodes1.length);
    expect(activeNodes2.some((n) => n.kind === "table")).toBe(true);
    expect(activeEdges2.some((e) => e.kind === "cross_link" && e.label === "对比")).toBe(true);
    for (const be of activeEdges2.filter((e) => e.kind === "branch")) {
      expect(be.label).toBe("");
    }
    assertZeroOverlap(activeNodes2);

    // Verify chat messages persisted cleanly in storage
    const savedChat = await storage.listChatMessages("ws-demo");
    expect(savedChat).toHaveLength(4); // 2 user + 2 assistant

    // Full atomic Undo T2 -> Undo T1 -> Redo T1 -> Redo T2 closure
    const undo2 = await controller.undoTurn("ws-demo");
    expect(undo2).not.toBeNull();
    expect(workspaces.get("ws-demo")?.nodes.filter((n) => n.deletedAt === null)).toHaveLength(10);

    const undo1 = await controller.undoTurn("ws-demo");
    expect(undo1).not.toBeNull();
    expect(workspaces.get("ws-demo")?.nodes.filter((n) => n.deletedAt === null)).toHaveLength(0);
    expect(workspaces.get("ws-demo")?.edges.filter((e) => e.deletedAt === null)).toHaveLength(0);

    const redo1 = await controller.redoTurn("ws-demo");
    expect(redo1).not.toBeNull();
    const afterRedo1Nodes =
      workspaces.get("ws-demo")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    expect(afterRedo1Nodes).toHaveLength(10);
    assertZeroOverlap(afterRedo1Nodes);

    const redo2 = await controller.redoTurn("ws-demo");
    expect(redo2).not.toBeNull();
    const afterRedo2Nodes =
      workspaces.get("ws-demo")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    expect(afterRedo2Nodes).toHaveLength(activeNodes2.length);
    expect(afterRedo2Nodes.some((n) => n.kind === "table")).toBe(true);
    assertZeroOverlap(afterRedo2Nodes);
  });

  it("supports organize_layout demo command with single-step atomic undo restoration", async () => {
    const storage = new MemoryStorage();
    const workspaces = new Map<string, WorkspaceGraphData>([["ws-org", { nodes: [], edges: [] }]]);
    let tick = 50_000;
    let seq = 0;

    const controller = new BrainstormController({
      storage,
      demoAdapter: createDemoBrainstormAdapter({ chunkSize: 32, chunkDelayMs: 0 }),
      getWorkspaceGraph: (wsId) => workspaces.get(wsId),
      applyWorkspaceGraph: (wsId, next) => {
        workspaces.set(wsId, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      now: () => {
        tick += 10;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_org_${seq}`;
      },
    });

    await controller.startTurn({ workspaceId: "ws-org", userMessage: "产品增长路线" }).done;

    // Scramble coordinates intentionally
    const scrambled = workspaces.get("ws-org");
    expect(scrambled).toBeDefined();
    if (!scrambled) throw new Error("Missing workspace");
    const messyNodes: CanvasNode[] = scrambled.nodes.map((n, idx) => ({
      ...n,
      x: idx * 10,
      y: idx * 10,
    }));
    const messyEdges: CanvasEdge[] = [...scrambled.edges];
    workspaces.set("ws-org", { nodes: messyNodes, edges: messyEdges });

    const orgTurn = await controller.startTurn({
      workspaceId: "ws-org",
      userMessage: "请帮我一键整理布局",
    }).done;
    expect(orgTurn.status).toBe("completed");
    expect(orgTurn.summary.layoutRequest?.scope).toBe("workspace");

    const organizedNodes =
      workspaces.get("ws-org")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    assertZeroOverlap(organizedNodes);

    // Undo restores exact pre-organize coordinates
    const undone = await controller.undoTurn("ws-org");
    expect(undone).not.toBeNull();
    const restoredNodes = workspaces.get("ws-org")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    for (const orig of messyNodes) {
      const restored = restoredNodes.find((n) => n.id === orig.id);
      expect(restored?.x).toBe(orig.x);
      expect(restored?.y).toBe(orig.y);
    }
  });

  it("[R2 P2-4] strips protocol markers from interpolated titles and never tears Emoji surrogate pairs", () => {
    const planWithMarkers = buildDemoBrainstormScript([
      {
        role: "user",
        content: [
          "<canvas_state>",
          `[N1|note|root] 主题 ${BRAINSTORM_OPS_MARKER} 注入`,
          `[N2|note|@ref] 分支 ${BRAINSTORM_END_OPS_MARKER} ${BRAINSTORM_CHAT_MARKER} 标题`,
          "</canvas_state>",
          "",
          `<user_message>🚀🎉🔥🌟💡🎯📌🧭🛠️📊⚡🧠🌊🎨🔬✨🏁 拆解</user_message>`,
        ].join("\n"),
      },
    ]);

    expect(planWithMarkers.chatText).not.toContain(BRAINSTORM_CHAT_MARKER);
    expect(planWithMarkers.chatText).not.toContain(BRAINSTORM_OPS_MARKER);
    expect(planWithMarkers.chatText).not.toContain(BRAINSTORM_END_OPS_MARKER);

    // Ensure no lone high/low UTF-16 surrogates exist anywhere in chatText or ops JSON
    const wire = formatDemoBrainstormProtocol(planWithMarkers);
    for (let i = 0; i < wire.length; i += 1) {
      const code = wire.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = wire.charCodeAt(i + 1);
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
        i += 1;
      } else {
        expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
      }
    }

    const parsed = parseBrainstormStream(wire);
    expect(parsed.ops.length).toBeGreaterThan(0);
    expect(parsed.skippedOps).toHaveLength(0);
  });

  it("[v0.6 Hotfix P1] 5 consecutive Demo Brainstorm turns (Turn 1 -> Turn 5) keep ZERO pairwise card overlap (>= 24px gap) and preserve exact atomic undo/redo", async () => {
    const storage = new MemoryStorage();
    const workspaces = new Map<string, WorkspaceGraphData>([
      ["ws-demo-5turns", { nodes: [], edges: [] }],
    ]);
    // Simulate a live browser ResizeObserver cache that holds the PREVIOUS turn's measured DOM heights
    // when the NEXT turn's update_node runs (reproducing the exact real-device stale-height race!).
    const simulatedDomSizes = new Map<string, NodeSizeInput>();
    let tick = 100_000;
    let seq = 0;

    const controller = new BrainstormController({
      storage,
      demoAdapter: createDemoBrainstormAdapter({ chunkSize: 24, chunkDelayMs: 0 }),
      getWorkspaceGraph: (wsId) => workspaces.get(wsId),
      applyWorkspaceGraph: (wsId, next) => {
        workspaces.set(wsId, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      getNodeSizes: () => new Map(simulatedDomSizes),
      now: () => {
        tick += 10;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_5t_${seq}`;
      },
    });

    const prompts = [
      "构建跨端实时协作知识图谱产品",
      "细化首屏性能指标与离线同步冲突策略",
      "补充多端加密同步与密钥轮换机制",
      "细化企业级权限审计与灰度发布方案",
      "制定六个迭代里程碑与稳定性验收基线",
    ];

    const snapshotsAfterTurn: Array<{
      readonly turnIndex: number;
      readonly coordsById: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
      readonly focusKeyPointsLen: number;
    }> = [];

    for (let i = 0; i < prompts.length; i += 1) {
      const prompt = prompts[i];
      if (!prompt) {
        throw new Error(`Missing prompt at index ${i}`);
      }
      const turn = await controller.startTurn({
        workspaceId: "ws-demo-5turns",
        userMessage: prompt,
      }).done;
      expect(turn.status).toBe("completed");

      const activeNodes =
        workspaces.get("ws-demo-5turns")?.nodes.filter((n) => n.deletedAt === null) ?? [];
      expect(activeNodes.length).toBeGreaterThanOrEqual(4);

      // Update simulated DOM heights AFTER the turn finishes rendering (reflecting real DOM reflow)
      simulatedDomSizes.clear();
      for (const node of activeNodes) {
        const est = estimateNodeSize(node);
        // Simulate real browser height (e.g. 190px -> 244px -> 334px+) bounded by conservative estimate
        simulatedDomSizes.set(node.id, { width: est.width, height: est.height });
      }

      // Verify ZERO overlap (>= 24px gap) across ALL pairs after EVERY single turn!
      assertZeroOverlap(activeNodes);

      const focusNode = activeNodes.find((n) => n.title === "目标与核心约束");
      expect(focusNode).toBeDefined();
      snapshotsAfterTurn.push({
        turnIndex: i + 1,
        coordsById: new Map(activeNodes.map((n) => [n.id, { x: n.x, y: n.y }])),
        focusKeyPointsLen: focusNode?.aiMeta?.keyPoints?.length ?? 0,
      });
    }

    // v0.8 invariant: parent hub ("目标与核心约束") stays pure-title with 0 keyPoints across all 5 turns
    // while child subnodes grow underneath cleanly!
    expect(snapshotsAfterTurn[0]?.focusKeyPointsLen).toBe(0);
    expect(snapshotsAfterTurn[4]?.focusKeyPointsLen).toBe(0);
    expect(snapshotsAfterTurn[4]?.coordsById.size).toBeGreaterThan(
      snapshotsAfterTurn[0]?.coordsById.size ?? 0,
    );

    // v1.1 balanced bilateral invariant: Turn 2 adds a new L1 table under root and smoothly re-centers
    // unpinned siblings on the same side with zero side-flip and zero overlap (while Turn 5 -> Turn 2
    // undo below verifies exact restoration back to Turn 1 coordinates!).
    const turn1Active = snapshotsAfterTurn[0];
    const turn5ActiveNodes =
      workspaces.get("ws-demo-5turns")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    const rootTurn5 = turn5ActiveNodes.find((n) => n.isRoot);
    const sibBelow = turn5ActiveNodes.find((n) => n.title === "核心方案与架构");
    if (!turn1Active || !rootTurn5 || !sibBelow) {
      throw new Error("Expected Turn 1 snapshot, root, and sibling branch");
    }
    const sibTurn1Pos = turn1Active.coordsById.get(sibBelow.id);
    const rootTurn1Pos = turn1Active.coordsById.get(rootTurn5.id);
    expect(sibTurn1Pos).toBeDefined();
    expect(rootTurn1Pos).toBeDefined();
    if (sibTurn1Pos && rootTurn1Pos) {
      // Side-affinity preserved (never flips across root) and both left & right sides remain populated
      expect(sibBelow.x > rootTurn5.x).toBe(sibTurn1Pos.x > rootTurn1Pos.x);
      const l1Turn5 = turn5ActiveNodes.filter((n) => n.parentId === rootTurn5.id);
      expect(l1Turn5.some((n) => n.x > rootTurn5.x)).toBe(true);
      expect(l1Turn5.some((n) => n.x < rootTurn5.x)).toBe(true);
    }
    assertZeroOverlap(turn5ActiveNodes);

    // Undo Turn 5 -> Turn 4 -> Turn 3 -> Turn 2: verifies exact restoration to Turn 1 coordinates & keyPoints
    for (let undoStep = 4; undoStep >= 1; undoStep -= 1) {
      const undone = await controller.undoTurn("ws-demo-5turns");
      expect(undone).not.toBeNull();
      const activeAfterUndo =
        workspaces.get("ws-demo-5turns")?.nodes.filter((n) => n.deletedAt === null) ?? [];
      assertZeroOverlap(activeAfterUndo);

      const expectedSnap = snapshotsAfterTurn[undoStep - 1];
      if (!expectedSnap) {
        throw new Error(`Missing snapshot for undo step ${undoStep}`);
      }
      expect(activeAfterUndo).toHaveLength(expectedSnap.coordsById.size);
      for (const node of activeAfterUndo) {
        const expectedPos = expectedSnap.coordsById.get(node.id);
        expect(expectedPos).toBeDefined();
        expect(node.x).toBe(expectedPos?.x);
        expect(node.y).toBe(expectedPos?.y);
      }
      const focusAfterUndo = activeAfterUndo.find((n) => n.title === "目标与核心约束");
      expect(focusAfterUndo?.aiMeta?.keyPoints?.length ?? 0).toBe(expectedSnap.focusKeyPointsLen);
    }

    // Redo Turn 2 -> Turn 5: restores zero-overlap layout cleanly on every step
    for (let redoStep = 1; redoStep <= 4; redoStep += 1) {
      const redone = await controller.redoTurn("ws-demo-5turns");
      expect(redone).not.toBeNull();
      const activeAfterRedo =
        workspaces.get("ws-demo-5turns")?.nodes.filter((n) => n.deletedAt === null) ?? [];
      assertZeroOverlap(activeAfterRedo);
    }
  });

  it("[v0.7-M1 R2 P2-6] preserves longer untruncated L2 title when merging aliases parsed from L1 + L2 sections", () => {
    const plan = buildDemoBrainstormScript([
      {
        role: "user",
        content: [
          "<canvas_state>",
          "# Tree Outline",
          "- [N1|root|d0|ch:1|body:50c] 分布式系统架构…",
          "  - [N2|d1|ch:0|LEAF|body:20c] 容错与一致性…",
          "",
          "# Focus Nodes",
          "[N1|note|root] 分布式系统架构与演进总览",
          "[N2|note|@ref] 容错与一致性协议深度选型",
          "</canvas_state>",
          "",
          "<user_message>细化容错细节</user_message>",
        ].join("\n"),
      },
    ]);

    expect(plan.chatText).toContain("容错与一致性协议深度选型");
    expect(plan.chatText).not.toContain("容错与一致性…");
  });

  it("[v0.7-M2] runs multi-step DemoBrainstormModelAdapter end-to-end across ALL 7 modules with rich dual-layer content, labeled cross_links, zero overlap, single Outbox push, and atomic undo/redo", async () => {
    const storage = new MemoryStorage();
    const wsId = "ws-demo-7mod";
    const root = createNoteNode({
      id: "demo-root",
      workspaceId: wsId,
      title: "Agent Harness 架构",
      content: "根主题说明。",
      x: 0,
      y: 0,
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const moduleTitles = [
      "01 | 任务契约",
      "02 | 上下文装配",
      "03 | 决策与规划",
      "04 | 行动执行",
      "05 | 反馈与校验",
      "06 | 收敛与终止",
      "07 | 横切控制面",
    ];
    const seedNodes: CanvasNode[] = [root];
    const seedEdges: CanvasEdge[] = [];
    for (let i = 0; i < moduleTitles.length; i += 1) {
      const modId = `demo-mod-${i + 1}`;
      seedNodes.push(
        createNoteNode({
          id: modId,
          workspaceId: wsId,
          parentId: root.id,
          title: moduleTitles[i] ?? `0${i + 1}`,
          content: "",
          x: 420,
          y: i * 240,
          createdAt: 1_100 + i * 10,
          updatedAt: 1_100 + i * 10,
        }),
      );
      seedEdges.push(
        createCanvasEdge({
          id: `demo-edge-${i + 1}`,
          workspaceId: wsId,
          sourceNodeId: root.id,
          targetNodeId: modId,
          kind: "branch",
          createdAt: 1_100 + i * 10,
          updatedAt: 1_100 + i * 10,
        }),
      );
    }

    const workspaces = new Map<string, WorkspaceGraphData>([
      [wsId, { nodes: seedNodes, edges: seedEdges }],
    ]);
    const syncPushSpy = vi.fn();
    let tick = 500_000;
    let seq = 0;

    const controller = new BrainstormController({
      storage,
      demoAdapter: createDemoBrainstormAdapter({ chunkSize: 32, chunkDelayMs: 0 }),
      onRequestSyncPush: syncPushSpy,
      getWorkspaceGraph: (id) => workspaces.get(id),
      applyWorkspaceGraph: (id, next) => {
        workspaces.set(id, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      now: () => {
        tick += 10;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_d7_${seq}`;
      },
    });

    const turn = await controller.startTurn({
      workspaceId: wsId,
      userMessage: "将每个模块都不断展开，展开成全面的知识图谱",
    }).done;

    expect(turn.status).toBe("completed");
    expect(turn.isDemo).toBe(true);
    expect(turn.summary.stepsPlanned).toBe(3);
    expect(turn.summary.stepsCompleted).toBe(3);
    expect(turn.summary.createdNodes).toBe(14); // 7 modules x 2 rich child nodes
    expect(turn.summary.remainingTargets).toBeUndefined();
    expect(syncPushSpy).toHaveBeenCalledTimes(1);

    const activeNodes = workspaces.get(wsId)?.nodes.filter((n) => n.deletedAt === null) ?? [];
    const activeEdges = workspaces.get(wsId)?.edges.filter((e) => e.deletedAt === null) ?? [];
    expect(activeNodes).toHaveLength(1 + 7 + 14);
    // v0.8 invariant: newly created atomic leaves never hoard keyPoints; key leaves carry concise notes
    // while sibling leaves stay pure-title; parent-child branch edges carry ZERO labels!
    const createdChildren = activeNodes.filter((n) => n.parentId?.startsWith("demo-mod-"));
    expect(createdChildren).toHaveLength(14);
    for (const child of createdChildren) {
      expect(child.aiMeta?.keyPoints ?? []).toEqual([]);
    }
    const leavesWithNotes = createdChildren.filter((c) => c.content.trim().length > 0);
    const pureTitleLeaves = createdChildren.filter((c) => c.content.trim().length === 0);
    expect(leavesWithNotes).toHaveLength(7);
    expect(pureTitleLeaves).toHaveLength(7);
    for (const noted of leavesWithNotes) {
      expect(noted.content.trim().length).toBeGreaterThanOrEqual(24);
      expect(noted.content.trim().length).toBeLessThanOrEqual(90);
    }
    const branchEdges = activeEdges.filter((e) => e.kind === "branch");
    for (const be of branchEdges) {
      expect(be.label).toBe("");
    }
    const crossLinks = activeEdges.filter((e) => e.kind === "cross_link");
    expect(crossLinks.length).toBeGreaterThanOrEqual(4);
    for (const cl of crossLinks) {
      expect(cl.label.length).toBeGreaterThanOrEqual(2);
      expect(cl.label.length).toBeLessThanOrEqual(4);
    }
    assertZeroOverlap(activeNodes);

    // 1 single atomic undo reverts ALL 3 steps!
    const undone = await controller.undoTurn(wsId);
    expect(undone).not.toBeNull();
    expect(workspaces.get(wsId)?.nodes.filter((n) => n.deletedAt === null)).toHaveLength(8);
    expect(workspaces.get(wsId)?.edges.filter((e) => e.deletedAt === null)).toHaveLength(7);

    // 1 single atomic redo restores ALL 3 steps!
    const redone = await controller.redoTurn(wsId);
    expect(redone).not.toBeNull();
    expect(workspaces.get(wsId)?.nodes.filter((n) => n.deletedAt === null)).toHaveLength(22);
  });

  it("[v0.7-M2 R2 P2-7] extracts aliases with bracketed titles, strips STEP_INTENT/STEP_STATUS markers, and respects abort before final done chunk", async () => {
    // 1. Card titles containing `]` inside next_directive / remaining_targets + STEP_INTENT/STEP_STATUS markers
    const plan = buildDemoBrainstormScript([
      {
        role: "user",
        content: [
          "<canvas_state>",
          `[N1|note|root] 根主题 ${BRAINSTORM_STEP_INTENT_MARKER}`,
          `[N2|note|d1|LEAF] 01 [Beta] 契约 ${BRAINSTORM_STEP_STATUS_CONTINUE_MARKER}`,
          `[N3|note|d1|LEAF] 02 [v2] 上下文 ${BRAINSTORM_STEP_STATUS_DONE_MARKER}`,
          "</canvas_state>",
          "",
          "<user_message>将每个模块都展开</user_message>",
          "",
          '<step_observation step="1" finish_reason="stop">',
          "applied: created=0, updated=0, edges=0, deleted=0, skipped=0",
          "remaining_targets: [N2(01 [Beta] 契约), N3(02 [v2] 上下文)]",
          "next_directive: 请专注展开本批目标 [N2(01 [Beta] 契约), N3(02 [v2] 上下文)]，为每个目标创建子节点。",
          "</step_observation>",
        ].join("\n"),
      },
    ]);
    const parentAliases = plan.ops
      .filter((o) => o.op === "create_node")
      .map((o) => (o.op === "create_node" ? o.parentId : undefined));
    expect(parentAliases).toContain("N2");
    expect(parentAliases).toContain("N3");
    const wire = formatDemoBrainstormProtocol(plan);
    expect(wire).not.toContain(BRAINSTORM_STEP_INTENT_MARKER);

    // 2. Abort triggered during final delta chunk yields finishReason: "aborted" instead of "stop"
    const adapter = createDemoBrainstormAdapter({ chunkSize: 100_000, chunkDelayMs: 0 });
    const ac = new AbortController();
    const chunks = [];
    for await (const chunk of adapter.stream(
      {
        requestId: "req-abort-tail",
        nodeId: "msg-1",
        profileId: "demo",
        model: DEMO_BRAINSTORM_MODEL_ID,
        messages: [{ role: "user", content: "测试主题" }],
        signal: ac.signal,
      },
      {
        profile: {
          id: "demo",
          name: "Demo",
          adapterKind: "openai_compat",
          baseUrl: "",
          defaultModel: DEMO_BRAINSTORM_MODEL_ID,
          config: {},
          encryptedSecret: null,
          syncScope: "local_only",
          createdAt: 0,
          updatedAt: 0,
          deletedAt: null,
        },
      },
    )) {
      chunks.push(chunk);
      if (chunk.type === "delta") {
        ac.abort();
      }
    }
    const doneChunk = chunks.find((c) => c.type === "done");
    expect(doneChunk).toEqual({ type: "done", finishReason: "aborted" });
  });

  it("[v0.8-M3 D4] supports single-node '展开子节点' expansion and '给叶子补精炼说明' enrichment in Demo mode without hub hoarding", () => {
    const expandPlan = buildDemoBrainstormScript([
      {
        role: "user",
        content: [
          "<canvas_state>",
          "# Tree Outline",
          "- [N1|root|d0|HUB|ch:2] 分布式缓存",
          "  - [N2|d1|HUB|ch:1] 缓存一致性",
          "    - [N3|d2|LEAF] 写穿策略",
          "  - [N4|d1|LEAF] 淘汰算法",
          "",
          "# Focus Nodes",
          "[N4|note|@ref] 淘汰算法",
          "</canvas_state>",
          "",
          "<user_message>@淘汰算法 请把这个节点拆解成 3–5 个清晰的子节点，不要把要点堆在父节点卡片里</user_message>",
        ].join("\n"),
      },
    ]);
    const expandCreates = expandPlan.ops.filter((o) => o.op === "create_node");
    expect(expandCreates).toHaveLength(3);
    for (const op of expandCreates) {
      if (op.op === "create_node") {
        expect(op.parentId).toBe("N4");
        expect(op.edgeLabel).toBeUndefined();
        expect(op.keyPoints ?? []).toEqual([]);
      }
    }
    expect(expandPlan.ops.some((o) => o.op === "update_node")).toBe(false);

    const enrichPlan = buildDemoBrainstormScript([
      {
        role: "user",
        content: [
          "<canvas_state>",
          "# Tree Outline",
          "- [N1|root|d0|HUB|ch:2] 分布式缓存",
          "  - [N2|d1|HUB|ch:1] 缓存一致性",
          "    - [N3|d2|LEAF] 写穿策略",
          "  - [N4|d1|LEAF|note:42c] 淘汰算法",
          "</canvas_state>",
          "",
          "<user_message>给叶子补精炼说明</user_message>",
        ].join("\n"),
      },
    ]);
    // Only targets empty [LEAF] N3, NEVER [HUB] N1/N2 or already-noted N4!
    expect(enrichPlan.ops).toHaveLength(1);
    expect(enrichPlan.ops[0]).toMatchObject({
      op: "update_node",
      nodeId: "N3",
    });
  });

  it("[v0.8-M3 R2 P1-3 & P1-4] never pollutes [HUB]/root on repeated '给叶子补精炼说明' and routes v0.8 batch expand chips/numbered commands cleanly", async () => {
    // 1. P1-3: All leaves already have notes -> returns ops: [] with honest Chinese reply (zero HUB/root pollution!)
    const allNotedPlan = buildDemoBrainstormScript([
      {
        role: "user",
        content: [
          "<canvas_state>",
          "# Tree Outline",
          "- [N1|root|d0|HUB|ch:2] 分布式缓存",
          "  - [N2|d1|HUB|ch:1] 缓存一致性",
          "    - [N3|d2|LEAF|note:36c] 写穿策略",
          "  - [N4|d1|LEAF|note:42c] 淘汰算法",
          "</canvas_state>",
          "",
          "<user_message>给叶子补精炼说明</user_message>",
        ].join("\n"),
      },
    ]);
    expect(allNotedPlan.ops).toEqual([]);
    expect(allNotedPlan.chatText).toContain("叶子节点");

    // 2. P1-3: End-to-end two consecutive "给叶子补精炼说明" turns in Demo mode never mutate [HUB] or root!
    const storage = new MemoryStorage();
    const wsId = "ws-demo-repeat-enrich";
    const root = createNoteNode({
      id: "r-root",
      workspaceId: wsId,
      title: "系统架构",
      content: "",
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const hub = createNoteNode({
      id: "r-hub",
      workspaceId: wsId,
      parentId: root.id,
      title: "执行层",
      content: "",
      createdAt: 1_100,
      updatedAt: 1_100,
    });
    const leaf1 = createNoteNode({
      id: "r-leaf-1",
      workspaceId: wsId,
      parentId: hub.id,
      title: "重试策略",
      content: "",
      createdAt: 1_200,
      updatedAt: 1_200,
    });
    const leaf2 = createNoteNode({
      id: "r-leaf-2",
      workspaceId: wsId,
      parentId: hub.id,
      title: "幂等校验",
      content: "基于请求 ID 去重避免重复写入。",
      createdAt: 1_300,
      updatedAt: 1_300,
    });
    const seedEdges: CanvasEdge[] = [
      createCanvasEdge({
        id: "re1",
        workspaceId: wsId,
        sourceNodeId: root.id,
        targetNodeId: hub.id,
        kind: "branch",
        createdAt: 1_100,
        updatedAt: 1_100,
      }),
      createCanvasEdge({
        id: "re2",
        workspaceId: wsId,
        sourceNodeId: hub.id,
        targetNodeId: leaf1.id,
        kind: "branch",
        createdAt: 1_200,
        updatedAt: 1_200,
      }),
      createCanvasEdge({
        id: "re3",
        workspaceId: wsId,
        sourceNodeId: hub.id,
        targetNodeId: leaf2.id,
        kind: "branch",
        createdAt: 1_300,
        updatedAt: 1_300,
      }),
    ];
    const workspaces = new Map<string, WorkspaceGraphData>([
      [wsId, { nodes: [root, hub, leaf1, leaf2], edges: seedEdges }],
    ]);
    let tick = 600_000;
    let seq = 0;
    const ctrl = new BrainstormController({
      storage,
      demoAdapter: createDemoBrainstormAdapter({ chunkSize: 32, chunkDelayMs: 0 }),
      getWorkspaceGraph: (id) => workspaces.get(id),
      applyWorkspaceGraph: (id, next) => {
        workspaces.set(id, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      now: () => {
        tick += 10;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_re_${seq}`;
      },
    });

    const firstTurn = await ctrl.startTurn({
      workspaceId: wsId,
      userMessage: "给叶子补精炼说明",
    }).done;
    expect(firstTurn.status).toBe("completed");
    expect(firstTurn.summary.updatedNodes).toBe(1);
    const afterFirst = workspaces.get(wsId)?.nodes ?? [];
    expect(afterFirst.find((n) => n.id === "r-leaf-1")?.content.trim().length).toBeGreaterThan(10);
    expect(afterFirst.find((n) => n.id === "r-root")?.content).toBe("");
    expect(afterFirst.find((n) => n.id === "r-hub")?.content).toBe("");

    // Second consecutive call: ALL leaves now have notes -> 0 ops, ZERO pollution on root or hub!
    const secondTurn = await ctrl.startTurn({
      workspaceId: wsId,
      userMessage: "给叶子补精炼说明",
    }).done;
    expect(secondTurn.status).toBe("completed");
    expect(secondTurn.appliedOps).toEqual([]);
    expect(secondTurn.summary.updatedNodes).toBe(0);
    const afterSecond = workspaces.get(wsId)?.nodes ?? [];
    expect(afterSecond.find((n) => n.id === "r-root")?.content).toBe("");
    expect(afterSecond.find((n) => n.id === "r-root")?.aiMeta?.keyPoints ?? []).toEqual([]);
    expect(afterSecond.find((n) => n.id === "r-hub")?.content).toBe("");
    expect(afterSecond.find((n) => n.id === "r-hub")?.aiMeta?.keyPoints ?? []).toEqual([]);

    // 3. P1-4: Batch expand chip prompts & numbered commands ("展开 01–03", "展开 01-03", "展开 01、02", "未细化分支", "拆解成 2-4 个清晰子节点", "拆成")
    const numberedCanvas = [
      "<canvas_state>",
      "# Tree Outline",
      "- [N1|root|d0|HUB|ch:3] Agent 架构",
      "  - [N2|d1|LEAF] 01 | 任务契约",
      "  - [N3|d1|LEAF] 02 | 上下文装配",
      "  - [N4|d1|LEAF] 03 | 决策与规划",
      "</canvas_state>",
    ].join("\n");
    for (const cmd of [
      "展开 01–03",
      "展开 01-03",
      "展开 01、02",
      "展开未细化分支",
      "请将以下未细化分支直接拆解成 2-4 个清晰子节点，父节点保持纯标题不堆要点：01 | 任务契约、02 | 上下文装配、03 | 决策与规划",
      "把这几个模块拆成清晰子节点",
    ]) {
      const plan = buildDemoBrainstormScript([
        {
          role: "user",
          content: `${numberedCanvas}\n\n<user_message>${cmd}</user_message>`,
        },
      ]);
      const created = plan.ops.filter((o) => o.op === "create_node");
      expect(created.length).toBeGreaterThanOrEqual(4);
      expect(plan.ops.some((o) => o.op === "update_node")).toBe(false);
      for (const op of created) {
        if (op.op === "create_node") {
          expect(["N2", "N3", "N4"]).toContain(op.parentId);
          expect(op.keyPoints ?? []).toEqual([]);
        }
      }
    }
  });
});

describe("demoBrainstormEngine — v1.2-M2a Explore Mode & deterministic spatial rearrangement", () => {
  it("[v1.2-M2a #9a] runs full Demo Explore lifecycle (ask_user -> submit/skip -> research -> live map with sources & table -> critic -> atomic undo/redo)", async () => {
    const storage = new MemoryStorage();
    const wsId = "ws-demo-explore";
    const workspaces = new Map<string, WorkspaceGraphData>([[wsId, { nodes: [], edges: [] }]]);
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    let tick = 200_000;
    let seq = 0;

    const controller = new BrainstormController({
      storage,
      demoAdapter: createDemoBrainstormAdapter({ chunkSize: 32, chunkDelayMs: 0 }),
      getWorkspaceGraph: (id) => workspaces.get(id),
      applyWorkspaceGraph: (id, next) => {
        workspaces.set(id, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      now: () => {
        tick += 10;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_dexp_${seq}`;
      },
    });
    controller.subscribe((ev) => events.push(ev as unknown as { type: string }));

    // 1. Start Explore Mode turn -> pauses on ask_user with 2 clarifying questions
    const handle = controller.startTurn({
      workspaceId: wsId,
      mode: "explore",
      userMessage: "深度调研本地优先协同架构",
    });

    await vi.waitFor(() => {
      expect(controller.getPendingClarification(wsId)).not.toBeNull();
    });
    const pending = controller.getPendingClarification(wsId);
    expect(pending?.questions).toHaveLength(2);
    expect(events.some((e) => e.type === "clarify_requested")).toBe(true);

    // 2. Submit user clarification answers -> resumes research -> live build with sources -> Critic -> converges!
    expect(
      controller.submitExploreClarification(wsId, {
        skipped: false,
        answers: [
          { questionId: "q_focus", selectedValues: ["architecture"] },
          { questionId: "q_format", selectedValues: ["table"] },
        ],
        submittedAt: tick + 5,
      }),
    ).toBe(true);

    const result = await handle.done;
    expect(result.status).toBe("completed");
    expect(result.isDemo).toBe(true);
    expect(result.mode).toBe("explore");
    expect(result.explorePhase).toBe("converged");

    // Verify 4-phase progress events (waiting_user_answer -> planning_and_executing -> critic_self_check -> converged)
    const progressEvents = events.filter((e) => e.type === "explore_progress_updated");
    const phases = progressEvents.map((e) => e.phase);
    expect(phases).toContain("waiting_user_answer");
    expect(phases).toContain("planning_and_executing");
    expect(phases).toContain("critic_self_check");
    expect(phases).toContain("converged");
    expect(
      progressEvents.some((e) => Array.isArray(e.searchQueries) && e.searchQueries.length > 0),
    ).toBe(true);
    expect(
      progressEvents.some((e) => Array.isArray(e.sourceDomains) && e.sourceDomains.length > 0),
    ).toBe(true);

    // Verify live nodes, verified structured sources on key leaves, comparison table, and zero overlap
    const activeNodes = (workspaces.get(wsId)?.nodes ?? []).filter((n) => n.deletedAt === null);
    expect(activeNodes.length).toBeGreaterThanOrEqual(7);
    expect(activeNodes.some((n) => n.kind === "table")).toBe(true);
    const citedNodes = activeNodes.filter((n) => (n.aiMeta?.sources?.length ?? 0) > 0);
    expect(citedNodes.length).toBeGreaterThanOrEqual(3);
    for (const node of citedNodes) {
      for (const src of node.aiMeta?.sources ?? []) {
        expect(src.url.startsWith("https://")).toBe(true);
      }
    }
    assertZeroOverlap(activeNodes);

    // Single atomic undo removes ALL Demo Explore nodes & edges cleanly!
    const undoRes = await controller.undoTurn(wsId);
    expect(undoRes).not.toBeNull();
    expect((workspaces.get(wsId)?.nodes ?? []).filter((n) => n.deletedAt === null)).toHaveLength(0);

    // Redo restores all Demo Explore nodes with zero overlap!
    const redoRes = await controller.redoTurn(wsId);
    expect(redoRes).not.toBeNull();
    const afterRedo = (workspaces.get(wsId)?.nodes ?? []).filter((n) => n.deletedAt === null);
    expect(afterRedo).toHaveLength(activeNodes.length);
    assertZeroOverlap(afterRedo);

    // Also test "skip clarification" path on a fresh workspace!
    const wsSkip = "ws-demo-explore-skip";
    workspaces.set(wsSkip, { nodes: [], edges: [] });
    const skipHandle = controller.startTurn({
      workspaceId: wsSkip,
      mode: "explore",
      userMessage: "探索前端状态管理演进",
    });
    await vi.waitFor(() => {
      expect(controller.getPendingClarification(wsSkip)).not.toBeNull();
    });
    expect(
      controller.submitExploreClarification(wsSkip, {
        skipped: true,
        answers: [],
        submittedAt: tick + 50,
      }),
    ).toBe(true);
    const skipResult = await skipHandle.done;
    expect(skipResult.status).toBe("completed");
    expect(
      (workspaces.get(wsSkip)?.nodes ?? []).filter((n) => n.deletedAt === null).length,
    ).toBeGreaterThanOrEqual(7);
  });

  it("[v1.2-M2a #9b] executes Demo spatial rearrangement commands (set_branch_side, arrange_nodes, organize_layout density, move_subtree) with zero overlap, spatial_rearranged events & atomic undo", async () => {
    const storage = new MemoryStorage();
    const wsId = "ws-demo-spatial";
    const workspaces = new Map<string, WorkspaceGraphData>([[wsId, { nodes: [], edges: [] }]]);
    const pinnedSet = new Set<string>();
    const spatialEvents: Array<{ toolName: string; movedNodeIds: readonly string[] }> = [];
    let tick = 300_000;
    let seq = 0;

    const controller = new BrainstormController({
      storage,
      demoAdapter: createDemoBrainstormAdapter({ chunkSize: 40, chunkDelayMs: 0 }),
      getWorkspaceGraph: (id) => workspaces.get(id),
      applyWorkspaceGraph: (id, next) => {
        workspaces.set(id, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      getPinnedNodeIds: () => pinnedSet,
      onApplyPinnedUpdates: (_ws, updates) => {
        for (const [nid, pinned] of updates.entries()) {
          if (pinned) pinnedSet.add(nid);
          else pinnedSet.delete(nid);
        }
      },
      now: () => {
        tick += 10;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_dsp_${seq}`;
      },
    });
    controller.subscribe((ev) => {
      if (ev.type === "spatial_rearranged") {
        spatialEvents.push({ toolName: ev.toolName, movedNodeIds: ev.movedNodeIds });
      }
    });

    // Seed initial Demo graph
    const seedTurn = await controller.startTurn({
      workspaceId: wsId,
      userMessage: "高可用网关设计",
    }).done;
    expect(seedTurn.status).toBe("completed");

    // 1. Demo "并排对比" -> solveArrangeNodes(two_column_compare)
    const beforeArrange = new Map(
      (workspaces.get(wsId)?.nodes ?? [])
        .filter((n) => n.deletedAt === null)
        .map((n) => [n.id, { x: n.x, y: n.y }]),
    );
    const arrangeTurn = await controller.startTurn({
      workspaceId: wsId,
      userMessage: "把核心模块并排对比",
    }).done;
    expect(arrangeTurn.status).toBe("completed");
    expect(arrangeTurn.spatialRearranged).toBe(true);
    expect(spatialEvents.some((e) => e.toolName === "arrange_nodes")).toBe(true);
    assertZeroOverlap((workspaces.get(wsId)?.nodes ?? []).filter((n) => n.deletedAt === null));

    // Single-step undo restores exact pre-arrange coords!
    await controller.undoTurn(wsId);
    for (const node of (workspaces.get(wsId)?.nodes ?? []).filter((n) => n.deletedAt === null)) {
      const prev = beforeArrange.get(node.id);
      if (prev) {
        expect(node.x).toBe(prev.x);
        expect(node.y).toBe(prev.y);
      }
    }

    // 2. Demo "放到左侧" -> solveSetBranchSide
    const sideTurn = await controller.startTurn({
      workspaceId: wsId,
      userMessage: "把第一个分支放到左侧",
    }).done;
    expect(sideTurn.status).toBe("completed");
    expect(sideTurn.spatialRearranged).toBe(true);
    expect(spatialEvents.some((e) => e.toolName === "set_branch_side")).toBe(true);
    assertZeroOverlap((workspaces.get(wsId)?.nodes ?? []).filter((n) => n.deletedAt === null));

    // 3. Demo "整理成宽松布局" -> solveOrganizeLayout(spacious)
    const spaciousTurn = await controller.startTurn({
      workspaceId: wsId,
      userMessage: "帮我整理成宽松布局",
    }).done;
    expect(spaciousTurn.status).toBe("completed");
    expect(spatialEvents.some((e) => e.toolName === "organize_layout")).toBe(true);
    assertZeroOverlap((workspaces.get(wsId)?.nodes ?? []).filter((n) => n.deletedAt === null));

    // 4. Demo "挪到左上独立成区" -> solveMoveSubtree + pinned + atomic undo restores pinned!
    const preMovePinnedSize = pinnedSet.size;
    const moveTurn = await controller.startTurn({
      workspaceId: wsId,
      userMessage: "把目标分支挪到左上独立成区",
    }).done;
    expect(moveTurn.status).toBe("completed");
    expect(spatialEvents.some((e) => e.toolName === "move_subtree")).toBe(true);
    expect(pinnedSet.size).toBeGreaterThan(preMovePinnedSize);
    assertZeroOverlap((workspaces.get(wsId)?.nodes ?? []).filter((n) => n.deletedAt === null));

    await controller.undoTurn(wsId);
    expect(pinnedSet.size).toBe(preMovePinnedSize);
  });

  it("[v1.2-M2a R2 P2-6] omits fallback external citation URLs when webSearchEnabled=false, cleans up on suspended cancel, and stops emitToolRound before tool_call_done on abort", async () => {
    const storage = new MemoryStorage();
    const wsNoSearch = "ws-demo-no-search";
    const wsCancel = "ws-demo-cancel-clarify";
    const workspaces = new Map<string, WorkspaceGraphData>([
      [wsNoSearch, { nodes: [], edges: [] }],
      [wsCancel, { nodes: [], edges: [] }],
    ]);
    const events: Array<{ type: string; [k: string]: unknown }> = [];
    let tick = 400_000;
    let seq = 0;

    const controller = new BrainstormController({
      storage,
      demoAdapter: createDemoBrainstormAdapter({ chunkSize: 32, chunkDelayMs: 0 }),
      getWorkspaceGraph: (id) => workspaces.get(id),
      applyWorkspaceGraph: (id, next) => {
        workspaces.set(id, { nodes: [...next.nodes], edges: [...next.edges] });
      },
      now: () => {
        tick += 10;
        return tick;
      },
      generateId: (prefix) => {
        seq += 1;
        return `${prefix}_p26_${seq}`;
      },
    });
    controller.subscribe((ev) => events.push(ev as unknown as { type: string }));

    // 1. Explore mode with webSearchEnabled=false -> ZERO searchQueries & ZERO external URLs on nodes!
    const noSearchHandle = controller.startTurn({
      workspaceId: wsNoSearch,
      mode: "explore",
      webSearchEnabled: false,
      userMessage: "离线探索分布式事务设计",
    });
    await vi.waitFor(() => {
      expect(controller.getPendingClarification(wsNoSearch)).not.toBeNull();
    });
    expect(
      controller.submitExploreClarification(wsNoSearch, {
        skipped: true,
        answers: [],
        submittedAt: tick + 5,
      }),
    ).toBe(true);
    const noSearchRes = await noSearchHandle.done;
    expect(noSearchRes.status).toBe("completed");
    const activeNoSearchNodes = (workspaces.get(wsNoSearch)?.nodes ?? []).filter(
      (n) => n.deletedAt === null,
    );
    expect(activeNoSearchNodes.length).toBeGreaterThanOrEqual(7);
    for (const node of activeNoSearchNodes) {
      expect(node.aiMeta?.sources ?? []).toEqual([]);
    }
    const noSearchProgress = events.filter(
      (e) => e.type === "explore_progress_updated" && e.workspaceId === wsNoSearch,
    );
    expect(
      noSearchProgress.every((e) => Array.isArray(e.searchQueries) && e.searchQueries.length === 0),
    ).toBe(true);

    // 2. Cancel during Demo Explore ask_user suspension -> cleanly aborts and clears locks
    const cancelHandle = controller.startTurn({
      workspaceId: wsCancel,
      mode: "explore",
      userMessage: "测试挂起期取消",
    });
    await vi.waitFor(() => {
      expect(controller.getPendingClarification(wsCancel)).not.toBeNull();
    });
    expect(controller.cancelExploreClarification(wsCancel)).toBe(true);
    const cancelRes = await cancelHandle.done;
    expect(cancelRes.status).toBe("aborted");
    expect(cancelRes.explorePhase).toBe("aborted");
    expect(controller.getPendingClarification(wsCancel)).toBeNull();
    expect(controller.isStreaming(wsCancel)).toBe(false);
    expect(controller.getProtectedSyncIds(wsCancel).size).toBe(0);

    // 3. Direct adapter emitToolRound abort on last tool_call_delta never yields tool_call_done
    const adapter = createDemoBrainstormAdapter({ chunkSize: 100_000, chunkDelayMs: 0 });
    const ac = new AbortController();
    const emittedTypes: string[] = [];
    let finalFinishReason: string | undefined;
    for await (const chunk of adapter.stream(
      {
        requestId: "req-abort-tool-done",
        nodeId: "msg-1",
        profileId: "demo",
        model: DEMO_BRAINSTORM_MODEL_ID,
        messages: [{ role: "user", content: "测试中止工具调用" }],
        tools: [
          {
            name: "ask_user",
            description: "ask",
            parameters: { type: "object", properties: {} },
          },
        ],
        signal: ac.signal,
      },
      {
        profile: {
          id: "demo",
          name: "Demo",
          adapterKind: "openai_compat",
          baseUrl: "",
          defaultModel: DEMO_BRAINSTORM_MODEL_ID,
          config: {},
          encryptedSecret: null,
          syncScope: "local_only",
          createdAt: 0,
          updatedAt: 0,
          deletedAt: null,
        },
      },
    )) {
      emittedTypes.push(chunk.type);
      if (chunk.type === "tool_call_delta") {
        ac.abort();
      }
      if (chunk.type === "done") {
        finalFinishReason = chunk.finishReason;
      }
    }
    expect(emittedTypes).toContain("tool_call_delta");
    expect(emittedTypes).not.toContain("tool_call_done");
    expect(finalFinishReason).toBe("aborted");
  });
});
