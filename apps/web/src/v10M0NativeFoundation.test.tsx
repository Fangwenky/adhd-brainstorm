import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { executeStreamingFetch, shouldDefaultUseProxyForUrl } from "./adapters/model/common.js";
import {
  DEPLOY_DOCS_URL,
  NativeConnectGate,
  NativeMergeConfirmDialog,
} from "./components/NativeConnectGate.js";
import { SettingsModal } from "./components/SettingsModal.js";
import { SpatialApp } from "./components/SpatialApp.js";
import {
  clearBoundServerConfig,
  flushServerConfigBackupForTest,
  hydrateServerConfigFromNative,
  loadServerConfigSync,
  NATIVE_SERVER_CONFIG_SECURE_KEY,
  normalizeServerUrlInput,
  recordRecentServerUrl,
  removeRecentServerUrl,
  SERVER_CONFIG_STORAGE_KEY,
  setPersistedApiBaseUrl,
} from "./persistence/serverConfigStore.js";
import {
  __resetNativeRuntimeForTest,
  __resetPlatformBridgeForTest,
  __setNativeRuntimeOverrideForTest,
  __setPlatformBridgeForTest,
  createTauriPlatformBridge,
  type TauriHttpStreamEventPayload,
  type TauriIpcBindings,
} from "./platform/index.js";
import { registerServiceWorker } from "./pwa/registerServiceWorker.js";
import {
  __resetNativeAuthHydrationForTest,
  clearAllCrossOriginAuthTokens,
  flushNativeAuthTokenPersistenceForTest,
  getCrossOriginAuthToken,
  hydrateNativeAuthTokens,
  loginOwnerPassword,
  logoutOwnerSession,
  probeCloudAuthStatus,
  setCrossOriginAuthToken,
} from "./sync/authClient.js";

