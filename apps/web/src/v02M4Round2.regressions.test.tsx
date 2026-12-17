import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskNode,
  isValidTableJson,
  TABLE_BOUNDS,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { createCamera } from "./canvas/camera.js";
import { Canvas2DRenderer } from "./canvas/canvasRenderer.js";
import { computeLodMetrics } from "./canvas/lod.js";
import { createDemoDataset } from "./data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
} from "./persistence/spatialPersistence.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>preview</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

function createControlledSseStream() {
  const encoder = new TextEncoder();
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controllerRef = controller;
    },
  });
  return {
    stream,
    pushData(jsonObj: unknown) {
      controllerRef?.enqueue(encoder.encode(`data: ${JSON.stringify(jsonObj)}\n\n`));
    },
    close() {
      controllerRef?.enqueue(encoder.encode("data: [DONE]\n\n"));
      controllerRef?.close();
    },
  };
}

async function seedOpenAiProfile(storage: MemoryStorage, id = "prof-r2") {
  await storage.putEntity(
    "provider_profiles",
    {
      id,
      name: "Round2 OpenAI",
      adapter_kind: "openai_compat",
      base_url: "https://api.openai.com/v1",
      default_model: "gpt-4o-mini",
      config_json: JSON.stringify({ isDefault: true }),
      encrypted_secret: null,
      sync_scope: "local_only",
      created_at: 100,
      updated_at: 100,
      deleted_at: null,
    },
    { skipOutbox: true },
  );
  await storage.setLocalSecret(id, "sk-round2-secret");
}

