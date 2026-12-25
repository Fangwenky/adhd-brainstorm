import {
  type CanvasEdge,
  type CanvasNode,
  createCanvasEdge,
  createNoteNode,
  createWorkspace,
  DEFAULT_USER_SETTINGS_ID,
  parseSyncedUserSettingsJson,
} from "@adhd-brainstorm/shared";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { BrainstormChatPanel } from "./components/BrainstormChatPanel.js";
import { decryptSecretWithMasterKey, deriveMasterKey } from "./crypto/secretVault.js";
import { useCloudAndModelRuntime } from "./hooks/useCloudAndModelRuntime.js";
import {
  canvasEdgeToSyncInput,
  canvasNodeToSyncInput,
  workspaceToSyncInput,
} from "./persistence/spatialPersistence.js";
import type { BrainstormController } from "./stream/brainstormController.js";
import { expandCardOnCanvas } from "./test/panelHelpers.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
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

async function seedWorkspace(
  storage: MemoryStorage,
  workspaceId: string,
  title: string,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): Promise<void> {
  const ws = createWorkspace({
    id: workspaceId,
    title,
    summary: "v1.2 探索 Agent 端到端测试画布",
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

async function openChatPanel(): Promise<HTMLTextAreaElement> {
  const existingInput = document.querySelector<HTMLTextAreaElement>(
    '[data-brainstorm-input="true"]',
  );
  if (existingInput) {
    return existingInput;
  }
  const chatBtn =
    document.querySelector<HTMLButtonElement>('[data-open-chat-btn="true"]') ??
    screen.getByRole("button", { name: /对话|AI 对话/ });
  fireEvent.click(chatBtn);
  return await waitFor(() => {
    const input = document.querySelector<HTMLTextAreaElement>('[data-brainstorm-input="true"]');
    expect(input).toBeTruthy();
    return input as HTMLTextAreaElement;
  });
}

function buildSpatialTreeFixture(wsId: string): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const root = createNoteNode({
    id: "n-root",
    workspaceId: wsId,
    isRoot: true,
    x: 0,
    y: 0,
    title: "本地优先知识工具架构",
    content: "",
    createdAt: 1_000,
  });
  const sync = createNoteNode({
    id: "n-sync",
    workspaceId: wsId,
    parentId: "n-root",
    x: 320,
    y: -120,
    title: "同步引擎",
    content: "",
    createdAt: 1_010,
  });
  const storage = createNoteNode({
    id: "n-storage",
    workspaceId: wsId,
    parentId: "n-root",
    x: 320,
    y: 0,
    title: "本地存储层",
    content: "",
    createdAt: 1_020,
  });
  const crypto = createNoteNode({
    id: "n-crypto",
    workspaceId: wsId,
    parentId: "n-root",
    x: 320,
    y: 120,
    title: "隐私与加密",
    content: "",
    createdAt: 1_030,
  });
  const syncChild = createNoteNode({
    id: "n-sync-1",
    workspaceId: wsId,
    parentId: "n-sync",
    x: 600,
    y: -120,
    title: "CRDT 冲突收敛",
    content: "支持离线写入与合并。",
    createdAt: 1_040,
  });
  const edges: CanvasEdge[] = [
    createCanvasEdge({
      id: "e-root-sync",
      workspaceId: wsId,
      sourceNodeId: "n-root",
      targetNodeId: "n-sync",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-root-storage",
      workspaceId: wsId,
      sourceNodeId: "n-root",
      targetNodeId: "n-storage",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-root-crypto",
      workspaceId: wsId,
      sourceNodeId: "n-root",
      targetNodeId: "n-crypto",
      kind: "branch",
    }),
    createCanvasEdge({
      id: "e-sync-1",
      workspaceId: wsId,
      sourceNodeId: "n-sync",
      targetNodeId: "n-sync-1",
      kind: "branch",
    }),
  ];
  return { nodes: [root, sync, storage, crypto, syncChild], edges };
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

describe("ADHD-Brainstorm v1.2 Stage 2b End-to-End Integration Suite", () => {
  it("1. toggles 快速 ↔ 探索 via click & Shift+Tab and jumps from ● 联网 chip straight to SettingsModal 联网研究 tab with zero hard-cap dropdowns", async () => {
    const storage = new MemoryStorage({ clientId: "v12-mode-and-chip" });
    await seedWorkspace(storage, "ws-v12-1", "模式切换测试画布", [], []);

    render(
      <App storage={storage} fetchImpl={createOfflineFetch()} initialWorkspaceId="ws-v12-1" />,
    );
    await waitFor(() => {
      expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
        "workspace",
      );
    });

    const textarea = await openChatPanel();
    const fastBtn = document.querySelector<HTMLButtonElement>('[data-agent-mode-option="fast"]');
    const exploreBtn = document.querySelector<HTMLButtonElement>(
      '[data-agent-mode-option="explore"]',
    );
    expect(fastBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(exploreBtn?.getAttribute("aria-pressed")).toBe("false");

    // Click switch to 探索
    fireEvent.click(exploreBtn as HTMLButtonElement);
    await waitFor(() => {
      expect(exploreBtn?.getAttribute("aria-pressed")).toBe("true");
      expect(textarea.placeholder).toContain("深度探索");
    });

    // Shift+Tab while focused switches back to 快速 and then 探索
    textarea.focus();
    fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true });
    await waitFor(() => {
      expect(fastBtn?.getAttribute("aria-pressed")).toBe("true");
    });
    fireEvent.keyDown(textarea, { key: "Tab", shiftKey: true });
    await waitFor(() => {
      expect(exploreBtn?.getAttribute("aria-pressed")).toBe("true");
    });

    // Click ● 联网 chip -> directly opens SettingsModal on "research" tab ("联网研究")
    const researchChip = document.querySelector<HTMLButtonElement>(
      '[data-research-status-chip="true"]',
    );
    expect(researchChip).toBeTruthy();
    fireEvent.click(researchChip as HTMLButtonElement);

    await waitFor(() => {
      const modal = document.querySelector<HTMLElement>('[data-settings-modal="true"]');
      expect(modal).toBeTruthy();
      const researchTab = document.querySelector<HTMLButtonElement>(
        '[data-settings-tab="research"]',
      );
      expect(researchTab?.getAttribute("aria-selected")).toBe("true");
      const section = document.querySelector<HTMLElement>('[data-research-settings="true"]');
      expect(section).toBeTruthy();
      // Strict zero hard caps: NO <select> dropdowns for max queries / max pages!
      expect(section?.querySelectorAll("select").length).toBe(0);
    });
  });

  it("2a. runs full Demo Explore lifecycle: ClarifyCard submit -> collapsed 28px summary -> 4-stage progress -> live cited nodes with ↗ -> floating & Card-tab SourceCitationList", async () => {
    const storage = new MemoryStorage({ clientId: "v12-demo-explore-submit" });
    await seedWorkspace(storage, "ws-v12-explore", "探索测试画布", [], []);
    const requestedUrls: string[] = [];
    const trackedFetch = vi.fn(async (input: RequestInfo | URL) => {
      requestedUrls.push(String(input));
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App storage={storage} fetchImpl={trackedFetch} initialWorkspaceId="ws-v12-explore" />);
    await waitFor(() => {
      expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
        "workspace",
      );
    });

    const textarea = await openChatPanel();
    const exploreBtn = document.querySelector<HTMLButtonElement>(
      '[data-agent-mode-option="explore"]',
    );
    fireEvent.click(exploreBtn as HTMLButtonElement);

    // Send exploration topic
    fireEvent.change(textarea, { target: { value: "深度拆解本地优先知识工具架构" } });
    const sendBtn = document.querySelector<HTMLButtonElement>('[data-chat-send-btn="true"]');
    fireEvent.click(sendBtn as HTMLButtonElement);

    // Expect interactive 2-question ExploreClarifyCard in chat stream
    const clarifyCard = await waitFor(
      () => {
        const card = document.querySelector<HTMLElement>('[data-explore-clarify="open"]');
        expect(card).toBeTruthy();
        return card as HTMLElement;
      },
      { timeout: 5_000 },
    );
    expect(clarifyCard.querySelectorAll("[data-question-id]").length).toBe(2);

    // Submit clarification
    const confirmBtn = clarifyCard.querySelector<HTMLButtonElement>(
      ".explore-clarify-card__primary-btn",
    );
    expect(confirmBtn).toBeTruthy();
    fireEvent.click(confirmBtn as HTMLButtonElement);

    // ClarifyCard immediately collapses to single-line summary bar
    await waitFor(() => {
      const collapsed = document.querySelector<HTMLElement>('[data-explore-clarify="collapsed"]');
      expect(collapsed).toBeTruthy();
      expect(collapsed?.textContent).toContain("已确认");
    });

    // Wait for exploration turn to complete with 4-stage progress bar and cited nodes (↗)
    await waitFor(
      () => {
        const arrows = document.querySelectorAll('[data-node-source-arrow="true"]');
        expect(arrows.length).toBeGreaterThan(0);
        const progressEl = document.querySelector<HTMLElement>('[data-explore-progress="done"]');
        expect(progressEl).toBeTruthy();
      },
      { timeout: 8_000 },
    );

    // Expand collapsed 4-stage progress bar to inspect all 4 stages
    const progressToggle = document.querySelector<HTMLButtonElement>(
      "[data-explore-progress-toggle]",
    );
    expect(progressToggle).toBeTruthy();
    fireEvent.click(progressToggle as HTMLButtonElement);
    await waitFor(() => {
      const steps = document.querySelectorAll("[data-explore-step]");
      expect(steps.length).toBe(4);
      // Zero external /api/research/search or s.jina.ai calls, zero degraded state, and no stale critic copy
      expect(document.querySelector('[data-explore-degraded="true"]')).toBeNull();
      const criticStepEl = document.querySelector('[data-explore-step="critic"]');
      expect(criticStepEl?.textContent).not.toContain("自检整理中…");
      expect(criticStepEl?.textContent).toContain("已完成结构与空间自检");
    });
    expect(
      requestedUrls.some((u) => u.includes("/api/research/search") || u.includes("s.jina.ai")),
    ).toBe(false);

    // Click a node carrying ↗ -> floating expanded detail card shows compact SourceCitationList
    const citedArrow = document.querySelector<HTMLElement>('[data-node-source-arrow="true"]');
    const citedCard = citedArrow?.closest<HTMLElement>("[data-node-id]");
    expect(citedCard).toBeTruthy();
    const citedNodeId = citedCard?.getAttribute("data-node-id") as string;
    expandCardOnCanvas(citedCard as HTMLElement);

    await waitFor(() => {
      const expandedCard = document.querySelector<HTMLElement>(
        `[data-node-id="${citedNodeId}"][data-expanded="true"]`,
      );
      expect(expandedCard).toBeTruthy();
      expect(expandedCard?.querySelector('[data-source-citations="true"]')).toBeTruthy();
    });

    // Click "在侧栏打开" -> Right panel Card tab shows detailed SourceCitationList
    const openSidebarBtn = document.querySelector<HTMLButtonElement>(
      `[data-open-in-sidebar-btn="${citedNodeId}"]`,
    );
    expect(openSidebarBtn).toBeTruthy();
    fireEvent.click(openSidebarBtn as HTMLButtonElement);

    await waitFor(() => {
      const detailedSources = document.querySelector<HTMLElement>(
        '.unified-panel__sources[data-source-citations="true"]',
      );
      expect(detailedSources).toBeTruthy();
    });
  });

  it("2b. supports skipping ExploreClarifyCard and still completes Demo Explore run", async () => {
    const storage = new MemoryStorage({ clientId: "v12-demo-explore-skip" });
    await seedWorkspace(storage, "ws-v12-skip", "跳过澄清测试", [], []);

    render(
      <App storage={storage} fetchImpl={createOfflineFetch()} initialWorkspaceId="ws-v12-skip" />,
    );
    await waitFor(() => {
      expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
        "workspace",
      );
    });

    const textarea = await openChatPanel();
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        '[data-agent-mode-option="explore"]',
      ) as HTMLButtonElement,
    );
    fireEvent.change(textarea, { target: { value: "调研 WebAssembly 边缘计算方案" } });
    fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-chat-send-btn="true"]') as HTMLButtonElement,
    );

    const skipBtn = await waitFor(
      () => {
        const btn = document.querySelector<HTMLButtonElement>(".explore-clarify-card__skip-btn");
        expect(btn).toBeTruthy();
        return btn as HTMLButtonElement;
      },
      { timeout: 5_000 },
    );
    fireEvent.click(skipBtn);

    await waitFor(
      () => {
        const collapsed = document.querySelector<HTMLElement>(
          '[data-explore-clarify="collapsed"][data-explore-clarify-skipped="true"]',
        );
        expect(collapsed).toBeTruthy();
        expect(document.querySelectorAll("[data-node-id]").length).toBeGreaterThanOrEqual(5);
      },
      { timeout: 8_000 },
    );
  });

  it("3. runs Demo spatial rearrangement -> renders transient zoneHighlights -> single Cmd+Z atomically restores positions & clears highlights", async () => {
    const storage = new MemoryStorage({ clientId: "v12-spatial-rearrange" });
    const fixture = buildSpatialTreeFixture("ws-v12-spatial");
    await seedWorkspace(storage, "ws-v12-spatial", "空间重排测试", fixture.nodes, fixture.edges);

    let capturedController: BrainstormController | null = null;
    render(
      <App
        storage={storage}
        fetchImpl={createOfflineFetch()}
        initialWorkspaceId="ws-v12-spatial"
        onBrainstormControllerReady={(ctrl) => {
          capturedController = ctrl;
        }}
      />,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="n-sync"]')).toBeTruthy();
      expect(capturedController).toBeTruthy();
    });

    const readPos = (id: string) => {
      const el = document.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
      return {
        x: Number.parseFloat(el?.style.left || "0"),
        y: Number.parseFloat(el?.style.top || "0"),
      };
    };
    const beforeSync = readPos("n-sync");
    const beforeStorage = readPos("n-storage");
    const beforeCrypto = readPos("n-crypto");

    const textarea = await openChatPanel();
    fireEvent.change(textarea, {
      target: { value: "把同步引擎、本地存储层、隐私与加密三个模块并排对比" },
    });
    fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-chat-send-btn="true"]') as HTMLButtonElement,
    );

    // Wait for spatial rearrangement zone highlight and coordinate move
    await waitFor(
      () => {
        const zones = document.querySelectorAll("[data-spatial-zone-highlight]");
        expect(zones.length).toBeGreaterThan(0);
        const afterSync = readPos("n-sync");
        const afterStorage = readPos("n-storage");
        const afterCrypto = readPos("n-crypto");
        const moved =
          Math.abs(afterSync.x - beforeSync.x) > 1 ||
          Math.abs(afterSync.y - beforeSync.y) > 1 ||
          Math.abs(afterStorage.x - beforeStorage.x) > 1 ||
          Math.abs(afterStorage.y - beforeStorage.y) > 1 ||
          Math.abs(afterCrypto.x - beforeCrypto.x) > 1 ||
          Math.abs(afterCrypto.y - beforeCrypto.y) > 1;
        expect(moved).toBe(true);
      },
      { timeout: 6_000 },
    );

    // Blur textarea so global Cmd+Z triggers atomic canvas undo
    textarea.blur();
    fireEvent.keyDown(window, { key: "z", metaKey: true });

    await waitFor(
      () => {
        expect(document.querySelectorAll("[data-spatial-zone-highlight]").length).toBe(0);
        const restoredSync = readPos("n-sync");
        const restoredStorage = readPos("n-storage");
        const restoredCrypto = readPos("n-crypto");
        expect(Math.round(restoredSync.x)).toBe(Math.round(beforeSync.x));
        expect(Math.round(restoredSync.y)).toBe(Math.round(beforeSync.y));
        expect(Math.round(restoredStorage.x)).toBe(Math.round(beforeStorage.x));
        expect(Math.round(restoredStorage.y)).toBe(Math.round(beforeStorage.y));
        expect(Math.round(restoredCrypto.x)).toBe(Math.round(beforeCrypto.x));
        expect(Math.round(restoredCrypto.y)).toBe(Math.round(beforeCrypto.y));
      },
      { timeout: 5_000 },
    );
  });

  it("4. ingests pasted public URL, >1500 char long text, and .md file into removable capsules and clears slot after send", async () => {
    const storage = new MemoryStorage({ clientId: "v12-source-ingest" });
    await seedWorkspace(storage, "ws-v12-ingest", "资料吸收测试", [], []);

    render(
      <App storage={storage} fetchImpl={createOfflineFetch()} initialWorkspaceId="ws-v12-ingest" />,
    );
    await waitFor(() => {
      expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
        "workspace",
      );
    });

    const textarea = await openChatPanel();

    // 1. Paste public URL -> removable 网页资料 capsule
    fireEvent.paste(textarea, {
      clipboardData: {
        getData: () => "参考这篇 https://inkandswitch.com/local-first/ 帮我拆解",
      },
    });
    await waitFor(() => {
      const urlCapsule = document.querySelector<HTMLElement>('[data-attached-source-kind="url"]');
      expect(urlCapsule).toBeTruthy();
      expect(urlCapsule?.textContent).toContain("inkandswitch.com");
    });

    // 2. Paste >1500 char long text -> collapses into 已附资料 capsule (not dumped into textarea)
    const longArticle = `# 本地优先研究笔记\n\n${"这是一段很长的架构背景资料，用于测试长文自动折叠胶囊。".repeat(90)}`;
    expect(longArticle.length).toBeGreaterThan(1_500);
    fireEvent.paste(textarea, {
      clipboardData: {
        getData: () => longArticle,
      },
    });
    await waitFor(() => {
      const longCapsule = document.querySelector<HTMLElement>(
        '[data-attached-source-kind="long_text"]',
      );
      expect(longCapsule).toBeTruthy();
      expect(longCapsule?.textContent).toContain("已附资料");
    });

    // 3. Upload a .md file -> creates file capsule
    const fileInput = document.querySelector<HTMLInputElement>('[data-chat-file-input="true"]');
    expect(fileInput).toBeTruthy();
    const mdContent = "# 架构调研清单\n\n- 离线存储\n- 端到端加密\n";
    const mdFile = new File([mdContent], "research-notes.md", { type: "text/markdown" });
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [mdFile] } });

    await waitFor(() => {
      const fileCapsule = document.querySelector<HTMLElement>('[data-attached-source-kind="file"]');
      expect(fileCapsule).toBeTruthy();
      expect(fileCapsule?.textContent).toContain("research-notes.md");
    });

    // Send message -> clears all attachment capsules
    fireEvent.change(textarea, { target: { value: "请综合整理上述资料" } });
    fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-chat-send-btn="true"]') as HTMLButtonElement,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-chat-attachments="true"]')).toBeNull();
    });
  });

  it("5. saves Research settings & runs monochrome 测试搜索 inline feedback inside SettingsModal", async () => {
    const storage = new MemoryStorage({ clientId: "v12-settings-research" });
    await seedWorkspace(storage, "ws-v12-settings", "设置测试", [], []);

    const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.tavily.com/search")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Cloudflare Workers Docs",
                url: "https://developers.cloudflare.com/workers/",
                content: "Run serverless JS at the edge.",
              },
              {
                title: "Cloudflare D1",
                url: "https://developers.cloudflare.com/d1/",
                content: "Serverless SQLite database.",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App storage={storage} fetchImpl={mockFetch} initialWorkspaceId="ws-v12-settings" />);
    await waitFor(() => {
      expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
        "workspace",
      );
    });

    await openChatPanel();
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        '[data-research-status-chip="true"]',
      ) as HTMLButtonElement,
    );

    const tavilyCard = await waitFor(() => {
      const card = document.querySelector<HTMLButtonElement>('[data-search-provider="tavily"]');
      expect(card).toBeTruthy();
      return card as HTMLButtonElement;
    });

    // Confirm zero hard-cap select dropdowns
    expect(
      document.querySelector('[data-research-settings="true"]')?.querySelectorAll("select").length,
    ).toBe(0);

    fireEvent.click(tavilyCard);
    const keyInput = document.querySelector<HTMLInputElement>(".research-settings__key-input");
    expect(keyInput).toBeTruthy();
    fireEvent.change(keyInput as HTMLInputElement, { target: { value: "tvly-live-test-key" } });

    // Save config
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => {
      expect(document.querySelector('[data-research-status="saved"]')?.textContent).toContain(
        "已保存联网研究配置",
      );
    });

    // Test search -> monochrome inline result with count & latency
    fireEvent.click(screen.getByRole("button", { name: "测试搜索" }));
    await waitFor(() => {
      const statusEl = document.querySelector<HTMLElement>('[data-research-status="test_ok"]');
      expect(statusEl).toBeTruthy();
      expect(statusEl?.textContent).toContain("连接正常");
      expect(statusEl?.textContent).toContain("返回 2 条结果");
    });
  });

  it("6. [P1-4] encrypts research search key with E2EE masterKey and atomically re-encrypts user_settings.research.encryptedProviderVault on password change", async () => {
    const storage = new MemoryStorage({ clientId: "v12-e2ee-research-rotate" });
    const initialSalt = btoa("initial-v12-research-salt-32byte");
    let currentSalt = initialSalt;
    let rotatedSettingsOnServer: string | null = null;
    let serverSeq = 0;

    const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: false,
            hasEnvPassword: false,
            hasUsername: false,
            username: null,
            vaultSalt: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/login")) {
        return new Response(
          JSON.stringify({
            ok: true,
            expiresAt: Date.now() + 86_400_000,
            hasUsername: false,
            username: null,
            vaultSalt: currentSalt,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/pull")) {
        return new Response(
          JSON.stringify({
            headSeq: serverSeq,
            nextCursor: serverSeq,
            hasMore: false,
            changes: {
              workspaces: [],
              workspace_links: [],
              nodes: [],
              edges: [],
              provider_profiles: [],
              user_settings: [],
              chat_messages: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/sync/push")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          ops: Array<{ opId: string }>;
        };
        const accepted = body.ops.map((op) => {
          serverSeq += 1;
          return { opId: op.opId, seq: serverSeq };
        });
        return new Response(JSON.stringify({ serverSeq, accepted, conflicts: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/auth/change-password")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          newVaultSalt?: string;
          reencryptedSettings?: Array<{ id: string; settingsJson: string }>;
        };
        expect(typeof body.newVaultSalt).toBe("string");
        expect(body.newVaultSalt).not.toBe(initialSalt);
        expect(body.reencryptedSettings).toHaveLength(1);
        rotatedSettingsOnServer = body.reencryptedSettings?.[0]?.settingsJson ?? null;
        currentSalt = body.newVaultSalt as string;
        serverSeq += 1;
        return new Response(
          JSON.stringify({
            ok: true,
            expiresAt: Date.now() + 86_400_000,
            vaultSalt: currentSalt,
            reencryptedCount: 0,
            reencryptedSettingsCount: 1,
            serverSeq,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const { result } = renderHook(() =>
      useCloudAndModelRuntime({
        storage,
        fetchImpl: mockFetch,
        syncConfig: { pollIntervalMs: 60_000, debounceMs: 5 },
        onRemoteDataApplied: async () => {},
        onStreamEvent: () => {},
      }),
    );

    await waitFor(() => {
      expect(result.current.authProbeSettled).toBe(true);
    });

    // 1. Login -> derives initial masterKey bound to initialSalt
    await act(async () => {
      const loginRes = await result.current.handleLogin("old-owner-password-123");
      expect(loginRes.ok).toBe(true);
    });
    expect(result.current.masterKeyReady).toBe(true);

    // 2. Save Tavily key -> stored as v2 E2EE envelope in user_settings.research.encryptedProviderVault
    await act(async () => {
      const saveRes = await result.current.saveResearchSettings({
        defaultSearchProvider: "tavily",
        keyProvider: "tavily",
        apiKey: "tvly-e2ee-rotated-key",
      });
      expect(saveRes.ok).toBe(true);
    });

    const beforeRotateRec = await storage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID);
    const beforeParsed = parseSyncedUserSettingsJson(beforeRotateRec?.settings_json);
    expect(beforeParsed?.research?.encryptedProviderVault?.tavily?.v).toBe(2);
    expect(beforeParsed?.research?.encryptedProviderVault?.tavily?.salt).toBe(initialSalt);

    // 3. Rotate login password -> atomically re-encrypts research vault with newVaultSalt
    await act(async () => {
      const changeRes = await result.current.handleChangePassword(
        "old-owner-password-123",
        "brand-new-owner-password-456",
      );
      expect(changeRes.ok).toBe(true);
    });

    expect(rotatedSettingsOnServer).toBeTruthy();
    expect(currentSalt).not.toBe(initialSalt);

    const afterRotateRec = await storage.getEntity("user_settings", DEFAULT_USER_SETTINGS_ID);
    const afterParsed = parseSyncedUserSettingsJson(afterRotateRec?.settings_json);
    const rotatedEnvelope = afterParsed?.research?.encryptedProviderVault?.tavily;
    expect(rotatedEnvelope?.v).toBe(2);
    expect(rotatedEnvelope?.salt).toBe(currentSalt);

    // 4. Verify rotated ciphertext decrypts cleanly with newly derived masterKey + rotated salt!
    const derivedNewKey = await deriveMasterKey("brand-new-owner-password-456", currentSalt);
    const decryptedPlaintext = await decryptSecretWithMasterKey(
      JSON.stringify(rotatedEnvelope),
      derivedNewKey,
      currentSalt,
    );
    expect(decryptedPlaintext).toBe("tvly-e2ee-rotated-key");
  });

  it("7. [R2 P0-2] uses live updated research API key & provider mid-turn (after clarify suspension) instead of stale turn-start context", async () => {
    const storage = new MemoryStorage({ clientId: "v12-r2-live-research-ctx" });
    await seedWorkspace(storage, "ws-v12-live-ctx", "动态搜索Key测试", [], []);

    const capturedTavilyKeys: string[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.tavily.com/search")) {
        const headers = new Headers(init?.headers);
        const authHeader = headers.get("Authorization") ?? "";
        const bearerKey = authHeader.replace(/^Bearer\s+/i, "").trim();
        if (bearerKey) {
          capturedTavilyKeys.push(bearerKey);
        }
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Live Key Doc",
                url: "https://example.com/live-key",
                content: "Verified with freshly updated key.",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    let capturedCtrl: BrainstormController | null = null;
    render(
      <App
        storage={storage}
        fetchImpl={mockFetch}
        initialWorkspaceId="ws-v12-live-ctx"
        onBrainstormControllerReady={(ctrl) => {
          capturedCtrl = ctrl;
        }}
      />,
    );
    await waitFor(() => {
      expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
        "workspace",
      );
      expect(capturedCtrl).toBeTruthy();
    });

    await openChatPanel();
    // 1. Save OLD key first
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        '[data-research-status-chip="true"]',
      ) as HTMLButtonElement,
    );
    const tavilyCard = await waitFor(() => {
      const card = document.querySelector<HTMLButtonElement>('[data-search-provider="tavily"]');
      expect(card).toBeTruthy();
      return card as HTMLButtonElement;
    });
    fireEvent.click(tavilyCard);
    fireEvent.change(
      document.querySelector<HTMLInputElement>(".research-settings__key-input") as HTMLInputElement,
      { target: { value: "tvly-old-stale-key" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => {
      expect(document.querySelector('[data-research-status="saved"]')).toBeTruthy();
    });

    // Capture a stale context snapshot before updating the key (simulating turn-start researchContextBase)
    const ctrlInternals = capturedCtrl as unknown as {
      researchRuntime?: {
        getContext?: (wsId: string) => Record<string, unknown>;
        webSearch?: (
          args: { query: string },
          ctx: Record<string, unknown>,
        ) => Promise<{ ok: boolean }>;
      };
    };
    const staleTurnStartCtx = ctrlInternals.researchRuntime?.getContext?.("ws-v12-live-ctx") ?? {};
    expect((staleTurnStartCtx.apiKeys as Record<string, string>)?.tavily).toBe(
      "tvly-old-stale-key",
    );

    // 2. Mid-turn (e.g. while clarify card is pending), user updates Tavily key to NEW key!
    fireEvent.change(
      document.querySelector<HTMLInputElement>(".research-settings__key-input") as HTMLInputElement,
      { target: { value: "tvly-fresh-updated-key" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
    await waitFor(() => {
      expect(document.querySelector('[data-research-status="saved"]')).toBeTruthy();
    });

    // 3. Invoke researchRuntime.webSearch with the STALE turn-start context + per-call httpFetch override
    const res = await ctrlInternals.researchRuntime?.webSearch?.(
      { query: "local-first architecture" },
      { ...staleTurnStartCtx, httpFetch: mockFetch },
    );
    expect(res?.ok).toBe(true);
    // Live updated key MUST win over staleTurnStartCtx.apiKeys!
    expect(capturedTavilyKeys).toEqual(["tvly-fresh-updated-key"]);
  });

  it("8. [R2 P1-6, P1-7, P2-5 & P2-8] enforces waiting_user_answer steering block, new-chat/historical/workspace isolation, Critic skip, and oversized/binary file rejection", async () => {
    const storage = new MemoryStorage({ clientId: "v12-r2-isolation-and-guards" });
    await seedWorkspace(storage, "ws-r2-a", "探索画布 A", [], []);
    await seedWorkspace(storage, "ws-r2-b", "探索画布 B", [], []);

    render(<App storage={storage} fetchImpl={createOfflineFetch()} initialWorkspaceId="ws-r2-a" />);
    await waitFor(() => {
      expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
        "workspace",
      );
    });

    const textarea = await openChatPanel();

    // 1. Oversized / binary file rejection displays inline monochrome error
    const fileInput = document.querySelector<HTMLInputElement>('[data-chat-file-input="true"]');
    expect(fileInput).toBeTruthy();
    const binaryFile = new File(
      [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01])],
      "photo.png",
      {
        type: "image/png",
      },
    );
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [binaryFile] } });
    await waitFor(() => {
      const errEl = document.querySelector<HTMLElement>('[data-chat-attach-error="true"]');
      expect(errEl).toBeTruthy();
    });
    const oversizedText = "x".repeat(600 * 1024);
    const hugeFile = new File([oversizedText], "huge.md", { type: "text/markdown" });
    fireEvent.change(fileInput as HTMLInputElement, { target: { files: [hugeFile] } });
    await waitFor(() => {
      const errEl = document.querySelector<HTMLElement>('[data-chat-attach-error="true"]');
      expect(errEl).toBeTruthy();
    });

    // 2. Switch to Explore mode and start a turn -> hits waiting_user_answer clarification card
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        '[data-agent-mode-option="explore"]',
      ) as HTMLButtonElement,
    );
    fireEvent.change(textarea, { target: { value: "深度对比 CRDT 与 OT 协同架构" } });
    fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-chat-send-btn="true"]') as HTMLButtonElement,
    );

    await waitFor(
      () => {
        expect(document.querySelector('[data-explore-clarify="open"]')).toBeTruthy();
      },
      { timeout: 5_000 },
    );

    // P1-6: While waiting_user_answer, steering button MUST NOT render and pressing Enter preserves draft + shows notice
    fireEvent.change(textarea, { target: { value: "挂起期误输入的纠偏文案" } });
    expect(document.querySelector('[data-chat-steer-btn="true"]')).toBeNull();
    fireEvent.keyDown(textarea, { key: "Enter" });
    await waitFor(() => {
      expect(document.querySelector('[data-chat-steering-notice="true"]')).toBeTruthy();
    });
    expect(textarea.value).toBe("挂起期误输入的纠偏文案");

    // 3. Complete clarification & verify Critic / explore turn completes cleanly
    fireEvent.click(
      document.querySelector<HTMLButtonElement>(
        ".explore-clarify-card__primary-btn",
      ) as HTMLButtonElement,
    );
    await waitFor(
      () => {
        expect(document.querySelector('[data-explore-progress="done"]')).toBeTruthy();
        expect(document.querySelector('[data-explore-clarify="collapsed"]')).toBeTruthy();
      },
      { timeout: 8_000 },
    );

    // 4. Click "新对话" -> clears live explore state & hides previous thread's resolved clarification from empty new thread!
    const newChatBtn = document.querySelector<HTMLButtonElement>('[data-chat-new-btn="true"]');
    expect(newChatBtn).toBeTruthy();
    fireEvent.click(newChatBtn as HTMLButtonElement);
    await waitFor(() => {
      expect(document.querySelector('[data-explore-clarify="open"]')).toBeNull();
      expect(document.querySelector('[data-explore-clarify="collapsed"]')).toBeNull();
      expect(document.querySelector('[data-explore-progress="live"]')).toBeNull();
      expect(document.querySelector('[data-explore-progress="done"]')).toBeNull();
    });

    // 5. Open "侧栏更多操作" -> "历史对话" -> switch to historical thread #1 ->
    //    verifies historical thread view hides live explore state per P1-7 isolation!
    const moreMenuBtn = document.querySelector<HTMLButtonElement>(
      'button[aria-label="侧栏更多操作"]',
    );
    expect(moreMenuBtn).toBeTruthy();
    fireEvent.click(moreMenuBtn as HTMLButtonElement);
    const historySubmenuBtn = await waitFor(() => {
      const btn = Array.from(
        document.querySelectorAll<HTMLButtonElement>(".popover-menu__item"),
      ).find((el) => el.textContent?.includes("历史对话"));
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(historySubmenuBtn);
    const historyItems = await waitFor(() => {
      const items = document.querySelectorAll<HTMLButtonElement>(".unified-panel__history-item");
      expect(items.length).toBeGreaterThanOrEqual(2);
      return items;
    });
    // Click historical thread #0 (previous explore turn)
    fireEvent.click(historyItems[0] as HTMLButtonElement);
    await waitFor(() => {
      expect(document.querySelector('[data-explore-progress="live"]')).toBeNull();
      expect(document.querySelector('[data-explore-clarify="open"]')).toBeNull();
    });

    // 6. Start a pending clarification on ws-r2-a, then navigate to Atlas -> enter ws-r2-b -> zero state leakage across workspaces!
    const newChatBtn2 = document.querySelector<HTMLButtonElement>('[data-chat-new-btn="true"]');
    expect(newChatBtn2).toBeTruthy();
    fireEvent.click(newChatBtn2 as HTMLButtonElement);
    const freshTextarea = await openChatPanel();
    fireEvent.change(freshTextarea, { target: { value: "工作区 A 独立探索主题" } });
    fireEvent.click(
      document.querySelector<HTMLButtonElement>('[data-chat-send-btn="true"]') as HTMLButtonElement,
    );
    await waitFor(
      () => {
        expect(document.querySelector('[data-explore-clarify="open"]')).toBeTruthy();
      },
      { timeout: 5_000 },
    );

    // Exit to Atlas, wait for portal transition to settle to "atlas", then enter ws-r2-b
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
      },
      { timeout: 4_000 },
    );
    const wsBCard = document.querySelector<HTMLElement>('[data-workspace-id="ws-r2-b"]');
    expect(wsBCard).toBeTruthy();
    fireEvent.click(wsBCard as HTMLElement);
    await waitFor(
      () => {
        expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
          "workspace",
        );
        expect(document.querySelector(".hud--crumb")?.textContent).toContain("探索画布 B");
      },
      { timeout: 4_000 },
    );

    await openChatPanel();
    // Workspace B MUST NOT show Workspace A's pending clarification or resolved clarifications!
    expect(document.querySelector('[data-explore-clarify="open"]')).toBeNull();
    expect(document.querySelector('[data-explore-clarify="collapsed"]')).toBeNull();
    expect(document.querySelector('[data-explore-progress="live"]')).toBeNull();
  });

  it("9. [R2 P1-6 & P2-5] renders single Critic skip button when expanded, disables on click, preserves draft on rejected steering, and fixes fast-mode streaming placeholder", () => {
    const onSkipExploreCritic = vi.fn();
    const onEnqueueSteering = vi.fn(() => false);
    const onDraftChange = vi.fn();

    const { rerender } = render(
      <BrainstormChatPanel
        workspaceId="ws-critic-ui"
        nodes={[]}
        messages={[]}
        streamingState={{
          turnId: "turn-critic-1",
          userMessageId: "u-1",
          assistantMessageId: "a-1",
          userContent: "探索主题",
          userReferencedNodeIds: [],
          chatText: "",
          appliedOpsCount: 5,
          totalOpsSeen: 5,
          status: "streaming",
          summary: null,
        }}
        selectedNode={null}
        pinnedFocusNodeId={null}
        onClearFocusNode={() => {}}
        availableModels={[]}
        selectedProfileId={null}
        selectedModel={null}
        onSelectModel={() => {}}
        onOpenModelSettings={() => {}}
        agentMode="explore"
        searchProvider="auto"
        savedSearchKeyProviders={[]}
        exploreProgress={{
          turnId: "turn-critic-1",
          mode: "explore",
          phase: "critic_self_check",
          steps: [
            { id: "orient", label: "思考探索框架", status: "done" },
            { id: "research", label: "联网搜索与资料阅读", status: "done" },
            { id: "build", label: "实时构建图谱节点", status: "done", metric: "+6 节点" },
            { id: "critic", label: "空间排布优化与自检", status: "active" },
          ],
          searchQueries: [],
          sourceDomains: [],
          createdNodeCount: 6,
          updatedNodeCount: 0,
          searchCount: 1,
          fetchedSourceCount: 2,
          researchDegraded: false,
        }}
        onSkipExploreCritic={onSkipExploreCritic}
        onEnqueueSteering={onEnqueueSteering}
        draftText="请补充风险分析"
        onDraftChange={onDraftChange}
        referencedNodeIds={[]}
        onReferencedNodeIdsChange={() => {}}
        isMobile={false}
        compactMobileMode={false}
        canUndoMessage={() => false}
        canRedoMessage={() => false}
        onSendMessage={() => true}
        onStopStreaming={() => {}}
        onRetryTurn={() => {}}
        onUndoMessage={() => {}}
        onRedoMessage={() => {}}
        onLocateNode={() => {}}
        onLocateNodes={() => {}}
        onOpenCard={() => {}}
      />,
    );

    // P2-5: formatSearchChipLabels("auto") with empty savedSearchKeyProviders shows 缺 Key distinctly
    const chip = document.querySelector<HTMLButtonElement>('[data-research-status-chip="true"]');
    expect(chip?.textContent).toContain("自动联网 · 缺 Key");

    // P2-5: Only ONE Critic skip button rendered when expanded, and clicking disables immediately!
    const skipButtons = document.querySelectorAll<HTMLButtonElement>(
      '[data-explore-skip-critic="true"]',
    );
    expect(skipButtons.length).toBe(1);
    const skipBtn = skipButtons[0] as HTMLButtonElement;
    expect(skipBtn.disabled).toBe(false);
    fireEvent.click(skipBtn);
    expect(onSkipExploreCritic).toHaveBeenCalledTimes(1);
    expect(skipBtn.disabled).toBe(true);
    // Second click must NOT invoke handler again
    fireEvent.click(skipBtn);
    expect(onSkipExploreCritic).toHaveBeenCalledTimes(1);

    // P1-6: Clicking steer when onEnqueueSteering returns false shows monochrome inline notice & preserves draft (onDraftChange("") NOT called!)
    const steerBtn = document.querySelector<HTMLButtonElement>('[data-chat-steer-btn="true"]');
    expect(steerBtn).toBeTruthy();
    fireEvent.click(steerBtn as HTMLButtonElement);
    expect(onEnqueueSteering).toHaveBeenCalledWith("请补充风险分析");
    expect(onDraftChange).not.toHaveBeenCalledWith("");
    expect(document.querySelector('[data-chat-steering-notice="true"]')).toBeTruthy();

    // P1-6: Fast-mode streaming placeholder must NOT say "探索进行中"
    rerender(
      <BrainstormChatPanel
        workspaceId="ws-critic-ui"
        nodes={[]}
        messages={[]}
        streamingState={{
          turnId: "turn-fast-1",
          userMessageId: "u-2",
          assistantMessageId: "a-2",
          userContent: "快速整理",
          userReferencedNodeIds: [],
          chatText: "",
          appliedOpsCount: 0,
          totalOpsSeen: 0,
          status: "streaming",
          summary: null,
        }}
        selectedNode={null}
        pinnedFocusNodeId={null}
        onClearFocusNode={() => {}}
        availableModels={[]}
        selectedProfileId={null}
        selectedModel={null}
        onSelectModel={() => {}}
        onOpenModelSettings={() => {}}
        agentMode="fast"
        searchProvider="auto"
        savedSearchKeyProviders={["tavily"]}
        exploreProgress={null}
        draftText=""
        onDraftChange={onDraftChange}
        referencedNodeIds={[]}
        onReferencedNodeIdsChange={() => {}}
        isMobile={false}
        compactMobileMode={false}
        canUndoMessage={() => false}
        canRedoMessage={() => false}
        onSendMessage={() => true}
        onStopStreaming={() => {}}
        onRetryTurn={() => {}}
        onUndoMessage={() => {}}
        onRedoMessage={() => {}}
        onLocateNode={() => {}}
        onLocateNodes={() => {}}
        onOpenCard={() => {}}
      />,
    );
    const fastInput = document.querySelector<HTMLTextAreaElement>('[data-brainstorm-input="true"]');
    expect(fastInput?.placeholder).not.toContain("探索进行中");
    const chipWithKey = document.querySelector<HTMLButtonElement>(
      '[data-research-status-chip="true"]',
    );
    expect(chipWithKey?.textContent).toContain("自动联网");
    expect(chipWithKey?.textContent).not.toContain("缺 Key");
  });

  it("10. [R3 P1-1] keeps 28px collapsed clarification summary bar immediately visible during active streaming (before turn_completed) on submit & skip, and hides it after New Chat", async () => {
    const storage = new MemoryStorage({ clientId: "v12-r3-clarify-live-bar" });
    await seedWorkspace(storage, "ws-r3-clarify-live", "澄清折叠条流式可见测试", [], []);

    let capturedCtrl: BrainstormController | null = null;
    render(
      <App
        storage={storage}
        fetchImpl={createOfflineFetch()}
        initialWorkspaceId="ws-r3-clarify-live"
        onBrainstormControllerReady={(ctrl) => {
          capturedCtrl = ctrl;
        }}
      />,
    );

    await waitFor(() => {
      expect(document.querySelector(".spatial-root")?.getAttribute("data-view-mode")).toBe(
        "workspace",
      );
      expect(capturedCtrl).toBeTruthy();
    });

    const ctrl = capturedCtrl as unknown as BrainstormController;
    const completedTurnIds = new Set<string>();
    const unsubscribe = ctrl.subscribe((event) => {
      if (event.type === "turn_completed") {
        completedTurnIds.add(event.turnId);
      }
    });

    try {
      const textarea = await openChatPanel();
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-agent-mode-option="explore"]',
        ) as HTMLButtonElement,
      );

      // Case A: Submit clarification -> collapsed 28px bar MUST be immediately visible BEFORE turn_completed
      fireEvent.change(textarea, { target: { value: "深度分析本地优先图谱交互架构" } });
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-chat-send-btn="true"]',
        ) as HTMLButtonElement,
      );

      const clarifyCardSubmit = await waitFor(
        () => {
          const card = document.querySelector<HTMLElement>('[data-explore-clarify="open"]');
          expect(card).toBeTruthy();
          return card as HTMLElement;
        },
        { timeout: 5_000 },
      );

      const confirmBtn = clarifyCardSubmit.querySelector<HTMLButtonElement>(
        ".explore-clarify-card__primary-btn",
      );
      expect(confirmBtn).toBeTruthy();
      fireEvent.click(confirmBtn as HTMLButtonElement);

      // Assert synchronously right after submit, while streaming is still in progress and before turn_completed
      expect(ctrl.isStreaming("ws-r3-clarify-live")).toBe(true);
      expect(completedTurnIds.size).toBe(0);
      expect(document.querySelector('[data-explore-progress="done"]')).toBeNull();
      expect(document.querySelector('[data-explore-clarify="open"]')).toBeNull();
      const collapsedAfterSubmit = document.querySelector<HTMLElement>(
        '[data-explore-clarify="collapsed"]',
      );
      expect(collapsedAfterSubmit).toBeTruthy();
      expect(collapsedAfterSubmit?.getAttribute("data-explore-clarify-skipped")).toBe("false");
      expect(collapsedAfterSubmit?.textContent).toContain("已确认");

      // Click "新对话" -> summary bar is immediately hidden and stays hidden after abort settles
      const newChatBtn1 = document.querySelector<HTMLButtonElement>('[data-chat-new-btn="true"]');
      expect(newChatBtn1).toBeTruthy();
      fireEvent.click(newChatBtn1 as HTMLButtonElement);
      expect(document.querySelector('[data-explore-clarify="collapsed"]')).toBeNull();
      await waitFor(
        () => {
          expect(ctrl.isStreaming("ws-r3-clarify-live")).toBe(false);
        },
        { timeout: 5_000 },
      );
      expect(document.querySelector('[data-explore-clarify="collapsed"]')).toBeNull();

      // Case B: Skip clarification -> collapsed 28px bar MUST also be immediately visible BEFORE turn_completed
      const completedCountBeforeSkip = completedTurnIds.size;
      const freshTextarea = await openChatPanel();
      fireEvent.change(freshTextarea, { target: { value: "调研 WebAssembly 离线计算生态" } });
      fireEvent.click(
        document.querySelector<HTMLButtonElement>(
          '[data-chat-send-btn="true"]',
        ) as HTMLButtonElement,
      );

      const skipBtn = await waitFor(
        () => {
          const btn = document.querySelector<HTMLButtonElement>(".explore-clarify-card__skip-btn");
          expect(btn).toBeTruthy();
          return btn as HTMLButtonElement;
        },
        { timeout: 5_000 },
      );
      fireEvent.click(skipBtn);

      // Assert synchronously right after skip, while streaming is still in progress and before turn_completed
      expect(ctrl.isStreaming("ws-r3-clarify-live")).toBe(true);
      expect(completedTurnIds.size).toBe(completedCountBeforeSkip);
      expect(document.querySelector('[data-explore-progress="done"]')).toBeNull();
      expect(document.querySelector('[data-explore-clarify="open"]')).toBeNull();
      const collapsedAfterSkip = document.querySelector<HTMLElement>(
        '[data-explore-clarify="collapsed"][data-explore-clarify-skipped="true"]',
      );
      expect(collapsedAfterSkip).toBeTruthy();

      // Click "新对话" -> summary bar is no longer visible
      const newChatBtn2 = document.querySelector<HTMLButtonElement>('[data-chat-new-btn="true"]');
      expect(newChatBtn2).toBeTruthy();
      fireEvent.click(newChatBtn2 as HTMLButtonElement);
      expect(document.querySelector('[data-explore-clarify="collapsed"]')).toBeNull();
      await waitFor(
        () => {
          expect(ctrl.isStreaming("ws-r3-clarify-live")).toBe(false);
        },
        { timeout: 5_000 },
      );
      expect(document.querySelector('[data-explore-clarify="collapsed"]')).toBeNull();
    } finally {
      unsubscribe();
    }
  });
});
