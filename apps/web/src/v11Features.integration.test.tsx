import {
  BRAINSTORM_CHAT_MARKER,
  BRAINSTORM_END_OPS_MARKER,
  BRAINSTORM_OPS_MARKER,
  type CanvasEdge,
  type CanvasNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createWorkspace,
  estimateNodeSize,
  layoutRectsCollide,
  type ModelAdapter,
  type StreamChunk,
} from "@adhd-brainstorm/shared";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { createDemoDataset } from "./data/demoDataset.js";
import { useCloudAndModelRuntime } from "./hooks/useCloudAndModelRuntime.js";
import {
  loadCollapsedBranchesForWorkspace,
  saveCollapsedBranchesForWorkspace,
} from "./persistence/collapsedBranches.js";
import {
  canvasEdgeToSyncInput,
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
  workspaceToSyncInput,
} from "./persistence/spatialPersistence.js";
import {
  readViewportMemory,
  VIEWPORT_MEMORY_VERSION,
  writeViewportMemory,
} from "./persistence/viewportMemory.js";
import type { BrainstormController } from "./stream/brainstormController.js";
import { expandCardOnCanvas, openCardInSidebar } from "./test/panelHelpers.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

function parseWorldTransform(worldEl: HTMLElement): { x: number; y: number; zoom: number } {
  const m = worldEl.style.transform.match(
    /translate\(([-\d.]+)px,\s*([-\d.]+)px\)\s*scale\(([-\d.]+)\)/,
  );
  return {
    x: Number(m?.[1] ?? Number.NaN),
    y: Number(m?.[2] ?? Number.NaN),
    zoom: Number(m?.[3] ?? Number.NaN),
  };
}

