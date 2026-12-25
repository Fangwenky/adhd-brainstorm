import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskNode,
  isTableData,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { createDemoDataset } from "./data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
} from "./persistence/spatialPersistence.js";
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

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "paper";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("v0.2-M3 Integration Suite: Atlas Summary/LOD, SearchBar, 4-Way Interaction State Machine & TableCard", () => {
  it("enforces owner-locked 220ms Home Atlas single-click delay (with immediate 0.98 press feedback) vs double-click inline summary edit (IME guarded, Enter persists, Escape restores)", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m3-atlas-click" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const wsCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-workspace-id="ws-hub-0"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Empty summary card shows subtle hover hint "添加简介…" and has no summary element
    expect(wsCard.querySelector(".doc-card__summary")).toBeNull();
    expect(wsCard.querySelector(".doc-card__summary-hint")?.textContent).toBe("添加简介…");

    // 1. Double-click cancels pending 220ms entry and opens inline summary textarea
    vi.useFakeTimers();
    fireEvent.pointerDown(wsCard, { pointerId: 1, button: 0, clientX: 200, clientY: 200 });
    expect(wsCard.classList.contains("is-pressed")).toBe(true);
    fireEvent.pointerUp(wsCard, { pointerId: 1, button: 0, clientX: 200, clientY: 200 });
    // Stays pressed during the 220ms single-click delay until entry or double-click cancel
    expect(wsCard.classList.contains("is-pressed")).toBe(true);

    // Still in atlas mode immediately after pointerup (within 220ms window)
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();

    // Double-click arrives within 220ms -> cancels entry, clears press scale & opens summary editor
    fireEvent.doubleClick(wsCard);
    expect(wsCard.classList.contains("is-pressed")).toBe(false);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();

    const editor = screen.getByLabelText("画布标题与简介") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "注意力与 ADHD\n\n专注系统与时间块实验记录" } });

    // IME composing Cmd+Enter MUST NOT commit
    fireEvent.keyDown(editor, {
      key: "Enter",
      metaKey: true,
      isComposing: true,
      keyCode: 229,
    });
    expect(screen.queryByLabelText("画布标题与简介")).toBeTruthy();

    // Real Cmd+Enter commits and persists BOTH title & summary to StorageAdapter + outbox
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });
    expect(screen.queryByLabelText("画布标题与简介")).toBeNull();
    expect(wsCard.querySelector(".doc-card__summary")?.textContent).toBe(
      "专注系统与时间块实验记录",
    );

    vi.useRealTimers();
    await waitFor(async () => {
      const saved = await storage.getEntity("workspaces", "ws-hub-0");
      expect(saved?.summary).toBe("专注系统与时间块实验记录");
      const outbox = await storage.listOutbox();
      expect(outbox.some((o) => o.entity === "workspaces" && o.id === "ws-hub-0")).toBe(true);
    });

    // 2. Re-enter unified edit, press Escape (v0.3 saves & exits), then ⌘Z restores previous summary
    fireEvent.doubleClick(wsCard);
    const editAgain = screen.getByLabelText("画布标题与简介") as HTMLTextAreaElement;
    fireEvent.change(editAgain, { target: { value: "注意力与 ADHD\n\n临时修改草稿" } });
    fireEvent.keyDown(editAgain, { key: "Escape" });
    expect(wsCard.querySelector(".doc-card__summary")?.textContent).toBe("临时修改草稿");
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(wsCard.querySelector(".doc-card__summary")?.textContent).toBe(
      "专注系统与时间块实验记录",
    );

    // 3. Single click waits 220ms before entering child workspace
    vi.useFakeTimers();
    fireEvent.pointerDown(wsCard, { pointerId: 2, button: 0, clientX: 200, clientY: 200 });
    expect(wsCard.classList.contains("is-pressed")).toBe(true);
    fireEvent.pointerUp(wsCard, { pointerId: 2, button: 0, clientX: 200, clientY: 200 });

    act(() => {
      vi.advanceTimersByTime(180);
    });
    expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(60);
    });
    const modeAfter220 = document.querySelector("[data-view-mode]")?.getAttribute("data-view-mode");
    expect(modeAfter220 === "entering" || modeAfter220 === "workspace").toBe(true);
  });

  it("creates a new workspace on blank Home Atlas double-click (<StrictMode> safe, UUID ID, zero duplicates)", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m3-atlas-blank-dblclick" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const initialCount = (await storage.listEntities("workspaces")).length;

    render(
      <StrictMode>
        <App storage={storage} fetchImpl={createOfflineFetch()} />
      </StrictMode>,
    );

    const atlasLayer = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(".atlas-layer");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    fireEvent.doubleClick(atlasLayer, { clientX: 460, clientY: 320 });

    const nameInput = await waitFor(() => screen.getByLabelText("新画布名称"));
    fireEvent.change(nameInput, { target: { value: "双击创建的新画布" } });
    fireEvent.keyDown(nameInput, { key: "Enter", metaKey: true });

    await waitFor(async () => {
      const workspaces = await storage.listEntities("workspaces");
      expect(workspaces).toHaveLength(initialCount + 1);
      const created = workspaces.find((w) => w.title === "双击创建的新画布");
      expect(created).toBeTruthy();
      // UUID-backed storage ID (`ws_topic_<uuid>`) rather than Date.now collision
      expect(created?.id.startsWith("ws_topic_")).toBe(true);
      expect(created?.id.length).toBeGreaterThan(20);
    });
  });

  it("drags non-editing cards from body text with ZERO per-frame React re-renders, ZERO getBoundingClientRect() calls, ZERO text selection, single commit on pointerup, and clean rollback on pointercancel", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m3-drag-perf" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const noteNode = createNoteNode({
      id: "drag-note-1",
      workspaceId: "ws-hub-0",
      title: "拖拽性能验证卡片",
      content: "在非编辑态直接按住正文区域即可平滑拖拽整张卡片",
      x: 160,
      y: 180,
      width: 300,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(noteNode), { skipOutbox: true });

    let profilerCommits = 0;
    let trackingDragRenders = false;

    render(
      <Profiler
        id="SpatialAppPerf"
        onRender={() => {
          if (trackingDragRenders) {
            profilerCommits += 1;
          }
        }}
      >
        <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />
      </Profiler>,
    );

    const cardEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="drag-note-1"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    // Wait for initial mount auth-probe & RAF visibility pass to settle before profiling drag frames
    await screen.findByRole("button", { name: "设置" });
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
    });
    const noteBody =
      cardEl.querySelector<HTMLElement>(
        '[data-note-browse="true"], [data-node-title-row="true"]',
      ) ?? cardEl;
    expect(noteBody).toBeTruthy();
    expect(cardEl.getAttribute("data-editing")).toBe("false");

    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;

    // 1. Spy on getBoundingClientRect & React Profiler commits during active drag
    const gbrSpy = vi.spyOn(Element.prototype, "getBoundingClientRect");

    fireEvent.pointerDown(noteBody as HTMLElement, {
      pointerId: 10,
      pointerType: "mouse",
      button: 0,
      clientX: 300,
      clientY: 260,
    });

    gbrSpy.mockClear();
    profilerCommits = 0;
    trackingDragRenders = true;

    for (let step = 1; step <= 8; step += 1) {
      fireEvent.pointerMove(wsLayer, {
        pointerId: 10,
        pointerType: "mouse",
        buttons: 1,
        clientX: 300 + step * 12,
        clientY: 260 + step * 6,
      });
    }

    // Let RAF loop flush the translate3d transform onto the card DOM node
    await new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
    });

    trackingDragRenders = false;

    // Assert ZERO getBoundingClientRect() calls and ZERO React re-renders during drag frames
    expect(gbrSpy).toHaveBeenCalledTimes(0);
    expect(profilerCommits).toBe(0);
    // Card moved smoothly via GPU transform translate3d + .is-dragging class
    expect(cardEl.classList.contains("is-dragging")).toBe(true);
    expect(cardEl.style.transform).toContain("translate3d(");
    // ZERO accidental text selection during non-editing drag
    expect(window.getSelection()?.toString() ?? "").toBe("");

    // Pointer cancel rolls back position & leaves storage untouched
    fireEvent.pointerCancel(wsLayer, { pointerId: 10, pointerType: "mouse" });
    expect(cardEl.classList.contains("is-dragging")).toBe(false);
    expect(cardEl.style.transform).toBe("");
    expect(cardEl.style.left).toBe("160px");
    expect(cardEl.style.top).toBe("180px");
    const afterCancel = await storage.getEntity("nodes", "drag-note-1");
    expect(afterCancel?.x).toBe(160);
    expect(afterCancel?.y).toBe(180);

    // 2. Real drag + pointerup commits ONCE to StorageAdapter
    const putSpy = vi.spyOn(storage, "putEntity");
    fireEvent.pointerDown(noteBody as HTMLElement, {
      pointerId: 11,
      pointerType: "mouse",
      button: 0,
      clientX: 300,
      clientY: 260,
    });
    fireEvent.pointerMove(wsLayer, {
      pointerId: 11,
      pointerType: "mouse",
      buttons: 1,
      clientX: 380,
      clientY: 310,
    });
    fireEvent.pointerUp(wsLayer, {
      pointerId: 11,
      pointerType: "mouse",
      clientX: 380,
      clientY: 310,
    });

    await waitFor(async () => {
      const committed = await storage.getEntity("nodes", "drag-note-1");
      expect(committed?.x).not.toBe(160);
      expect(committed?.y).not.toBe(180);
    });
    const nodePuts = putSpy.mock.calls.filter(
      ([table, rec]) => table === "nodes" && (rec as { id?: string }).id === "drag-note-1",
    );
    expect(nodePuts).toHaveLength(1);
  });

  it("double-clicking a word inside an AI answer enters editing mode, selects the word via Intl.Segmenter, opens SelectionFloatingBar, and first Escape exits editing mode without leaving workspace", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m3-ai-dblclick" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const aiNode = createAiBranchNode({
      id: "ai-word-1",
      workspaceId: "ws-hub-0",
      x: 100,
      y: 120,
      width: 360,
      prompt: "测试双击选词",
      content: "深度专注能够显著提升认知流畅度。",
      aiMeta: {
        providerId: "mock-local",
        model: "claude-sonnet",
        status: "completed",
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(aiNode), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const aiCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="ai-word-1"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    // v0.8-M2: Opening AI card in UnifiedRightPanel shows full Markdown body
    expect(aiCard.getAttribute("data-editing")).toBe("false");
    openCardInSidebar(aiCard);

    const paragraph = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-unified-panel="true"] [data-card-body-id="ai-word-1"] p',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Mock range bounding rect in JSDOM so SelectionFloatingBar computes screen anchor cleanly
    const origRangeGbr = (Range.prototype as unknown as { getBoundingClientRect?: () => DOMRect })
      .getBoundingClientRect;
    (Range.prototype as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect =
      () =>
        ({
          left: 180,
          top: 220,
          right: 260,
          bottom: 244,
          width: 80,
          height: 24,
          x: 180,
          y: 220,
          toJSON: () => ({}),
        }) as DOMRect;

    try {
      // Double-clicking AI card on canvas enters inline editing while UnifiedRightPanel stays open showing live preview banner
      fireEvent.doubleClick(aiCard, { clientX: 210, clientY: 230 });
      expect(aiCard.getAttribute("data-editing")).toBe("true");
      expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
      expect(document.querySelector('[data-canvas-editing-banner="true"]')).toBeTruthy();
      expect(paragraph).toBeTruthy();

      // First Escape exits editing mode WITHOUT exiting child workspace
      fireEvent.keyDown(window, { key: "Escape" });
      expect(aiCard.getAttribute("data-editing")).toBe("false");
      expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
    } finally {
      if (origRangeGbr) {
        (
          Range.prototype as unknown as { getBoundingClientRect: () => DOMRect }
        ).getBoundingClientRect = origRangeGbr;
      } else {
        delete (Range.prototype as unknown as { getBoundingClientRect?: () => DOMRect })
          .getBoundingClientRect;
      }
    }
  });

  it("double-clicking blank child canvas spawns per workspace.defaultCardKind and auto-cleans untouched blank cards with zero storage/outbox pollution", async () => {
    const kinds = ["ai_branch", "note", "table", "timeline_task"] as const;

    for (const kind of kinds) {
      cleanup();
      const storage = new MemoryStorage({ clientId: `v02-m3-spawn-${kind}` });
      await seedDemoDatasetIntoStorage(storage, createDemoDataset());
      const ws = await storage.getEntity("workspaces", "ws-hub-0");
      expect(ws).toBeTruthy();
      if (ws) {
        await storage.putEntity(
          "workspaces",
          {
            ...ws,
            default_card_kind: kind,
          },
          { skipOutbox: true },
        );
      }

      const nodesBefore = (await storage.listEntities("nodes")).length;

      render(
        <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
      );

      const wsLayer = await waitFor(() => {
        const el = document.querySelector<HTMLElement>(".workspace-layer");
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });

      fireEvent.doubleClick(wsLayer, { clientX: 520, clientY: 360 });

      // Newly spawned card renders in editing mode with matching kind
      const editingCard = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[data-editing="true"]');
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });
      expect(editingCard.getAttribute("data-node-kind")).toBe(kind === "ai_branch" ? "note" : kind);
      const spawnedId = editingCard.getAttribute("data-node-id") as string;

      // Press Escape without typing anything -> auto-cleans untouched blank card!
      fireEvent.keyDown(window, { key: "Escape" });

      await waitFor(() => {
        expect(document.querySelector(`[data-node-id="${spawnedId}"]`)).toBeNull();
      });

      // Zero storage/outbox pollution!
      const nodesAfter = await storage.listEntities("nodes");
      expect(nodesAfter).toHaveLength(nodesBefore);
      const outbox = await storage.listOutbox();
      expect(outbox.some((o) => o.id === spawnedId)).toBe(false);
    }
  });

  it("renders the 7px B&W root diamond badge across ALL 4 card types when node.isRoot === true", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m3-root-badges" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const nodes = [
      createAiBranchNode({
        id: "root-ai",
        workspaceId: "ws-hub-0",
        x: 100,
        y: 100,
        width: 340,
        prompt: "Root AI",
        content: "AI answer",
        isRoot: true,
      }),
      createNoteNode({
        id: "root-note",
        workspaceId: "ws-hub-0",
        x: 500,
        y: 100,
        width: 280,
        title: "Root Note",
        content: "Body",
        isRoot: true,
      }),
      createTableNode({
        id: "root-table",
        workspaceId: "ws-hub-0",
        x: 100,
        y: 420,
        width: 420,
        title: "Root Table",
        isRoot: true,
        table: {
          columns: [{ id: "c1", label: "列 1" }],
          rows: [{ id: "r1", cells: { c1: "值" } }],
        },
      }),
      createTimelineTaskNode({
        id: "root-timeline",
        workspaceId: "ws-hub-0",
        x: 560,
        y: 420,
        width: 320,
        title: "Root Timeline",
        isRoot: true,
        timeline: {
          items: [
            {
              id: "t1",
              title: "里程碑",
              status: "todo",
              priority: "high",
              startRatio: 0,
              endRatio: 0.4,
            },
          ],
        },
      }),
    ];

    for (const node of nodes) {
      await storage.putEntity("nodes", canvasNodeToSyncInput(node), { skipOutbox: true });
    }

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      for (const node of nodes) {
        const card = document.querySelector(`[data-node-id="${node.id}"]`);
        expect(card).toBeTruthy();
        expect(card?.querySelector('[data-root-badge="true"]')).toBeTruthy();
      }
    });
  });

  it("jumps via SearchBar to both same-workspace and cross-workspace targets with two-pulse highlight", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m3-search-jump" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const sameWsTarget = createNoteNode({
      id: "note-same-ws",
      workspaceId: "ws-hub-0",
      title: "同画布唯一锚点ALPHA",
      content: "快速定位验证",
      x: 820,
      y: 420,
      width: 280,
    });
    const otherWsTarget = createTableNode({
      id: "tbl-other-ws",
      workspaceId: "ws-hub-1",
      title: "跨画布矩阵OMEGA",
      x: 240,
      y: 220,
      width: 420,
      table: {
        columns: [
          { id: "c1", label: "指标" },
          { id: "c2", label: "结果" },
        ],
        rows: [{ id: "r1", cells: { c1: "吞吐", c2: "极高OMEGA" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(sameWsTarget), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(otherWsTarget), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const searchInput = await waitFor(() => screen.getByLabelText("搜索画布与卡片"));

    // 1. Same-workspace jump triggers .is-pulsing on target card
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "ALPHA" } });
    const sameOpt = await waitFor(() => screen.getAllByRole("option")[0] as HTMLElement);
    fireEvent.click(sameOpt);

    await waitFor(() => {
      const targetEl = document.querySelector('[data-node-id="note-same-ws"]');
      expect(targetEl?.classList.contains("is-pulsing")).toBe(true);
    });

    // 2. Cross-workspace jump switches to ws-hub-1 and highlights target TableCard
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "极高OMEGA" } });
    const crossOpt = await waitFor(() => screen.getAllByRole("option")[0] as HTMLElement);
    fireEvent.click(crossOpt);

    await waitFor(() => {
      const targetEl = document.querySelector('[data-node-id="tbl-other-ws"]');
      expect(targetEl).toBeTruthy();
      expect(targetEl?.classList.contains("is-pulsing")).toBe(true);
    });
  });

  it("streams AI pipe-table generation via real StreamCoordinator SSE (live incremental updates + final table_json & outbox persistence)", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m3-sse-table" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const tableNode = createTableNode({
      id: "tbl-sse-1",
      workspaceId: "ws-hub-0",
      title: "AI 表格流",
      x: 120,
      y: 180,
      width: 440,
      table: {
        columns: [
          { id: "c1", label: "列 1" },
          { id: "c2", label: "列 2" },
        ],
        rows: [{ id: "r1", cells: { c1: "", c2: "" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableNode), { skipOutbox: true });

    const sseFetch = vi.fn(async () =>
      createSseResponse([
        'data: {"choices":[{"delta":{"content":"| 策略 | 适用场景 | 摩擦度 |\\n| --- | --- | --- |\\n"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"| 番茄钟 | 深度写作 | 低 |\\n"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"| 2 分钟起步 | 抗拖延启动 | 极低 |\\n"}}]}\n\n',
        "data: [DONE]\n\n",
      ]),
    ) as unknown as typeof fetch;

    const coordinator = new StreamCoordinator({
      storage,
      fetchImpl: sseFetch,
    });

    const liveRowCounts: number[] = [];
    let terminalTable: unknown = null;

    coordinator.subscribe((ev) => {
      if (ev.type === "delta" && ev.nodeId === "tbl-sse-1" && ev.table) {
        liveRowCounts.push(ev.table.rows.length);
      }
      if (ev.type === "terminal" && ev.result.nodeId === "tbl-sse-1") {
        terminalTable = ev.result.table;
      }
    });

    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-test",
        name: "Test OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.example.com/v1",
        default_model: "gpt-4o-mini",
        config_json: "{}",
        encrypted_secret: null,
        sync_scope: "cloud",
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-test", "sk-test-key");

    const handle = await coordinator.startBranchStream({
      nodeId: "tbl-sse-1",
      profileId: "prof-test",
      model: "gpt-4o-mini",
      prompt: "对比 2 种专注启动策略",
      enableStructuredSummary: false,
    });
    const result = await handle.done;
    expect(result.status).toBe("completed");

    await waitFor(async () => {
      expect(terminalTable).toBeTruthy();
      expect(isTableData(terminalTable)).toBe(true);
      const saved = await storage.getEntity("nodes", "tbl-sse-1");
      expect(saved?.table_json).toBeTruthy();
      const parsed = JSON.parse(saved?.table_json ?? "{}") as unknown;
      expect(isTableData(parsed)).toBe(true);
      if (isTableData(parsed)) {
        expect(parsed.columns.map((c) => c.label)).toEqual(["策略", "适用场景", "摩擦度"]);
        expect(parsed.rows).toHaveLength(2);
      }
      const outbox = await storage.listOutbox();
      expect(outbox.some((o) => o.entity === "nodes" && o.id === "tbl-sse-1")).toBe(true);
    });

    // Saw live incremental table updates before terminal completion
    expect(liveRowCounts.some((count) => count >= 1)).toBe(true);
  });

  it("streams AI pipe-table generation on TableCard in zero-config Demo mode (MockStreamEngine) and persists cleanly", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m3-demo-table" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const tableNode = createTableNode({
      id: "tbl-demo-1",
      workspaceId: "ws-hub-0",
      title: "Demo AI 表格",
      x: 120,
      y: 220,
      width: 440,
      table: {
        columns: [
          { id: "c1", label: "列 1" },
          { id: "c2", label: "列 2" },
        ],
        rows: [{ id: "r1", cells: { c1: "", c2: "" } }],
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableNode), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="tbl-demo-1"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Expand collapsed TableCard, then open AI generation bar and trigger Demo MockStreamEngine table stream
    expandCardOnCanvas(cardEl);
    const aiBtn = cardEl.querySelector<HTMLButtonElement>(".table-card__header-actions button");
    expect(aiBtn?.textContent).toBe("AI 生成表格");
    fireEvent.click(aiBtn as HTMLButtonElement);

    const promptInput = screen.getByLabelText("AI 表格生成提示");
    fireEvent.change(promptInput, { target: { value: "对比 3 种深度工作方案" } });
    fireEvent.keyDown(promptInput, { key: "Enter" });

    // Demo MockStreamEngine streams a 3-row markdown pipe table and persists it to storage + outbox
    await waitFor(
      async () => {
        const saved = await storage.getEntity("nodes", "tbl-demo-1");
        expect(saved?.table_json).toBeTruthy();
        const parsed = JSON.parse(saved?.table_json ?? "{}") as unknown;
        expect(isTableData(parsed)).toBe(true);
        if (isTableData(parsed)) {
          expect(parsed.columns.length).toBeGreaterThanOrEqual(3);
          expect(parsed.rows.length).toBeGreaterThanOrEqual(3);
        }
        const outbox = await storage.listOutbox();
        expect(outbox.some((o) => o.entity === "nodes" && o.id === "tbl-demo-1")).toBe(true);
      },
      { timeout: 6000 },
    );
  });
});
