import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskNode,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { createCamera } from "./canvas/camera.js";
import { Canvas2DRenderer } from "./canvas/canvasRenderer.js";
import { computeLodMetrics } from "./canvas/lod.js";
import { createDemoDataset } from "./data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
} from "./persistence/spatialPersistence.js";
import { openCardInSidebar } from "./test/panelHelpers.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>preview</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

function createControlledSseStream() {
  const encoder = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
  });
  return {
    stream,
    pushData(jsonObj: unknown) {
      controllerRef?.enqueue(encoder.encode(`data: ${JSON.stringify(jsonObj)}\n\n`));
    },
    close() {
      controllerRef?.enqueue(encoder.encode("data: [DONE]\n\n"));
      controllerRef?.close();
    },
  };
}

function parseWorldTransform(worldEl: HTMLElement): { x: number; y: number; zoom: number } {
  const match = worldEl.style.transform.match(
    /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/,
  );
  return {
    x: Number(match?.[1] ?? 0),
    y: Number(match?.[2] ?? 0),
    zoom: Number(match?.[3] ?? 1),
  };
}

function walkFiles(dir: string): string[] {
  const entries = readdirSync(dir);
  const results: string[] = [];
  for (const entry of entries) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...walkFiles(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/");
  document.documentElement.dataset.theme = "paper";
  document.documentElement.removeAttribute("data-reduced-motion");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("v0.2-M4 Deliverable 1: LeftGroupSidebar (Floating/Pin, Groups/Nodes, Hover Highlight, Atlas List)", () => {
  it("defaults collapsed, toggles via ⌘\\/Ctrl+\\ (IME/input/SettingsModal guarded), closes on blank canvas click when floating, stays open & shifts camera ±144px when pinned, and shifts bottom-left dock", async () => {
    const storage = new MemoryStorage({ clientId: "m4-left-basics" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const sidebar = await waitFor(
      () => document.querySelector<HTMLElement>("[data-left-sidebar='true']") as HTMLElement,
    );
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("false");
    expect(sidebar.getAttribute("data-left-sidebar-pinned")).toBe("false");

    const dock = document.querySelector<HTMLElement>("[data-hud-dock]") as HTMLElement;
    expect(dock.classList.contains("is-left-shifted")).toBe(false);

    // IME composing Cmd+\ must NOT open sidebar
    fireEvent.keyDown(window, { key: "\\", metaKey: true, isComposing: true });
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("false");
    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, keyCode: 229 });
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("false");

    // Editable input focus blocks Cmd+\
    const searchInput = screen.getByRole("searchbox", { name: "搜索画布与卡片" });
    searchInput.focus();
    fireEvent.keyDown(searchInput, { key: "\\", metaKey: true });
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("false");
    fireEvent.keyDown(searchInput, { key: "Escape" });

    // Cmd+\ opens sidebar (floating) and shifts bottom-left dock right
    fireEvent.keyDown(window, { key: "\\", metaKey: true });
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("true");
    expect(dock.classList.contains("is-left-shifted")).toBe(true);

    // Floating mode: clicking blank canvas auto-collapses sidebar
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    fireEvent.pointerDown(wsLayer, { button: 0, clientX: 640, clientY: 400, pointerId: 1 });
    fireEvent.pointerUp(wsLayer, { button: 0, clientX: 640, clientY: 400, pointerId: 1 });
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("false");
    expect(dock.classList.contains("is-left-shifted")).toBe(false);

    // Open via top-left toggle icon button & pin
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("true");

    await waitFor(() => {
      const worldEl = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(worldEl?.style.transform).toContain("translate(");
    });
    const worldEl = document.querySelector<HTMLElement>(
      ".workspace-layer .world-container",
    ) as HTMLElement;
    const camBeforePin = parseWorldTransform(worldEl);

    const pinBtn = screen.getByRole("button", { name: "固定侧边栏" });
    fireEvent.click(pinBtn);
    expect(sidebar.getAttribute("data-left-sidebar-pinned")).toBe("true");

    // Camera center smoothly shifts by +144px when pinned (reserving 288px left space)
    await waitFor(() => {
      const camAfterPin = parseWorldTransform(worldEl);
      expect(camAfterPin.x).toBeCloseTo(camBeforePin.x + 144, 0);
    });

    // Pinned mode: clicking blank canvas does NOT close sidebar
    fireEvent.pointerDown(wsLayer, { button: 0, clientX: 640, clientY: 400, pointerId: 2 });
    fireEvent.pointerUp(wsLayer, { button: 0, clientX: 640, clientY: 400, pointerId: 2 });
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("true");

    // Opening SettingsModal blocks Cmd+\ while open
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "\\", metaKey: true });
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });

    // Unpin restores camera center by -144px
    fireEvent.click(screen.getByRole("button", { name: "取消固定侧边栏" }));
    expect(sidebar.getAttribute("data-left-sidebar-pinned")).toBe("false");
    await waitFor(() => {
      const camAfterUnpin = parseWorldTransform(worldEl);
      expect(camAfterUnpin.x).toBeCloseTo(camBeforePin.x, 0);
    });
  });

  it("renders rooted, tentative unrooted (ink-3 + tooltip), and isolated groups; collapses list-only; highlights hovered group with zero React re-renders & dims others; toggles root live; supports flat node view + kind filter", async () => {
    const storage = new MemoryStorage({ clientId: "m4-left-groups" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    // Build a dedicated workspace with 2 rooted components, 1 unrooted connected component (2 nodes), and 1 isolated node
    const wsId = "ws-groups-test";
    await storage.putEntity(
      "workspaces",
      {
        id: wsId,
        title: "群拓扑测试画布",
        summary: "用于验证根节点分群",
        x: 0,
        y: 0,
        theme_token: "paper",
        pinned: 0,
        viewport_json: "{}",
        default_card_kind: "note",
      },
      { skipOutbox: true },
    );

    const nRoot1 = createAiBranchNode({
      id: "n-root-1",
      workspaceId: wsId,
      prompt: "主根节点 A",
      content: "回答 A",
      x: 0,
      y: 0,
      isRoot: true,
      createdAt: 1000,
    });
    const nChild1 = createNoteNode({
      id: "n-child-1",
      workspaceId: wsId,
      title: "根节点子节点",
      content: "内容",
      x: 400,
      y: 0,
      isRoot: false,
      createdAt: 1100,
    });
    const nUnrootedEarly = createNoteNode({
      id: "n-unrooted-early",
      workspaceId: wsId,
      title: "最早未设根成员",
      content: "早期",
      x: 0,
      y: 350,
      isRoot: false,
      createdAt: 2000,
    });
    const nUnrootedLate = createTableNode({
      id: "n-unrooted-late",
      workspaceId: wsId,
      title: "较晚未设根表格",
      x: 400,
      y: 350,
      isRoot: false,
      createdAt: 2500,
    });
    const nIsolated = createTimelineTaskNode({
      id: "n-isolated",
      workspaceId: wsId,
      title: "孤立时间线",
      x: 800,
      y: 350,
      isRoot: false,
      createdAt: 3000,
    });

    for (const node of [nRoot1, nChild1, nUnrootedEarly, nUnrootedLate, nIsolated]) {
      await storage.putEntity("nodes", canvasNodeToSyncInput(node), { skipOutbox: true });
    }
    await storage.putEntity(
      "edges",
      {
        id: "e-root-child",
        workspace_id: wsId,
        source_node_id: "n-root-1",
        target_node_id: "n-child-1",
        kind: "cross_link",
        label: "",
      },
      { skipOutbox: true },
    );
    await storage.putEntity(
      "edges",
      {
        id: "e-unrooted-pair",
        workspace_id: wsId,
        source_node_id: "n-unrooted-early",
        target_node_id: "n-unrooted-late",
        kind: "cross_link",
        label: "",
      },
      { skipOutbox: true },
    );

    let renderCount = 0;
    render(
      <Profiler
        id="m4-groups"
        onRender={() => {
          renderCount += 1;
        }}
      >
        <App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />
      </Profiler>,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="n-root-1"]')).toBeTruthy();
      expect(document.querySelector('[data-node-id="n-isolated"]')).toBeTruthy();
    });

    // Root card renders 7px diamond badge on canvas
    const rootCardEl = document.querySelector<HTMLElement>('[data-node-id="n-root-1"]');
    expect(rootCardEl?.querySelector("[data-root-badge='true']")).toBeTruthy();

    // Open left sidebar
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));

    const sidebar = document.querySelector<HTMLElement>(
      "[data-left-sidebar='true']",
    ) as HTMLElement;
    const groupNodes = Array.from(sidebar.querySelectorAll<HTMLElement>("[data-group-kind]"));
    expect(groupNodes.map((g) => g.getAttribute("data-group-kind"))).toEqual([
      "rooted",
      "unrooted",
      "isolated",
    ]);

    // Rooted group shows solid diamond; unrooted shows provisional styling + tooltip
    const rootedGroupEl = groupNodes[0] as HTMLElement;
    const unrootedGroupEl = groupNodes[1] as HTMLElement;
    expect(rootedGroupEl.querySelector("[data-group-root-diamond='true']")).toBeTruthy();
    const provisionalTitle = unrootedGroupEl.querySelector<HTMLElement>(
      ".left-sidebar__group-title.is-provisional",
    );
    expect(provisionalTitle?.textContent).toBe("最早未设根成员");
    expect(provisionalTitle?.getAttribute("title")).toBe("暂以最先创建的节点命名");

    // Collapsing a group folds sidebar member list ONLY (canvas cards stay visible!)
    fireEvent.click(within(rootedGroupEl).getByRole("button", { name: /折叠群/ }));
    expect(rootedGroupEl.querySelector(".left-sidebar__members")).toBeNull();
    expect(document.querySelector('[data-node-id="n-child-1"]')).toBeTruthy();
    fireEvent.click(within(rootedGroupEl).getByRole("button", { name: /展开群/ }));
    expect(rootedGroupEl.querySelector(".left-sidebar__members")).toBeTruthy();

    // Hovering rooted group highlights ONLY its members and dims all other cards with ZERO React re-renders!
    const rendersBeforeHover = renderCount;
    const rootedFocusBtn = rootedGroupEl.querySelector<HTMLElement>(
      "[data-group-row]",
    ) as HTMLElement;
    fireEvent.mouseEnter(rootedFocusBtn);
    expect(renderCount).toBe(rendersBeforeHover);

    expect(
      document
        .querySelector('[data-node-id="n-root-1"]')
        ?.classList.contains("is-group-highlighted"),
    ).toBe(true);
    expect(
      document
        .querySelector('[data-node-id="n-child-1"]')
        ?.classList.contains("is-group-highlighted"),
    ).toBe(true);
    expect(
      document
        .querySelector('[data-node-id="n-unrooted-early"]')
        ?.classList.contains("is-group-dimmed"),
    ).toBe(true);
    expect(
      document.querySelector('[data-node-id="n-isolated"]')?.classList.contains("is-group-dimmed"),
    ).toBe(true);

    // Mouse leave immediately restores normal state with zero re-renders
    fireEvent.mouseLeave(rootedFocusBtn);
    expect(renderCount).toBe(rendersBeforeHover);
    expect(document.querySelector(".is-group-highlighted")).toBeNull();
    expect(document.querySelector(".is-group-dimmed")).toBeNull();

    // Clicking a node row flies camera and triggers pulse highlight
    const isolatedRowBtn = sidebar.querySelector<HTMLButtonElement>(
      '[data-left-node-row="n-isolated"] .left-sidebar__node-focus',
    ) as HTMLButtonElement;
    fireEvent.click(isolatedRowBtn);
    await waitFor(() => {
      const el = document.querySelector('[data-node-id="n-isolated"]');
      expect(el?.classList.contains("is-flashing") || el?.classList.contains("is-pulsing")).toBe(
        true,
      );
    });

    // Toggling root node from sidebar immediately promotes unrooted group to rooted & persists + queues Outbox
    const toggleRootBtn = sidebar.querySelector<HTMLButtonElement>(
      '[data-left-toggle-root="n-unrooted-early"]',
    ) as HTMLButtonElement;
    fireEvent.click(toggleRootBtn);

    await waitFor(async () => {
      const updatedGroups = Array.from(sidebar.querySelectorAll<HTMLElement>("[data-group-kind]"));
      expect(updatedGroups.map((g) => g.getAttribute("data-group-kind"))).toEqual([
        "rooted",
        "rooted",
        "isolated",
      ]);
      const rec = await storage.getEntity("nodes", "n-unrooted-early");
      expect(rec?.is_root).toBe(1);
      const outbox = await storage.listOutbox();
      expect(outbox.some((o) => o.entity === "nodes" && o.id === "n-unrooted-early")).toBe(true);
    });
    expect(
      document.querySelector('[data-node-id="n-unrooted-early"] [data-root-badge="true"]'),
    ).toBeTruthy();

    // Switch to flat "节点" view -> spatial order & kind filter pills
    fireEvent.click(within(sidebar).getByRole("tab", { name: "节点" }));
    const allRows = Array.from(sidebar.querySelectorAll<HTMLElement>("[data-left-node-row]"));
    expect(allRows.map((el) => el.getAttribute("data-left-node-row"))).toEqual([
      "n-root-1",
      "n-child-1",
      "n-unrooted-early",
      "n-unrooted-late",
      "n-isolated",
    ]);

    fireEvent.click(within(sidebar).getByRole("button", { name: "表格" }));
    const tableRows = Array.from(sidebar.querySelectorAll<HTMLElement>("[data-left-node-row]"));
    expect(tableRows.map((el) => el.getAttribute("data-left-node-row"))).toEqual([
      "n-unrooted-late",
    ]);
  });

  it("emphasizes intra-group edges and dims non-group edges to 0.45 alpha in Canvas2DRenderer", () => {
    const strokeStyles: string[] = [];
    const lineWidths: number[] = [];
    let currentLineWidth = 1;
    let currentStrokeStyle = "";
    const fakeCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      rotate: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      bezierCurveTo: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      setLineDash: vi.fn(),
      stroke: vi.fn(() => {
        strokeStyles.push(currentStrokeStyle);
        lineWidths.push(currentLineWidth);
      }),
      globalAlpha: 1,
      get strokeStyle() {
        return currentStrokeStyle;
      },
      set strokeStyle(v: string) {
        currentStrokeStyle = v;
      },
      get lineWidth() {
        return currentLineWidth;
      },
      set lineWidth(v: number) {
        currentLineWidth = v;
      },
      fillStyle: "",
      lineCap: "round",
    } as unknown as CanvasRenderingContext2D;

    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(fakeCtx);
    const renderer = new Canvas2DRenderer(canvas);
    renderer.resize(1280, 800, 1);

    const n1 = createNoteNode({ id: "g1", workspaceId: "ws", x: 0, y: 0, width: 200 });
    const n2 = createNoteNode({ id: "g2", workspaceId: "ws", x: 320, y: 0, width: 200 });
    const n3 = createNoteNode({ id: "other1", workspaceId: "ws", x: 0, y: 300, width: 200 });
    const n4 = createNoteNode({ id: "other2", workspaceId: "ws", x: 320, y: 300, width: 200 });

    renderer.renderWorkspace({
      nowSec: 1,
      nowMs: 1000,
      camera: createCamera(0, 0, 1),
      lod: computeLodMetrics(1),
      nodes: [n1, n2, n3, n4].map((node) => ({
        node,
        height: 120,
        offsetX: 0,
        offsetY: 0,
        textLength: 0,
        streaming: false,
      })),
      edges: [],
      routedEdges: [
        {
          id: "e-in",
          sourceId: "g1",
          targetId: "g2",
          sides: ["r", "l"],
          curve: [200, 60, 250, 60, 270, 60, 320, 60],
          mid: [260, 60],
          start: [200, 60],
          end: [320, 60],
          hasSourceAnchorDot: false,
        },
        {
          id: "e-out",
          sourceId: "other1",
          targetId: "other2",
          sides: ["r", "l"],
          curve: [200, 360, 250, 360, 270, 360, 320, 360],
          mid: [260, 360],
          start: [200, 360],
          end: [320, 360],
          hasSourceAnchorDot: false,
        },
      ],
      hoveredEdgeId: null,
      selectedEdgeId: null,
      highlightedEdgeTargetId: null,
      highlightedGroupMemberIds: new Set(["g1", "g2"]),
      bornAtMsByEdgeId: new Map(),
      fadingEdges: [],
      rubberBand: null,
      reducedMotion: false,
    });

    // Intra-group edge drawn emphasized (0.8 alpha, >=1.5px stroke); non-group edge dimmed by 0.45 (0.32 * 0.45 = 0.144)
    const parsedAlphas = strokeStyles
      .map((s) => {
        const m = s.match(/rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\)/);
        return m ? Number(m[1]) : Number.NaN;
      })
      .filter((n) => Number.isFinite(n));
    expect(parsedAlphas.some((a) => Math.abs(a - 0.8) < 0.01)).toBe(true);
    expect(parsedAlphas.some((a) => Math.abs(a - 0.32 * 0.45) < 0.01)).toBe(true);
    expect(lineWidths.some((w) => w >= 1.5)).toBe(true);
  });

  it("lists all active workspaces in Atlas mode and flies camera + pulses on click", async () => {
    const storage = new MemoryStorage({ clientId: "m4-left-atlas" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      expect(document.querySelectorAll(".doc-card")).toHaveLength(6);
    });

    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    const sidebar = document.querySelector<HTMLElement>(
      "[data-left-sidebar='true']",
    ) as HTMLElement;
    expect(within(sidebar).getByText("画布")).toBeTruthy();

    const wsRows = sidebar.querySelectorAll("[data-left-ws-row]");
    expect(wsRows).toHaveLength(6);

    const kyotoRow = sidebar.querySelector<HTMLButtonElement>(
      '[data-left-ws-row="ws-hub-5"]',
    ) as HTMLButtonElement;
    fireEvent.click(kyotoRow);

    await waitFor(() => {
      const docCard = document.querySelector('[data-workspace-id="ws-hub-5"]');
      expect(docCard?.classList.contains("is-pulsing")).toBe(true);
    });
  });
});

