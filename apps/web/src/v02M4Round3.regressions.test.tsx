import { createWorkspace } from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { createDemoDataset } from "./data/demoDataset.js";
import {
  seedDemoDatasetIntoStorage,
  workspaceToSyncInput,
} from "./persistence/spatialPersistence.js";
import { openCardInSidebar } from "./test/panelHelpers.js";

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

class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (value: T | PromiseLike<T>) => void;
  reject!: (reason?: unknown) => void;

  constructor() {
    this.promise = new Promise<T>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

async function seedOpenAiProfile(storage: MemoryStorage, id = "prof-r3") {
  await storage.putEntity(
    "provider_profiles",
    {
      id,
      name: "Round3 OpenAI",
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
  await storage.setLocalSecret(id, "sk-round3-secret");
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

function getDocCardScreenRect(cardEl: HTMLElement): {
  left: number;
  top: number;
  width: number;
  height: number;
} {
  const atlasWorld = document.querySelector(".atlas-world") as HTMLElement;
  const cam = parseWorldTransform(atlasWorld);
  const wx = Number.parseFloat(cardEl.style.left || "0");
  const wy = Number.parseFloat(cardEl.style.top || "0");
  const w = 236;
  const h = 152;
  return {
    left: cam.x + wx * cam.zoom,
    top: cam.y + wy * cam.zoom,
    width: w * cam.zoom,
    height: h * cam.zoom,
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

describe("PR #14 Round 3 Regressions: 3 Surgical P1 + Lightweight P2", () => {
  it("[P1-1] persists parent->child branch edge into IDB and D1 Outbox when converting immediately after spawn before async spawn persist runs", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r3-p11" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-r3-p11");

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/chat/completions")) {
        const sse = createControlledSseStream();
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

    await waitFor(() => {
      expect(document.querySelector("[data-active-model]")?.getAttribute("data-active-model")).toBe(
        "gpt-4o-mini",
      );
      expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
    });

    // Gate initial storage writes so we can deterministically convert the newly spawned branch
    // BEFORE `spawnAiBranches`'s `enqueuePersist` callback has written the node/edge to storage!
    const spawnGate = new Deferred<void>();
    let gatedOnce = false;
    const origPutEntity = storage.putEntity.bind(storage);
    const putSpy = vi.spyOn(storage, "putEntity").mockImplementation((async (
      entity,
      input,
      options,
    ) => {
      if (!gatedOnce && entity === "nodes" && input.id.startsWith("note_")) {
        gatedOnce = true;
        await spawnGate.promise;
      }
      return origPutEntity(entity, input, options);
    }) as typeof storage.putEntity);

    // Spawn a child AI follow-up card from parent A via UnifiedRightPanel bottom composer (creates structural branch edge A -> child)
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    const followUpInput = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    fireEvent.change(followUpInput, { target: { value: "立即转换分支保留连线测试" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    const childCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id^="note_"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const childNodeId = childCard.getAttribute("data-node-id") as string;

    // Immediately convert child note to Table while spawn persist is still pending
    // (this bumps `streamGenerationByNodeIdRef` for `childNodeId`!).
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: /表格/ }));

    // Release the spawn gate and let the persistence queue drain
    spawnGate.resolve();
    putSpy.mockRestore();

    await waitFor(async () => {
      const storedNode = await storage.getEntity("nodes", childNodeId);
      expect(storedNode?.kind).toBe("table");

      const workspaceEdges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      const branchEdge = workspaceEdges.find(
        (e) =>
          e.deleted_at === null &&
          e.source_node_id === "A" &&
          e.target_node_id === childNodeId &&
          e.kind === "branch",
      );
      expect(branchEdge).toBeTruthy();

      const outbox = await storage.listOutbox();
      const edgeOutbox = outbox.find(
        (o) =>
          o.entity === "edges" &&
          (o.record as { source_node_id?: string; target_node_id?: string }).source_node_id ===
            "A" &&
          (o.record as { target_node_id?: string }).target_node_id === childNodeId,
      );
      expect(edgeOutbox).toBeTruthy();
    });
  });

  it("[P1-1 fallback] flushDeferredBranchEdgesInStorage creates and enqueues edge even when latestEdge === null in IDB", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r3-p11-null" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-r3-p11-null");

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/chat/completions")) {
        const sse = createControlledSseStream();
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

    await waitFor(() => {
      expect(document.querySelector("[data-active-model]")?.getAttribute("data-active-model")).toBe(
        "gpt-4o-mini",
      );
      expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
    });

    // Simulate the edge never having been written to IDB before flush runs (skip initial skipOutbox edge write)
    const origPutEntity = storage.putEntity.bind(storage);
    vi.spyOn(storage, "putEntity").mockImplementation((async (entity, input, options) => {
      if (entity === "edges" && options?.skipOutbox === true) {
        return {
          ...input,
          seq: 0,
          rev: 1,
          updated_at: Date.now(),
        };
      }
      return origPutEntity(entity, input, options);
    }) as typeof storage.putEntity);

    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    fireEvent.change(screen.getByLabelText("追问输入框"), { target: { value: "兜底写入测试" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    const childCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id^="note_"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const childNodeId = childCard.getAttribute("data-node-id") as string;

    // Convert to Table -> triggers flushDeferredBranchEdgesInStorage when latestEdge === null!
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: /表格/ }));

    await waitFor(async () => {
      const outbox = await storage.listOutbox();
      const edgeOutbox = outbox.find(
        (o) =>
          o.entity === "edges" &&
          (o.record as { source_node_id?: string }).source_node_id === "A" &&
          (o.record as { target_node_id?: string }).target_node_id === childNodeId,
      );
      expect(edgeOutbox).toBeTruthy();
    });
  });

  it("[P1-2] flushes deferred branch edges to D1 Outbox on convert -> immediate Cmd+Z undo", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r3-p12" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-r3-p12");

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

    // Spawn a child AI follow-up card and wait for stream to start (node & branch edge exist at seq=0, not in outbox)
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    fireEvent.change(screen.getByLabelText("追问输入框"), {
      target: { value: "撤销转换冲洗连线" },
    });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });
    act(() => {
      activeSse?.pushData({ choices: [{ delta: { content: "局部响应" } }] });
    });

    const streamingCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-node-kind="note"][data-ai-status="streaming"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const childNodeId = streamingCard.getAttribute("data-node-id") as string;

    // Confirm branch edge is currently deferred (NOT in outbox yet)
    const outboxBefore = await storage.listOutbox();
    expect(
      outboxBefore.some(
        (o) =>
          o.entity === "edges" &&
          (o.record as { target_node_id?: string }).target_node_id === childNodeId,
      ),
    ).toBe(false);

    // Switch UnifiedRightPanel to Settings tab, convert to Table, and IMMEDIATELY trigger convert undo!
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: /表格/ }));
    const undoBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-undo-type="convert"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(undoBtn);

    await waitFor(async () => {
      const restored = await storage.getEntity("nodes", childNodeId);
      expect(restored?.kind).toBe("note");

      const outbox = await storage.listOutbox();
      const nodeEntry = outbox.find((o) => o.entity === "nodes" && o.id === childNodeId);
      const edgeEntry = outbox.find(
        (o) =>
          o.entity === "edges" &&
          (o.record as { source_node_id?: string }).source_node_id === "A" &&
          (o.record as { target_node_id?: string }).target_node_id === childNodeId,
      );
      expect(nodeEntry).toBeTruthy();
      expect(edgeEntry).toBeTruthy();
    });
  });

  it("[P1-3 & P2-1] preserves exact Atlas camera X without ±144px drift after pinch-dive -> pin toggle -> returnToAtlasImmediately and exitWorkspace (including pin toggle during exiting)", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r3-p13" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    // Seed an extra custom workspace that disappears on Reset Demo Dataset to exercise `returnToAtlasImmediately()`!
    const customWs = createWorkspace({
      id: "ws-custom-r3",
      title: "自定义潜入测试画布",
      summary: "测试立即返回总图谱相机补偿",
      x: 180,
      y: 120,
    });
    await storage.putEntity("workspaces", workspaceToSyncInput(customWs), { skipOutbox: true });

    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const atlasLayer = await waitFor(
      () => document.querySelector<HTMLElement>(".atlas-layer") as HTMLElement,
    );
    const atlasWorld = document.querySelector<HTMLElement>(".atlas-world") as HTMLElement;
    await waitFor(() => {
      expect(atlasWorld.style.transform).toContain("translate(");
      expect(document.querySelector('[data-workspace-id="ws-custom-r3"]')).toBeTruthy();
    });

    // 1. Pinch-zoom on empty canvas first to reach exact `diveStart` cap (1.8) without setting `preDiveCamera`,
    //    so we know the EXACT `preDiveCamera.x` that DiveController will capture when crossing 1.8 over ws-custom-r3!
    const customCard = document.querySelector<HTMLElement>(
      '[data-workspace-id="ws-custom-r3"]',
    ) as HTMLElement;
    for (let i = 0; i < 20; i += 1) {
      fireEvent.wheel(atlasLayer, {
        ctrlKey: true,
        deltaY: -40,
        clientX: 10,
        clientY: 10,
      });
    }
    await waitFor(() => {
      expect(parseWorldTransform(atlasWorld).zoom).toBeCloseTo(1.8, 2);
    });
    const camRightBeforeStretch = parseWorldTransform(atlasWorld);
    expect(camRightBeforeStretch.zoom).toBeLessThanOrEqual(1.801);
    const expectedPreDiveX = camRightBeforeStretch.x;

    // Cross 1.8 -> 2.4 over ws-custom-r3 to commit dive (records preDiveCamera.x === expectedPreDiveX!)
    const rectStretch = getDocCardScreenRect(customCard);
    const stretchCx = rectStretch.left + rectStretch.width / 2;
    const stretchCy = rectStretch.top + rectStretch.height / 2;
    for (let i = 0; i < 16; i += 1) {
      fireEvent.wheel(atlasLayer, {
        ctrlKey: true,
        deltaY: -45,
        clientX: stretchCx,
        clientY: stretchCy,
      });
    }

    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
      },
      { timeout: 2500 },
    );

    // 2. Inside ws-custom-r3, open & pin the left sidebar (flips pin state from unpinned -> pinned!)
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    fireEvent.click(screen.getByRole("button", { name: "固定侧边栏" }));

    // 3. Trigger Reset Demo Dataset -> removes ws-custom-r3 -> calls `returnToAtlasImmediately()`!
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    fireEvent.click(screen.getByRole("tab", { name: "数据" }));
    fireEvent.click(screen.getByRole("button", { name: "重置演示知识网络" }));
    fireEvent.click(screen.getByRole("button", { name: "确认重置演示数据" }));

    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });
    // Close settings modal
    fireEvent.keyDown(window, { key: "Escape" });

    // `applyReturnCameraCap` MUST run BEFORE `+144px` compensation so Atlas camera X is
    // `expectedPreDiveX + 144` (NOT overwritten back to `expectedPreDiveX`!), and unpinning
    // returns to exact `expectedPreDiveX` with ZERO permanent ±144px drift!
    await waitFor(() => {
      expect(parseWorldTransform(atlasWorld).x).toBeCloseTo(expectedPreDiveX + 144, 0);
    });
    fireEvent.click(screen.getByRole("button", { name: "取消固定侧边栏" }));
    await waitFor(() => {
      expect(parseWorldTransform(atlasWorld).x).toBeCloseTo(expectedPreDiveX, 0);
    });

    // 4. Now pinch-dive into ws-hub-0 (unpinned), toggle pin INSIDE workspace, then click Atlas (`exitWorkspace`)
    const ws0Card = document.querySelector<HTMLElement>(
      '[data-workspace-id="ws-hub-0"]',
    ) as HTMLElement;
    const rect0 = getDocCardScreenRect(ws0Card);
    const cx2 = rect0.left + rect0.width / 2;
    const cy2 = rect0.top + rect0.height / 2;
    for (let i = 0; i < 18; i += 1) {
      fireEvent.wheel(atlasLayer, { ctrlKey: true, deltaY: -45, clientX: cx2, clientY: cy2 });
    }
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
      },
      { timeout: 2500 },
    );

    // Pin sidebar inside workspace
    fireEvent.click(screen.getByRole("button", { name: "固定侧边栏" }));

    // Click Atlas -> enters "exiting" mode; immediately unpin DURING "exiting" (P2-1!)
    // so applyLeftPinCameraShift classifies "exiting" as "atlas" and shifts Atlas camera by -144px!
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    const pinnedDuringExitX = parseWorldTransform(atlasWorld).x;
    fireEvent.click(screen.getByRole("button", { name: "取消固定侧边栏" }));

    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
        expect(parseWorldTransform(atlasWorld).x).toBeCloseTo(pinnedDuringExitX - 144, 0);
      },
      { timeout: 2500 },
    );
  });

  it("[P2-2] double-clicking an Atlas doc-card while floating left sidebar is open does not dismiss the floating sidebar via handleAtlasLayerDoubleClick", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r3-p22" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    const ws0Card = await waitFor(
      () => document.querySelector<HTMLElement>('[data-workspace-id="ws-hub-0"]') as HTMLElement,
    );

    // Open floating (unpinned) left sidebar on Atlas
    fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
    const sidebar = document.querySelector<HTMLElement>(
      "[data-left-sidebar='true']",
    ) as HTMLElement;
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("true");
    expect(sidebar.getAttribute("data-left-sidebar-pinned")).toBe("false");

    // Double-click directly on a .doc-card: early return MUST trigger BEFORE floating sidebar dismissal!
    fireEvent.doubleClick(ws0Card);
    expect(sidebar.getAttribute("data-left-sidebar-open")).toBe("true");
  });

  it("[P2-5] dragging or arrow-key nudging an actively streaming card saves coordinates locally with skipOutbox: true so transient streaming state never leaks to D1 Outbox", async () => {
    const storage = new MemoryStorage({ clientId: "pr14-r3-p25" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await seedOpenAiProfile(storage, "prof-r3-p25");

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

    // Spawn a real-stream AI follow-up card and push one chunk so it is actively streaming
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    fireEvent.change(screen.getByLabelText("追问输入框"), { target: { value: "流式拖拽测试" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    await waitFor(() => {
      expect(activeSse).not.toBeNull();
    });
    act(() => {
      activeSse?.pushData({ choices: [{ delta: { content: "正在流式输出..." } }] });
    });

    const streamingCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-node-kind="note"][data-ai-status="streaming"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const streamingNodeId = streamingCard.getAttribute("data-node-id") as string;
    const beforeRec = await storage.getEntity("nodes", streamingNodeId);
    const initialX = beforeRec?.x ?? 0;

    // Close UnifiedRightPanel (and collapse any expanded card) so ArrowRight nudges the selected streaming card
    for (let i = 0; i < 2 && document.querySelector('[data-unified-panel="true"]'); i += 1) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    // 1. Select the streaming card and nudge it via ArrowRight
    fireEvent.pointerDown(streamingCard, { button: 0, clientX: 200, clientY: 200, pointerId: 1 });
    fireEvent.pointerUp(streamingCard, { button: 0, clientX: 200, clientY: 200, pointerId: 1 });
    for (let i = 0; i < 2 && document.querySelector('[data-unified-panel="true"]'); i += 1) {
      fireEvent.keyDown(window, { key: "Escape" });
    }
    fireEvent.keyDown(window, { key: "ArrowRight" });

    // 2. Drag the streaming card by header
    const header = streamingCard.querySelector<HTMLElement>(".card__head") ?? streamingCard;
    fireEvent.pointerDown(header, { button: 0, clientX: 200, clientY: 200, pointerId: 2 });
    fireEvent.pointerMove(window, { button: 0, clientX: 260, clientY: 240, pointerId: 2 });
    fireEvent.pointerUp(window, { button: 0, clientX: 260, clientY: 240, pointerId: 2 });

    await waitFor(async () => {
      const movedRec = await storage.getEntity("nodes", streamingNodeId);
      expect(movedRec?.x).not.toBe(initialX);
    });

    // D1 Outbox MUST still contain ZERO transient streaming entries for this node!
    const outbox = await storage.listOutbox();
    expect(outbox.some((o) => o.entity === "nodes" && o.id === streamingNodeId)).toBe(false);
  });
});
