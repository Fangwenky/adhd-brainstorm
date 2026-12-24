import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AUTO_LAYOUT_COLUMN_GAP_PX,
  AUTO_LAYOUT_CONSERVATIVE_HEIGHTS,
  AUTO_LAYOUT_MIN_GAP_PX,
  BRAINSTORM_SYSTEM_PROMPT,
  CARD_WIDTH_BOUNDS,
  createNoteNode,
  createTableNode,
  createTimelineTaskNode,
  DEFAULT_CARD_WIDTHS,
  estimateNodeSize,
  MAX_CREATED_PER_TURN,
  MAX_OPS_PER_TURN,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { shouldAllowNativeWheelScroll } from "./canvas/gestures.js";
import { NoteCard } from "./components/NoteCard.js";
import { TableCard } from "./components/TableCard.js";
import { TimelineTaskCard } from "./components/TimelineTaskCard.js";
import { buildDemoBrainstormScript } from "./stream/demoBrainstormEngine.js";
import { openCardInSidebar } from "./test/panelHelpers.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new TypeError("offline");
  }) as unknown as typeof fetch;
}

function parseWorldTransform(el: HTMLElement): { x: number; y: number; zoom: number } {
  const raw = el.style.transform;
  const match = raw.match(/translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/);
  if (!match) {
    throw new Error(`Unexpected world transform: "${raw}"`);
  }
  return {
    x: Number.parseFloat(match[1] ?? "0"),
    y: Number.parseFloat(match[2] ?? "0"),
    zoom: Number.parseFloat(match[3] ?? "1"),
  };
}

