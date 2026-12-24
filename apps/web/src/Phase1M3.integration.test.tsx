import type { SyncProviderProfileRecord } from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { beginOpenRouterOAuth, OPENROUTER_KEY_EXCHANGE_URL } from "./adapters/model/index.js";
import { StreamCoordinator } from "./stream/streamCoordinator.js";
import { SyncEngine } from "./sync/syncEngine.js";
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

function openSettingsTab(name: RegExp | string) {
  if (!screen.queryByRole("dialog", { name: "设置" })) {
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
  }
  fireEvent.click(screen.getByRole("tab", { name }));
}

function getActiveModelAttr(): string | null {
  return document.querySelector("[data-active-model]")?.getAttribute("data-active-model") ?? null;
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

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "paper";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Phase 1 M3 UI end-to-end integration", () => {
  it("hydrates from StorageAdapter, persists edits across unmount/remount, and supports blank workspace & demo reset", async () => {
    const storage = new MemoryStorage({ clientId: "client-reload-test" });
    const offlineFetch = createOfflineFetch();

    // 1. First mount: empty storage seeds demo dataset
    const first = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={offlineFetch} />,
    );

    // Wait for initial demo seed to settle
    await waitFor(async () => {
      const ws = await storage.listEntities("workspaces");
      expect(ws.length).toBeGreaterThan(0);
    });

    // Edit NoteCard title & content via unified single-zone Markdown editor
    const noteCardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    expect(noteCardD).toBeTruthy();
    fireEvent.doubleClick(noteCardD);
    const noteEditor = screen.getByRole("textbox", { name: "笔记内容" });
    fireEvent.change(noteEditor, {
      target: { value: "持久化观察标题\n\n刷新后依然存在的笔记正文。" },
    });
    fireEvent.keyDown(noteEditor, { key: "Escape" });

    // Cycle a timeline checkbox (todo -> doing)
    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement);
    const todoCheckbox = screen.getByRole("checkbox", { name: /设计番茄钟对照实验/ });
    fireEvent.click(todoCheckbox);
    expect(todoCheckbox.getAttribute("aria-checked")).toBe("mixed");

    // Verify mutations were written to StorageAdapter
    await waitFor(async () => {
      const noteRec = await storage.getEntity("nodes", "D");
      expect(noteRec?.title).toBe("持久化观察标题");
      expect(noteRec?.content).toBe("刷新后依然存在的笔记正文。");
    });

    // 2. Unmount and remount against the SAME storage -> edits must survive reload without demo overwrite!
    first.unmount();

    const second = render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={offlineFetch} />,
    );

    await waitFor(() => {
      const reloadedCardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
      expect(reloadedCardD?.textContent).toContain("持久化观察标题");
    });
    const reloadedCardD = document.querySelector('[data-node-id="D"]') as HTMLElement;
    expandCardOnCanvas(reloadedCardD);
    expect(reloadedCardD?.textContent).toContain("刷新后依然存在的笔记正文。");
    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement);
    const reloadedCheckbox = screen.getByRole("checkbox", { name: /设计番茄钟对照实验/ });
    expect(reloadedCheckbox.getAttribute("aria-checked")).toBe("mixed");

    // 3. Settings Data tab: create blank workspace canvas & reset demo dataset
    openSettingsTab(/^数据$/);
    const blankNameInput = screen.getByRole("textbox", { name: "空白画布名称" });
    fireEvent.change(blankNameInput, { target: { value: "全新研究空白画布" } });
    fireEvent.click(screen.getByRole("button", { name: "新建空白画布" }));

    await waitFor(async () => {
      const workspaces = await storage.listEntities("workspaces");
      expect(workspaces.some((w) => w.title === "全新研究空白画布")).toBe(true);
    });

    // Reset demo knowledge network (inline confirmation)
    openSettingsTab(/^数据$/);
    fireEvent.click(screen.getByRole("button", { name: "重置演示知识网络" }));
    fireEvent.click(screen.getByRole("button", { name: "确认重置演示数据" }));

    await waitFor(async () => {
      const noteRec = await storage.getEntity("nodes", "D");
      expect(noteRec?.title).toBe("我的观察");
    });

    second.unmount();
  });

  it("configures BYOK models, streams 2 concurrent branches via StreamCoordinator, aborts one independently, shows collapsible thinking, and supports retry/model switch", async () => {
    const storage = new MemoryStorage({ clientId: "client-stream-test" });

    const streamControls: Array<{
      prompt: string;
      model: string;
      sse: ReturnType<typeof createControlledSseStream>;
      aborted: boolean;
    }> = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response("<html>static</html>", {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (url.includes("/chat/completions")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          model?: string;
          messages?: Array<{ role: string; content: string }>;
        };
        const lastUserMsg = body.messages?.[body.messages.length - 1]?.content ?? "";
        const sse = createControlledSseStream();
        const entry = {
          prompt: lastUserMsg,
          model: body.model ?? "",
          sse,
          aborted: false,
        };
        streamControls.push(entry);
        init?.signal?.addEventListener("abort", () => {
          entry.aborted = true;
        });
        return new Response(sse.stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={mockFetch} />);

    // Wait for initial same-origin auth probe to settle (unreachable -> reveals HUD)
    await screen.findByRole("button", { name: "设置" });

    // Confirm Demo active model state before configuring real models (no Demo card badge per v0.1.1)
    expect(getActiveModelAttr()).toBe("Demo");

    // Open Unified Settings Modal -> Models tab
    openSettingsTab(/^模型$/);
    expect(screen.getByRole("dialog", { name: "设置" })).toBeTruthy();

    // Escape inside open Settings modal closes modal WITHOUT exiting child workspace!
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "设置" })).toBeNull();
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // Reopen Settings modal and save Primary & Secondary BYOK profiles
    openSettingsTab(/^模型$/);
    fireEvent.change(screen.getByRole("textbox", { name: "配置名称" }), {
      target: { value: "Primary OpenAI" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "默认模型" }), {
      target: { value: "gpt-4o-mini" },
    });
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "sk-primary-real-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(async () => {
      const profiles = await storage.listEntities("provider_profiles");
      expect(profiles).toHaveLength(1);
      // Plaintext secret NEVER stored in provider_profiles!
      expect(JSON.stringify(profiles[0])).not.toContain("sk-primary-real-secret");
      expect(profiles[0]?.sync_scope).toBe("local_only");
      expect(await storage.getLocalSecret(profiles[0]?.id ?? "")).toBe("sk-primary-real-secret");
    });

    // Add a second profile for model switching
    fireEvent.change(screen.getByRole("textbox", { name: "配置名称" }), {
      target: { value: "DeepSeek Reasoner" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "默认模型" }), {
      target: { value: "deepseek-r1" },
    });
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "sk-secondary-secret" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(async () => {
      const profiles = await storage.listEntities("provider_profiles");
      expect(profiles).toHaveLength(2);
    });

    // Close Settings Modal
    fireEvent.click(screen.getByRole("button", { name: "关闭设置" }));

    // Spawn 2 concurrent follow-up branches from card A via UnifiedRightPanel bottom composer
    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    const composer1 = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    fireEvent.change(composer1, { target: { value: "真实分支一：会被手动停止" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    openCardInSidebar(document.querySelector('[data-node-id="A"]') as HTMLElement);
    const composer2 = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    fireEvent.change(composer2, { target: { value: "真实分支二：带思考过程并完成" } });
    fireEvent.click(document.querySelector('[data-followup-send-btn="true"]') as HTMLButtonElement);

    // Wait for BOTH real concurrent SSE requests to start
    await waitFor(() => {
      expect(streamControls).toHaveLength(2);
    });

    const firstStream = streamControls[0];
    const secondStream = streamControls[1];
    expect(firstStream).toBeDefined();
    expect(secondStream).toBeDefined();

    // Emit partial delta on branch 1 and thinking + delta on branch 2
    act(() => {
      firstStream?.sse.pushData({ choices: [{ delta: { content: "分支一部分内容…" } }] });
      secondStream?.sse.pushData({
        choices: [
          { delta: { reasoning_content: "先分析核心变量再归纳。", content: "分支二完整答案。" } },
        ],
      });
    });

    const allCards = Array.from(document.querySelectorAll<HTMLElement>("[data-node-id]"));
    const branch1Card = allCards.find((el) => el.textContent?.includes("真实分支一"));
    const branch2Card = allCards.find((el) => el.textContent?.includes("真实分支二"));
    expect(branch1Card).toBeTruthy();
    expect(branch2Card).toBeTruthy();

    expandCardOnCanvas(branch2Card as HTMLElement);
    await waitFor(() => {
      expect(branch2Card?.textContent).toContain("分支二完整答案");
    });

    // Click 「■ 停止」 on branch 1 ONLY
    expandCardOnCanvas(branch1Card as HTMLElement);
    const stopBtn1 = branch1Card?.querySelector<HTMLButtonElement>("[data-stop-stream-btn]");
    expect(stopBtn1).toBeTruthy();
    fireEvent.click(stopBtn1 as HTMLButtonElement);

    // Branch 1 aborts, while sibling branch 2 is NOT aborted and completes cleanly!
    await waitFor(() => {
      expect(firstStream?.aborted).toBe(true);
      expect(branch1Card?.getAttribute("data-ai-status")).toBe("aborted");
    });
    expect(secondStream?.aborted).toBe(false);

    act(() => {
      secondStream?.sse.close();
    });

    await waitFor(() => {
      expect(branch2Card?.getAttribute("data-ai-status")).toBe("completed");
    });

    // Verify collapsible thinking toggle on branch 2 inside UnifiedRightPanel Detail tab
    openCardInSidebar(branch2Card as HTMLElement);
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    expect(panel).toBeTruthy();
    const toggleThinkingBtn = Array.from(panel.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("思考过程"),
    );
    expect(toggleThinkingBtn).toBeTruthy();
    expect(screen.queryByText("先分析核心变量再归纳。")).toBeNull();
    fireEvent.click(toggleThinkingBtn as HTMLButtonElement);
    expect(screen.getByText("先分析核心变量再归纳。")).toBeTruthy();

    // Switch model on aborted branch 1 to DeepSeek Reasoner via UnifiedRightPanel Settings tab and verify regeneration preserves original prompt!
    openCardInSidebar(branch1Card as HTMLElement);
    const panel1 = document.querySelector<HTMLElement>(
      '[data-unified-panel="true"]',
    ) as HTMLElement;
    fireEvent.click(within(panel1).getByRole("tab", { name: "样式" }));
    const modelSelect = within(panel1).getByLabelText("卡片模型") as HTMLSelectElement;
    const deepseekOpt = Array.from(modelSelect.options).find((o) =>
      o.textContent?.includes("DeepSeek Reasoner"),
    );
    expect(deepseekOpt).toBeTruthy();
    fireEvent.change(modelSelect, { target: { value: deepseekOpt?.value ?? "" } });
    fireEvent.click(within(panel1).getByRole("button", { name: "重新回答" }));

    await waitFor(() => {
      expect(streamControls).toHaveLength(3);
    });
    const retryStream = streamControls[2];
    expect(retryStream?.model).toBe("deepseek-r1");
    expect(retryStream?.prompt).toContain("真实分支一：会被手动停止");

    act(() => {
      retryStream?.sse.pushData({ choices: [{ delta: { content: "切换模型后的新结论。" } }] });
      retryStream?.sse.close();
    });

    await waitFor(() => {
      expect(branch1Card?.getAttribute("data-ai-status")).toBe("completed");
    });
    fireEvent.click(within(panel1).getByRole("tab", { name: "详情" }));
    await waitFor(() => {
      expect(panel1.textContent).toContain("切换模型后的新结论。");
    });
  });

  it("encrypts API key automatically via login master key into provider_profiles and auto-decrypts on another device with zero second passphrase", async () => {
    const deviceAStorage = new MemoryStorage({ clientId: "device-a" });
    const vaultSalt = "MDEyMzQ1Njc4OWFiY2RlZg==";
    let authenticated = false;

    const cloudFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated,
            hasEnvPassword: false,
            hasUsername: true,
            username: authenticated ? "fang" : null,
            vaultSalt: authenticated ? vaultSalt : null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/api/auth/login") && init?.method === "POST") {
        authenticated = true;
        return new Response(
          JSON.stringify({
            ok: true,
            expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
            hasUsername: true,
            username: "fang",
            vaultSalt,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/pull")) {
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
              user_settings: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/push")) {
        return new Response(JSON.stringify({ serverSeq: 1, accepted: [], conflicts: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const first = render(<App storage={deviceAStorage} fetchImpl={cloudFetch} />);

    // Log in via AuthGate on Device A
    await waitFor(() => {
      expect(screen.getByLabelText("账号")).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "fang" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "login-pass-2026" } });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "设置" })).toBeTruthy();
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
    });

    openSettingsTab(/^模型$/);
    // Legacy separate E2EE passphrase box is GONE in v0.3
    expect(screen.queryByLabelText("端到端加密口令")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "配置名称" }), {
      target: { value: "E2EE Anthropic" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: "模型协议类型" }), {
      target: { value: "anthropic" },
    });
    fireEvent.change(screen.getByLabelText("API Key"), {
      target: { value: "sk-ant-super-secret-e2ee" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    let syncedProfileRecord: SyncProviderProfileRecord | undefined;
    await waitFor(async () => {
      const profiles = await deviceAStorage.listEntities("provider_profiles");
      expect(profiles).toHaveLength(1);
      syncedProfileRecord = profiles[0];
      expect(syncedProfileRecord?.sync_scope).toBe("cloud");
      expect(syncedProfileRecord?.encrypted_secret).not.toBeNull();
      expect(JSON.stringify(syncedProfileRecord)).not.toContain("sk-ant-super-secret-e2ee");
    });
    first.unmount();

    // Simulate Device B receiving only the synced encrypted profile (no local secret yet)
    authenticated = false;
    const deviceBStorage = new MemoryStorage({ clientId: "device-b" });
    await deviceBStorage.applyRemoteChanges({
      provider_profiles: syncedProfileRecord ? [syncedProfileRecord] : [],
    });

    const second = render(<App storage={deviceBStorage} fetchImpl={cloudFetch} />);
    await waitFor(() => {
      expect(screen.getByLabelText("账号")).toBeTruthy();
    });
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "fang" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "login-pass-2026" } });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));

    await waitFor(async () => {
      const decrypted = await deviceBStorage.getLocalSecret(syncedProfileRecord?.id ?? "");
      expect(decrypted).toBe("sk-ant-super-secret-e2ee");
    });
    second.unmount();
  });

  it("handles /oauth/openrouter callback on boot, stores scoped key in local_secrets, and strips query params", async () => {
    const storage = new MemoryStorage({ clientId: "client-oauth-test" });

    const { state } = await beginOpenRouterOAuth({
      callbackUrl: "https://brain.example.com/oauth/openrouter",
      profileId: "prof-openrouter-test",
    });

    window.history.replaceState(
      {},
      "",
      `/oauth/openrouter?code=or-auth-code-99&state=${encodeURIComponent(state)}`,
    );

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === OPENROUTER_KEY_EXCHANGE_URL) {
        return new Response(JSON.stringify({ key: "sk-or-v1-scoped-token" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App storage={storage} fetchImpl={mockFetch} />);

    await waitFor(async () => {
      expect(await storage.getLocalSecret("prof-openrouter-test")).toBe("sk-or-v1-scoped-token");
    });

    // Query params stripped cleanly via window.history.replaceState
    expect(window.location.pathname).toBe("/");
    expect(window.location.search).toBe("");

    // Profile exists in local storage with zero plaintext key
    const profile = await storage.getEntity("provider_profiles", "prof-openrouter-test");
    expect(profile?.adapter_kind).toBe("openrouter_oauth");
    expect(JSON.stringify(profile)).not.toContain("sk-or-v1-scoped-token");
  });

  it("handles silent offline mode, cloud setup & login flows, and cleans up SyncEngine & StreamCoordinator on unmount", async () => {
    // 1. Silent offline mode when /api/auth/status fails
    const offlineStorage = new MemoryStorage();
    const failingFetch = vi.fn(async () => {
      throw new Error("Network unreachable");
    }) as unknown as typeof fetch;

    const offlineApp = render(<App storage={offlineStorage} fetchImpl={failingFetch} />);
    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="local_only"]')).toBeTruthy();
    });
    expect(screen.queryByRole("alert")).toBeNull();
    offlineApp.unmount();

    // 2. Cloud setup (initialized: false) -> AuthGate setup -> SyncEngine active -> logout -> login -> unmount cleanup
    const cloudStorage = new MemoryStorage();
    let initialized = false;
    let authenticated = false;
    let hasUsername = false;
    let username: string | null = null;

    const cloudFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({
            initialized,
            authenticated,
            hasEnvPassword: false,
            hasUsername,
            username: authenticated ? username : null,
            vaultSalt: null,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (url.endsWith("/api/auth/setup") && init?.method === "POST") {
        const parsed = JSON.parse(String(init.body ?? "{}")) as { username?: string };
        initialized = true;
        authenticated = true;
        hasUsername = Boolean(parsed.username);
        username = parsed.username ?? null;
        return new Response(
          JSON.stringify({
            ok: true,
            expiresAt: Date.now() + 60_000,
            hasUsername,
            username,
          }),
          {
            status: 201,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (url.endsWith("/api/auth/login") && init?.method === "POST") {
        authenticated = true;
        return new Response(
          JSON.stringify({
            ok: true,
            expiresAt: Date.now() + 60_000,
            hasUsername,
            username,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (url.endsWith("/api/auth/logout") && init?.method === "POST") {
        authenticated = false;
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/sync/pull")) {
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
              user_settings: [],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/sync/push")) {
        return new Response(JSON.stringify({ serverSeq: 1, accepted: [], conflicts: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const stopSpy = vi.spyOn(SyncEngine.prototype, "stop");
    const disposeSpy = vi.spyOn(StreamCoordinator.prototype, "dispose");

    const cloudApp = render(<App storage={cloudStorage} fetchImpl={cloudFetch} />);

    // Initially shows AuthGate first-time setup card
    await waitFor(() => {
      expect(screen.getByText("创建你的空间")).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "fang" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "my-strong-pass-123" } });
    fireEvent.change(screen.getByLabelText("确认密码"), {
      target: { value: "my-strong-pass-123" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建并开始同步" }));

    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
    });

    // Logout from Settings -> 同步与安全 stops SyncEngine and returns to AuthGate Login card
    openSettingsTab(/同步与安全/);
    fireEvent.click(screen.getByRole("button", { name: "退出" }));
    fireEvent.click(screen.getByRole("button", { name: "确认退出" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "登录" })).toBeTruthy();
      expect(stopSpy).toHaveBeenCalled();
    });

    // Login restarts SyncEngine
    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "fang" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "my-strong-pass-123" } });
    fireEvent.click(screen.getByRole("button", { name: "登录" }));
    await waitFor(() => {
      expect(document.querySelector('[data-sync-indicator="idle"]')).toBeTruthy();
    });

    const stopCountBeforeUnmount = stopSpy.mock.calls.length;
    const disposeCountBeforeUnmount = disposeSpy.mock.calls.length;
    cloudApp.unmount();
    expect(stopSpy.mock.calls.length).toBeGreaterThan(stopCountBeforeUnmount);
    expect(disposeSpy.mock.calls.length).toBeGreaterThan(disposeCountBeforeUnmount);
  });

  it("supports full TimelineTaskCard editing with ratio clamping, Escape isolation, and storage persistence", async () => {
    const storage = new MemoryStorage();
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(async () => {
      expect(await storage.getEntity("nodes", "E")).not.toBeNull();
    });

    // 1. Add a new task with out-of-range ratios (startRatio=0.99, endRatio=1.5)
    expandCardOnCanvas(document.querySelector<HTMLElement>('[data-node-id="E"]') as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "+ 任务" }));
    const titleInput = screen.getByRole("textbox", { name: "新任务标题" });
    fireEvent.change(titleInput, { target: { value: "边界比例测试任务" } });
    fireEvent.change(screen.getByLabelText("新任务开始比例"), { target: { value: "0.99" } });
    fireEvent.change(screen.getByLabelText("新任务结束比例"), { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(screen.getByText("边界比例测试任务")).toBeTruthy();

    await waitFor(async () => {
      const rec = await storage.getEntity("nodes", "E");
      const parsed = JSON.parse(rec?.timeline_json ?? "{}") as {
        items: Array<{ title: string; startRatio: number; endRatio: number }>;
      };
      const added = parsed.items.find((i) => i.title === "边界比例测试任务");
      expect(added).toBeDefined();
      expect(added?.startRatio).toBeLessThanOrEqual(0.95);
      expect(added?.endRatio).toBeLessThanOrEqual(1);
      expect((added?.endRatio ?? 0) > (added?.startRatio ?? 1)).toBe(true);
    });

    // 2. Open inline edit via double-clicking task label, press Escape inside input -> must NOT exit child workspace!
    fireEvent.doubleClick(screen.getByRole("button", { name: "边界比例测试任务" }));
    const editTitleInput = screen.getByRole("textbox", { name: "编辑任务标题" });
    editTitleInput.focus();
    fireEvent.keyDown(editTitleInput, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "编辑任务标题" })).toBeNull();
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    // 3. Edit title and save
    fireEvent.doubleClick(screen.getByRole("button", { name: "边界比例测试任务" }));
    fireEvent.change(screen.getByRole("textbox", { name: "编辑任务标题" }), {
      target: { value: "已重命名任务" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("已重命名任务")).toBeTruthy();

    // 4. Delete task and confirm persisted
    fireEvent.click(screen.getByRole("button", { name: "删除任务 已重命名任务" }));
    expect(screen.queryByText("已重命名任务")).toBeNull();

    await waitFor(async () => {
      const rec = await storage.getEntity("nodes", "E");
      const parsed = JSON.parse(rec?.timeline_json ?? "{}") as {
        items: Array<{ title: string }>;
      };
      expect(parsed.items.some((i) => i.title === "已重命名任务")).toBe(false);
    });
  });

  it("connects workspace cards via unified edge-connect: manual connections ALWAYS persist as cross_link (never branch)", async () => {
    const storage = new MemoryStorage();
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(async () => {
      const edges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      expect(edges.length).toBeGreaterThanOrEqual(4);
    });

    const cardA = document.querySelector('[data-node-id="A"]') as HTMLElement;
    const cardB = document.querySelector('[data-node-id="B"]') as HTMLElement;
    const cardF = document.querySelector('[data-node-id="F"]') as HTMLElement;
    expect(cardA && cardB && cardF).toBeTruthy();

    // Wait for RAF to apply initial workspace camera transform to the world container
    await waitFor(() => {
      const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
      expect(worldEl?.style.transform).toContain("translate(");
    });

    const getCardScreenRect = (el: HTMLElement) => {
      const worldEl = document.querySelector(".workspace-layer .world-container") as HTMLElement;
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

    const connectByEdgeDrag = async (srcEl: HTMLElement, dstEl: HTMLElement) => {
      const srcRect = getCardScreenRect(srcEl);
      const dstRect = getCardScreenRect(dstEl);
      const srcX = srcRect.right + 3;
      const srcY = srcRect.top + srcRect.height / 2;
      const dstX = dstRect.left - 3;
      const dstY = dstRect.top + dstRect.height / 2;
      // Hover outer edge for >60ms dwell so hotspot activates, then press-drag to target
      fireEvent.pointerMove(document, { clientX: srcX, clientY: srcY, buttons: 0 });
      await new Promise((r) => setTimeout(r, 75));
      fireEvent.pointerMove(document, { clientX: srcX, clientY: srcY, buttons: 0 });
      fireEvent.pointerDown(document, {
        clientX: srcX,
        clientY: srcY,
        button: 0,
        buttons: 1,
      });
      fireEvent.pointerMove(document, { clientX: dstX, clientY: dstY, buttons: 1 });
      fireEvent.pointerUp(document, { clientX: dstX, clientY: dstY, button: 0, buttons: 0 });
    };

    // 1. Cyclic F -> A (since A -> C -> F exists) MUST gracefully downgrade to kind: "cross_link" (never 400!)
    await connectByEdgeDrag(cardF, cardA);

    await waitFor(async () => {
      const edges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      expect(
        edges.some(
          (e) => e.kind === "cross_link" && e.source_node_id === "F" && e.target_node_id === "A",
        ),
      ).toBe(true);
    });
    expect(screen.queryByRole("alert")).toBeNull();

    // 2. Acyclic B -> F MUST ALSO persist as kind: "cross_link" (Designer §4.6 / P1-10: manual connect never creates branch)
    await connectByEdgeDrag(cardB, cardF);

    await waitFor(async () => {
      const edges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      expect(
        edges.some(
          (e) => e.kind === "cross_link" && e.source_node_id === "B" && e.target_node_id === "F",
        ),
      ).toBe(true);
      expect(
        edges.some(
          (e) => e.kind === "branch" && e.source_node_id === "B" && e.target_node_id === "F",
        ),
      ).toBe(false);
    });

    // 3. Re-connecting an already connected pair (F -> B in reverse) MUST deduplicate and NOT create a duplicate edge!
    const countBeforeDup = (await storage.listEntities("edges", { workspaceId: "ws-hub-0" }))
      .length;
    await connectByEdgeDrag(cardF, cardB);
    await new Promise((r) => setTimeout(r, 40));
    const countAfterDup = (await storage.listEntities("edges", { workspaceId: "ws-hub-0" })).length;
    expect(countAfterDup).toBe(countBeforeDup);
  });
});
