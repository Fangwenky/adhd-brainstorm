import {
  createAiBranchNode,
  createNoteNode,
  createSourceSelection,
  createTableNode,
  createWorkspace,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { NoteCard } from "./components/NoteCard.js";
import { UnifiedMarkdownEditor } from "./components/UnifiedMarkdownEditor.js";
import { UnifiedRightPanel, type UnifiedRightPanelProps } from "./components/UnifiedRightPanel.js";
import { createDemoDataset } from "./data/demoDataset.js";
import { resolveMarkdownAnchorSpans } from "./markdown/safeMarkdown.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
  workspaceToSyncInput,
} from "./persistence/spatialPersistence.js";
import { openCardInSidebar } from "./test/panelHelpers.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

function makePanelProps(
  overrides: Partial<UnifiedRightPanelProps> & Pick<UnifiedRightPanelProps, "node">,
): UnifiedRightPanelProps {
  return {
    activeTab: "detail",
    detailEditing: "none",
    canvasEditingThisNode: false,
    anchors: [],
    contextCrossLinkNodes: [],
    availableModels: [],
    activeTableCell: null,
    tableStreaming: false,
    tableAiError: null,
    lossyConversionHint: false,
    hasPreviousAiVersion: false,
    onSelectTab: vi.fn(),
    onChangeDetailEditing: vi.fn(),
    onSwitchFromCanvasToPanelEdit: vi.fn(),
    onClose: vi.fn(),
    onLocateCard: vi.fn(),
    onEnterCanvasEdit: vi.fn(),
    onToggleRoot: vi.fn(),
    onConvertKind: vi.fn(),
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
    onUpdateTimelineHeader: vi.fn(),
    onUpdateTimelineRange: vi.fn(),
    onUpdateTimelineLane: vi.fn(),
    onToggleTaskStatus: vi.fn(),
    onAddTimelineTask: vi.fn(),
    onJumpToNode: vi.fn(),
    onHighlightEdge: vi.fn(),
    onDeleteNode: vi.fn(),
    ...overrides,
  };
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ADHD-Brainstorm PR #24 (v0.4-M2) Round 3 — Surgical P1 & P2 Regressions", () => {
  // =========================================================================
  // [P1-1] panelInputFocused reconciles on unmount / disable so busyIds never leaks
  // =========================================================================
  it("[P1-1] reconciles panelInputFocused on Ask AI editor unmount & tableStreaming disable so remote sync hydration is never permanently blocked", async () => {
    // 1. Unit check: disabling a focused table input during tableStreaming reconciles editable focus to false
    const tableNode = createTableNode({
      id: "tbl-r3-p1-1",
      workspaceId: "ws-r3",
      x: 0,
      y: 0,
      title: "表格焦点测试",
      table: {
        columns: [{ id: "c1", label: "列 1" }],
        rows: [{ id: "r1", cells: { c1: "初始值" } }],
      },
    });
    const onEditableFocusChange = vi.fn();
    const { rerender } = render(
      <UnifiedRightPanel
        {...makePanelProps({
          node: tableNode,
          tableStreaming: false,
          onEditableFocusChange,
        })}
      />,
    );
    const cellInput = screen.getByLabelText("第 1 行 列 1") as HTMLInputElement;
    cellInput.focus();
    fireEvent.focus(cellInput);
    expect(onEditableFocusChange).toHaveBeenLastCalledWith(true);

    onEditableFocusChange.mockClear();
    rerender(
      <UnifiedRightPanel
        {...makePanelProps({
          node: tableNode,
          tableStreaming: true,
          onEditableFocusChange,
        })}
      />,
    );
    await waitFor(() => {
      expect(onEditableFocusChange).toHaveBeenCalledWith(false);
    });
    cleanup();

    // 2. Full App integration: clicking "问 AI" inside UnifiedRightPanel while editor is focused
    // unmounts the textarea without firing blur; once streaming settles, remote sync hydration MUST apply!
    const storage = new MemoryStorage({ clientId: "pr24-r3-p1-1" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    let pullSeq = 0;
    const remoteTitle = "远端同步成功标题";
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({ initialized: true, authenticated: true, hasEnvPassword: false }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/pull")) {
        if (pullSeq === 0) {
          return new Response(
            JSON.stringify({
              headSeq: 0,
              nextCursor: 0,
              hasMore: false,
              changes: {
                workspaces: [],
                workspace_links: [],
                nodes: [],
                edges: [],
                provider_profiles: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        const origD = await storage.getEntity("nodes", "D");
        return new Response(
          JSON.stringify({
            headSeq: pullSeq,
            nextCursor: pullSeq,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: origD
                ? [
                    {
                      ...origD,
                      seq: pullSeq,
                      title: remoteTitle,
                      content: "远端同步已成功落地正文",
                      updated_at: Date.now() + 10_000,
                    },
                  ]
                : [],
              edges: [],
              provider_profiles: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/push")) {
        return new Response(JSON.stringify({ serverSeq: pullSeq, accepted: [], conflicts: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={mockFetch}
        syncConfig={{ pollIntervalMs: 0, debounceMs: 60_000 }}
      />,
    );

    const cardD = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement,
    );
    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
    });

    // Open D in UnifiedRightPanel, enter detailEditing="user", focus textarea, then click "问 AI"
    openCardInSidebar(cardD);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    const textbox = within(panel).getByRole("textbox", {
      name: "编辑你的内容",
    }) as HTMLTextAreaElement;
    textbox.focus();
    fireEvent.focus(textbox);
    fireEvent.change(textbox, { target: { value: "焦点回归测试问题" } });
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="D"]') as HTMLButtonElement,
    );

    // Wait for streaming to start, then stop it so streaming settles cleanly while panel remains open
    await waitFor(() => {
      expect(cardD.getAttribute("data-ai-status")).toBe("streaming");
    });
    const stopBtn = within(panel).getByRole("button", { name: /停止/ });
    fireEvent.click(stopBtn);
    await waitFor(() => {
      expect(cardD.getAttribute("data-ai-status")).toBe("aborted");
    });

    // Trigger remote sync pull while panel is STILL open on D (detailEditing="none")
    // busyIds MUST be empty so remote sync hydrates immediately into UI!
    pullSeq = 1;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(cardD.textContent).toContain(remoteTitle);
    });
  });

  // =========================================================================
  // [P1-2] safeMarkdown guarded remapped offsets, NoteCard canvas remapping, & zeroing child offsets
  // =========================================================================
  it("[P1-2a] keeps partial edits on repeated word occurrence #2 anchored at #2 and rejects unrelated text at stale offsets", () => {
    // Partial edit inside occurrence #2 ("alpha beta alpha" -> "alpha beta alphas")
    const editedRepeated = "alpha beta alphas";
    const res1 = resolveMarkdownAnchorSpans(editedRepeated, [
      { targetNodeId: "child-2", quote: "alpha", startOffset: 11, endOffset: 17, anchorIndex: 1 },
    ]);
    expect(res1.spans).toHaveLength(1);
    expect(res1.spans[0]?.start).toBe(11);
    expect(res1.spans[0]?.end).toBe(17);
    expect(res1.unresolvedAnchors).toHaveLength(0);

    // Partial deletion inside occurrence #2 ("alpha beta alpha" -> "alpha beta alph")
    const deletedRepeated = "alpha beta alph";
    const res2 = resolveMarkdownAnchorSpans(deletedRepeated, [
      { targetNodeId: "child-2", quote: "alpha", startOffset: 11, endOffset: 15, anchorIndex: 1 },
    ]);
    expect(res2.spans).toHaveLength(1);
    expect(res2.spans[0]?.start).toBe(11);
    expect(res2.spans[0]?.end).toBe(15);

    // Stale offsets pointing into completely unrelated brand-new text MUST be rejected
    const unrelatedDoc = "Brand new completely different paragraph text";
    const res3 = resolveMarkdownAnchorSpans(unrelatedDoc, [
      {
        targetNodeId: "stale-child",
        quote: "多巴胺奖赏预测误差",
        startOffset: 6,
        endOffset: 16,
        anchorIndex: 1,
      },
    ]);
    expect(res3.spans).toHaveLength(0);
    expect(res3.unresolvedAnchors).toHaveLength(1);
    expect(res3.unresolvedAnchors[0]?.targetNodeId).toBe("stale-child");
  });

  it("[P1-2b] remaps sourceSelection offsets accurately during NoteCard canvas inline editing", () => {
    const note = createNoteNode({
      id: "note-canvas-anchor",
      workspaceId: "ws-r3",
      x: 0,
      y: 0,
      title: "笔记标题",
      content: "前缀 关键概念 后缀",
    });
    const onUpdateNote = vi.fn();
    render(
      <NoteCard
        node={note}
        anchors={[
          {
            targetNodeId: "child-note-anchor",
            quote: "关键概念",
            startOffset: 3,
            endOffset: 7,
            anchorIndex: 1,
          },
        ]}
        selected={true}
        editing={true}
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateNote={onUpdateNote}
        onRegisterElement={vi.fn()}
      />,
    );

    const textarea = screen.getByRole("textbox", { name: "笔记内容" }) as HTMLTextAreaElement;
    // Insert 2 chars ("新增") before "前缀 关键概念 后缀" (body starts after "笔记标题\n\n")
    fireEvent.change(textarea, { target: { value: "笔记标题\n\n新增前缀 关键概念 后缀" } });
    fireEvent.keyDown(textarea, { key: "Escape" });

    expect(onUpdateNote).toHaveBeenCalledTimes(1);
    const [nodeId, patch, mappedAnchors] = onUpdateNote.mock.calls[0] as [
      string,
      { title?: string; content?: string },
      readonly { targetNodeId: string; from: number; to: number }[],
    ];
    expect(nodeId).toBe("note-canvas-anchor");
    expect(patch).toEqual({ title: "笔记标题", content: "新增前缀 关键概念 后缀" });
    expect(mappedAnchors).toEqual([{ targetNodeId: "child-note-anchor", from: 5, to: 9 }]);
  });

  it("[P1-2c] zeroes child sourceSelection offsets (preserving quote) on re-answer and AI answer deletion so parent never highlights unrelated text", async () => {
    const storage = new MemoryStorage({ clientId: "pr24-r3-p1-2c" });
    const now = Date.now();
    const ws = createWorkspace({
      id: "ws-r3-anchors",
      title: "锚点清理验证",
      x: 0,
      y: 0,
      createdAt: now,
      updatedAt: now,
    });
    const parentReanswer = createAiBranchNode({
      id: "parent-reanswer",
      workspaceId: ws.id,
      x: 0,
      y: 0,
      title: "旧版提问",
      prompt: "旧版提问",
      content: "旧版回答包含多巴胺奖赏预测误差与激励机制",
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "completed",
        timestampLabel: "10:00",
      },
      createdAt: now,
      updatedAt: now,
    });
    const childReanswer = createAiBranchNode({
      id: "child-reanswer",
      workspaceId: ws.id,
      parentId: parentReanswer.id,
      x: 420,
      y: 0,
      title: "子追问",
      prompt: "子追问",
      content: "子卡片回答",
      sourceSelection: createSourceSelection({
        sourceNodeId: parentReanswer.id,
        quote: "多巴胺奖赏预测误差",
        startOffset: 6,
        endOffset: 15,
        anchorIndex: 1,
      }),
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "completed",
        timestampLabel: "10:01",
      },
      createdAt: now,
      updatedAt: now,
    });
    const parentDelete = createAiBranchNode({
      id: "parent-delete",
      workspaceId: ws.id,
      x: 0,
      y: 340,
      title: "删回答问题",
      prompt: "删回答问题\n\n这里是一段全新的纯手写笔记正文",
      content: "即将被删除的AI回答包含核心术语说明",
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "completed",
        timestampLabel: "10:02",
      },
      createdAt: now,
      updatedAt: now,
    });
    const childDelete = createAiBranchNode({
      id: "child-delete",
      workspaceId: ws.id,
      parentId: parentDelete.id,
      x: 420,
      y: 340,
      title: "删回答子卡",
      prompt: "删回答子卡",
      content: "子回答内容",
      sourceSelection: createSourceSelection({
        sourceNodeId: parentDelete.id,
        quote: "核心术语",
        startOffset: 11,
        endOffset: 15,
        anchorIndex: 1,
      }),
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "completed",
        timestampLabel: "10:03",
      },
      createdAt: now,
      updatedAt: now,
    });

    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true, now });
    for (const n of [parentReanswer, childReanswer, parentDelete, childDelete]) {
      await storage.putEntity("nodes", canvasNodeToSyncInput(n), { skipOutbox: true, now });
    }

    render(<App initialWorkspaceId={ws.id} storage={storage} fetchImpl={createOfflineFetch()} />);

    const cardParentReanswer = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="parent-reanswer"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // 1. Open parent-reanswer -> edit prompt -> click "重新回答"
    openCardInSidebar(cardParentReanswer);
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.getAttribute("data-panel-node-id")).toBe("parent-reanswer");
      return el as HTMLElement;
    });
    expect(panel.querySelector('[data-anchor-to="child-reanswer"]')).toBeTruthy();

    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    const promptBox = within(panel).getByRole("textbox", { name: "编辑你的内容" });
    fireEvent.change(promptBox, { target: { value: "全新主题：如何设计轻量级离线索引" } });
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-panel-ask-ai-btn="parent-reanswer"]',
      ) as HTMLElement,
    );

    await waitFor(async () => {
      const storedChild = await storage.getEntity("nodes", "child-reanswer");
      const sel = storedChild?.source_selection_json
        ? (JSON.parse(storedChild.source_selection_json) as {
            quote?: string;
            startOffset?: number;
            endOffset?: number;
          })
        : null;
      expect(sel?.quote).toBe("多巴胺奖赏预测误差");
      expect(sel?.startOffset).toBe(0);
      expect(sel?.endOffset).toBe(0);
    });
    expect(panel.querySelector('[data-anchor-to="child-reanswer"]')).toBeNull();

    // Child card still displays its sourceSelection quote cleanly in panel!
    const cardChildReanswer = document.querySelector<HTMLElement>(
      '[data-node-id="child-reanswer"]',
    ) as HTMLElement;
    fireEvent.click(cardChildReanswer);
    await waitFor(() => {
      expect(
        panel.querySelector('[data-source-quote-to="parent-reanswer"]')?.textContent,
      ).toContain("多巴胺奖赏预测误差");
    });

    // 2. Open parent-delete -> Style tab -> click "删除回答"
    const cardParentDelete = document.querySelector<HTMLElement>(
      '[data-node-id="parent-delete"]',
    ) as HTMLElement;
    fireEvent.click(cardParentDelete);
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe("parent-delete");
    });
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-delete-ai-answer-btn="true"]') as HTMLElement,
    );

    await waitFor(async () => {
      const storedChildDel = await storage.getEntity("nodes", "child-delete");
      const sel = storedChildDel?.source_selection_json
        ? (JSON.parse(storedChildDel.source_selection_json) as {
            quote?: string;
            startOffset?: number;
            endOffset?: number;
          })
        : null;
      expect(sel?.quote).toBe("核心术语");
      expect(sel?.startOffset).toBe(0);
      expect(sel?.endOffset).toBe(0);
    });
    fireEvent.click(within(panel).getByRole("tab", { name: "详情" }));
    expect(panel.querySelector('[data-anchor-to="child-delete"]')).toBeNull();
  });

  // =========================================================================
  // [P2-1] Suppress duplicate onBlurDoc & avoid triple writes on Esc / Mod-Enter
  // =========================================================================
  it("[P2-1] emits exactly once on Escape and Mod-Enter without duplicate onBlurDoc or triple panel writes", () => {
    const onChange = vi.fn();
    const onSaveAndExit = vi.fn();
    const onBlurDoc = vi.fn();

    render(
      <UnifiedMarkdownEditor
        value="初始内容"
        ariaLabel="单次写入测试"
        debounceMs={300}
        onChange={onChange}
        onSaveAndExit={onSaveAndExit}
        onBlurDoc={onBlurDoc}
      />,
    );
    const textarea = screen.getByRole("textbox", { name: "单次写入测试" }) as HTMLTextAreaElement;
    textarea.focus();
    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: "修改一次" } });
    fireEvent.keyDown(textarea, { key: "Escape" });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onSaveAndExit).toHaveBeenCalledTimes(1);
    expect(onBlurDoc).not.toHaveBeenCalled();

    // Re-focus and test Mod-Enter
    onChange.mockClear();
    onSaveAndExit.mockClear();
    onBlurDoc.mockClear();
    textarea.focus();
    fireEvent.focus(textarea);
    fireEvent.change(textarea, { target: { value: "修改两次" } });
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onSaveAndExit).toHaveBeenCalledTimes(1);
    expect(onBlurDoc).not.toHaveBeenCalled();
    cleanup();

    // Verify UnifiedRightPanel emits onUpdateNote ONCE on Escape (no triple write!)
    const note = createNoteNode({
      id: "note-p2-1",
      workspaceId: "ws-r3",
      x: 0,
      y: 0,
      title: "旧标题",
      content: "旧正文",
    });
    const onUpdateNote = vi.fn();
    const onChangeDetailEditing = vi.fn();
    render(
      <UnifiedRightPanel
        {...makePanelProps({
          node: note,
          detailEditing: "user",
          onUpdateNote,
          onChangeDetailEditing,
        })}
      />,
    );
    const panelTextbox = screen.getByRole("textbox", {
      name: "编辑你的内容",
    }) as HTMLTextAreaElement;
    panelTextbox.focus();
    fireEvent.focus(panelTextbox);
    fireEvent.change(panelTextbox, { target: { value: "新标题\n\n新正文" } });
    fireEvent.keyDown(panelTextbox, { key: "Escape" });

    expect(onUpdateNote).toHaveBeenCalledTimes(1);
    expect(onChangeDetailEditing).toHaveBeenCalledWith("none");
  });

  // =========================================================================
  // [P2-2] No redundant pre-stream Outbox write on ⌘J inside dirty editor
  // =========================================================================
  it("[P2-2] keeps Outbox clean (0 pre-stream writes) when pressing ⌘J inside a dirty UnifiedRightPanel editor", async () => {
    const storage = new MemoryStorage({ clientId: "pr24-r3-p2-2" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    expect(await storage.countOutbox()).toBe(0);

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardD = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement,
    );
    openCardInSidebar(cardD);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    const textbox = within(panel).getByRole("textbox", {
      name: "编辑你的内容",
    }) as HTMLTextAreaElement;

    const dirtyPrompt = "⌘J 快捷键未满300ms草稿";
    fireEvent.change(textbox, { target: { value: dirtyPrompt } });
    fireEvent.keyDown(textbox, { key: "j", metaKey: true });

    await waitFor(async () => {
      expect(cardD.getAttribute("data-ai-status")).toBe("streaming");
      const stored = await storage.getEntity("nodes", "D");
      expect(stored?.prompt).toBe(dirtyPrompt);
    });
    expect(await storage.countOutbox()).toBe(0);
  });

  // =========================================================================
  // [P2-3] resolveClickSourceOffset adds userBodyOffset when clicking <section> padding
  // =========================================================================
  it("[P2-3] adds userBodyOffset when clicking <section> padding whose caret resolves inside [data-card-body-id]", () => {
    const note = createNoteNode({
      id: "note-p2-3",
      workspaceId: "ws-r3",
      x: 0,
      y: 0,
      title: "标题",
      content: "正文第一段",
    });
    let currentEditing: "none" | "user" | "answer" = "none";
    const { rerender } = render(
      <UnifiedRightPanel
        {...makePanelProps({
          node: note,
          detailEditing: currentEditing,
          onChangeDetailEditing: (next) => {
            currentEditing = next;
          },
        })}
      />,
    );

    const proseSection = document.querySelector<HTMLElement>(
      '[data-panel-prose="user"]',
    ) as HTMLElement;
    const bodySpan = proseSection.querySelector<HTMLElement>(
      '[data-card-body-id="note-p2-3"] [data-src-start]',
    ) as HTMLElement;
    expect(bodySpan).toBeTruthy();

    const origDesc = Object.getOwnPropertyDescriptor(document, "caretPositionFromPoint");
    Object.defineProperty(document, "caretPositionFromPoint", {
      configurable: true,
      writable: true,
      value: () => ({
        offsetNode: bodySpan.firstChild ?? bodySpan,
        offset: 2,
        getClientRect: () => null,
      }),
    });

    try {
      // Click directly on outer <section> padding (event.target === proseSection, NOT inside [data-card-body-id])
      fireEvent.click(proseSection, { clientX: 12, clientY: 80 });
      expect(currentEditing).toBe("user");

      rerender(
        <UnifiedRightPanel
          {...makePanelProps({
            node: note,
            detailEditing: "user",
          })}
        />,
      );
      const textbox = screen.getByRole("textbox", {
        name: "编辑你的内容",
      }) as HTMLTextAreaElement;
      // composedUserDoc is "标题\n\n正文第一段" -> userBodyOffset = 4, localOffset = 2 -> caret = 6!
      expect(textbox.selectionStart).toBe(6);
    } finally {
      if (origDesc) {
        Object.defineProperty(document, "caretPositionFromPoint", origDesc);
      } else {
        Reflect.deleteProperty(document, "caretPositionFromPoint");
      }
    }
  });

  // =========================================================================
  // [P2-4] enterEditingNode cleans up handed-off blank transient Table & handleConvertNodeKind clears previousAiVersion
  // =========================================================================
  it("[P2-4] cleans up blank transient table handed off to right panel on enterEditingNode and clears previousAiVersion on kind conversion", async () => {
    const storage = new MemoryStorage({ clientId: "pr24-r3-p2-4" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardD = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="D"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const wsLayer = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // 1. Open panel on D first so double-clicking blank canvas binds panel to the new blank transient card
    const beforeIds = new Set(
      Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]")).map((el) =>
        el.getAttribute("data-node-id"),
      ),
    );
    openCardInSidebar(cardD);
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Double-click blank canvas -> creates blank transient card & binds panel to it
    fireEvent.doubleClick(wsLayer, { clientX: 600, clientY: 360 });
    const transientTableId = await waitFor(() => {
      const added = Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]"))
        .map((el) => el.getAttribute("data-node-id"))
        .find((id) => id && !beforeIds.has(id));
      expect(added).toBeTruthy();
      return added as string;
    });

    // Convert blank transient note to blank transient table in Style tab
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe(transientTableId);
    });
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: "表格" }));
    fireEvent.click(within(panel).getByRole("tab", { name: "详情" }));

    // Hand off blank transient table from canvas edit to panel edit via read-only preview click
    const tablePreview = await waitFor(() => {
      const el = panel.querySelector<HTMLElement>('[data-panel-readonly-preview="table"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(tablePreview);
    await waitFor(() => {
      expect(panel.querySelector('[data-panel-readonly-preview="table"]')).toBeNull();
    });

    // Double-click card D on canvas -> enterEditingNode("D") MUST clean up the abandoned blank transient table!
    fireEvent.doubleClick(cardD);
    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${transientTableId}"]`)).toBeNull();
    });

    // Exit edit on D
    fireEvent.keyDown(window, { key: "Escape" });

    // 2. Verify handleConvertNodeKind clears previousAiVersion snapshot
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe("A");
    });
    // Trigger re-answer on A so previousAiVersion snapshot is recorded
    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="A"]') as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(cardA.getAttribute("data-ai-status")).toBe("streaming");
    });
    fireEvent.click(within(panel).getByRole("button", { name: /停止/ }));
    await waitFor(() => {
      expect(cardA.getAttribute("data-ai-status")).toBe("aborted");
    });

    // Verify "上一版" restore button is present in Style tab before conversion
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    expect(within(panel).getByRole("button", { name: /恢复上一版|上一版/ })).toBeTruthy();

    // Convert A -> table -> note; stale previousAiVersion snapshot MUST be cleared!
    fireEvent.click(within(panel).getByRole("button", { name: "表格" }));
    await waitFor(() => {
      expect(
        document.querySelector<HTMLElement>('[data-node-id="A"]')?.getAttribute("data-node-kind"),
      ).toBe("table");
    });
    fireEvent.click(within(panel).getByRole("button", { name: "笔记" }));
    await waitFor(() => {
      expect(
        document.querySelector<HTMLElement>('[data-node-id="A"]')?.getAttribute("data-node-kind"),
      ).toBe("note");
    });
    expect(within(panel).queryByRole("button", { name: /恢复上一版|上一版/ })).toBeNull();
  });
});
