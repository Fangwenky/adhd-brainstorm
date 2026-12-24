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
    expect(AUTO_LAYOUT_COLUMN_GAP_PX).toBeGreaterThanOrEqual(64);
    expect(AUTO_LAYOUT_COLUMN_GAP_PX).toBeLessThanOrEqual(72);
    expect(AUTO_LAYOUT_MIN_GAP_PX).toBe(24);
    expect(AUTO_LAYOUT_CONSERVATIVE_HEIGHTS.note).toBe(140);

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
    expect(est.width).toBe(268);
    expect(est.height).toBeGreaterThanOrEqual(140);
    expect(est.height).toBeLessThan(190);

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

  it("[Deliverable 3] renders title-only Mid LOD (zero subtitle, zero skeleton bars) across Note/Table/Timeline, shrinks card frame via display swap, and syncs live Mid-LOD heights for edge routing while protecting full-LOD autoLayout heights", async () => {
    const noop = vi.fn();

    // 1. NoteCard Mid LOD: title (+ root diamond) ONLY, zero .card__mid-summary & zero .card__skeleton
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
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateNote={noop}
        onRegisterElement={noop}
      />,
    );
    const noteMid = noteRender.container.querySelector(".card__mid");
    expect(noteMid).toBeTruthy();
    expect(noteMid?.querySelector(".card__mid-title")?.textContent).toBe("核心思路");
    expect(noteMid?.querySelector(".card__root-badge")).toBeTruthy();
    expect(noteMid?.querySelector(".card__mid-summary")).toBeNull();
    expect(noteMid?.querySelector(".card__skeleton")).toBeNull();
    expect(noteMid?.querySelector(".card__skeleton-line")).toBeNull();
    noteRender.unmount();

    // 2. TableCard Mid LOD: title (+ minimal ⊞ kind glyph) ONLY, zero summary & zero skeleton bars
    const tableNode = createTableNode({
      id: "mid-table",
      workspaceId: "ws-1",
      title: "方案对比表",
    });
    const tableRender = render(
      <TableCard
        node={tableNode}
        selected={false}
        editing={false}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateTable={noop}
        onRegisterElement={noop}
      />,
    );
    const tableMid = tableRender.container.querySelector(".card__mid");
    expect(tableMid?.querySelector(".card__mid-title")?.textContent).toContain("方案对比表");
    expect(tableMid?.querySelector(".card__mid-kind")?.textContent).toBe("⊞");
    expect(tableMid?.querySelector(".card__mid-summary")).toBeNull();
    expect(tableMid?.querySelector(".card__table-skeleton")).toBeNull();
    expect(tableMid?.querySelector(".card__skeleton-line")).toBeNull();
    tableRender.unmount();

    // 3. TimelineTaskCard Mid LOD: title (+ minimal ■ kind glyph) ONLY, zero summary & zero skeleton bars
    const timelineNode = createTimelineTaskNode({
      id: "mid-timeline",
      workspaceId: "ws-1",
      title: "发布节奏",
    });
    const timelineRender = render(
      <TimelineTaskCard
        node={timelineNode}
        selected={false}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onToggleTaskStatus={noop}
        onRegisterElement={noop}
      />,
    );
    const timelineMid = timelineRender.container.querySelector(".card__mid");
    expect(timelineMid?.querySelector(".card__mid-title")?.textContent).toContain("发布节奏");
    expect(timelineMid?.querySelector(".card__mid-kind")?.textContent).toBe("■");
    expect(timelineMid?.querySelector(".card__mid-summary")).toBeNull();
    expect(timelineMid?.querySelector(".card__skeleton")).toBeNull();
    expect(timelineMid?.querySelector(".card__skeleton-line")).toBeNull();
    timelineRender.unmount();

    // 4. CSS guarantees normal-flow title-only Mid LOD with zero ghosting, quick-delete title clearance & editing exemption
    const stylesCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(stylesCss).toMatch(
      /\.card__mid\s*\{[^}]*position:\s*relative;[^}]*padding:\s*10px\s+24px\s+10px\s+14px;/s,
    );
    expect(stylesCss).toMatch(/\.note__face-title\s*\{[^}]*padding-right:\s*16px;/s);
    expect(stylesCss).toMatch(
      /\.note__streaming-placeholder\s*\{[^}]*-webkit-line-clamp:\s*6;[^}]*word-break:\s*break-word;[^}]*overflow-wrap:\s*anywhere;/s,
    );
    expect(stylesCss).toMatch(
      /\[data-lod="full"\]\s+\.card__mid,\s*\[data-lod="mid"\]\s+\.card__full\s*\{[^}]*display:\s*none;/s,
    );
    expect(stylesCss).toMatch(
      /\[data-lod="mid"\]\s+\.card\.is-editing\s+\.card__full\s*\{[^}]*display:\s*block;/s,
    );
    expect(stylesCss).not.toContain(".card__mid-summary");
    expect(stylesCss).not.toContain(".card__skeleton-line");

    // 5. Integration: zooming out via plain wheel switches world to data-lod="mid" and re-reads
    //    shrunken Mid-LOD offsetHeight immediately so edge endpoints track compact card frames
    const storage = new MemoryStorage({ clientId: "v061-mid-lod-sync" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.dataset.lod).toBe("full");
      return el as HTMLElement;
    });
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    expect(cardA).toBeTruthy();

    // Simulate real browser height shrinking from 220px (full) -> 64px (title-only mid) on data-lod flip
    let mockHeightReadCount = 0;
    Object.defineProperty(cardA, "offsetHeight", {
      configurable: true,
      get: () => {
        mockHeightReadCount += 1;
        return worldEl.dataset.lod === "mid" ? 64 : 220;
      },
    });

    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const readsBeforeZoomOut = mockHeightReadCount;
    for (let i = 0; i < 8; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 500, clientY: 360 });
    }

    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });
    // Discrete LOD crossing immediately triggered live height sync for edge routing!
    expect(mockHeightReadCount).toBeGreaterThan(readsBeforeZoomOut);
  });

  it("[Deliverable 4] raises single-turn circuit breakers to 16 creates / 32 ops, encodes 3-level mind-map branching in BRAINSTORM_SYSTEM_PROMPT, and emits a 3-level Demo Turn 1 tree", () => {
    expect(MAX_CREATED_PER_TURN).toBe(16);
    expect(MAX_OPS_PER_TURN).toBe(32);

    expect(BRAINSTORM_SYSTEM_PROMPT).toContain("Supported ops:");
    expect(BRAINSTORM_SYSTEM_PROMPT).toContain("empty-body shell nodes");
    expect(BRAINSTORM_SYSTEM_PROMPT).toContain("2-3 level structured branch tree");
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
    expect(creates).toHaveLength(8);
    expect(links).toHaveLength(2);
    // Verify 3-level hierarchy: t1 root -> t2/t3/t4 L1 -> t5/t6/t7/t8 L2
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

    // Simulate realistic Full-LOD (280px) vs title-only Mid-LOD (56px) card DOM heights.
    // Cycle mid -> full -> mid so `syncLiveCardHeightsForLod("full")` records real 280px Full-LOD
    // baselines into `fullLodCardHeightsRef` before settling in Mid LOD (`cardHeightsRef = 56px`).
    const cards = Array.from(document.querySelectorAll<HTMLElement>(".workspace-layer .card"));
    expect(cards.length).toBeGreaterThanOrEqual(3);
    for (const card of cards) {
      Object.defineProperty(card, "offsetHeight", {
        configurable: true,
        get: () => (worldEl.dataset.lod === "mid" ? 56 : 280),
      });
    }

    for (let i = 0; i < 8; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });
    for (let i = 0; i < 10; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: -100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("full");
    });

    // Zoom out into data-lod="mid" so live cardHeightsRef holds tiny 56px Mid-LOD heights
    for (let i = 0; i < 10; i += 1) {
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
    for (let i = 0; i < 10; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: -100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("full");
    });

    // Assert zero overlap across ALL active cards using Full-LOD heights (>= 280px or estimateNodeSize)
    const afterNodes = await storage.listEntities("nodes");
    const activeNodes = afterNodes.filter(
      (n) => n.workspace_id === "ws-hub-0" && n.deleted_at === null,
    );
    expect(activeNodes.length).toBeGreaterThanOrEqual(3);
    const rects = activeNodes.map((n) => {
      const fullH = Math.max(
        280,
        estimateNodeSize(
          createNoteNode({
            id: n.id,
            workspaceId: n.workspace_id,
            x: n.x,
            y: n.y,
            width: n.width,
            title: n.title,
            content: n.content,
          }),
        ).height,
      );
      return { id: n.id, x: n.x, y: n.y, w: n.width, h: fullH };
    });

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
    for (let i = 0; i < 8; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: 100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });
    for (let i = 0; i < 10; i += 1) {
      fireEvent.wheel(wsLayer, { deltaY: -100, ctrlKey: false, clientX: 500, clientY: 360 });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("full");
    });
    for (let i = 0; i < 10; i += 1) {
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
    const createdRect = {
      x: createdRow.x,
      y: createdRow.y,
      w: createdRow.width,
      h: 200,
    };

    // Must NOT overlap ANY pre-existing card when those cards expand back to 320px Full-LOD height!
    for (const row of allNodes) {
      if (row.id === createdRow.id) continue;
      const existingRect = { x: row.x, y: row.y, w: row.width, h: 320 };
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

    // Select card A so quick-tap Space has a selected card (and right panel opens for A)
    fireEvent.pointerDown(cardA, { button: 0, pointerType: "mouse", pointerId: 1 });
    fireEvent.pointerUp(cardA, { button: 0, pointerType: "mouse", pointerId: 1 });
    fireEvent.click(cardA);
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
