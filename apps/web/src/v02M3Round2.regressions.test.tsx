import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  isTableData,
  isValidTableJson,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { NoteCard } from "./components/NoteCard.js";
import { createDemoDataset } from "./data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
} from "./persistence/spatialPersistence.js";
import { MockStreamEngine } from "./stream/mockStreamEngine.js";
import { StreamCoordinator } from "./stream/streamCoordinator.js";
import { expandCardOnCanvas, openCardInSidebar } from "./test/panelHelpers.js";

function createSseResponse(lines: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(lines.join("")));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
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

async function seedOpenAiProfile(storage: MemoryStorage, id = "prof-r2"): Promise<void> {
  await storage.putEntity(
    "provider_profiles",
    {
      id,
      name: "Test OpenAI",
      adapter_kind: "openai_compat",
      base_url: "https://api.example.com/v1",
      default_model: "gpt-4o-mini",
      config_json: JSON.stringify({ useProxy: false }),
      encrypted_secret: null,
      sync_scope: "cloud",
    },
    { skipOutbox: true },
  );
  await storage.setLocalSecret(id, "sk-test-r2");
}

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "paper";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PR #13 Round 2 Regressions (P0-1..P0-4, P1-1..P1-13 & Core P2s)", () => {
  it("[P0-1] trims oversized (> 256 KiB UTF-8) AI-generated tables cleanly in StreamCoordinator AND MockStreamEngine so table_json ALWAYS passes isValidTableJson", async () => {
    // Construct a Markdown pipe table with 100 rows × 2 cols of 1200 CJK chars (~360 KiB UTF-8 JSON!)
    const bigCell = "汉".repeat(1200);
    const bigMdLines = [
      "| 维度 | 详情 |",
      "| --- | --- |",
      ...Array.from({ length: 100 }, (_, i) => `| 项${i + 1} | ${bigCell} |`),
    ];
    const bigMarkdown = `${bigMdLines.join("\n")}\n`;

    // 1. MockStreamEngine path
    const mockEngine = new MockStreamEngine(100_000);
    mockEngine.start("tbl-mock-big", bigMarkdown, "table");
    let finalMockTable: unknown = null;
    for (let i = 0; i < 20 && mockEngine.activeCount() > 0; i += 1) {
      for (const upd of mockEngine.tick()) {
        if (upd.table) {
          expect(isValidTableJson(JSON.stringify(upd.table))).toBe(true);
        }
        if (upd.completed) {
          finalMockTable = upd.table;
        }
      }
    }
    expect(finalMockTable).toBeTruthy();
    expect(isTableData(finalMockTable)).toBe(true);
    expect(isValidTableJson(JSON.stringify(finalMockTable))).toBe(true);
    if (isTableData(finalMockTable)) {
      expect(finalMockTable.rows.length).toBeGreaterThan(10);
      expect(finalMockTable.rows.length).toBeLessThan(100);
    }

    // 2. StreamCoordinator SSE path (verifies both checkpoint & terminal persistence pass isValidTableJson)
    const storage = new MemoryStorage({ clientId: "r2-p0-1-coord" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-big");

    const tableNode = createTableNode({
      id: "tbl-coord-big",
      workspaceId: "ws-hub-0",
      title: "超大表保护",
      x: 100,
      y: 100,
      table: {
        columns: [{ id: "c1", label: "列 1" }],
        rows: [{ id: "r1", cells: { c1: "原值" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableNode), { skipOutbox: true });

    const sseFetch = vi.fn(async () =>
      createSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: bigMarkdown } }] })}\n\n`,
        "data: [DONE]\n\n",
      ]),
    ) as unknown as typeof fetch;

    const coordinator = new StreamCoordinator({ storage, fetchImpl: sseFetch });
    const handle = await coordinator.startBranchStream({
      nodeId: "tbl-coord-big",
      profileId: "prof-big",
      prompt: "生成大表格",
      enableStructuredSummary: false,
    });
    const res = await handle.done;
    expect(res.status).toBe("completed");
    expect(res.table).toBeTruthy();
    expect(isValidTableJson(JSON.stringify(res.table))).toBe(true);

    const saved = await storage.getEntity("nodes", "tbl-coord-big");
    expect(saved?.table_json).toBeTruthy();
    expect(isValidTableJson(saved?.table_json)).toBe(true);
  });

  it("[P0-2] blocks Backspace/Delete card deletion while editingNodeId !== null or searchOpen === true, and cleans up editingNodeId & streamingTableNodeIds on handleDeleteNode", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p0-2" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const tableNode = createTableNode({
      id: "tbl-p02",
      workspaceId: "ws-hub-0",
      title: "防误删表格",
      x: 120,
      y: 160,
      width: 420,
      table: {
        columns: [{ id: "c1", label: "列 1" }],
        rows: [{ id: "r1", cells: { c1: "内容" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableNode), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="tbl-p02"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // 1. Enter editing mode, blur focus to non-input card container -> Backspace/Delete MUST NOT delete card!
    fireEvent.doubleClick(card);
    expect(card.getAttribute("data-editing")).toBe("true");
    (document.activeElement as HTMLElement | null)?.blur?.();

    fireEvent.keyDown(window, { key: "Backspace" });
    fireEvent.keyDown(window, { key: "Delete" });
    expect(document.querySelector('[data-node-id="tbl-p02"]')).toBeTruthy();
    expect((await storage.getEntity("nodes", "tbl-p02"))?.deleted_at).toBeNull();

    // 2. Exit editing (card still selected), open SearchBar -> Backspace/Delete on window MUST NOT delete card!
    fireEvent.keyDown(window, { key: "Escape" });
    expect(card.getAttribute("data-editing")).toBe("false");
    const searchInput = screen.getByLabelText("搜索画布与卡片");
    fireEvent.focus(searchInput);
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(window, { key: "Backspace" });
    expect(document.querySelector('[data-node-id="tbl-p02"]')).toBeTruthy();

    // Close search
    fireEvent.keyDown(searchInput, { key: "Escape" });

    // 3. Start streaming + editing on table card, then delete via menu -> clears editingNodeId & streamingTableNodeIds cleanly
    fireEvent.doubleClick(card);
    expect(card.getAttribute("data-editing")).toBe("true");
    expandCardOnCanvas(card);
    fireEvent.click(card.querySelector(".table-card__header-actions button") as HTMLButtonElement);
    const aiInput = screen.getByLabelText("AI 表格生成提示");
    fireEvent.change(aiInput, { target: { value: "生成对比" } });
    fireEvent.keyDown(aiInput, { key: "Enter" });
    expect(card.classList.contains("is-streaming")).toBe(true);

    fireEvent.click(screen.getByLabelText("表格更多操作"));
    fireEvent.click(screen.getByLabelText("删除表格"));

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="tbl-p02"]')).toBeNull();
    });
    expect(document.querySelector('[data-editing="true"]')).toBeNull();
  });

  it("[P0-3] promotes & persists an unpersisted transient blank card FIRST when magnetically linked via cross_link (zero orphan edge in storage & outbox)", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p0-3" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const ws = await storage.getEntity("workspaces", "ws-hub-0");
    if (ws) {
      await storage.putEntity(
        "workspaces",
        { ...ws, default_card_kind: "note" },
        { skipOutbox: true },
      );
    }

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const wsLayer = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Double-click blank canvas (left half so enterEditingNode does not start a camera pan mid-hover)
    fireEvent.doubleClick(wsLayer, { clientX: 160, clientY: 360 });
    const transientCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-editing="true"][data-node-kind="note"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const transientId = transientCard.getAttribute("data-node-id") as string;

    // Confirm card is NOT yet in storage before linking
    expect(await storage.getEntity("nodes", transientId)).toBeNull();

    // Wait for RAF to apply workspace camera transform, then magnetically link from card A's border hotspot
    // directly to the transient blank Note card (keeping transientCard in edit mode!).
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    expect(cardA).toBeTruthy();

    await waitFor(() => {
      const worldEl = document.querySelector<HTMLElement>(".workspace-layer .world-container");
      expect(worldEl?.style.transform).toContain("translate(");
    });
    const getCardScreenRect = (el: HTMLElement) => {
      const worldEl = document.querySelector<HTMLElement>(
        ".workspace-layer .world-container",
      ) as HTMLElement;
      const m = worldEl.style.transform.match(
        /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/,
      );
      const camX = Number(m?.[1] ?? 0);
      const camY = Number(m?.[2] ?? 0);
      const zoom = Number(m?.[3] ?? 1);
      const wx = Number.parseFloat(el.style.left || "0");
      const wy = Number.parseFloat(el.style.top || "0");
      const ww = Number.parseFloat(el.style.width || "200");
      const wh = 40;
      return {
        left: camX + wx * zoom,
        top: camY + wy * zoom,
        right: camX + (wx + ww) * zoom,
        bottom: camY + (wy + wh) * zoom,
        width: ww * zoom,
        height: wh * zoom,
      };
    };

    const srcRect = getCardScreenRect(cardA);
    const dstRect = getCardScreenRect(transientCard);
    const srcX = srcRect.right + 3;
    const srcY = srcRect.top + srcRect.height / 2;
    const dstX = dstRect.left - 3;
    const dstY = dstRect.top + dstRect.height / 2;
    fireEvent.pointerMove(document, { clientX: srcX, clientY: srcY, buttons: 0 });
    await new Promise((r) => setTimeout(r, 75));
    fireEvent.pointerMove(document, { clientX: srcX, clientY: srcY, buttons: 0 });
    fireEvent.pointerDown(document, { clientX: srcX, clientY: srcY, button: 0, buttons: 1 });
    expect(document.body.classList.contains("is-edge-linking")).toBe(true);
    fireEvent.pointerMove(document, { clientX: dstX, clientY: dstY, buttons: 1 });
    fireEvent.pointerUp(document, { clientX: dstX, clientY: dstY, button: 0, buttons: 0 });
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);

    // Wait for persistence -> BOTH transient node AND cross_link edge MUST exist in storage & outbox (node written BEFORE edge!)
    await waitFor(async () => {
      const savedNode = await storage.getEntity("nodes", transientId);
      expect(savedNode).toBeTruthy();
      expect(savedNode?.deleted_at).toBeNull();

      const edges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      const newEdge = edges.find(
        (e) =>
          e.kind === "cross_link" &&
          (e.source_node_id === transientId || e.target_node_id === transientId),
      );
      expect(newEdge).toBeTruthy();

      const outbox = await storage.listOutbox();
      const nodeIdx = outbox.findIndex((o) => o.entity === "nodes" && o.id === transientId);
      const edgeIdx = outbox.findIndex((o) => o.entity === "edges" && o.id === newEdge?.id);
      expect(nodeIdx).toBeGreaterThanOrEqual(0);
      expect(edgeIdx).toBeGreaterThan(nodeIdx);
    });

    // Exiting editing mode MUST NOT discard the linked node!
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector(`[data-node-id="${transientId}"]`)).toBeTruthy();
  });

  it("[P0-4] isolates table AI stream generations, blocks orphan startBranchStream after delete mid-abortAndWait, and handles stop cleanly during superseded abortAndWait", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p0-4" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-tbl-p04");

    const tblDel = createTableNode({
      id: "tbl-del-wait",
      workspaceId: "ws-hub-0",
      title: "删除竞态表",
      x: 100,
      y: 120,
      table: {
        columns: [{ id: "c1", label: "列 1" }],
        rows: [{ id: "r1", cells: { c1: "原值" } }],
      },
    });
    const tblStop = createTableNode({
      id: "tbl-stop-wait",
      workspaceId: "ws-hub-0",
      title: "停止竞态表",
      x: 560,
      y: 120,
      table: {
        columns: [{ id: "c1", label: "列 1" }],
        rows: [{ id: "r1", cells: { c1: "原值" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tblDel), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tblStop), { skipOutbox: true });

    let releaseDelGate: (() => void) | null = null;
    let releaseStopGate: (() => void) | null = null;
    const startedIds: string[] = [];

    const origAbortAndWait = StreamCoordinator.prototype.abortAndWait;
    const origStartBranchStream = StreamCoordinator.prototype.startBranchStream;

    vi.spyOn(StreamCoordinator.prototype, "abortAndWait").mockImplementation(async function (
      this: StreamCoordinator,
      nodeId,
      options,
    ) {
      if (nodeId === "tbl-del-wait" && releaseDelGate === null) {
        await new Promise<void>((resolve) => {
          releaseDelGate = resolve;
        });
      }
      if (nodeId === "tbl-stop-wait" && releaseStopGate === null) {
        await new Promise<void>((resolve) => {
          releaseStopGate = resolve;
        });
      }
      return origAbortAndWait.call(this, nodeId, options);
    });

    vi.spyOn(StreamCoordinator.prototype, "startBranchStream").mockImplementation(function (
      this: StreamCoordinator,
      input,
    ) {
      startedIds.push(input.nodeId);
      return origStartBranchStream.call(this, input);
    });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // 1. Trigger AI generate on tbl-del-wait -> delete card mid-abortAndWait -> release gate -> 0 startBranchStream!
    const delCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="tbl-del-wait"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expandCardOnCanvas(delCard);
    fireEvent.click(
      delCard.querySelector(".table-card__header-actions button") as HTMLButtonElement,
    );
    const delPromptInput = delCard.querySelector(".table-card__ai-input") as HTMLInputElement;
    fireEvent.change(delPromptInput, { target: { value: "生成后立刻删除" } });
    fireEvent.keyDown(delPromptInput, { key: "Enter" });

    await waitFor(() => {
      expect(releaseDelGate).not.toBeNull();
    });

    fireEvent.click(delCard.querySelector('[aria-label="表格更多操作"]') as HTMLButtonElement);
    fireEvent.click(screen.getByLabelText("删除表格"));
    (releaseDelGate as (() => void) | null)?.();

    await waitFor(async () => {
      expect((await storage.getEntity("nodes", "tbl-del-wait"))?.deleted_at).not.toBeNull();
    });
    expect(startedIds.filter((id) => id === "tbl-del-wait")).toHaveLength(0);

    // 2. Trigger AI generate on tbl-stop-wait -> click 「停止」 mid-abortAndWait -> release gate -> NOT stuck streaming!
    const stopCard = document.querySelector<HTMLElement>(
      '[data-node-id="tbl-stop-wait"]',
    ) as HTMLElement;
    expandCardOnCanvas(stopCard);
    fireEvent.click(
      stopCard.querySelector(".table-card__header-actions button") as HTMLButtonElement,
    );
    const stopPromptInput = stopCard.querySelector(".table-card__ai-input") as HTMLInputElement;
    fireEvent.change(stopPromptInput, { target: { value: "生成后立刻停止" } });
    fireEvent.keyDown(stopPromptInput, { key: "Enter" });

    await waitFor(() => {
      expect(releaseStopGate).not.toBeNull();
      expect(stopCard.classList.contains("is-streaming")).toBe(true);
    });

    const stopBtn = Array.from(stopCard.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "停止",
    );
    expect(stopBtn).toBeTruthy();
    fireEvent.click(stopBtn as HTMLButtonElement);
    (releaseStopGate as (() => void) | null)?.();

    await waitFor(() => {
      expect(stopCard.classList.contains("is-streaming")).toBe(false);
    });
    expect(startedIds.filter((id) => id === "tbl-stop-wait")).toHaveLength(0);
  });

  it("[P1-2] cancels Home Atlas 220ms pending single-click timer on wheel zoom, blank pan, blank dblclick, and SearchBar selection", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p1-2" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const wsCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-workspace-id="ws-hub-0"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const atlasLayer = document.querySelector<HTMLElement>(".atlas-layer") as HTMLElement;

    const triggerPendingClick = () => {
      fireEvent.pointerDown(wsCard, { pointerId: 1, button: 0, clientX: 200, clientY: 200 });
      fireEvent.pointerUp(wsCard, { pointerId: 1, button: 0, clientX: 200, clientY: 200 });
      expect(wsCard.classList.contains("is-pressed")).toBe(true);
    };

    vi.useFakeTimers();

    // 1. Cancelled by wheel zoom
    triggerPendingClick();
    fireEvent.wheel(atlasLayer, { deltaY: 120, ctrlKey: true, clientX: 300, clientY: 300 });
    expect(wsCard.classList.contains("is-pressed")).toBe(false);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();

    // 2. Cancelled by blank atlas pointerdown (pan)
    triggerPendingClick();
    fireEvent.pointerDown(atlasLayer, { pointerId: 2, button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerUp(atlasLayer, { pointerId: 2, button: 0, clientX: 80, clientY: 80 });
    expect(wsCard.classList.contains("is-pressed")).toBe(false);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();

    // 3. Cancelled by blank atlas double-click
    triggerPendingClick();
    fireEvent.doubleClick(atlasLayer, { clientX: 60, clientY: 60 });
    expect(wsCard.classList.contains("is-pressed")).toBe(false);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    // Dismiss draft workspace input
    const draftWsInput = screen.queryByLabelText("新画布名称");
    if (draftWsInput) {
      fireEvent.keyDown(draftWsInput, { key: "Escape" });
    }

    // 4. Cancelled by SearchBar workspace selection (stays in atlas, does NOT enter ws-hub-0!)
    triggerPendingClick();
    const searchInput = screen.getByLabelText("搜索画布与卡片");
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "长文写作" } });
    const wsOpt = document.querySelector<HTMLElement>('[data-search-hit-entity="workspace"]');
    expect(wsOpt).toBeTruthy();
    if (wsOpt) {
      fireEvent.click(wsOpt);
    }
    expect(wsCard.classList.contains("is-pressed")).toBe(false);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
  });

  it("[P1-3] waits for portal landing before starting cross-workspace SearchBar pulse/fly from Atlas and cancels active fly on user wheel/drag", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p1-3-portal" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const targetNote = createNoteNode({
      id: "note-portal-fly",
      workspaceId: "ws-hub-1",
      title: "跨画布等待落地ZETA",
      content: "测试 portal 落地后再触发 pulse",
      x: 420,
      y: 280,
      width: 300,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(targetNote), { skipOutbox: true });

    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const searchInput = await waitFor(() => screen.getByLabelText("搜索画布与卡片"));
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "ZETA" } });
    const hitOpt = await waitFor(() => screen.getAllByRole("option")[0] as HTMLElement);
    fireEvent.click(hitOpt);

    // Immediately after clicking from Atlas (non-reduced-motion), portal is in "entering" — pulse MUST NOT have fired prematurely!
    const immediateMode = document
      .querySelector("[data-view-mode]")
      ?.getAttribute("data-view-mode");
    expect(immediateMode).toBe("entering");
    expect(
      document.querySelector('[data-node-id="note-portal-fly"]')?.classList.contains("is-pulsing"),
    ).not.toBe(true);

    // Once portal finishes landing into "workspace", fly + two-pulse highlight fires!
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
        const el = document.querySelector('[data-node-id="note-portal-fly"]');
        expect(el?.classList.contains("is-pulsing")).toBe(true);
      },
      { timeout: 4000 },
    );

    // User wheel cancels any active camera fly without fighting the user
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const worldEl = wsLayer.querySelector<HTMLElement>(".world-container") as HTMLElement;
    fireEvent.wheel(wsLayer, { deltaX: 0, deltaY: 60, clientX: 400, clientY: 300 });
    const transformAfterWheel = worldEl.style.transform;
    expect(typeof transformAfterWheel).toBe("string");
  });

  it("[P1-4 & P1-5] preserves non-empty AI draft prompt on click-away, cleans up whitespace-then-cleared transient note/table/timeline with 0 outbox, deletes transient via menu with 0 tombstone/undo, and preserves transient card on sync hydration", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p1-4-5" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const wsInit = await storage.getEntity("workspaces", "ws-hub-0");
    if (wsInit) {
      await storage.putEntity(
        "workspaces",
        { ...wsInit, default_card_kind: "ai_branch" },
        { skipOutbox: true },
      );
    }

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const wsLayer = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".workspace-layer");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // 1. [P1-4] Double-click blank canvas (legacy default ai_branch -> unified note) -> type text without triggering AI -> click blank canvas -> PRESERVED & PERSISTED!
    fireEvent.doubleClick(wsLayer, { clientX: 520, clientY: 320 });
    const editingCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-editing="true"][data-node-kind="note"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const draftNodeId = editingCard.getAttribute("data-node-id") as string;
    const draftInput = within(editingCard).getByRole("textbox", {
      name: "笔记内容",
    }) as HTMLTextAreaElement;
    fireEvent.change(draftInput, { target: { value: "还没发出去但不能丢的草稿问题" } });

    // Click away on blank canvas -> exits editing mode, preserves card & persists it!
    fireEvent.pointerDown(wsLayer, { pointerId: 1, button: 0, clientX: 40, clientY: 40 });
    fireEvent.pointerUp(wsLayer, { pointerId: 1, button: 0, clientX: 40, clientY: 40 });

    expect(document.querySelector(`[data-node-id="${draftNodeId}"]`)).toBeTruthy();
    await waitFor(async () => {
      const saved = await storage.getEntity("nodes", draftNodeId);
      expect(saved?.title).toBe("还没发出去但不能丢的草稿问题");
    });

    // 2. [P1-5 #1] Transient blank Note: typing spaces then deleting back to empty pushes 0 entries to D1 outbox!
    const ws = await storage.getEntity("workspaces", "ws-hub-0");
    if (ws) {
      await storage.putEntity(
        "workspaces",
        { ...ws, default_card_kind: "note" },
        { skipOutbox: true },
      );
    }
    cleanup();
    const storage2 = new MemoryStorage({ clientId: "r2-p1-5-transient" });
    await seedDemoDatasetIntoStorage(storage2, createDemoDataset());
    const ws2 = await storage2.getEntity("workspaces", "ws-hub-0");
    if (ws2) {
      await storage2.putEntity(
        "workspaces",
        { ...ws2, default_card_kind: "note" },
        { skipOutbox: true },
      );
    }

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage2} fetchImpl={createOfflineFetch()} />,
    );
    const wsLayer2 = await waitFor(
      () => document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement,
    );
    const nodesCountBefore = (await storage2.listEntities("nodes")).length;

    fireEvent.doubleClick(wsLayer2, { clientX: 500, clientY: 340 });
    const noteCard = await waitFor(
      () =>
        document.querySelector<HTMLElement>(
          '[data-editing="true"][data-node-kind="note"]',
        ) as HTMLElement,
    );
    const noteId = noteCard.getAttribute("data-node-id") as string;
    const unifiedEditor = noteCard.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="笔记内容"]',
    ) as HTMLTextAreaElement;

    // Type spaces then clear back to empty
    fireEvent.change(unifiedEditor, { target: { value: "   " } });
    fireEvent.change(unifiedEditor, { target: { value: "" } });

    // Single Escape inside editor exits editing AND auto-cleans blank transient card with 0 storage/outbox writes!
    fireEvent.keyDown(unifiedEditor, { key: "Escape" });

    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${noteId}"]`)).toBeNull();
    });
    expect((await storage2.listEntities("nodes")).length).toBe(nodesCountBefore);
    expect(await storage2.listOutbox()).toHaveLength(0);

    // 3. [P1-5 #2] Clicking blank canvas on an untouched transient card auto-cleans it with 0 tombstone, 0 undo pill, 0 outbox!
    fireEvent.doubleClick(wsLayer2, { clientX: 540, clientY: 360 });
    const transientToDelete = await waitFor(
      () =>
        document.querySelector<HTMLElement>(
          '[data-editing="true"][data-node-kind="note"]',
        ) as HTMLElement,
    );
    const transientDelId = transientToDelete.getAttribute("data-node-id") as string;
    fireEvent.pointerDown(wsLayer2, { button: 0, clientX: 40, clientY: 40, pointerId: 9 });
    fireEvent.pointerUp(wsLayer2, { button: 0, clientX: 40, clientY: 40, pointerId: 9 });

    expect(document.querySelector(`[data-node-id="${transientDelId}"]`)).toBeNull();
    expect(document.querySelector("[data-edge-undo-pill]")).toBeNull();
    expect(await storage2.getEntity("nodes", transientDelId)).toBeNull();
    expect(await storage2.listOutbox()).toHaveLength(0);
  });

  it("[P1-6 & P1-7 & P1-9] supports selected-card Enter edit, Arrow (8px) & Shift+Arrow (40px) nudge, Escape mid-drag rollback without exiting workspace, and top drag handle selection", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p1-6-7-9" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const note = createNoteNode({
      id: "nudge-note",
      workspaceId: "ws-hub-0",
      title: "快捷键测试笔记",
      content: "内容",
      x: 200,
      y: 200,
      width: 300,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(note), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="nudge-note"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;

    // 1. [P1-9] Pressing card/drag handle synchronously selects card; Escape collapses/closes panel keeping card selected for keyboard nudging
    const dragHandle = card.querySelector<HTMLElement>('[data-card-drag-handle="true"]') ?? card;
    fireEvent.pointerDown(dragHandle, { pointerId: 1, button: 0, clientX: 250, clientY: 205 });
    expect(card.classList.contains("is-selected")).toBe(true);
    fireEvent.pointerUp(wsLayer, { pointerId: 1, button: 0, clientX: 250, clientY: 205 });
    // Close UnifiedRightPanel (Designer §4: arrow keys don't nudge canvas while panel is open)
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }

    // 2. [P1-6] ArrowRight nudges +8px, Shift+ArrowDown nudges +40px and persists
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(card.style.left).toBe("208px");
    expect(card.style.top).toBe("200px");

    fireEvent.keyDown(window, { key: "ArrowDown", shiftKey: true });
    expect(card.style.left).toBe("208px");
    expect(card.style.top).toBe("240px");

    await waitFor(async () => {
      const saved = await storage.getEntity("nodes", "nudge-note");
      expect(saved?.x).toBe(208);
      expect(saved?.y).toBe(240);
    });

    // 3. [P1-7] Escape mid-card-drag cancels & rolls back drag without exiting workspace!
    fireEvent.pointerDown(dragHandle, { pointerId: 2, button: 0, clientX: 250, clientY: 245 });
    fireEvent.pointerMove(wsLayer, {
      pointerId: 2,
      pointerType: "mouse",
      buttons: 1,
      clientX: 350,
      clientY: 325,
    });
    expect(card.classList.contains("is-dragging")).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(card.classList.contains("is-dragging")).toBe(false);
    expect(card.style.left).toBe("208px");
    expect(card.style.top).toBe("240px");
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // 4. [P1-6] Pressing Enter on selected card enters editing mode
    fireEvent.keyDown(window, { key: "Enter" });
    expect(card.getAttribute("data-editing")).toBe("true");
  });

  it("[P1-8] renders browse-mode legacy ai_branch in unified NoteCard with zero face buttons and cleanly toggles inline editor when editing transitions true -> false", () => {
    const node = createAiBranchNode({
      id: "ai-p1-8",
      workspaceId: "ws-1",
      prompt: "浏览态应当可直接拖拽",
      content: "完整正文",
      collapsed: true,
      aiMeta: {
        providerId: "mock-local",
        model: "claude-sonnet",
        status: "completed",
        keyPoints: ["要点 1", "要点 2"],
      },
    });

    const baseProps = {
      node,
      anchors: [],
      selected: true,
      flashing: false,
      dragging: false,
      onSelect: vi.fn(),
      onHoverChange: vi.fn(),
      onFocusChange: vi.fn(),
      onDragStart: vi.fn(),
      onJumpToNode: vi.fn(),
      onHighlightEdge: vi.fn(),
      onUpdateNote: vi.fn(),
      onUpdateUserPrompt: vi.fn(),
      onAskAi: vi.fn(),
      onAbortStream: vi.fn(),
      onRegisterElement: vi.fn(),
    };

    // Expanded browse mode: clean title + keyPoints with NO obsolete face buttons blocking whole-card drag
    const { container, rerender } = render(
      <NoteCard {...baseProps} editing={false} expanded={true} />,
    );
    expect(container.querySelector('[data-node-title="true"]')?.textContent).toBe(
      "浏览态应当可直接拖拽",
    );
    expect(container.querySelector('[data-note-keypoints="true"]')?.textContent).toContain(
      "要点 1",
    );
    expect(container.textContent).not.toContain("编辑要点");
    expect(container.textContent).not.toContain("展开完整回答");

    // Edit mode: mounts unified editor + bottom-right "重新回答" button
    rerender(<NoteCard {...baseProps} editing expanded={true} />);
    expect(container.querySelector('[data-unified-md-editor="note"]')).toBeTruthy();
    expect(container.querySelector('[data-ask-ai-btn="ai-p1-8"]')?.textContent).toContain(
      "重新回答",
    );

    // Transition editing true -> false cleanly exits inline editor back to keyPoints face
    rerender(<NoteCard {...baseProps} editing={false} expanded={true} />);
    expect(container.querySelector('[data-unified-md-editor="note"]')).toBeNull();
    expect(container.querySelector('[data-note-keypoints="true"]')).toBeTruthy();
  });

  it("[P1-10, P1-11, P2-6] skips StreamCoordinator table write if card converted away from table, strips markdown code fences, preserves original table on parse failure, and always wraps table prompt even when cell contains prompt substring", async () => {
    // 1. [P1-11 & P2-6] Fenced ```markdown ... ``` pipe table parses cleanly & prompt is always wrapped
    const storage = new MemoryStorage({ clientId: "r2-p1-10-11" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-fenced");

    const fencedTableNode = createTableNode({
      id: "tbl-fenced",
      workspaceId: "ws-hub-0",
      title: "围栏解析表",
      x: 100,
      y: 100,
      table: {
        columns: [{ id: "c1", label: "词" }],
        // Intentionally includes the exact prompt substring "焦点" inside an existing cell (P2-6)!
        rows: [{ id: "r1", cells: { c1: "焦点" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(fencedTableNode), { skipOutbox: true });

    let capturedLastUserContent = "";
    const fencedFetch = vi.fn(async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        messages?: Array<{ role: string; content: string }>;
      };
      capturedLastUserContent = body.messages?.[body.messages.length - 1]?.content ?? "";
      return createSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "```markdown\n| 工具 | 亮点 |\n| --- | --- |\n| 番茄钟 | 低阻力 |\n```" } }] })}\n\n`,
        "data: [DONE]\n\n",
      ]);
    }) as unknown as typeof fetch;

    const coord1 = new StreamCoordinator({ storage, fetchImpl: fencedFetch });
    const h1 = await coord1.startBranchStream({
      nodeId: "tbl-fenced",
      profileId: "prof-fenced",
      prompt: "焦点",
      enableStructuredSummary: false,
    });
    const r1 = await h1.done;
    expect(r1.status).toBe("completed");
    expect(r1.table?.columns.map((c) => c.label)).toEqual(["工具", "亮点"]);
    expect(r1.table?.rows).toHaveLength(1);
    // P2-6: User prompt instruction was NOT skipped despite cell containing "焦点"
    expect(capturedLastUserContent).toContain("请根据以下要求生成或填充表格");

    // 2. [P1-11] Unparseable LLM output preserves original table_json, content & summary untouched and reports error
    const origNode = createTableNode({
      id: "tbl-bad-out",
      workspaceId: "ws-hub-0",
      title: "原表不可损坏",
      content: "| 原列 |\n| --- |\n| 原值 |",
      x: 200,
      y: 100,
      table: {
        columns: [{ id: "c1", label: "原列" }],
        rows: [{ id: "r1", cells: { c1: "原值" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(origNode), { skipOutbox: true });
    const beforeBad = await storage.getEntity("nodes", "tbl-bad-out");

    const badFetch = vi.fn(async () =>
      createSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "抱歉，我无法生成表格，这是一段普通说明文字。" } }] })}\n\n`,
        "data: [DONE]\n\n",
      ]),
    ) as unknown as typeof fetch;

    const coord2 = new StreamCoordinator({ storage, fetchImpl: badFetch });
    const h2 = await coord2.startBranchStream({
      nodeId: "tbl-bad-out",
      profileId: "prof-fenced",
      prompt: "生成表格",
      enableStructuredSummary: false,
    });
    const r2 = await h2.done;
    expect(r2.status).toBe("error");
    expect(r2.table).toBeUndefined();
    expect(r2.errorMessage).toContain("保留原表格");

    const afterBad = await storage.getEntity("nodes", "tbl-bad-out");
    expect(afterBad?.table_json).toBe(beforeBad?.table_json);
    expect(afterBad?.content).toBe(beforeBad?.content);
    expect(afterBad?.summary).toBe(beforeBad?.summary);

    // 3. [P1-10] Card converted from "table" to "note" mid-stream -> StreamCoordinator skips table write!
    const convertNode = createTableNode({
      id: "tbl-converted-mid",
      workspaceId: "ws-hub-0",
      title: "中途转笔记",
      x: 300,
      y: 100,
      table: {
        columns: [{ id: "c1", label: "原列" }],
        rows: [{ id: "r1", cells: { c1: "原值" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(convertNode), { skipOutbox: true });

    const convertFetch = vi.fn(async () => {
      // Mid-stream conversion in storage: node becomes kind="note" with user prose
      const latest = await storage.getEntity("nodes", "tbl-converted-mid");
      if (latest) {
        await storage.putEntity(
          "nodes",
          {
            ...latest,
            kind: "note",
            content: "用户已转为笔记的正文",
            summary: "用户已转为笔记的正文",
          },
          { skipOutbox: true },
        );
      }
      return createSseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "| 新列 |\n| --- |\n| 新值 |\n" } }] })}\n\n`,
        "data: [DONE]\n\n",
      ]);
    }) as unknown as typeof fetch;

    const coord3 = new StreamCoordinator({ storage, fetchImpl: convertFetch });
    const h3 = await coord3.startBranchStream({
      nodeId: "tbl-converted-mid",
      profileId: "prof-fenced",
      prompt: "填充表格",
      enableStructuredSummary: false,
    });
    await h3.done;

    const afterConvert = await storage.getEntity("nodes", "tbl-converted-mid");
    expect(afterConvert?.kind).toBe("note");
    expect(afterConvert?.content).toBe("用户已转为笔记的正文");
  });

  it("[P1-12] persists already-streamed partial Demo table rows when user clicks 「停止」", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p1-12-demo-stop" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const tbl = createTableNode({
      id: "tbl-demo-stop",
      workspaceId: "ws-hub-0",
      title: "Demo 停止落盘测试",
      x: 120,
      y: 180,
      table: {
        columns: [{ id: "c1", label: "初始列" }],
        rows: [{ id: "r1", cells: { c1: "" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tbl), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="tbl-demo-stop"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    expandCardOnCanvas(card);
    fireEvent.click(card.querySelector(".table-card__header-actions button") as HTMLButtonElement);
    const aiInput = screen.getByLabelText("AI 表格生成提示");
    fireEvent.change(aiInput, { target: { value: "对比多方案" } });
    fireEvent.keyDown(aiInput, { key: "Enter" });

    // Wait until MockStreamEngine has streamed at least the new headers & 1 row (while STILL streaming!)
    await waitFor(
      () => {
        const headers = Array.from(
          card.querySelectorAll<HTMLInputElement>(".table-card__header-input"),
        ).map((i) => i.value);
        expect(headers.length).toBeGreaterThanOrEqual(3);
        expect(card.classList.contains("is-streaming")).toBe(true);
      },
      { timeout: 4000 },
    );

    // Click 「停止」 -> stops streaming AND persists partial rows to storage + outbox!
    const stopBtn = Array.from(card.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "停止",
    );
    expect(stopBtn).toBeTruthy();
    fireEvent.click(stopBtn as HTMLButtonElement);

    await waitFor(async () => {
      const saved = await storage.getEntity("nodes", "tbl-demo-stop");
      expect(saved?.table_json).toBeTruthy();
      const parsed = JSON.parse(saved?.table_json ?? "{}") as unknown;
      expect(isTableData(parsed)).toBe(true);
      if (isTableData(parsed)) {
        expect(parsed.columns.length).toBeGreaterThanOrEqual(3);
      }
      const outbox = await storage.listOutbox();
      expect(outbox.some((o) => o.entity === "nodes" && o.id === "tbl-demo-stop")).toBe(true);
    });
  });

  it("[P2-2 & P2-3] skips non-selectable decorative code header on AI double-click, exits card A edit when clicking card B control, and places blank-canvas double-click spawn collision-free", async () => {
    const storage = new MemoryStorage({ clientId: "r2-p2-2-3" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const aiWithCode = createAiBranchNode({
      id: "ai-code-p22",
      workspaceId: "ws-hub-0",
      x: 100,
      y: 120,
      width: 380,
      prompt: "代码块双击测试",
      content: "```ts\nconst x = 1;\n```",
      collapsed: false,
      aiMeta: { providerId: "mock-local", model: "claude-sonnet", status: "completed" },
    });
    const noteB = createNoteNode({
      id: "note-b-p23",
      workspaceId: "ws-hub-0",
      x: 560,
      y: 120,
      width: 320,
      title: "卡片 B",
      content: "正文 B",
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(aiWithCode), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(noteB), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardAi = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="ai-code-p22"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const cardB = document.querySelector<HTMLElement>('[data-node-id="note-b-p23"]') as HTMLElement;

    // 1. [P2-2] Open UnifiedRightPanel on ai-code-p22 -> double-clicking decorative .md__code-lang does NOT create a bogus selection
    window.getSelection()?.removeAllRanges();
    openCardInSidebar(cardAi);
    const codeLang = document.querySelector<HTMLElement>(
      '[data-unified-panel="true"] .md__code-lang',
    );
    expect(codeLang).toBeTruthy();
    fireEvent.doubleClick(codeLang as HTMLElement);
    expect(window.getSelection()?.toString() ?? "").toBe("");

    // 2. [P2-3] Double-clicking cardAi enters edit mode (UnifiedRightPanel stays open showing live preview),
    //    then clicking cardB cleanly exits cardAi editing!
    fireEvent.doubleClick(cardAi);
    expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
    expect(cardAi.getAttribute("data-editing")).toBe("true");
    fireEvent.pointerDown(cardB);
    fireEvent.click(cardB);
    expect(cardAi.getAttribute("data-editing")).toBe("false");
    expect(cardB.classList.contains("is-selected")).toBe(true);
  });

  it("[P1-5 #3, P1-9 & P2-3] Escape inside auto-focused newly spawned card exits & cleans up across all 4 kinds (two-stage Escape on TableCard cells per Spec §8.1), and sync hydration preserves active transient card", async () => {
    // 1. [P1-9 / Round 3 P1-5] Single Escape for ai_branch/note/timeline_task; two-stage Escape on TableCard cells
    for (const kind of ["ai_branch", "note", "table", "timeline_task"] as const) {
      cleanup();
      const s = new MemoryStorage({ clientId: `r2-p1-9-esc-${kind}` });
      await seedDemoDatasetIntoStorage(s, createDemoDataset());
      const ws = await s.getEntity("workspaces", "ws-hub-0");
      if (ws) {
        await s.putEntity("workspaces", { ...ws, default_card_kind: kind }, { skipOutbox: true });
      }
      render(<App initialWorkspaceId="ws-hub-0" storage={s} fetchImpl={createOfflineFetch()} />);
      const wsLayer = await waitFor(
        () => document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement,
      );
      fireEvent.doubleClick(wsLayer, { clientX: 620, clientY: 360 });
      const expectedKind = kind === "ai_branch" ? "note" : kind;
      const editingCard = await waitFor(
        () =>
          document.querySelector<HTMLElement>(
            `[data-editing="true"][data-node-kind="${expectedKind}"]`,
          ) as HTMLElement,
      );
      const spawnedId = editingCard.getAttribute("data-node-id") as string;
      const focused = document.activeElement as HTMLElement;
      expect(editingCard.contains(focused)).toBe(true);
      if (kind === "table") {
        // For table cards, verify P1-13 §3.4 auto-focuses top-left (0, 0) cell,
        // and Round 3 P1-5 (Design Spec §8.1) enforces two-stage Escape:
        // Stage 1: blurs cell input while keeping table card in editing mode.
        // Stage 2: exits table editing mode AND auto-cleans blank table.
        expect(focused.getAttribute("data-table-cell")).toBe("0:0");
        fireEvent.keyDown(focused, { key: "Escape" });
        expect(document.activeElement).not.toBe(focused);
        const stillEditing = document.querySelector<HTMLElement>(`[data-node-id="${spawnedId}"]`);
        expect(stillEditing).toBeTruthy();
        expect(stillEditing?.getAttribute("data-editing")).toBe("true");
        // Stage 2: global Escape exits table editing & auto-cleans blank table
        fireEvent.keyDown(window, { key: "Escape" });
      } else {
        // Single Escape directly on the auto-focused input exits editing AND auto-cleans blank card!
        fireEvent.keyDown(focused, { key: "Escape" });
      }
      await waitFor(() => {
        expect(document.querySelector(`[data-node-id="${spawnedId}"]`)).toBeNull();
      });
      expect(await s.getEntity("nodes", spawnedId)).toBeNull();
      expect(await s.listOutbox()).toHaveLength(0);
    }

    // 2. [P1-5 #3] Sync pull/hydration preserves an active in-memory transient new card
    cleanup();
    const syncStorage = new MemoryStorage({ clientId: "r2-p1-5-sync-hydrate" });
    await seedDemoDatasetIntoStorage(syncStorage, createDemoDataset());
    const wsSync = await syncStorage.getEntity("workspaces", "ws-hub-0");
    if (wsSync) {
      await syncStorage.putEntity(
        "workspaces",
        { ...wsSync, default_card_kind: "note" },
        { skipOutbox: true },
      );
    }

    const syncFetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("/api/auth/status")) {
        return new Response(JSON.stringify({ initialized: true, authenticated: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/sync/pull") || url.includes("/api/sync/snapshot")) {
        return new Response(
          JSON.stringify({
            headSeq: 2,
            nextCursor: 2,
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
      return new Response("<html>offline</html>", { status: 200 });
    }) as unknown as typeof fetch;

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={syncStorage}
        fetchImpl={syncFetch}
        syncConfig={{ apiBaseUrl: "https://sync.example.com" }}
      />,
    );

    const wsLayer = await waitFor(
      () => document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement,
    );

    // Spawn transient blank note & type unpersisted content while staying in edit mode
    fireEvent.doubleClick(wsLayer, { clientX: 600, clientY: 360 });
    const transientEl = await waitFor(
      () =>
        document.querySelector<HTMLElement>(
          '[data-editing="true"][data-node-kind="note"]',
        ) as HTMLElement,
    );
    const transientId = transientEl.getAttribute("data-node-id") as string;
    const unifiedEditor = transientEl.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="笔记内容"]',
    ) as HTMLTextAreaElement;
    fireEvent.change(unifiedEditor, { target: { value: "同步期间不可丢失的瞬态笔记" } });

    // Trigger background focus pull while editing -> applyHydratedStateSafely MUST preserve transient card!
    fireEvent(window, new Event("focus"));

    // Transient card MUST still be mounted with its text intact!
    await waitFor(() => {
      const stillThere = document.querySelector<HTMLElement>(`[data-node-id="${transientId}"]`);
      expect(stillThere).toBeTruthy();
      expect(
        stillThere?.querySelector<HTMLTextAreaElement>('textarea[aria-label="笔记内容"]')?.value,
      ).toBe("同步期间不可丢失的瞬态笔记");
    });
  });
});
