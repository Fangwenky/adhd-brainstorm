import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  serializeTableToMarkdown,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { isNodeBlankForCleanup } from "./canvas/interactionStateMachine.js";
import { SearchBar } from "./components/SearchBar.js";
import { createDemoDataset } from "./data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
} from "./persistence/spatialPersistence.js";
import { MockStreamEngine } from "./stream/mockStreamEngine.js";
import { StreamCoordinator, type StreamCoordinatorEvent } from "./stream/streamCoordinator.js";

function waitForElement<T extends Element = HTMLElement>(selector: string): Promise<T> {
  return waitFor(() => {
    const el = document.querySelector<T>(selector);
    expect(el).toBeTruthy();
    return el as T;
  });
}

function openTableAiBar(cardEl: HTMLElement): HTMLInputElement {
  const moreBtn = cardEl.querySelector<HTMLButtonElement>(
    '[aria-label="表格更多操作"]',
  ) as HTMLButtonElement;
  expect(moreBtn).toBeTruthy();
  fireEvent.click(moreBtn);
  const aiMenuItem = Array.from(
    cardEl.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
  ).find((btn) => btn.textContent?.includes("AI 生成"));
  expect(aiMenuItem).toBeTruthy();
  fireEvent.click(aiMenuItem as HTMLButtonElement);
  const aiInput = cardEl.querySelector<HTMLInputElement>(
    '[aria-label="AI 表格生成提示"]',
  ) as HTMLInputElement;
  expect(aiInput).toBeTruthy();
  return aiInput;
}

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

