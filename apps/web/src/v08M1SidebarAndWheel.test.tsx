import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type BrainstormAppliedSummary,
  createChatMessage,
  createNoteNode,
} from "@adhd-brainstorm/shared";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import {
  CANVAS_WHEEL_DETECTED_STORAGE_KEY,
  CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY,
  CANVAS_WHEEL_MODE_STORAGE_KEY,
  WHEEL_HINT_TOAST_DURATION_MS,
} from "./canvas/wheelInputClassifier.js";
import {
  BrainstormChatPanel,
  type BrainstormChatPanelProps,
} from "./components/BrainstormChatPanel.js";
import {
  clampRightPanelWidthPx,
  computeDefaultRightPanelWidthPx,
  computeEffectiveRightPanelWidthPx,
  RIGHT_PANEL_WIDTH_STORAGE_KEY,
} from "./components/UnifiedRightPanel.js";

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

function installViewportMock(
  width: number,
  height: number,
  options: { readonly pureTouch?: boolean } = {},
) {
  let mobileListeners: Array<(ev: MediaQueryListEvent) => void> = [];
  Object.defineProperty(window, "innerWidth", {
    value: width,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(window, "innerHeight", {
    value: height,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => {
      const isMobileQuery = query.includes("max-width: 767px");
      let matches = false;
      if (isMobileQuery) {
        matches = width <= 767;
      } else if (query.includes("hover: none") && query.includes("pointer: coarse")) {
        matches = Boolean(options.pureTouch);
      }
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener: vi.fn((_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          if (isMobileQuery) mobileListeners.push(cb);
        }),
        removeEventListener: vi.fn((_type: string, cb: (ev: MediaQueryListEvent) => void) => {
          if (isMobileQuery) mobileListeners = mobileListeners.filter((fn) => fn !== cb);
        }),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      };
    }),
  });
  return {
    setMobileMatches(nextMatches: boolean) {
      for (const cb of [...mobileListeners]) {
        cb({ matches: nextMatches } as MediaQueryListEvent);
      }
    },
  };
}

function makeChatPanelProps(
  overrides: Partial<BrainstormChatPanelProps> = {},
): BrainstormChatPanelProps {
  return {
    workspaceId: "ws-m1",
    nodes: [],
    edges: [],
    messages: [],
    streamingState: null,
    selectedNode: null,
    pinnedFocusNodeId: null,
    onClearFocusNode: vi.fn(),
    availableModels: [],
    selectedProfileId: null,
    selectedModel: null,
    onSelectModel: vi.fn(),
    onOpenModelSettings: vi.fn(),
    draftText: "",
    onDraftChange: vi.fn(),
    referencedNodeIds: [],
    onReferencedNodeIdsChange: vi.fn(),
    isMobile: false,
    compactMobileMode: false,
    canUndoMessage: () => true,
    canRedoMessage: () => false,
    onSendMessage: vi.fn(() => true),
    onStopStreaming: vi.fn(),
    onRetryTurn: vi.fn(),
    onUndoMessage: vi.fn(),
    onRedoMessage: vi.fn(),
    onLocateNode: vi.fn(),
    onLocateNodes: vi.fn(),
    onOpenCard: vi.fn(),
    ...overrides,
  };
}

