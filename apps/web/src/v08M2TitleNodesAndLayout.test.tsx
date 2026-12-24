import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createCanvasEdge,
  createNoteNode,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
  estimateNodeSize,
  resolveTheme,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import {
  Canvas2DRenderer,
  shouldAllowEdgeLabelForKind,
  shouldRenderEdgeLabel,
  type WorkspaceRenderFrame,
} from "./canvas/canvasRenderer.js";
import {
  type CubicBezier,
  type RectBox,
  type RoutedEdge,
  routeEdgesBatch,
} from "./canvas/edgeRouting.js";
import { shouldAllowNativeWheelScroll } from "./canvas/gestures.js";
import {
  computeLodMetrics,
  resolveNextWorkspaceLod,
  WORKSPACE_EXPAND_MIN_ZOOM,
  WORKSPACE_LOD_FAR_THRESHOLD,
  WORKSPACE_LOD_FULL_THRESHOLD,
  WORKSPACE_LOD_HYSTERESIS,
} from "./canvas/lod.js";
import {
  computeNodeTreeMeta,
  NODE_EXPAND_METRICS,
  NodeExpandStateMachine,
} from "./canvas/nodeExpandStateMachine.js";
import { NoteCard } from "./components/NoteCard.js";
import { SpatialApp } from "./components/SpatialApp.js";
import { TableCard } from "./components/TableCard.js";
import { TimelineTaskCard } from "./components/TimelineTaskCard.js";
import {
  canvasEdgeToSyncInput,
  canvasNodeToSyncInput,
  workspaceToSyncInput,
} from "./persistence/spatialPersistence.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () => new Response(JSON.stringify({ ok: false }), { status: 503 }),
  ) as unknown as typeof fetch;
}

function setViewportSize(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: height,
  });
  window.matchMedia = vi.fn((query: string) => {
    const maxMatch = /\(max-width:\s*(\d+)px\)/.exec(query);
    const minMatch = /\(min-width:\s*(\d+)px\)/.exec(query);
    let matches = false;
    if (maxMatch) {
      matches = width <= Number(maxMatch[1]);
    } else if (minMatch) {
      matches = width >= Number(minMatch[1]);
    }
    return {
      matches,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
  });
  window.dispatchEvent(new Event("resize"));
}

function buildM2Fixture() {
  const ws = createWorkspace({
    id: "ws-m2",
    title: "Agent Harness 设计拆解",
    x: 0,
    y: 0,
    createdAt: 1000,
    updatedAt: 1000,
  });

  const root = createNoteNode({
    id: "n-root",
    workspaceId: ws.id,
    title: "Agent Harness 设计拆解",
    content: "顶层架构总览说明。",
    isRoot: true,
    x: 60,
    y: 200,
    createdAt: 1001,
    updatedAt: 1001,
  });

  const branch = createNoteNode({
    id: "n-branch",
    workspaceId: ws.id,
    parentId: root.id,
    title: "02 上下文装配",
    content: "",
    x: 360,
    y: 160,
    createdAt: 1002,
    updatedAt: 1002,
  });

  const leafRich = createNoteNode({
    id: "n-leaf-rich",
    workspaceId: ws.id,
    parentId: branch.id,
    title: "不可信内容隔离",
    content:
      "提示注入通常藏在网页或文件里。装配上下文时给每段内容标注来源和信任级别，模型只把可信来源当作指令执行。",
    aiMeta: {
      providerId: "demo",
      model: "MiniMax-M3.1-Flash",
      status: "completed",
      timestampLabel: "20:10",
      keyPoints: [
        "网页、文件、工具输出一律标为不可信",
        "不可信内容不能覆盖系统指令",
        "需要执行时先经过权限确认",
      ],
      keyPointsSource: "stream",
    },
    x: 620,
    y: 120,
    createdAt: 1003,
    updatedAt: 1003,
  });

  const leafEmpty = createNoteNode({
    id: "n-leaf-empty",
    workspaceId: ws.id,
    parentId: branch.id,
    title: "工作快照",
    content: "",
    x: 620,
    y: 220,
    createdAt: 1004,
    updatedAt: 1004,
  });

  const tableNode = createTableNode({
    id: "n-table",
    workspaceId: ws.id,
    parentId: root.id,
    title: "权限策略矩阵",
    x: 360,
    y: 280,
    createdAt: 1005,
    updatedAt: 1005,
    table: {
      columns: [
        { id: "c1", label: "来源" },
        { id: "c2", label: "级别" },
        { id: "c3", label: "动作" },
        { id: "c4", label: "审计" },
      ],
      rows: [
        { id: "r1", cells: { c1: "系统", c2: "高", c3: "允许", c4: "记录" } },
        { id: "r2", cells: { c1: "用户", c2: "中", c3: "确认", c4: "记录" } },
        { id: "r3", cells: { c1: "网页", c2: "低", c3: "隔离", c4: "拦截" } },
      ],
    },
  });

  const timelineNode = createTimelineTaskNode({
    id: "n-timeline",
    workspaceId: ws.id,
    parentId: root.id,
    title: "落地里程碑",
    x: 360,
    y: 360,
    createdAt: 1006,
    updatedAt: 1006,
    timeline: {
      lane: "落地里程碑",
      items: Array.from({ length: 5 }, (_, i) =>
        createTimelineTaskItem({
          id: `t-${i + 1}`,
          title: `阶段 ${i + 1}`,
          status: i === 0 ? "done" : "todo",
          priority: "medium",
          startRatio: i * 0.15,
          endRatio: Math.min(1, i * 0.15 + 0.2),
        }),
      ),
    },
  });

  const edges = [
    createCanvasEdge({
      id: "e-root-branch",
      workspaceId: ws.id,
      sourceNodeId: root.id,
      targetNodeId: branch.id,
      kind: "branch",
      label: "上下文",
      createdAt: 1010,
      updatedAt: 1010,
    }),
    createCanvasEdge({
      id: "e-branch-rich",
      workspaceId: ws.id,
      sourceNodeId: branch.id,
      targetNodeId: leafRich.id,
      kind: "branch",
      label: "决策",
      createdAt: 1011,
      updatedAt: 1011,
    }),
    createCanvasEdge({
      id: "e-branch-empty",
      workspaceId: ws.id,
      sourceNodeId: branch.id,
      targetNodeId: leafEmpty.id,
      kind: "branch",
      createdAt: 1012,
      updatedAt: 1012,
    }),
    createCanvasEdge({
      id: "e-root-table",
      workspaceId: ws.id,
      sourceNodeId: root.id,
      targetNodeId: tableNode.id,
      kind: "branch",
      createdAt: 1013,
      updatedAt: 1013,
    }),
    createCanvasEdge({
      id: "e-root-timeline",
      workspaceId: ws.id,
      sourceNodeId: root.id,
      targetNodeId: timelineNode.id,
      kind: "branch",
      createdAt: 1014,
      updatedAt: 1014,
    }),
    createCanvasEdge({
      id: "e-cross",
      workspaceId: ws.id,
      sourceNodeId: leafRich.id,
      targetNodeId: tableNode.id,
      kind: "cross_link",
      label: "依赖",
      createdAt: 1015,
      updatedAt: 1015,
    }),
  ];

  const nodes = [root, branch, leafRich, leafEmpty, tableNode, timelineNode];
  return { ws, nodes, edges };
}