async function seedOpenAiProfile(storage: MemoryStorage, id = "prof-r3"): Promise<void> {
  await storage.putEntity(
    "provider_profiles",
    {
      id,
      name: "Test OpenAI R3",
      adapter_kind: "openai_compat",
      base_url: "https://api.example.com/v1",
      default_model: "gpt-4o-mini",
      config_json: JSON.stringify({ useProxy: false }),
      encrypted_secret: null,
      sync_scope: "cloud",
    },
    { skipOutbox: true },
  );
  await storage.setLocalSecret(id, "sk-test-r3");
}

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "paper";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  if (typeof Range !== "undefined" && !Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () =>
      ({
        x: 200,
        y: 200,
        width: 40,
        height: 18,
        top: 200,
        right: 240,
        bottom: 218,
        left: 200,
        toJSON: () => ({}),
      }) as DOMRect;
  }
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PR #13 Round 3 Regressions (5 P1s + 5 P2s)", () => {
  it("[P1-1] transient blank TableCard auto-cleans with 0 IDB / D1 outbox push after typing spaces and clearing back to empty", async () => {
    // 1. Direct unit check: derived Markdown `content` MUST NOT prevent blank-table detection
    const tableWithDerivedMarkdown = createTableNode({
      id: "tbl-blank-md",
      workspaceId: "ws-hub-0",
      title: "",
      x: 100,
      y: 100,
    });
    const withDerivedContent = {
      ...tableWithDerivedMarkdown,
      content: serializeTableToMarkdown(tableWithDerivedMarkdown.table),
    };
    expect(withDerivedContent.content.trim().length).toBeGreaterThan(0);
    expect(isNodeBlankForCleanup(withDerivedContent)).toBe(true);

    // 2. Full App flow: spawn transient blank TableCard -> type spaces -> clear -> 2-stage Escape -> cleaned up with 0 outbox
    const storage = new MemoryStorage({ clientId: "r3-p1-1-blank-table" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const ws = await storage.getEntity("workspaces", "ws-hub-0");
    if (ws) {
      await storage.putEntity(
        "workspaces",
        { ...ws, default_card_kind: "table" },
        { skipOutbox: true },
      );
    }

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );
    const wsLayer = await waitForElement<HTMLElement>(".workspace-layer");

    fireEvent.doubleClick(wsLayer, { clientX: 640, clientY: 360 });
    const editingCard = await waitForElement<HTMLElement>(
      '[data-editing="true"][data-node-kind="table"]',
    );
    const spawnedId = editingCard.getAttribute("data-node-id") as string;
    const cell00 = editingCard.querySelector<HTMLInputElement>(
      '[data-table-cell="0:0"]',
    ) as HTMLInputElement;
    expect(cell00).toBeTruthy();

    // Type spaces (which populates derived Markdown `node.content`) and then clear back to ""
    fireEvent.change(cell00, { target: { value: "   " } });
    fireEvent.change(cell00, { target: { value: "" } });

    // Two-stage Escape exits editing -> blank table auto-cleans with 0 IDB & 0 outbox entries
    fireEvent.keyDown(cell00, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${spawnedId}"]`)).toBeNull();
    });
    expect(await storage.getEntity("nodes", spawnedId)).toBeNull();
    expect(await storage.listOutbox()).toHaveLength(0);
  });

  it("[P1-2] table stream (real StreamCoordinator & Demo MockStreamEngine) whose target node converts to ai_branch mid-stream does NOT overwrite ai_branch or write dirty outbox", async () => {
    // 1. Unit check: MockStreamEngine tags explicit streamMode ("table" vs "ai_branch")
    const mockEngine = new MockStreamEngine(100);
    mockEngine.start("t-1", "| 列1 | 列2 |\n| --- | --- |\n| A | B |\n", "table");
    mockEngine.start("a-1", "普通文本回复", "structured");
    const tickUpdates = mockEngine.tick();
    const tUpd = tickUpdates.find((u) => u.nodeId === "t-1");
    const aUpd = tickUpdates.find((u) => u.nodeId === "a-1");
    expect(tUpd?.streamMode).toBe("table");
    expect(aUpd?.streamMode).toBe("ai_branch");

    // 2. Real StreamCoordinator path: table stream started, node converted to ai_branch mid-stream -> storage & events tagged cleanly, ai_branch untouched!
    const storage = new MemoryStorage({ clientId: "r3-p1-2-coord" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-r3-p1-2");

    const tableNode = createTableNode({
      id: "node-convert-real",
      workspaceId: "ws-hub-0",
      title: "待转换表格",
      x: 120,
      y: 120,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableNode), { skipOutbox: true });

    let releaseSecondChunk!: () => void;
    const secondChunkGate = new Promise<void>((resolve) => {
      releaseSecondChunk = resolve;
    });
    let firstChunkDelivered!: () => void;
    const firstChunkReady = new Promise<void>((resolve) => {
      firstChunkDelivered = resolve;
    });

    const sseFetch = vi.fn(async () => {
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: "| 项 | 值 |\n| --- | --- |\n| 1 | A |\n" } }] })}\n\n`,
            ),
          );
          firstChunkDelivered();
          await secondChunkGate;
          controller.enqueue(
            encoder.encode(
              `data: ${JSON.stringify({ choices: [{ delta: { content: "| 2 | B |\n" } }] })}\n\n`,
            ),
          );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream; charset=utf-8" },
      });
    }) as unknown as typeof fetch;

    const events: StreamCoordinatorEvent[] = [];
    const coord = new StreamCoordinator({ storage, fetchImpl: sseFetch });
    coord.subscribe((ev) => events.push(ev));

    const handle = await coord.startBranchStream({
      nodeId: "node-convert-real",
      profileId: "prof-r3-p1-2",
      prompt: "生成对照表",
      enableStructuredSummary: false,
    });

    await firstChunkReady;

    // Simulate mid-stream conversion of the node in storage from `table` to `ai_branch`
    const convertedAiNode = createAiBranchNode({
      id: "node-convert-real",
      workspaceId: "ws-hub-0",
      prompt: "已转换为 AI 卡片",
      content: "保留下来的 AI 回答正文",
      x: 120,
      y: 120,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(convertedAiNode), { skipOutbox: true });

    releaseSecondChunk();
    const result = await handle.done;
    expect(result.streamMode).toBe("table");
    expect(events.every((e) => e.streamMode === "table")).toBe(true);

    const storedAfter = await storage.getEntity("nodes", "node-convert-real");
    expect(storedAfter?.kind).toBe("ai_branch");
    expect(storedAfter?.content).toBe("保留下来的 AI 回答正文");
    expect(await storage.listOutbox()).toHaveLength(0);
    coord.dispose();

    // 3. Full App Demo MockStreamEngine tick/completion path: a `streamMode: "table"` tick & completion
    // targeting a node whose current kind is `ai_branch` MUST NOT overwrite the ai_branch node or push dirty outbox!
    cleanup();
    const demoStorage = new MemoryStorage({ clientId: "r3-p1-2-demo" });
    await seedDemoDatasetIntoStorage(demoStorage, createDemoDataset());
    const originalNodeA = await demoStorage.getEntity("nodes", "A");
    expect(originalNodeA?.kind).toBe("ai_branch");
    const originalContentA = originalNodeA?.content ?? "";
    expect(originalContentA.length).toBeGreaterThan(0);

    let emittedMismatch = false;
    vi.spyOn(MockStreamEngine.prototype, "activeCount").mockImplementation(() =>
      emittedMismatch ? 0 : 1,
    );
    vi.spyOn(MockStreamEngine.prototype, "tick").mockImplementation(() => {
      if (emittedMismatch) return [];
      emittedMismatch = true;
      return [
        {
          nodeId: "A",
          streamMode: "table",
          content: "| 脏列1 | 脏列2 |\n| --- | --- |\n| 脏值1 | 脏值2 |",
          completed: true,
          table: {
            columns: [
              { id: "c1", label: "脏列1" },
              { id: "c2", label: "脏列2" },
            ],
            rows: [{ id: "r1", cells: { c1: "脏值1", c2: "脏值2" } }],
          },
        },
      ];
    });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={demoStorage} fetchImpl={createOfflineFetch()} />,
    );

    await waitForElement<HTMLElement>('[data-node-id="A"]');
    // Wait for the 45ms MockStreamEngine interval to fire and process the mismatched table tick
    await waitFor(() => {
      expect(emittedMismatch).toBe(true);
    });
    await new Promise((r) => setTimeout(r, 120));

    const nodeAEl = document.querySelector<HTMLElement>('[data-node-id="A"]');
    expect(nodeAEl?.getAttribute("data-node-kind")).toBe("ai_branch");
    expect(nodeAEl?.textContent).not.toContain("脏列1");
    expect(nodeAEl?.textContent).not.toContain("脏值1");

    const storedA = await demoStorage.getEntity("nodes", "A");
    expect(storedA?.kind).toBe("ai_branch");
    expect(storedA?.content).toBe(originalContentA);
    expect(await demoStorage.listOutbox()).toHaveLength(0);
  });

  it("[P1-3] handleUpdateTable synchronously ignores buffered onChange events while a table stream is active (even before React re-renders)", async () => {
    const storage = new MemoryStorage({ clientId: "r3-p1-3-lock" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const tableNode = createTableNode({
      id: "tbl-sync-lock",
      workspaceId: "ws-hub-0",
      title: "同步写锁测试表",
      x: 160,
      y: 160,
      table: {
        columns: [
          { id: "c1", label: "维度" },
          { id: "c2", label: "结论" },
        ],
        rows: [{ id: "r1", cells: { c1: "初始值", c2: "原始结论" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableNode), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );
    const cardEl = await waitForElement<HTMLElement>('[data-node-id="tbl-sync-lock"]');

    // Enter editing mode on the table so cell input is active and editable
    fireEvent.doubleClick(cardEl);
    await waitFor(() => {
      expect(cardEl.getAttribute("data-editing")).toBe("true");
    });

    // Open AI generation bar and enter prompt
    const aiInput = openTableAiBar(cardEl);
    fireEvent.change(aiInput, { target: { value: "生成竞品对比" } });

    const cell00 = cardEl.querySelector<HTMLInputElement>(
      '[data-table-cell="0:0"]',
    ) as HTMLInputElement;
    expect(cell00.value).toBe("初始值");

    // In the SAME synchronous act batch (before React re-renders `streaming={true}` onto TableCard!),
    // trigger AI generation AND immediately fire a buffered cell change event!
    act(() => {
      fireEvent.keyDown(aiInput, { key: "Enter" });
      fireEvent.change(cell00, { target: { value: "竞态脏写内容" } });
    });

    // Stop streaming immediately so MockStreamEngine doesn't overwrite our assertion
    const stopBtn = await waitFor(() =>
      cardEl.querySelector<HTMLButtonElement>(".table-card__ai-bar button.card__action-btn"),
    );
    if (stopBtn?.textContent?.includes("停止")) {
      fireEvent.click(stopBtn);
    }

    // The buffered `onChange` MUST have been dropped by the synchronous ref-level lock!
    const stored = await storage.getEntity("nodes", "tbl-sync-lock");
    expect(stored?.table_json).not.toContain("竞态脏写内容");
    expect(cardEl.textContent).not.toContain("竞态脏写内容");
  });

  it("[P1-4] opening SearchBar or clicking .hud cancels Home Atlas 220ms pending single-click timer and overlay guard prevents entry", async () => {
    const storage = new MemoryStorage({ clientId: "r3-p1-4-atlas-timer" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const docCard = await waitForElement<HTMLElement>('[data-workspace-id="ws-hub-0"]');

    // 1. Single-click a Home Atlas workspace card -> arms 220ms timer -> immediately open SearchBar via '/'
    fireEvent.pointerDown(docCard, { button: 0, clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(docCard, { button: 0, clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.keyDown(window, { key: "/" });

    await new Promise((r) => setTimeout(r, 280));
    // Must STILL be on Home Atlas (NOT entered workspace!)
    expect(document.querySelector(".hud--crumb")?.textContent).toContain("Atlas");
    expect(document.querySelector('[data-workspace-id="ws-hub-0"]')).toBeTruthy();

    // Close SearchBar
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "搜索画布与卡片" }), {
      key: "Escape",
    });

    // 2. Single-click Home Atlas workspace card -> immediately click `.hud` Settings button
    fireEvent.pointerDown(docCard, { button: 0, clientX: 200, clientY: 200, pointerId: 2 });
    fireEvent.pointerUp(docCard, { button: 0, clientX: 200, clientY: 200, pointerId: 2 });
    const settingsBtn = screen.getByRole("button", { name: "设置" });
    fireEvent.pointerDown(settingsBtn);
    fireEvent.click(settingsBtn);

    await new Promise((r) => setTimeout(r, 280));
    // Must STILL be on Home Atlas with Settings modal open!
    expect(document.querySelector(".hud--crumb")?.textContent).toContain("Atlas");
    expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();
  });

  it("[P1-5] two-stage Escape on TableCard cells: 1st Escape blurs cell keeping table editing active; 2nd Escape exits table editing", async () => {
    const storage = new MemoryStorage({ clientId: "r3-p1-5-two-stage-esc" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const existingTable = createTableNode({
      id: "tbl-two-stage-esc",
      workspaceId: "ws-hub-0",
      title: "两段 Escape 表格",
      x: 180,
      y: 180,
      table: {
        columns: [
          { id: "c1", label: "指标" },
          { id: "c2", label: "数值" },
        ],
        rows: [{ id: "r1", cells: { c1: "延迟", c2: "12ms" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(existingTable), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );
    const cardEl = await waitForElement<HTMLElement>('[data-node-id="tbl-two-stage-esc"]');

    // Double-click cell (0, 0) to enter edit mode & focus the cell input
    const cell00 = cardEl.querySelector<HTMLInputElement>(
      '[data-table-cell="0:0"]',
    ) as HTMLInputElement;
    fireEvent.doubleClick(cell00);
    await waitFor(() => {
      expect(cardEl.getAttribute("data-editing")).toBe("true");
      expect(document.activeElement).toBe(cell00);
    });

    // Stage 1 Escape: ONLY blurs cell input; table card stays in editing mode!
    fireEvent.keyDown(cell00, { key: "Escape" });
    expect(document.activeElement).not.toBe(cell00);
    expect(cardEl.getAttribute("data-editing")).toBe("true");

    // Stage 2 Escape: global Escape exits table card editing mode (and stays on child workspace!)
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(cardEl.getAttribute("data-editing")).toBe("false");
    });
    // Still inside child workspace (not exited to Atlas!)
    expect(document.querySelector(".workspace-layer")).toBeTruthy();
  });

  it("[P2-1] outside pointerdown closing SearchBar swallows trailing click on underlying button without eating later clicks", () => {
    vi.useFakeTimers();
    const underlyingClick = vi.fn();
    const onSelectHit = vi.fn();

    render(
      <div>
        <SearchBar
          workspaces={[]}
          nodes={[]}
          mode="atlas"
          activeWorkspaceId={null}
          onSelectHit={onSelectHit}
        />
        <button type="button" onClick={underlyingClick}>
          底层按钮
        </button>
      </div>,
    );

    const searchInput = screen.getByRole("searchbox", { name: "搜索画布与卡片" });
    fireEvent.focus(searchInput);
    expect(document.querySelector(".search-bar.is-open")).toBeTruthy();

    const underlyingBtn = screen.getByRole("button", { name: "底层按钮" });
    // Same pointer gesture: pointerdown outside closes SearchBar -> trailing click MUST be swallowed!
    fireEvent.pointerDown(underlyingBtn);
    expect(document.querySelector(".search-bar.is-open")).toBeNull();
    fireEvent.click(underlyingBtn);
    expect(underlyingClick).toHaveBeenCalledTimes(0);

    // Subsequent normal click MUST work!
    fireEvent.click(underlyingBtn);
    expect(underlyingClick).toHaveBeenCalledTimes(1);

    // Also test timeout cleanup: outside pointerdown WITHOUT a trailing click must NOT eat a click 500ms later!
    fireEvent.focus(searchInput);
    fireEvent.pointerDown(underlyingBtn);
    vi.advanceTimersByTime(500);
    fireEvent.click(underlyingBtn);
    expect(underlyingClick).toHaveBeenCalledTimes(2);
  });

  it("[P2-2 & P2-5] Enter while focused on a button does NOT enter card edit; Delete while dragging does NOT delete card; Safari/Firefox pointerdown on card B button exits card A edit; TreeWalker excludes .card__anchor", async () => {
    const storage = new MemoryStorage({ clientId: "r3-p2-2-and-5" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const noteA = createNoteNode({
      id: "note-a-r3",
      workspaceId: "ws-hub-0",
      title: "卡片 A",
      content: "内容 A",
      x: 120,
      y: 120,
    });
    const noteB = createNoteNode({
      id: "note-b-r3",
      workspaceId: "ws-hub-0",
      title: "卡片 B",
      content: "内容 B",
      x: 480,
      y: 120,
    });
    const aiAnchorNode = createAiBranchNode({
      id: "ai-anchor-r3",
      workspaceId: "ws-hub-0",
      prompt: "锚点段落测试",
      content: "锚点短语 后面是正常可选词组",
      x: 120,
      y: 360,
    });
    const childAnchorTarget = createAiBranchNode({
      id: "ai-anchor-child-r3",
      workspaceId: "ws-hub-0",
      prompt: "子节点",
      content: "子回复",
      x: 480,
      y: 360,
      sourceSelection: {
        sourceNodeId: "ai-anchor-r3",
        quote: "锚点短语",
        startOffset: 0,
        endOffset: 4,
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(noteA), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(noteB), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(aiAnchorNode), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(childAnchorTarget), {
      skipOutbox: true,
    });
    await storage.putEntity(
      "edges",
      {
        id: "edge-anchor-r3",
        workspace_id: "ws-hub-0",
        source_node_id: "ai-anchor-r3",
        target_node_id: "ai-anchor-child-r3",
        kind: "branch",
        label: "",
      },
      { skipOutbox: true },
    );

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitForElement<HTMLElement>('[data-node-id="note-a-r3"]');
    const cardB = document.querySelector<HTMLElement>('[data-node-id="note-b-r3"]') as HTMLElement;
    const cardAi = document.querySelector<HTMLElement>(
      '[data-node-id="ai-anchor-r3"]',
    ) as HTMLElement;

    // 1. [P2-2] Select cardA, focus a button (e.g., "+ AI 问答"), press Enter -> MUST NOT enter editing on cardA!
    fireEvent.pointerDown(cardA, { button: 0, clientX: 150, clientY: 150, pointerId: 1 });
    fireEvent.pointerUp(cardA, { button: 0, clientX: 150, clientY: 150, pointerId: 1 });
    expect(cardA.classList.contains("is-selected")).toBe(true);
    expect(cardA.getAttribute("data-editing")).toBe("false");

    const addDefaultBtn = screen.getByRole("button", { name: "+ AI 问答" });
    addDefaultBtn.focus();
    expect(document.activeElement).toBe(addDefaultBtn);
    fireEvent.keyDown(addDefaultBtn, { key: "Enter" });
    expect(cardA.getAttribute("data-editing")).toBe("false");

    // 2. [P2-5a] While dragging cardA, Delete/Backspace MUST NOT delete cardA!
    addDefaultBtn.blur();
    fireEvent.pointerDown(cardA, { button: 0, clientX: 150, clientY: 150, pointerId: 2 });
    fireEvent.pointerMove(cardA, { clientX: 180, clientY: 160, pointerId: 2 });
    fireEvent.keyDown(window, { key: "Delete" });
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(document.querySelector('[data-node-id="note-a-r3"]')).toBeTruthy();
    fireEvent.pointerUp(cardA, { button: 0, clientX: 180, clientY: 160, pointerId: 2 });

    // 3. [P2-5b] Edit cardA, then fire ONLY pointerDown on a button inside cardB (no focus move, Safari/Firefox behavior) -> cardA exits editing!
    fireEvent.doubleClick(cardA);
    await waitFor(() => {
      expect(cardA.getAttribute("data-editing")).toBe("true");
    });
    const moreBtnB = cardB.querySelector<HTMLButtonElement>(
      '[aria-label="笔记更多操作"]',
    ) as HTMLButtonElement;
    fireEvent.pointerDown(moreBtnB, { button: 0, pointerId: 3 });
    expect(cardA.getAttribute("data-editing")).toBe("false");
    expect(cardB.classList.contains("is-selected")).toBe(true);

    // 4. [P2-5c] Double-clicking AI body paragraph with leading .card__anchor excludes .card__anchor in TreeWalker fallback!
    window.getSelection()?.removeAllRanges();
    const anchorBtn = cardAi.querySelector<HTMLElement>(".card__anchor");
    expect(anchorBtn).toBeTruthy();
    const paragraph = anchorBtn?.closest("p") as HTMLElement;
    expect(paragraph).toBeTruthy();
    fireEvent.doubleClick(paragraph);
    const selectedText = window.getSelection()?.toString() ?? "";
    expect(selectedText.length).toBeGreaterThan(0);
    expect(selectedText).not.toContain("锚点短语");
    expect("后面是正常可选词组").toContain(selectedText);
  });

  it("[P2-3] partial-row table stream followed by network/provider error preserves tableAiErrorByNodeId instead of silently clearing it", async () => {
    const storage = new MemoryStorage({ clientId: "r3-p2-3-partial-err" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-r3-p2-3");
    const tableNode = createTableNode({
      id: "tbl-partial-err",
      workspaceId: "ws-hub-0",
      title: "断流报错测试表",
      x: 150,
      y: 150,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableNode), { skipOutbox: true });

    const errorAfterRowFetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("api.example.com")) {
        const encoder = new TextEncoder();
        let pullIdx = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            pullIdx += 1;
            if (pullIdx === 1) {
              // Stream 1 complete valid row FIRST so the adapter parses >= 1 row...
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: "| 项目 | 状态 |\n| --- | --- |\n| 任务1 | 进行中 |\n" } }] })}\n\n`,
                ),
              );
              return;
            }
            // ...then fail with a network/provider error on the subsequent read!
            controller.error(new Error("Upstream connection reset"));
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      return new Response("<html>offline</html>", { status: 200 });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={errorAfterRowFetch} />);
    const cardEl = await waitForElement<HTMLElement>('[data-node-id="tbl-partial-err"]');

    const aiInput = openTableAiBar(cardEl);
    fireEvent.change(aiInput, { target: { value: "生成进度表" } });
    fireEvent.keyDown(aiInput, { key: "Enter" });

    // Error message MUST remain visible in .table-card__error-line EVEN THOUGH >= 1 valid row was parsed!
    await waitFor(() => {
      const errLine = cardEl.querySelector<HTMLElement>(".table-card__error-line");
      expect(errLine).toBeTruthy();
      expect(errLine?.textContent).toContain("Upstream connection reset");
    });
    // And the partial streamed row is still rendered!
    const cell00 = cardEl.querySelector<HTMLInputElement>('[data-table-cell="0:0"]');
    expect(cell00?.value).toBe("任务1");
  });

  it("[P2-4] Demo mode table AI generation synchronously updates prompt so both stop and completion persist the new prompt", async () => {
    // 1. Stop mid-stream path
    const storageStop = new MemoryStorage({ clientId: "r3-p2-4-stop" });
    await seedDemoDatasetIntoStorage(storageStop, createDemoDataset());
    const tableStop = createTableNode({
      id: "tbl-demo-prompt-stop",
      workspaceId: "ws-hub-0",
      title: "Demo 停止 Prompt 表",
      prompt: "旧提示词-stop",
      x: 150,
      y: 150,
    });
    await storageStop.putEntity("nodes", canvasNodeToSyncInput(tableStop), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storageStop} fetchImpl={createOfflineFetch()} />,
    );
    const cardStop = await waitForElement<HTMLElement>('[data-node-id="tbl-demo-prompt-stop"]');
    const aiInputStop = openTableAiBar(cardStop);
    fireEvent.change(aiInputStop, { target: { value: "全新提示词-stop" } });
    fireEvent.keyDown(aiInputStop, { key: "Enter" });

    // Wait 1 tick then stop mid-stream
    await new Promise((r) => setTimeout(r, 70));
    const stopBtn = cardStop.querySelector<HTMLButtonElement>(
      ".table-card__ai-bar button.card__action-btn",
    );
    expect(stopBtn?.textContent).toContain("停止");
    fireEvent.click(stopBtn as HTMLButtonElement);

    await waitFor(async () => {
      const saved = await storageStop.getEntity("nodes", "tbl-demo-prompt-stop");
      expect(saved?.prompt).toBe("全新提示词-stop");
    });

    // 2. Completion path
    cleanup();
    const storageComplete = new MemoryStorage({ clientId: "r3-p2-4-complete" });
    await seedDemoDatasetIntoStorage(storageComplete, createDemoDataset());
    const tableComplete = createTableNode({
      id: "tbl-demo-prompt-done",
      workspaceId: "ws-hub-0",
      title: "Demo 完成 Prompt 表",
      prompt: "旧提示词-done",
      x: 150,
      y: 150,
    });
    await storageComplete.putEntity("nodes", canvasNodeToSyncInput(tableComplete), {
      skipOutbox: true,
    });

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storageComplete}
        fetchImpl={createOfflineFetch()}
      />,
    );
    const cardDone = await waitForElement<HTMLElement>('[data-node-id="tbl-demo-prompt-done"]');
    const aiInputDone = openTableAiBar(cardDone);
    fireEvent.change(aiInputDone, { target: { value: "全新提示词-complete" } });
    fireEvent.keyDown(aiInputDone, { key: "Enter" });

    // Wait for MockStreamEngine completion and verify stored prompt is the NEW prompt!
    await waitFor(
      async () => {
        const outbox = await storageComplete.listOutbox();
        expect(outbox.length).toBeGreaterThan(0);
        const saved = await storageComplete.getEntity("nodes", "tbl-demo-prompt-done");
        expect(saved?.prompt).toBe("全新提示词-complete");
      },
      { timeout: 3000 },
    );
  });
});
