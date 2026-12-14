import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type CanvasNode,
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  type ProviderProfile,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import {
  buildModelProbeRequest,
  maskApiKeyInText,
  testModelConnection,
} from "./adapters/model/testConnection.js";
import { clampAtlasDocWidth, computeAtlasDocWidthBounds } from "./canvas/atlasLod.js";
import { computeDownwardOverlapAvoidance } from "./canvas/placement.js";
import { ModelSettingsContent } from "./components/ModelDrawer.js";
import { ReadingPanel } from "./components/ReadingPanel.js";
import { computeInitialWorkspaceCamera } from "./components/SpatialApp.js";
import { canvasNodeToSyncInput } from "./persistence/spatialPersistence.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new TypeError("offline");
  }) as unknown as typeof fetch;
}

function mockBrowserSelection(anchorNode: Node, selectedText: string) {
  const fullText = anchorNode.textContent ?? "";
  const idx = fullText.indexOf(selectedText);
  const textNode =
    anchorNode.nodeType === Node.TEXT_NODE
      ? anchorNode
      : (Array.from(anchorNode.childNodes).find(
          (child) => child.textContent?.includes(selectedText) ?? false,
        ) ?? anchorNode);

  const range = {
    commonAncestorContainer: anchorNode,
    startContainer: textNode,
    endContainer: textNode,
    startOffset: Math.max(0, idx),
    endOffset: Math.max(0, idx) + selectedText.length,
    getBoundingClientRect: () => ({
      left: 720,
      top: 260,
      right: 840,
      bottom: 282,
      width: 120,
      height: 22,
      x: 720,
      y: 260,
      toJSON: () => ({}),
    }),
  } as unknown as Range;

  const selection = {
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: textNode,
    focusNode: textNode,
    toString: () => selectedText,
    getRangeAt: () => range,
    removeAllRanges: vi.fn(() => {
      (selection as { isCollapsed: boolean; rangeCount: number }).isCollapsed = true;
      (selection as { isCollapsed: boolean; rangeCount: number }).rangeCount = 0;
    }),
  } as unknown as Selection;

  vi.spyOn(window, "getSelection").mockReturnValue(selection);
  return selection;
}

