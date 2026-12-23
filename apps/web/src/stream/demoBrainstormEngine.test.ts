import {
  AUTO_LAYOUT_MIN_GAP_PX,
  BRAINSTORM_CHAT_MARKER,
  BRAINSTORM_END_OPS_MARKER,
  BRAINSTORM_OPS_MARKER,
  type CanvasEdge,
  type CanvasNode,
  computeRectAxisGap,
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

    // Turn 1: Empty canvas -> root + 3 branch nodes + labeled cross_link ("依赖")
    const turn1 = await controller.startTurn({
      workspaceId: "ws-demo",
      userMessage: "分布式缓存架构设计",
    }).done;

    expect(turn1.status).toBe("completed");
    expect(turn1.isDemo).toBe(true);
    expect(turn1.model).toBe(DEMO_BRAINSTORM_MODEL_ID);
    expect(turn1.chatText.length).toBeGreaterThan(0);
    expect(turn1.chatText.length).toBeLessThanOrEqual(80);
    expect(turn1.summary.createdNodes).toBe(4);
    expect(turn1.summary.createdEdges).toBe(4); // 3 branch + 1 cross_link
    expect(syncPushSpy).toHaveBeenCalledTimes(1);

    const afterTurn1 = workspaces.get("ws-demo");
    expect(afterTurn1).toBeDefined();
    const activeNodes1 = afterTurn1?.nodes.filter((n) => n.deletedAt === null) ?? [];
    const activeEdges1 = afterTurn1?.edges.filter((e) => e.deletedAt === null) ?? [];
    expect(activeNodes1).toHaveLength(4);
    expect(activeNodes1.filter((n) => n.isRoot)).toHaveLength(1);
    const crossLinks1 = activeEdges1.filter((e) => e.kind === "cross_link");
    expect(crossLinks1).toHaveLength(1);
    expect(crossLinks1[0]?.label).toBe("依赖");
    assertZeroOverlap(activeNodes1);

    // Turn 2: Contextual follow-up reading N1..N4 aliases -> updates node, adds refined note + comparison table + labeled cross_link ("对比")
    const turn2 = await controller.startTurn({
      workspaceId: "ws-demo",
      userMessage: "细化缓存一致性并补充方案对比表",
    }).done;

    expect(turn2.status).toBe("completed");
    expect(turn2.isDemo).toBe(true);
    expect(turn2.chatText.length).toBeGreaterThan(0);
    expect(turn2.chatText.length).toBeLessThanOrEqual(80);
    expect(turn2.summary.updatedNodes).toBeGreaterThanOrEqual(1);
    expect(turn2.summary.createdNodes).toBeGreaterThanOrEqual(1);
    expect(syncPushSpy).toHaveBeenCalledTimes(2);

    const afterTurn2 = workspaces.get("ws-demo");
    const activeNodes2 = afterTurn2?.nodes.filter((n) => n.deletedAt === null) ?? [];
    const activeEdges2 = afterTurn2?.edges.filter((e) => e.deletedAt === null) ?? [];
    expect(activeNodes2.length).toBeGreaterThan(activeNodes1.length);
    expect(activeNodes2.some((n) => n.kind === "table")).toBe(true);
    expect(activeEdges2.some((e) => e.kind === "cross_link" && e.label === "对比")).toBe(true);
    assertZeroOverlap(activeNodes2);

    // Verify chat messages persisted cleanly in storage
    const savedChat = await storage.listChatMessages("ws-demo");
    expect(savedChat).toHaveLength(4); // 2 user + 2 assistant

    // Full atomic Undo T2 -> Undo T1 -> Redo T1 -> Redo T2 closure
    const undo2 = await controller.undoTurn("ws-demo");
    expect(undo2).not.toBeNull();
    expect(workspaces.get("ws-demo")?.nodes.filter((n) => n.deletedAt === null)).toHaveLength(4);

    const undo1 = await controller.undoTurn("ws-demo");
    expect(undo1).not.toBeNull();
    expect(workspaces.get("ws-demo")?.nodes.filter((n) => n.deletedAt === null)).toHaveLength(0);
    expect(workspaces.get("ws-demo")?.edges.filter((e) => e.deletedAt === null)).toHaveLength(0);

    const redo1 = await controller.redoTurn("ws-demo");
    expect(redo1).not.toBeNull();
    const afterRedo1Nodes =
      workspaces.get("ws-demo")?.nodes.filter((n) => n.deletedAt === null) ?? [];
    expect(afterRedo1Nodes).toHaveLength(4);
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
});