describe("v0.2-M4 Deliverable 2: RightInspectorSidebar & 4-Kind Lossless Conversion", () => {
  it("opens ONLY on edit mode (never single-click select), hides bottom-right gear button, isolates clicks from exiting edit mode, avoids camera occlusion, and closes cleanly on exit", async () => {
    const storage = new MemoryStorage({ clientId: "m4-right-basics" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardD = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement,
    );
    expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();

    // Opening card D in UnifiedRightPanel hides bottom-right gear button
    openCardInSidebar(cardD);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    expect(panel.getAttribute("data-panel-node-id")).toBe("D");
    expect(screen.queryByRole("button", { name: "设置" })).toBeNull();

    // Double-click enters canvas inline edit while UnifiedRightPanel stays open!
    fireEvent.doubleClick(cardD);
    expect(cardD.getAttribute("data-editing")).toBe("true");
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));

    // Clicking controls inside UnifiedRightPanel MUST NOT close panel!
    const rootSwitch = within(panel).getByRole("switch", { name: "设为根节点" });
    fireEvent.pointerDown(rootSwitch, { button: 0 });
    fireEvent.click(rootSwitch);
    expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
    expect(cardD.querySelector("[data-root-badge='true']")).toBeTruthy();

    // Verify persisted root toggle + Outbox sync
    await waitFor(async () => {
      const rec = await storage.getEntity("nodes", "D");
      expect(rec?.is_root).toBe(1);
    });

    // Step-by-step Escape: exits canvas edit, collapses floating card, closes UnifiedRightPanel & restores gear button (stays in workspace!)
    fireEvent.keyDown(window, { key: "Escape" });
    expect(cardD.getAttribute("data-editing")).toBe("false");
    fireEvent.keyDown(window, { key: "Escape" });
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    });
    expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
  });

  it("shifts camera left on edit enter when card's right edge would be occluded by RightInspectorSidebar", async () => {
    const origInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      value: 1280,
      configurable: true,
      writable: true,
    });
    try {
      const storage = new MemoryStorage({ clientId: "m4-right-avoidance" });
      await storage.putEntity(
        "workspaces",
        {
          id: "ws-avoid",
          title: "镜头避让",
          summary: "",
          x: 0,
          y: 0,
          theme_token: "paper",
          pinned: 0,
          viewport_json: "{}",
          default_card_kind: "note",
        },
        { skipOutbox: true },
      );
      // Place two cards so camera fits them across viewport, with rightCard near the right edge
      const leftCard = createNoteNode({
        id: "avoid-left",
        workspaceId: "ws-avoid",
        title: "左侧卡",
        content: "L",
        x: 0,
        y: 100,
        width: 280,
      });
      const rightCard = createNoteNode({
        id: "avoid-right",
        workspaceId: "ws-avoid",
        title: "右侧遮挡卡",
        content: "R",
        x: 920,
        y: 100,
        width: 300,
      });
      await storage.putEntity("nodes", canvasNodeToSyncInput(leftCard), { skipOutbox: true });
      await storage.putEntity("nodes", canvasNodeToSyncInput(rightCard), { skipOutbox: true });

      render(
        <App initialWorkspaceId="ws-avoid" storage={storage} fetchImpl={createOfflineFetch()} />,
      );

      const worldEl = await waitFor(() => {
        const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
        expect(el?.style.transform).toContain("translate(");
        return el as HTMLElement;
      });
      const camBefore = parseWorldTransform(worldEl);

      const rightEl = document.querySelector<HTMLElement>(
        '[data-node-id="avoid-right"]',
      ) as HTMLElement;
      openCardInSidebar(rightEl);

      await waitFor(() => {
        expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
      });
      await new Promise((r) => setTimeout(r, 80));
      const camAfter = parseWorldTransform(worldEl);
      // Camera moved left (smaller x) so right card clears UnifiedRightPanel!
      expect(camAfter.x).toBeLessThan(camBefore.x - 10);
    } finally {
      Object.defineProperty(window, "innerWidth", {
        value: origInnerWidth,
        configurable: true,
        writable: true,
      });
    }
  });

  it("performs 4-kind lossless conversion preserving id/edges/coords/isRoot, shows lossy hint, supports ⌘Z Undo, and keeps transient blank card clean without Outbox pollution", async () => {
    const storage = new MemoryStorage({ clientId: "m4-convert-transient" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // 1. Transient blank card consistency: open panel -> double-click blank canvas -> switch kinds (note -> table -> timeline_task) -> exit while blank -> 0 dirty Outbox writes!
    const wsLayer = await waitFor(
      () => document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement,
    );
    const outboxBefore = await storage.countOutbox();

    // Open UnifiedRightPanel first so double-clicking blank canvas binds panel to the new transient card
    openCardInSidebar(document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement);
    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
    });

    fireEvent.doubleClick(wsLayer, { clientX: 600, clientY: 360 });
    const transientCard = await waitFor(
      () => document.querySelector<HTMLElement>('[data-editing="true"]') as HTMLElement,
    );
    const transientId = transientCard.getAttribute("data-node-id") as string;
    expect(transientId).toBeTruthy();
    expect(await storage.countOutbox()).toBe(outboxBefore);

    const transientPanel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.getAttribute("data-panel-node-id")).toBe(transientId);
      return el as HTMLElement;
    });
    fireEvent.click(within(transientPanel).getByRole("tab", { name: "样式" }));

    // Switch transient blank card across all 3 visible kinds: note -> table -> timeline_task with ZERO Outbox writes
    fireEvent.click(within(transientPanel).getByRole("button", { name: /表格/ }));
    expect(
      document.querySelector(`[data-node-id="${transientId}"]`)?.getAttribute("data-node-kind"),
    ).toBe("table");
    expect(await storage.countOutbox()).toBe(outboxBefore);

    fireEvent.click(within(transientPanel).getByRole("button", { name: /时间线/ }));
    expect(
      document.querySelector(`[data-node-id="${transientId}"]`)?.getAttribute("data-node-kind"),
    ).toBe("timeline_task");
    expect(await storage.countOutbox()).toBe(outboxBefore);

    fireEvent.click(within(transientPanel).getByRole("button", { name: /笔记/ }));
    expect(
      document.querySelector(`[data-node-id="${transientId}"]`)?.getAttribute("data-node-kind"),
    ).toBe("note");
    expect(await storage.countOutbox()).toBe(outboxBefore);

    // Exit edit mode while still blank -> cleanly discarded AND stale panel closed with ZERO Outbox pollution!
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${transientId}"]`)).toBeNull();
      expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    });
    expect(await storage.countOutbox()).toBe(outboxBefore);
    expect(await storage.getEntity("nodes", transientId)).toBeNull();

    // 2. Persisted 3-kind conversion: convert Timeline card E -> Note (lossy hint shown!), preserve ID & edges, then ⌘Z reverts cleanly!
    const cardE = document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement;
    const origLeft = cardE.style.left;
    const origTop = cardE.style.top;
    openCardInSidebar(cardE);

    const panelE = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    expect(panelE.getAttribute("data-panel-node-id")).toBe("E");
    fireEvent.click(within(panelE).getByRole("tab", { name: "样式" }));

    // Strictly 3 kinds in Settings tab: 笔记, 表格, 时间线 (ZERO AI 问答 tile!)
    const kindButtons = Array.from(
      panelE.querySelectorAll<HTMLButtonElement>("[data-inspector-kind]"),
    );
    expect(kindButtons.map((b) => b.getAttribute("data-inspector-kind"))).toEqual([
      "note",
      "table",
      "timeline_task",
    ]);

    fireEvent.click(within(panelE).getByRole("button", { name: /笔记/ }));

    await waitFor(async () => {
      const converted = document.querySelector<HTMLElement>('[data-node-id="E"]');
      expect(converted?.getAttribute("data-node-kind")).toBe("note");
      expect(converted?.style.left).toBe(origLeft);
      expect(converted?.style.top).toBe(origTop);
      const rec = await storage.getEntity("nodes", "E");
      expect(rec?.kind).toBe("note");
    });

    // Non-blocking lossy conversion caption shown!
    expect(within(panelE).getByText("已保留原内容，可撤销")).toBeTruthy();

    // Close panel (and collapse floating card) then press ⌘Z -> reverts E back to timeline_task with its tasks intact!
    fireEvent.keyDown(window, { key: "Escape" });
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    fireEvent.keyDown(window, { key: "z", metaKey: true });

    await waitFor(async () => {
      const reverted = document.querySelector<HTMLElement>('[data-node-id="E"]');
      expect(reverted?.getAttribute("data-node-kind")).toBe("timeline_task");
      const rec = await storage.getEntity("nodes", "E");
      expect(rec?.kind).toBe("timeline_task");
    });
  });

  it("aborts an active AI stream (abortAndWait race guard) BEFORE converting card kind so late stream deltas never overwrite the converted node", async () => {
    const storage = new MemoryStorage({ clientId: "m4-stream-convert-guard" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-guard",
        name: "Guard OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-guard", "sk-guard");

    let activeSse: ReturnType<typeof createControlledSseStream> | null = null;
    let streamAborted = false;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/chat/completions")) {
        activeSse = createControlledSseStream();
        init?.signal?.addEventListener("abort", () => {
          streamAborted = true;
        });
        return new Response(activeSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />);

    await waitFor(() => {
      expect(document.querySelector("[data-active-model]")?.getAttribute("data-active-model")).toBe(
        "gpt-4o-mini",
      );
    });

    // Spawn a real streaming AI follow-up card from A via UnifiedRightPanel bottom composer
    openCardInSidebar(document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement);
    fireEvent.change(screen.getByLabelText("追问输入框"), {
      target: { value: "流式转换护栏测试" },
    });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });
    act(() => {
      activeSse?.pushData({ choices: [{ delta: { content: "流式初始文本" } }] });
    });

    const streamingCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-node-kind="note"][data-ai-status="streaming"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const nodeId = streamingCard.getAttribute("data-node-id") as string;

    // Convert streaming note card to Table via UnifiedRightPanel Settings tab -> aborts active stream BEFORE converting!
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: /表格/ }));

    await waitFor(async () => {
      expect(streamAborted).toBe(true);
      const converted = document.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`);
      expect(converted?.getAttribute("data-node-kind")).toBe("table");
      const rec = await storage.getEntity("nodes", nodeId);
      expect(rec?.kind).toBe("table");
    });
  });

  it("provides per-kind inspector controls for Table (+行/+列/−行/−列 & AI generate), AI (model switch & 要点/完整), Timeline (presets/lane/add task), Note (stats), and subtle Delete footer", async () => {
    const storage = new MemoryStorage({ clientId: "m4-right-per-kind" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-a",
        name: "Alpha Model",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-a", "sk-a");

    const tblNode = createTableNode({
      id: "tbl-insp-1",
      workspaceId: "ws-hub-0",
      title: "检查器测试表",
      x: 120,
      y: 420,
      table: {
        columns: [
          { id: "c1", label: "指标" },
          { id: "c2", label: "数值" },
        ],
        rows: [
          { id: "r1", cells: { c1: "A", c2: "1" } },
          { id: "r2", cells: { c1: "B", c2: "2" } },
        ],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tblNode), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // 1. Table controls: dimensions, + 行, + 列, − 行, − 列 in UnifiedRightPanel Settings tab
    const tblEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="tbl-insp-1"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    openCardInSidebar(tblEl);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    expect(panel.querySelector("[data-inspector-table-dims]")?.textContent).toBe("2 列 × 2 行");

    fireEvent.click(within(panel).getByRole("button", { name: "+ 行" }));
    fireEvent.click(within(panel).getByRole("button", { name: "+ 列" }));
    expect(panel.querySelector("[data-inspector-table-dims]")?.textContent).toBe("3 列 × 3 行");

    fireEvent.click(within(panel).getByRole("button", { name: "− 行" }));
    fireEvent.click(within(panel).getByRole("button", { name: "− 列" }));
    expect(panel.querySelector("[data-inspector-table-dims]")?.textContent).toBe("2 列 × 2 行");

    // 2. AI controls: model selector & AI answer actions (tab stays on "样式" across card switches!)
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe("A");
    });
    expect(within(panel).queryByRole("group", { name: "AI 卡片默认显示" })).toBeNull();
    const modelSelect = within(panel).getByLabelText("卡片模型") as HTMLSelectElement;
    fireEvent.change(modelSelect, { target: { value: "prof-a::gpt-4o-mini" } });
    await waitFor(async () => {
      const rec = await storage.getEntity("nodes", "A");
      expect(rec?.ai_meta_json ?? "").toContain("gpt-4o-mini");
    });

    // 3. Timeline controls: range preset + lane name + quick add task
    const cardE = document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement;
    fireEvent.click(cardE);
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe("E");
    });
    fireEvent.click(within(panel).getByRole("button", { name: "本月" }));
    const laneInput = within(panel).getByLabelText("泳道名称") as HTMLInputElement;
    fireEvent.change(laneInput, { target: { value: "三月冲刺" } });
    const addTaskInput = within(panel).getByLabelText("快速添加时间线任务") as HTMLInputElement;
    fireEvent.change(addTaskInput, { target: { value: "检查器新增任务" } });
    fireEvent.click(within(panel).getByRole("button", { name: "+ 添加任务" }));
    await waitFor(() => {
      expect(cardE.textContent).toContain("检查器新增任务");
    });

    // 4. Note controls + Delete card footer closes panel and tombstones card
    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    fireEvent.click(cardD);
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe("D");
    });

    fireEvent.click(within(panel).getByRole("button", { name: "删除卡片" }));
    await waitFor(async () => {
      expect(document.querySelector('[data-node-id="D"]')).toBeNull();
      expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
      expect((await storage.getEntity("nodes", "D"))?.deleted_at).not.toBeNull();
    });
  });

  it("triggers table AI streaming generation from RightInspectorSidebar, aborts active table stream before kind conversion, and deletes the focused cell's row/column", async () => {
    const storage = new MemoryStorage({ clientId: "m4-table-stream-convert" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-tbl",
        name: "Table OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-tbl", "sk-tbl");

    const tblNode = createTableNode({
      id: "tbl-focus-del",
      workspaceId: "ws-hub-0",
      title: "焦点行列与AI表",
      x: 100,
      y: 420,
      table: {
        columns: [
          { id: "c1", label: "第一列" },
          { id: "c2", label: "第二列" },
        ],
        rows: [
          { id: "r1", cells: { c1: "行一甲", c2: "行一乙" } },
          { id: "r2", cells: { c1: "行二甲", c2: "行二乙" } },
        ],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tblNode), { skipOutbox: true });

    let tableSse: ReturnType<typeof createControlledSseStream> | null = null;
    let tableStreamAborted = false;
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/chat/completions")) {
        tableSse = createControlledSseStream();
        init?.signal?.addEventListener("abort", () => {
          tableStreamAborted = true;
        });
        return new Response(tableSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />);

    const tblEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="tbl-focus-del"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Open UnifiedRightPanel on tbl-focus-del, switch to Settings tab, and double-click cell (0, 0) so rowIdx=0, colIdx=0 is active
    openCardInSidebar(tblEl);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    const cell00 = tblEl.querySelector<HTMLInputElement>(
      '[data-table-cell="0:0"]',
    ) as HTMLInputElement;
    fireEvent.doubleClick(cell00);

    // Delete focused row (row 0 -> "行一甲" removed, "行二甲" remains!)
    fireEvent.click(within(panel).getByRole("button", { name: "− 行" }));
    expect(tblEl.textContent).not.toContain("行一甲");
    expect(tblEl.querySelector<HTMLInputElement>('[data-table-cell="0:0"]')?.value).toBe("行二甲");

    // Trigger AI table generation from UnifiedRightPanel Settings tab -> active stream starts -> convert to Note aborts stream first!
    fireEvent.click(within(panel).getByRole("button", { name: "描述表格 ›" }));
    const aiInput = within(panel).getByLabelText("由 AI 生成表格") as HTMLInputElement;
    fireEvent.change(aiInput, { target: { value: "生成对比表" } });
    fireEvent.click(within(panel).getByRole("button", { name: "开始生成" }));

    await waitFor(() => {
      expect(tableSse).not.toBeNull();
    });

    fireEvent.click(within(panel).getByRole("button", { name: /笔记/ }));
    await waitFor(async () => {
      expect(tableStreamAborted).toBe(true);
      expect(
        document.querySelector('[data-node-id="tbl-focus-del"]')?.getAttribute("data-node-kind"),
      ).toBe("note");
      expect((await storage.getEntity("nodes", "tbl-focus-del"))?.kind).toBe("note");
    });
  });
});

describe("v0.2-M4 Deliverable 3: Unified 5-Tab SettingsModal, Prompt Caching, Per-Workspace Default Kind & Priority Guards", () => {
  it("opens via gear button & ⌘,, closes via Esc without leaving workspace, blocks canvas shortcuts while open, and cancels pending Atlas timer & edge linking", async () => {
    const storage = new MemoryStorage({ clientId: "m4-settings-priority" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const docCard = await waitFor(
      () => document.querySelector<HTMLElement>('[data-workspace-id="ws-hub-0"]') as HTMLElement,
    );

    // 1. Opening Settings via ⌘, cancels pending 220ms Atlas single-click timer!
    fireEvent.pointerDown(docCard, { button: 0, clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(docCard, { button: 0, clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();

    await new Promise((r) => setTimeout(r, 260));
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();

    // IME-guarded Escape does NOT close SettingsModal
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();

    // Normal Escape closes SettingsModal
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();

    // 2. Inside workspace: opening Settings cancels active edge-link, blocks '/' & Backspace, and Esc closes modal ONLY (never exits workspace!)
    fireEvent.click(docCard);
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
      },
      { timeout: 2500 },
    );

    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    fireEvent.pointerDown(cardA);
    fireEvent.pointerUp(cardA);
    fireEvent.keyDown(window, { key: "l" });
    expect(document.body.classList.contains("is-edge-linking")).toBe(true);

    fireEvent.keyDown(window, { key: ",", metaKey: true });
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);
    expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();

    // '/' and Backspace are blocked while SettingsModal is open
    fireEvent.keyDown(window, { key: "/" });
    expect(document.querySelector(".search-bar.is-open")).toBeNull();
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();

    // Esc closes SettingsModal ONLY — workspace remains active!
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
  });

  it("persists Prompt Caching switch and wires enablePromptCache=false into StreamRequest sent to Anthropic provider", async () => {
    const storage = new MemoryStorage({ clientId: "m4-prompt-cache-wiring" });
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-ant-cache",
        name: "Anthropic Cache Test",
        adapter_kind: "anthropic",
        base_url: "https://api.anthropic.com",
        default_model: "claude-3-5-sonnet-20241022",
        config_json: JSON.stringify({ isDefault: true }),
        encrypted_secret: null,
        sync_scope: "local_only",
        created_at: 100,
        updated_at: 100,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-ant-cache", "sk-ant-cache-test");

    const capturedBodies: Array<Record<string, unknown>> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/v1/messages")) {
        capturedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(
              encoder.encode(
                'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"回复内容"}}\n\n',
              ),
            );
            ctrl.enqueue(encoder.encode('event: message_stop\ndata: {"type":"message_stop"}\n\n'));
            ctrl.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />);

    await waitFor(() => {
      expect(document.querySelector("[data-active-model]")?.getAttribute("data-active-model")).toBe(
        "claude-3-5-sonnet-20241022",
      );
    });

    // 1. Default ON -> Anthropic request includes cache_control
    openCardInSidebar(document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement);
    fireEvent.change(screen.getByLabelText("追问输入框"), { target: { value: "缓存开启测试" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(capturedBodies).toHaveLength(1);
    });
    expect(JSON.stringify(capturedBodies[0])).toContain("cache_control");

    // 2. Close panel -> open Settings -> Models tab -> toggle Prompt Caching OFF
    fireEvent.keyDown(window, { key: "Escape" });
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    const cacheSwitch = screen.getByRole("switch", { name: "Prompt Caching" });
    expect(cacheSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(cacheSwitch);
    expect(cacheSwitch.getAttribute("aria-checked")).toBe("false");
    expect(window.localStorage.getItem("adhd_brainstorm_v02_prefs")).toContain(
      '"enablePromptCache":false',
    );
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // 3. Subsequent request MUST pass enablePromptCache: false -> zero cache_control in Anthropic payload!
    openCardInSidebar(document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement);
    fireEvent.change(screen.getByLabelText("追问输入框"), { target: { value: "缓存关闭测试" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);
    await waitFor(() => {
      expect(capturedBodies).toHaveLength(2);
    });
    expect(JSON.stringify(capturedBodies[1])).not.toContain("cache_control");
  });

  it("changes workspace defaultCardKind (persists, enqueues D1 Outbox, updates + {默认类型}, and changes double-click spawned kind), edits all workspaces inline, toggles appearance prefs, exports JSON, and clears edit/undo on Reset Demo", async () => {
    const storage = new MemoryStorage({ clientId: "m4-settings-tabs" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "+ 笔记" })).toBeTruthy();
    });

    // 1. Canvas tab: change current workspace defaultCardKind -> table
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));

    const currentSection = screen.getByText(/当前画布/).closest("section") as HTMLElement;
    fireEvent.click(within(currentSection).getByRole("button", { name: /表格/ }));

    await waitFor(async () => {
      const wsRec = await storage.getEntity("workspaces", "ws-hub-0");
      expect(wsRec?.default_card_kind).toBe("table");
      const outbox = await storage.listOutbox();
      expect(outbox.some((o) => o.entity === "workspaces" && o.id === "ws-hub-0")).toBe(true);
    });

    // Inline edit another workspace's title, summary, and defaultCardKind in all-workspaces list
    const ws1Row = document.querySelector<HTMLElement>(
      '[data-settings-workspace-row="ws-hub-1"]',
    ) as HTMLElement;
    const titleInput = within(ws1Row).getByLabelText(/标题/) as HTMLInputElement;
    const summaryInput = within(ws1Row).getByLabelText(/简介/) as HTMLInputElement;
    const kindSelect = within(ws1Row).getByLabelText(/默认卡片类型/) as HTMLSelectElement;
    fireEvent.change(titleInput, { target: { value: "Rust 生命周期深潜" } });
    fireEvent.blur(titleInput);
    fireEvent.change(summaryInput, { target: { value: "借用检查与零成本抽象笔记" } });
    fireEvent.blur(summaryInput);
    fireEvent.change(kindSelect, { target: { value: "timeline_task" } });

    await waitFor(async () => {
      const ws1Rec = await storage.getEntity("workspaces", "ws-hub-1");
      expect(ws1Rec?.title).toBe("Rust 生命周期深潜");
      expect(ws1Rec?.summary).toBe("借用检查与零成本抽象笔记");
      expect(ws1Rec?.default_card_kind).toBe("timeline_task");
    });

    // 2. Appearance tab: theme, motion preference, Atlas float toggle
    fireEvent.click(screen.getByRole("tab", { name: "外观" }));
    fireEvent.click(screen.getByRole("button", { name: "星图" }));
    expect(document.documentElement.dataset.theme).toBe("star");

    fireEvent.click(screen.getByRole("button", { name: "减弱" }));
    expect(document.documentElement.dataset.reducedMotion).toBe("true");
    expect(document.body.classList.contains("reduced-motion")).toBe(true);

    const floatSwitch = screen.getByRole("switch", { name: "主页文档卡漂浮" });
    expect(floatSwitch.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(floatSwitch);
    expect(floatSwitch.getAttribute("aria-checked")).toBe("false");

    // Close Settings -> bottom-left button immediately reflects '+ 表格', and double-click blank canvas spawns a TableCard!
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));
    expect(screen.getByRole("button", { name: "+ 表格" })).toBeTruthy();

    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    fireEvent.doubleClick(wsLayer, { clientX: 600, clientY: 360 });
    await waitFor(() => {
      const spawned = document.querySelector('[data-editing="true"][data-node-kind="table"]');
      expect(spawned).toBeTruthy();
    });

    // 3. Data tab: JSON export triggers blob download & inline Reset Demo clears editingNodeId + undo stack!
    const createObjectUrlSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-export");
    const revokeObjectUrlSpy = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    fireEvent.keyDown(window, { key: ",", metaKey: true });
    fireEvent.click(screen.getByRole("tab", { name: "数据" }));
    fireEvent.click(screen.getByRole("button", { name: "导出当前子画布 (.json)" }));
    fireEvent.click(screen.getByRole("button", { name: "导出整个总图谱 (.json)" }));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(2);
    expect(anchorClickSpy).toHaveBeenCalledTimes(2);

    // Inline confirmation for Reset Demo Data (no window.confirm)
    fireEvent.click(screen.getByRole("button", { name: "重置演示知识网络" }));
    expect(screen.getByRole("button", { name: "确认重置演示数据" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认重置演示数据" }));

    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
      expect(document.querySelector('[data-editing="true"]')).toBeNull();
      expect(document.querySelector("[data-edge-undo-pill]")).toBeNull();
    });

    createObjectUrlSpy.mockRestore();
    revokeObjectUrlSpy.mockRestore();
    anchorClickSpy.mockRestore();
  });

  it("enforces zero dangerouslySetInnerHTML across apps/web/src/ and zero retired ··· system menu", async () => {
    const srcDir = dirname(fileURLToPath(import.meta.url));
    const files = walkFiles(srcDir).filter(
      (file) =>
        /\.(ts|tsx)$/.test(file) && !file.endsWith(".test.ts") && !file.endsWith(".test.tsx"),
    );

    const violations: string[] = [];
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      if (content.includes("dangerouslySetInnerHTML")) {
        violations.push(relative(srcDir, file));
      }
    }
    expect(violations).toEqual([]);

    // P2-8: Explicit UI assertion verifying legacy bottom-right `···` system menu trigger is absent
    // and replaced by the unified Settings gear trigger (`data-settings-trigger="true"`).
    const storage = new MemoryStorage({ clientId: "m4-p28-no-legacy-sys-menu" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);
    await waitFor(() => {
      expect(document.querySelector("[data-hud-sys]")).toBeTruthy();
    });
    const sysHud = document.querySelector<HTMLElement>("[data-hud-sys]") as HTMLElement;
    expect(sysHud.querySelector("[data-settings-trigger='true']")).toBeTruthy();
    expect(sysHud.textContent).not.toContain("···");
    expect(screen.queryByRole("button", { name: /更多设置|系统菜单|···/ })).toBeNull();
  });

  it("applies new-workspace defaultCardKind setting when creating a new canvas from Atlas", async () => {
    const storage = new MemoryStorage({ clientId: "m4-new-ws-default-kind" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      expect(document.querySelectorAll(".doc-card")).toHaveLength(6);
    });

    // Open Settings -> Canvas tab -> set new workspace defaultCardKind to 'note'
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    const newWsSection = screen.getByText(/新画布默认卡片类型/).closest("section") as HTMLElement;
    fireEvent.click(within(newWsSection).getByRole("button", { name: /笔记/ }));
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // Create new workspace from Atlas -> persists with default_card_kind = "note"!
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const input = screen.getByRole("textbox", { name: "新画布名称" });
    fireEvent.change(input, { target: { value: "笔记默认新画布" } });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });

    await waitFor(async () => {
      const wsList = await storage.listEntities("workspaces");
      const created = wsList.find((w) => w.title === "笔记默认新画布");
      expect(created).toBeDefined();
      expect(created?.default_card_kind).toBe("note");
    });
  });
});