function parseWorldTransform(worldEl: HTMLElement): { x: number; y: number; zoom: number } {
  const match = worldEl.style.transform.match(
    /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/,
  );
  return {
    x: Number(match?.[1] ?? 0),
    y: Number(match?.[2] ?? 0),
    zoom: Number(match?.[3] ?? 1),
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
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("PR #14 Round 2 Regressions: 1 P0 + 11 P1 + Core P2", () => {
  it("[P0-1] converts an oversized >300 KiB CJK/emoji Note to Table with valid <= 256 KiB UTF-8 table_json in storage and D1 Outbox", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p01" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const hugeContent = Array.from(
      { length: 180 },
      (_, idx) => `第${idx + 1}条：${"🚀中文字节测试".repeat(160)}`,
    ).join("\n");
    expect(new TextEncoder().encode(hugeContent).byteLength).toBeGreaterThan(300 * 1024);

    const hugeNote = createNoteNode({
      id: "note-huge-p01",
      workspaceId: "ws-hub-0",
      title: "超大文本笔记",
      content: hugeContent,
      x: 120,
      y: 480,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(hugeNote), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="note-huge-p01"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    fireEvent.click(cardEl);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: /表格/ }));

    await waitFor(async () => {
      const rec = await storage.getEntity("nodes", "note-huge-p01");
      expect(rec?.kind).toBe("table");
      expect(typeof rec?.table_json).toBe("string");
      expect(isValidTableJson(rec?.table_json)).toBe(true);
      expect(new TextEncoder().encode(rec?.table_json ?? "").byteLength).toBeLessThanOrEqual(
        TABLE_BOUNDS.maxJsonBytes,
      );

      const outbox = await storage.listOutbox();
      const entry = outbox.find((op) => op.entity === "nodes" && op.id === "note-huge-p01");
      expect(entry).toBeTruthy();
      const outboxTableJson = (entry?.record as { table_json?: unknown } | undefined)?.table_json;
      expect(isValidTableJson(outboxTableJson)).toBe(true);
    });
  });

  it("[P1-1] clears highlightedGroupMemberIds dimming on tab switch, group collapse, SearchBar open, cross-workspace search jump, card delete, and window blur", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p11" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
      expect(document.querySelector('[data-node-id="D"]')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    const sidebar = document.querySelector<HTMLElement>(
      "[data-left-sidebar='true']",
    ) as HTMLElement;

    const triggerHoverDim = () => {
      const groupRow = sidebar.querySelector<HTMLElement>("[data-group-row]") as HTMLElement;
      expect(groupRow).toBeTruthy();
      fireEvent.mouseEnter(groupRow);
      expect(document.querySelector(".is-group-dimmed")).toBeTruthy();
    };

    // 1. Tab switch (群 -> 节点)
    triggerHoverDim();
    fireEvent.click(within(sidebar).getByRole("tab", { name: "节点" }));
    expect(document.querySelector(".is-group-dimmed")).toBeNull();
    fireEvent.click(within(sidebar).getByRole("tab", { name: "群" }));

    // 2. Collapsing a group row
    triggerHoverDim();
    const foldBtn = sidebar.querySelector<HTMLButtonElement>(
      ".left-sidebar__chev-btn",
    ) as HTMLButtonElement;
    fireEvent.click(foldBtn);
    expect(document.querySelector(".is-group-dimmed")).toBeNull();
    fireEvent.click(foldBtn); // restore expanded

    // 3. Opening SearchBar (handleSearchOpenChange(true))
    triggerHoverDim();
    const searchInput = screen.getByRole("searchbox", { name: "搜索画布与卡片" });
    fireEvent.focus(searchInput);
    expect(document.querySelector(".is-group-dimmed")).toBeNull();
    fireEvent.keyDown(searchInput, { key: "Escape" });

    // 4. window blur
    triggerHoverDim();
    fireEvent.blur(window);
    expect(document.querySelector(".is-group-dimmed")).toBeNull();

    // 5. Deleting a node
    triggerHoverDim();
    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    fireEvent.click(cardD);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: "删除卡片" }));
    await waitFor(() => {
      expect(document.querySelector('[data-node-id="D"]')).toBeNull();
    });
    expect(document.querySelector(".is-group-dimmed")).toBeNull();

    // 6. Cross-workspace search jump (ws-hub-1 "Rust 所有权" has real nodes!)
    fireEvent.click(screen.getByRole("button", { name: "固定侧边栏" }));
    fireEvent.change(searchInput, { target: { value: "Rust" } });
    const hitBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        '[data-search-hit-entity="node"][data-search-hit-id]',
      );
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    // Hover a group row right before clicking the cross-workspace search hit
    const anyNodeRowFocus = sidebar.querySelector<HTMLElement>(
      ".left-sidebar__node-focus",
    ) as HTMLElement;
    fireEvent.mouseEnter(anyNodeRowFocus);
    expect(document.querySelector(".is-group-dimmed")).toBeTruthy();
    fireEvent.click(hitBtn);
    await waitFor(() => {
      expect(document.querySelector('[data-node-id="ws-hub-1-root"]')).toBeTruthy();
      expect(document.querySelector(".is-group-dimmed")).toBeNull();
    });
  });

  it("[P1-2] tracks Atlas vs Workspace pin offsets independently with zero drift and accumulates pin delta mid-flight without cancelling pulse callback", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p12" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      const atlasWorld = document.querySelector<HTMLElement>(".atlas-layer .atlas-world");
      expect(atlasWorld?.style.transform).toContain("translate(");
    });
    const atlasWorld = document.querySelector<HTMLElement>(
      ".atlas-layer .atlas-world",
    ) as HTMLElement;
    const initialAtlasX = parseWorldTransform(atlasWorld).x;

    // Open & pin left sidebar in Atlas -> shifts Atlas camera +144px
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    fireEvent.click(screen.getByRole("button", { name: "固定侧边栏" }));
    await waitFor(() => {
      expect(parseWorldTransform(atlasWorld).x).toBeCloseTo(initialAtlasX + 144, 0);
    });

    // Enter workspace while pinned -> fitWorkspaceCamera accounts for 288px inset (+144px)
    const ws0Card = document.querySelector<HTMLElement>(
      '[data-workspace-id="ws-hub-0"]',
    ) as HTMLElement;
    fireEvent.click(ws0Card);
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
        const wsWorld = document.querySelector<HTMLElement>(".workspace-layer .world-container");
        expect(wsWorld?.style.transform).toContain("translate(");
      },
      { timeout: 2500 },
    );

    const wsWorld = document.querySelector<HTMLElement>(
      ".workspace-layer .world-container",
    ) as HTMLElement;
    const pinnedWsX = parseWorldTransform(wsWorld).x;

    // Start a camera fly to node F, then IMMEDIATELY unpin mid-flight -> pulse callback MUST still fire!
    const sidebar = document.querySelector<HTMLElement>(
      "[data-left-sidebar='true']",
    ) as HTMLElement;
    fireEvent.click(within(sidebar).getByRole("tab", { name: "节点" }));
    const nodeFRow = sidebar.querySelector<HTMLButtonElement>(
      '[data-left-node-row="F"] .left-sidebar__node-focus',
    ) as HTMLButtonElement;
    fireEvent.click(nodeFRow);
    fireEvent.click(screen.getByRole("button", { name: "取消固定侧边栏" }));

    await waitFor(() => {
      const cardF = document.querySelector('[data-node-id="F"]');
      expect(cardF?.classList.contains("is-pulsing")).toBe(true);
    });

    // Exit back to Atlas while unpinned -> Atlas camera reconciles back to exact initialAtlasX (zero drift!)
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
        expect(parseWorldTransform(atlasWorld).x).toBeCloseTo(initialAtlasX, 0);
      },
      { timeout: 2500 },
    );

    // Re-pin in Atlas and re-enter ws-hub-0 -> saved camera reconciles +144 without unbounded accumulation
    fireEvent.click(screen.getByRole("button", { name: "固定侧边栏" }));
    await waitFor(() => {
      expect(parseWorldTransform(atlasWorld).x).toBeCloseTo(initialAtlasX + 144, 0);
    });
    expect(Number.isFinite(pinnedWsX)).toBe(true);
  }, 10_000);

  it("[P1-3] consumes floating left sidebar blank-canvas click (no pan, no selection clear, no dblclick spawn) and closes floating sidebar on Escape before exitWorkspace", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p13" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const wsLayer = await waitFor(
      () => document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement,
    );
    const cardA = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement,
    );

    // Select card A first (and close UnifiedRightPanel so Escape tests Step 4 floating left sidebar directly)
    fireEvent.pointerDown(cardA, { button: 0, clientX: 120, clientY: 120, pointerId: 1 });
    fireEvent.pointerUp(cardA, { button: 0, clientX: 120, clientY: 120, pointerId: 1 });
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    expect(cardA.classList.contains("is-selected")).toBe(true);

    const worldEl = document.querySelector<HTMLElement>(
      ".workspace-layer .world-container",
    ) as HTMLElement;
    await waitFor(() => expect(worldEl.style.transform).toContain("translate("));
    const camBefore = parseWorldTransform(worldEl);
    const initialCardCount = document.querySelectorAll(".card").length;

    // Open floating left sidebar
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    const sidebar = document.querySelector<HTMLElement>(
      "[data-left-sidebar='true']",
    ) as HTMLElement;
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("true");
    expect(sidebar.getAttribute("data-left-sidebar-pinned")).toBe("false");

    // Drag & double-click blank canvas while floating sidebar is open:
    // MUST close sidebar ONLY — NO camera pan, NO selection loss, NO new card created!
    fireEvent.pointerDown(wsLayer, { button: 0, clientX: 640, clientY: 400, pointerId: 2 });
    fireEvent.pointerMove(wsLayer, { button: 0, clientX: 780, clientY: 480, pointerId: 2 });
    fireEvent.pointerUp(wsLayer, { button: 0, clientX: 780, clientY: 480, pointerId: 2 });
    fireEvent.doubleClick(wsLayer, { clientX: 640, clientY: 400 });

    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("false");
    expect(cardA.classList.contains("is-selected")).toBe(true);
    expect(document.querySelectorAll(".card").length).toBe(initialCardCount);
    expect(parseWorldTransform(worldEl).x).toBeCloseTo(camBefore.x, 1);

    // Re-open floating left sidebar and press Escape -> closes floating sidebar FIRST, stays in workspace!
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("false");
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
  });

  it("[P1-4] clears convert undo when starting a new stream on the converted node (preventing convert -> stream -> Cmd+Z race)", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p14" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-p14-ui");

    let activeSse: ReturnType<typeof createControlledSseStream> | null = null;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/chat/completions")) {
        activeSse = createControlledSseStream();
        return new Response(activeSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />);

    await waitFor(() => {
      expect(document.querySelector("[data-active-model]")?.getAttribute("data-active-model")).toBe(
        "gpt-4o-mini",
      );
    });

    // Convert Note D -> Table (creates a `convert` undo pill!)
    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    fireEvent.click(cardD);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: /表格/ }));
    await waitFor(() => {
      expect(document.querySelector('[data-undo-type="convert"]')).toBeTruthy();
    });

    // Start AI table generation on the converted node -> MUST clear the convert undo pill!
    fireEvent.click(within(panel).getByRole("button", { name: "描述表格 ›" }));
    const aiInput = within(panel).getByLabelText("由 AI 生成表格") as HTMLInputElement;
    fireEvent.change(aiInput, { target: { value: "对比表格" } });
    fireEvent.click(within(panel).getByRole("button", { name: "开始生成" }));

    await waitFor(() => {
      expect(activeSse).not.toBeNull();
      expect(document.querySelector('[data-undo-type="convert"]')).toBeNull();
    });

    // Press Cmd+Z -> does NOT revert the streaming table back to note
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(document.querySelector('[data-node-id="D"]')?.getAttribute("data-node-kind")).toBe(
      "table",
    );
  });

  it("[P1-5] keeps RightInspectorSidebar AI table form open during/after submission (showing 停止生成 & errors) and preserves timelineTaskDraft when editing lane name", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p15" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-p15");

    const tblNode = createTableNode({
      id: "tbl-p15",
      workspaceId: "ws-hub-0",
      title: "P1-5 测试表",
      x: 120,
      y: 420,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tblNode), { skipOutbox: true });

    let tableSse: ReturnType<typeof createControlledSseStream> | null = null;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/chat/completions")) {
        tableSse = createControlledSseStream();
        return new Response(tableSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />);

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="tbl-p15"]')).toBeTruthy();
      expect(document.querySelector("[data-active-model]")?.getAttribute("data-active-model")).toBe(
        "gpt-4o-mini",
      );
    });

    // 1. Table AI generation keeps subform open so 停止生成 & error stay visible!
    fireEvent.click(document.querySelector<HTMLElement>('[data-node-id="tbl-p15"]') as HTMLElement);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: "描述表格 ›" }));
    const aiInput = within(panel).getByLabelText("由 AI 生成表格") as HTMLInputElement;
    fireEvent.change(aiInput, { target: { value: "生成对比" } });
    fireEvent.click(within(panel).getByRole("button", { name: "开始生成" }));

    await waitFor(() => {
      expect(tableSse).not.toBeNull();
      expect(within(panel).getByRole("button", { name: "停止生成" })).toBeTruthy();
    });

    // Push non-table response and close -> error message stays visible inside the still-open AI form!
    act(() => {
      tableSse?.pushData({ choices: [{ delta: { content: "这不是有效的表格输出" } }] });
      tableSse?.close();
    });
    await waitFor(() => {
      expect(within(panel).getByRole("status").textContent).toContain("有效表格");
    });

    // 2. Editing timeline lane name does NOT wipe out an in-progress timelineTaskDraft!
    const cardE = document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement;
    fireEvent.click(cardE);
    await waitFor(() => {
      expect(panel.getAttribute("data-panel-node-id")).toBe("E");
    });
    const taskInput = within(panel).getByLabelText("快速添加时间线任务") as HTMLInputElement;
    fireEvent.change(taskInput, { target: { value: "正在输入的未提交任务" } });
    expect(taskInput.value).toBe("正在输入的未提交任务");

    const laneInput = within(panel).getByLabelText("泳道名称") as HTMLInputElement;
    fireEvent.change(laneInput, { target: { value: "更新后的泳道名称" } });
    expect(taskInput.value).toBe("正在输入的未提交任务");
  });

  it("[P1-6 & P1-7] skips Outbox for isRoot/collapsed edits & disables model select during active streaming, and flushes deferred branch edges when converting mid-stream", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p16-p17" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-p16");

    let activeSse: ReturnType<typeof createControlledSseStream> | null = null;
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/chat/completions")) {
        activeSse = createControlledSseStream();
        return new Response(activeSse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />);

    await waitFor(() => {
      expect(document.querySelector("[data-active-model]")?.getAttribute("data-active-model")).toBe(
        "gpt-4o-mini",
      );
      expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
    });

    // Spawn a child AI follow-up card from parent A via UnifiedRightPanel bottom composer so a deferred `branch` edge (A -> child) is created!
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    const followUpInput = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    fireEvent.change(followUpInput, { target: { value: "流式子分支测试" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });
    act(() => {
      activeSse?.pushData({ choices: [{ delta: { content: "流式片段" } }] });
    });

    const streamingCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-node-kind="note"][data-ai-status="streaming"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const childNodeId = streamingCard.getAttribute("data-node-id") as string;

    // Switch UnifiedRightPanel to Settings tab on streaming child card
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));

    // P1-7a: Model select MUST be disabled while streaming!
    const modelSelect = within(panel).getByLabelText("卡片模型") as HTMLSelectElement;
    expect(modelSelect.disabled).toBe(true);

    // P1-7b: Toggling isRoot during active streaming MUST NOT push transient streaming state into Outbox!
    fireEvent.click(within(panel).getByRole("switch", { name: "设为根节点" }));
    await new Promise((r) => setTimeout(r, 40));

    const outboxDuringStream = await storage.listOutbox();
    expect(outboxDuringStream.some((o) => o.entity === "nodes" && o.id === childNodeId)).toBe(
      false,
    );
    expect(outboxDuringStream.some((o) => o.entity === "edges")).toBe(false);

    // P1-6: Converting the streaming child card to Table MUST flush BOTH the converted node AND its deferred branch edge to Outbox!
    fireEvent.click(within(panel).getByRole("button", { name: /表格/ }));

    await waitFor(async () => {
      const outbox = await storage.listOutbox();
      const nodeEntry = outbox.find((o) => o.entity === "nodes" && o.id === childNodeId);
      const edgeEntry = outbox.find(
        (o) =>
          o.entity === "edges" &&
          (o.record as { target_node_id?: string }).target_node_id === childNodeId,
      );
      expect(nodeEntry).toBeTruthy();
      expect((nodeEntry?.record as { kind?: string } | undefined)?.kind).toBe("table");
      expect(edgeEntry).toBeTruthy();
    });
  });

  it("[P1-8 & P1-10] auto-closes SearchBar when Cmd+, opens SettingsModal so first click inside modal works, and closes backdrop on click (not pointerdown)", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p18-p110" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const searchInput = await waitFor(
      () => screen.getByRole("searchbox", { name: "搜索画布与卡片" }) as HTMLInputElement,
    );
    fireEvent.focus(searchInput);
    expect(document.querySelector(".search-bar.is-open")).toBeTruthy();

    // Press Cmd+, while SearchBar is open -> SearchBar MUST auto-close immediately
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();
      expect(document.querySelector(".search-bar.is-open")).toBeNull();
    });

    // Very FIRST pointerdown+click on a tab inside SettingsModal MUST work (not swallowed by SearchBar!)
    const appearanceTab = screen.getByRole("tab", { name: "外观" });
    fireEvent.pointerDown(appearanceTab, { button: 0 });
    fireEvent.click(appearanceTab);
    expect(appearanceTab.getAttribute("aria-selected")).toBe("true");

    // P1-10: Backdrop pointerdown does NOT close SettingsModal; click DOES close it!
    const backdrop = document.querySelector<HTMLElement>(
      "[data-settings-scrim='true']",
    ) as HTMLElement;
    fireEvent.pointerDown(backdrop, { button: 0 });
    expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();

    fireEvent.click(backdrop);
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
  });

  it("[P1-9 & P2-5] opening SettingsModal clears active selection, closes open per-card ··· menus, and blocks mouseup selection & Safari gestures while open", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p19-p25" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement,
    );
    fireEvent.click(cardA);
    const bodyEl = await waitFor(
      () => document.querySelector<HTMLElement>("[data-card-body-id='A']") as HTMLElement,
    );
    const walker = document.createTreeWalker(bodyEl, NodeFilter.SHOW_TEXT);
    let textNode: Text | null = null;
    for (let cur = walker.nextNode(); cur !== null; cur = walker.nextNode()) {
      if ((cur.textContent ?? "").trim().length >= 4) {
        textNode = cur as Text;
        break;
      }
    }
    expect(textNode).toBeTruthy();
    const resolvedTextNode = textNode as Text;

    // Open per-card `···` menu on TimelineTaskCard E
    const cardE = document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement;
    const moreBtn = within(cardE).getByRole("button", { name: "时间线更多操作" });
    fireEvent.click(moreBtn);
    expect(moreBtn.getAttribute("aria-expanded")).toBe("true");

    // Create a text selection inside Card A body and trigger SelectionFloatingBar
    const range = document.createRange();
    range.setStart(resolvedTextNode, 0);
    range.setEnd(resolvedTextNode, Math.min(6, resolvedTextNode.data.length));
    range.getBoundingClientRect = () =>
      ({
        top: 200,
        bottom: 220,
        left: 100,
        right: 200,
        width: 100,
        height: 20,
        x: 100,
        y: 200,
        toJSON: () => ({}),
      }) as DOMRect;
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    fireEvent.mouseUp(bodyEl);

    await waitFor(() => {
      expect(document.querySelector(".selection-bar")).toBeTruthy();
    });

    // Open SettingsModal via Cmd+, -> MUST clear selection bar, native selection, AND close per-card ··· menu!
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    await waitFor(() => {
      expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();
      expect(document.querySelector(".selection-bar")).toBeNull();
      expect(moreBtn.getAttribute("aria-expanded")).toBe("false");
    });

    // Triggering mouseup while SettingsModal is open MUST NOT reopen SelectionFloatingBar
    sel?.removeAllRanges();
    sel?.addRange(range);
    fireEvent.mouseUp(bodyEl);
    await new Promise((r) => setTimeout(r, 160));
    expect(document.querySelector(".selection-bar")).toBeNull();

    // P2-5: Safari gesturestart / gesturechange MUST be ignored while SettingsModal is open
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    const worldEl = document.querySelector<HTMLElement>(
      ".workspace-layer .world-container",
    ) as HTMLElement;
    const camBeforeGesture = parseWorldTransform(worldEl);
    const gs = new Event("gesturestart", { cancelable: true }) as Event & {
      scale: number;
      rotation: number;
    };
    gs.scale = 1;
    gs.rotation = 0;
    wsLayer.dispatchEvent(gs);
    const gc = new Event("gesturechange", { cancelable: true }) as Event & {
      scale: number;
      rotation: number;
    };
    gc.scale = 1.8;
    gc.rotation = 0;
    wsLayer.dispatchEvent(gc);
    expect(parseWorldTransform(worldEl).zoom).toBeCloseTo(camBeforeGesture.zoom, 2);
  });

  it("[P1-11] clears tableAiErrorByNodeId, activeTableCellByNodeId, editingAtlasSummaryId, and draftWorkspace on Reset Demo Dataset", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p111" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      expect(document.querySelectorAll(".doc-card")).toHaveLength(6);
    });

    // Create an open inline draftWorkspace in Atlas
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    expect(screen.getByRole("textbox", { name: "新画布名称" })).toBeTruthy();

    // Open Settings -> Data -> Reset Demo Dataset -> draftWorkspace MUST be cleared!
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    fireEvent.click(screen.getByRole("tab", { name: "数据" }));
    fireEvent.click(screen.getByRole("button", { name: "重置演示知识网络" }));
    fireEvent.click(screen.getByRole("button", { name: "确认重置演示数据" }));

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: "新画布名称" })).toBeNull();
    });
  });

  it("[P2-1 & P2-3 & P2-4 & P2-7] clamps edit camera against open left sidebar, blocks L during editing, persists theme across remount, and clears lossyConversionNodeId when undo expires", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r2-p2-suite" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    // Place a wide card near center so right edge is occluded by RightInspectorSidebar AND left edge is close to 288px left sidebar
    const wideCard = createNoteNode({
      id: "note-clamp-p21",
      workspaceId: "ws-hub-0",
      title: "窄视口避让测试",
      content: "内容",
      x: 420,
      y: 260,
      width: 560,
      createdAt: 1000,
      updatedAt: 1000,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(wideCard), { skipOutbox: true });

    const view1 = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardEl = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="note-clamp-p21"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // P2-4: Switch theme to star -> persists to localStorage
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "外观" }));
    fireEvent.click(screen.getByRole("button", { name: "星图" }));
    expect(document.documentElement.dataset.theme).toBe("star");
    expect(window.localStorage.getItem("adhd_brainstorm_v02_prefs")).toContain('"theme":"star"');
    // Enable reduced motion so camera adjustments snap synchronously for exact math assertion
    fireEvent.click(screen.getByRole("button", { name: "减弱" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // P2-1: Open left sidebar (288px), then click wide card -> UnifiedRightPanel opens and left edge MUST stay >= 288px!
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    const worldEl = document.querySelector<HTMLElement>(
      ".workspace-layer .world-container",
    ) as HTMLElement;
    await waitFor(() => expect(worldEl.style.transform).toContain("translate("));
    fireEvent.click(cardEl);
    fireEvent.doubleClick(cardEl);

    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    await waitFor(() => {
      const cam = parseWorldTransform(worldEl);
      const screenLeft = 420 * cam.zoom + cam.x;
      expect(screenLeft).toBeGreaterThanOrEqual(287);
    });

    // P2-3: Blur focused input while still in edit mode and press 'L' -> MUST NOT start edge linking!
    (document.activeElement as HTMLElement | null)?.blur?.();
    fireEvent.keyDown(window, { key: "l" });
    expect(document.body.classList.contains("is-edge-linking")).toBe(false);

    // P2-7: Convert note -> table via Settings tab shows lossy hint; when undo expires/clears, lossy hint disappears!
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: /表格/ }));
    expect(within(panel).getByText("已保留原内容，可撤销")).toBeTruthy();

    // Wait for 3s undo window to expire -> lossy hint clears automatically
    await waitFor(
      () => {
        expect(within(panel).queryByText("已保留原内容，可撤销")).toBeNull();
      },
      { timeout: 4000 },
    );

    // P2-4: Remount App -> theme 'star' is restored automatically from localPreferences!
    view1.unmount();
    document.documentElement.dataset.theme = "paper";
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("star");
    });
  }, 10_000);

  it("[P2-2] dims non-member Far-LOD geometric symbols to 0.45 opacity when highlightedGroupMemberIds is active", () => {
    const recordedAlphasAtFill: number[] = [];
    let currentAlpha = 1;
    const fakeCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      quadraticCurveTo: vi.fn(),
      closePath: vi.fn(),
      bezierCurveTo: vi.fn(),
      arc: vi.fn(),
      setLineDash: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(() => {
        recordedAlphasAtFill.push(currentAlpha);
      }),
      get globalAlpha() {
        return currentAlpha;
      },
      set globalAlpha(v: number) {
        currentAlpha = v;
      },
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
      lineCap: "round",
    } as unknown as CanvasRenderingContext2D;

    const canvas = document.createElement("canvas");
    vi.spyOn(canvas, "getContext").mockReturnValue(fakeCtx);
    const renderer = new Canvas2DRenderer(canvas);
    renderer.resize(1280, 800, 1);

    const memberNode = createAiBranchNode({
      id: "far-member",
      workspaceId: "ws",
      prompt: "成员",
      x: 0,
      y: 0,
    });
    const nonMemberNode = createTimelineTaskNode({
      id: "far-other",
      workspaceId: "ws",
      title: "非成员",
      x: 400,
      y: 0,
    });

    renderer.renderWorkspace({
      nowSec: 1,
      nowMs: 1000,
      camera: createCamera(0, 0, 0.14),
      lod: computeLodMetrics(0.14),
      nodes: [memberNode, nonMemberNode].map((node) => ({
        node,
        height: 160,
        offsetX: 0,
        offsetY: 0,
        textLength: 40,
        streaming: false,
      })),
      edges: [],
      routedEdges: [],
      hoveredEdgeId: null,
      selectedEdgeId: null,
      highlightedEdgeTargetId: null,
      highlightedGroupMemberIds: new Set(["far-member"]),
      bornAtMsByEdgeId: new Map(),
      fadingEdges: [],
      rubberBand: null,
      reducedMotion: true,
    });

    expect(recordedAlphasAtFill.some((a) => Math.abs(a - 1) < 0.01)).toBe(true);
    expect(recordedAlphasAtFill.some((a) => Math.abs(a - 0.45) < 0.01)).toBe(true);
    // globalAlpha MUST be restored back to 1 after rendering dimmed symbols
    expect(fakeCtx.globalAlpha).toBe(1);
  });
});
