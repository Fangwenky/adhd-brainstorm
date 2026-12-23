import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  AUTO_LAYOUT_COLUMN_GAP_PX,
  AUTO_LAYOUT_CONSERVATIVE_HEIGHTS,
  AUTO_LAYOUT_MIN_GAP_PX,
  CARD_WIDTH_BOUNDS,
  createNoteNode,
  createTableNode,
  DEFAULT_CARD_WIDTHS,
  estimateNodeSize,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { shouldAllowNativeWheelScroll } from "./canvas/gestures.js";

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
    // Compact Atlas .doc-card has no forced tall min-height
    expect(stylesCss).toMatch(/\.doc-card\s*\{[^}]*min-height:\s*0;/s);
  });
});