describe("ADHD-Brainstorm v0.6.1 — Wheel-to-Zoom, Compact Cards, Title-Only Mid LOD & Multi-Level Branching", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.removeProperty("--font-scale");
  });

  it("[Deliverable 1] plain wheel (ctrlKey: false) zooms centered on cursor on both Workspace and Atlas, ctrlKey pinch continues zooming, UI/editing/scrollable targets never zoom canvas, and blank left-drag pans smoothly", async () => {
    // 1. Workspace canvas plain wheel zoom + cursor anchoring + ctrl pinch + exclusion guards + blank drag pan
    const wsStorage = new MemoryStorage({ clientId: "v061-wheel-ws" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={wsStorage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.style.transform).toContain("scale(");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    expect(wsLayer).toBeTruthy();

    const beforeWheel = parseWorldTransform(worldEl);
    const cursorX = 480;
    const cursorY = 320;
    const worldCursorBeforeX = (cursorX - beforeWheel.x) / beforeWheel.zoom;
    const worldCursorBeforeY = (cursorY - beforeWheel.y) / beforeWheel.zoom;

    // Plain mouse wheel up (ctrlKey: false, metaKey: false) -> zooms in ~10.5% centered on cursor
    fireEvent.wheel(wsLayer, {
      deltaY: -100,
      ctrlKey: false,
      metaKey: false,
      clientX: cursorX,
      clientY: cursorY,
    });

    await waitFor(() => {
      expect(parseWorldTransform(worldEl).zoom).toBeGreaterThan(beforeWheel.zoom * 1.07);
    });
    const afterPlainWheel = parseWorldTransform(worldEl);
    expect(afterPlainWheel.zoom).toBeLessThan(beforeWheel.zoom * 1.15);
    const worldCursorAfterX = (cursorX - afterPlainWheel.x) / afterPlainWheel.zoom;
    const worldCursorAfterY = (cursorY - afterPlainWheel.y) / afterPlainWheel.zoom;
    expect(worldCursorAfterX).toBeCloseTo(worldCursorBeforeX, 2);
    expect(worldCursorAfterY).toBeCloseTo(worldCursorBeforeY, 2);

    // Trackpad pinch (ctrlKey: true) -> zooms out smoothly
    fireEvent.wheel(wsLayer, {
      deltaY: 16,
      ctrlKey: true,
      clientX: cursorX,
      clientY: cursorY,
    });
    await waitFor(() => {
      expect(parseWorldTransform(worldEl).zoom).toBeLessThan(afterPlainWheel.zoom);
    });
    const afterPinch = parseWorldTransform(worldEl);

    // Exclusion 1: Wheel inside right panel (对话 | 卡片) must NOT zoom canvas
    const chatBtn = screen.getByRole("button", { name: /对话/ });
    fireEvent.click(chatBtn);
    const rightPanel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".unified-panel");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.wheel(rightPanel, { deltaY: -120, ctrlKey: false, clientX: 900, clientY: 300 });
    await new Promise((r) => setTimeout(r, 40));
    expect(parseWorldTransform(worldEl).zoom).toBeCloseTo(afterPinch.zoom, 4);

    // Exclusion 2: Wheel inside left sidebar must NOT zoom canvas
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    const leftSidebar = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".left-sidebar");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.wheel(leftSidebar, { deltaY: -120, ctrlKey: false, clientX: 120, clientY: 260 });
    await new Promise((r) => setTimeout(r, 40));
    expect(parseWorldTransform(worldEl).zoom).toBeCloseTo(afterPinch.zoom, 4);

    // Close floating sidebar before testing editing card & blank drag
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));

    // Exclusion 3: Wheel inside an editing card (.card.is-editing) must NOT zoom canvas
    const noteCard = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    expect(noteCard).toBeTruthy();
    fireEvent.doubleClick(noteCard);
    await waitFor(() => {
      expect(noteCard.classList.contains("is-editing")).toBe(true);
    });
    fireEvent.wheel(noteCard, { deltaY: -120, ctrlKey: false, clientX: 300, clientY: 300 });
    await new Promise((r) => setTimeout(r, 40));
    expect(parseWorldTransform(worldEl).zoom).toBeCloseTo(afterPinch.zoom, 4);

    // Exit editing mode
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(noteCard.classList.contains("is-editing")).toBe(false);
    });

    // Left-drag on blank canvas pans smoothly without changing zoom
    const beforePan = parseWorldTransform(worldEl);
    fireEvent.pointerDown(wsLayer, {
      pointerId: 1,
      button: 0,
      pointerType: "mouse",
      clientX: 400,
      clientY: 300,
    });
    fireEvent.pointerMove(wsLayer, {
      pointerId: 1,
      button: 0,
      pointerType: "mouse",
      clientX: 520,
      clientY: 375,
    });
    fireEvent.pointerUp(wsLayer, {
      pointerId: 1,
      button: 0,
      pointerType: "mouse",
      clientX: 520,
      clientY: 375,
    });
    await waitFor(() => {
      const afterPan = parseWorldTransform(worldEl);
      expect(afterPan.x).toBeGreaterThan(beforePan.x + 100);
      expect(afterPan.y).toBeGreaterThan(beforePan.y + 50);
      expect(afterPan.zoom).toBeCloseTo(beforePan.zoom, 4);
    });

    // Settings Canvas tab documents the unified wheel-to-zoom / drag-to-pan interaction
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    const hint = document.querySelector<HTMLElement>('[data-canvas-interaction-hint="true"]');
    expect(hint?.textContent).toContain("滚轮缩放");
    expect(hint?.textContent).toContain("拖动画布平移");

    cleanup();

    // 2. Atlas canvas plain wheel zoom (ctrlKey: false)
    const atlasStorage = new MemoryStorage({ clientId: "v061-wheel-atlas" });
    render(<App storage={atlasStorage} fetchImpl={createOfflineFetch()} />);

    const atlasWorld = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".atlas-world");
      expect(el?.style.transform).toContain("scale(");
      return el as HTMLElement;
    });
    const atlasLayer = document.querySelector<HTMLElement>(".atlas-layer") as HTMLElement;
    const atlasBefore = parseWorldTransform(atlasWorld);

    fireEvent.wheel(atlasLayer, {
      deltaY: -100,
      ctrlKey: false,
      metaKey: false,
      clientX: 400,
      clientY: 300,
    });
    await waitFor(() => {
      expect(parseWorldTransform(atlasWorld).zoom).toBeGreaterThan(atlasBefore.zoom * 1.07);
    });

    // 3. Scrollable inner card container guard (.table-card__scroll / .md__code-pre)
    const card = document.createElement("article");
    card.className = "card";
    const scrollBox = document.createElement("div");
    scrollBox.className = "table-card__scroll-wrap";
    const cell = document.createElement("div");
    scrollBox.appendChild(cell);
    card.appendChild(scrollBox);
    document.body.appendChild(card);

    Object.defineProperty(scrollBox, "scrollHeight", { value: 120, configurable: true });
    Object.defineProperty(scrollBox, "clientHeight", { value: 120, configurable: true });
    expect(shouldAllowNativeWheelScroll(cell)).toBe(false);

    Object.defineProperty(scrollBox, "scrollHeight", { value: 360, configurable: true });
    Object.defineProperty(scrollBox, "clientHeight", { value: 120, configurable: true });
    expect(shouldAllowNativeWheelScroll(cell)).toBe(true);
    card.remove();
  });

  it("[Deliverable 2] uses compact 268px note width (keeping 480px tables), eliminates duplicate padding & forced min-height on cards/doc-cards, and syncs autoLayout sizing", () => {
    expect(DEFAULT_CARD_WIDTHS.note).toBe(268);
    expect(DEFAULT_CARD_WIDTHS.note).toBeGreaterThanOrEqual(CARD_WIDTH_BOUNDS.min);
    expect(DEFAULT_CARD_WIDTHS.table).toBe(480);
    // v0.8-M2 compact pure-title tree spacing & conservative heights
    expect(AUTO_LAYOUT_COLUMN_GAP_PX).toBeGreaterThanOrEqual(56);
    expect(AUTO_LAYOUT_COLUMN_GAP_PX).toBeLessThanOrEqual(64);
    expect(AUTO_LAYOUT_MIN_GAP_PX).toBeGreaterThanOrEqual(10);
    expect(AUTO_LAYOUT_MIN_GAP_PX).toBeLessThanOrEqual(14);
    expect(AUTO_LAYOUT_CONSERVATIVE_HEIGHTS.note).toBe(38);

    const compactNote = createNoteNode({
      id: "compact-n1",
      workspaceId: "ws-1",
      title: "核心目标",
      content: "精简正文",
      aiMeta: {
        providerId: "demo",
        model: "demo",
        status: "completed",
        timestampLabel: "",
        keyPoints: ["明确核心验收指标", "控制研发范围"],
      },
    });
    expect(compactNote.width).toBe(268);
    const est = estimateNodeSize(compactNote);
    expect(est.width).toBeGreaterThanOrEqual(140);
    expect(est.width).toBeLessThanOrEqual(240);
    expect(est.height).toBeGreaterThanOrEqual(34);
    expect(est.height).toBeLessThanOrEqual(62);

    const wideTable = createTableNode({
      id: "wide-t1",
      workspaceId: "ws-1",
      title: "方案对比",
    });
    expect(wideTable.width).toBe(480);

    const stylesCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    // Duplicate padding on .note__points-face eliminated
    expect(stylesCss).toMatch(/\.note__points-face\s*\{[^}]*padding:\s*0;/s);
    // Compact outer padding on .card--note .card__full
    expect(stylesCss).toMatch(/\.card--note\s+\.card__full\s*\{[^}]*padding:\s*12px\s+14px;/s);
    // Compact Atlas .doc-card uses tightened padding and compact 52px --doc-h baseline
    expect(stylesCss).toMatch(/\.doc-card\s*\{[^}]*padding:\s*10px\s+14px\s+9px;/s);
    const tokensCss = readFileSync(resolve(process.cwd(), "src/themes/tokens.css"), "utf8");
    expect(tokensCss).toContain("--doc-h: 52px;");
  });

  it("[Deliverable 3] renders pure-title capsules across Note/Table/Timeline with 3-level LOD (leaf short bar in Mid LOD) and zero old .card__mid overlay", async () => {
    const noop = vi.fn();

    // 1. Root NoteCard collapsed pill: title + ◆ diamond + 4px dot, zero .card__mid
    const rootNote = createNoteNode({
      id: "mid-note",
      workspaceId: "ws-1",
      title: "核心思路",
      content: "这是一段正文摘要",
      summary: "摘要文本",
      isRoot: true,
    });
    const noteRender = render(
      <NoteCard
        node={rootNote}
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
      />,
    );
    expect(noteRender.container.querySelector(".card__mid")).toBeNull();
    expect(noteRender.container.querySelector('[data-node-title="true"]')?.textContent).toBe(
      "核心思路",
    );
    expect(noteRender.container.querySelector('[data-root-badge="true"]')?.textContent).toBe("◆");
    noteRender.unmount();

    // 2. TableCard collapsed pill: title + dimension badge + leaf bar for Mid LOD
    const tableNode = createTableNode({
      id: "mid-table",
      workspaceId: "ws-1",
      title: "方案对比表",
    });
    const tableRender = render(
      <TableCard
        node={tableNode}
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
      />,
    );
    expect(tableRender.container.querySelector(".card__mid")).toBeNull();
    expect(tableRender.container.querySelector('[data-node-title="true"]')?.textContent).toContain(
      "方案对比表",
    );
    expect(
      tableRender.container.querySelector('[data-node-kind-badge="true"]')?.textContent,
    ).toContain("表");
    expect(tableRender.container.querySelector('[data-leaf-lod-bar="true"]')).toBeTruthy();
    tableRender.unmount();

    // 3. TimelineTaskCard collapsed pill: title + item count badge + leaf bar for Mid LOD
    const timelineNode = createTimelineTaskNode({
      id: "mid-timeline",
      workspaceId: "ws-1",
      title: "发布节奏",
    });
    const timelineRender = render(
      <TimelineTaskCard
        node={timelineNode}
        selected={false}
        expanded={false}
        nodeTier="leaf"
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onToggleTaskStatus={noop}
        onRegisterElement={noop}
      />,
    );
    expect(timelineRender.container.querySelector(".card__mid")).toBeNull();
    expect(
      timelineRender.container.querySelector('[data-node-title="true"]')?.textContent,
    ).toContain("发布节奏");
    expect(
      timelineRender.container.querySelector('[data-node-kind-badge="true"]')?.textContent,
    ).toContain("项");
    expect(timelineRender.container.querySelector('[data-leaf-lod-bar="true"]')).toBeTruthy();
    timelineRender.unmount();

    // 4. CSS guarantees v0.8-M2 3-level LOD with zero legacy .card__mid-summary/.card__skeleton-line
    const stylesCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(stylesCss).toContain(
      '[data-lod="mid"] .card.is-collapsed.card--tier-leaf .card__leaf-bar',
    );
    expect(stylesCss).toContain('.world-container[data-lod="far"]');
    expect(stylesCss).not.toContain(".card__mid-summary");
    expect(stylesCss).not.toContain(".card__skeleton-line");

    // 5. Integration: zooming out into 0.45–0.70 switches world to data-lod="mid"
    const storage = new MemoryStorage({ clientId: "v061-mid-lod-sync" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.dataset.lod).toBe("full");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 500, clientY: 360 });
    }

    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });
  });

  it("[Deliverable 4] raises single-turn circuit breakers to 16 creates / 32 ops, encodes 3-level mind-map branching in BRAINSTORM_SYSTEM_PROMPT, and emits a 3-level Demo Turn 1 tree", () => {
    expect(MAX_CREATED_PER_TURN).toBe(16);
    expect(MAX_OPS_PER_TURN).toBe(32);

    expect(BRAINSTORM_SYSTEM_PROMPT).toContain("Supported ops:");
    expect(BRAINSTORM_SYSTEM_PROMPT).toContain("树状细分优先、叶子承载补充");
    expect(BRAINSTORM_SYSTEM_PROMPT).toContain("3-4 level atomic branch tree");
    expect(BRAINSTORM_SYSTEM_PROMPT).toContain("Restraint rule");
    expect(BRAINSTORM_SYSTEM_PROMPT).toContain('"parentId":"t2"');
    expect(BRAINSTORM_SYSTEM_PROMPT).toContain('"kind":"cross_link"');

    const plan = buildDemoBrainstormScript([
      {
        role: "user",
        content:
          "<canvas_state>\n(empty)\n</canvas_state>\n\n<user_message>Agent Harness 设计</user_message>",
      },
    ]);
    expect(plan.chatText.length).toBeLessThanOrEqual(80);
    const creates = plan.ops.filter((op) => op.op === "create_node");
    const links = plan.ops.filter((op) => op.op === "connect_nodes");
    expect(creates).toHaveLength(10);
    expect(links).toHaveLength(2);
    // Verify 4-level hierarchy: t1 root -> t2/t3/t4 L1 -> t5/t6/t7/t8 L2 -> t9/t10 L3
    const l1Ids = new Set(
      creates
        .filter((op) => op.op === "create_node" && op.parentId === "t1")
        .map((op) => op.tempId),
    );
    expect(l1Ids.size).toBe(3);
    const l2Nodes = creates.filter(
      (op) =>
        op.op === "create_node" &&
        op.parentId !== undefined &&
        op.parentId !== null &&
        l1Ids.has(op.parentId),
    );
    expect(l2Nodes).toHaveLength(4);
    const l2Ids = new Set(l2Nodes.map((op) => (op.op === "create_node" ? op.tempId : undefined)));
    const l3Nodes = creates.filter(
      (op) =>
        op.op === "create_node" &&
        op.parentId !== undefined &&
        op.parentId !== null &&
        l2Ids.has(op.parentId),
    );
    expect(l3Nodes).toHaveLength(2);
  });

  it("[R2 P0-1] organizing workspace layout while in data-lod='mid' uses Full-LOD heights so returning to data-lod='full' has zero overlap", async () => {
    const storage = new MemoryStorage({ clientId: "v061-r2-p0-1-organize-mid" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.dataset.lod).toBe("full");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;

    // Simulate collapsed pure-title card dimensions (180x36) at Full LOD
    const cards = Array.from(document.querySelectorAll<HTMLElement>(".workspace-layer .card"));
    expect(cards.length).toBeGreaterThanOrEqual(3);
    for (const card of cards) {
      Object.defineProperty(card, "offsetWidth", { configurable: true, get: () => 180 });
      Object.defineProperty(card, "offsetHeight", {
        configurable: true,
        get: () => (worldEl.dataset.lod === "mid" ? 12 : 36),
      });
    }

    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });
    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: -100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("full");
    });

    // Zoom out into data-lod="mid" (0.45–0.70)
    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });

    // Open chat panel and trigger 「一键整理布局」 while still in data-lod="mid"
    fireEvent.click(screen.getByRole("button", { name: /对话/ }));
    const moreBtn = await waitFor(() => screen.getByRole("button", { name: "侧栏更多操作" }));
    fireEvent.click(moreBtn);
    const organizeBtn = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-chat-organize-layout="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(organizeBtn);

    // Zoom back in to data-lod="full"
    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: -100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("full");
    });

    // Assert zero overlap across ALL active cards using the measured Full-LOD collapsed size (180x36)
    const afterNodes = await storage.listEntities("nodes");
    const activeNodes = afterNodes.filter(
      (n) => n.workspace_id === "ws-hub-0" && n.deleted_at === null,
    );
    expect(activeNodes.length).toBeGreaterThanOrEqual(3);
    const rects = activeNodes.map((n) => ({ id: n.id, x: n.x, y: n.y, w: 180, h: 36 }));

    for (let i = 0; i < rects.length; i += 1) {
      const a = rects[i];
      if (!a) continue;
      for (let j = i + 1; j < rects.length; j += 1) {
        const b = rects[j];
        if (!b) continue;
        const overlapX = a.x < b.x + b.w && a.x + a.w > b.x;
        const overlapY = a.y < b.y + b.h && a.y + a.h > b.y;
        expect(
          overlapX && overlapY,
          `Cards ${a.id} (${a.x},${a.y},${a.w}x${a.h}) and ${b.id} (${b.x},${b.y},${b.w}x${b.h}) overlap at Full LOD`,
        ).toBe(false);
      }
    }
  });

  it("[R2 P1-1 & P1-2] creating cards in data-lod='mid' uses Full-LOD heights for zero overlap on zoom-in, and steady-state RAF performs zero offsetHeight reads", async () => {
    const storage = new MemoryStorage({ clientId: "v061-r2-p1-1-create-mid" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.dataset.lod).toBe("full");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;

    let offsetHeightReads = 0;
    const initialCards = Array.from(
      document.querySelectorAll<HTMLElement>(".workspace-layer .card"),
    );
    for (const card of initialCards) {
      Object.defineProperty(card, "offsetHeight", {
        configurable: true,
        get: () => {
          offsetHeightReads += 1;
          return worldEl.dataset.lod === "mid" ? 56 : 320;
        },
      });
    }

    // Cycle mid -> full -> mid so `fullLodCardHeightsRef` captures real 320px Full-LOD heights
    // while `cardHeightsRef` is subsequently updated to 56px in Mid LOD.
    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });
    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: -100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("full");
    });
    for (let i = 0; i < 5; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });

    // Wait a moment for steady-state RAF frames in Mid LOD and assert ZERO per-frame offsetHeight reads
    const readsAfterLodSettle = offsetHeightReads;
    await new Promise((r) => setTimeout(r, 80));
    expect(offsetHeightReads).toBe(readsAfterLodSettle);

    // Create a new card via the dock create button while zoomed out in Mid LOD
    const createBtn = document.querySelector<HTMLElement>("[data-dock-create-default]");
    expect(createBtn).toBeTruthy();
    fireEvent.click(createBtn as HTMLElement);

    const allNodes = await waitFor(async () => {
      const rows = (await storage.listEntities("nodes")).filter(
        (n) => n.workspace_id === "ws-hub-0" && n.deleted_at === null,
      );
      expect(rows.length).toBeGreaterThan(initialCards.length);
      return rows;
    });

    const initialIds = new Set(initialCards.map((c) => c.dataset.nodeId ?? ""));
    const createdRow = allNodes.find((n) => !initialIds.has(n.id));
    expect(createdRow).toBeDefined();
    if (!createdRow) return;
    const createdEst = estimateNodeSize(
      createNoteNode({
        id: createdRow.id,
        workspaceId: createdRow.workspace_id,
        x: createdRow.x,
        y: createdRow.y,
        width: createdRow.width,
        title: createdRow.title,
        content: createdRow.content,
      }),
    );
    const createdRect = {
      x: createdRow.x,
      y: createdRow.y,
      w: createdEst.width,
      h: createdEst.height,
    };

    // Must NOT overlap ANY pre-existing card when those cards expand back to 320px Full-LOD height!
    for (const row of allNodes) {
      if (row.id === createdRow.id) continue;
      const existingEst = estimateNodeSize(
        createNoteNode({
          id: row.id,
          workspaceId: row.workspace_id,
          x: row.x,
          y: row.y,
          width: row.width,
          title: row.title,
          content: row.content,
        }),
      );
      const existingRect = { x: row.x, y: row.y, w: existingEst.width, h: 320 };
      const overlapX =
        createdRect.x < existingRect.x + existingRect.w &&
        createdRect.x + createdRect.w > existingRect.x;
      const overlapY =
        createdRect.y < existingRect.y + existingRect.h &&
        createdRect.y + createdRect.h > existingRect.y;
      expect(overlapX && overlapY).toBe(false);
    }
  });

  it("[R2 P1-3 & P2-3] noop horizontal wheel has zero side effects (no preventDefault, no zoom) and ctrl-pinch over scrollable panel still prevents browser zoom", async () => {
    const storage = new MemoryStorage({ clientId: "v061-r2-p1-3-wheel" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.style.transform).toContain("scale(");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const before = parseWorldTransform(worldEl);

    // Zero-delta noop wheel -> defaultPrevented === false & unchanged zoom
    const noopEvent = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaX: 0,
      deltaY: 0,
      ctrlKey: false,
      metaKey: false,
      clientX: 400,
      clientY: 300,
    });
    wsLayer.dispatchEvent(noopEvent);
    expect(noopEvent.defaultPrevented).toBe(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(parseWorldTransform(worldEl).zoom).toBeCloseTo(before.zoom, 4);

    // v0.8-M1: Horizontal-dominant non-pinch trackpad swipe pans canvas 2D with unchanged zoom
    const panEvent = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaX: 60,
      deltaY: 10,
      ctrlKey: false,
      metaKey: false,
      clientX: 400,
      clientY: 300,
    });
    wsLayer.dispatchEvent(panEvent);
    expect(panEvent.defaultPrevented).toBe(true);
    await waitFor(() => {
      const afterPan = parseWorldTransform(worldEl);
      expect(afterPan.x).toBeCloseTo(before.x - 60, 1);
      expect(afterPan.y).toBeCloseTo(before.y - 10, 1);
      expect(afterPan.zoom).toBeCloseTo(before.zoom, 4);
    });

    // P2-3: Trackpad pinch (ctrlKey: true) over a scrollable/editing card inside workspace-layer
    // STILL calls preventDefault() so browser page zoom never triggers, while canvas zoom stays unchanged
    const noteCard = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    expect(noteCard).toBeTruthy();
    fireEvent.doubleClick(noteCard);
    await waitFor(() => {
      expect(noteCard.classList.contains("is-editing")).toBe(true);
    });
    const pinchEditingEvent = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -20,
      ctrlKey: true,
      clientX: 300,
      clientY: 260,
    });
    noteCard.dispatchEvent(pinchEditingEvent);
    expect(pinchEditingEvent.defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(parseWorldTransform(worldEl).zoom).toBeCloseTo(before.zoom, 4);
  });

  it("[R2 P1-4] Space long-press does not flicker panel, Space+left-drag and middle-drag starting on a card pan without clicking/selecting card, and quick Space tap toggles panel", async () => {
    const storage = new MemoryStorage({ clientId: "v061-r2-p1-4-space-pan" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.style.transform).toContain("scale(");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    expect(cardA).toBeTruthy();
    expect(cardD).toBeTruthy();

    // Select card A and open in sidebar so quick-tap Space has a selected card with right panel open for A
    openCardInSidebar(cardA);
    await waitFor(() => {
      expect(
        document
          .querySelector<HTMLElement>('[data-unified-panel="true"]')
          ?.getAttribute("data-panel-node-id"),
      ).toBe("A");
    });

    // 1. Holding Space with repeated keydown events must NOT flicker or close the right panel
    fireEvent.keyDown(window, { key: " ", code: "Space", repeat: false });
    fireEvent.keyDown(window, { key: " ", code: "Space", repeat: true });
    fireEvent.keyDown(window, { key: " ", code: "Space", repeat: true });
    expect(
      document
        .querySelector<HTMLElement>('[data-unified-panel="true"]')
        ?.getAttribute("data-panel-node-id"),
    ).toBe("A");

    // 2. Space + left-drag starting directly on card D pans the canvas without selecting/clicking card D
    const beforeSpacePan = parseWorldTransform(worldEl);
    fireEvent.pointerDown(cardD, {
      pointerId: 2,
      button: 0,
      pointerType: "mouse",
      clientX: 300,
      clientY: 260,
    });
    fireEvent.pointerMove(wsLayer, {
      pointerId: 2,
      button: 0,
      pointerType: "mouse",
      clientX: 430,
      clientY: 340,
    });
    fireEvent.pointerUp(wsLayer, {
      pointerId: 2,
      button: 0,
      pointerType: "mouse",
      clientX: 430,
      clientY: 340,
    });
    fireEvent.click(cardD);
    fireEvent.keyUp(window, { key: " ", code: "Space" });

    await waitFor(() => {
      const afterSpacePan = parseWorldTransform(worldEl);
      expect(afterSpacePan.x).toBeGreaterThan(beforeSpacePan.x + 100);
      expect(afterSpacePan.y).toBeGreaterThan(beforeSpacePan.y + 60);
    });
    // Panel stayed on card A (did NOT toggle closed on Space keyup, did NOT switch to card D!)
    expect(
      document
        .querySelector<HTMLElement>('[data-unified-panel="true"]')
        ?.getAttribute("data-panel-node-id"),
    ).toBe("A");

    // 3. Middle-click drag starting directly on card D pans the canvas without selecting/clicking card D
    const beforeMidPan = parseWorldTransform(worldEl);
    fireEvent.pointerDown(cardD, {
      pointerId: 3,
      button: 1,
      pointerType: "mouse",
      clientX: 350,
      clientY: 300,
    });
    fireEvent.pointerMove(wsLayer, {
      pointerId: 3,
      button: 1,
      pointerType: "mouse",
      clientX: 220,
      clientY: 220,
    });
    fireEvent.pointerUp(wsLayer, {
      pointerId: 3,
      button: 1,
      pointerType: "mouse",
      clientX: 220,
      clientY: 220,
    });
    fireEvent.click(cardD);
    await waitFor(() => {
      const afterMidPan = parseWorldTransform(worldEl);
      expect(afterMidPan.x).toBeLessThan(beforeMidPan.x - 100);
      expect(afterMidPan.y).toBeLessThan(beforeMidPan.y - 60);
    });
    expect(
      document
        .querySelector<HTMLElement>('[data-unified-panel="true"]')
        ?.getAttribute("data-panel-node-id"),
    ).toBe("A");

    // 4. Quick tap Space (keydown + keyup without drag) still toggles the right panel for selected card A
    fireEvent.keyDown(window, { key: " ", code: "Space", repeat: false });
    fireEvent.keyUp(window, { key: " ", code: "Space" });
    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    });

    fireEvent.keyDown(window, { key: " ", code: "Space", repeat: false });
    fireEvent.keyUp(window, { key: " ", code: "Space" });
    await waitFor(() => {
      expect(
        document
          .querySelector<HTMLElement>('[data-unified-panel="true"]')
          ?.getAttribute("data-panel-node-id"),
      ).toBe("A");
    });
  });

  it("[R2 P2-4] keeps streaming placeholder caret inline inside clamped text container", () => {
    const noop = vi.fn();
    const streamingNote = createNoteNode({
      id: "stream-note",
      workspaceId: "ws-1",
      title: "实时生成卡片",
      content: "正在逐字输出的超长文本内容".repeat(20),
      aiMeta: {
        providerId: "demo",
        model: "demo",
        status: "streaming",
        timestampLabel: "",
        keyPoints: [],
      },
    });
    const rendered = render(
      <NoteCard
        node={streamingNote}
        selected={false}
        expanded={true}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateNote={noop}
        onRegisterElement={noop}
      />,
    );
    const placeholder = rendered.container.querySelector(".note__streaming-placeholder");
    const inlineText = placeholder?.querySelector(".note__streaming-text");
    const caret = inlineText?.querySelector(".card__caret");
    expect(placeholder).toBeTruthy();
    expect(inlineText).toBeTruthy();
    expect(caret).toBeTruthy();
    rendered.unmount();
  });
});