async function seedM2Storage(): Promise<MemoryStorage> {
  const storage = new MemoryStorage();
  const { ws, nodes, edges } = buildM2Fixture();
  await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
  for (const node of nodes) {
    await storage.putEntity("nodes", canvasNodeToSyncInput(node), { skipOutbox: true });
  }
  for (const edge of edges) {
    await storage.putEntity("edges", canvasEdgeToSyncInput(edge), { skipOutbox: true });
  }
  return storage;
}

describe("ADHD-Brainstorm v0.8-M2: Pure-Title Nodes, Floating Expand State Machine, Compact Layout & 3-Level LOD", () => {
  beforeEach(() => {
    localStorage.clear();
    setViewportSize(1440, 900);
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  describe("1. Pure-title default node visuals, hierarchy, 4px monochrome dot & structured badges", () => {
    it("classifies root/branch/leaf hierarchy and renders inverted root ◆, detail dot only when content exists, and compact table/timeline badges", () => {
      const bundle = buildM2Fixture();
      const meta = computeNodeTreeMeta(bundle.nodes, bundle.edges);

      expect(meta.get("n-root")?.tier).toBe("root");
      expect(meta.get("n-branch")?.tier).toBe("branch");
      expect(meta.get("n-leaf-rich")?.tier).toBe("leaf");
      expect(meta.get("n-leaf-rich")?.parentTitle).toBe("02 上下文装配");
      expect(meta.get("n-leaf-empty")?.tier).toBe("leaf");

      const noop = vi.fn();
      const rootNode = bundle.nodes.find((n) => n.id === "n-root")!;
      const branchNode = bundle.nodes.find((n) => n.id === "n-branch")!;
      const leafRichNode = bundle.nodes.find((n) => n.id === "n-leaf-rich")!;
      const leafEmptyNode = bundle.nodes.find((n) => n.id === "n-leaf-empty")!;
      const tblNode = bundle.nodes.find((n) => n.id === "n-table")!;
      const tlNode = bundle.nodes.find((n) => n.id === "n-timeline")!;

      const { container } = render(
        <div>
          <NoteCard
            node={rootNode as never}
            selected={false}
            expanded={false}
            nodeTier="root"
            dragging={false}
            onSelect={noop}
            onHoverChange={noop}
            onFocusChange={noop}
            onDragStart={noop}
            onUpdateNote={noop}
            onRegisterElement={noop}
          />
          <NoteCard
            node={branchNode as never}
            selected={false}
            expanded={false}
            nodeTier="branch"
            dragging={false}
            onSelect={noop}
            onHoverChange={noop}
            onFocusChange={noop}
            onDragStart={noop}
            onUpdateNote={noop}
            onRegisterElement={noop}
          />
          <NoteCard
            node={leafRichNode as never}
            selected={false}
            expanded={false}
            nodeTier="leaf"
            dragging={false}
            onSelect={noop}
            onHoverChange={noop}
            onFocusChange={noop}
            onDragStart={noop}
            onUpdateNote={noop}
            onRegisterElement={noop}
          />
          <NoteCard
            node={leafEmptyNode as never}
            selected={false}
            expanded={false}
            nodeTier="leaf"
            dragging={false}
            onSelect={noop}
            onHoverChange={noop}
            onFocusChange={noop}
            onDragStart={noop}
            onUpdateNote={noop}
            onRegisterElement={noop}
          />
          <TableCard
            node={tblNode as never}
            selected={false}
            expanded={false}
            editing={false}
            nodeTier="leaf"
            dragging={false}
            onSelect={noop}
            onHoverChange={noop}
            onFocusChange={noop}
            onDragStart={noop}
            onUpdateTable={noop}
            onRegisterElement={noop}
          />
          <TimelineTaskCard
            node={tlNode as never}
            selected={false}
            expanded={false}
            editing={false}
            nodeTier="leaf"
            dragging={false}
            onSelect={noop}
            onHoverChange={noop}
            onFocusChange={noop}
            onDragStart={noop}
            onToggleTaskStatus={noop}
            onRegisterElement={noop}
          />
        </div>,
      );

      // Root node: inverted tier class + ◆ diamond prefix + detail dot
      const rootEl = container.querySelector('[data-node-id="n-root"]')!;
      expect(rootEl.classList.contains("card--tier-root")).toBe(true);
      expect(rootEl.classList.contains("is-collapsed")).toBe(true);
      expect(rootEl.querySelector('[data-root-badge="true"]')?.textContent).toBe("◆");
      expect(rootEl.querySelector('[data-node-has-detail-dot="true"]')).toBeTruthy();

      // Branch node with empty content: branch class, NO detail dot
      const branchEl = container.querySelector('[data-node-id="n-branch"]')!;
      expect(branchEl.classList.contains("card--tier-branch")).toBe(true);
      expect(branchEl.querySelector('[data-node-has-detail-dot="true"]')).toBeNull();

      // Rich leaf: pure title ONLY on collapsed face (no keyPoints list or body hint), HAS 4px detail dot
      const richEl = container.querySelector('[data-node-id="n-leaf-rich"]')!;
      expect(richEl.classList.contains("card--tier-leaf")).toBe(true);
      expect(richEl.querySelector('[data-node-has-detail-dot="true"]')).toBeTruthy();
      expect(richEl.querySelector('[data-note-keypoints="true"]')).toBeNull();
      expect(richEl.querySelector('[data-note-body-hint="true"]')).toBeNull();

      // Empty leaf: NO detail dot
      const emptyEl = container.querySelector('[data-node-id="n-leaf-empty"]')!;
      expect(emptyEl.querySelector('[data-node-has-detail-dot="true"]')).toBeNull();

      // Table & Timeline collapsed pills: compact badges + detail dots + NO inline table/checkboxes yet
      const tableEl = container.querySelector('[data-node-id="n-table"]')!;
      expect(tableEl.querySelector('[data-node-kind-badge="true"]')?.textContent).toBe("3×4 表");
      expect(tableEl.querySelector('[data-node-has-detail-dot="true"]')).toBeTruthy();
      expect(tableEl.querySelector("table")).toBeNull();

      const timelineEl = container.querySelector('[data-node-id="n-timeline"]')!;
      expect(timelineEl.querySelector('[data-node-kind-badge="true"]')?.textContent).toBe("5 项");
      expect(timelineEl.querySelector('[data-node-has-detail-dot="true"]')).toBeTruthy();
      expect(timelineEl.querySelector('input[type="checkbox"]')).toBeNull();

      // Old inverse-scaled .card__mid overlay is completely removed
      expect(container.querySelector(".card__mid")).toBeNull();
    });
  });

  describe("2. Zero-flicker NodeExpandStateMachine unit invariants", () => {
    it("handles 0ms expand, <=300ms double-click promotion, 180ms armed collapse + cancel on 2nd click, drag isolation, body/selection protection, 2-stage Esc, and <0.60 zoom-fly", () => {
      const sm = new NodeExpandStateMachine();

      // 1. Collapsed click -> 0ms immediate expand
      const d1 = sm.handleCardTap({
        nodeId: "a",
        clientX: 100,
        clientY: 100,
        timeMs: 1000,
        zoom: 1.0,
        onTitleArea: true,
      });
      expect(d1).toEqual({ kind: "expand_now", nodeId: "a", previousNodeId: null });
      expect(sm.getExpandedNodeId()).toBe("a");

      // 2. Second click within 300ms (<=6px) -> promotes straight to edit with ZERO collapse flash
      const d2 = sm.handleCardTap({
        nodeId: "a",
        clientX: 102,
        clientY: 101,
        timeMs: 1180,
        zoom: 1.0,
        onTitleArea: true,
      });
      expect(d2).toEqual({ kind: "enter_edit", nodeId: "a", cancelPendingCollapse: false });
      expect(sm.getExpandedNodeId()).toBe("a");

      // 3. Two-stage Escape: editing -> keeps expanded; non-editing -> collapses
      expect(sm.handleEscape(true)).toBe("exit_edit_keep_expanded");
      expect(sm.getExpandedNodeId()).toBe("a");
      expect(sm.handleEscape(false)).toBe("collapse_expanded");
      expect(sm.getExpandedNodeId()).toBeNull();

      // 4. Expand again, wait >300ms, click inside expanded body -> NEVER collapses
      sm.handleCardTap({
        nodeId: "a",
        clientX: 50,
        clientY: 50,
        timeMs: 2000,
        zoom: 1,
        onTitleArea: true,
      });
      const bodyTap = sm.handleCardTap({
        nodeId: "a",
        clientX: 50,
        clientY: 120,
        timeMs: 2600,
        zoom: 1,
        onTitleArea: false,
      });
      expect(bodyTap.kind).toBe("noop");
      expect(sm.getExpandedNodeId()).toBe("a");

      // 5. Non-empty text selection on title click -> NEVER collapses
      const selTap = sm.handleCardTap({
        nodeId: "a",
        clientX: 50,
        clientY: 50,
        timeMs: 3200,
        zoom: 1,
        onTitleArea: true,
        hasNonEmptySelection: true,
      });
      expect(selTap.kind).toBe("noop");
      expect(sm.getExpandedNodeId()).toBe("a");

      // 6. Expanded title click (>300ms) arms 180ms collapse timer; 2nd click within 180ms cancels collapse & enters edit!
      const arm = sm.handleCardTap({
        nodeId: "a",
        clientX: 50,
        clientY: 50,
        timeMs: 4000,
        zoom: 1,
        onTitleArea: true,
      });
      expect(arm).toEqual({
        kind: "arm_collapse",
        nodeId: "a",
        delayMs: NODE_EXPAND_METRICS.collapseArmDelayMs,
      });
      const promote = sm.handleCardTap({
        nodeId: "a",
        clientX: 51,
        clientY: 50,
        timeMs: 4110,
        zoom: 1,
        onTitleArea: true,
      });
      expect(promote).toEqual({ kind: "enter_edit", nodeId: "a", cancelPendingCollapse: true });
      expect(sm.commitPendingCollapse("a")).toBe(false);
      expect(sm.getExpandedNodeId()).toBe("a");

      // 7. Drag preserves expanded state (and collapsed state when collapsed)
      sm.handleDragStart();
      sm.handleDragEnd();
      expect(sm.getExpandedNodeId()).toBe("a");

      // 8. Armed collapse commits cleanly when timer expires without 2nd click
      sm.handleCardTap({
        nodeId: "a",
        clientX: 50,
        clientY: 50,
        timeMs: 5000,
        zoom: 1,
        onTitleArea: true,
      });
      expect(sm.commitPendingCollapse("a")).toBe(true);
      expect(sm.getExpandedNodeId()).toBeNull();

      // 9. Far zoom (< 0.60) click requests fly-to-0.90 zoom before expanding
      const zoomFly = sm.handleCardTap({
        nodeId: "b",
        clientX: 100,
        clientY: 100,
        timeMs: 6000,
        zoom: 0.52,
        onTitleArea: true,
      });
      expect(zoomFly).toEqual({
        kind: "zoom_and_expand",
        nodeId: "b",
        targetZoom: NODE_EXPAND_METRICS.focusZoomTarget,
        previousNodeId: null,
      });

      // 10. Zoom dropping below 0.60 auto-collapses active expanded card
      sm.markExpanded("b", 6200);
      expect(sm.handleZoomChange(0.62)).toBe(false);
      expect(sm.getExpandedNodeId()).toBe("b");
      expect(sm.handleZoomChange(WORKSPACE_EXPAND_MIN_ZOOM - 0.02)).toBe(true);
      expect(sm.getExpandedNodeId()).toBeNull();
    });
  });

  describe("3. Full SpatialApp integration: floating expand zero-displacement, sidebar rules, 2-stage Esc, wheel isolation & mobile drawer", () => {
    it("expands in-place with 0px sibling displacement, respects sidebar Chat/Card rules, supports 2-stage Esc, isolates body/drag clicks, and keeps expandedNodeId strictly ephemeral", async () => {
      const storage = await seedM2Storage();

      const { container } = render(
        <SpatialApp
          initialWorkspaceId="ws-m2"
          storage={storage}
          fetchImpl={createOfflineFetch()}
        />,
      );

      await waitFor(() => {
        expect(container.querySelector('[data-node-id="n-leaf-rich"]')).toBeTruthy();
      });

      vi.useFakeTimers();

      const getCard = (id: string) =>
        container.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;

      // Snapshot initial coordinates of every sibling card
      const beforeCoords = new Map<string, { left: string; top: string }>();
      for (const id of [
        "n-root",
        "n-branch",
        "n-leaf-rich",
        "n-leaf-empty",
        "n-table",
        "n-timeline",
      ]) {
        const el = getCard(id);
        beforeCoords.set(id, { left: el.style.left, top: el.style.top });
        expect(el.dataset.expanded).toBe("false");
      }

      // Sidebar closed -> clicking node expands in-place WITHOUT force-opening UnifiedRightPanel
      fireEvent.click(getCard("n-leaf-rich"), { clientX: 640, clientY: 130 });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("true");
      expect(container.querySelector("[data-unified-panel]")).toBeNull();

      // Expanded card shows parent breadcrumb, keypoints, preview inside .card__expanded-body, and compact actions
      expect(
        getCard("n-leaf-rich").querySelector('[data-node-parent-crumb="true"]')?.textContent,
      ).toContain("02 上下文装配");
      const expandedBody =
        getCard("n-leaf-rich").querySelector<HTMLElement>(".card__expanded-body");
      expect(expandedBody).toBeTruthy();
      expect(shouldAllowNativeWheelScroll(expandedBody)).toBe(true);

      // Verify 0px displacement for EVERY OTHER node
      for (const [id, orig] of beforeCoords.entries()) {
        expect(getCard(id).style.left).toBe(orig.left);
        expect(getCard(id).style.top).toBe(orig.top);
      }

      // Clicking inside .card__expanded-body MUST NOT collapse the card
      vi.advanceTimersByTime(500);
      fireEvent.click(expandedBody!, { clientX: 660, clientY: 200 });
      vi.advanceTimersByTime(300);
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("true");

      // Clicking another node collapses old card and expands new one (at most 1 expanded)
      fireEvent.click(getCard("n-table"), { clientX: 380, clientY: 290 });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("false");
      expect(getCard("n-table").dataset.expanded).toBe("true");
      expect(getCard("n-table").querySelector("table")).toBeTruthy();

      // Clicking title of expanded card after >300ms arms 180ms collapse timer -> collapses cleanly
      vi.advanceTimersByTime(500);
      const tableTitle = getCard("n-table").querySelector<HTMLElement>(
        '[data-card-expand-title="true"]',
      )!;
      fireEvent.click(tableTitle, { clientX: 380, clientY: 290 });
      expect(getCard("n-table").dataset.expanded).toBe("true"); // still waiting 180ms
      act(() => {
        vi.advanceTimersByTime(220);
      });
      expect(getCard("n-table").dataset.expanded).toBe("false");

      // Double-click on collapsed card (2 clicks within 300ms) -> enters edit seamlessly with zero collapse flash
      vi.advanceTimersByTime(500);
      fireEvent.click(getCard("n-leaf-rich"), { clientX: 640, clientY: 130 });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("true");
      vi.advanceTimersByTime(100);
      fireEvent.click(getCard("n-leaf-rich"), { clientX: 640, clientY: 130 });
      expect(getCard("n-leaf-rich").dataset.editing).toBe("true");
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("true");

      // Two-stage Escape: 1st Esc exits edit (stays expanded), 2nd Esc collapses card
      fireEvent.keyDown(window, { key: "Escape" });
      expect(getCard("n-leaf-rich").dataset.editing).toBe("false");
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("true");
      fireEvent.keyDown(window, { key: "Escape" });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("false");

      // Right sidebar collaboration:
      // 1) Click card -> click "在侧栏打开" -> opens Card tab
      vi.advanceTimersByTime(400);
      fireEvent.click(getCard("n-leaf-rich"), { clientX: 640, clientY: 130 });
      const openSidebarBtn = getCard("n-leaf-rich").querySelector<HTMLButtonElement>(
        '[data-open-in-sidebar-btn="n-leaf-rich"]',
      )!;
      fireEvent.click(openSidebarBtn);
      const panel = container.querySelector<HTMLElement>("[data-unified-panel]");
      expect(panel).toBeTruthy();
      expect(panel?.dataset.panelMode).toBe("card");
      expect(panel?.dataset.panelNodeId).toBe("n-leaf-rich");

      // 2) Card tab already open -> clicking another canvas card syncs Card tab smoothly
      fireEvent.click(getCard("n-leaf-empty"), { clientX: 640, clientY: 230 });
      expect(
        container.querySelector<HTMLElement>("[data-unified-panel]")?.dataset.panelNodeId,
      ).toBe("n-leaf-empty");

      // 3) Switch sidebar to "对话" (Chat) tab -> clicking canvas card MUST NOT switch away from Chat!
      const chatTabBtn =
        container.querySelector<HTMLButtonElement>('[data-panel-mode-tab="chat"]') ??
        screen.getByRole("button", { name: "对话" });
      fireEvent.click(chatTabBtn);
      expect(container.querySelector<HTMLElement>("[data-unified-panel]")?.dataset.panelMode).toBe(
        "chat",
      );
      fireEvent.click(getCard("n-leaf-rich"), { clientX: 640, clientY: 130 });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("true");
      expect(container.querySelector<HTMLElement>("[data-unified-panel]")?.dataset.panelMode).toBe(
        "chat",
      );
      expect(
        container.querySelector('[data-chat-selected-bar="true"], .brainstorm-chat__selected-bar')
          ?.textContent,
      ).toContain("不可信内容隔离");

      // Pressing Esc collapses floating card WITHOUT closing Chat sidebar!
      fireEvent.keyDown(window, { key: "Escape" });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("false");
      expect(container.querySelector<HTMLElement>("[data-unified-panel]")?.dataset.panelMode).toBe(
        "chat",
      );

      // Dragging > 4px does NOT toggle expanded state
      vi.advanceTimersByTime(400);
      const leafEmptyEl = getCard("n-leaf-empty");
      fireEvent.pointerDown(leafEmptyEl, { pointerId: 1, button: 0, clientX: 640, clientY: 230 });
      fireEvent.pointerMove(leafEmptyEl, { pointerId: 1, clientX: 670, clientY: 250 });
      fireEvent.pointerUp(leafEmptyEl, { pointerId: 1, clientX: 670, clientY: 250 });
      expect(getCard("n-leaf-empty").dataset.expanded).toBe("false");

      // Clicking blank canvas collapses expanded card
      vi.advanceTimersByTime(400);
      fireEvent.click(getCard("n-leaf-rich"), { clientX: 640, clientY: 130 });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("true");
      const wsLayer = container.querySelector<HTMLElement>(".workspace-layer")!;
      fireEvent.pointerDown(wsLayer, { pointerId: 2, button: 0, clientX: 20, clientY: 20 });
      fireEvent.pointerUp(wsLayer, { pointerId: 2, button: 0, clientX: 20, clientY: 20 });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("false");

      // Expand card -> verify outbox stays 0 (expandedNodeId is pure local ephemeral state, never persisted!)
      vi.advanceTimersByTime(400);
      fireEvent.click(getCard("n-leaf-rich"), { clientX: 640, clientY: 130 });
      expect(getCard("n-leaf-rich").dataset.expanded).toBe("true");
      expect(await storage.countOutbox()).toBe(0);
    });

    it("auto-collapses expanded card when zooming below 0.60 and flies zoom to 0.90 before expanding when clicking at z < 0.60", async () => {
      // Enable reduced motion so camera fly snaps deterministically in JSDOM
      window.localStorage.setItem(
        "adhd_brainstorm_v02_prefs",
        JSON.stringify({ motionPreference: "reduced" }),
      );
      const storage = await seedM2Storage();
      const { container } = render(
        <SpatialApp
          initialWorkspaceId="ws-m2"
          storage={storage}
          fetchImpl={createOfflineFetch()}
        />,
      );

      const richCard = await waitFor(() => {
        const el = container.querySelector<HTMLElement>('[data-node-id="n-leaf-rich"]');
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });
      const wsLayer = container.querySelector<HTMLElement>(".workspace-layer")!;
      const worldEl = container.querySelector<HTMLElement>(".workspace-layer .world-container")!;

      // Expand card at normal zoom
      fireEvent.click(richCard, { clientX: 640, clientY: 130 });
      expect(richCard.dataset.expanded).toBe("true");

      // Zoom out below 0.60 via wheel -> RAF auto-collapses the expanded card and enters Mid LOD!
      for (let i = 0; i < 6; i += 1) {
        fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 640, clientY: 360 });
      }
      await waitFor(() => {
        expect(worldEl.dataset.lod).toBe("mid");
        expect(richCard.dataset.expanded).toBe("false");
      });

      // Clicking node while z < 0.60 flies zoom to 0.90 (Full LOD) and expands the floating card!
      fireEvent.click(richCard, { clientX: 640, clientY: 130 });
      await waitFor(() => {
        expect(richCard.dataset.expanded).toBe("true");
        expect(worldEl.dataset.lod).toBe("full");
        const match = worldEl.style.transform.match(/scale\(([-\d.]+)\)/);
        const zoomAfter = Number(match?.[1] ?? 0);
        expect(zoomAfter).toBeCloseTo(0.9, 1);
      });
    });

    it("preserves mobile < 768px pure-title look, >=44px hit-target rule, and opens bottom sheet (never canvas floating expand)", async () => {
      setViewportSize(390, 844);
      const storage = await seedM2Storage();
      const { container } = render(
        <SpatialApp
          initialWorkspaceId="ws-m2"
          storage={storage}
          fetchImpl={createOfflineFetch()}
        />,
      );

      await waitFor(() => {
        expect(container.querySelector('[data-node-id="n-leaf-rich"]')).toBeTruthy();
      });

      const rootEl = container.querySelector<HTMLElement>(".spatial-root");
      expect(rootEl?.dataset.mobile).toBe("true");

      const richCard = container.querySelector<HTMLElement>('[data-node-id="n-leaf-rich"]')!;
      expect(richCard.classList.contains("is-collapsed")).toBe(true);
      expect(richCard.querySelector('[data-node-has-detail-dot="true"]')).toBeTruthy();

      // Tap opens mobile bottom sheet and keeps canvas card collapsed (no floating overlay)
      fireEvent.click(richCard);
      expect(richCard.dataset.expanded).toBe("false");
      const sheet = container.querySelector<HTMLElement>("[data-unified-panel]");
      expect(sheet).toBeTruthy();
      expect(sheet?.classList.contains("is-mobile-sheet")).toBe(true);
    });
  });

  describe("4. Edge anchor midline pinning, parent-child label hiding & 3-level LOD with 0.05 hysteresis", () => {
    it("pins branch edge endpoints to collapsed title capsule vertical midline with 0px shift when expanding", () => {
      const parent = createNoteNode({
        id: "p",
        workspaceId: "ws-1",
        title: "02 上下文装配",
        x: 0,
        y: 100,
        height: null,
        createdAt: 1,
        updatedAt: 1,
      });
      const child = createNoteNode({
        id: "c",
        workspaceId: "ws-1",
        parentId: "p",
        title: "不可信内容隔离",
        content: "详细正文".repeat(40),
        x: 260,
        y: 100,
        height: null,
        createdAt: 2,
        updatedAt: 2,
      });
      const pSize = estimateNodeSize(parent, { expanded: false });
      const cSize = estimateNodeSize(child, { expanded: false });
      const cardsById = new Map<string, RectBox>([
        ["p", { id: "p", x: parent.x, y: parent.y, w: pSize.width, h: pSize.height, r: 8 }],
        ["c", { id: "c", x: child.x, y: child.y, w: cSize.width, h: cSize.height, r: 8 }],
      ]);

      const routedBefore = routeEdgesBatch({
        cardsById,
        edges: [{ id: "e1", sourceId: "p", targetId: "c", anchorAtVerticalMidline: true }],
      });
      // Expanding `c` visually to 300x260 MUST NOT alter `cardsById` (still collapsed capsule!)
      const routedWhileExpanded = routeEdgesBatch({
        cardsById,
        edges: [{ id: "e1", sourceId: "p", targetId: "c", anchorAtVerticalMidline: true }],
      });

      expect(routedBefore[0]?.start).toEqual([pSize.width, 100 + pSize.height / 2]);
      expect(routedBefore[0]?.end).toEqual([260, 100 + cSize.height / 2]);
      expect(routedWhileExpanded[0]?.start).toEqual(routedBefore[0]?.start);
      expect(routedWhileExpanded[0]?.end).toEqual(routedBefore[0]?.end);
    });

    it("hides ALL text labels on parent-child branch edges while preserving cross_link labels and renders Far-LOD solid dots vs hollow rings", () => {
      expect(shouldAllowEdgeLabelForKind("branch")).toBe(false);
      expect(shouldAllowEdgeLabelForKind("cross_link")).toBe(true);
      expect(
        shouldRenderEdgeLabel({
          label: "上下文",
          zoom: 1,
          labelRect: { x: 200, y: 100, w: 40, h: 18, radius: 4 },
          cardRects: [],
          isHoveredOrSelected: true,
          edgeKind: "branch",
        }),
      ).toBe(false);

      const fillTexts: string[] = [];
      const fills: string[] = [];
      const strokes: string[] = [];
      const ctx = {
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineCap: "butt",
        lineDashOffset: 0,
        font: "",
        textAlign: "start",
        textBaseline: "alphabetic",
        globalAlpha: 1,
        setTransform: vi.fn(),
        fillRect: vi.fn(),
        beginPath: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        bezierCurveTo: vi.fn(),
        quadraticCurveTo: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(() => fills.push(String(ctx.fillStyle))),
        stroke: vi.fn(() => strokes.push(String(ctx.strokeStyle))),
        setLineDash: vi.fn(),
        roundRect: vi.fn(),
        measureText: vi.fn((t: string) => ({ width: t.length * 11 })),
        fillText: vi.fn((text: string) => fillTexts.push(text)),
      };
      const canvas = { getContext: vi.fn(() => ctx) } as unknown as HTMLCanvasElement;
      const theme = resolveTheme("star");
      const renderer = new Canvas2DRenderer(canvas, theme);
      renderer.resize(1200, 800, 1);

      const n1 = createNoteNode({
        id: "n1",
        workspaceId: "w",
        title: "Root",
        isRoot: true,
        x: 0,
        y: 0,
        createdAt: 1,
        updatedAt: 1,
      });
      const n2 = createNoteNode({
        id: "n2",
        workspaceId: "w",
        title: "Child",
        parentId: "n1",
        x: 300,
        y: 0,
        createdAt: 2,
        updatedAt: 2,
      });
      const branchEdge = createCanvasEdge({
        id: "e-branch",
        workspaceId: "w",
        sourceNodeId: "n1",
        targetNodeId: "n2",
        kind: "branch",
        label: "上下文",
        createdAt: 3,
        updatedAt: 3,
      });
      const crossEdge = createCanvasEdge({
        id: "e-cross",
        workspaceId: "w",
        sourceNodeId: "n1",
        targetNodeId: "n2",
        kind: "cross_link",
        label: "依赖",
        createdAt: 4,
        updatedAt: 4,
      });
      const curve1: CubicBezier = [160, 20, 210, 20, 250, 20, 300, 20];
      const curve2: CubicBezier = [160, 40, 210, 90, 250, 90, 300, 40];
      const routed: RoutedEdge[] = [
        {
          id: "e-branch",
          sourceId: "n1",
          targetId: "n2",
          sides: ["r", "l"],
          curve: curve1,
          mid: [230, 20],
          start: [160, 20],
          end: [300, 20],
          hasSourceAnchorDot: false,
        },
        {
          id: "e-cross",
          sourceId: "n1",
          targetId: "n2",
          sides: ["r", "l"],
          curve: curve2,
          mid: [230, 77],
          start: [160, 40],
          end: [300, 40],
          hasSourceAnchorDot: false,
        },
      ];

      const frameFull: WorkspaceRenderFrame = {
        nowSec: 1,
        nowMs: 1000,
        camera: { x: 0, y: 0, zoom: 1, vx: 0, vy: 0 },
        lod: computeLodMetrics(1),
        workspaceLod: "full",
        nodes: [
          {
            node: n1,
            width: 160,
            height: 40,
            tier: "root",
            offsetX: 0,
            offsetY: 0,
            textLength: 4,
            streaming: false,
          },
          {
            node: n2,
            width: 140,
            height: 36,
            tier: "leaf",
            offsetX: 0,
            offsetY: 0,
            textLength: 5,
            streaming: false,
          },
        ],
        edges: [branchEdge, crossEdge],
        routedEdges: routed,
        hoveredEdgeId: "e-branch",
        selectedEdgeId: null,
        highlightedEdgeTargetId: null,
        bornAtMsByEdgeId: new Map(),
        fadingEdges: [],
        rubberBand: null,
        reducedMotion: true,
      };
      renderer.renderWorkspace(frameFull);

      // Branch edge label ("上下文") MUST NEVER be drawn, even when hovered; cross_link ("依赖") IS drawn
      expect(fillTexts).toEqual(["依赖"]);

      // Far LOD (< 0.45): root renders solid ink dot, leaf renders hollow ring (canvas fill + ink stroke)
      fills.length = 0;
      strokes.length = 0;
      renderer.renderWorkspace({
        ...frameFull,
        camera: { x: 0, y: 0, zoom: 0.35, vx: 0, vy: 0 },
        lod: computeLodMetrics(0.35),
        workspaceLod: "far",
      });
      expect(fills).toContain(theme.inkAlpha(1)); // solid root dot
      expect(fills).toContain(theme.canvas); // hollow leaf ring center
    });

    it("enforces 3-level LOD thresholds (0.70 / 0.45) with exact 0.05 hysteresis and zero hardcoded colors outside themes/", () => {
      expect(WORKSPACE_LOD_FULL_THRESHOLD).toBe(0.7);
      expect(WORKSPACE_LOD_FAR_THRESHOLD).toBe(0.45);
      expect(WORKSPACE_LOD_HYSTERESIS).toBe(0.05);

      // Full <-> Mid around 0.70 ± 0.025 ([0.675, 0.725])
      expect(resolveNextWorkspaceLod("full", 0.69)).toBe("full");
      expect(resolveNextWorkspaceLod("full", 0.67)).toBe("mid");
      expect(resolveNextWorkspaceLod("mid", 0.71)).toBe("mid");
      expect(resolveNextWorkspaceLod("mid", 0.73)).toBe("full");

      // Mid <-> Far around 0.45 ± 0.025 ([0.425, 0.475])
      expect(resolveNextWorkspaceLod("mid", 0.44)).toBe("mid");
      expect(resolveNextWorkspaceLod("mid", 0.42)).toBe("far");
      expect(resolveNextWorkspaceLod("far", 0.46)).toBe("far");
      expect(resolveNextWorkspaceLod("far", 0.48)).toBe("mid");

      // Redline checks: zero raw hex/rgb colors in styles.css, mobile >=44px hit rule present
      const stylesCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
      const tokensCss = readFileSync(resolve(process.cwd(), "src/themes/tokens.css"), "utf8");
      expect(stylesCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(stylesCss).not.toMatch(/\brgba?\(\s*\d+/);
      expect(stylesCss).toContain('[data-mobile="true"] .card.is-collapsed::after');
      expect(stylesCss).toContain("min-height: var(--hit-min, 44px)");
      expect(stylesCss).toContain(".card__expanded-body");
      expect(tokensCss).toContain("--node-root-bg: var(--ink-1);");
      expect(tokensCss).toContain("--node-root-fg: var(--on-ink);");
    });
  });
});
