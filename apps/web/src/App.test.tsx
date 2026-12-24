import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createAiBranchNode, createSourceSelection } from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Profiler } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { createCamera } from "./canvas/camera.js";
import { LOCAL_TRIAL_STORAGE_KEY } from "./components/AuthGateModal.js";
import { findReadingCardId } from "./components/SpatialApp.js";
import { UnifiedRightPanel } from "./components/UnifiedRightPanel.js";
import { expandCardOnCanvas, openCardInSidebar } from "./test/panelHelpers.js";

function mockBrowserSelection(targetNode: Node, text: string) {
  const range = {
    commonAncestorContainer: targetNode,
    getBoundingClientRect: () => ({
      left: 200,
      top: 180,
      right: 340,
      bottom: 200,
      width: 140,
      height: 20,
      x: 200,
      y: 180,
      toJSON: () => ({}),
    }),
  } as unknown as Range;

  const selection = {
    rangeCount: 1,
    isCollapsed: false,
    toString: () => text,
    getRangeAt: () => range,
    removeAllRanges: vi.fn(),
  } as unknown as Selection;

  vi.spyOn(window, "getSelection").mockReturnValue(selection);
  return selection;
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
  vi.useFakeTimers();
  window.history.replaceState({}, "", "/");
  window.localStorage.setItem(LOCAL_TRIAL_STORAGE_KEY, "1");
  document.documentElement.dataset.theme = "paper";
  // JSDOM does not implement Canvas 2D context natively; return null cleanly so Canvas2DRenderer no-ops.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Phase 0 Spatial Prototype UI behaviors", () => {
  it("hides ?lab=1 tuning panel by default and reveals it when ?lab=1 is set", () => {
    const { unmount } = render(<App />);
    expect(screen.queryByRole("complementary", { name: "手感实验调参面板" })).toBeNull();
    unmount();

    window.history.replaceState({}, "", "/?lab=1");
    render(<App />);
    expect(screen.getByRole("complementary", { name: "手感实验调参面板" })).toBeTruthy();
  });

  it("toggles Paper Light and Starfield Dark themes cleanly via unified Settings modal and document data-theme", () => {
    render(<App />);
    expect(document.documentElement.dataset.theme).toBe("paper");

    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "外观" }));
    fireEvent.click(screen.getByRole("button", { name: "星图" }));
    expect(document.documentElement.dataset.theme).toBe("star");

    fireEvent.click(screen.getByRole("button", { name: "纸白" }));
    expect(document.documentElement.dataset.theme).toBe("paper");
  });

  it("creates a new floating document-card canvas inline in the Atlas macro overview", () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const input = screen.getByRole("textbox", { name: "新画布名称" });
    fireEvent.change(input, { target: { value: "具身认知实验" } });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });

    expect(screen.getByRole("treeitem", { name: "具身认知实验" })).toBeTruthy();
  });

  it("reveals floating selection bar on AI card text selection and spawns linked branch, new question, and todo task", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);

    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]');
    expect(cardA).toBeTruthy();
    openCardInSidebar(cardA as HTMLElement);

    const cardBody = document.querySelector('[data-card-body-id="A"]');
    expect(cardBody).toBeTruthy();
    const paragraph = cardBody?.querySelector("p");
    expect(paragraph).toBeTruthy();

    // 1. Select text -> floating bar appears after 120ms -> click "追问分支"
    mockBrowserSelection(paragraph as Node, "启动阈值");
    fireEvent.mouseUp(paragraph as Node);
    act(() => {
      vi.advanceTimersByTime(140);
    });

    const toolbar = screen.getByRole("toolbar", { name: "划词操作" });
    expect(toolbar).toBeTruthy();
    const branchBtn = screen.getByRole("button", { name: /追问分支/ });
    const newBtn = screen.getByRole("button", { name: /另开问题/ });
    const todoBtn = screen.getByRole("button", { name: /转待办/ });
    expect(branchBtn).toBeTruthy();
    expect(newBtn).toBeTruthy();
    expect(todoBtn).toBeTruthy();

    const cardIdsBefore = new Set(
      Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]")).map(
        (el) => el.dataset.nodeId ?? "",
      ),
    );
    fireEvent.click(branchBtn);

    const cardsAfterBranch = Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]"));
    expect(cardsAfterBranch).toHaveLength(cardIdsBefore.size + 1);
    const spawnedChildCard = cardsAfterBranch.find(
      (el) => !cardIdsBefore.has(el.dataset.nodeId ?? ""),
    ) as HTMLElement;
    expect(spawnedChildCard).toBeTruthy();
    openCardInSidebar(spawnedChildCard);
    expect(screen.getByText(/↳ “启动阈值”/)).toBeTruthy();

    // Re-select card A in panel to test "另开问题" and "转待办"
    openCardInSidebar(document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement);
    const bodyForNew = document
      .querySelector('[data-card-body-id="A"]')
      ?.querySelector("p") as Node;

    // 2. Select text -> click "另开问题" spawns an independent AI note card
    mockBrowserSelection(bodyForNew, "新奇事物");
    fireEvent.mouseUp(bodyForNew);
    act(() => {
      vi.advanceTimersByTime(140);
    });
    fireEvent.click(screen.getByRole("button", { name: /另开问题/ }));
    expect(document.querySelectorAll("[data-node-id]").length).toBe(cardsAfterBranch.length + 1);

    // Re-select card A in panel for "转待办"
    openCardInSidebar(document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement);
    const bodyForTodo = document
      .querySelector('[data-card-body-id="A"]')
      ?.querySelector("p") as Node;

    // 3. Select text -> click "转待办" adds task item to timeline card
    mockBrowserSelection(bodyForTodo, "基线多巴胺信号");
    fireEvent.mouseUp(bodyForTodo);
    act(() => {
      vi.advanceTimersByTime(140);
    });
    fireEvent.click(screen.getByRole("button", { name: /转待办/ }));
    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement);
    expect(screen.getByText("基线多巴胺信号")).toBeTruthy();
  });

  it("exits workspace back to Atlas when pressing Escape", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector('[data-view-mode="exiting"]')).toBeTruthy();
  });

  it("runs concurrent mock streaming across multiple forked branches simultaneously", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);

    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    expect(cardA).toBeTruthy();
    openCardInSidebar(cardA);

    // Spawn first follow-up from UnifiedRightPanel bottom composer
    const composer1 = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    fireEvent.change(composer1, { target: { value: "并行问题甲：如何量化专注？" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    // Re-select card A and spawn second concurrent follow-up
    openCardInSidebar(document.querySelector('[data-node-id="A"]') as HTMLElement);
    const composer2 = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    fireEvent.change(composer2, { target: { value: "并行问题乙：环境如何降噪？" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    // Both new branches should immediately be mounted in streaming state
    const streamingCards = Array.from(document.querySelectorAll<HTMLElement>(".card.is-streaming"));
    expect(streamingCards.length).toBeGreaterThanOrEqual(2);
    const streamingIds = streamingCards.map((el) => el.dataset.nodeId ?? "");

    // Advance mock stream ticks and verify both concurrent branches accumulate generated text
    act(() => {
      vi.advanceTimersByTime(800);
    });

    const expandedTexts: string[] = [];
    for (const id of streamingIds) {
      const el = document.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
      if (el) {
        expandCardOnCanvas(el);
        expandedTexts.push(el.textContent ?? "");
      }
    }
    expect(
      expandedTexts.some((text) => text.includes("并行问题甲") && text.includes("并行思路")),
    ).toBe(true);
    expect(
      expandedTexts.some((text) => text.includes("并行问题乙") && text.includes("并行思路")),
    ).toBe(true);
  });

  it("toggles timeline task checkboxes and creates new free notes interactively", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);

    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement);
    const todoCheckbox = screen.getByRole("checkbox", { name: /设计番茄钟对照实验/ });
    expect(todoCheckbox.getAttribute("aria-checked")).toBe("false");

    // todo -> doing (mixed)
    fireEvent.click(todoCheckbox);
    expect(todoCheckbox.getAttribute("aria-checked")).toBe("mixed");

    // doing -> done (true)
    fireEvent.click(todoCheckbox);
    expect(todoCheckbox.getAttribute("aria-checked")).toBe("true");

    // Create a new free note card via bottom-left dock picker
    const notesBefore = document.querySelectorAll('[data-node-kind="note"]').length;
    fireEvent.click(screen.getByRole("button", { name: "选择新建卡片类型" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /笔记/ }));
    const notesAfter = document.querySelectorAll('[data-node-kind="note"]').length;
    expect(notesAfter).toBe(notesBefore + 1);
  });

  it("does not re-render SpatialApp on repeated wheel/gesture ticks within the same visibility bucket and updates visible cards on pan/resize", () => {
    let renderCount = 0;
    const onRender = () => {
      renderCount += 1;
    };

    render(
      <Profiler id="spatial-app" onRender={onRender}>
        <App initialWorkspaceId="ws-hub-0" />
      </Profiler>,
    );

    // Flush initial mount effects and record baseline render count
    act(() => {
      vi.advanceTimersByTime(32);
    });
    const baselineRenders = renderCount;

    const wsLayer = document.querySelector(".workspace-layer") as HTMLDivElement;
    expect(wsLayer).toBeTruthy();

    // Dispatch 12 wheel pan + pinch-zoom ticks keeping the same cards in viewport + 200px overscan buffer
    for (let i = 0; i < 6; i += 1) {
      fireEvent.wheel(wsLayer, { deltaX: 2, deltaY: 2, ctrlKey: false });
      fireEvent.wheel(wsLayer, {
        deltaX: 0,
        deltaY: -1,
        ctrlKey: true,
        clientX: 640,
        clientY: 400,
      });
    }
    act(() => {
      vi.advanceTimersByTime(100);
    });

    // Zero per-frame React re-renders!
    expect(renderCount).toBe(baselineRenders);

    // Pan off-screen past 200px buffer via blank-canvas pointer drag -> card A becomes a placeholder via RAF visibility sync
    fireEvent.pointerDown(wsLayer, { clientX: 1300, clientY: 400, button: 0, pointerId: 9 });
    fireEvent.pointerMove(wsLayer, { clientX: 100, clientY: 400, button: 0, pointerId: 9 });
    fireEvent.pointerUp(wsLayer, { clientX: 100, clientY: 400, button: 0, pointerId: 9 });
    act(() => {
      vi.advanceTimersByTime(50);
    });
    expect(document.querySelector('[data-node-id="A"]')).toBeNull();
    expect(document.querySelectorAll(".card--placeholder").length).toBeGreaterThan(0);

    // Fling back via inertial pointer drag (drag +200px leaves card A still off-screen;
    // inertial coasting then carries it into the viewport + 200px buffer via RAF!)
    fireEvent.pointerDown(wsLayer, { clientX: 100, clientY: 400, pointerId: 1 });
    act(() => {
      vi.advanceTimersByTime(25);
    });
    fireEvent.pointerMove(wsLayer, { clientX: 300, clientY: 400, pointerId: 1 });
    fireEvent.pointerUp(wsLayer, { clientX: 300, clientY: 400, pointerId: 1 });
    expect(document.querySelector('[data-node-id="A"]')).toBeNull();

    // Advance RAF frames so inertial coasting brings card A back into viewport + 200px buffer
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();

    // Also verify window resize triggers visibility sync cleanly
    act(() => {
      window.dispatchEvent(new Event("resize"));
      vi.advanceTimersByTime(32);
    });
    expect(document.querySelectorAll('[data-node-kind="ai_branch"]').length).toBeGreaterThan(0);
  });

  it("clears active selection on wheel, Escape, and blank-canvas click without deadlocking", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]');
    expect(cardA).toBeTruthy();
    openCardInSidebar(cardA as HTMLElement);
    const cardBody = document.querySelector('[data-card-body-id="A"]');
    const paragraph = cardBody?.querySelector("p") as Node;
    const wsLayer = document.querySelector(".workspace-layer") as HTMLDivElement;

    const triggerSelection = (text: string) => {
      mockBrowserSelection(paragraph, text);
      fireEvent.mouseUp(paragraph);
      act(() => {
        vi.advanceTimersByTime(140);
      });
      expect(screen.getByRole("toolbar", { name: "划词操作" })).toBeTruthy();
    };

    // 1. Wheel clears selection
    triggerSelection("启动阈值");
    fireEvent.wheel(wsLayer, { deltaX: 10, deltaY: 10 });
    expect(screen.queryByRole("toolbar", { name: "划词操作" })).toBeNull();

    // 2. Escape clears selection (and stays in workspace)
    triggerSelection("新奇事物");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("toolbar", { name: "划词操作" })).toBeNull();
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // 3. Blank canvas click clears selection
    triggerSelection("基线多巴胺信号");
    fireEvent.pointerDown(wsLayer, { clientX: 10, clientY: 10 });
    expect(screen.queryByRole("toolbar", { name: "划词操作" })).toBeNull();
  });

  it("does NOT exit child workspace when pressing Escape inside UnifiedRightPanel or NoteCard inputs", () => {
    render(<App initialWorkspaceId="ws-hub-0" />);
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // 1. Open card A in UnifiedRightPanel, focus follow-up textarea and press Escape -> blurs input without leaving workspace
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    const composerTextarea = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    composerTextarea.focus();
    fireEvent.keyDown(composerTextarea, { key: "Escape" });
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // Escape collapses expanded floating card and closes panel -> still in workspace
    fireEvent.keyDown(window, { key: "Escape" });
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // 2. Double-click NoteCard to enter unified editor, focus it, and press Escape -> exits edit without leaving workspace
    const cardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    expect(cardD).toBeTruthy();
    fireEvent.doubleClick(cardD);
    const noteEditor = screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement;
    noteEditor.focus();
    expect(document.activeElement).toBe(noteEditor);
    fireEvent.keyDown(noteEditor, { key: "Escape" });

    expect(cardD.getAttribute("data-editing")).toBe("false");
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
  });

  it("identifies the visible reading card closest to viewport center", () => {
    const cam = createCamera(0, 0, 1);
    const nodes = [
      createAiBranchNode({ id: "left", workspaceId: "ws", x: 0, y: 200, width: 300, prompt: "L" }),
      createAiBranchNode({
        id: "center",
        workspaceId: "ws",
        x: 490,
        y: 300,
        width: 300,
        prompt: "C",
      }),
      createAiBranchNode({
        id: "offscreen",
        workspaceId: "ws",
        x: 3000,
        y: 300,
        width: 300,
        prompt: "O",
      }),
    ];
    const heights = new Map<string, number>([
      ["left", 200],
      ["center", 200],
      ["offscreen", 200],
    ]);

    expect(findReadingCardId(nodes, heights, cam, 1280, 800)).toBe("center");
  });

  it("highlights exact-span anchors even when the quoted phrase repeats across the card body", () => {
    const content = "多巴胺信号驱动探索。\n\n当多巴胺信号增强时，注意力更聚焦。";
    const secondStart = content.lastIndexOf("多巴胺信号");
    const node = createAiBranchNode({
      id: "parent-repeat",
      workspaceId: "ws-1",
      prompt: "重复短语测试",
      content,
    });
    const sel = createSourceSelection({
      sourceNodeId: "parent-repeat",
      quote: "多巴胺信号",
      startOffset: secondStart,
      endOffset: secondStart + "多巴胺信号".length,
      anchorIndex: 1,
    });

    render(
      <UnifiedRightPanel
        node={node}
        activeTab="detail"
        detailEditing="none"
        canvasEditingThisNode={false}
        anchors={[
          {
            targetNodeId: "child-second",
            quote: sel.quote,
            startOffset: sel.startOffset,
            endOffset: sel.endOffset,
            anchorIndex: 1,
          },
        ]}
        contextCrossLinkNodes={[]}
        availableModels={[]}
        activeTableCell={null}
        tableStreaming={false}
        tableAiError={null}
        lossyConversionHint={false}
        hasPreviousAiVersion={false}
        onSelectTab={vi.fn()}
        onChangeDetailEditing={vi.fn()}
        onSwitchFromCanvasToPanelEdit={vi.fn()}
        onClose={vi.fn()}
        onLocateCard={vi.fn()}
        onEnterCanvasEdit={vi.fn()}
        onToggleRoot={vi.fn()}
        onConvertKind={vi.fn()}
        onSwitchAiModel={vi.fn()}
        onUpdateNote={vi.fn()}
        onUpdateUserPrompt={vi.fn()}
        onUpdateAiAnswer={vi.fn()}
        onUpdateKeyPoints={vi.fn()}
        onExtractKeyPoints={vi.fn()}
        onAskAi={vi.fn()}
        onAbortStream={vi.fn()}
        onRetryAi={vi.fn()}
        onForkWithModel={vi.fn()}
        onRestorePreviousAiVersion={vi.fn()}
        onDeleteAiAnswer={vi.fn()}
        onSubmitFollowUp={vi.fn()}
        onUpdateTable={vi.fn()}
        onGenerateTableWithAi={vi.fn()}
        onAbortTableStream={vi.fn()}
        onUpdateTimelineHeader={vi.fn()}
        onUpdateTimelineRange={vi.fn()}
        onUpdateTimelineLane={vi.fn()}
        onToggleTaskStatus={vi.fn()}
        onAddTimelineTask={vi.fn()}
        onJumpToNode={vi.fn()}
        onHighlightEdge={vi.fn()}
        onDeleteNode={vi.fn()}
      />,
    );

    const paragraphs = document.querySelectorAll('[data-card-body-id="parent-repeat"] p');
    expect(paragraphs.length).toBe(2);
    // First paragraph must NOT contain the anchor button; second paragraph MUST contain it!
    expect(paragraphs[0]?.querySelector('[data-anchor-to="child-second"]')).toBeNull();
    expect(paragraphs[1]?.querySelector('[data-anchor-to="child-second"]')).toBeTruthy();
  });

  it("subscribes to prefers-reduced-motion matchMedia changes and unsubscribes cleanly on unmount", () => {
    let changeListener: ((event: MediaQueryListEvent) => void) | null = null;
    const addEventListener = vi.fn((event: string, listener: (ev: MediaQueryListEvent) => void) => {
      if (event === "change") {
        changeListener = listener;
      }
    });
    const removeEventListener = vi.fn();

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addEventListener,
      removeEventListener,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as unknown as typeof window.matchMedia;

    try {
      const { unmount } = render(<App />);
      expect(document.body.classList.contains("reduced-motion")).toBe(false);
      expect(addEventListener).toHaveBeenCalledWith("change", expect.any(Function));

      act(() => {
        changeListener?.({ matches: true } as MediaQueryListEvent);
      });
      expect(document.body.classList.contains("reduced-motion")).toBe(true);

      act(() => {
        changeListener?.({ matches: false } as MediaQueryListEvent);
      });
      expect(document.body.classList.contains("reduced-motion")).toBe(false);

      unmount();
      expect(removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("enforces zero hardcoded color literals (hex/rgb/rgba/hsl/hsla/oklch/color-mix) outside apps/web/src/themes/", () => {
    const srcDir = dirname(fileURLToPath(import.meta.url));
    const files = walkFiles(srcDir).filter(
      (file) =>
        /\.(ts|tsx|css)$/.test(file) &&
        !file.endsWith(".test.ts") &&
        !file.endsWith(".test.tsx") &&
        !relative(srcDir, file).startsWith("themes/"),
    );

    const forbiddenColorPattern = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|color-mix)\s*\(/i;
    const violations: string[] = [];

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      if (forbiddenColorPattern.test(content)) {
        violations.push(relative(srcDir, file));
      }
    }

    expect(violations).toEqual([]);
  });

  it("places '追问分支', '另开问题', and new note cards with zero intersection against A, C, and all existing cards after cooldown and streaming", () => {
    const offsetHeightSpy = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        const kind = this.dataset?.nodeKind;
        if (kind === "ai_branch") return 42;
        if (kind === "note") return 40;
        if (kind === "timeline_task") return 40;
        return 24;
      });

    try {
      render(<App initialWorkspaceId="ws-hub-0" />);

      const readCardRects = () => {
        const elements = Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]"));
        return elements.map((el) => {
          const x = Number.parseFloat(el.style.left);
          const y = Number.parseFloat(el.style.top);
          const width = Number.parseFloat(el.style.width);
          const height = el.offsetHeight;
          return { id: el.dataset.nodeId ?? "", x, y, width, height };
        });
      };

      const intersectionArea = (
        a: { x: number; y: number; width: number; height: number },
        b: { x: number; y: number; width: number; height: number },
      ) => {
        const dx = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
        const dy = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        return dx > 0 && dy > 0 ? dx * dy : 0;
      };

      const initialIds = new Set(readCardRects().map((r) => r.id));
      expect(initialIds.has("A")).toBe(true);
      expect(initialIds.has("C")).toBe(true);

      const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]');
      expect(cardA).toBeTruthy();
      openCardInSidebar(cardA as HTMLElement);
      const cardBody = document.querySelector('[data-card-body-id="A"]');
      const paragraph = cardBody?.querySelector("p") as Node;
      expect(paragraph).toBeTruthy();

      // 1. Trigger 「追问分支」 (parent = A)
      mockBrowserSelection(paragraph, "启动阈值");
      fireEvent.mouseUp(paragraph);
      act(() => {
        vi.advanceTimersByTime(140);
      });
      fireEvent.click(screen.getByRole("button", { name: /追问分支/ }));

      // Advance past 600ms post-selection cooldown and streaming completion
      act(() => {
        vi.advanceTimersByTime(3000);
      });

      // Re-open card A in panel for "另开问题"
      openCardInSidebar(document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement);
      const paragraph2 = document
        .querySelector('[data-card-body-id="A"]')
        ?.querySelector("p") as Node;
      expect(paragraph2).toBeTruthy();

      // 2. Trigger 「另开问题」 (parent = null, reference = A)
      mockBrowserSelection(paragraph2, "新奇事物");
      fireEvent.mouseUp(paragraph2);
      act(() => {
        vi.advanceTimersByTime(140);
      });
      fireEvent.click(screen.getByRole("button", { name: /另开问题/ }));

      act(() => {
        vi.advanceTimersByTime(3000);
      });

      // 3. Trigger 「笔记」 via bottom-left dock picker (viewport-centered independent free note)
      fireEvent.click(screen.getByRole("button", { name: "选择新建卡片类型" }));
      fireEvent.click(screen.getByRole("menuitem", { name: /笔记/ }));
      act(() => {
        vi.advanceTimersByTime(700);
      });

      const allRects = readCardRects();
      const newRects = allRects.filter((r) => !initialIds.has(r.id));
      expect(newRects).toHaveLength(3);
      expect(allRects.some((r) => r.id === "A")).toBe(true);
      expect(allRects.some((r) => r.id === "C")).toBe(true);

      for (const spawned of newRects) {
        for (const other of allRects) {
          if (spawned.id === other.id) continue;
          expect(
            intersectionArea(spawned, other),
            `Spawned card ${spawned.id} (${spawned.x},${spawned.y},${spawned.width}x${spawned.height}) overlapped ${other.id} (${other.x},${other.y},${other.width}x${other.height})`,
          ).toBe(0);
        }
      }
    } finally {
      offsetHeightSpy.mockRestore();
    }
  });
});