function getCardEl(nodeId: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`);
  if (!el) {
    throw new Error(`Node element not found: ${nodeId}`);
  }
  return el;
}

function readNodePosition(nodeId: string): { x: number; y: number } {
  const el = getCardEl(nodeId);
  return {
    x: Number.parseFloat(el.style.left || "0"),
    y: Number.parseFloat(el.style.top || "0"),
  };
}

function installDesktopViewport(width = 1440, height = 900) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: height,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

async function seedCustomTreeWorkspace(
  storage: MemoryStorage,
  workspaceId: string,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): Promise<void> {
  const ws = createWorkspace({
    id: workspaceId,
    title: "v1.1 集成测试画布",
    summary: "验证视口记忆、子树折叠与双侧排版",
    hub: true,
    cardCount: nodes.length,
    x: 0,
    y: 0,
  });
  await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
  for (const node of nodes) {
    await storage.putEntity("nodes", canvasNodeToSyncInput(node), { skipOutbox: true });
  }
  for (const edge of edges) {
    await storage.putEntity("edges", canvasEdgeToSyncInput(edge), { skipOutbox: true });
  }
}

function createScriptedBrainstormAdapter(chunks: readonly string[]): ModelAdapter {
  return {
    kind: "openai_compat",
    requiresDesktop: false,
    async *stream(): AsyncIterable<StreamChunk> {
      for (const text of chunks) {
        yield { type: "delta", text };
      }
      yield { type: "done", finishReason: "stop" };
    },
  };
}

function buildNestedTreeFixture(wsId: string): {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
} {
  const root = createNoteNode({
    id: "n-root",
    workspaceId: wsId,
    isRoot: true,
    x: 0,
    y: 0,
    title: "播客第一季筹备",
    content: "主主题说明",
    createdAt: 1000,
  });
  const branchA = createNoteNode({
    id: "n-branch-a",
    workspaceId: wsId,
    parentId: "n-root",
    x: 280,
    y: -120,
    title: "节目定位",
    content: "定位细节",
    createdAt: 1010,
  });
  const childA1 = createNoteNode({
    id: "n-a1",
    workspaceId: wsId,
    parentId: "n-branch-a",
    x: 520,
    y: -140,
    title: "目标听众",
    content: "核心人群分析",
    createdAt: 1020,
  });
  const grandA1a = createNoteNode({
    id: "n-a1a",
    workspaceId: wsId,
    parentId: "n-a1",
    x: 760,
    y: -140,
    title: "高敏感职场人",
    content: "深度画像内容",
    createdAt: 1030,
  });
  const childA2 = createNoteNode({
    id: "n-a2",
    workspaceId: wsId,
    parentId: "n-branch-a",
    x: 520,
    y: -70,
    title: "差异化主张",
    content: "不追热点",
    createdAt: 1040,
  });
  const branchB = createNoteNode({
    id: "n-branch-b",
    workspaceId: wsId,
    parentId: "n-root",
    x: 280,
    y: 80,
    title: "选题池",
    content: "首季十期选题",
    createdAt: 1050,
  });
  const childB1 = createNoteNode({
    id: "n-b1",
    workspaceId: wsId,
    parentId: "n-branch-b",
    x: 520,
    y: 80,
    title: "拖延的真相",
    content: "行动阻力拆解",
    createdAt: 1060,
  });

  const nodes = [root, branchA, childA1, grandA1a, childA2, branchB, childB1];
  const edges = [
    createCanvasEdge({
      id: "e-root-a",
      workspaceId: wsId,
      sourceNodeId: "n-root",
      targetNodeId: "n-branch-a",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-a-a1",
      workspaceId: wsId,
      sourceNodeId: "n-branch-a",
      targetNodeId: "n-a1",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-a1-a1a",
      workspaceId: wsId,
      sourceNodeId: "n-a1",
      targetNodeId: "n-a1a",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-a-a2",
      workspaceId: wsId,
      sourceNodeId: "n-branch-a",
      targetNodeId: "n-a2",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-root-b",
      workspaceId: wsId,
      sourceNodeId: "n-root",
      targetNodeId: "n-branch-b",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-b-b1",
      workspaceId: wsId,
      sourceNodeId: "n-branch-b",
      targetNodeId: "n-b1",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-cross-a1a-b1",
      workspaceId: wsId,
      sourceNodeId: "n-a1a",
      targetNodeId: "n-b1",
      kind: "cross_link",
      label: "呼应",
    }),
  ];

  return { nodes, edges };
}

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.localStorage.clear();
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "paper";
  installDesktopViewport(1440, 900);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("ADHD-Brainstorm v1.1 Stage 2 End-to-End Integration Suite", () => {
  describe("1. Viewport Memory & Zero-Flicker Cold-Start Restore", () => {
    it("restores last workspace and exact { tx, ty, zoom } on remount without initialWorkspaceId, while clearing expanded/editing states", async () => {
      const storage = new MemoryStorage({ clientId: "v11-viewport-restore" });
      await seedDemoDatasetIntoStorage(storage, createDemoDataset());

      const firstMount = render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

      // Start on Atlas, click into ws-hub-0
      const hubCard = await screen.findByRole("treeitem", { name: "注意力与 ADHD" });
      fireEvent.click(hubCard);
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
        expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
          "workspace",
        );
      });

      // Pan & zoom inside workspace so camera diverges from default initial framing
      const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
      fireEvent.pointerDown(wsLayer, {
        button: 0,
        clientX: 400,
        clientY: 300,
        pointerType: "mouse",
      });
      fireEvent.pointerMove(wsLayer, {
        button: 0,
        clientX: 525,
        clientY: 385,
        pointerType: "mouse",
      });
      fireEvent.pointerUp(wsLayer, {
        button: 0,
        clientX: 525,
        clientY: 385,
        pointerType: "mouse",
      });
      fireEvent.wheel(wsLayer, {
        deltaY: -120,
        ctrlKey: true,
        clientX: 600,
        clientY: 400,
      });

      // Also expand a floating detail card before refresh to verify transient overlays do NOT restore
      expandCardOnCanvas(getCardEl("A"));
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="A"]')?.getAttribute("data-expanded")).toBe(
          "true",
        );
      });

      // Trigger pagehide to force immediate synchronous flush of debounced camera snapshot
      window.dispatchEvent(new Event("pagehide"));

      const persistedBeforeRefresh = readViewportMemory();
      expect(persistedBeforeRefresh).not.toBeNull();
      expect(persistedBeforeRefresh?.mode).toBe("workspace");
      expect(persistedBeforeRefresh?.activeWorkspaceId).toBe("ws-hub-0");
      const savedCam = persistedBeforeRefresh?.workspaceCameras["ws-hub-0"];
      expect(savedCam).toBeTruthy();

      firstMount.unmount();

      // Cold-start remount WITHOUT initialWorkspaceId -> must land directly in ws-hub-0 with exact camera
      render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
          "workspace",
        );
        expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
      });

      const wsWorld = document.querySelector<HTMLElement>(
        ".workspace-layer .world-container",
      ) as HTMLElement;
      const restoredTransform = parseWorldTransform(wsWorld);
      expect(restoredTransform.x).toBeCloseTo(savedCam?.tx ?? 0, 1);
      expect(restoredTransform.y).toBeCloseTo(savedCam?.ty ?? 0, 1);
      expect(restoredTransform.zoom).toBeCloseTo(savedCam?.zoom ?? 1, 2);

      // Transient floating detail card and inline edit state MUST remain closed after refresh
      expect(document.querySelector('[data-node-id="A"]')?.getAttribute("data-expanded")).toBe(
        "false",
      );
      expect(document.querySelector('[data-node-id="A"]')?.getAttribute("data-editing")).toBe(
        "false",
      );
    }, 15_000);

    it("safely degrades to Atlas and shows monochrome toast when remembered workspace no longer exists", async () => {
      const storage = new MemoryStorage({ clientId: "v11-viewport-deleted-ws" });
      await seedDemoDatasetIntoStorage(storage, createDemoDataset());

      writeViewportMemory({
        version: VIEWPORT_MEMORY_VERSION,
        mode: "workspace",
        activeWorkspaceId: "ws-deleted-ghost",
        atlasCamera: { tx: 610, ty: 410, zoom: 0.92, updatedAt: Date.now() },
        workspaceCameras: {
          "ws-deleted-ghost": { tx: 300, ty: 220, zoom: 0.85, updatedAt: Date.now() },
        },
      });

      render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
          "atlas",
        );
        expect(screen.getByText("上次打开的画布已不存在")).toBeTruthy();
      });

      // Stale activeWorkspaceId must be cleaned out of persisted memory
      const cleaned = readViewportMemory();
      expect(cleaned?.mode).toBe("atlas");
      expect(cleaned?.activeWorkspaceId).toBeNull();
      expect(cleaned?.workspaceCameras["ws-deleted-ghost"]).toBeUndefined();
    }, 15_000);
  });

  describe("2. Subtree Collapse/Expand Full Pipeline, Nested Memory, Focus Safety & 4 Auto-Expand Guards", () => {
    it("toggles subtree via outward toggle without expanding detail card, preserves nested collapse memory, and safely converges selection/panel/expanded focus", async () => {
      const wsId = "ws-v11-collapse";
      const storage = new MemoryStorage({ clientId: "v11-collapse-basic" });
      const { nodes, edges } = buildNestedTreeFixture(wsId);
      await seedCustomTreeWorkspace(storage, wsId, nodes, edges);

      render(<App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a2"]')).toBeTruthy();
      });

      // 1. Collapse inner branch n-a1 -> hides n-a1a and shows +1 capsule without floating detail card
      const toggleA1 = document.querySelector<HTMLButtonElement>(
        '[data-subtree-toggle="true"][data-subtree-node-id="n-a1"]',
      ) as HTMLButtonElement;
      expect(toggleA1).toBeTruthy();
      expect(toggleA1.getAttribute("data-subtree-collapsed")).toBe("false");

      fireEvent.click(toggleA1);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeNull();
        const badge = document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-a1"]',
        );
        expect(badge?.getAttribute("data-subtree-collapsed")).toBe("true");
        expect(badge?.textContent).toBe("+1");
      });
      // Clicking toggle must NEVER float the detail card
      expect(document.querySelector('[data-node-id="n-a1"]')?.getAttribute("data-expanded")).toBe(
        "false",
      );

      // 2. Focus/expand/open-in-sidebar on child n-a2, then collapse parent n-branch-a -> focus must converge to n-branch-a
      openCardInSidebar(getCardEl("n-a2"));
      expandCardOnCanvas(getCardEl("n-a2"));
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a2"]')?.getAttribute("data-expanded")).toBe(
          "true",
        );
        expect(
          document.querySelector('[data-unified-panel="true"]')?.getAttribute("data-panel-node-id"),
        ).toBe("n-a2");
      });

      const toggleBranchA = document.querySelector<HTMLButtonElement>(
        '[data-subtree-toggle="true"][data-subtree-node-id="n-branch-a"]',
      ) as HTMLButtonElement;
      fireEvent.click(toggleBranchA);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
        expect(document.querySelector('[data-node-id="n-a2"]')).toBeNull();
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeNull();
        // Total hidden descendants under n-branch-a = n-a1 + n-a1a + n-a2 = 3
        const badgeA = document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-branch-a"]',
        );
        expect(badgeA?.getAttribute("data-subtree-collapsed")).toBe("true");
        expect(badgeA?.textContent).toBe("+3");
      });

      // Selection & right card panel safely fell back to n-branch-a; no hidden card remains expanded
      expect(
        document.querySelector('[data-node-id="n-branch-a"]')?.classList.contains("is-selected"),
      ).toBe(true);
      expect(
        document.querySelector('[data-unified-panel="true"]')?.getAttribute("data-panel-node-id"),
      ).toBe("n-branch-a");

      // 3. Re-expand n-branch-a -> n-a1 & n-a2 reappear, while nested n-a1 REMAINS collapsed (+1) and n-a1a stays hidden!
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-branch-a"]',
        ) as HTMLButtonElement,
      );

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a2"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeNull();
        const nestedBadge = document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-a1"]',
        );
        expect(nestedBadge?.getAttribute("data-subtree-collapsed")).toBe("true");
        expect(nestedBadge?.textContent).toBe("+1");
      });
    }, 15_000);

    it("supports floating detail card first-position collapse button and '.' shortcut while ignoring '.' inside text inputs", async () => {
      const wsId = "ws-v11-shortcut";
      const storage = new MemoryStorage({ clientId: "v11-collapse-shortcut" });
      const { nodes, edges } = buildNestedTreeFixture(wsId);
      await seedCustomTreeWorkspace(storage, wsId, nodes, edges);

      render(<App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
      });

      // Expand floating detail card on n-branch-a -> first action button toggles branch collapse
      expandCardOnCanvas(getCardEl("n-branch-a"));
      const expandedActionBtn = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          '[data-expanded-subtree-toggle="n-branch-a"]',
        );
        expect(btn).toBeTruthy();
        expect(btn?.textContent).toContain("收起分支 · 3");
        return btn as HTMLButtonElement;
      });

      fireEvent.click(expandedActionBtn);
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
        expect(
          document.querySelector<HTMLButtonElement>('[data-expanded-subtree-toggle="n-branch-a"]')
            ?.textContent,
        ).toContain("展开分支 · 3");
      });

      // Press '.' shortcut while n-branch-a is selected -> expands branch back
      fireEvent.keyDown(window, { key: "." });
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
      });

      // Open Brainstorm chat input and press '.' inside the textarea -> MUST NOT collapse n-branch-a!
      fireEvent.click(screen.getByRole("button", { name: "对话" }));
      const panel = document.querySelector<HTMLElement>(
        '[data-unified-panel="true"]',
      ) as HTMLElement;
      const chatInput = within(panel).getByLabelText(
        "Brainstorm 对话输入框",
      ) as HTMLTextAreaElement;
      chatInput.focus();
      fireEvent.keyDown(chatInput, { key: "." });

      // Descendants remain visible because '.' was typed inside an editable textarea
      expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
      expect(document.querySelector('[data-node-id="n-a2"]')).toBeTruthy();
    }, 15_000);

    it("auto-expands collapsed ancestors across all 4 guards: SearchBar jump, chat receipt locate, AI op_applied, and manual expand children", async () => {
      const wsId = "ws-v11-guards";
      const storage = new MemoryStorage({ clientId: "v11-auto-expand-guards" });
      const { nodes, edges } = buildNestedTreeFixture(wsId);
      await seedCustomTreeWorkspace(storage, wsId, nodes, edges);

      let controller: BrainstormController | null = null;
      render(
        <App
          initialWorkspaceId={wsId}
          storage={storage}
          fetchImpl={createOfflineFetch()}
          onBrainstormControllerReady={(c) => {
            controller = c;
          }}
        />,
      );

      await waitFor(() => {
        expect(controller).not.toBeNull();
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeTruthy();
      });

      // Guard 1: SearchBar jump to deeply hidden grandchild n-a1a reveals both n-branch-a and n-a1
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-a1"]',
        ) as HTMLButtonElement,
      );
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-branch-a"]',
        ) as HTMLButtonElement,
      );
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeNull();
      });

      fireEvent.keyDown(window, { key: "k", metaKey: true });
      const searchInput = await screen.findByPlaceholderText(/搜索/);
      fireEvent.change(searchInput, { target: { value: "高敏感职场人" } });
      const searchHit = await waitFor(() => {
        const hit = document.querySelector<HTMLElement>('[data-search-hit-id="n-a1a"]');
        expect(hit).toBeTruthy();
        return hit as HTMLElement;
      });
      fireEvent.click(searchHit);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeTruthy();
      });

      // Guard 2 & 3: Brainstorm AI op_applied creates a child under collapsed n-branch-b -> auto-expands n-branch-b,
      // and collapsing n-branch-b again then clicking receipt「定位」auto-expands it back!
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-branch-b"]',
        ) as HTMLButtonElement,
      );
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-b1"]')).toBeNull();
      });

      // Inject deterministic scripted adapter on demo/controller path so no network/secret is needed
      const scriptedOps = [
        [
          BRAINSTORM_OPS_MARKER,
          '{"op":"create_node","tempId":"t1","kind":"note","parentId":"n-branch-b","title":"AI 新增选题","content":"由 AI 在折叠分支下新增"}',
          BRAINSTORM_END_OPS_MARKER,
          BRAINSTORM_CHAT_MARKER,
          "已在「选题池」下补充新选题。",
        ].join("\n"),
      ];
      // Override controller's demoAdapter via a targeted turn so no network/secret is needed
      (controller as unknown as { demoAdapter: ModelAdapter }).demoAdapter =
        createScriptedBrainstormAdapter(scriptedOps);

      fireEvent.click(screen.getByRole("button", { name: "对话" }));
      const panel = document.querySelector<HTMLElement>(
        '[data-unified-panel="true"]',
      ) as HTMLElement;
      const chatInput = within(panel).getByLabelText(
        "Brainstorm 对话输入框",
      ) as HTMLTextAreaElement;
      fireEvent.change(chatInput, { target: { value: "在选题池下新增一个选题" } });
      fireEvent.keyDown(chatInput, { key: "Enter" });

      // Guard 3: AI op_applied automatically expanded n-branch-b so both n-b1 and AI child are visible
      const aiChildId = await waitFor(() => {
        const cards = Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]"));
        const match = cards.find((el) => el.textContent?.includes("AI 新增选题"));
        expect(match).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-b1"]')).toBeTruthy();
        return match?.getAttribute("data-node-id") as string;
      });

      // Collapse n-branch-b again, then click receipt「定位」on the AI child -> Guard 2 auto-expands!
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-branch-b"]',
        ) as HTMLButtonElement,
      );
      await waitFor(() => {
        expect(document.querySelector(`[data-node-id="${aiChildId}"]`)).toBeNull();
      });

      const receiptLocateBtn = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>("[data-receipt-locate]");
        expect(btn).toBeTruthy();
        return btn as HTMLButtonElement;
      });
      fireEvent.click(receiptLocateBtn);

      await waitFor(() => {
        expect(document.querySelector(`[data-node-id="${aiChildId}"]`)).toBeTruthy();
      });

      // Guard 4: Manual 「展开子节点」action on collapsed n-branch-a expands it immediately
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="n-branch-a"]',
        ) as HTMLButtonElement,
      );
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
      });

      expandCardOnCanvas(getCardEl("n-branch-a"));
      const expandChildrenBtn = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          '[data-expand-children-btn="n-branch-a"]',
        );
        expect(btn).toBeTruthy();
        return btn as HTMLButtonElement;
      });
      fireEvent.click(expandChildrenBtn);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
      });
    }, 20_000);
  });

  describe("3. Bottom-Left Organize Quick Pill & Single-Step Undo", () => {
    it("rebalances branches bilaterally with zero overlap on clicking organize pill and reverts cleanly on ⌘Z", async () => {
      const wsId = "ws-v11-organize";
      const storage = new MemoryStorage({ clientId: "v11-organize-undo" });
      const root = createNoteNode({
        id: "org-root",
        workspaceId: wsId,
        isRoot: true,
        x: 0,
        y: 0,
        title: "核心主题",
        content: "",
        createdAt: 1000,
      });
      // Place 4 L1 branches messy & overlapping on the right side
      const branches = ["分支一", "分支二", "分支三", "分支四"].map((title, idx) =>
        createNoteNode({
          id: `org-b-${idx + 1}`,
          workspaceId: wsId,
          parentId: "org-root",
          x: 240 + idx * 5,
          y: idx * 6,
          title,
          content: "",
          createdAt: 1010 + idx * 10,
        }),
      );
      const nodes = [root, ...branches];
      const edges = branches.map((b, idx) =>
        createCanvasEdge({
          id: `org-e-${idx + 1}`,
          workspaceId: wsId,
          sourceNodeId: "org-root",
          targetNodeId: b.id,
          kind: "branch",
        }),
      );
      await seedCustomTreeWorkspace(storage, wsId, nodes, edges);

      render(<App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="org-b-4"]')).toBeTruthy();
      });

      const originalPositions = new Map(nodes.map((n) => [n.id, readNodePosition(n.id)]));

      const organizeBtn = document.querySelector<HTMLButtonElement>(
        '[data-workspace-organize-btn="true"]',
      ) as HTMLButtonElement;
      expect(organizeBtn).toBeTruthy();
      fireEvent.click(organizeBtn);

      // Verify bilateral distribution (branches on BOTH left and right of root) and zero overlap
      await waitFor(() => {
        const rootPos = readNodePosition("org-root");
        const branchXs = branches.map((b) => readNodePosition(b.id).x);
        const leftCount = branchXs.filter((x) => x < rootPos.x).length;
        const rightCount = branchXs.filter((x) => x > rootPos.x).length;
        expect(leftCount).toBeGreaterThanOrEqual(1);
        expect(rightCount).toBeGreaterThanOrEqual(1);
      });

      const organizedRects = nodes.map((n) => {
        const pos = readNodePosition(n.id);
        const size = estimateNodeSize(n, { expanded: false, isRoot: n.isRoot });
        return { id: n.id, x: pos.x, y: pos.y, width: size.width, height: size.height };
      });
      for (let i = 0; i < organizedRects.length; i += 1) {
        for (let j = i + 1; j < organizedRects.length; j += 1) {
          const a = organizedRects[i];
          const b = organizedRects[j];
          if (a && b) {
            expect(layoutRectsCollide(a, b, 0)).toBe(false);
          }
        }
      }

      // Single-step ⌘Z Undo restores every node back to its exact original coordinate
      fireEvent.keyDown(window, { key: "z", metaKey: true });

      await waitFor(() => {
        for (const n of nodes) {
          const orig = originalPositions.get(n.id);
          const cur = readNodePosition(n.id);
          expect(cur.x).toBeCloseTo(orig?.x ?? 0, 1);
          expect(cur.y).toBeCloseTo(orig?.y ?? 0, 1);
        }
      });
    }, 15_000);
  });

  describe("4. Brainstorm Smart Viewport Framing & 8-Second Anti-Hijack Protection", () => {
    it("auto-frames newly generated tree inside safe viewport (deducting right panel width, zoom in [0.65, 1.0]) when idle, and never hijacks camera within 8s of user pan", async () => {
      const wsId = "ws-v11-framing";
      const storage = new MemoryStorage({ clientId: "v11-smart-framing" });
      const root = createNoteNode({
        id: "frame-root",
        workspaceId: wsId,
        isRoot: true,
        x: 0,
        y: 0,
        title: "产品发布会筹备",
        content: "",
        createdAt: 1000,
      });
      await seedCustomTreeWorkspace(storage, wsId, [root], []);

      let controller: BrainstormController | null = null;
      render(
        <App
          initialWorkspaceId={wsId}
          storage={storage}
          fetchImpl={createOfflineFetch()}
          onBrainstormControllerReady={(c) => {
            controller = c;
          }}
        />,
      );

      await waitFor(() => {
        expect(controller).not.toBeNull();
        expect(document.querySelector('[data-node-id="frame-root"]')).toBeTruthy();
      });

      // Open right chat panel (~374px wide on 1440px viewport)
      fireEvent.click(screen.getByRole("button", { name: "对话" }));
      const panel = document.querySelector<HTMLElement>(
        '[data-unified-panel="true"]',
      ) as HTMLElement;
      const chatInput = within(panel).getByLabelText(
        "Brainstorm 对话输入框",
      ) as HTMLTextAreaElement;

      // Turn 1: User has NOT interacted with the canvas -> smart framing MUST auto-center inside safe viewport!
      const turn1Chunks = [
        [
          BRAINSTORM_OPS_MARKER,
          '{"op":"create_node","tempId":"b1","kind":"note","parentId":"frame-root","title":"核心卖点","content":"主打轻快体验"}',
          '{"op":"create_node","tempId":"b2","kind":"note","parentId":"frame-root","title":"媒体邀约","content":"科技媒体清单"}',
          '{"op":"create_node","tempId":"b3","kind":"note","parentId":"frame-root","title":"现场流程","content":"开场与演示环节"}',
          '{"op":"create_node","tempId":"b4","kind":"note","parentId":"frame-root","title":"后续转化","content":"官网预约落地页"}',
          BRAINSTORM_END_OPS_MARKER,
          BRAINSTORM_CHAT_MARKER,
          "已铺开 4 个核心分支并双侧均衡排布。",
        ].join("\n"),
      ];
      (controller as unknown as { demoAdapter: ModelAdapter }).demoAdapter =
        createScriptedBrainstormAdapter(turn1Chunks);

      fireEvent.change(chatInput, { target: { value: "帮我拆解发布会四大模块" } });
      fireEvent.keyDown(chatInput, { key: "Enter" });

      const wsWorld = document.querySelector<HTMLElement>(
        ".workspace-layer .world-container",
      ) as HTMLElement;

      await waitFor(() => {
        expect(document.querySelectorAll("[data-node-id]").length).toBe(5);
        const cam = parseWorldTransform(wsWorld);
        expect(Number.isFinite(cam.zoom)).toBe(true);
        expect(cam.zoom).toBeGreaterThanOrEqual(0.65);
        expect(cam.zoom).toBeLessThanOrEqual(1.0);
        // Safe area centerX on 1440px viewport with right panel (~374px) is strictly left of 720px!
        const rootPos = readNodePosition("frame-root");
        const rootScreenX = cam.x + (rootPos.x + 110) * cam.zoom;
        expect(rootScreenX).toBeLessThan(720);
        expect(rootScreenX).toBeGreaterThan(120);
      });

      // Turn 2: Simulate user panning far away (< 8s protection window) -> camera MUST NOT be hijacked!
      const camBeforePan = parseWorldTransform(wsWorld);
      const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
      fireEvent.pointerDown(wsLayer, {
        button: 0,
        clientX: 400,
        clientY: 300,
        pointerType: "mouse",
      });
      fireEvent.pointerMove(wsLayer, {
        button: 0,
        clientX: 3800,
        clientY: 3200,
        pointerType: "mouse",
      });
      fireEvent.pointerUp(wsLayer, {
        button: 0,
        clientX: 3800,
        clientY: 3200,
        pointerType: "mouse",
      });

      // Deterministically wait for world transform to reflect the pan delta before snapshot
      const camBeforeTurn2 = await waitFor(() => {
        const nextCam = parseWorldTransform(wsWorld);
        expect(Math.abs(nextCam.x - camBeforePan.x)).toBeGreaterThan(2000);
        expect(Math.abs(nextCam.y - camBeforePan.y)).toBeGreaterThan(2000);
        return nextCam;
      });

      const turn2Chunks = [
        [
          BRAINSTORM_OPS_MARKER,
          '{"op":"create_node","tempId":"b5","kind":"note","parentId":"frame-root","title":"应急预案","content":"网络与设备双备份"}',
          BRAINSTORM_END_OPS_MARKER,
          BRAINSTORM_CHAT_MARKER,
          "已补充应急预案分支。",
        ].join("\n"),
      ];
      (controller as unknown as { demoAdapter: ModelAdapter }).demoAdapter =
        createScriptedBrainstormAdapter(turn2Chunks);

      fireEvent.change(chatInput, { target: { value: "补充应急预案" } });
      fireEvent.keyDown(chatInput, { key: "Enter" });

      // Offscreen change pill appears while camera stays strictly un-hijacked!
      const pill = await waitFor(() => {
        const el = document.querySelector<HTMLButtonElement>('[data-offscreen-change-pill="true"]');
        expect(el).toBeTruthy();
        return el as HTMLButtonElement;
      });
      const camAfterTurn2 = parseWorldTransform(wsWorld);
      expect(camAfterTurn2.x).toBeCloseTo(camBeforeTurn2.x, 1);
      expect(camAfterTurn2.y).toBeCloseTo(camBeforeTurn2.y, 1);
      expect(camAfterTurn2.zoom).toBeCloseTo(camBeforeTurn2.zoom, 2);

      // Clicking the offscreen pill smoothly frames the new change and dismisses the pill
      fireEvent.click(pill);
      await waitFor(() => {
        expect(document.querySelector('[data-offscreen-change-pill="true"]')).toBeNull();
        const camAfterClick = parseWorldTransform(wsWorld);
        expect(camAfterClick.zoom).toBeGreaterThanOrEqual(0.65);
        expect(camAfterClick.zoom).toBeLessThanOrEqual(1.0);
        expect(Math.abs(camAfterClick.x - camBeforeTurn2.x)).toBeGreaterThan(200);
      });
    }, 20_000);
  });

  describe("5. Out-of-Bounds Viewport Guard, Bilateral Toggle Sides & Mobile Drawer Collapse", () => {
    it("recovers cleanly via fitAll when a remembered workspace camera puts all visible nodes outside the viewport", async () => {
      const wsId = "ws-v11-oob";
      const storage = new MemoryStorage({ clientId: "v11-oob-guard" });
      const { nodes, edges } = buildNestedTreeFixture(wsId);
      await seedCustomTreeWorkspace(storage, wsId, nodes, edges);

      // Persist an extreme offscreen camera so 0 visible nodes intersect [0..1440] x [0..900]
      writeViewportMemory({
        version: VIEWPORT_MEMORY_VERSION,
        mode: "workspace",
        activeWorkspaceId: wsId,
        atlasCamera: null,
        workspaceCameras: {
          [wsId]: { tx: -50_000, ty: -50_000, zoom: 1, updatedAt: Date.now() },
        },
      });

      render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
          "workspace",
        );
        const wsWorld = document.querySelector<HTMLElement>(
          ".workspace-layer .world-container",
        ) as HTMLElement;
        const cam = parseWorldTransform(wsWorld);
        // Camera must have auto-recovered away from -50,000 so visible nodes project inside [0..1440] x [0..900]
        expect(Number.isFinite(cam.x)).toBe(true);
        expect(Number.isFinite(cam.y)).toBe(true);
        expect(Number.isFinite(cam.zoom)).toBe(true);
        expect(document.querySelector('[data-node-id="n-root"]')).toBeTruthy();
        for (const n of nodes) {
          const pos = readNodePosition(n.id);
          const sz = estimateNodeSize(n, { expanded: false, isRoot: n.isRoot });
          const leftPx = cam.x + pos.x * cam.zoom;
          const topPx = cam.y + pos.y * cam.zoom;
          const rightPx = cam.x + (pos.x + sz.width) * cam.zoom;
          const bottomPx = cam.y + (pos.y + sz.height) * cam.zoom;
          expect(leftPx).toBeGreaterThanOrEqual(0);
          expect(topPx).toBeGreaterThanOrEqual(0);
          expect(rightPx).toBeLessThanOrEqual(1440);
          expect(bottomPx).toBeLessThanOrEqual(900);
        }
      });
    }, 15_000);

    it("mounts collapse toggle on outward left/right sides for bilateral branches and exposes collapse action in mobile bottom drawer", async () => {
      const wsId = "ws-v11-sides-mobile";
      const storage = new MemoryStorage({ clientId: "v11-sides-mobile" });
      const root = createNoteNode({
        id: "sm-root",
        workspaceId: wsId,
        isRoot: true,
        x: 0,
        y: 0,
        title: "双侧根",
        content: "",
        createdAt: 1000,
      });
      const leftBranch = createNoteNode({
        id: "sm-left",
        workspaceId: wsId,
        parentId: "sm-root",
        x: -260,
        y: 0,
        title: "左侧分支",
        content: "左翼说明",
        createdAt: 1010,
      });
      const leftLeaf = createNoteNode({
        id: "sm-left-leaf",
        workspaceId: wsId,
        parentId: "sm-left",
        x: -480,
        y: 0,
        title: "左侧叶子",
        content: "",
        createdAt: 1020,
      });
      const rightBranch = createNoteNode({
        id: "sm-right",
        workspaceId: wsId,
        parentId: "sm-root",
        x: 260,
        y: 0,
        title: "右侧分支",
        content: "右翼说明",
        createdAt: 1030,
      });
      const rightLeaf = createNoteNode({
        id: "sm-right-leaf",
        workspaceId: wsId,
        parentId: "sm-right",
        x: 480,
        y: 0,
        title: "右侧叶子",
        content: "",
        createdAt: 1040,
      });
      await seedCustomTreeWorkspace(
        storage,
        wsId,
        [root, leftBranch, leftLeaf, rightBranch, rightLeaf],
        [
          createCanvasEdge({
            id: "sm-e1",
            workspaceId: wsId,
            sourceNodeId: "sm-root",
            targetNodeId: "sm-left",
            kind: "branch",
          }),
          createCanvasEdge({
            id: "sm-e2",
            workspaceId: wsId,
            sourceNodeId: "sm-left",
            targetNodeId: "sm-left-leaf",
            kind: "branch",
          }),
          createCanvasEdge({
            id: "sm-e3",
            workspaceId: wsId,
            sourceNodeId: "sm-root",
            targetNodeId: "sm-right",
            kind: "branch",
          }),
          createCanvasEdge({
            id: "sm-e4",
            workspaceId: wsId,
            sourceNodeId: "sm-right",
            targetNodeId: "sm-right-leaf",
            kind: "branch",
          }),
        ],
      );

      // 1. Desktop bilateral outward toggle sides
      const desktop = render(
        <App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />,
      );
      await waitFor(() => {
        const leftToggle = document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="sm-left"]',
        );
        const rightToggle = document.querySelector<HTMLButtonElement>(
          '[data-subtree-toggle="true"][data-subtree-node-id="sm-right"]',
        );
        expect(leftToggle?.getAttribute("data-subtree-side")).toBe("left");
        expect(rightToggle?.getAttribute("data-subtree-side")).toBe("right");
      });
      desktop.unmount();

      // 2. Mobile < 768px bottom drawer collapse/expand action
      installDesktopViewport(390, 844);
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        writable: true,
        value: vi.fn((query: string) => ({
          matches: query.includes("767px") || query.includes("prefers-reduced-motion"),
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        })),
      });

      render(<App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />);

      const rightCard = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[data-node-id="sm-right"]');
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });
      fireEvent.click(rightCard);

      const mobileCollapseBtn = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          '[data-mobile-sheet-subtree-toggle="sm-right"]',
        );
        expect(btn).toBeTruthy();
        expect(btn?.textContent).toContain("收起分支");
        return btn as HTMLButtonElement;
      });
      fireEvent.click(mobileCollapseBtn);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="sm-right-leaf"]')).toBeNull();
        expect(
          document.querySelector<HTMLButtonElement>('[data-mobile-sheet-subtree-toggle="sm-right"]')
            ?.textContent,
        ).toContain("展开分支");
      });
    }, 15_000);
  });

  describe("6. Round 2 Hardening Regressions (P0-1, P0-2, P1-1, P1-2, P1-3, P1-6, P1-7, P1-9)", () => {
    it("[P0-1] subtree collapse anchors clicked parent in its group, keeps outbox clean (skipOutbox), and supports symmetric ⌘Z undo + ⇧⌘Z / Ctrl+Y redo", async () => {
      const wsId = "ws-r2-p0-1";
      const storage = new MemoryStorage({ clientId: "r2-p0-1" });
      const { nodes: treeNodes, edges: treeEdges } = buildNestedTreeFixture(wsId);
      // Shift Group 1 far away from (0,0) and add a completely separate Group 2
      const shiftedTreeNodes = treeNodes.map((n) => ({ ...n, x: n.x + 800, y: n.y + 600 }));
      const group2Root = createNoteNode({
        id: "g2-root",
        workspaceId: wsId,
        isRoot: true,
        x: 2400,
        y: 1800,
        title: "独立第二组",
        content: "不应被其他组折叠影响",
        createdAt: 500,
        updatedAt: 500,
      });
      await seedCustomTreeWorkspace(storage, wsId, [...shiftedTreeNodes, group2Root], treeEdges);
      expect(await storage.countOutbox()).toBe(0);

      render(<App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector("[data-hud-dock]")?.hasAttribute("inert")).toBe(false);
        expect(document.querySelector('[data-node-id="n-branch-a"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-branch-b"]')).toBeTruthy();
      });

      // Verify P2-3 unified descendant count on branchA expanded toggle (descendants: a1, a1a, a2 = 3)
      const toggleBefore = document.querySelector<HTMLButtonElement>(
        '[data-subtree-toggle="true"][data-subtree-node-id="n-branch-a"]',
      ) as HTMLButtonElement;
      expect(toggleBefore.getAttribute("aria-label")).toBe("收起 3 个子节点");

      const branchABefore = readNodePosition("n-branch-a");
      const rootBefore = readNodePosition("n-root");
      const branchBBefore = readNodePosition("n-branch-b");

      // Click collapse on n-branch-a
      fireEvent.click(toggleBefore);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeNull();
        expect(document.querySelector('[data-node-id="n-a2"]')).toBeNull();
      });

      // Clicked parent MUST remain strictly anchored in place (never jumping to (0,0)!)
      const branchAAfterCollapse = readNodePosition("n-branch-a");
      expect(branchAAfterCollapse.x).toBe(branchABefore.x);
      expect(branchAAfterCollapse.y).toBe(branchABefore.y);
      // Group 2 node stored in IDB MUST remain untouched at (2400, 1800)
      const g2Stored = await storage.getEntity("nodes", "g2-root");
      expect(g2Stored?.x).toBe(2400);
      expect(g2Stored?.y).toBe(1800);
      // Outbox MUST stay 0 (skipOutbox: true on local compaction!)
      expect(await storage.countOutbox()).toBe(0);

      const compactedRoot = readNodePosition("n-root");
      const compactedBranchB = readNodePosition("n-branch-b");

      // ⌘Z Undo restores expanded state AND exact pre-collapse coordinates, still with 0 outbox
      fireEvent.keyDown(window, { key: "z", metaKey: true });
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeTruthy();
        expect(readNodePosition("n-root")).toEqual(rootBefore);
        expect(readNodePosition("n-branch-b")).toEqual(branchBBefore);
      });
      expect(await storage.countOutbox()).toBe(0);

      // ⇧⌘Z Redo symmetrically re-collapses AND restores compacted coordinates, still with 0 outbox
      fireEvent.keyDown(window, { key: "z", metaKey: true, shiftKey: true });
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
        expect(readNodePosition("n-root")).toEqual(compactedRoot);
        expect(readNodePosition("n-branch-b")).toEqual(compactedBranchB);
      });
      expect(await storage.countOutbox()).toBe(0);

      // Ctrl+Z undo + Ctrl+Y redo also work symmetrically
      fireEvent.keyDown(window, { key: "z", ctrlKey: true });
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
      });
      fireEvent.keyDown(window, { key: "y", ctrlKey: true });
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
      });
      expect(await storage.countOutbox()).toBe(0);
    }, 15_000);

    it("[P0-2] mid-stream Brainstorm op_applied targeting a collapsed branch reveals ancestors via override graph without premature reflow", async () => {
      const wsId = "ws-r2-p0-2";
      const storage = new MemoryStorage({ clientId: "r2-p0-2" });
      const { nodes, edges } = buildNestedTreeFixture(wsId);
      await seedCustomTreeWorkspace(storage, wsId, nodes, edges);
      saveCollapsedBranchesForWorkspace(wsId, ["n-branch-a"]);

      let controller: BrainstormController | null = null;
      render(
        <App
          initialWorkspaceId={wsId}
          storage={storage}
          fetchImpl={createOfflineFetch()}
          onBrainstormControllerReady={(c) => {
            controller = c;
          }}
        />,
      );

      await waitFor(() => {
        expect(controller).not.toBeNull();
        expect(document.querySelector('[data-node-id="n-branch-a"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
      });

      const branchBBefore = readNodePosition("n-branch-b");

      let releaseStream!: () => void;
      const streamGate = new Promise<void>((resolve) => {
        releaseStream = resolve;
      });
      const pausedAdapter: ModelAdapter = {
        kind: "openai_compat",
        requiresDesktop: false,
        async *stream(): AsyncIterable<StreamChunk> {
          yield {
            type: "delta",
            text: `${BRAINSTORM_OPS_MARKER}\n{"op":"create_node","tempId":"new-a","kind":"note","parentId":"n-branch-a","title":"流式新子节点","content":"测试流式展开"}\n`,
          };
          await streamGate;
          yield {
            type: "delta",
            text: `${BRAINSTORM_END_OPS_MARKER}\n${BRAINSTORM_CHAT_MARKER}\n已完成补充。`,
          };
          yield { type: "done", finishReason: "stop" };
        },
      };
      (controller as unknown as { demoAdapter: ModelAdapter }).demoAdapter = pausedAdapter;

      fireEvent.click(screen.getByRole("button", { name: "对话" }));
      const panel = document.querySelector<HTMLElement>(
        '[data-unified-panel="true"]',
      ) as HTMLElement;
      const chatInput = within(panel).getByLabelText(
        "Brainstorm 对话输入框",
      ) as HTMLTextAreaElement;
      fireEvent.change(chatInput, { target: { value: "给节目定位加个子节点" } });
      fireEvent.keyDown(chatInput, { key: "Enter" });

      // Mid-stream: ancestor n-branch-a is revealed immediately, while unrelated branchB is NOT reflowed mid-stream
      await waitFor(() => {
        expect(loadCollapsedBranchesForWorkspace(wsId)).toEqual([]);
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
      });
      expect(readNodePosition("n-branch-b")).toEqual(branchBBefore);

      releaseStream();
      await waitFor(() => {
        expect(controller?.isStreaming(wsId)).toBe(false);
      });
    }, 15_000);

    it("[P1-1] resetting demo dataset clears viewport memory and RAF frames do not resurrect stale camera", async () => {
      const storage = new MemoryStorage({ clientId: "r2-p1-1" });
      const demo = createDemoDataset();
      await seedDemoDatasetIntoStorage(storage, demo);

      writeViewportMemory({
        version: VIEWPORT_MEMORY_VERSION,
        mode: "atlas",
        activeWorkspaceId: null,
        atlasCamera: { tx: 777, ty: 888, zoom: 1.25, updatedAt: Date.now() },
        workspaceCameras: {},
      });

      render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
          "atlas",
        );
      });

      // Open Settings -> 数据 tab -> 重置演示知识网络 -> 确认重置演示数据
      await waitFor(() => {
        expect(document.querySelector("[data-hud-sys]")?.hasAttribute("inert")).toBe(false);
      });
      fireEvent.click(screen.getByRole("button", { name: "设置" }));
      const settingsDialog = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[role="dialog"]');
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });
      fireEvent.click(within(settingsDialog).getByRole("tab", { name: /数据/ }));
      fireEvent.click(within(settingsDialog).getByRole("button", { name: /重置演示知识网络/ }));
      fireEvent.click(
        await within(settingsDialog).findByRole("button", { name: /确认重置演示数据/ }),
      );

      await waitFor(() => {
        expect(readViewportMemory()).toBeNull();
      });

      // Advance several RAF frames and verify old camera (777, 888) is NEVER resurrected
      await act(async () => {
        for (let i = 0; i < 4; i += 1) {
          await new Promise<void>((resolve) => {
            window.requestAnimationFrame(() => resolve());
          });
        }
      });
      expect(readViewportMemory()).toBeNull();
    }, 15_000);

    it("[P1-2] default logout (clearLocalData: false), 401 session expiry, and server URL switch all trigger onSessionBoundaryReset", async () => {
      const storage = new MemoryStorage({ clientId: "r2-p1-2" });
      const onSessionBoundaryReset = vi.fn();
      let authExpired = false;

      const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/auth/status")) {
          return new Response(
            JSON.stringify({
              initialized: true,
              authenticated: !authExpired,
              hasEnvPassword: false,
              hasUsername: true,
              username: "owner",
              vaultSalt: "salt-1",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/auth/logout")) {
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/api/sync/")) {
          if (authExpired) {
            return new Response(JSON.stringify({ error: "Unauthorized" }), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ cursor: 0, hasMore: false, ops: [], headSeq: 0 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }) as unknown as typeof fetch;

      const { result } = renderHook(() =>
        useCloudAndModelRuntime({
          storage,
          fetchImpl: mockFetch,
          syncConfig: { apiBaseUrl: "https://sync-a.example.com" },
          onRemoteDataApplied: async () => {},
          onSessionBoundaryReset,
          onStreamEvent: () => {},
        }),
      );

      await waitFor(() => {
        expect(result.current.authProbeSettled).toBe(true);
        expect(result.current.authStatus.authenticated).toBe(true);
      });

      // 1. Default logout with clearLocalData: false
      await act(async () => {
        await result.current.handleLogout({ clearLocalData: false });
      });
      expect(onSessionBoundaryReset).toHaveBeenCalledTimes(1);

      // 2. Switch server URL via setApiBaseUrl
      act(() => {
        result.current.setApiBaseUrl("https://sync-b.example.com");
      });
      expect(onSessionBoundaryReset).toHaveBeenCalledTimes(2);

      // 3. Wait for sync engine on sync-b, then trigger 401 auth expiry
      await waitFor(() => {
        expect(result.current.authStatus.authenticated).toBe(true);
      });
      authExpired = true;
      await act(async () => {
        await result.current.handleSyncNow();
      });
      await waitFor(() => {
        expect(onSessionBoundaryReset.mock.calls.length).toBeGreaterThanOrEqual(3);
      });
    }, 15_000);

    it("[P1-3] cold start with empty IDB defers viewportMemory prune and fallback banner until initial cloud pull lands", async () => {
      const cloudWsId = "ws-cloud-r2";
      const storage = new MemoryStorage({ clientId: "r2-p1-3" });
      writeViewportMemory({
        version: VIEWPORT_MEMORY_VERSION,
        mode: "workspace",
        activeWorkspaceId: cloudWsId,
        atlasCamera: null,
        workspaceCameras: {
          [cloudWsId]: { tx: 180, ty: 140, zoom: 1.0, updatedAt: Date.now() },
        },
      });

      const cloudWs = createWorkspace({
        id: cloudWsId,
        title: "云端画布",
        summary: "首轮拉取落地",
        hub: true,
        cardCount: 1,
        x: 0,
        y: 0,
      });
      const cloudNode = createNoteNode({
        id: "cloud-node-1",
        workspaceId: cloudWsId,
        isRoot: true,
        x: 0,
        y: 0,
        title: "云端根节点",
        content: "",
      });

      let releasePull!: () => void;
      const pullGate = new Promise<void>((resolve) => {
        releasePull = resolve;
      });
      let pullRequested = false;

      const cloudFetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/auth/status")) {
          return new Response(
            JSON.stringify({
              initialized: true,
              authenticated: true,
              hasEnvPassword: false,
              hasUsername: true,
              username: "owner",
              vaultSalt: null,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/sync/pull")) {
          pullRequested = true;
          await pullGate;
          return new Response(
            JSON.stringify({
              headSeq: 2,
              nextCursor: 2,
              hasMore: false,
              changes: {
                workspaces: [{ ...workspaceToSyncInput(cloudWs), seq: 1 }],
                nodes: [{ ...canvasNodeToSyncInput(cloudNode), seq: 2 }],
                edges: [],
                workspace_links: [],
                provider_profiles: [],
                chat_messages: [],
                user_settings: [],
              },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/sync/push")) {
          return new Response(JSON.stringify({ accepted: [], conflicts: [], serverSeq: 2 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
      }) as unknown as typeof fetch;

      render(<App storage={storage} fetchImpl={cloudFetch} />);

      await waitFor(() => {
        expect(pullRequested).toBe(true);
      });

      // Before initial cloud pull finishes: viewportMemory MUST NOT have pruned cloudWsId or shown "不存在" banner!
      expect(readViewportMemory()?.workspaceCameras[cloudWsId]).toBeDefined();
      expect(screen.queryByText("上次打开的画布已不存在")).toBeNull();

      // Release initial cloud pull -> cloud workspace lands and renders cleanly!
      releasePull();
      await waitFor(() => {
        expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
          "workspace",
        );
        expect(document.querySelector('[data-node-id="cloud-node-1"]')).toBeTruthy();
      });
      expect(screen.queryByText("上次打开的画布已不存在")).toBeNull();
    }, 15_000);

    it("[P1-6] cross-workspace search jump expands collapsed ancestors in the target workspace immediately", async () => {
      const wsA = "ws-r2-src-a";
      const wsB = "ws-r2-dst-b";
      const storage = new MemoryStorage({ clientId: "r2-p1-6" });

      const nodeA = createNoteNode({
        id: "a-root",
        workspaceId: wsA,
        isRoot: true,
        x: 0,
        y: 0,
        title: "来源画布节点",
        content: "",
      });
      await seedCustomTreeWorkspace(storage, wsA, [nodeA], []);

      const { nodes: bNodes, edges: bEdges } = buildNestedTreeFixture(wsB);
      await seedCustomTreeWorkspace(storage, wsB, bNodes, bEdges);
      saveCollapsedBranchesForWorkspace(wsB, ["n-branch-a"]);

      render(<App initialWorkspaceId={wsA} storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector("[data-hud-dock]")?.hasAttribute("inert")).toBe(false);
        expect(document.querySelector('[data-node-id="a-root"]')).toBeTruthy();
      });

      // Open search and jump to hidden descendant "高敏感职场人" (n-a1a) in wsB
      fireEvent.keyDown(window, { key: "k", metaKey: true });
      const searchInput = await waitFor(() => {
        const el = screen.getByLabelText("搜索画布与卡片") as HTMLInputElement;
        expect(el).toBeTruthy();
        return el;
      });
      fireEvent.change(searchInput, { target: { value: "高敏感职场人" } });
      const hitBtn = await waitFor(() => {
        const btn = Array.from(
          document.querySelectorAll<HTMLButtonElement>('[role="option"], .search__item'),
        ).find((item) => item.textContent?.includes("高敏感职场人"));
        expect(btn).toBeTruthy();
        return btn as HTMLButtonElement;
      });
      fireEvent.click(hitBtn);

      await waitFor(() => {
        expect(loadCollapsedBranchesForWorkspace(wsB)).toEqual([]);
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeTruthy();
      });
    }, 15_000);

    it("[P1-7] anchor jump, opening card in right panel, and panel locate button all auto-reveal collapsed ancestors", async () => {
      const wsId = "ws-r2-p1-7";
      const storage = new MemoryStorage({ clientId: "r2-p1-7" });
      const { nodes, edges } = buildNestedTreeFixture(wsId);
      // Add a valid parent-child sourceSelection anchor from n-branch-a to its child n-a1
      const branchAIdx = nodes.findIndex((n) => n.id === "n-branch-a");
      const branchANode = nodes[branchAIdx];
      if (branchANode && branchANode.kind === "note") {
        nodes[branchAIdx] = {
          ...branchANode,
          content: "核心受众是目标听众群体",
        };
      }
      const a1Idx = nodes.findIndex((n) => n.id === "n-a1");
      const a1Node = nodes[a1Idx];
      if (a1Node) {
        nodes[a1Idx] = {
          ...a1Node,
          sourceSelection: createSourceSelection({
            sourceNodeId: "n-branch-a",
            quote: "目标听众",
            startOffset: 5,
            endOffset: 9,
            anchorIndex: 1,
          }),
        };
      }
      await seedCustomTreeWorkspace(storage, wsId, nodes, edges);
      saveCollapsedBranchesForWorkspace(wsId, ["n-branch-a"]);

      render(<App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector("[data-hud-dock]")?.hasAttribute("inert")).toBe(false);
        expect(document.querySelector('[data-node-id="n-branch-a"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
      });

      // 1. Open n-branch-a in right panel and click the anchor badge -> triggers handleJumpToNode("n-a1") -> reveals n-branch-a & n-a1
      openCardInSidebar(getCardEl("n-branch-a"));
      const anchorBtn = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('.card__anchor[data-anchor-to="n-a1"]');
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });
      fireEvent.click(anchorBtn);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeTruthy();
        expect(loadCollapsedBranchesForWorkspace(wsId)).toEqual([]);
      });

      // 2. Collapse n-a1 (hiding n-a1a), then open n-a1a via LeftGroupSidebar (calls openRightPanelForNode when panel is in card mode) -> auto-reveals n-a1!
      const toggleA1 = document.querySelector<HTMLButtonElement>(
        '[data-subtree-toggle="true"][data-subtree-node-id="n-a1"]',
      ) as HTMLButtonElement;
      fireEvent.click(toggleA1);
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeNull();
      });

      fireEvent.click(screen.getByRole("button", { name: "侧边栏" }));
      const sidebarItem = await waitFor(() => {
        const btn = Array.from(document.querySelectorAll<HTMLButtonElement>("aside button")).find(
          (b) => b.textContent?.includes("高敏感职场人"),
        );
        expect(btn).toBeTruthy();
        return btn as HTMLButtonElement;
      });
      fireEvent.click(sidebarItem);

      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-a1a"]')).toBeTruthy();
        expect(
          document.querySelector('[data-unified-panel="true"]')?.getAttribute("data-panel-node-id"),
        ).toBe("n-a1a");
      });

      // 3. Click panel Locate button (handleLocatePanelCard) keeps target revealed & centered
      const locateBtn = document.querySelector<HTMLButtonElement>(
        '[data-unified-panel="true"] button[aria-label="定位原卡片"]',
      );
      expect(locateBtn).toBeTruthy();
      fireEvent.click(locateBtn as HTMLButtonElement);
      expect(document.querySelector('[data-node-id="n-a1a"]')).toBeTruthy();
    }, 15_000);

    it("[P1-9] moving a collapsed parent translates hidden descendants by (dx, dy) and deleting a collapsed parent cleans up collapsedBranches", async () => {
      const wsId = "ws-r2-p1-9";
      const storage = new MemoryStorage({ clientId: "r2-p1-9" });
      const { nodes, edges } = buildNestedTreeFixture(wsId);
      await seedCustomTreeWorkspace(storage, wsId, nodes, edges);
      saveCollapsedBranchesForWorkspace(wsId, ["n-branch-a"]);

      render(<App initialWorkspaceId={wsId} storage={storage} fetchImpl={createOfflineFetch()} />);

      await waitFor(() => {
        expect(document.querySelector("[data-hud-dock]")?.hasAttribute("inert")).toBe(false);
        expect(document.querySelector('[data-node-id="n-branch-a"]')).toBeTruthy();
        expect(document.querySelector('[data-node-id="n-a1"]')).toBeNull();
      });

      const parentBefore = await storage.getEntity("nodes", "n-branch-a");
      const childBefore = await storage.getEntity("nodes", "n-a1");
      const grandBefore = await storage.getEntity("nodes", "n-a1a");
      expect(parentBefore).toBeTruthy();
      expect(childBefore).toBeTruthy();
      expect(grandBefore).toBeTruthy();

      // Select collapsed parent via mouse pointerDown + pointerUp on workspace layer so cardDragRef clears,
      // then Shift+Arrow nudge (+40, +40) -> hidden descendants MUST translate in lockstep!
      const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
      const parentEl = getCardEl("n-branch-a");
      fireEvent.pointerDown(parentEl, { button: 0, pointerId: 1, clientX: 280, clientY: -120 });
      fireEvent.pointerUp(wsLayer, { button: 0, pointerId: 1, clientX: 280, clientY: -120 });
      fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
      fireEvent.keyDown(window, { key: "ArrowDown", shiftKey: true });

      await waitFor(async () => {
        const parentAfter = await storage.getEntity("nodes", "n-branch-a");
        const childAfter = await storage.getEntity("nodes", "n-a1");
        const grandAfter = await storage.getEntity("nodes", "n-a1a");
        expect(parentAfter?.x).toBe((parentBefore?.x ?? 0) + 40);
        expect(parentAfter?.y).toBe((parentBefore?.y ?? 0) + 40);
        expect(childAfter?.x).toBe((childBefore?.x ?? 0) + 40);
        expect(childAfter?.y).toBe((childBefore?.y ?? 0) + 40);
        expect(grandAfter?.x).toBe((grandBefore?.x ?? 0) + 40);
        expect(grandAfter?.y).toBe((grandBefore?.y ?? 0) + 40);
      });

      // Deleting collapsed parent immediately clears its ID from collapsedBranches
      expect(loadCollapsedBranchesForWorkspace(wsId)).toContain("n-branch-a");
      fireEvent.keyDown(window, { key: "Delete" });
      await waitFor(() => {
        expect(document.querySelector('[data-node-id="n-branch-a"]')).toBeNull();
        expect(loadCollapsedBranchesForWorkspace(wsId)).not.toContain("n-branch-a");
      });
    }, 15_000);
  });
});
