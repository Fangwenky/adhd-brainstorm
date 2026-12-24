import {
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createWorkspace,
  hasAiAnswer,
  resolveTheme,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { parseStoredAiNodeMeta } from "./adapters/storage.js";
import { createCamera } from "./canvas/camera.js";
import { Canvas2DRenderer } from "./canvas/canvasRenderer.js";
import { computeLodMetrics } from "./canvas/lod.js";
import { SearchBar } from "./components/SearchBar.js";
import { createDemoDataset } from "./data/demoDataset.js";
import { exportWorkspaceToMarkdown } from "./export/markdownExport.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
} from "./persistence/spatialPersistence.js";
import { expandCardOnCanvas, openCardInSidebar } from "./test/panelHelpers.js";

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

async function seedOpenAiProfile(storage: MemoryStorage, id = "prof-v04-oai") {
  await storage.putEntity(
    "provider_profiles",
    {
      id,
      name: "OpenAI Test",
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
  await storage.setLocalSecret(id, "sk-v04-secret");
}

function mockSelectionOnText(container: Node, textToSelect: string) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let targetTextNode: Text | null = null;
  for (let cur = walker.nextNode(); cur !== null; cur = walker.nextNode()) {
    if ((cur.textContent ?? "").includes(textToSelect)) {
      targetTextNode = cur as Text;
      break;
    }
  }
  const textNode = targetTextNode ?? (container.firstChild as Text);
  const full = textNode?.textContent ?? "";
  const start = Math.max(0, full.indexOf(textToSelect));
  const end = Math.min(full.length, start + textToSelect.length);

  const range = document.createRange();
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  range.getBoundingClientRect = () =>
    ({
      left: 420,
      top: 260,
      right: 520,
      bottom: 282,
      width: 100,
      height: 22,
      x: 420,
      y: 260,
      toJSON: () => ({}),
    }) as DOMRect;

  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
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

describe("ADHD-Brainstorm v0.4-M2 Acceptance Suite (Designer §8 & Planner PR 2)", () => {
  it("1. removes obsolete buttons from canvas card faces and enforces strictly 3 kinds in dock & Settings Canvas tab", async () => {
    const storage = new MemoryStorage({ clientId: "v04-item1" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="A"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;

    // ZERO obsolete canvas card face buttons on AI-answered or plain note cards!
    for (const card of [cardA, cardD]) {
      const btnTexts = Array.from(card.querySelectorAll("button")).map(
        (b) => b.textContent?.trim() ?? "",
      );
      for (const forbidden of ["编辑要点", "展开完整回答", "阅读中", "追问", "···", "继续阅读"]) {
        expect(btnTexts.some((t) => t.includes(forbidden))).toBe(false);
      }
    }

    // Bottom-left dock create picker has strictly 3 kinds: 笔记 / 表格 / 时间线
    expect(screen.getByRole("button", { name: "+ 笔记" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "选择新建卡片类型" }));
    const dockItems = screen.getAllByRole("menuitem").map((m) => m.textContent?.trim() ?? "");
    expect(dockItems).toHaveLength(3);
    expect(dockItems.some((t) => t.includes("笔记"))).toBe(true);
    expect(dockItems.some((t) => t.includes("表格"))).toBe(true);
    expect(dockItems.some((t) => t.includes("时间线"))).toBe(true);
    expect(dockItems.some((t) => t.includes("AI 问答"))).toBe(false);

    // Settings Canvas tab also shows strictly 3 kind tiles
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    const kindGroup = screen.getByLabelText("当前画布默认卡片类型");
    const settingKindBtns = within(kindGroup).getAllByRole("button");
    expect(settingKindBtns).toHaveLength(3);
    expect(settingKindBtns.map((b) => b.textContent?.trim())).toEqual([
      expect.stringContaining("笔记"),
      expect.stringContaining("表格"),
      expect.stringContaining("时间线"),
    ]);
  });

  it("2 & 3. runs in-place Ask AI (⌘J / Ctrl+J) with 1-hop cross_link <related> context + badge, re-answers in-place, and restores via 上一版 & ⌘Z (including mid-stream abort)", async () => {
    const storage = new MemoryStorage({ clientId: "v04-item2-3" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-v04-ctx");

    const sourceNote = createNoteNode({
      id: "note-ask-main",
      workspaceId: "ws-hub-0",
      title: "如何减少任务切换损耗",
      content: "写一点自己的初步想法",
      x: 120,
      y: 420,
    });
    const linkedNote = createNoteNode({
      id: "note-cross-peer",
      workspaceId: "ws-hub-0",
      title: "工作记忆容量笔记",
      content: "工作记忆一次只能维持约 4 个信息组块。",
      x: 520,
      y: 420,
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(sourceNote), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(linkedNote), { skipOutbox: true });
    await storage.putEntity(
      "edges",
      {
        id: "edge-v04-cross",
        workspace_id: "ws-hub-0",
        source_node_id: "note-ask-main",
        target_node_id: "note-cross-peer",
        kind: "cross_link",
        label: "认知关联",
      },
      { skipOutbox: true },
    );

    const capturedPayloads: Array<{ body: string; aborted: boolean }> = [];
    const sseStreams: Array<ReturnType<typeof createControlledSseStream>> = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/chat/completions")) {
        const sse = createControlledSseStream();
        const rec = { body: String(init?.body ?? ""), aborted: false };
        init?.signal?.addEventListener("abort", () => {
          rec.aborted = true;
        });
        sseStreams.push(sse);
        capturedPayloads.push(rec);
        return new Response(sse.stream, {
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

    const mainCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="note-ask-main"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Open card in panel -> shows Context Source Badge with 1 connected card
    openCardInSidebar(mainCard);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    expect(panel.querySelector('[data-context-badge="true"]')?.textContent).toContain(
      "上下文：本卡 + 1 张相连卡片",
    );

    // Double-click card -> inline edit -> Ctrl+J calls preventDefault(), exits inline edit, streams in-place on SAME card!
    fireEvent.doubleClick(mainCard);
    expect(mainCard.getAttribute("data-editing")).toBe("true");
    const editor = within(mainCard).getByRole("textbox", {
      name: "笔记内容",
    }) as HTMLTextAreaElement;
    const askBtnBefore = mainCard.querySelector<HTMLButtonElement>(
      '[data-ask-ai-btn="note-ask-main"]',
    );
    expect(askBtnBefore?.textContent).toContain("问 AI");

    const ctrlJ = new KeyboardEvent("keydown", {
      key: "j",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    fireEvent(editor, ctrlJ);
    expect(ctrlJ.defaultPrevented).toBe(true);
    expect(mainCard.getAttribute("data-editing")).toBe("false");

    await waitFor(() => {
      expect(sseStreams).toHaveLength(1);
    });
    // Prompt payload includes 1-hop cross_link <related index="1" title="..."> context!
    expect(capturedPayloads[0]?.body).toContain("<related ");
    expect(capturedPayloads[0]?.body).toContain("工作记忆容量笔记");

    act(() => {
      sseStreams[0]?.pushData({
        choices: [
          {
            delta: {
              content:
                "<!--POINTS-->\n- 批次处理减少切换\n- 固定外部检查点\n<!--DETAIL-->\n第一版完整回答正文。",
            },
          },
        ],
      });
      sseStreams[0]?.close();
    });

    await waitFor(() => {
      expect(mainCard.getAttribute("data-ai-status")).toBe("completed");
      expect(mainCard.getAttribute("data-has-ai-answer")).toBe("true");
    });
    expandCardOnCanvas(mainCard);
    expect(mainCard.textContent).toContain("批次处理减少切换");

    // Card now has AI answer -> inline edit button reads "重新回答"!
    fireEvent.doubleClick(mainCard);
    const reanswerBtn = mainCard.querySelector<HTMLButtonElement>(
      '[data-ask-ai-btn="note-ask-main"]',
    );
    expect(reanswerBtn?.textContent).toContain("重新回答");
    expect(reanswerBtn?.getAttribute("data-ask-ai-mode")).toBe("reanswer");

    // Click "重新回答" -> replaces in-place (stream #2)
    fireEvent.click(reanswerBtn as HTMLButtonElement);
    await waitFor(() => {
      expect(sseStreams).toHaveLength(2);
    });
    act(() => {
      sseStreams[1]?.pushData({
        choices: [
          {
            delta: {
              content: "<!--POINTS-->\n- 第二版新要点\n<!--DETAIL-->\n第二版全新回答正文。",
            },
          },
        ],
      });
      sseStreams[1]?.close();
    });
    await waitFor(() => {
      expect(mainCard.getAttribute("data-ai-status")).toBe("completed");
    });
    expandCardOnCanvas(mainCard);
    expect(mainCard.textContent).toContain("第二版新要点");

    // Style tab "上一版" restores first AI answer cleanly!
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    const prevBtn = within(panel).getByRole("button", { name: "上一版" });
    fireEvent.click(prevBtn);
    await waitFor(() => {
      expect(mainCard.textContent).toContain("批次处理减少切换");
    });

    // Start stream #3 and press ⌘Z MID-STREAM -> aborts active stream & restores previous state!
    fireEvent.click(within(panel).getByRole("button", { name: "重新回答" }));
    await waitFor(() => {
      expect(sseStreams).toHaveLength(3);
    });
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => {
      expect(capturedPayloads[2]?.aborted).toBe(true);
      expect(mainCard.textContent).toContain("批次处理减少切换");
    });
  });

  it("4. spawns child note card on panel follow-up ⌘↵, blocks ⌘J in follow-up, flashes empty hint, and shows one-time Demo hint when unconfigured", async () => {
    const storage = new MemoryStorage({ clientId: "v04-item4" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const wsLayer = await waitFor(
      () => document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement,
    );

    // Blank note -> click "问 AI" -> flashes "先写点内容"
    fireEvent.doubleClick(wsLayer, { clientX: 640, clientY: 360 });
    const blankNote = await waitFor(
      () =>
        document.querySelector<HTMLElement>(
          '[data-node-kind="note"][data-editing="true"]',
        ) as HTMLElement,
    );
    const blankId = blankNote.getAttribute("data-node-id") as string;
    fireEvent.click(
      blankNote.querySelector<HTMLButtonElement>(`[data-ask-ai-btn="${blankId}"]`) as HTMLElement,
    );
    expect(blankNote.querySelector('[data-ask-empty-hint="true"]')?.textContent).toContain(
      "先写点内容",
    );

    // Type content and ask AI with no configured model -> Demo mode + one-time "正在用演示模型 · 去设置" hint!
    const editor = within(blankNote).getByRole("textbox", {
      name: "笔记内容",
    }) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "演示模型回退测试问题" } });
    fireEvent.click(
      blankNote.querySelector<HTMLButtonElement>(`[data-ask-ai-btn="${blankId}"]`) as HTMLElement,
    );
    await waitFor(() => {
      expect(document.querySelector('[data-ask-demo-hint="true"]')?.textContent).toContain(
        "正在用演示模型",
      );
    });
    openCardInSidebar(blankNote);
    expect(document.querySelector('[data-unified-panel="true"]')?.textContent).toContain("Demo");

    // Open card A in panel -> panel bottom follow-up ⌘↵ spawns child `kind: "note"` card with branch edge & switches panel to child
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    expect(panel.getAttribute("data-panel-node-id")).toBe("A");

    const composer = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "追问子卡片测试" } });

    // ⌘J inside follow-up input is ignored (does not trigger in-place re-answer on A!)
    fireEvent.keyDown(composer, { key: "j", metaKey: true });
    expect(cardA.getAttribute("data-ai-status")).toBe("completed");

    // ⌘↵ spawns child note card, selects child & switches panel to child
    fireEvent.keyDown(composer, { key: "Enter", metaKey: true });
    await waitFor(async () => {
      const panelNodeId = panel.getAttribute("data-panel-node-id") ?? "";
      expect(panelNodeId).not.toBe("A");
      expect(panelNodeId.startsWith("note_")).toBe(true);
      const childCard = document.querySelector<HTMLElement>(`[data-node-id="${panelNodeId}"]`);
      expect(childCard?.getAttribute("data-node-kind")).toBe("note");
      const edges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      expect(
        edges.some(
          (e) =>
            e.source_node_id === "A" && e.target_node_id === panelNodeId && e.kind === "branch",
        ),
      ).toBe(true);
    });
  });

  it("5 & 6. enforces single-click 0ms panel open, tab persistence + Table/Timeline points fallback, drag >4px non-open, and single active editor invariant", async () => {
    const storage = new MemoryStorage({ clientId: "v04-item5-6" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement,
    );
    const cardD = document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement;
    const cardE = document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement;
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;

    // Dragging card D (> 4px) MUST NOT open UnifiedRightPanel!
    expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    fireEvent.pointerDown(cardD, { button: 0, clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerMove(wsLayer, {
      button: 0,
      buttons: 1,
      clientX: 240,
      clientY: 220,
      pointerId: 1,
    });
    fireEvent.pointerUp(wsLayer, { button: 0, clientX: 240, clientY: 220, pointerId: 1 });
    expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();

    // Open card A in UnifiedRightPanel on 详情 tab
    openCardInSidebar(cardA);
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.getAttribute("data-panel-node-id")).toBe("A");
    expect(panel.getAttribute("data-panel-tab")).toBe("detail");

    // Switch to 要点 tab -> switching to note card D preserves 要点 tab!
    fireEvent.click(within(panel).getByRole("tab", { name: /要点/ }));
    expect(panel.getAttribute("data-panel-tab")).toBe("points");
    fireEvent.click(cardD);
    expect(panel.getAttribute("data-panel-node-id")).toBe("D");
    expect(panel.getAttribute("data-panel-tab")).toBe("points");

    // Switching to Timeline card E auto-falls back from 要点 to 详情!
    fireEvent.click(cardE);
    expect(panel.getAttribute("data-panel-node-id")).toBe("E");
    expect(panel.getAttribute("data-panel-tab")).toBe("detail");

    // Single active editor invariant: double-click card D -> canvas inline edit + panel banner;
    // clicking panel prose immediately ends canvas edit & enters panel edit!
    fireEvent.click(cardD);
    fireEvent.doubleClick(cardD);
    expect(cardD.getAttribute("data-editing")).toBe("true");
    expect(panel.querySelector('[data-canvas-editing-banner="true"]')).toBeTruthy();

    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    expect(cardD.getAttribute("data-editing")).toBe("false");
    expect(panel.querySelector('[data-panel-edit-box="user"]')).toBeTruthy();
  });

  it("7. supports panel Detail selection bar without entering edit, anchor creation, and click-to-edit answer preserving anchors + marking 已编辑", async () => {
    const storage = new MemoryStorage({ clientId: "v04-item7" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement,
    );
    openCardInSidebar(cardA);
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    const answerBody = panel.querySelector<HTMLElement>('[data-card-body-id="A"]') as HTMLElement;
    const p = answerBody.querySelector("p") as HTMLElement;

    // Drag-selection opens SelectionFloatingBar WITHOUT entering edit mode!
    mockSelectionOnText(answerBody, "启动阈值");
    fireEvent.mouseUp(p);
    await waitFor(() => {
      expect(screen.getByRole("toolbar", { name: "划词操作" })).toBeTruthy();
    });
    expect(panel.querySelector('[data-panel-edit-box="answer"]')).toBeNull();

    // Click "追问分支" -> spawns child `note` card with anchor underline on A
    fireEvent.click(screen.getByRole("button", { name: /追问分支/ }));
    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      expect(nodes.some((n) => n.parent_id === "A" && n.kind === "note")).toBe(true);
    });

    // Re-open A in panel, clear selection, single-click answer prose -> enters edit mode, edits text -> preserves anchors & marks · 已编辑!
    fireEvent.click(cardA);
    window.getSelection()?.removeAllRanges();
    const proseAnswer = panel.querySelector<HTMLElement>(
      '[data-panel-prose="answer"]',
    ) as HTMLElement;
    fireEvent.click(proseAnswer);

    const answerEditor = within(panel).getByRole("textbox", {
      name: "编辑 AI 回答",
    }) as HTMLTextAreaElement;
    expect(answerEditor).toBeTruthy();
    fireEvent.change(answerEditor, { target: { value: `前缀插入\n\n${answerEditor.value}` } });
    fireEvent.keyDown(answerEditor, { key: "Escape" });

    await waitFor(async () => {
      const rec = await storage.getEntity("nodes", "A");
      const meta = parseStoredAiNodeMeta(rec?.ai_meta_json ?? null);
      expect(meta.editedByUser).toBe(true);
      expect(panel.querySelector(".unified-panel__meta")?.textContent).toContain("已编辑");
      expect(panel.querySelector('[data-anchor-to="B"]')).toBeTruthy();
    });
  });

  it("8. protects active panel Detail & Points edits from Remote Sync Pull via busyIds and flushes deferred hydration on release", async () => {
    const storage = new MemoryStorage({ clientId: "v04-item8-busy" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    let pullSeq = 0;
    const remoteTitle = "远端覆盖标题";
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
                      content: "远端正文不应覆盖编辑中面板",
                      updated_at: Date.now() + 5000,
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

    // Open panel on D -> switch to Points tab (marks D busy in busyIds!)
    openCardInSidebar(cardD);
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    fireEvent.click(within(panel).getByRole("tab", { name: /要点/ }));

    // Trigger remote sync pull while Points tab is open -> MUST NOT overwrite D in canvas!
    pullSeq = 1;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(async () => {
      const stored = await storage.getEntity("nodes", "D");
      expect(stored?.title).toBe("远端覆盖标题");
    });
    expect(cardD.textContent).not.toContain("远端覆盖标题");

    // Close panel (releases busyIds & calls flushDeferredHydration) -> remote update applies immediately!
    fireEvent.keyDown(window, { key: "Escape" });
    if (document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    await waitFor(() => {
      expect(cardD.textContent).toContain("远端覆盖标题");
    });
  });

  it("9, 10 & 11. syncs manual keyPoints on handwritten note keeping hasAiAnswer=false & glyph ○, supports 删除回答 / 换模型分叉, and verifies unified glyphs, SearchBar 回答： prefix & Markdown export", async () => {
    const storage = new MemoryStorage({ clientId: "v04-item9-11" });
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardD = await waitFor(
      () => document.querySelector<HTMLElement>('[data-node-id="D"]') as HTMLElement,
    );

    // 9. Add manual keyPoints to handwritten note D -> expanded card shows keyPoints, while hasAiAnswer stays FALSE and glyph stays ○!
    openCardInSidebar(cardD);
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    fireEvent.click(within(panel).getByRole("tab", { name: /要点/ }));
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-add-keypoint-btn="true"]') as HTMLElement,
    );
    const kpInput = panel.querySelector<HTMLInputElement>(
      '[data-keypoint-input="0"]',
    ) as HTMLInputElement;
    fireEvent.change(kpInput, { target: { value: "手写卡片手工要点一" } });

    await waitFor(() => {
      expect(cardD.querySelector('[data-note-keypoints="true"]')?.textContent).toContain(
        "手写卡片手工要点一",
      );
      expect(cardD.getAttribute("data-has-ai-answer")).toBe("false");
      expect(panel.querySelector('[data-glyph-variant="note"]')).toBeTruthy();
    });

    // 10. Settings tab "删除回答" reverts AI-answered card A back to plain handwritten note cleanly!
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    expect(panel.querySelector('[data-glyph-variant="note-ai"]')).toBeTruthy();
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: "删除回答" }));

    await waitFor(() => {
      expect(cardA.getAttribute("data-has-ai-answer")).toBe("false");
      expect(panel.querySelector('[data-glyph-variant="note"]')).toBeTruthy();
    });

    // 11a. LeftGroupSidebar renders unified ○ / ◉ / ■ glyphs
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    const leftSidebar = document.querySelector<HTMLElement>(
      '[data-left-sidebar="true"]',
    ) as HTMLElement;
    expect(leftSidebar.querySelector('[data-glyph-variant="note"]')).toBeTruthy();
    expect(leftSidebar.querySelector('[data-glyph-variant="note-ai"]')).toBeTruthy();
    expect(leftSidebar.querySelector('[data-glyph-variant="timeline_task"]')).toBeTruthy();

    // 11b. Far-LOD Canvas2DRenderer draws hollow ring ○ for plain note and ring+dot ◉ for AI note
    const dotArcs: Array<{ r: number }> = [];
    const fillStylesUsed: string[] = [];
    const strokeStylesUsed: string[] = [];
    const fakeCtx = {
      setTransform: vi.fn(),
      clearRect: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      closePath: vi.fn(),
      quadraticCurveTo: vi.fn(),
      roundRect: vi.fn(),
      arc: vi.fn((_x: number, _y: number, r: number) => {
        if (r >= 1.2) {
          dotArcs.push({ r });
        }
      }),
      stroke: vi.fn(() => {
        strokeStylesUsed.push(String(fakeCtx.strokeStyle));
      }),
      fill: vi.fn(() => {
        fillStylesUsed.push(String(fakeCtx.fillStyle));
      }),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      setLineDash: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      globalAlpha: 1,
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;

    const fakeCanvas = {
      getContext: vi.fn(() => fakeCtx),
      width: 1280,
      height: 800,
      style: {},
    } as unknown as HTMLCanvasElement;
    const renderer = new Canvas2DRenderer(fakeCanvas, resolveTheme("star"));
    renderer.resize(1280, 800, 1);
    const plainNode = createNoteNode({ id: "lod-plain", workspaceId: "ws-lod", x: 100, y: 100 });
    const aiNode = createAiBranchNode({
      id: "lod-ai",
      workspaceId: "ws-lod",
      x: 500,
      y: 100,
      prompt: "问",
      content: "答",
      aiMeta: { providerId: "p", model: "m", status: "completed", timestampLabel: "10:00" },
    });
    expect(hasAiAnswer(plainNode)).toBe(false);
    expect(hasAiAnswer(aiNode)).toBe(true);
    renderer.renderWorkspace({
      nowSec: 1,
      nowMs: 1000,
      camera: createCamera(0, 0, 0.2), // zoom 0.2 -> Far-LOD!
      lod: computeLodMetrics(0.2),
      workspaceLod: "far",
      nodes: [
        {
          node: plainNode,
          width: 180,
          height: 36,
          tier: "leaf",
          offsetX: 0,
          offsetY: 0,
          textLength: 10,
          streaming: false,
        },
        {
          node: aiNode,
          width: 220,
          height: 40,
          tier: "root",
          offsetX: 0,
          offsetY: 0,
          textLength: 10,
          streaming: false,
        },
      ],
      edges: [],
      routedEdges: [],
      hoveredEdgeId: null,
      selectedEdgeId: null,
      highlightedEdgeTargetId: null,
      highlightedGroupMemberIds: null,
      bornAtMsByEdgeId: new Map(),
      fadingEdges: [],
      rubberBand: null,
      reducedMotion: false,
    });
    // v0.8-M2 Far-LOD: dot-and-line network (solid dot for root/branch + hollow ring for leaf via rounded rect)
    expect(fillStylesUsed.length).toBeGreaterThanOrEqual(2);
    expect(strokeStylesUsed.length).toBeGreaterThanOrEqual(1);
    expect(dotArcs.length).toBe(0);
    // Starfield Dark pure B&W verification: zero colored pixels!
    for (const style of [...fillStylesUsed, ...strokeStylesUsed]) {
      expect(style).not.toMatch(/hsl|oklch/i);
    }

    // 11c. SearchBar shows unified glyphs & "回答：" prefix when matching AI answer body
    cleanup();
    const ws = createWorkspace({ id: "ws-s", title: "检索测试" });
    const searchAiNode = createNoteNode({
      id: "n-search-ai",
      workspaceId: ws.id,
      title: "注意力模型",
      prompt: "什么是注意力的神经机制？",
      content: "这里是独特的神经可塑性匹配片段。",
      aiMeta: { providerId: "p", model: "claude", status: "completed", timestampLabel: "12:00" },
    });
    render(
      <SearchBar
        workspaces={[ws]}
        nodes={[searchAiNode]}
        mode="workspace"
        activeWorkspaceId={ws.id}
        onSelectHit={vi.fn()}
      />,
    );
    const searchInput = screen.getByRole("searchbox", { name: "搜索画布与卡片" });
    fireEvent.focus(searchInput);
    fireEvent.change(searchInput, { target: { value: "神经可塑性" } });
    expect(document.querySelector('[data-search-answer-prefix="true"]')?.textContent).toBe(
      "回答：",
    );
    expect(document.querySelector('[data-glyph-variant="note-ai"]')).toBeTruthy();

    // 11d. Markdown export order: User content -> > 要点 -> ### AI 回答
    const exportNode = createNoteNode({
      id: "n-exp",
      workspaceId: ws.id,
      title: "统一导出卡片",
      prompt: "统一导出卡片\n这是用户的原始补充段落。",
      content: "这是 AI 完整回答正文。",
      aiMeta: {
        providerId: "p",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "12:00",
        keyPoints: ["核心要点一", "核心要点二"],
        keyPointsSource: "stream",
      },
    });
    const md = exportWorkspaceToMarkdown(
      ws,
      [exportNode],
      [
        createCanvasEdge({
          id: "e-noop",
          workspaceId: ws.id,
          sourceNodeId: "x",
          targetNodeId: "y",
          kind: "cross_link",
        }),
      ],
    );
    const userIdx = md.indexOf("这是用户的原始补充段落。");
    const pointsIdx = md.indexOf("> 要点\n> - 核心要点一\n> - 核心要点二");
    const answerIdx = md.indexOf("### AI 回答\n\n这是 AI 完整回答正文。");
    expect(userIdx).toBeGreaterThan(-1);
    expect(pointsIdx).toBeGreaterThan(userIdx);
    expect(answerIdx).toBeGreaterThan(pointsIdx);
  });
});
