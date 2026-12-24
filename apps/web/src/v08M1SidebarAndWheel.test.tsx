import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type BrainstormAppliedSummary,
  createChatMessage,
  createNoteNode,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
      let matches = false;
      if (query.includes("max-width: 767px")) {
        matches = width <= 767;
      } else if (query.includes("hover: none") && query.includes("pointer: coarse")) {
        matches = Boolean(options.pureTouch);
      }
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      };
    }),
  });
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

    // Pointerdown on handle -> drag left by 100px (374 -> 474px)
    fireEvent.pointerDown(handle as HTMLElement, {
      button: 0,
      pointerId: 7,
      pointerType: "mouse",
      clientX: 1058,
      clientY: 400,
    });
    expect(panel.classList.contains("is-resizing")).toBe(true);
    expect(document.body.classList.contains("is-panel-resizing")).toBe(true);

    // During pointermove: NOT persisted to localStorage yet (zero per-frame React setState commit), RAF updates CSS var
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 958, clientY: 400 });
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
    const { container } = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes: [n1, n2],
          messages: [olderAi, newerAi],
          onLocateNodes,
        })}
      />,
    );

    // 1. Desktop shortcut hint row hidden by default, revealed on focus, hidden on blur
    const hints = container.querySelector<HTMLElement>(".brainstorm-chat__hints");
    expect(hints).toBeTruthy();
    expect(hints?.getAttribute("data-chat-hints-visible")).toBe("false");
    expect(hints?.classList.contains("is-visible")).toBe(false);

    const textarea = within(container).getByLabelText("Brainstorm 对话输入框");
    fireEvent.focus(textarea);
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
});