describe("ADHD-Brainstorm v0.8-M1 — Compact Resizable Right Sidebar, Gesture Settings & Detection Toast", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    document.body.classList.remove("is-panel-resizing");
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.removeProperty("--font-scale");
  });

  it("computes slim desktop default width (374px at 1440px), clamps 320–560px, persists via RAF drag on pointerup, resets on double-click, remembers across reload, and disables drag on narrow desktop (768–1099px)", async () => {
    // 1. Pure width formulas + CSS tokens
    expect(computeDefaultRightPanelWidthPx(1440)).toBe(374);
    expect(computeDefaultRightPanelWidthPx(1200)).toBe(340);
    expect(computeDefaultRightPanelWidthPx(1920)).toBe(400);
    expect(computeDefaultRightPanelWidthPx(900)).toBe(340);
    expect(computeEffectiveRightPanelWidthPx(900, 520)).toBe(340);
    expect(clampRightPanelWidthPx(200, 1440)).toBe(320);
    expect(clampRightPanelWidthPx(720, 1440)).toBe(560);
    expect(clampRightPanelWidthPx(540, 900)).toBe(460);

    const tokensCss = readFileSync(resolve(__dirname, "themes/tokens.css"), "utf-8");
    expect(tokensCss).toContain("--panel-w: clamp(340px, 26vw, 400px);");
    expect(tokensCss).toContain("--panel-gap: 8px;");
    expect(tokensCss).toContain("--panel-head-h: 44px;");

    // 2. Desktop 1440x900: drag left-edge resize handle -> RAF writes --right-panel-w -> pointerup persists to localStorage
    installViewportMock(1440, 900);
    const rafCallbacks: FrameRequestCallback[] = [];
    const flushOneRafFrame = (ts: number) => {
      const batch = rafCallbacks.splice(0, rafCallbacks.length);
      for (const cb of batch) {
        cb(ts);
      }
    };
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const storage = new MemoryStorage({ clientId: "v08-m1-resize" });
    const firstRender = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const openChatBtn = await screen.findByRole("button", { name: "对话" });
    fireEvent.click(openChatBtn);

    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const rootEl = document.querySelector<HTMLElement>(".spatial-root") as HTMLElement;
    const handle = panel.querySelector<HTMLElement>('[data-right-panel-resize="true"]');
    expect(handle).toBeTruthy();
    expect(handle?.getAttribute("role")).toBe("separator");
    expect(handle?.getAttribute("aria-orientation")).toBe("vertical");

    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 1058,
      y: 8,
      width: 374,
      height: 884,
      top: 8,
      right: 1432,
      bottom: 892,
      left: 1058,
      toJSON: () => ({}),
    });

    // Pointerdown on handle -> defers resizing state until drag exceeds 2px threshold
    fireEvent.pointerDown(handle as HTMLElement, {
      button: 0,
      pointerId: 7,
      pointerType: "mouse",
      clientX: 1058,
      clientY: 400,
    });
    expect(panel.classList.contains("is-resizing")).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);

    // During pointermove (> 2px left: 374 -> 474px): enters resizing, NOT persisted to localStorage yet, RAF updates CSS var
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 958, clientY: 400 });
    expect(panel.classList.contains("is-resizing")).toBe(true);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(true);
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
    flushOneRafFrame(16);
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("474px");

    // Drag beyond 560px upper bound -> clamps to 560px
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 700, clientY: 400 });
    flushOneRafFrame(32);
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("560px");

    // Drag back to 450px and commit on pointerup
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 982, clientY: 400 });
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 982, clientY: 400 });

    expect(panel.classList.contains("is-resizing")).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("450px");
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe("450");

    // Reload -> saved width persists and restores onto .spatial-root --right-panel-w
    firstRender.unmount();
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancelRaf;

    const reloaded = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );
    await waitFor(() => {
      const nextRoot = document.querySelector<HTMLElement>(".spatial-root");
      expect(nextRoot?.style.getPropertyValue("--right-panel-w")).toBe("450px");
    });

    // Double-click handle -> resets to default width and clears localStorage + inline CSS var
    const reloadedPanel = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
    if (!reloadedPanel) {
      fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    }
    const reloadedHandle = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-right-panel-resize="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.doubleClick(reloadedHandle);
    await waitFor(() => {
      expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
      expect(
        document
          .querySelector<HTMLElement>(".spatial-root")
          ?.style.getPropertyValue("--right-panel-w"),
      ).toBe("");
    });

    // Narrow desktop (900px, 768-1099px): hides resize handle and clears custom width var
    reloaded.unmount();
    installViewportMock(900, 800);
    localStorage.setItem(RIGHT_PANEL_WIDTH_STORAGE_KEY, "500");
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );
    const narrowChatBtn = document.querySelector<HTMLElement>('[data-unified-panel="true"]')
      ? null
      : await screen.findByRole("button", { name: "对话" });
    if (narrowChatBtn) fireEvent.click(narrowChatBtn);

    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
    });
    expect(document.querySelector('[data-right-panel-resize="true"]')).toBeNull();
    expect(
      document
        .querySelector<HTMLElement>(".spatial-root")
        ?.style.getPropertyValue("--right-panel-w"),
    ).toBe("");
  });

  it("implements compact sidebar typography: hides desktop composer shortcut hints until focused, compacts collapsed step/receipt bars while preserving expand & actions, and hides resize/gesture controls on mobile <768px", async () => {
    const n1 = createNoteNode({
      id: "n-1",
      workspaceId: "ws-m1",
      title: "节点一",
      content: "内容",
    });
    const n2 = createNoteNode({
      id: "n-2",
      workspaceId: "ws-m1",
      title: "节点二",
      content: "内容",
    });

    const summary1: BrainstormAppliedSummary = {
      createdNodes: 2,
      updatedNodes: 0,
      deletedNodes: 0,
      createdEdges: 1,
      deletedEdges: 0,
      skippedOps: 0,
      affectedNodeIds: ["n-1", "n-2"],
      entries: [
        { symbol: "+", nodeId: "n-1", description: "新增 节点一" },
        { symbol: "+", nodeId: "n-2", description: "新增 节点二" },
      ],
      skipped: [],
      stepsPlanned: 2,
      stepsCompleted: 2,
      stepSummaries: [
        {
          step: 1,
          id: "s1",
          goal: "生成一级节点",
          status: "done",
          createdNodes: 1,
          updatedNodes: 0,
          createdEdges: 0,
          skippedOps: 0,
          finishReason: "stop",
        },
        {
          step: 2,
          id: "s2",
          goal: "补齐子节点与连线",
          status: "done",
          createdNodes: 1,
          updatedNodes: 0,
          createdEdges: 1,
          skippedOps: 0,
          finishReason: "stop",
        },
      ],
      factSummary: "完成：新增 2 个节点、1 条连线。",
    };

    const olderAi = createChatMessage({
      id: "m-ai-1",
      workspaceId: "ws-m1",
      role: "assistant",
      content: "",
      appliedSummaryJson: JSON.stringify(summary1),
      createdAt: 1000,
      updatedAt: 1000,
    });
    const newerAi = createChatMessage({
      id: "m-ai-2",
      workspaceId: "ws-m1",
      role: "assistant",
      content: "已完成第二轮整理。",
      createdAt: 2000,
      updatedAt: 2000,
    });

    const onLocateNodes = vi.fn();
    const baseProps = makeChatPanelProps({
      nodes: [n1, n2],
      messages: [olderAi, newerAi],
      onLocateNodes,
    });
    const { container, rerender } = render(<BrainstormChatPanel {...baseProps} />);

    // 1. Desktop shortcut hint row: visible ONLY when composer is focused AND draftText is empty (P2-1)
    const hints = container.querySelector<HTMLElement>(".brainstorm-chat__hints");
    expect(hints).toBeTruthy();
    expect(hints?.getAttribute("data-chat-hints-visible")).toBe("false");
    expect(hints?.classList.contains("is-visible")).toBe(false);

    const textarea = within(container).getByLabelText("Brainstorm 对话输入框");
    fireEvent.focus(textarea);
    expect(hints?.getAttribute("data-chat-hints-visible")).toBe("true");
    expect(hints?.classList.contains("is-visible")).toBe(true);

    // Typing non-empty draft hides shortcut hints to free composer space
    rerender(<BrainstormChatPanel {...baseProps} draftText="整理思路" />);
    expect(hints?.getAttribute("data-chat-hints-visible")).toBe("false");
    expect(hints?.classList.contains("is-visible")).toBe(false);

    // Clearing draft while still focused reveals hints again
    rerender(<BrainstormChatPanel {...baseProps} draftText="" />);
    expect(hints?.getAttribute("data-chat-hints-visible")).toBe("true");
    expect(hints?.classList.contains("is-visible")).toBe(true);

    fireEvent.blur(textarea);
    expect(hints?.getAttribute("data-chat-hints-visible")).toBe("false");
    expect(hints?.classList.contains("is-visible")).toBe(false);

    // 2. Older completed step card is collapsed single-line bar with summary stats, expands on click
    const stepCard = container.querySelector<HTMLElement>('[data-chat-step-card="m-ai-1"]');
    expect(stepCard?.classList.contains("is-collapsed")).toBe(true);
    expect(stepCard?.textContent).toContain("执行步骤");
    expect(stepCard?.textContent).toContain("+2 节点");
    fireEvent.click(stepCard?.querySelector('[data-step-toggle="m-ai-1"]') as HTMLElement);
    expect(stepCard?.getAttribute("data-step-card-expanded")).toBe("true");

    // 3. Collapsed multi-step receipt keeps inline 定位 / 撤回本轮 / 展开 in compact header and still expands
    const receipt = container.querySelector<HTMLElement>('[data-chat-receipt="m-ai-1"]');
    expect(receipt?.classList.contains("is-collapsed")).toBe(true);
    expect(receipt?.querySelector(".chat-receipt__foot")).toBeNull();
    const inlineLocate = receipt?.querySelector<HTMLButtonElement>(
      '[data-receipt-locate="m-ai-1"]',
    );
    expect(inlineLocate).toBeTruthy();
    fireEvent.click(inlineLocate as HTMLButtonElement);
    expect(onLocateNodes).toHaveBeenCalledWith(["n-1", "n-2"]);

    fireEvent.click(receipt?.querySelector('[data-receipt-toggle="m-ai-1"]') as HTMLElement);
    expect(receipt?.getAttribute("data-receipt-expanded")).toBe("true");
    expect(receipt?.querySelector(".chat-receipt__list")).toBeTruthy();
    expect(receipt?.querySelector(".chat-receipt__foot")).toBeTruthy();

    // 3b. [Round 2 P1-6] Mobile collapsed multi-step receipt keeps head clean (title + stats + 展开) and puts 定位/撤回本轮 in footer + CSS ellipsis/wrap guards
    cleanup();
    const mobileReceiptRender = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes: [n1, n2],
          messages: [olderAi, newerAi],
          isMobile: true,
          onLocateNodes,
        })}
      />,
    );
    const mobileReceipt = mobileReceiptRender.container.querySelector<HTMLElement>(
      '[data-chat-receipt="m-ai-1"]',
    );
    expect(mobileReceipt?.classList.contains("is-collapsed")).toBe(true);
    expect(mobileReceipt?.querySelector(".chat-receipt__head [data-receipt-locate]")).toBeNull();
    expect(mobileReceipt?.querySelector(".chat-receipt__head [data-receipt-toggle]")).toBeTruthy();
    expect(mobileReceipt?.querySelector(".chat-receipt__foot [data-receipt-locate]")).toBeTruthy();
    expect(mobileReceipt?.querySelector(".chat-receipt__foot [data-receipt-undo]")).toBeTruthy();

    const stylesCss = readFileSync(resolve(__dirname, "styles.css"), "utf-8");
    expect(stylesCss).toMatch(
      /\.chat-receipt__title\s*\{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/s,
    );
    expect(stylesCss).toMatch(
      /\.unified-panel\.is-mobile-sheet \.chat-receipt__head\s*\{[^}]*flex-wrap:\s*wrap;/s,
    );

    cleanup();

    // 4. Mobile <768px: no resize handle, no Settings -> Canvas gesture section
    installViewportMock(390, 844);
    const mobileStorage = new MemoryStorage({ clientId: "v08-m1-mobile" });
    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={mobileStorage}
        fetchImpl={createOfflineFetch()}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"].is-mobile-sheet')).toBeTruthy();
    });
    expect(document.querySelector('[data-right-panel-resize="true"]')).toBeNull();

    // Close sheet and open mobile Settings -> Canvas tab
    fireEvent.click(screen.getByRole("button", { name: "关闭右侧栏" }));
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    expect(document.querySelector('[data-canvas-wheel-settings="true"]')).toBeNull();
  });

  it("renders Settings -> Canvas 3-mode gesture switch, pans on trackpad swipe, pops 6s monochrome toast once, switches mode from toast, re-detects cleanly, and suppresses toast on pure touch devices", async () => {
    installViewportMock(1440, 900);
    const storage = new MemoryStorage({ clientId: "v08-m1-wheel-app" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.style.transform).toContain("scale(");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;

    // 1. Open Settings -> Canvas: default "auto" mode, hint text, and "尚未识别"
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));

    expect(document.querySelector('[data-canvas-wheel-settings="true"]')).toBeTruthy();
    expect(document.querySelector('[data-wheel-mode-hint="true"]')?.textContent).toBe(
      "自动：触控板双指平移、捏合缩放；鼠标滚轮缩放、按住空白拖动平移",
    );
    expect(document.querySelector('[data-wheel-detected-label="true"]')?.textContent).toBe(
      "尚未识别",
    );

    // Switching to 触控板 / 鼠标 updates hint & hides "当前识别" row
    fireEvent.click(document.querySelector('[data-wheel-mode-option="trackpad"]') as HTMLElement);
    expect(document.querySelector('[data-wheel-mode-hint="true"]')?.textContent).toBe(
      "双指平移，捏合缩放",
    );
    expect(document.querySelector('[data-wheel-detected-row="true"]')).toBeNull();
    expect(localStorage.getItem(CANVAS_WHEEL_MODE_STORAGE_KEY)).toBe("trackpad");

    fireEvent.click(document.querySelector('[data-wheel-mode-option="mouse"]') as HTMLElement);
    expect(document.querySelector('[data-wheel-mode-hint="true"]')?.textContent).toBe(
      "滚轮缩放，按住空白拖动平移",
    );
    expect(document.querySelector('[data-wheel-detected-row="true"]')).toBeNull();
    expect(localStorage.getItem(CANVAS_WHEEL_MODE_STORAGE_KEY)).toBe("mouse");

    // Back to 自动 and close Settings
    fireEvent.click(document.querySelector('[data-wheel-mode-option="auto"]') as HTMLElement);
    expect(document.querySelector('[data-wheel-detected-row="true"]')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // 2. Trackpad 2-finger swipe on workspace -> 2D pan (NOT zoom!) + pops first-detection capsule
    const beforePan = parseWorldTransform(worldEl);
    fireEvent.wheel(wsLayer, {
      deltaX: 24,
      deltaY: 16,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      clientX: 480,
      clientY: 320,
    });

    await waitFor(() => {
      const afterPan = parseWorldTransform(worldEl);
      expect(afterPan.x).toBeCloseTo(beforePan.x - 24, 1);
      expect(afterPan.y).toBeCloseTo(beforePan.y - 16, 1);
      expect(afterPan.zoom).toBeCloseTo(beforePan.zoom, 4);
    });

    const trackpadToast = document.querySelector<HTMLElement>(
      '[data-wheel-detect-toast="trackpad"]',
    );
    expect(trackpadToast).toBeTruthy();
    expect(trackpadToast?.textContent).toContain("已识别为触控板：双指平移，捏合缩放");
    expect(localStorage.getItem(CANVAS_WHEEL_DETECTED_STORAGE_KEY)).toBe("trackpad");
    expect(localStorage.getItem(CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY)).toBe("1");

    // Clicking "改为鼠标" immediately switches mode, persists to localStorage, and dismisses capsule
    fireEvent.click(
      trackpadToast?.querySelector('[data-wheel-toast-switch="mouse"]') as HTMLButtonElement,
    );
    expect(document.querySelector("[data-wheel-detect-toast]")).toBeNull();
    expect(localStorage.getItem(CANVAS_WHEEL_MODE_STORAGE_KEY)).toBe("mouse");

    // 3. Switch back to auto -> already shown once so no toast until clicking "重新识别"
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    fireEvent.click(document.querySelector('[data-wheel-mode-option="auto"]') as HTMLElement);
    expect(document.querySelector('[data-wheel-detected-label="true"]')?.textContent).toBe(
      "触控板",
    );
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    fireEvent.wheel(wsLayer, {
      deltaMode: 1,
      deltaY: -3,
      ctrlKey: false,
      metaKey: false,
      clientX: 480,
      clientY: 320,
    });
    expect(document.querySelector("[data-wheel-detect-toast]")).toBeNull();

    // 4. Click "重新识别" -> clears detected device & hintShown -> next mouse scroll pops mouse toast and auto-dismisses after 6000ms
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    fireEvent.click(document.querySelector('[data-wheel-redetect-btn="true"]') as HTMLElement);
    expect(document.querySelector('[data-wheel-detected-label="true"]')?.textContent).toBe(
      "尚未识别",
    );
    expect(localStorage.getItem(CANVAS_WHEEL_DETECTED_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    vi.useFakeTimers();
    fireEvent.wheel(wsLayer, {
      deltaMode: 1,
      deltaY: -3,
      ctrlKey: false,
      metaKey: false,
      clientX: 480,
      clientY: 320,
    });

    const mouseToast = document.querySelector<HTMLElement>('[data-wheel-detect-toast="mouse"]');
    expect(mouseToast).toBeTruthy();
    expect(mouseToast?.textContent).toContain("已识别为鼠标：滚轮缩放，按住空白拖动平移");
    expect(mouseToast?.querySelector('[data-wheel-toast-switch="trackpad"]')?.textContent).toBe(
      "改为触控板",
    );

    act(() => {
      vi.advanceTimersByTime(WHEEL_HINT_TOAST_DURATION_MS - 1);
    });
    expect(document.querySelector('[data-wheel-detect-toast="mouse"]')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.querySelector("[data-wheel-detect-toast]")).toBeNull();
    vi.useRealTimers();

    // 5. Pure touch device never shows wheel detection toast or gesture settings
    cleanup();
    localStorage.clear();
    installViewportMock(1280, 800, { pureTouch: true });
    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={new MemoryStorage({ clientId: "v08-m1-pure-touch" })}
        fetchImpl={createOfflineFetch()}
      />,
    );
    await waitFor(() => {
      expect(document.querySelector(".workspace-layer")).toBeTruthy();
    });
    const touchWsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    fireEvent.wheel(touchWsLayer, {
      deltaX: 16,
      deltaY: 12,
      deltaMode: 0,
      ctrlKey: false,
      metaKey: false,
      clientX: 400,
      clientY: 300,
    });
    expect(document.querySelector("[data-wheel-detect-toast]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    expect(document.querySelector('[data-canvas-wheel-settings="true"]')).toBeNull();
  });

  it("[Round 2 P1-4/P1-5/P2-6] captures/releases pointer & cleans up on window.blur during sidebar resize, supports keyboard ArrowLeft/ArrowRight/Enter resize, and keeps .hud--sys reachable at 768-1099px", async () => {
    installViewportMock(1440, 900);
    const storage = new MemoryStorage({ clientId: "v08-m1-r2-resize" });
    const first = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const rootEl = document.querySelector<HTMLElement>(".spatial-root") as HTMLElement;
    const handle = panel.querySelector<HTMLElement>(
      '[data-right-panel-resize="true"]',
    ) as HTMLElement;

    // P2-6: Separator keyboard accessibility attributes
    expect(handle.getAttribute("tabindex")).toBe("0");
    expect(handle.getAttribute("aria-valuemin")).toBe("320");
    expect(handle.getAttribute("aria-valuemax")).toBe("560");
    expect(handle.getAttribute("aria-valuenow")).toBe("374");

    // P1-4: setPointerCapture on pointerdown & releasePointerCapture on pointerup + window.blur cleanup
    let capturedId: number | null = null;
    const setCaptureMock = vi.fn((pid: number) => {
      capturedId = pid;
    });
    const hasCaptureMock = vi.fn((pid: number) => capturedId === pid);
    const releaseCaptureMock = vi.fn((pid: number) => {
      if (capturedId === pid) capturedId = null;
    });
    handle.setPointerCapture = setCaptureMock;
    handle.hasPointerCapture = hasCaptureMock;
    handle.releasePointerCapture = releaseCaptureMock;

    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 1058,
      y: 8,
      width: 374,
      height: 884,
      top: 8,
      right: 1432,
      bottom: 892,
      left: 1058,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(handle, {
      button: 0,
      pointerId: 11,
      pointerType: "mouse",
      clientX: 1058,
      clientY: 400,
    });
    // Deferred until pointermove exceeds 2px threshold so native click/dblclick stay intact
    expect(setCaptureMock).not.toHaveBeenCalled();
    expect(panel.classList.contains("is-resizing")).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);

    // Sub-threshold 2px jitter must NOT capture pointer or enter resizing state
    fireEvent.pointerMove(window, { pointerId: 11, clientX: 1056, clientY: 400 });
    expect(setCaptureMock).not.toHaveBeenCalled();
    expect(panel.classList.contains("is-resizing")).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);

    // Move by 26px left (> 2px threshold: 374 -> 400) -> captures pointer & adds resizing classes, then trigger window blur
    fireEvent.pointerMove(window, { pointerId: 11, clientX: 1032, clientY: 400 });
    expect(setCaptureMock).toHaveBeenCalledWith(11);
    expect(panel.classList.contains("is-resizing")).toBe(true);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(releaseCaptureMock).toHaveBeenCalledWith(11);
    expect(panel.classList.contains("is-resizing")).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("400px");
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe("400");

    // Subsequent pointermove after blur must NOT alter width
    fireEvent.pointerMove(window, { pointerId: 11, clientX: 900, clientY: 400 });
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("400px");

    // P2-6: Keyboard ArrowLeft (+16px), ArrowRight (-16px), Enter (reset)
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("416px");
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe("416");
    expect(handle.getAttribute("aria-valuenow")).toBe("416");

    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("400px");
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe("400");
    expect(handle.getAttribute("aria-valuenow")).toBe("400");

    fireEvent.keyDown(handle, { key: "Enter" });
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("");
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
    expect(handle.getAttribute("aria-valuenow")).toBe("374");

    // P1-5: Narrow desktop/tablet (768-1099px): .hud--sys shifts with is-panel-shifted, is NOT hidden/inert, and Settings opens
    first.unmount();
    installViewportMock(900, 800);
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );
    const chatBtn = document.querySelector<HTMLElement>('[data-unified-panel="true"]')
      ? null
      : await screen.findByRole("button", { name: "对话" });
    if (chatBtn) fireEvent.click(chatBtn);

    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
    });
    const hudSys = document.querySelector<HTMLElement>("[data-hud-sys]");
    expect(hudSys).toBeTruthy();
    expect(hudSys?.classList.contains("is-panel-shifted")).toBe(true);
    expect(hudSys?.classList.contains("is-tablet-panel-hidden")).toBe(false);
    expect(hudSys?.hasAttribute("inert")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(document.querySelector('[data-settings-modal="true"]')).toBeTruthy();
  });

  it("[Round 2 P1-1/P1-2/P2-2/P2-3/P2-4/P2-5] prevents Safari noop ctrl-wheel page zoom, resets Safari session on blur/visibilitychange, uses shouldAllowNativeWheelScroll for Safari gestures, live-updates toast on device switch, syncs storage across tabs, and updates Canvas hint copy", async () => {
    const viewportMock = installViewportMock(1440, 900);
    const storage = new MemoryStorage({ clientId: "v08-m1-r2-wheel" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const worldEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(el?.style.transform).toContain("scale(");
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const rootEl = document.querySelector<HTMLElement>(".spatial-root") as HTMLElement;

    // P2-5: Updated Settings -> Canvas interaction hint copy
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    expect(
      document.querySelector('[data-canvas-interaction-hint="true"]')?.textContent?.trim(),
    ).toBe("触控板双指平移/捏合缩放 · 鼠标滚轮缩放/拖动画布平移 · 双击空白处新建卡片");
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // P1-1 & P1-2: Safari gesturestart activates suppression -> concurrent ctrlKey wheel hits noop AND STILL calls preventDefault()
    const beforeSafariZoom = parseWorldTransform(worldEl).zoom;
    const gestureStartEv = new Event("gesturestart", { bubbles: true, cancelable: true });
    Object.defineProperty(gestureStartEv, "scale", { value: 1 });
    Object.defineProperty(gestureStartEv, "rotation", { value: 0 });
    act(() => {
      wsLayer.dispatchEvent(gestureStartEv);
    });
    expect(gestureStartEv.defaultPrevented).toBe(true);

    // P2-3: gesturestart detected trackpad and showed 6s toast
    expect(document.querySelector('[data-wheel-detect-toast="trackpad"]')).toBeTruthy();

    const concurrentCtrlWheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -20,
      ctrlKey: true,
      clientX: 480,
      clientY: 320,
    });
    act(() => {
      wsLayer.dispatchEvent(concurrentCtrlWheel);
    });
    expect(concurrentCtrlWheel.defaultPrevented).toBe(true);
    expect(parseWorldTransform(worldEl).zoom).toBeCloseTo(beforeSafariZoom, 4);

    // P1-2: window.blur resets Safari gesture session even if gestureend never fired -> ctrlKey wheel zooms again
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    const afterBlurWheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -20,
      ctrlKey: true,
      clientX: 480,
      clientY: 320,
    });
    act(() => {
      wsLayer.dispatchEvent(afterBlurWheel);
    });
    expect(afterBlurWheel.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(parseWorldTransform(worldEl).zoom).toBeGreaterThan(beforeSafariZoom * 1.05);
    });

    // P1-2: document visibilitychange also resets Safari gesture session cleanly
    const zoomBeforeVis = parseWorldTransform(worldEl).zoom;
    const gestureStart2 = new Event("gesturestart", { bubbles: true, cancelable: true });
    Object.defineProperty(gestureStart2, "scale", { value: 1 });
    act(() => {
      wsLayer.dispatchEvent(gestureStart2);
      document.dispatchEvent(new Event("visibilitychange"));
      wsLayer.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY: -20,
          ctrlKey: true,
          clientX: 480,
          clientY: 320,
        }),
      );
    });
    await waitFor(() => {
      expect(parseWorldTransform(worldEl).zoom).toBeGreaterThan(zoomBeforeVis * 1.05);
    });

    // P2-3: While 6s toast is still visible, switching input to discrete mouse live-updates toast copy & switch button
    act(() => {
      wsLayer.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaMode: 1,
          deltaY: -3,
          clientX: 480,
          clientY: 320,
        }),
      );
    });
    const liveUpdatedToast = document.querySelector<HTMLElement>(
      '[data-wheel-detect-toast="mouse"]',
    );
    expect(liveUpdatedToast).toBeTruthy();
    expect(liveUpdatedToast?.textContent).toContain("已识别为鼠标：滚轮缩放，按住空白拖动平移");
    expect(liveUpdatedToast?.querySelector('[data-wheel-toast-switch="trackpad"]')).toBeTruthy();

    // P2-3: Switching into mobile viewport immediately dismisses active wheel detection toast
    act(() => {
      viewportMock.setMobileMatches(true);
    });
    await waitFor(() => {
      expect(document.querySelector("[data-wheel-detect-toast]")).toBeNull();
    });
    act(() => {
      viewportMock.setMobileMatches(false);
    });

    // P2-4: Safari gesturestart/gesturechange on native scroll exclusion target (.card__expanded-body) calls preventDefault() without zooming canvas
    const expandedBody = document.createElement("div");
    expandedBody.className = "card__expanded-body";
    wsLayer.appendChild(expandedBody);
    const zoomBeforeExcluded = parseWorldTransform(worldEl).zoom;
    const excludedGestureStart = new Event("gesturestart", { bubbles: true, cancelable: true });
    Object.defineProperty(excludedGestureStart, "scale", { value: 1 });
    const excludedGestureChange = new Event("gesturechange", { bubbles: true, cancelable: true });
    Object.defineProperty(excludedGestureChange, "scale", { value: 1.5 });
    act(() => {
      expandedBody.dispatchEvent(excludedGestureStart);
      expandedBody.dispatchEvent(excludedGestureChange);
    });
    expect(excludedGestureStart.defaultPrevented).toBe(true);
    expect(excludedGestureChange.defaultPrevented).toBe(true);
    expect(parseWorldTransform(worldEl).zoom).toBeCloseTo(zoomBeforeExcluded, 4);
    expandedBody.remove();

    // P2-2: Cross-tab storage event syncs RIGHT_PANEL_WIDTH_STORAGE_KEY and CANVAS_WHEEL_* keys
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: RIGHT_PANEL_WIDTH_STORAGE_KEY,
          newValue: "492",
        }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: CANVAS_WHEEL_MODE_STORAGE_KEY,
          newValue: "trackpad",
        }),
      );
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: CANVAS_WHEEL_DETECTED_STORAGE_KEY,
          newValue: "trackpad",
        }),
      );
    });
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("492px");
    // Mode change via storage also dismisses any active detection toast
    expect(document.querySelector("[data-wheel-detect-toast]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    expect(
      document.querySelector('[data-wheel-mode-option="trackpad"]')?.getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("hotfix regression: never calls preventDefault on resize handle pointerdown, resets width on full pointerdown->pointerup->pointerdown->pointerup->dblclick chain without creating canvas cards or leaving chat tab, and preserves >2px drag capture/persist/blur cleanup", async () => {
    installViewportMock(1440, 900);
    localStorage.setItem(RIGHT_PANEL_WIDTH_STORAGE_KEY, "480");

    const storage = new MemoryStorage({ clientId: "v08-hotfix-resize-dblclick" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const openChatBtn = document.querySelector<HTMLElement>('[data-unified-panel="true"]')
      ? null
      : await screen.findByRole("button", { name: "对话" });
    if (openChatBtn) {
      fireEvent.click(openChatBtn);
    }

    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const rootEl = document.querySelector<HTMLElement>(".spatial-root") as HTMLElement;
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const handle = panel.querySelector<HTMLElement>(
      '[data-right-panel-resize="true"]',
    ) as HTMLElement;

    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("480px");
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe("480");

    let capturedId: number | null = null;
    const setCaptureMock = vi.fn((pid: number) => {
      capturedId = pid;
    });
    const hasCaptureMock = vi.fn((pid: number) => capturedId === pid);
    const releaseCaptureMock = vi.fn((pid: number) => {
      if (capturedId === pid) capturedId = null;
    });
    handle.setPointerCapture = setCaptureMock;
    handle.hasPointerCapture = hasCaptureMock;
    handle.releasePointerCapture = releaseCaptureMock;

    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 952,
      y: 8,
      width: 480,
      height: 884,
      top: 8,
      right: 1432,
      bottom: 892,
      left: 952,
      toJSON: () => ({}),
    });

    const cardCountBefore = document.querySelectorAll(".workspace-layer .card").length;

    // 1 & 2. Full real double-click chain: pointerdown -> pointerup -> pointerdown -> pointerup -> dblclick (no movement)
    const pointerDown1 = createEvent.pointerDown(handle, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 31,
      pointerType: "mouse",
      clientX: 952,
      clientY: 400,
    });
    fireEvent(handle, pointerDown1);
    expect(pointerDown1.defaultPrevented).toBe(false);
    expect(setCaptureMock).not.toHaveBeenCalled();
    expect(panel.classList.contains("is-resizing")).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);

    fireEvent.pointerUp(window, { pointerId: 31, clientX: 952, clientY: 400 });
    fireEvent.click(handle, { clientX: 952, clientY: 400 });

    const pointerDown2 = createEvent.pointerDown(handle, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 32,
      pointerType: "mouse",
      clientX: 952,
      clientY: 400,
    });
    fireEvent(handle, pointerDown2);
    expect(pointerDown2.defaultPrevented).toBe(false);
    expect(setCaptureMock).not.toHaveBeenCalled();

    fireEvent.pointerUp(window, { pointerId: 32, clientX: 952, clientY: 400 });
    fireEvent.click(handle, { clientX: 952, clientY: 400 });

    // Double-click resets width to default, clears localStorage, keeps chat mode, and spawns zero canvas cards
    fireEvent.doubleClick(handle, { clientX: 952, clientY: 400 });

    await waitFor(() => {
      expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
      expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("");
    });
    expect(handle.getAttribute("aria-valuenow")).toBe("374");
    expect(document.querySelectorAll(".workspace-layer .card").length).toBe(cardCountBefore);
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");

    // Canvas blank-dblclick guard also explicitly ignores [data-right-panel-resize] targets even if dispatched inside workspace layer
    const proxyHandle = document.createElement("div");
    proxyHandle.setAttribute("data-right-panel-resize", "true");
    wsLayer.appendChild(proxyHandle);
    fireEvent.doubleClick(proxyHandle, { bubbles: true, clientX: 952, clientY: 400 });
    proxyHandle.remove();
    expect(document.querySelectorAll(".workspace-layer .card").length).toBe(cardCountBefore);
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");

    // 3. Zero-displacement or <=2px micro-jitter drag does NOT persist width; >2px real drag captures, updates --right-panel-w, persists, and cleans up on pointerup & window.blur
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 1058,
      y: 8,
      width: 374,
      height: 884,
      top: 8,
      right: 1432,
      bottom: 892,
      left: 1058,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(handle, {
      button: 0,
      pointerId: 41,
      pointerType: "mouse",
      clientX: 1058,
      clientY: 400,
    });
    fireEvent.pointerMove(window, { pointerId: 41, clientX: 1056, clientY: 400 });
    fireEvent.pointerUp(window, { pointerId: 41, clientX: 1056, clientY: 400 });
    expect(setCaptureMock).not.toHaveBeenCalled();
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBeNull();
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("");

    // Real drag exceeding 2px threshold -> setPointerCapture, RAF update, releasePointerCapture & persist on pointerup
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    fireEvent.pointerDown(handle, {
      button: 0,
      pointerId: 42,
      pointerType: "mouse",
      clientX: 1058,
      clientY: 400,
    });
    fireEvent.pointerMove(window, { pointerId: 42, clientX: 998, clientY: 400 });
    expect(setCaptureMock).toHaveBeenCalledWith(42);
    expect(panel.classList.contains("is-resizing")).toBe(true);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(true);
    for (const cb of rafCallbacks.splice(0, rafCallbacks.length)) {
      cb(16);
    }
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("434px");

    fireEvent.pointerUp(window, { pointerId: 42, clientX: 998, clientY: 400 });
    expect(releaseCaptureMock).toHaveBeenCalledWith(42);
    expect(panel.classList.contains("is-resizing")).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe("434");

    // Drag interrupted by window.blur -> releases pointer capture, removes classes, and cleans up listeners
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      x: 998,
      y: 8,
      width: 434,
      height: 884,
      top: 8,
      right: 1432,
      bottom: 892,
      left: 998,
      toJSON: () => ({}),
    });
    fireEvent.pointerDown(handle, {
      button: 0,
      pointerId: 43,
      pointerType: "mouse",
      clientX: 998,
      clientY: 400,
    });
    fireEvent.pointerMove(window, { pointerId: 43, clientX: 968, clientY: 400 });
    expect(setCaptureMock).toHaveBeenCalledWith(43);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(releaseCaptureMock).toHaveBeenCalledWith(43);
    expect(panel.classList.contains("is-resizing")).toBe(false);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(false);
    expect(rootEl.style.getPropertyValue("--right-panel-w")).toBe("464px");
    expect(localStorage.getItem(RIGHT_PANEL_WIDTH_STORAGE_KEY)).toBe("464");
  });
});
