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

    render(
      <App
        storage={storage}
        fetchImpl={createOfflineFetch()}
        initialWorkspaceId="ws-v12-explore"
      />,
    );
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
      expect(document.querySelectorAll("[data-explore-step]").length).toBe(4);
    });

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
});