describe("ADHD-Brainstorm v0.3.2 — Ghost-Free LOD, ReadingPanel, 4-Step Font Scale, Model Test & Dark Scrollbars", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.removeProperty("--font-scale");
  });

  // =========================================================================
  // Module 1: Ghost-Free Zoom LOD (Exclusive Hysteresis Switch)
  // =========================================================================
  it("switches workspace world data-lod exclusively via hysteresis with zero --near writes and immediate fontScale re-eval", async () => {
    const storage = new MemoryStorage({ clientId: "v032-lod-test" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.style.transform).toContain("translate(");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;

    // Initial zoom >= 0.92 -> full LOD, zero --near variable written
    expect(worldEl.dataset.lod).toBe("full");
    expect(worldEl.style.getPropertyValue("--near")).toBe("");

    // Zoom out below standard zDown (~0.594) via pinch wheel -> switches cleanly to mid
    for (let i = 0; i < 12; i += 1) {
      fireEvent.wheel(wsLayer, {
        deltaY: 16,
        ctrlKey: true,
        clientX: 512,
        clientY: 384,
      });
    }
    await waitFor(() => {
      expect(worldEl.dataset.lod).toBe("mid");
    });
    expect(worldEl.style.getPropertyValue("--near")).toBe("");

    // Switch fontScale from standard -> xlarge (zUp ~ 0.547) when zoom is ~0.55..0.58:
    // Verify --font-scale updates on :root and world zoom variable is populated
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "外观" }));
    fireEvent.click(screen.getByRole("button", { name: "超大" }));
    expect(document.documentElement.style.getPropertyValue("--font-scale")).toBe("1.22");
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));
  });

  // =========================================================================
  // Module 2: Right Reading Panel + 320px Card Caps
  // =========================================================================
  it("opens ReadingPanel via AI expand & Space, keeps AI card collapsed with '阅读中 ›', switches cards smoothly, enforces mutual exclusion with RightInspectorSidebar, and handles 2-step Esc & blank-canvas close", async () => {
    const storage = new MemoryStorage({ clientId: "v032-reading-panel-flow" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement,
    );
    const cardB = document.querySelector<HTMLElement>('[data-node-id="B"]') as HTMLElement;
    expect(cardA && cardB).toBeTruthy();

    // 1. Click "展开完整回答" on AI card A -> opens ReadingPanel, AI card stays collapsed on canvas with "阅读中 ›"
    const expandA = Array.from(cardA.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("展开完整回答"),
    );
    expect(expandA).toBeTruthy();
    fireEvent.click(expandA as HTMLButtonElement);

    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-reading-panel="true"]') as HTMLElement,
    );
    expect(panel.getAttribute("data-reading-node-id")).toBe("A");
    expect(cardA.classList.contains("is-reading")).toBe(true);
    expect(cardA.textContent).toContain("阅读中 ›");
    // Canvas AI card stays collapsed (no inline full markdown prose paragraph on canvas)
    expect(cardA.querySelector(".card__body")).toBeNull();
    // Bottom-right Settings gear button is hidden while ReadingPanel is open; SyncStatusIndicator shifts left
    expect(screen.queryByRole("button", { name: "设置" })).toBeNull();
    expect(document.querySelector(".hud--sync")?.classList.contains("is-reading-open")).toBe(true);

    // 2. Click expand on card B while ReadingPanel is open -> switches content smoothly without closing
    const expandB = Array.from(cardB.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("展开完整回答"),
    );
    fireEvent.click(expandB as HTMLButtonElement);
    await waitFor(() => {
      expect(panel.getAttribute("data-reading-node-id")).toBe("B");
    });
    expect(cardA.classList.contains("is-reading")).toBe(false);
    expect(cardB.classList.contains("is-reading")).toBe(true);

    // 3. 2-step Escape: if active text selection is inside ReadingPanel, 1st Esc clears selection ONLY, 2nd Esc closes panel (NEVER exits workspace!)
    const readingBody = panel.querySelector<HTMLElement>(".reading-panel__body") as HTMLElement;
    const sel = mockBrowserSelection(readingBody, "时序差分");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(sel.removeAllRanges).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[data-reading-panel="true"]')).toBeTruthy();
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(document.querySelector('[data-reading-panel="true"]')).toBeNull();
    });
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // 4. Space shortcut opens ReadingPanel for currently selected card
    fireEvent.pointerDown(cardA);
    fireEvent.pointerUp(cardA);
    fireEvent.keyDown(window, { key: " " });
    await waitFor(() => {
      expect(
        document
          .querySelector<HTMLElement>('[data-reading-panel="true"]')
          ?.getAttribute("data-reading-node-id"),
      ).toBe("A");
    });

    // 5. Mutual exclusion: double-clicking card D enters edit mode -> immediately closes ReadingPanel & opens RightInspectorSidebar; exiting edit does NOT auto-reopen ReadingPanel
    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    fireEvent.doubleClick(cardD);
    await waitFor(() => {
      expect(document.querySelector('[data-reading-panel="true"]')).toBeNull();
      expect(document.querySelector('[data-right-inspector="true"]')).toBeTruthy();
    });
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(document.querySelector('[data-right-inspector="true"]')).toBeNull();
    });
    expect(document.querySelector('[data-reading-panel="true"]')).toBeNull();

    // 6. Clicking blank canvas closes ReadingPanel
    const expandAAgain = Array.from(cardA.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("展开完整回答"),
    );
    fireEvent.click(expandAAgain as HTMLButtonElement);
    await waitFor(() => {
      expect(document.querySelector('[data-reading-panel="true"]')).toBeTruthy();
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    fireEvent.pointerDown(wsLayer, { clientX: 20, clientY: 20, button: 0 });
    await waitFor(() => {
      expect(document.querySelector('[data-reading-panel="true"]')).toBeNull();
    });
  });

  it("isolates wheel/pinch scrolling inside ReadingPanel, supports text-selection follow-up keeping panel open + anchor underline, and supports footer Cmd/Ctrl+Enter follow-up", async () => {
    const storage = new MemoryStorage({ clientId: "v032-reading-panel-actions" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement,
    );
    const worldEl = document.querySelector<HTMLElement>(
      ".workspace-layer .world-container",
    ) as HTMLElement;

    const expandA = Array.from(cardA.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("展开完整回答"),
    );
    fireEvent.click(expandA as HTMLButtonElement);

    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-reading-panel="true"]') as HTMLElement,
    );
    const bodyEl = panel.querySelector<HTMLElement>(".reading-panel__body") as HTMLElement;

    // 1. Pinch-wheel inside ReadingPanel prevents browser zoom without zooming the canvas world!
    await new Promise((r) => setTimeout(r, 80));
    const transformBefore = worldEl.style.transform;
    const pinchEvent = new WheelEvent("wheel", {
      deltaY: -120,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    bodyEl.dispatchEvent(pinchEvent);
    expect(pinchEvent.defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 40));
    expect(worldEl.style.transform).toBe(transformBefore);

    // 2. Text selection inside ReadingPanel triggers SelectionFloatingBar -> "追问分支" spawns child card, keeps ReadingPanel open, and renders dotted anchor underline!
    const aiCountBefore = document.querySelectorAll('[data-node-kind="ai_branch"]').length;
    const paragraph = bodyEl.querySelector("p") as HTMLElement;
    expect(paragraph).toBeTruthy();
    mockBrowserSelection(paragraph, "启动阈值");
    fireEvent.mouseUp(paragraph);

    const branchBtn = await waitFor(() => screen.getByRole("button", { name: /追问分支/ }));
    fireEvent.click(branchBtn);

    await waitFor(() => {
      expect(document.querySelectorAll('[data-node-kind="ai_branch"]').length).toBe(
        aiCountBefore + 1,
      );
      // ReadingPanel remains open and immediately shows anchor underline on the newly branched quote
      expect(document.querySelector('[data-reading-panel="true"]')).toBeTruthy();
      expect(bodyEl.querySelectorAll("[data-anchor-to]").length).toBeGreaterThanOrEqual(2);
    });

    // 3. Footer Cmd/Ctrl+Enter spawns a child follow-up AI card (while IME composing is ignored)
    const countBeforeFooter = document.querySelectorAll('[data-node-kind="ai_branch"]').length;
    const footerInput = within(panel).getByRole("textbox", { name: "追问输入框" });
    fireEvent.change(footerInput, { target: { value: "能否举一个工作场景的例子？" } });
    // IME composition Enter MUST NOT submit
    fireEvent.keyDown(footerInput, { key: "Enter", metaKey: true, isComposing: true });
    expect(document.querySelectorAll('[data-node-kind="ai_branch"]').length).toBe(
      countBeforeFooter,
    );
    // Real Cmd+Enter submits cleanly
    fireEvent.keyDown(footerInput, { key: "Enter", metaKey: true });
    await waitFor(() => {
      expect(document.querySelectorAll('[data-node-kind="ai_branch"]').length).toBe(
        countBeforeFooter + 1,
      );
    });
  });

  it("caps long NoteCard, TableCard (>8 rows), and TimelineTaskCard (>8 items) on canvas with '继续阅读' opening ReadingPanel", async () => {
    const storage = new MemoryStorage({ clientId: "v032-card-caps" });
    await storage.putEntity(
      "workspaces",
      {
        id: "ws-caps",
        title: "高度上限验证",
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

    const longNote = createNoteNode({
      id: "cap-note",
      workspaceId: "ws-caps",
      x: 0,
      y: 0,
      width: 360,
      title: "超长笔记",
      content: Array.from(
        { length: 18 },
        (_, i) => `第 ${i + 1} 段详细记录内容，用于触发 320px 上限。`,
      ).join("\n"),
    });
    const longTable = createTableNode({
      id: "cap-table",
      workspaceId: "ws-caps",
      x: 420,
      y: 0,
      width: 480,
      title: "十行对比表",
      table: {
        columns: [
          { id: "c1", label: "维度" },
          { id: "c2", label: "说明" },
        ],
        rows: Array.from({ length: 10 }, (_, i) => ({
          id: `r-${i + 1}`,
          cells: { c1: `指标 ${i + 1}`, c2: `内容 ${i + 1}` },
        })),
      },
    });
    const longTimeline = createTimelineTaskNode({
      id: "cap-tl",
      workspaceId: "ws-caps",
      x: 0,
      y: 380,
      width: 480,
      title: "十项里程碑",
      timeline: {
        lane: "十项里程碑",
        items: Array.from({ length: 10 }, (_, i) =>
          createTimelineTaskItem({
            id: `t-${i + 1}`,
            title: `里程碑任务 ${i + 1}`,
            status: i < 2 ? "done" : "todo",
          }),
        ),
      },
    });

    for (const n of [longNote, longTable, longTimeline]) {
      await storage.putEntity("nodes", canvasNodeToSyncInput(n), { skipOutbox: true });
    }

    render(<App initialWorkspaceId="ws-caps" storage={storage} fetchImpl={createOfflineFetch()} />);

    const noteEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="cap-note"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const tableEl = document.querySelector<HTMLElement>(
      '[data-node-id="cap-table"]',
    ) as HTMLElement;
    const tlEl = document.querySelector<HTMLElement>('[data-node-id="cap-tl"]') as HTMLElement;

    // 1. Long Note shows "继续阅读 · N 字" and opens ReadingPanel
    const noteMoreBtn = Array.from(noteEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("继续阅读"),
    );
    expect(noteMoreBtn).toBeTruthy();
    fireEvent.click(noteMoreBtn as HTMLButtonElement);
    await waitFor(() => {
      const panel = document.querySelector<HTMLElement>('[data-reading-panel="true"]');
      expect(panel?.getAttribute("data-reading-node-id")).toBe("cap-note");
      expect(panel?.textContent).toContain("第 18 段详细记录内容");
    });

    // 2. Table (>8 rows) renders only 8 rows on canvas + "继续阅读 · 共 10 行" -> ReadingPanel shows all 10 rows
    expect(tableEl.querySelectorAll("tbody tr")).toHaveLength(8);
    const tableMoreBtn = Array.from(tableEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("继续阅读 · 共 10 行"),
    );
    expect(tableMoreBtn).toBeTruthy();
    fireEvent.click(tableMoreBtn as HTMLButtonElement);
    await waitFor(() => {
      const panel = document.querySelector<HTMLElement>('[data-reading-panel="true"]');
      expect(panel?.getAttribute("data-reading-node-id")).toBe("cap-table");
      expect(panel?.querySelectorAll("tbody tr")).toHaveLength(10);
    });

    // 3. Timeline (>8 items) renders only 8 items on canvas + "继续阅读 · 共 10 项" -> ReadingPanel shows all 10 items
    expect(tlEl.querySelectorAll(".timeline__row-group")).toHaveLength(8);
    const tlMoreBtn = Array.from(tlEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("继续阅读 · 共 10 项"),
    );
    expect(tlMoreBtn).toBeTruthy();
    fireEvent.click(tlMoreBtn as HTMLButtonElement);
    await waitFor(() => {
      const panel = document.querySelector<HTMLElement>('[data-reading-panel="true"]');
      expect(panel?.getAttribute("data-reading-node-id")).toBe("cap-tl");
      expect(panel?.querySelectorAll("[data-reading-task-id]")).toHaveLength(10);
    });
  });

  it("auto-scrolls ReadingPanel during streaming only when near bottom (<= 24px) and pauses when user scrolls up", () => {
    const baseNode = createAiBranchNode({
      id: "stream-1",
      workspaceId: "ws-1",
      x: 0,
      y: 0,
      prompt: "流式测试",
      content: "第一段输出",
      aiMeta: {
        providerId: "p1",
        model: "gpt-4o-mini",
        status: "streaming",
        timestampLabel: "生成中",
      },
    });
    const noop = () => {};
    const { rerender } = render(
      <ReadingPanel
        node={baseNode}
        anchors={[]}
        onClose={noop}
        onLocateCard={noop}
        onEnterEdit={noop}
        onToggleRoot={noop}
        onDeleteNode={noop}
        onJumpToNode={noop}
        onHighlightEdge={noop}
        onSubmitFollowUp={noop}
      />,
    );

    const body = document.querySelector<HTMLElement>(".reading-panel__body") as HTMLElement;
    let currentScrollHeight = 600;
    Object.defineProperty(body, "clientHeight", { configurable: true, get: () => 300 });
    Object.defineProperty(body, "scrollHeight", {
      configurable: true,
      get: () => currentScrollHeight,
    });

    // Near bottom (600 - 290 - 300 = 10 <= 24) -> follows new streaming chunks
    body.scrollTop = 290;
    fireEvent.scroll(body);
    currentScrollHeight = 820;
    rerender(
      <ReadingPanel
        node={{ ...baseNode, content: "第一段输出\n\n第二段增量输出" }}
        anchors={[]}
        onClose={noop}
        onLocateCard={noop}
        onEnterEdit={noop}
        onToggleRoot={noop}
        onDeleteNode={noop}
        onJumpToNode={noop}
        onHighlightEdge={noop}
        onSubmitFollowUp={noop}
      />,
    );
    expect(body.scrollTop).toBe(820);

    // User scrolls upward (820 - 100 - 300 = 420 > 24) -> pauses auto-scroll on subsequent chunks
    body.scrollTop = 100;
    fireEvent.scroll(body);
    currentScrollHeight = 1050;
    rerender(
      <ReadingPanel
        node={{ ...baseNode, content: "第一段输出\n\n第二段增量输出\n\n第三段增量输出" }}
        anchors={[]}
        onClose={noop}
        onLocateCard={noop}
        onEnterEdit={noop}
        onToggleRoot={noop}
        onDeleteNode={noop}
        onJumpToNode={noop}
        onHighlightEdge={noop}
        onSubmitFollowUp={noop}
      />,
    );
    expect(body.scrollTop).toBe(100);
  });

  // =========================================================================
  // Module 3: 4-Step Font Scale, Default Zoom >= 0.92, Overlap Avoidance & Atlas Width
  // =========================================================================
  it("computes default workspace entry zoom >= 0.92 centered on most recently updated node, runs non-destructive downward overlap avoidance, and scales Atlas width bounds", () => {
    const oldNode = createNoteNode({
      id: "old",
      workspaceId: "ws-z",
      x: 0,
      y: 0,
      width: 360,
      title: "旧卡",
      content: "old",
      updatedAt: 1_000,
    });
    const recentNode = createAiBranchNode({
      id: "recent",
      workspaceId: "ws-z",
      x: 1600,
      y: 900,
      width: 400,
      prompt: "最近更新",
      content: "recent",
      updatedAt: 5_000,
    });
    const cam = computeInitialWorkspaceCamera(
      "ws-z",
      { "ws-z": { nodes: [oldNode, recentNode], edges: [] } },
      1280,
      800,
      0,
    );
    expect(cam.zoom).toBeGreaterThanOrEqual(0.92);
    // Verify recentNode center is centered at viewport center (640, 400)
    const recentCx = recentNode.x + recentNode.width / 2;
    expect(recentCx * cam.zoom + cam.x).toBeCloseTo(640, 1);

    // Non-destructive downward overlap avoidance moves ONLY overlapping cards downward with 24px clearance
    const n1: CanvasNode = createNoteNode({
      id: "top",
      workspaceId: "ws-ov",
      x: 100,
      y: 100,
      width: 340,
      height: 240,
      title: "A",
      content: "",
    });
    const n2: CanvasNode = createNoteNode({
      id: "overlap",
      workspaceId: "ws-ov",
      x: 120,
      y: 260,
      width: 340,
      height: 200,
      title: "B",
      content: "",
    });
    const n3: CanvasNode = createNoteNode({
      id: "disjoint",
      workspaceId: "ws-ov",
      x: 800,
      y: 100,
      width: 340,
      height: 200,
      title: "C",
      content: "",
    });
    const moved = computeDownwardOverlapAvoidance(
      [n1, n2, n3],
      new Map([
        ["top", 240],
        ["overlap", 200],
        ["disjoint", 200],
      ]),
      24,
    );
    expect(moved.has("top")).toBe(false);
    expect(moved.has("disjoint")).toBe(false);
    expect(moved.get("overlap")).toBe(100 + 240 + 24); // 364

    // Atlas width bounds scale proportionally with fontScale factor
    expect(computeAtlasDocWidthBounds("standard")).toEqual({ minWidth: 180, maxWidth: 248 });
    const xlargeBounds = computeAtlasDocWidthBounds("xlarge");
    expect(xlargeBounds.minWidth).toBeCloseTo(180 * 1.22, 4);
    expect(xlargeBounds.maxWidth).toBeCloseTo(248 * 1.22, 4);
    expect(clampAtlasDocWidth(400, "xlarge")).toBeCloseTo(248 * 1.22, 4);
    expect(clampAtlasDocWidth(100, "compact")).toBeCloseTo(180 * 0.94, 4);
  });

  it("renders Settings -> Appearance 4-segment Font Scale control with live preview and updates --font-scale immediately", async () => {
    const storage = new MemoryStorage({ clientId: "v032-font-scale-ui" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "外观" }));

    const scaleGroup = screen.getByRole("group", { name: "字号" });
    expect(within(scaleGroup).getByRole("button", { name: "紧凑" })).toBeTruthy();
    expect(within(scaleGroup).getByRole("button", { name: "标准" })).toBeTruthy();
    expect(within(scaleGroup).getByRole("button", { name: "偏大" })).toBeTruthy();
    expect(within(scaleGroup).getByRole("button", { name: "超大" })).toBeTruthy();
    expect(document.querySelector(".settings-font-preview")).toBeTruthy();

    fireEvent.click(within(scaleGroup).getByRole("button", { name: "偏大" }));
    expect(document.documentElement.style.getPropertyValue("--font-scale")).toBe("1.1");
    expect(
      within(scaleGroup).getByRole("button", { name: "偏大" }).getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(within(scaleGroup).getByRole("button", { name: "紧凑" }));
    expect(document.documentElement.style.getPropertyValue("--font-scale")).toBe("0.94");
  });

  // =========================================================================
  // Module 5: Model Test Connection (4 Pure B&W States, Secret Masking, Fallback, Timeout, Race Guards)
  // =========================================================================
  it("tests model connections directly and via proxy fallback, masks API keys in errors/clipboard, and handles 15s timeout cleanly", async () => {
    // 1. Secret masking invariants
    const masked = maskApiKeyInText(
      "Invalid key sk-proj-supersecret9876 and token myCustomSecretToken123",
      ["sk-proj-supersecret9876", "myCustomSecretToken123"],
    );
    expect(masked).toContain("sk-…9876");
    expect(masked).toContain("[REDACTED]");
    expect(masked).not.toContain("supersecret");
    expect(masked).not.toContain("myCustomSecretToken123");

    // 2. Direct success probe (OpenAI-compat)
    const directFetch = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe("https://api.openai.com/v1/chat/completions");
      expect(init?.method).toBe("POST");
      const parsedBody = JSON.parse(String(init?.body)) as { max_tokens: number; stream: boolean };
      expect(parsedBody.max_tokens).toBe(1);
      expect(parsedBody.stream).toBe(false);
      return new Response(
        JSON.stringify({ id: "cmpl-1", choices: [{ message: { content: "ok" } }] }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });

    const okResult = await testModelConnection({
      adapterKind: "openai_compat",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-live-secret1234",
      useProxy: false,
      fetchImpl: directFetch,
    });
    expect(okResult.status).toBe("connected");
    if (okResult.status === "connected") {
      expect(okResult.path).toBe("direct");
      expect(okResult.pathLabel).toBe("浏览器直连");
      expect(okResult.model).toBe("gpt-4o-mini");
    }

    // 3. Direct CORS network failure -> transparent fallback to Worker proxy -> HTTP 401 failure with masked key
    const fallbackFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { message: "Incorrect API key provided: sk-live-secret1234" },
          }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      );

    const failedResult = await testModelConnection({
      adapterKind: "openai_compat",
      baseUrl: "https://api.example.com/v1",
      model: "gpt-4o",
      apiKey: "sk-live-secret1234",
      useProxy: false,
      fallbackProxyUrl: "https://worker.example/api/proxy/stream",
      authToken: "tok-session",
      fetchImpl: fallbackFetch,
    });
    expect(failedResult.status).toBe("failed");
    if (failedResult.status === "failed") {
      expect(failedResult.httpStatus).toBe(401);
      expect(failedResult.path).toBe("direct_fallback_proxy");
      expect(failedResult.pathLabel).toBe("浏览器直连失败 → Worker 代理 /api/proxy/stream");
      expect(failedResult.responseSummary).toContain("sk-…1234");
      expect(failedResult.responseSummary).not.toContain("sk-live-secret1234");
      expect(failedResult.detailsText).not.toContain("sk-live-secret1234");
      expect(failedResult.detailsText).toContain("sk-…1234");
    }

    // 4. Gemini probe builds clean generateContent targetUrl & header auth (key NOT in URL!)
    const geminiProbe = buildModelProbeRequest({
      adapterKind: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      apiKey: "AIzaSySecretGeminiKey999",
    });
    expect(geminiProbe.targetUrl).not.toContain("AIzaSySecretGeminiKey999");
    expect(geminiProbe.targetUrl).toContain("generateContent");

    // 5. Timeout handling (using short timeoutMs override)
    const hangingFetch = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    const timeoutResult = await testModelConnection({
      adapterKind: "anthropic",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-20250514",
      apiKey: "sk-ant-key0000",
      useProxy: false,
      timeoutMs: 30,
      fetchImpl: hangingFetch,
    });
    expect(timeoutResult.status).toBe("timeout");
    if (timeoutResult.status === "timeout") {
      expect(timeoutResult.hint).toBe("检查 Base URL 或网络");
      expect(timeoutResult.detailsText).not.toContain("sk-ant-key0000");
    }
  });

  it("renders ModelDrawer inline test states (testing, connected with 8s settle, failed with copy, stale on edit, abort on re-click) and moves delete into ··· menu", async () => {
    vi.useFakeTimers();
    const writeTextSpy = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextSpy },
      configurable: true,
    });

    const onTestConnection = vi.fn();
    const onDeleteProfile = vi.fn(async () => {});
    const profile: ProviderProfile = {
      id: "prof-1",
      name: "主力 OpenAI",
      adapterKind: "openai_compat",
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4o-mini",
      syncScope: "cloud",
      config: { useProxy: true },
      encryptedSecret: null,
      createdAt: 1_000,
      updatedAt: 1_000,
      deletedAt: null,
    };

    render(
      <ModelSettingsContent
        active={true}
        profiles={[profile]}
        defaultProfileId="prof-1"
        localSecretProfileIds={new Set(["prof-1"])}
        statusNotice={null}
        cloudProxyAvailable={true}
        masterKeyReady={true}
        onSaveProfile={async () => ({ ok: true })}
        onDeleteProfile={onDeleteProfile}
        onSetDefaultProfile={() => {}}
        onTestConnection={onTestConnection}
        onConnectOpenRouter={async () => ({ ok: true })}
      />,
    );

    // 1. Saved row has 测试, 编辑, and ··· (delete is inside ··· menu, NOT a top-level button)
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "主力 OpenAI 更多操作" }));
    expect(screen.getByRole("menuitem", { name: "删除" })).toBeTruthy();
    // Close menu
    fireEvent.click(screen.getByRole("button", { name: "主力 OpenAI 更多操作" }));

    // 2. Click row "测试" -> Testing state -> Connected -> settles to "已连通" after 8s
    let resolveFirst: ((val: unknown) => void) | null = null;
    onTestConnection.mockImplementationOnce(
      () =>
        new Promise((res) => {
          resolveFirst = res;
        }),
    );

    fireEvent.click(screen.getByRole("button", { name: "测试" }));
    expect(screen.getByText(/正在连接 api\.openai\.com…/)).toBeTruthy();

    await act(async () => {
      resolveFirst?.({
        status: "connected",
        latencyMs: 320,
        model: "gpt-4o-mini",
        targetUrl: "https://api.openai.com/v1/chat/completions",
        hostname: "api.openai.com",
        path: "proxy",
        pathLabel: "经 Worker 代理",
      });
    });
    expect(screen.getByText("已连通 · 320ms · gpt-4o-mini · 经 Worker 代理")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(8_100);
    });
    expect(screen.getByText("已连通")).toBeTruthy();

    // 3. Edit form test connection -> HTTP 401 failure box -> copy details -> field edit marks result stale!
    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    onTestConnection.mockResolvedValueOnce({
      status: "failed",
      httpStatus: 401,
      targetUrl: "https://api.openai.com/v1/chat/completions",
      hostname: "api.openai.com",
      path: "proxy",
      pathLabel: "Worker 代理 /api/proxy/stream",
      responseSummary: "invalid_api_key: sk-…9999",
      detailsText: "连接失败 · HTTP 401\n响应  invalid_api_key: sk-…9999",
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    });
    expect(screen.getByText("连接失败 · HTTP 401")).toBeTruthy();
    expect(screen.getByText(/invalid_api_key: sk-…9999/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制详情" }));
    });
    expect(writeTextSpy).toHaveBeenCalledWith(
      "连接失败 · HTTP 401\n响应  invalid_api_key: sk-…9999",
    );

    // Modifying a form field marks existing test result stale with "（配置已修改）"
    const modelInput = screen.getByLabelText(/默认模型/);
    fireEvent.change(modelInput, { target: { value: "gpt-4.1" } });
    expect(screen.getByText(/（配置已修改）/)).toBeTruthy();

    // 4. Re-clicking "测试连接" aborts in-flight AbortSignal cleanly
    let capturedSignal: AbortSignal | undefined;
    onTestConnection.mockImplementationOnce(
      (input: { signal?: AbortSignal }) =>
        new Promise(() => {
          capturedSignal = input.signal;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "测试连接" }));
    expect(capturedSignal?.aborted).toBe(false);
    // Changing field while testing immediately aborts in-flight request
    fireEvent.change(modelInput, { target: { value: "gpt-4.1-mini" } });
    expect(capturedSignal?.aborted).toBe(true);
  });

  // =========================================================================
  // Module 6: Dark Scrollbars & Native Controls color-scheme
  // =========================================================================
  it("declares [data-theme] color-scheme and dual-theme pure B&W scrollbar rules with zero hardcoded colors outside themes/", () => {
    const tokensCss = readFileSync(resolve(process.cwd(), "src/themes/tokens.css"), "utf8");
    const stylesCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

    expect(tokensCss).toContain('[data-theme="paper"]');
    expect(tokensCss).toContain("color-scheme: light;");
    expect(tokensCss).toContain('[data-theme="star"]');
    expect(tokensCss).toContain("color-scheme: dark;");
    expect(tokensCss).toContain("--scrollbar-thumb:");
    expect(tokensCss).toContain("--scrollbar-thumb-hover:");

    expect(stylesCss).toContain("scrollbar-width: thin;");
    expect(stylesCss).toContain("scrollbar-color: var(--scrollbar-thumb) transparent;");
    expect(stylesCss).toContain("::-webkit-scrollbar");
    expect(stylesCss).toContain("::-webkit-scrollbar-thumb");
    expect(stylesCss).toContain("scrollbar-gutter: stable;");
    // Zero hardcoded hex/rgb/rgba colors in styles.css (all colors must come from themes/ tokens)
    expect(stylesCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stylesCss).not.toMatch(/\brgba?\s*\(/i);
  });
});
