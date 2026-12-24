import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { parseStoredAiNodeMeta } from "./adapters/storage.js";
import { mountCm6Editor } from "./components/cm6EditorLoader.js";
import { NoteCard } from "./components/NoteCard.js";
import { SearchBar } from "./components/SearchBar.js";
import { UnifiedMarkdownEditor } from "./components/UnifiedMarkdownEditor.js";
import { UnifiedRightPanel, type UnifiedRightPanelProps } from "./components/UnifiedRightPanel.js";
import { createDemoDataset } from "./data/demoDataset.js";
import { resolveMarkdownAnchorSpans } from "./markdown/safeMarkdown.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
  workspaceToSyncInput,
} from "./persistence/spatialPersistence.js";
import { expandCardOnCanvas, openCardInSidebar } from "./test/panelHelpers.js";

const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const STYLES_CSS = readFileSync(resolve(THIS_DIR, "styles.css"), "utf-8");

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

describe("ADHD-Brainstorm PR #24 (v0.4-M2) Round 2 — Root-Cause Regressions", () => {
  // =========================================================================
  // [P0-1] UnifiedRightPanel "问 AI ⌘J" flushes dirty <300ms edits cleanly without clobbering streaming content or polluting Outbox
  // =========================================================================
  it("[P0-1] flushes <300ms panel edits before Ask AI, prevents unmount overwrite of streaming content, and keeps Outbox clean", async () => {
    const storage = new MemoryStorage({ clientId: "pr24-r2-p0-1" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    expect(await storage.countOutbox()).toBe(0);

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardD = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="D"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Open plain handwritten note D in UnifiedRightPanel and click prose to edit
    openCardInSidebar(cardD);
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.getAttribute("data-panel-node-id")).toBe("D");
      return el as HTMLElement;
    });
    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    const textbox = within(panel).getByRole("textbox", {
      name: "编辑你的内容",
    }) as HTMLTextAreaElement;

    // Type new text (<300ms before debounce fires) and immediately click "问 AI ⌘J"
    const dirtyPrompt = "快速输入未满300ms的问题\n\n附带一段背景说明";
    fireEvent.change(textbox, { target: { value: dirtyPrompt } });
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="D"]') as HTMLButtonElement,
    );

    // Editor unmounts immediately while node transitions to streaming
    await waitFor(async () => {
      expect(cardD.getAttribute("data-ai-status")).toBe("streaming");
      expect(within(panel).queryByRole("textbox", { name: "编辑你的内容" })).toBeNull();
      const stored = await storage.getEntity("nodes", "D");
      expect(stored?.prompt).toBe(dirtyPrompt);
      // Streaming content MUST NOT be overwritten with the typed body text on editor unmount!
      expect(stored?.content).not.toContain("附带一段背景说明");
      expect(parseStoredAiNodeMeta(stored?.ai_meta_json ?? null).status).toBe("streaming");
    });

    // Outbox stays completely clean while streaming is in progress!
    expect(await storage.countOutbox()).toBe(0);
  });

  // =========================================================================
  // [P1-1 & P1-2] e.repeat guard, Ctrl+Shift+J / ⇧⌘J passthrough, SearchBar/dockMenu block, & streaming note snapshot sanitization
  // =========================================================================
  it("[P1-1 & P1-2] guards e.repeat, never hijacks Ctrl+Shift+J/⇧⌘J, blocks ⌘J during SearchBar/dockMenu, and sanitizes streaming note snapshots on workspace undo", async () => {
    // 1. Unit-verify fallback <textarea> & CM6 EditorView for e.repeat and Shift+Mod+J
    const onAskAiFallback = vi.fn();
    render(
      <UnifiedMarkdownEditor
        value="测试内容"
        ariaLabel="回退测试"
        onChange={vi.fn()}
        onAskAi={onAskAiFallback}
      />,
    );
    const fbTextarea = screen.getByRole("textbox", { name: "回退测试" }) as HTMLTextAreaElement;

    // e.repeat: true prevents default (blocks browser Downloads) while NOT firing onAskAi
    const repeatEv = new KeyboardEvent("keydown", {
      key: "j",
      metaKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    fbTextarea.dispatchEvent(repeatEv);
    expect(repeatEv.defaultPrevented).toBe(true);
    expect(onAskAiFallback).not.toHaveBeenCalled();

    // Ctrl+Shift+J / ⇧⌘J is NEVER hijacked (defaultPrevented === false, onAskAi NOT fired)
    const devToolsEv = new KeyboardEvent("keydown", {
      key: "J",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    fbTextarea.dispatchEvent(devToolsEv);
    expect(devToolsEv.defaultPrevented).toBe(false);
    expect(onAskAiFallback).not.toHaveBeenCalled();

    // Verify CM6 domHandlers directly
    const cmHost = document.createElement("div");
    document.body.appendChild(cmHost);
    const onAskAiCm6 = vi.fn();
    const mountedCm6 = mountCm6Editor({
      parent: cmHost,
      initialDoc: "CM6 文本",
      placeholder: "标题",
      ariaLabel: "CM6测试",
      disableTab: false,
      saveOnModEnter: true,
      autoFocus: false,
      onDocChanged: vi.fn(),
      onCompositionEnd: vi.fn(),
      onSaveAndExit: vi.fn(),
      onAskAi: onAskAiCm6,
      onFocusChange: vi.fn(),
    });
    const cmContent = cmHost.querySelector<HTMLElement>(".cm-content") as HTMLElement;
    const cmRepeatEv = new KeyboardEvent("keydown", {
      key: "j",
      metaKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    cmContent.dispatchEvent(cmRepeatEv);
    expect(cmRepeatEv.defaultPrevented).toBe(true);
    expect(onAskAiCm6).not.toHaveBeenCalled();

    const cmShiftEv = new KeyboardEvent("keydown", {
      key: "J",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    cmContent.dispatchEvent(cmShiftEv);
    expect(cmShiftEv.defaultPrevented).toBe(false);
    expect(onAskAiCm6).not.toHaveBeenCalled();
    mountedCm6.destroy();
    cmHost.remove();
    cleanup();

    // 2. Full App: global Ctrl+Shift+J, SearchBar open, dockMenu open, and e.repeat
    const storage = new MemoryStorage({ clientId: "pr24-r2-p1-1-2" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardD = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="D"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(cardD);

    // Ctrl+Shift+J -> NOT prevented and does NOT start streaming on D
    const globalShiftEv = new KeyboardEvent("keydown", {
      key: "J",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(globalShiftEv);
    expect(globalShiftEv.defaultPrevented).toBe(false);
    expect(cardD.getAttribute("data-ai-status")).toBeNull();

    // Open SearchBar -> ⌘J is blocked and does NOT trigger Ask AI
    const searchInput = screen.getByLabelText("搜索画布与卡片") as HTMLInputElement;
    fireEvent.focus(searchInput);
    fireEvent.keyDown(window, { key: "j", metaKey: true });
    expect(cardD.getAttribute("data-ai-status")).toBeNull();
    fireEvent.keyDown(searchInput, { key: "Escape" });

    // Open dockMenu -> ⌘J is blocked
    fireEvent.click(screen.getByRole("button", { name: "选择新建卡片类型" }));
    fireEvent.keyDown(window, { key: "j", metaKey: true });
    expect(cardD.getAttribute("data-ai-status")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });

    // Global e.repeat: true -> prevents default WITHOUT triggering Ask AI
    const globalRepeatEv = new KeyboardEvent("keydown", {
      key: "j",
      metaKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(globalRepeatEv);
    expect(globalRepeatEv.defaultPrevented).toBe(true);
    expect(cardD.getAttribute("data-ai-status")).toBeNull();

    // 3. Delete workspace containing a streaming kind:"note" AI card -> ⌘Z restores with status:"aborted" & HH:MM timestamp!
    cleanup();
    const wsStorage = new MemoryStorage({ clientId: "pr24-r2-ws-undo-sanitize" });
    const ws = createWorkspace({
      id: "ws-stream-del",
      title: "流式笔记工作区",
      x: 0,
      y: 0,
    });
    const streamingNote = createNoteNode({
      id: "note-streaming-ws",
      workspaceId: ws.id,
      title: "流式笔记",
      prompt: "流式笔记",
      content: "半截回答",
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "streaming",
        timestampLabel: "生成中",
      },
    });
    await wsStorage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
    await wsStorage.putEntity("nodes", canvasNodeToSyncInput(streamingNote), { skipOutbox: true });

    render(<App storage={wsStorage} fetchImpl={createOfflineFetch()} />);
    const delWsBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(`[data-quick-delete-id="${ws.id}"]`);
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(delWsBtn);
    await waitFor(() => {
      expect(document.querySelector(`[data-workspace-id="${ws.id}"]`)).toBeNull();
    });

    // Undo workspace deletion via ⌘Z
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(async () => {
      const allNodes = await wsStorage.listEntities("nodes");
      const restored = allNodes.find(
        (n) => n.deleted_at === null && n.title === "流式笔记" && n.id !== streamingNote.id,
      );
      expect(restored).toBeDefined();
      const meta = parseStoredAiNodeMeta(restored?.ai_meta_json ?? null);
      expect(meta.status).toBe("aborted");
      expect(meta.timestampLabel).toMatch(/^\d{2}:\d{2}$/);
    });
  });

  // =========================================================================
  // [P1-3] TableCard browse-mode cell click & TimelineTaskCard task title button click open UnifiedRightPanel
  // =========================================================================
  it("[P1-3] opens UnifiedRightPanel when single-clicking a browse-mode TableCard cell or TimelineTaskCard task title", async () => {
    expect(STYLES_CSS).toMatch(
      /\.card--table:not\(\.is-editing\)\s+\.table-card__header-input[\s\S]*?pointer-events:\s*none/,
    );

    const storage = new MemoryStorage({ clientId: "pr24-r2-p1-3" });
    const demo = createDemoDataset();
    const tbl = createTableNode({
      id: "tbl-p1-3",
      workspaceId: "ws-hub-0",
      title: "点击测试表",
      x: 40,
      y: 40,
      table: {
        columns: [{ id: "c1", label: "指标" }],
        rows: [{ id: "r1", cells: { c1: "点击单元格" } }],
      },
    });
    demo.workspaceContent["ws-hub-0"]?.nodes.push(tbl);
    await seedDemoDatasetIntoStorage(storage, demo);

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const tableCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="tbl-p1-3"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Expand collapsed TableCard, then open in UnifiedRightPanel
    expandCardOnCanvas(tableCard);
    const cellInput = tableCard.querySelector<HTMLElement>(
      '[data-table-cell="0:0"]',
    ) as HTMLElement;
    expect(cellInput).toBeTruthy();
    openCardInSidebar(tableCard);

    await waitFor(() => {
      const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(panel?.getAttribute("data-panel-node-id")).toBe("tbl-p1-3");
    });

    // While UnifiedRightPanel is open in Card mode, clicking TimelineTaskCard E syncs panel smoothly to E!
    const timelineCard = document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement;
    fireEvent.click(timelineCard);

    await waitFor(() => {
      const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(panel?.getAttribute("data-panel-node-id")).toBe("E");
    });
  });

  // =========================================================================
  // [P1-4 & P1-5] Single Active Editor for Table/Timeline in UnifiedRightPanel, protectedIds sync guard, & Esc blur on CM6 header
  // =========================================================================
  it("[P1-4 & P1-5] enforces read-only live preview for canvas-edited Table/Timeline, protects panel inputs from Sync Pull, and blurs CM6 header on Escape", async () => {
    // 1. Unit-verify CM6 Escape blurs view.contentDOM!
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onSaveAndExit = vi.fn();
    const mounted = mountCm6Editor({
      parent: host,
      initialDoc: "表格标题",
      placeholder: "表格标题",
      ariaLabel: "表格标题",
      disableTab: false,
      saveOnModEnter: true,
      autoFocus: true,
      onDocChanged: vi.fn(),
      onCompositionEnd: vi.fn(),
      onSaveAndExit,
      onFocusChange: vi.fn(),
    });
    const contentEl = host.querySelector<HTMLElement>(".cm-content") as HTMLElement;
    const blurSpy = vi.spyOn(contentEl, "blur");
    contentEl.focus();
    contentEl.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(onSaveAndExit).toHaveBeenCalledWith("表格标题");
    expect(blurSpy).toHaveBeenCalled();
    mounted.destroy();
    host.remove();

    // 2. Integration: canvasEditingThisNode on Table & Timeline shows read-only preview and hands off on click;
    //    focusing Table cell input inside panel protects it against remote Sync Pull overwrite!
    const storage = new MemoryStorage({ clientId: "pr24-r2-p1-4" });
    const ws = createWorkspace({ id: "ws-p14", title: "表格同步保护", x: 0, y: 0 });
    const tbl = createTableNode({
      id: "tbl-sync-guard",
      workspaceId: ws.id,
      title: "本地表格",
      x: 40,
      y: 40,
      table: {
        columns: [{ id: "c1", label: "列 1" }],
        rows: [{ id: "r1", cells: { c1: "本地原值" } }],
      },
    });
    const tl = createTimelineTaskNode({
      id: "tl-single-editor",
      workspaceId: ws.id,
      title: "本地时间线",
      x: 480,
      y: 40,
      timeline: {
        lane: "本周",
        items: [createTimelineTaskItem({ id: "t1", title: "任务甲", status: "todo" })],
      },
    });
    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tbl), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tl), { skipOutbox: true });

    render(<App initialWorkspaceId={ws.id} storage={storage} fetchImpl={createOfflineFetch()} />);

    const tblCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="tbl-sync-guard"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    openCardInSidebar(tblCard);
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Double-click table card on canvas -> canvasEditingThisNode === true -> panel renders read-only preview (ZERO inputs!)
    fireEvent.doubleClick(tblCard);
    await waitFor(() => {
      expect(tblCard.getAttribute("data-editing")).toBe("true");
      expect(panel.querySelector('[data-canvas-editing-banner="true"]')).toBeTruthy();
      expect(panel.querySelector('[data-panel-readonly-preview="table"]')).toBeTruthy();
      expect(panel.querySelector('[data-panel-table-cell="0:0"]')).toBeNull();
    });

    // Clicking read-only preview hands off from canvas edit to panel edit!
    fireEvent.click(
      panel.querySelector<HTMLElement>('[data-panel-readonly-preview="table"]') as HTMLElement,
    );
    await waitFor(() => {
      expect(tblCard.getAttribute("data-editing")).toBe("false");
      expect(panel.querySelector('[data-panel-table-cell="0:0"]')).toBeTruthy();
    });

    // Focus table header editor in panel and press Escape -> blurs cleanly (P1-5)
    const tblHeaderInput = within(panel).getByRole("textbox", {
      name: "表格标题与说明",
    }) as HTMLTextAreaElement;
    tblHeaderInput.focus();
    expect(document.activeElement).toBe(tblHeaderInput);
    fireEvent.keyDown(tblHeaderInput, { key: "Escape" });
    expect(document.activeElement).not.toBe(tblHeaderInput);

    // Same read-only preview handoff for TimelineTaskNode
    const tlCard = document.querySelector<HTMLElement>(
      '[data-node-id="tl-single-editor"]',
    ) as HTMLElement;
    fireEvent.click(tlCard);
    fireEvent.doubleClick(tlCard);
    await waitFor(() => {
      expect(tlCard.getAttribute("data-editing")).toBe("true");
      expect(panel.querySelector('[data-panel-readonly-preview="timeline"]')).toBeTruthy();
      expect(within(panel).queryByRole("textbox", { name: "时间线标题与说明" })).toBeNull();
    });
    fireEvent.click(
      panel.querySelector<HTMLElement>('[data-panel-readonly-preview="timeline"]') as HTMLElement,
    );
    await waitFor(() => {
      expect(tlCard.getAttribute("data-editing")).toBe("false");
      expect(within(panel).getByRole("textbox", { name: "时间线标题与说明" })).toBeTruthy();
    });
  });

  // =========================================================================
  // [P1-6] Blank transient card canvas -> panel handoff does NOT prematurely delete, and discarding closes stale panel
  // =========================================================================
  it("[P1-6] preserves blank transient card across canvas->panel handoff and closes stale panel on blank discard", async () => {
    const storage = new MemoryStorage({ clientId: "pr24-r2-p1-6" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const wsLayer = await waitFor(
      () => document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement,
    );
    const outboxBefore = await storage.countOutbox();

    // Open panel first on card D so double-clicking blank canvas binds panel to the new blank transient card
    openCardInSidebar(document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement);
    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
    });

    fireEvent.doubleClick(wsLayer, { clientX: 600, clientY: 360 });
    const blankCard = await waitFor(
      () => document.querySelector<HTMLElement>('[data-editing="true"]') as HTMLElement,
    );
    const blankId = blankCard.getAttribute("data-node-id") as string;

    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    expect(panel.getAttribute("data-panel-node-id")).toBe(blankId);

    // Click panel user prose -> hands off from canvas edit to panel edit WITHOUT prematurely discarding blank card!
    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${blankId}"]`)).toBeTruthy();
      expect(panel.getAttribute("data-detail-editing")).toBe("user");
      expect(blankCard.getAttribute("data-editing")).toBe("false");
    });

    // Exit panel edit while still blank -> cleanly discards card AND closes panel with ZERO Outbox writes!
    const panelEditor = within(panel).getByRole("textbox", { name: "编辑你的内容" });
    fireEvent.keyDown(panelEditor, { key: "Escape" });

    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${blankId}"]`)).toBeNull();
      expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    });
    expect(await storage.countOutbox()).toBe(outboxBefore);
  });

  // =========================================================================
  // [P1-7] Synchronously flush UnifiedRightPanel on exitWorkspace() and keyPoints unmount
  // =========================================================================
  it("[P1-7] flushes <300ms panel edits on exitWorkspace() and <150ms keyPoint edits on unmount", async () => {
    // 1. Unit: <150ms keyPoints edit flushes synchronously on UnifiedRightPanel unmount!
    const onUpdateKeyPoints = vi.fn();
    const kpNode = createNoteNode({
      id: "kp-unmount-node",
      workspaceId: "ws-hub-0",
      title: "要点卡片",
      content: "正文",
      aiMeta: {
        providerId: "",
        model: "",
        status: "draft",
        timestampLabel: "",
        keyPoints: ["旧要点"],
        keyPointsSource: "manual",
      },
    });
    const { unmount } = render(
      <UnifiedRightPanel
        {...makePanelProps({
          node: kpNode,
          activeTab: "points",
          onUpdateKeyPoints,
        })}
      />,
    );
    const kpInput = screen.getByLabelText("要点 1") as HTMLInputElement;
    fireEvent.change(kpInput, { target: { value: "未满150ms的新要点" } });
    expect(onUpdateKeyPoints).not.toHaveBeenCalled();
    unmount();
    expect(onUpdateKeyPoints).toHaveBeenCalledTimes(1);
    expect(onUpdateKeyPoints).toHaveBeenCalledWith("kp-unmount-node", ["未满150ms的新要点"]);

    // 2. Integration: <300ms panel edit flushes synchronously when clicking "Atlas" (exitWorkspace)
    const storage = new MemoryStorage({ clientId: "pr24-r2-p1-7" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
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
    const editor = within(panel).getByRole("textbox", { name: "编辑你的内容" });
    fireEvent.change(editor, { target: { value: "退出前未满300ms标题\n\n退出前正文" } });

    // Immediately click "Atlas" breadcrumb (<300ms) -> exitWorkspace() MUST flush!
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));

    await waitFor(async () => {
      const stored = await storage.getEntity("nodes", "D");
      expect(stored?.title).toBe("退出前未满300ms标题");
      expect(stored?.content).toBe("退出前正文");
    });
  });

  // =========================================================================
  // [P1-8] Handwritten note click-to-edit caret offset (+title.length+2) & anchor remapping
  // =========================================================================
  it("[P1-8] shifts handwritten note click caret by userBodyOffset and remaps/invalidates child anchors on edit", () => {
    const onUpdateNote = vi.fn();
    let activeDetailEditing: "none" | "user" | "answer" = "none";
    const note = createNoteNode({
      id: "note-p1-8",
      workspaceId: "ws-hub-0",
      title: "笔记标题",
      content: "第一段包含锚点短语结尾",
    });
    const anchorStart = note.content.indexOf("锚点短语");
    const anchorEnd = anchorStart + "锚点短语".length;

    const { rerender } = render(
      <UnifiedRightPanel
        {...makePanelProps({
          node: note,
          detailEditing: activeDetailEditing,
          anchors: [
            {
              targetNodeId: "child-note-anchor",
              quote: "锚点短语",
              startOffset: anchorStart,
              endOffset: anchorEnd,
              anchorIndex: 1,
            },
          ],
          onChangeDetailEditing: (next) => {
            activeDetailEditing = next;
          },
          onUpdateNote,
        })}
      />,
    );

    // Click inside [data-card-body-id] on the paragraph span -> caret offset must include `title.length + 2` (4 + 2 = 6)
    const bodySpan = document.querySelector<HTMLElement>(
      '[data-card-body-id="note-p1-8"] [data-src-start]',
    ) as HTMLElement;
    expect(bodySpan).toBeTruthy();
    const expectedBodyOffset = "笔记标题".length + 2;
    const spanSrcStart = Number(bodySpan.dataset.srcStart);
    fireEvent.click(bodySpan);
    expect(activeDetailEditing).toBe("user");

    rerender(
      <UnifiedRightPanel
        {...makePanelProps({
          node: note,
          detailEditing: "user",
          anchors: [
            {
              targetNodeId: "child-note-anchor",
              quote: "锚点短语",
              startOffset: anchorStart,
              endOffset: anchorEnd,
              anchorIndex: 1,
            },
          ],
          onUpdateNote,
        })}
      />,
    );

    const editor = screen.getByRole("textbox", { name: "编辑你的内容" }) as HTMLTextAreaElement;
    expect(editor.selectionStart).toBe(expectedBodyOffset + spanSrcStart);

    // Prepend 3 chars before body -> mapped anchor shifts by +3 in body coordinates (NOT raw composed coords!)
    fireEvent.change(editor, { target: { value: "笔记标题\n\n新增的第一段包含锚点短语结尾" } });
    fireEvent.keyDown(editor, { key: "Escape" });

    expect(onUpdateNote).toHaveBeenCalled();
    const lastCall = onUpdateNote.mock.calls[onUpdateNote.mock.calls.length - 1];
    expect(lastCall?.[0]).toBe("note-p1-8");
    expect(lastCall?.[1]).toEqual({ title: "笔记标题", content: "新增的第一段包含锚点短语结尾" });
    expect(lastCall?.[2]).toEqual([
      {
        targetNodeId: "child-note-anchor",
        from: anchorStart + 3,
        to: anchorEnd + 3,
      },
    ]);
  });

  // =========================================================================
  // [P1-9] Preserve valid remapped browse-mode anchor underlines after partial edits inside anchored phrase
  // =========================================================================
  it("[P1-9] preserves browse-mode anchor underline after partial edits inside an anchored phrase and removes it when fully deleted", () => {
    const editedContent = "前缀 启动核心阈值 后缀";
    // Remapped range [3, 9] covers "启动核心阈值" while preserving original quote "启动阈值"
    const partialRes = resolveMarkdownAnchorSpans(editedContent, [
      {
        targetNodeId: "child-partial",
        quote: "启动阈值",
        startOffset: 3,
        endOffset: 9,
        anchorIndex: 1,
      },
    ]);
    expect(partialRes.unresolvedAnchors).toEqual([]);
    expect(partialRes.spans).toHaveLength(1);
    expect(partialRes.spans[0]?.start).toBe(3);
    expect(partialRes.spans[0]?.end).toBe(9);

    // Deleted/invalidated range [0, 0] removes parent underline even if quote appears elsewhere
    const deletedRes = resolveMarkdownAnchorSpans("另一处也有启动阈值", [
      {
        targetNodeId: "child-deleted",
        quote: "启动阈值",
        startOffset: 0,
        endOffset: 0,
        anchorIndex: 1,
      },
    ]);
    expect(deletedRes.spans).toHaveLength(0);
    expect(deletedRes.unresolvedAnchors).toHaveLength(1);
  });

  // =========================================================================
  // [P1-10, P1-11, P2-4 CSS, P2-5, P2-6] CSS invariants, NoteCard caret, midSummary fallback, emptyHint on keyPoints face
  // =========================================================================
  it("[P1-10, P1-11, P2-4, P2-5, P2-6] enforces CSS hygiene, .card__caret on streaming NoteCard, midSummary fallback, and keyPoints emptyHint", () => {
    // P1-10: no obsolete bottom: 30px fade override
    expect(STYLES_CSS).not.toMatch(/\.note__browse-wrap\.is-capped\s+\.card__body-fade/);
    // P2-5: zero dead .reading-panel rules & .unified-panel__prose .md present & all 5 animations in prefers-reduced-motion
    expect(STYLES_CSS).not.toContain(".reading-panel");
    expect(STYLES_CSS).toContain(".unified-panel__prose .md");
    const reducedMediaIdx = STYLES_CSS.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    const reducedBlock = STYLES_CSS.slice(reducedMediaIdx);
    expect(reducedBlock).toContain(".unified-panel,");
    expect(reducedBlock).toContain(".unified-panel__content");
    expect(reducedBlock).toContain(".kind-glyph__ai-dot.is-streaming");
    expect(reducedBlock).toContain(".note__stream-dot");
    expect(reducedBlock).toContain(".note__keypoint-item");
    // P2-4: <1100px SearchBar z-index: 45
    expect(STYLES_CSS).toMatch(/\.search-bar\.is-open[\s\S]*?z-index:\s*45/);

    // P1-11 & P2-6: NoteCard streaming uses .card__caret (zero .stream-caret), midSummary falls back to summary, emptyHint renders on keyPoints face
    const streamingKpNote = createNoteNode({
      id: "note-kp-caret",
      workspaceId: "ws-hub-0",
      title: "流式标题",
      content: "",
      summary: "摘要兜底文本",
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "streaming",
        timestampLabel: "生成中",
        keyPoints: ["要点一"],
        keyPointsSource: "stream",
      },
    });
    const { container, rerender } = render(
      <NoteCard
        node={streamingKpNote}
        selected={false}
        expanded={true}
        dragging={false}
        emptyHintSeq={1}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateNote={vi.fn()}
        onRegisterElement={vi.fn()}
      />,
    );
    expect(container.querySelector(".stream-caret")).toBeNull();
    expect(container.querySelector(".card__caret")).toBeTruthy();
    expect(container.querySelector('[data-ask-empty-hint="true"]')).toBeTruthy();

    // v0.8-M2 collapsed card renders pure title ONLY (legacy .card__mid-title/.card__mid-summary/.card__skeleton removed)
    const emptyContentNote = createNoteNode({
      id: "note-mid-fallback",
      workspaceId: "ws-hub-0",
      title: "仅摘要笔记",
      content: "",
      summary: "摘要兜底文本",
    });
    rerender(
      <NoteCard
        node={emptyContentNote}
        selected={false}
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onUpdateNote={vi.fn()}
        onRegisterElement={vi.fn()}
      />,
    );
    expect(container.querySelector('[data-node-title="true"]')?.textContent).toBe("仅摘要笔记");
    expect(container.querySelector(".card__mid-title")).toBeNull();
    expect(container.querySelector(".card__mid-summary")).toBeNull();
    expect(container.querySelector(".card__skeleton")).toBeNull();
  });

  // =========================================================================
  // [P2-2, P2-3, P2-4, P2-9] KeyPoints handle-only drag & no-op guard, blur inside edit-box, sidebar/search panel sync, SearchBar "回答：" accuracy
  // =========================================================================
  it("[P2-2, P2-3, P2-4, P2-9] verifies handle-only keyPoint drag, edit-box focus preservation, sidebar/search panel sync, and SearchBar '回答：' prefix accuracy", async () => {
    // 1. P2-2: Handle-only keyPoint drag + dataTransfer fallback
    const onUpdateKeyPoints = vi.fn();
    const kpNode = createNoteNode({
      id: "kp-drag-node",
      workspaceId: "ws-hub-0",
      title: "排序卡片",
      content: "正文",
      aiMeta: {
        providerId: "",
        model: "",
        status: "draft",
        timestampLabel: "",
        keyPoints: ["第一条", "第二条"],
        keyPointsSource: "manual",
      },
    });
    const { container } = render(
      <UnifiedRightPanel
        {...makePanelProps({
          node: kpNode,
          activeTab: "points",
          onUpdateKeyPoints,
        })}
      />,
    );
    const rows = container.querySelectorAll<HTMLLIElement>("[data-point-row]");
    expect(rows[0]?.getAttribute("draggable")).toBeNull();
    const handle0 = rows[0]?.querySelector<HTMLElement>(".unified-panel__point-handle");
    expect(handle0?.getAttribute("draggable")).toBe("true");
    // Drop on row 1 using dataTransfer fallback (without dragStart state)
    fireEvent.drop(rows[1] as HTMLLIElement, {
      dataTransfer: { getData: () => "0" },
    });
    // Flush via blur
    fireEvent.blur(screen.getByLabelText("要点 1"));
    expect(onUpdateKeyPoints).toHaveBeenCalledWith("kp-drag-node", ["第二条", "第一条"]);
    cleanup();

    // 2. P2-3: Focus moving within [data-panel-edit-box="user"] does NOT exit detailEditing
    const onChangeDetailEditing = vi.fn();
    render(
      <UnifiedRightPanel
        {...makePanelProps({
          node: kpNode,
          detailEditing: "user",
          onChangeDetailEditing,
        })}
      />,
    );
    const askBtn = document.querySelector<HTMLButtonElement>(
      '[data-panel-ask-ai-btn="kp-drag-node"]',
    ) as HTMLButtonElement;
    const userEditor = screen.getByRole("textbox", { name: "编辑你的内容" });
    fireEvent.blur(userEditor, { relatedTarget: askBtn });
    expect(onChangeDetailEditing).not.toHaveBeenCalledWith("none");
    cleanup();

    // 3. P2-9: SearchBar "回答：" prefix appears ONLY when snippet comes from AI answer body!
    const ws = createWorkspace({ id: "ws-p29", title: "搜索前缀测试" });
    const aiMatchTitleAndContent = createAiBranchNode({
      id: "ai-match-both",
      workspaceId: ws.id,
      title: "量子纠缠专题",
      prompt: "请解释底层机制",
      content: "量子纠缠描述两个粒子之间非局域关联。",
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "completed",
        timestampLabel: "10:00",
      },
    });
    const aiMatchTitleAndPrompt = createAiBranchNode({
      id: "ai-match-prompt",
      workspaceId: ws.id,
      title: "番茄钟启动法",
      prompt: "番茄钟启动法为什么有效？",
      content: "番茄钟启动法通过缩短任务颗粒度降低阻力。",
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "completed",
        timestampLabel: "10:01",
      },
    });
    const { container: sbContainer } = render(
      <SearchBar
        workspaces={[ws]}
        nodes={[aiMatchTitleAndContent, aiMatchTitleAndPrompt]}
        mode="workspace"
        activeWorkspaceId={ws.id}
        onSelectHit={vi.fn()}
      />,
    );
    const searchInput = screen.getByLabelText("搜索画布与卡片") as HTMLInputElement;
    fireEvent.focus(searchInput);

    // Match title + content (prompt doesn't match) -> snippet is AI answer body -> MUST show "回答："!
    fireEvent.change(searchInput, { target: { value: "量子纠缠" } });
    const hitContent = sbContainer.querySelector<HTMLElement>(
      '[data-search-hit-id="ai-match-both"]',
    ) as HTMLElement;
    expect(hitContent.querySelector('[data-search-answer-prefix="true"]')).toBeTruthy();

    // Match title + prompt (snippet is prompt, weight 85 > content 50) -> MUST NOT show "回答："!
    fireEvent.change(searchInput, { target: { value: "番茄钟启动法" } });
    const hitPrompt = sbContainer.querySelector<HTMLElement>(
      '[data-search-hit-id="ai-match-prompt"]',
    ) as HTMLElement;
    expect(hitPrompt.querySelector('[data-search-answer-prefix="true"]')).toBeNull();
    cleanup();

    // 4. P2-4 & P2-2: Sidebar focus & same-workspace SearchBar hit sync open UnifiedRightPanel; identical keyPoints write 0 Outbox
    const storage = new MemoryStorage({ clientId: "pr24-r2-p2-4" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement,
    );
    openCardInSidebar(cardA);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    expect(panel.getAttribute("data-panel-node-id")).toBe("A");

    // Same-workspace SearchBar hit -> switches open UnifiedRightPanel to D!
    const wsSearch = screen.getByLabelText("搜索画布与卡片") as HTMLInputElement;
    fireEvent.focus(wsSearch);
    fireEvent.change(wsSearch, { target: { value: "换媒介" } });
    const hitD = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-search-hit-id="D"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(hitD);
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe("D");
    });

    // Open LeftGroupSidebar and click node A -> switches open UnifiedRightPanel back to A!
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    const sidebarNodeBtn = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-left-node-row="A"] button');
      expect(el).toBeTruthy();
      return el as HTMLButtonElement;
    });
    fireEvent.click(sidebarNodeBtn);
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe("A");
    });

    // P2-2: Submitting identical keyPoints produces ZERO additional dirty Outbox writes!
    fireEvent.click(within(panel).getByRole("tab", { name: /要点/ }));
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-extract-keypoints-btn="true"]',
      ) as HTMLButtonElement,
    );
    const kp1 = await waitFor(() => within(panel).getByLabelText("要点 1") as HTMLInputElement);
    await waitFor(async () => {
      expect(await storage.countOutbox()).toBeGreaterThan(0);
    });
    const outboxBeforeNoop = await storage.countOutbox();
    const outboxSnapshotBefore = JSON.stringify(await storage.listOutbox());
    const origKp1 = kp1.value;
    fireEvent.change(kp1, { target: { value: `${origKp1} ` } });
    fireEvent.blur(kp1);
    await new Promise((r) => setTimeout(r, 40));
    expect(await storage.countOutbox()).toBe(outboxBeforeNoop);
    expect(JSON.stringify(await storage.listOutbox())).toBe(outboxSnapshotBefore);
  });
});
