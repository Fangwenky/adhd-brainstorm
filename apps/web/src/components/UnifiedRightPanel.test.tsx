import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskNode,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  UnifiedRightPanel,
  type UnifiedRightPanelHandle,
  type UnifiedRightPanelProps,
} from "./UnifiedRightPanel.js";

function makeProps(
  overrides: Partial<UnifiedRightPanelProps> & Pick<UnifiedRightPanelProps, "node">,
): UnifiedRightPanelProps {
  return {
    activeTab: "detail",
    detailEditing: "none",
    canvasEditingThisNode: false,
    anchors: [],
    contextCrossLinkNodes: [],
    availableModels: [
      { profileId: "p-1", name: "Claude", model: "claude-sonnet" },
      { profileId: "p-2", name: "OpenAI", model: "gpt-4o" },
    ],
    hasPreviousAiVersion: false,
    lossyConversionHint: false,
    tableStreaming: false,
    tableAiError: null,
    activeTableCell: null,
    demoHintVisible: false,
    onSelectTab: vi.fn(),
    onChangeDetailEditing: vi.fn(),
    onSwitchFromCanvasToPanelEdit: vi.fn(),
    onClose: vi.fn(),
    onLocateCard: vi.fn(),
    onEnterCanvasEdit: vi.fn(),
    onJumpToNode: vi.fn(),
    onHighlightEdge: vi.fn(),
    onConvertKind: vi.fn(),
    onToggleRoot: vi.fn(),
    onSwitchAiModel: vi.fn(),
    onUpdateNote: vi.fn(),
    onUpdateUserPrompt: vi.fn(),
    onUpdateAiAnswer: vi.fn(),
    onUpdateKeyPoints: vi.fn(),
    onExtractKeyPoints: vi.fn(),
    onAskAi: vi.fn(),
    onAbortStream: vi.fn(),
    onRetryAi: vi.fn(),
    onForkWithModel: vi.fn(),
    onRestorePreviousAiVersion: vi.fn(),
    onDeleteAiAnswer: vi.fn(),
    onSubmitFollowUp: vi.fn(),
    onUpdateTable: vi.fn(),
    onGenerateTableWithAi: vi.fn(),
    onAbortTableStream: vi.fn(),
    onUpdateTimelineRange: vi.fn(),
    onUpdateTimelineLane: vi.fn(),
    onAddTimelineTask: vi.fn(),
    onToggleTaskStatus: vi.fn(),
    onUpdateTimelineHeader: vi.fn(),
    onUpdateTimelineTask: vi.fn(),
    onDeleteTimelineTask: vi.fn(),
    onDeleteNode: vi.fn(),
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("UnifiedRightPanel (v0.4-M2 3-Tab Component Suite)", () => {
  it("renders 3 tabs (详情 / 要点 / 样式) for notes, hides 要点 for Table & Timeline, and renders unified ○/◉/⊞/■ glyphs", () => {
    const plainNote = createNoteNode({
      id: "n-plain",
      workspaceId: "ws-1",
      title: "普通手写笔记",
      content: "正文内容",
    });
    const { rerender } = render(<UnifiedRightPanel {...makeProps({ node: plainNote })} />);

    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.querySelector('[data-glyph-variant="note"]')).toBeTruthy();
    expect(
      within(panel)
        .getAllByRole("tab")
        .map((t) => t.textContent?.trim()),
    ).toEqual(["详情", "要点", "样式"]);

    // AI-answered note -> ◉ glyph + Points count badge
    const aiNote = createNoteNode({
      id: "n-ai",
      workspaceId: "ws-1",
      title: "多巴胺机制",
      prompt: "多巴胺如何驱动动机？",
      content: "多巴胺编码的是**奖赏预测误差**。",
      aiMeta: {
        providerId: "p-1",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "14:20",
        keyPoints: ["要点一", "要点二"],
        keyPointsSource: "stream",
      },
    });
    rerender(<UnifiedRightPanel {...makeProps({ node: aiNote })} />);
    expect(panel.querySelector('[data-glyph-variant="note-ai"]')).toBeTruthy();
    expect(within(panel).getByRole("tab", { name: /要点/ }).textContent).toContain("2");

    // Streaming AI note -> breathing dot glyph
    const streamingNote = {
      ...aiNote,
      aiMeta: {
        providerId: "p-1",
        model: "claude-sonnet",
        timestampLabel: "14:20",
        ...(aiNote.aiMeta ?? {}),
        status: "streaming" as const,
      },
    };
    rerender(<UnifiedRightPanel {...makeProps({ node: streamingNote })} />);
    expect(panel.querySelector('[data-glyph-streaming="true"]')).toBeTruthy();

    // TableNode -> strictly 2 tabs (详情 / 样式), auto-falls back from activeTab="points" to detail
    const tableNode = createTableNode({
      id: "t-1",
      workspaceId: "ws-1",
      title: "对比表",
    });
    rerender(<UnifiedRightPanel {...makeProps({ node: tableNode, activeTab: "points" })} />);
    expect(
      within(panel)
        .getAllByRole("tab")
        .map((t) => t.textContent?.trim()),
    ).toEqual(["详情", "样式"]);
    expect(panel.querySelector('[data-glyph-variant="table"]')).toBeTruthy();

    // TimelineTaskNode -> strictly 2 tabs (详情 / 样式)
    const timelineNode = createTimelineTaskNode({
      id: "tl-1",
      workspaceId: "ws-1",
      title: "本周冲刺",
    });
    rerender(<UnifiedRightPanel {...makeProps({ node: timelineNode, activeTab: "points" })} />);
    expect(
      within(panel)
        .getAllByRole("tab")
        .map((t) => t.textContent?.trim()),
    ).toEqual(["详情", "样式"]);
    expect(panel.querySelector('[data-glyph-variant="timeline_task"]')).toBeTruthy();
  });

  it("renders Context Source Badge tooltip, collapsible thinking, canvas-editing banner, and single-active-editor handoff", () => {
    const onSwitchFromCanvas = vi.fn();
    const onLocate = vi.fn();
    const aiNote = createNoteNode({
      id: "n-ctx",
      workspaceId: "ws-1",
      title: "上下文卡片",
      prompt: "结合相连卡片分析",
      content: "回答正文内容。",
      aiMeta: {
        providerId: "p-1",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "15:00",
        editedByUser: true,
        usage: { inputTokens: 1000, outputTokens: 200, cacheReadInputTokens: 800 },
      },
    });

    render(
      <UnifiedRightPanel
        {...makeProps({
          node: aiNote,
          thinking: "先对比两张相连卡片的观点。",
          canvasEditingThisNode: true,
          contextCrossLinkNodes: [
            { id: "x1", title: "关联笔记甲" },
            { id: "x2", title: "关联笔记乙" },
          ],
          onSwitchFromCanvasToPanelEdit: onSwitchFromCanvas,
          onLocateCard: onLocate,
        })}
      />,
    );

    const badge = document.querySelector<HTMLElement>('[data-context-badge="true"]');
    expect(badge?.textContent).toContain("上下文：本卡 + 2 张相连卡片");
    expect(badge?.getAttribute("title")).toContain("关联笔记甲");
    expect(badge?.getAttribute("title")).toContain("关联笔记乙");

    // Meta line displays model, time, 已缓存, 已编辑
    const meta = document.querySelector<HTMLElement>(".unified-panel__meta");
    expect(meta?.textContent).toContain("claude-sonnet");
    expect(meta?.textContent).toContain("已缓存");
    expect(meta?.textContent).toContain("已编辑");

    // Banner shown when canvasEditingThisNode === true
    expect(document.querySelector('[data-canvas-editing-banner="true"]')?.textContent).toContain(
      "正在卡片中编辑",
    );

    // Collapsible thinking defaults collapsed, opens on click
    expect(screen.queryByText("先对比两张相连卡片的观点。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /思考过程/ }));
    expect(screen.getByText("先对比两张相连卡片的观点。")).toBeTruthy();

    // Clicking panel prose while canvas-editing hands off cleanly to panel edit
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement,
    );
    expect(onSwitchFromCanvas).toHaveBeenCalledWith("n-ctx", "user");

    // Locate button triggers onLocateCard
    fireEvent.click(screen.getByRole("button", { name: "定位原卡片" }));
    expect(onLocate).toHaveBeenCalledWith("n-ctx");
  });

  it("blocks ⌘J inside follow-up composer, submits on ⌘↵, and preserves per-card draft while streaming", () => {
    const onAskAi = vi.fn();
    const onSubmitFollowUp = vi.fn();
    const streamingNote = createNoteNode({
      id: "n-stream",
      workspaceId: "ws-1",
      title: "生成中卡片",
      prompt: "提问",
      content: "正在输出…",
      aiMeta: {
        providerId: "p-1",
        model: "claude-sonnet",
        status: "streaming",
        timestampLabel: "生成中",
      },
    });

    const { rerender } = render(
      <UnifiedRightPanel
        {...makeProps({
          node: streamingNote,
          onAskAi,
          onSubmitFollowUp,
        })}
      />,
    );

    const composer = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    const sendBtn = document.querySelector<HTMLButtonElement>(
      '[data-followup-send-btn="true"]',
    ) as HTMLButtonElement;

    // During streaming: typing is allowed, send button shows "生成中…" and is disabled
    fireEvent.change(composer, { target: { value: "保留草稿的追问" } });
    expect(composer.value).toBe("保留草稿的追问");
    expect(sendBtn.disabled).toBe(true);
    expect(sendBtn.textContent).toContain("生成中");

    // Pressing ⌘J / Ctrl+J inside follow-up composer MUST NOT trigger onAskAi!
    const jEvent = new KeyboardEvent("keydown", {
      key: "j",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    composer.dispatchEvent(jEvent);
    expect(jEvent.defaultPrevented).toBe(true);
    expect(onAskAi).not.toHaveBeenCalled();

    // Stream completes -> draft is STILL preserved, and ⌘↵ sends it!
    const completedNote = {
      ...streamingNote,
      aiMeta: {
        providerId: "p-1",
        model: "claude-sonnet",
        ...(streamingNote.aiMeta ?? {}),
        status: "completed" as const,
        timestampLabel: "15:01",
      },
    };
    rerender(
      <UnifiedRightPanel
        {...makeProps({
          node: completedNote,
          onAskAi,
          onSubmitFollowUp,
        })}
      />,
    );
    expect(composer.value).toBe("保留草稿的追问");
    expect(sendBtn.disabled).toBe(false);

    // IME composition Cmd+Enter is ignored
    fireEvent.keyDown(composer, { key: "Enter", metaKey: true, isComposing: true, keyCode: 229 });
    expect(onSubmitFollowUp).not.toHaveBeenCalled();

    // Real Cmd+Enter spawns follow-up and clears draft
    fireEvent.keyDown(composer, { key: "Enter", metaKey: true });
    expect(onSubmitFollowUp).toHaveBeenCalledWith("n-stream", "保留草稿的追问");
    expect(composer.value).toBe("");
  });

  it("manages Points tab (0-6 rows, Enter/Backspace/Alt+Arrow/Tab, 150ms debounce, sync flush, AI extract)", () => {
    vi.useFakeTimers();
    const onUpdateKeyPoints = vi.fn();
    const onExtractKeyPoints = vi.fn();
    const handleRef = createRef<UnifiedRightPanelHandle>();

    const note = createNoteNode({
      id: "n-pts",
      workspaceId: "ws-1",
      title: "要点编辑卡片",
      content: "一些正文用于提炼要点",
      aiMeta: {
        providerId: "",
        model: "",
        status: "draft",
        timestampLabel: "",
        keyPoints: ["第一条", "第二条"],
        keyPointsSource: "manual",
      },
    });

    render(
      <UnifiedRightPanel
        {...makeProps({
          node: note,
          activeTab: "points",
          panelHandleRef: handleRef,
          onUpdateKeyPoints,
          onExtractKeyPoints,
        })}
      />,
    );

    expect(screen.getByText("显示在画布卡面上 · 最多 6 条")).toBeTruthy();

    // Edit row 0 -> debounced 150ms
    const input0 = document.querySelector<HTMLInputElement>(
      '[data-keypoint-input="0"]',
    ) as HTMLInputElement;
    fireEvent.change(input0, { target: { value: "修改第一条" } });
    expect(onUpdateKeyPoints).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(onUpdateKeyPoints).toHaveBeenLastCalledWith("n-pts", ["修改第一条", "第二条"]);

    // Alt+ArrowDown reorders row 0 -> row 1
    fireEvent.keyDown(input0, { key: "ArrowDown", altKey: true });
    act(() => {
      vi.advanceTimersByTime(160);
    });
    expect(onUpdateKeyPoints).toHaveBeenLastCalledWith("n-pts", ["第二条", "修改第一条"]);

    // Tab is prevented (does not indent)
    const tabEvt = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    input0.dispatchEvent(tabEvt);
    expect(tabEvt.defaultPrevented).toBe(true);

    // Enter inserts new empty row below; Backspace on empty row removes it
    fireEvent.keyDown(input0, { key: "Enter" });
    expect(document.querySelectorAll("[data-point-row]").length).toBe(3);
    const emptyRow = document.querySelector<HTMLInputElement>(
      '[data-keypoint-input="1"]',
    ) as HTMLInputElement;
    expect(emptyRow.value).toBe("");
    fireEvent.keyDown(emptyRow, { key: "Backspace" });
    expect(document.querySelectorAll("[data-point-row]").length).toBe(2);

    // Add rows up to 6 -> "+ 添加要点" hides at 6!
    const addBtn = () =>
      document.querySelector<HTMLButtonElement>('[data-add-keypoint-btn="true"]');
    while (addBtn()) {
      fireEvent.click(addBtn() as HTMLButtonElement);
    }
    expect(document.querySelectorAll("[data-point-row]").length).toBe(6);
    expect(addBtn()).toBeNull();

    // Synchronous handle.flush() flushes pending points immediately
    const row5 = document.querySelector<HTMLInputElement>(
      '[data-keypoint-input="5"]',
    ) as HTMLInputElement;
    fireEvent.change(row5, { target: { value: "第六条即时冲洗" } });
    handleRef.current?.flush();
    expect(onUpdateKeyPoints).toHaveBeenLastCalledWith("n-pts", [
      "第二条",
      "修改第一条",
      "第六条即时冲洗",
    ]);

    // AI extract button triggers callback
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        '[data-extract-keypoints-btn="true"]',
      ) as HTMLElement,
    );
    expect(onExtractKeyPoints).toHaveBeenCalledWith("n-pts");
  });

  it("renders Settings tab with strictly 3 kinds (no-op on legacy ai_branch -> note) and AI answer actions (重新回答 / 换模型分叉 / 上一版 / 删除回答)", () => {
    const onConvertKind = vi.fn();
    const onAskAi = vi.fn();
    const onForkWithModel = vi.fn();
    const onRestorePrev = vi.fn();
    const onDeleteAi = vi.fn();

    const legacyAi = createAiBranchNode({
      id: "legacy-ai-1",
      workspaceId: "ws-1",
      prompt: "旧版 AI 卡片",
      content: "旧版完整回答",
      aiMeta: {
        providerId: "p-1",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:00",
      },
    });

    render(
      <UnifiedRightPanel
        {...makeProps({
          node: legacyAi,
          activeTab: "settings",
          hasPreviousAiVersion: true,
          onConvertKind,
          onAskAi,
          onForkWithModel,
          onRestorePreviousAiVersion: onRestorePrev,
          onDeleteAiAnswer: onDeleteAi,
        })}
      />,
    );

    // Strictly 3 kinds: note, table, timeline_task (ZERO ai_branch!)
    const kindBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>("[data-inspector-kind]"),
    );
    expect(kindBtns.map((b) => b.getAttribute("data-inspector-kind"))).toEqual([
      "note",
      "table",
      "timeline_task",
    ]);
    // Legacy ai_branch highlights "笔记" as active and clicking it is a clean no-op!
    expect(kindBtns[0]?.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(kindBtns[0] as HTMLButtonElement);
    expect(onConvertKind).not.toHaveBeenCalled();

    // Clicking "表格" converts cleanly
    fireEvent.click(kindBtns[1] as HTMLButtonElement);
    expect(onConvertKind).toHaveBeenCalledWith("legacy-ai-1", "table");

    // AI answer actions
    fireEvent.click(screen.getByRole("button", { name: "重新回答" }));
    expect(onAskAi).toHaveBeenCalledWith("legacy-ai-1");

    fireEvent.click(screen.getByRole("button", { name: "换模型分叉" }));
    expect(onForkWithModel).toHaveBeenCalledWith("legacy-ai-1");

    fireEvent.click(screen.getByRole("button", { name: "上一版" }));
    expect(onRestorePrev).toHaveBeenCalledWith("legacy-ai-1");

    fireEvent.click(screen.getByRole("button", { name: "删除回答" }));
    expect(onDeleteAi).toHaveBeenCalledWith("legacy-ai-1");
  });
});