function createMockNativeBridge(options?: {
  platform?: "macos" | "windows" | "android";
  initialStore?: Record<string, string>;
  onStreamStart?: (
    args: Record<string, unknown>,
    emit: (ev: TauriHttpStreamEventPayload) => void,
  ) => void;
}) {
  const store = new Map<string, string>(Object.entries(options?.initialStore ?? {}));
  const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
  const channels = new Map<number, (ev: TauriHttpStreamEventPayload) => void>();
  let nextChannelId = 1;

  const bindings: TauriIpcBindings = {
    async invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
      invoked.push({ cmd, args });
      switch (cmd) {
        case "native_secure_store_get":
          return (store.get(String(args?.key)) ?? null) as T;
        case "native_secure_store_set":
          store.set(String(args?.key), String(args?.value));
          return undefined as T;
        case "native_secure_store_remove":
          store.delete(String(args?.key));
          return undefined as T;
        case "native_http_stream_start": {
          const ch = args?.onEvent as { id: number };
          const emit = channels.get(ch.id);
          if (emit && options?.onStreamStart) {
            options.onStreamStart(args ?? {}, emit);
          }
          return undefined as T;
        }
        default:
          return undefined as T;
      }
    },
    createChannel(onMessage) {
      const id = nextChannelId++;
      channels.set(id, onMessage);
      return {
        id,
        toJSON: () => `__CHANNEL__:${id}`,
        cleanup: () => {
          channels.delete(id);
        },
      };
    },
  };

  const platform = options?.platform ?? "macos";
  const bridge = createTauriPlatformBridge({
    platform,
    appVersion: "1.0.0",
    bindings,
  });

  return { bridge, store, invoked };
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("v1.0-M0 Native Foundation: serverConfigStore, authClient, SW guard, BYOK streaming & native UI", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    clearAllCrossOriginAuthTokens();
    __resetNativeAuthHydrationForTest();
    __resetNativeRuntimeForTest();
    __resetPlatformBridgeForTest();
  });

  afterEach(() => {
    cleanup();
    clearAllCrossOriginAuthTokens();
    __resetNativeAuthHydrationForTest();
    __resetNativeRuntimeForTest();
    __resetPlatformBridgeForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("normalizes server URLs, rejects unsafe schemes, manages up to 3 recent URLs, and hydrates from native secureStorage", async () => {
    expect(normalizeServerUrlInput("adhd-brainstorm.fang.workers.dev/")).toEqual({
      ok: true,
      value: "https://adhd-brainstorm.fang.workers.dev",
    });
    expect(normalizeServerUrlInput("https://brain.example.com///")).toEqual({
      ok: true,
      value: "https://brain.example.com",
    });
    expect(normalizeServerUrlInput("http://localhost:8787/")).toEqual({
      ok: true,
      value: "http://localhost:8787",
    });
    expect(normalizeServerUrlInput("http://127.0.0.1:8787")).toEqual({
      ok: true,
      value: "http://127.0.0.1:8787",
    });
    expect(normalizeServerUrlInput("javascript:alert(1)").ok).toBe(false);
    expect(normalizeServerUrlInput("file:///etc/passwd").ok).toBe(false);
    expect(normalizeServerUrlInput("http://evil.example.com").ok).toBe(false);

    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge, store } = createMockNativeBridge();
    __setPlatformBridgeForTest(bridge);

    setPersistedApiBaseUrl("a.example.com");
    recordRecentServerUrl("b.example.com");
    recordRecentServerUrl("c.example.com");
    const after4 = recordRecentServerUrl("d.example.com");
    expect(after4.recentServerUrls).toEqual([
      "https://d.example.com",
      "https://c.example.com",
      "https://b.example.com",
    ]);

    const afterRemove = removeRecentServerUrl("https://c.example.com");
    expect(afterRemove.recentServerUrls).toEqual([
      "https://d.example.com",
      "https://b.example.com",
    ]);
    await flushServerConfigBackupForTest();
    expect(store.has(NATIVE_SERVER_CONFIG_SECURE_KEY)).toBe(true);

    // Simulate WebKit ITP clearing localStorage -> cold-start hydration recovers from native secureStorage
    window.localStorage.removeItem(SERVER_CONFIG_STORAGE_KEY);
    expect(loadServerConfigSync().apiBaseUrl).toBe("");
    const hydrated = await hydrateServerConfigFromNative();
    expect(hydrated.apiBaseUrl).toBe("https://a.example.com");
    expect(hydrated.recentServerUrls).toEqual(["https://d.example.com", "https://b.example.com"]);

    const unbound = clearBoundServerConfig();
    expect(unbound.apiBaseUrl).toBe("");
    expect(unbound.recentServerUrls).toEqual(["https://d.example.com", "https://b.example.com"]);
  });

  it("persists Bearer tokens in native secureStorage across cold restarts, clears on logout/401, and sends client: native/mobile", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge, store } = createMockNativeBridge();
    __setPlatformBridgeForTest(bridge);

    const postedBodies: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/auth/login")) {
        postedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return makeJsonResponse({
          ok: true,
          token: "native-bearer-tok-123",
          expiresAt: Date.now() + 86_400_000,
          hasUsername: true,
          username: "fang",
          vaultSalt: "salt-1",
        });
      }
      if (url.endsWith("/api/auth/logout")) {
        return makeJsonResponse({ ok: true });
      }
      if (url.endsWith("/api/auth/status")) {
        return makeJsonResponse({
          initialized: true,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: true,
          username: null,
          vaultSalt: null,
        });
      }
      return makeJsonResponse({}, 404);
    });

    const loginRes = await loginOwnerPassword(
      "strong-pass",
      "https://worker.example.com",
      mockFetch,
      { username: "fang" },
    );
    expect(loginRes.ok).toBe(true);
    expect(postedBodies[0]?.client).toBe("native");
    await flushNativeAuthTokenPersistenceForTest();

    // Simulate cold restart: in-memory map cleared & sessionStorage empty, hydrate restores from secureStorage!
    __resetNativeAuthHydrationForTest();
    window.sessionStorage.clear();
    expect(getCrossOriginAuthToken("https://worker.example.com")).toBeNull();
    await hydrateNativeAuthTokens();
    expect(getCrossOriginAuthToken("https://worker.example.com")).toBe("native-bearer-tok-123");

    // 401/unauthenticated status probe revokes token and removes from secureStorage
    await probeCloudAuthStatus("https://worker.example.com", mockFetch);
    await flushNativeAuthTokenPersistenceForTest();
    expect(getCrossOriginAuthToken("https://worker.example.com")).toBeNull();
    expect(store.size).toBe(0);

    // Re-set and test logout clears token from secureStorage
    setCrossOriginAuthToken("https://worker.example.com", "tok-2");
    await flushNativeAuthTokenPersistenceForTest();
    await logoutOwnerSession("https://worker.example.com", mockFetch);
    await flushNativeAuthTokenPersistenceForTest();
    expect(getCrossOriginAuthToken("https://worker.example.com")).toBeNull();

    // Android sends client: "mobile"
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "android" });
    await loginOwnerPassword("strong-pass", "https://worker.example.com", mockFetch, {
      username: "fang",
    });
    expect(postedBodies[1]?.client).toBe("mobile");
  });

  it("skips PWA service worker registration across all Tauri native origins and keeps Web prod registration intact", async () => {
    const registerMock = vi.fn(async () => ({}) as ServiceWorkerRegistration);
    const nav = { serviceWorker: { register: registerMock } } as unknown as Navigator;

    for (const platform of ["macos", "windows", "android"] as const) {
      __setNativeRuntimeOverrideForTest({ isNative: true, platform });
      const reg = await registerServiceWorker({ isProd: true, nav });
      expect(reg).toBeNull();
    }
    expect(registerMock).not.toHaveBeenCalled();

    // Web production still registers /sw.js
    __resetNativeRuntimeForTest();
    const webReg = await registerServiceWorker({ isProd: true, nav });
    expect(webReg).not.toBeNull();
    expect(registerMock).toHaveBeenCalledWith("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
  });

  it("routes native direct BYOK requests through PlatformBridge.streamHttp with incremental chunks and mid-stream abort", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    expect(shouldDefaultUseProxyForUrl("https://api.openai.com/v1", true)).toBe(false);

    const encoder = new TextEncoder();
    let holdAbortEmit: ((ev: TauriHttpStreamEventPayload) => void) | null = null;
    const { bridge, invoked } = createMockNativeBridge({
      platform: "macos",
      onStreamStart(args, emit) {
        if (args.url === "https://api.anthropic.com/v1/messages") {
          queueMicrotask(() => {
            emit({
              event: "meta",
              data: { status: 200, headers: { "content-type": "text/event-stream" } },
            });
            emit({
              event: "chunk",
              data: { bytes: Array.from(encoder.encode("data: first\n\n")) },
            });
            emit({
              event: "chunk",
              data: { bytes: Array.from(encoder.encode("data: second\n\n")) },
            });
            emit({ event: "done" });
          });
        } else {
          holdAbortEmit = emit;
          queueMicrotask(() => {
            emit({
              event: "meta",
              data: { status: 200, headers: { "content-type": "text/event-stream" } },
            });
            emit({
              event: "chunk",
              data: { bytes: Array.from(encoder.encode("data: start\n\n")) },
            });
          });
        }
      },
    });
    __setPlatformBridgeForTest(bridge);

    const profile = {
      id: "prof-1",
      name: "Anthropic Direct",
      adapterKind: "anthropic" as const,
      baseUrl: "https://api.anthropic.com",
      defaultModel: "claude-sonnet-4-20250514",
      config: { useProxy: false },
      encryptedSecret: null,
      syncScope: "local_only" as const,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
    };

    const result = await executeStreamingFetch({
      targetUrl: "https://api.anthropic.com/v1/messages",
      headers: { "x-api-key": "sk-ant-secret" },
      body: { model: "claude-sonnet-4-20250514", stream: true },
      runtime: { profile },
      signal: new AbortController().signal,
      secretsToRedact: ["sk-ant-secret"],
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.usedProxy).toBe(false);
      expect(result.response.body).not.toBeNull();
      const reader = result.response.body?.getReader();
      expect(reader).toBeDefined();
      const decoder = new TextDecoder();
      const parts: string[] = [];
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(decoder.decode(value));
        }
      }
      expect(parts).toEqual(["data: first\n\n", "data: second\n\n"]);
    }

    // Mid-stream abort invokes native_http_stream_abort
    const abortController = new AbortController();
    const slowRes = await executeStreamingFetch({
      targetUrl: "http://127.0.0.1:11434/v1/chat/completions",
      headers: {},
      body: { stream: true },
      runtime: { profile },
      signal: abortController.signal,
      secretsToRedact: [],
    });
    expect(slowRes.ok).toBe(true);
    expect(holdAbortEmit).not.toBeNull();
    abortController.abort();
    await Promise.resolve();
    expect(invoked.some((entry) => entry.cmd === "native_http_stream_abort")).toBe(true);
  });

  it("NativeConnectGate probes with 600ms debounce, cancels stale probes, renders all 4 states, toggles password, and supports offline & deploy docs", async () => {
    vi.useFakeTimers();
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge, invoked } = createMockNativeBridge({ platform: "macos" });
    __setPlatformBridgeForTest(bridge);

    let mode: "account" | "password_only" | "uninitialized" | "not_found" = "account";
    const probedUrls: string[] = [];
    const fetchImpl: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      probedUrls.push(url);
      if (mode === "not_found") {
        return new Response("not found", { status: 404 });
      }
      if (mode === "uninitialized") {
        return makeJsonResponse({
          initialized: false,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: null,
        });
      }
      if (mode === "password_only") {
        return makeJsonResponse({
          initialized: true,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: null,
        });
      }
      return makeJsonResponse({
        initialized: true,
        authenticated: false,
        hasEnvPassword: false,
        hasUsername: true,
        username: null,
        vaultSalt: null,
        version: "v1.0",
      });
    });

    const onContinueOffline = vi.fn();
    const onConnectLogin = vi.fn(async () => ({ ok: true }));
    const onConnectSetup = vi.fn(async () => ({ ok: true }));
    const onRemoveRecent = vi.fn();

    render(
      <NativeConnectGate
        open={true}
        recentServerUrls={["https://fang.workers.dev"]}
        fetchImpl={fetchImpl}
        onRemoveRecentUrl={onRemoveRecent}
        onConnectLogin={onConnectLogin}
        onConnectSetup={onConnectSetup}
        onContinueOffline={onContinueOffline}
      />,
    );

    const submitBtn = screen.getByRole("button", { name: "连接并登录" }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // State 1: initialized with account (600ms debounce, auto https:// prefix)
    const urlInput = screen.getByLabelText("服务器地址");
    fireEvent.change(urlInput, { target: { value: "adhd-brainstorm.fang.workers.dev" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(probedUrls.length).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    expect(probedUrls).toEqual(["https://adhd-brainstorm.fang.workers.dev/api/auth/status"]);
    expect(screen.getByText(/已找到服务 · v1.0 · 已有账号/)).toBeTruthy();
    expect(screen.getByLabelText("账号")).toBeTruthy();
    expect(submitBtn.disabled).toBe(false);

    // Password visibility toggle
    const pwInput = screen.getByLabelText("密码") as HTMLInputElement;
    expect(pwInput.type).toBe("password");
    fireEvent.click(screen.getByRole("button", { name: "显示密码" }));
    expect(pwInput.type).toBe("text");

    // State 2: password-only legacy instance hides username field
    mode = "password_only";
    fireEvent.change(urlInput, { target: { value: "legacy.workers.dev" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(650);
    });
    expect(screen.getByText(/已找到服务 · 只需要密码/)).toBeTruthy();
    expect(screen.queryByLabelText("账号")).toBeNull();

    // State 3: uninitialized new deployment switches to "创建你的空间" + confirm password
    mode = "uninitialized";
    fireEvent.change(urlInput, { target: { value: "new-deploy.workers.dev" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(650);
    });
    expect(screen.getByText("这是一个新部署")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "创建你的空间" })).toBeTruthy();
    expect(screen.getByLabelText("确认密码")).toBeTruthy();
    expect(screen.getByRole("button", { name: "创建并连接" })).toBeTruthy();

    // State 4: not found disables submit and shows error message
    mode = "not_found";
    fireEvent.change(urlInput, { target: { value: "wrong.workers.dev" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(650);
    });
    expect(screen.getByText("没有找到 ADHD-Brainstorm 服务，检查地址是否正确")).toBeTruthy();
    expect((screen.getByRole("button", { name: "连接并登录" }) as HTMLButtonElement).disabled).toBe(
      true,
    );

    // Deploy docs link & offline link & recent server remove
    fireEvent.click(screen.getByRole("button", { name: "怎么部署？" }));
    expect(
      invoked.some(
        (entry) => entry.cmd === "plugin:opener|open_url" && entry.args?.url === DEPLOY_DOCS_URL,
      ),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "移除最近地址 fang.workers.dev" }));
    expect(onRemoveRecent).toHaveBeenCalledWith("https://fang.workers.dev");

    fireEvent.click(screen.getByRole("button", { name: "先不连云端，本地离线使用" }));
    expect(onContinueOffline).toHaveBeenCalledTimes(1);
  });

  it("renders NativeMergeConfirmDialog with Upload & Merge vs Cloud Only actions", () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const onMerge = vi.fn();
    const onCloudOnly = vi.fn();
    render(
      <NativeMergeConfirmDialog
        open={true}
        localCanvasCount={3}
        onUploadAndMerge={onMerge}
        onUseCloudOnly={onCloudOnly}
      />,
    );
    expect(screen.getByText("这台设备上有 3 张画布，要上传到云端吗？")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "上传并合并" }));
    expect(onMerge).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "仅使用云端" }));
    expect(onCloudOnly).toHaveBeenCalledTimes(1);
  });

  it("renders Native Cloud Service group in SettingsModal ONLY on native runtime (zero change on Web)", async () => {
    const baseProps = {
      open: true,
      activeTab: "sync" as const,
      onSelectTab: vi.fn(),
      onClose: vi.fn(),
      mode: "atlas" as const,
      activeWorkspace: null,
      workspaces: [],
      profiles: [],
      defaultProfileId: null,
      localSecretProfileIds: new Set<string>(),
      statusNotice: null,
      enablePromptCache: true,
      onTogglePromptCache: vi.fn(),
      onSaveProfile: vi.fn(async () => ({ ok: true })),
      onDeleteProfile: vi.fn(async () => {}),
      onSetDefaultProfile: vi.fn(),
      onConnectOpenRouter: vi.fn(async () => ({ ok: true })),
      authStatus: {
        reachable: true,
        initialized: true,
        authenticated: true,
        hasEnvPassword: false,
        hasUsername: true,
        username: "fang",
        vaultSalt: "salt-1",
      },
      syncSnapshot: null,
      pendingOutboxCount: 0,
      apiBaseUrl: "https://adhd-brainstorm.fang.workers.dev",
      sessionExpiresAt: Date.UTC(2027, 0, 24),
      onChangeApiBaseUrl: vi.fn(() => ({ ok: true })),
      onReprobe: vi.fn(async () => baseProps.authStatus),
      onOpenNativeConnect: vi.fn(),
      onUnbindServer: vi.fn(async () => {}),
      onSetUsername: vi.fn(async () => ({ ok: true })),
      onLogout: vi.fn(async () => {}),
      onChangePassword: vi.fn(async () => ({ ok: true })),
      defaultNewWorkspaceCardKind: "note" as const,
      onChangeDefaultNewWorkspaceCardKind: vi.fn(),
      onUpdateWorkspace: vi.fn(),
      theme: "paper" as const,
      onChangeTheme: vi.fn(),
      reducedMotion: false,
      motionPreference: "system" as const,
      onChangeMotionPreference: vi.fn(),
      atlasFloatEnabled: true,
      onToggleAtlasFloat: vi.fn(),
      onExportCurrentWorkspace: vi.fn(),
      onExportAtlas: vi.fn(),
      onExportCurrentWorkspaceJson: vi.fn(),
      onExportAtlasJson: vi.fn(),
      onCreateBlankWorkspace: vi.fn(async () => {}),
      onResetDemoDataset: vi.fn(async () => {}),
    };

    // Web runtime: MUST NOT render native cloud service section
    const { unmount } = render(<SettingsModal {...baseProps} />);
    expect(document.querySelector("[data-native-cloud-settings]")).toBeNull();
    unmount();

    // Native runtime: renders full Cloud Service group
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "windows" });
    const { bridge } = createMockNativeBridge({ platform: "windows" });
    __setPlatformBridgeForTest(bridge);
    render(<SettingsModal {...baseProps} />);

    expect(document.querySelector("[data-native-cloud-settings]")).not.toBeNull();
    expect(screen.getByText("云端服务")).toBeTruthy();
    expect(screen.getByText("adhd-brainstorm.fang.workers.dev")).toBeTruthy();
    expect(screen.getByText("1.0.0 · Windows")).toBeTruthy();
    expect(screen.getByText("Ctrl+,")).toBeTruthy();

    // Unbind confirm defaults "同时清除这台设备上的数据" to unchecked
    fireEvent.click(screen.getByRole("button", { name: "解绑" }));
    const checkbox = screen.getByLabelText("同时清除这台设备上的数据") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "确认解绑" }));
    await waitFor(() => {
      expect(baseProps.onUnbindServer).toHaveBeenCalledWith({ clearLocalData: false });
    });

    // Replace server opens NativeConnectGate prefilled with current URL
    fireEvent.click(screen.getByRole("button", { name: "更换" }));
    expect(baseProps.onOpenNativeConnect).toHaveBeenCalledWith(
      "https://adhd-brainstorm.fang.workers.dev",
    );
  });

  it("SpatialApp in native runtime NEVER requests relative /api/auth/status when apiBaseUrl is empty, enters offline canvas smoothly, and enforces desktop close sync guard", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge, invoked } = createMockNativeBridge({ platform: "macos" });
    __setPlatformBridgeForTest(bridge);

    const fetchCalls: string[] = [];
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      fetchCalls.push(url);
      if (url.endsWith("/api/auth/status")) {
        return makeJsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: true,
          username: "fang",
          vaultSalt: null,
        });
      }
      if (url.endsWith("/api/sync/push")) {
        // Keep pending during close guard check
        return new Promise<Response>(() => {});
      }
      if (url.endsWith("/api/sync/snapshot")) {
        return makeJsonResponse({
          headSeq: 0,
          changes: {
            workspaces: [],
            nodes: [],
            edges: [],
            workspace_links: [],
            provider_profiles: [],
            user_settings: [],
            chat_messages: [],
          },
        });
      }
      return makeJsonResponse({ ok: true });
    });

    const storage = new MemoryStorage();
    render(<SpatialApp storage={storage} fetchImpl={mockFetch} />);

    // Cold start with empty apiBaseUrl shows NativeConnectGate and makes ZERO relative /api/* fetches!
    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).not.toBeNull();
      expect(invoked.some((entry) => entry.cmd === "native_signal_first_frame_ready")).toBe(true);
    });
    expect(fetchCalls).toEqual([]);

    // Choose offline mode -> enters canvas smoothly with "仅本地" indicator
    fireEvent.click(screen.getByRole("button", { name: "先不连云端，本地离线使用" }));
    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "仅本地 · 连接云端" })).toBeTruthy();
    expect(fetchCalls).toEqual([]);

    // Offline close request allows immediate close with ZERO dialog
    const allowedWhileOffline = await bridge.dispatchCloseRequested();
    expect(allowedWhileOffline).toBe(true);
    expect(document.querySelector("[data-native-close-sync-dialog]")).toBeNull();
  });

  it("Desktop native close guard shows 380px sync dialog when online with pending outbox and closes on '立即关闭' or 10s timeout", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "windows" });
    const { bridge, invoked } = createMockNativeBridge({
      platform: "windows",
      initialStore: {
        adhd_brainstorm_native_worker_tokens_v1: JSON.stringify({
          "https://cloud.example.com": "valid-jwt-token",
        }),
        [NATIVE_SERVER_CONFIG_SECURE_KEY]: JSON.stringify({
          apiBaseUrl: "https://cloud.example.com",
          recentServerUrls: ["https://cloud.example.com"],
          offlineModeChosen: false,
        }),
      },
    });
    __setPlatformBridgeForTest(bridge);

    const storage = new MemoryStorage();
    await storage.putEntity("workspaces", {
      id: "ws-local-pending-1",
      title: "本地待同步画布",
      summary: "",
      x: 0,
      y: 0,
      theme_token: "paper",
      pinned: 0,
      default_card_kind: "note",
      viewport_json: JSON.stringify({ x: 0, y: 0, zoom: 1 }),
      created_at: 1000,
      updated_at: 1000,
      deleted_at: null,
    });

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return makeJsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: true,
          username: "fang",
          vaultSalt: null,
        });
      }
      if (url.includes("/api/sync/push")) {
        // Keep push hanging so outbox stays > 0 while close dialog renders
        return new Promise<Response>(() => {});
      }
      return makeJsonResponse({
        nextCursor: 0,
        headSeq: 0,
        hasMore: false,
        changes: {
          workspaces: [],
          nodes: [],
          edges: [],
          workspace_links: [],
          provider_profiles: [],
          user_settings: [],
          chat_messages: [],
        },
      });
    });

    render(<SpatialApp storage={storage} fetchImpl={mockFetch} />);

    // Wait for cold-start hydration + authenticated status + SyncEngine push attempt
    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).toBeNull();
      expect(mockFetch).toHaveBeenCalledWith(
        "https://cloud.example.com/api/auth/status",
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: "Bearer valid-jwt-token" }),
        }),
      );
      expect(mockFetch).toHaveBeenCalledWith(
        "https://cloud.example.com/api/sync/push",
        expect.anything(),
      );
    });

    // Trigger window close while online with pending outbox -> blocks close and displays dialog
    let closeAllowed = true;
    await act(async () => {
      closeAllowed = await bridge.dispatchCloseRequested();
    });
    expect(closeAllowed).toBe(false);
    expect(document.querySelector("[data-native-close-sync-dialog]")).not.toBeNull();
    expect(screen.getByText(/正在同步 \d+ 项改动/)).toBeTruthy();

    // Clicking "立即关闭" dismisses dialog and destroys window
    fireEvent.click(screen.getByRole("button", { name: "立即关闭" }));
    expect(document.querySelector("[data-native-close-sync-dialog]")).toBeNull();
    expect(invoked.some((entry) => entry.cmd === "plugin:window|destroy")).toBe(true);
  });

  it("Desktop native close guard auto-closes after 10000ms timeout when sync stays pending", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge, invoked } = createMockNativeBridge({
      platform: "macos",
      initialStore: {
        adhd_brainstorm_native_worker_tokens_v1: JSON.stringify({
          "https://cloud.example.com": "valid-jwt-token",
        }),
        [NATIVE_SERVER_CONFIG_SECURE_KEY]: JSON.stringify({
          apiBaseUrl: "https://cloud.example.com",
          recentServerUrls: ["https://cloud.example.com"],
          offlineModeChosen: false,
        }),
      },
    });
    __setPlatformBridgeForTest(bridge);

    const storage = new MemoryStorage();
    await storage.putEntity("workspaces", {
      id: "ws-timeout-pending-1",
      title: "超时关闭测试画布",
      summary: "",
      x: 0,
      y: 0,
      theme_token: "paper",
      pinned: 0,
      default_card_kind: "note",
      viewport_json: JSON.stringify({ x: 0, y: 0, zoom: 1 }),
      created_at: 1000,
      updated_at: 1000,
      deleted_at: null,
    });

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return makeJsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: true,
          username: "fang",
          vaultSalt: null,
        });
      }
      if (url.includes("/api/sync/push")) {
        return new Promise<Response>(() => {});
      }
      return makeJsonResponse({
        nextCursor: 0,
        headSeq: 0,
        hasMore: false,
        changes: {
          workspaces: [],
          nodes: [],
          edges: [],
          workspace_links: [],
          provider_profiles: [],
          user_settings: [],
          chat_messages: [],
        },
      });
    });

    render(<SpatialApp storage={storage} fetchImpl={mockFetch} />);

    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalledWith(
        "https://cloud.example.com/api/sync/push",
        expect.anything(),
      );
    });

    vi.useFakeTimers();
    let closeAllowed = true;
    await act(async () => {
      closeAllowed = await bridge.dispatchCloseRequested();
    });
    expect(closeAllowed).toBe(false);
    expect(document.querySelector("[data-native-close-sync-dialog]")).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_050);
    });
    expect(document.querySelector("[data-native-close-sync-dialog]")).toBeNull();
    expect(invoked.some((entry) => entry.cmd === "plugin:window|destroy")).toBe(true);
  });
});
