import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import {
  executeNativeStreamHttpAsResponse,
  executeStreamingFetch,
  NATIVE_PROXY_UNCONNECTED_ERROR_MESSAGE,
  shouldDefaultUseProxyForUrl,
} from "./adapters/model/common.js";
import { testModelConnection } from "./adapters/model/testConnection.js";
import {
  DEPLOY_DOCS_URL,
  NativeConnectGate,
  NativeMergeConfirmDialog,
} from "./components/NativeConnectGate.js";
import { SettingsModal } from "./components/SettingsModal.js";
import { SpatialApp } from "./components/SpatialApp.js";
import { MasterKeyStore } from "./crypto/masterKeyStore.js";
import { deriveMasterKey, encryptSecretWithMasterKey } from "./crypto/secretVault.js";
import { resolveTopBackLayer } from "./hooks/useMobileBackNavigation.js";
import { loadLocalPreferences } from "./persistence/localPreferences.js";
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
  MACOS_MENU_EVENT,
  type TauriHttpStreamEventPayload,
  type TauriIpcBindings,
} from "./platform/index.js";
import { dispatchMacosMenuAction } from "./platform/macos/index.js";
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

  it("[R2 P0-3 & P1-7] Close guard flushes active editors, never prematurely closes when storagePending > 0 while React pendingOutboxCount === 0, guards re-entry, and extends 10s on '等待同步'", async () => {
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
    let resolvePush!: (res: Response) => void;
    let pushCallCount = 0;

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
        pushCallCount += 1;
        return await new Promise<Response>((resolve) => {
          resolvePush = resolve;
        });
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

    // Wait for initial authenticated idle state with pendingOutboxCount === 0
    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).toBeNull();
      expect(mockFetch).toHaveBeenCalledWith(
        "https://cloud.example.com/api/auth/status",
        expect.anything(),
      );
    });
    expect(await storage.countOutbox()).toBe(0);

    // Inject an outbox write directly into storage WITHOUT updating React pendingOutboxCount yet
    await storage.putEntity("workspaces", {
      id: "ws-close-race-1",
      title: "刚刚防抖落盘的画布",
      summary: "",
      x: 0,
      y: 0,
      theme_token: "paper",
      pinned: 0,
      default_card_kind: "note",
      viewport_json: JSON.stringify({ x: 0, y: 0, zoom: 1 }),
      created_at: 2000,
      updated_at: 2000,
      deleted_at: null,
    });
    expect(await storage.countOutbox()).toBe(1);

    // Dispatch close: MUST NOT prematurely destroy window on first frame despite stale React pendingOutboxCount === 0
    let firstCloseAllowed = true;
    await act(async () => {
      firstCloseAllowed = await bridge.dispatchCloseRequested();
    });
    expect(firstCloseAllowed).toBe(false);
    expect(document.querySelector("[data-native-close-sync-dialog]")).not.toBeNull();
    expect(screen.getByText("正在同步 1 项改动")).toBeTruthy();
    expect(invoked.some((entry) => entry.cmd === "plugin:window|destroy")).toBe(false);

    // Re-entrant close click while guard is active returns false without corrupting baseline
    let secondCloseAllowed = true;
    await act(async () => {
      secondCloseAllowed = await bridge.dispatchCloseRequested();
    });
    expect(secondCloseAllowed).toBe(false);
    expect(screen.getByText("正在同步 1 项改动")).toBeTruthy();

    // Clicking "等待同步" gives clear status feedback
    fireEvent.click(screen.getByRole("button", { name: "等待同步" }));
    expect(screen.getByText(/已延长等待 10 秒/)).toBeTruthy();

    // Complete push -> outbox becomes 0 -> window closes automatically!
    await waitFor(() => {
      expect(pushCallCount).toBeGreaterThanOrEqual(1);
    });
    const outbox = await storage.listOutbox();
    await act(async () => {
      resolvePush(
        makeJsonResponse({
          accepted: outbox.map((entry, idx) => ({
            opId: entry.opId,
            entity: entry.entity,
            id: entry.id,
            seq: idx + 1,
          })),
          conflicts: [],
          serverSeq: outbox.length,
        }),
      );
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(invoked.some((entry) => entry.cmd === "plugin:window|destroy")).toBe(true);
    });
  });

  it("[R2 P0-4, P1-5, P1-6 & P1-8] Cross-server switch preserves state on auth failure, resets cursor/old token on success, triggers merge dialog, and closes SettingsModal on unbind", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge } = createMockNativeBridge({
      platform: "macos",
      initialStore: {
        adhd_brainstorm_native_worker_tokens_v1: JSON.stringify({
          "https://server-a.example.com": "token-server-a",
        }),
        [NATIVE_SERVER_CONFIG_SECURE_KEY]: JSON.stringify({
          apiBaseUrl: "https://server-a.example.com",
          recentServerUrls: ["https://server-a.example.com"],
          offlineModeChosen: false,
        }),
      },
    });
    __setPlatformBridgeForTest(bridge);

    const storage = new MemoryStorage();
    await storage.updateSyncMeta({ cursor: 88, lastSyncAt: 5000 });
    await storage.putEntity(
      "workspaces",
      {
        id: "ws-custom-local-1",
        title: "本地自定义画布",
        summary: "",
        x: 0,
        y: 0,
        theme_token: "paper",
        pinned: 0,
        default_card_kind: "note",
        viewport_json: JSON.stringify({ x: 0, y: 0, zoom: 1 }),
        created_at: 3000,
        updated_at: 3000,
        deleted_at: null,
        seq: 12,
      },
      { skipOutbox: true, now: 3000 },
    );

    const pushedOpsToServerB: Array<{ entity: string; id: string; updatedAt: number }> = [];
    const pulledCursorsToServerB: number[] = [];

    const mockFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url === "https://server-a.example.com/api/auth/status") {
        return makeJsonResponse({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: true,
          username: "alice-a",
          vaultSalt: null,
        });
      }
      if (url === "https://server-b.example.com/api/auth/status") {
        return makeJsonResponse({
          initialized: true,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: true,
          username: null,
          vaultSalt: null,
          version: "v1.0",
        });
      }
      if (url === "https://server-b.example.com/api/auth/login") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { password?: string };
        if (body.password === "wrong-pass") {
          return makeJsonResponse({ error: "密码错误" }, 401);
        }
        return makeJsonResponse({
          ok: true,
          token: "token-server-b",
          expiresAt: Date.now() + 86_400_000,
          hasUsername: true,
          username: "bob-b",
          vaultSalt: null,
        });
      }
      if (url.startsWith("https://server-b.example.com/api/sync/pull")) {
        const parsed = new URL(url);
        pulledCursorsToServerB.push(Number(parsed.searchParams.get("cursor") ?? "-1"));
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
      }
      if (url === "https://server-b.example.com/api/sync/push") {
        const payload = JSON.parse(String(init?.body ?? "{}")) as {
          ops: Array<{ opId: string; entity: string; id: string; updatedAt: number }>;
        };
        for (const op of payload.ops) {
          pushedOpsToServerB.push({ entity: op.entity, id: op.id, updatedAt: op.updatedAt });
        }
        return makeJsonResponse({
          accepted: payload.ops.map((op, i) => ({
            opId: op.opId,
            entity: op.entity,
            id: op.id,
            seq: i + 1,
          })),
          conflicts: [],
          serverSeq: payload.ops.length,
        });
      }
      if (url.endsWith("/api/auth/logout")) {
        return makeJsonResponse({ ok: true });
      }
      return makeJsonResponse({
        nextCursor: 88,
        headSeq: 88,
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

    // Wait for authenticated Server A state
    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).toBeNull();
      expect(getCrossOriginAuthToken("https://server-a.example.com")).toBe("token-server-a");
    });

    // Open Settings -> Sync tab -> click "更换" to open dismissible NativeConnectGate
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    await waitFor(() => {
      expect(document.querySelector(".settings-modal")).not.toBeNull();
    });
    fireEvent.click(screen.getByRole("tab", { name: "同步与安全" }));
    fireEvent.click(screen.getByRole("button", { name: "更换" }));

    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).not.toBeNull();
    });

    // Probe Server B and submit WRONG password -> Server A token & config MUST remain untouched!
    const urlInput = screen.getByLabelText("服务器地址");
    fireEvent.change(urlInput, { target: { value: "https://server-b.example.com" } });
    fireEvent.blur(urlInput);
    await waitFor(() => {
      expect(screen.getByText(/已找到服务 · v1.0 · 已有账号/)).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText("账号"), { target: { value: "bob-b" } });
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "wrong-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "连接并登录" }));

    await waitFor(() => {
      expect(screen.getByText("账号或密码不对")).toBeTruthy();
    });
    expect(getCrossOriginAuthToken("https://server-a.example.com")).toBe("token-server-a");
    expect(loadServerConfigSync().apiBaseUrl).toBe("https://server-a.example.com");

    // Submit CORRECT password -> old Server A token cleared, cursor reset to 0, merge confirm dialog opens!
    fireEvent.change(screen.getByLabelText("密码"), { target: { value: "correct-pass" } });
    fireEvent.click(screen.getByRole("button", { name: "连接并登录" }));

    await waitFor(() => {
      expect(document.querySelector("[data-native-merge-dialog]")).not.toBeNull();
    });
    expect(getCrossOriginAuthToken("https://server-a.example.com")).toBeNull();
    expect(getCrossOriginAuthToken("https://server-b.example.com")).toBe("token-server-b");
    expect((await storage.getSyncMeta()).cursor).toBe(0);

    // Choose "上传并合并" -> pushes active local canvas with preserved updatedAt (3001, not Date.now()) and pulls from cursor=0
    fireEvent.click(screen.getByRole("button", { name: "上传并合并" }));
    await waitFor(() => {
      expect(document.querySelector("[data-native-merge-dialog]")).toBeNull();
      expect(pushedOpsToServerB.some((op) => op.id === "ws-custom-local-1")).toBe(true);
    });
    const pushedWs = pushedOpsToServerB.find((op) => op.id === "ws-custom-local-1");
    expect(pushedWs?.updatedAt).toBe(3001);
    expect(pulledCursorsToServerB[0]).toBe(0);

    // Open SettingsModal -> unbind server -> fullscreen NativeConnectGate auto-opens AND closes SettingsModal!
    fireEvent.keyDown(window, { key: ",", metaKey: true });
    await waitFor(() => {
      expect(document.querySelector(".settings-modal")).not.toBeNull();
    });
    fireEvent.click(screen.getByRole("tab", { name: "同步与安全" }));
    fireEvent.click(screen.getByRole("button", { name: "解绑" }));
    fireEvent.click(screen.getByRole("button", { name: "确认解绑" }));

    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).not.toBeNull();
      expect(document.querySelector(".settings-modal")).toBeNull();
    });
    expect(getCrossOriginAuthToken("https://server-b.example.com")).toBeNull();
    expect((await storage.getSyncMeta()).cursor).toBe(0);
  });

  it("[R2 P1-3, P1-4, P2-3] Handles 204/304 null-body native responses, blocks relative /api/proxy/stream when native offline, and routes testModelConnection via native streamHttp", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const encoder = new TextEncoder();
    const { bridge, invoked } = createMockNativeBridge({
      platform: "macos",
      onStreamStart(args, emit) {
        const url = String(args.url ?? "");
        queueMicrotask(() => {
          if (url.includes("/null-204")) {
            emit({
              event: "meta",
              data: { status: 204, headers: { "x-ok": "1", "bad header\r\n": "nope" } },
            });
            emit({ event: "done" });
            return;
          }
          if (url.includes("/null-304")) {
            emit({
              event: "meta",
              data: { status: 304, headers: { etag: '"v1"' } },
            });
            emit({ event: "done" });
            return;
          }
          if (url.includes("/tls-fail")) {
            emit({
              event: "error",
              data: { message: "TLS handshake failed: unknown issuer" },
            });
            return;
          }
          emit({
            event: "meta",
            data: { status: 200, headers: { "content-type": "application/json" } },
          });
          emit({
            event: "chunk",
            data: { bytes: Array.from(encoder.encode('{"id":"ok"}')) },
          });
          emit({ event: "done" });
        });
      },
    });
    __setPlatformBridgeForTest(bridge);

    // 1. P1-3: 204 & 304 null-body responses + invalid header tolerance
    const res204 = await executeNativeStreamHttpAsResponse(
      "https://api.example.com/null-204",
      { method: "POST" },
      bridge,
    );
    expect(res204.status).toBe(204);
    expect(res204.headers.get("x-ok")).toBe("1");

    const res304 = await executeNativeStreamHttpAsResponse(
      "https://api.example.com/null-304",
      { method: "GET" },
      bridge,
    );
    expect(res304.status).toBe(304);
    expect(res304.headers.get("etag")).toBe('"v1"');

    // 2. P1-4: Native offline with useProxy: true MUST NEVER hit relative /api/proxy/stream
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const proxyProfile = {
      id: "prof-proxy-offline",
      name: "Proxy Profile",
      adapterKind: "openai_compat" as const,
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4o-mini",
      config: { useProxy: true },
      encryptedSecret: null,
      syncScope: "local_only" as const,
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
    };
    const proxyOfflineRes = await executeStreamingFetch({
      targetUrl: "https://api.openai.com/v1/chat/completions",
      headers: { Authorization: "Bearer sk-test" },
      body: { model: "gpt-4o-mini" },
      runtime: { profile: proxyProfile },
      signal: new AbortController().signal,
      secretsToRedact: ["sk-test"],
    });
    expect(proxyOfflineRes.ok).toBe(false);
    if (!proxyOfflineRes.ok) {
      expect(proxyOfflineRes.errorChunk.message).toBe(NATIVE_PROXY_UNCONNECTED_ERROR_MESSAGE);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // 3. P2-3: Native direct stream TLS/network failure NEVER falls back to Worker proxy and surfaces real error
    const directProfile = { ...proxyProfile, id: "prof-direct", config: { useProxy: false } };
    const tlsFailRes = await executeStreamingFetch({
      targetUrl: "https://api.openai.com/v1/tls-fail",
      headers: {},
      body: {},
      runtime: {
        profile: directProfile,
        fallbackProxyUrl: "https://cloud.example.com/api/proxy/stream",
      },
      signal: new AbortController().signal,
      secretsToRedact: [],
    });
    expect(tlsFailRes.ok).toBe(false);
    if (!tlsFailRes.ok) {
      expect(tlsFailRes.usedProxy).toBe(false);
      expect(tlsFailRes.errorChunk.message).toContain("TLS handshake failed");
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // 4. P1-4: testModelConnection in native direct mode routes through PlatformBridge.streamHttp (zero CORS / zero global fetch)
    const connTest = await testModelConnection({
      adapterKind: "openai_compat",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-1234567890abcdef",
      useProxy: false,
    });
    expect(connTest.status).toBe("connected");
    expect(invoked.some((entry) => entry.cmd === "native_http_stream_start")).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("[R2 P2-6 & P2-7] Shows validation reason in NativeConnectGate probe error and renders '登录' when native unauthenticated in SettingsModal", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge } = createMockNativeBridge({ platform: "macos" });
    __setPlatformBridgeForTest(bridge);

    const { unmount } = render(
      <NativeConnectGate
        open={true}
        recentServerUrls={[]}
        onConnectLogin={vi.fn(async () => ({ ok: true }))}
        onConnectSetup={vi.fn(async () => ({ ok: true }))}
        onContinueOffline={vi.fn()}
      />,
    );

    const urlInput = screen.getByLabelText("服务器地址");
    fireEvent.change(urlInput, { target: { value: "http://evil.example.com" } });
    fireEvent.blur(urlInput);

    await waitFor(() => {
      expect(screen.getByText(/非本地 Worker 地址必须使用 https:\/\//)).toBeTruthy();
    });
    unmount();

    // P2-7: Unauthenticated native SyncDrawer shows "登录" rather than "切换账号"
    render(
      <SettingsModal
        open={true}
        activeTab="sync"
        onSelectTab={vi.fn()}
        onClose={vi.fn()}
        mode="atlas"
        activeWorkspace={null}
        workspaces={[]}
        profiles={[]}
        defaultProfileId={null}
        localSecretProfileIds={new Set<string>()}
        statusNotice={null}
        enablePromptCache={true}
        onTogglePromptCache={vi.fn()}
        onSaveProfile={vi.fn(async () => ({ ok: true }))}
        onDeleteProfile={vi.fn(async () => {})}
        onSetDefaultProfile={vi.fn()}
        onConnectOpenRouter={vi.fn(async () => ({ ok: true }))}
        authStatus={{
          reachable: false,
          initialized: false,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: null,
        }}
        syncSnapshot={null}
        pendingOutboxCount={0}
        apiBaseUrl=""
        onChangeApiBaseUrl={vi.fn(() => ({ ok: true }))}
        onReprobe={vi.fn(async () => ({
          reachable: false,
          initialized: false,
          authenticated: false,
          hasEnvPassword: false,
          hasUsername: false,
          username: null,
          vaultSalt: null,
        }))}
        onOpenNativeConnect={vi.fn()}
        onUnbindServer={vi.fn(async () => {})}
        onSetUsername={vi.fn(async () => ({ ok: true }))}
        onLogout={vi.fn(async () => {})}
        onChangePassword={vi.fn(async () => ({ ok: true }))}
        defaultNewWorkspaceCardKind="note"
        onChangeDefaultNewWorkspaceCardKind={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        theme="paper"
        onChangeTheme={vi.fn()}
        reducedMotion={false}
        motionPreference="system"
        onChangeMotionPreference={vi.fn()}
        atlasFloatEnabled={true}
        onToggleAtlasFloat={vi.fn()}
        onExportCurrentWorkspace={vi.fn()}
        onExportAtlas={vi.fn()}
        onExportCurrentWorkspaceJson={vi.fn()}
        onExportAtlasJson={vi.fn()}
        onCreateBlankWorkspace={vi.fn(async () => {})}
        onResetDemoDataset={vi.fn(async () => {})}
      />,
    );
    expect(screen.getByRole("button", { name: "登录" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "切换账号" })).toBeNull();
  });

  it("[R2 P1-9 & P2-2] Prioritizes dismissible NativeConnectGate in mobile back stack and clears IDB vault_keys & cloud local_secrets on native 401 revocation", async () => {
    // P1-9: nativeConnectDialogOpen is top layer in Android back navigation resolver
    expect(
      resolveTopBackLayer({
        nativeConnectDialogOpen: true,
        settingsOpen: true,
        searchOpen: false,
        authGateDialogOpen: false,
        connectingActive: false,
        longPressActionOpen: false,
        selectedEdgeActive: false,
        detailEditingActive: false,
        canvasEditingActive: false,
        atlasSummaryEditingActive: false,
        leftSidebarOpen: false,
        rightPanelOpen: false,
        inWorkspace: true,
      }),
    ).toBe("close_native_connect_dialog");

    // P2-2: Native 401/unauthenticated session revocation clears IDB vault_keys AND cached cloud local_secrets
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge } = createMockNativeBridge({
      platform: "macos",
      initialStore: {
        adhd_brainstorm_native_worker_tokens_v1: JSON.stringify({
          "https://revoked.example.com": "expired-token",
        }),
        [NATIVE_SERVER_CONFIG_SECURE_KEY]: JSON.stringify({
          apiBaseUrl: "https://revoked.example.com",
          recentServerUrls: ["https://revoked.example.com"],
          offlineModeChosen: false,
        }),
      },
    });
    __setPlatformBridgeForTest(bridge);

    const storage = new MemoryStorage();
    const vaultSalt = "MDEyMzQ1Njc4OWFiY2RlZg==";
    const mk = await deriveMasterKey("secret-password-123", vaultSalt);
    const keyStore = new MasterKeyStore(storage);
    await keyStore.saveMasterKey(mk, vaultSalt);
    const encrypted = await encryptSecretWithMasterKey("sk-cloud-cached-secret", mk, vaultSalt);
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-cloud-1",
        name: "Cloud OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ useProxy: false }),
        encrypted_secret: encrypted,
        sync_scope: "cloud",
        created_at: 1000,
        updated_at: 1000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-cloud-1", "sk-cloud-cached-secret");

    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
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
      return makeJsonResponse({ error: "Unauthorized" }, 401);
    });

    render(<SpatialApp storage={storage} fetchImpl={mockFetch} />);

    await waitFor(async () => {
      expect(await keyStore.loadMasterKey(vaultSalt)).toBeNull();
      expect(await storage.getLocalSecret("prof-cloud-1")).toBeNull();
    });
  });

  it("wires macOS MACOS_MENU_EVENT toggle-theme and Shift+Cmd+L to real SpatialApp React theme state, blocks behind fullscreen gates, and cleans up on unmount", async () => {
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    const { bridge, invoked } = createMockNativeBridge({ platform: "macos" });
    __setPlatformBridgeForTest(bridge);

    const mockFetch: typeof fetch = vi.fn(async () => makeJsonResponse({ ok: true }));
    const storage = new MemoryStorage();
    const { unmount } = render(<SpatialApp storage={storage} fetchImpl={mockFetch} />);

    // Cold start displays blocking fullscreen NativeConnectGate
    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).not.toBeNull();
      expect(document.documentElement.dataset.theme).toBe("paper");
    });

    // While blocking gate is open, both MACOS_MENU_EVENT toggle-theme and Shift+Cmd+L are safely blocked
    act(() => {
      window.dispatchEvent(
        new CustomEvent(MACOS_MENU_EVENT, {
          detail: { action: "toggle-theme" },
          cancelable: true,
        }),
      );
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "L",
          code: "KeyL",
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(document.documentElement.dataset.theme).toBe("paper");
    expect(loadLocalPreferences().theme).toBe("paper");

    // Dismiss gate by entering offline canvas
    fireEvent.click(screen.getByRole("button", { name: "先不连云端，本地离线使用" }));
    await waitFor(() => {
      expect(document.querySelector("[data-native-connect-gate]")).toBeNull();
    });

    // 1. Both direct MACOS_MENU_EVENT and dispatchMacosMenuAction("toggle-theme") flip paper <-> star
    //    across React state, DOM, localStorage, and native window theme
    const menuEventToStar = new CustomEvent(MACOS_MENU_EVENT, {
      detail: { action: "toggle-theme" },
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(menuEventToStar);
    });
    expect(menuEventToStar.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("star");
      expect(loadLocalPreferences().theme).toBe("star");
      expect(
        invoked.some(
          (entry) => entry.cmd === "plugin:window|set_theme" && entry.args?.value === "dark",
        ),
      ).toBe(true);
    });

    // 2. macOS adapter dispatchMacosMenuAction("toggle-theme") routes through MACOS_MENU_EVENT to flip star -> paper
    let dispatched = false;
    act(() => {
      dispatched = dispatchMacosMenuAction("toggle-theme", bridge);
    });
    expect(dispatched).toBe(true);
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("paper");
      expect(loadLocalPreferences().theme).toBe("paper");
      const themeCalls = invoked.filter((entry) => entry.cmd === "plugin:window|set_theme");
      expect(themeCalls[themeCalls.length - 1]?.args?.value).toBe("light");
    });

    // 3. Shift+Cmd+L keyboard shortcut flips paper -> star and back star -> paper
    const shortcutToStar = new KeyboardEvent("keydown", {
      key: "L",
      code: "KeyL",
      metaKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(shortcutToStar);
    });
    expect(shortcutToStar.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("star");
      expect(loadLocalPreferences().theme).toBe("star");
    });

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "l",
          code: "KeyL",
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await waitFor(() => {
      expect(document.documentElement.dataset.theme).toBe("paper");
      expect(loadLocalPreferences().theme).toBe("paper");
    });

    // 4. Unmounting SpatialApp removes MACOS_MENU_EVENT listener cleanly (no stale toggles)
    unmount();
    const afterUnmountEvent = new CustomEvent(MACOS_MENU_EVENT, {
      detail: { action: "toggle-theme" },
      cancelable: true,
    });
    window.dispatchEvent(afterUnmountEvent);
    expect(afterUnmountEvent.defaultPrevented).toBe(false);
    expect(document.documentElement.dataset.theme).toBe("paper");
    expect(loadLocalPreferences().theme).toBe("paper");
  });

  it("blocks MACOS_MENU_EVENT toggle-theme and Shift+Cmd+L when same-origin blocking AuthGateModal is open", async () => {
    __resetNativeRuntimeForTest();
    const mockFetch: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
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
      return makeJsonResponse({ ok: true });
    });

    const storage = new MemoryStorage();
    render(<SpatialApp storage={storage} fetchImpl={mockFetch} />);

    await waitFor(() => {
      expect(document.querySelector(".auth-gate")).not.toBeNull();
      expect(document.documentElement.dataset.theme).toBe("paper");
    });

    const ev = new CustomEvent(MACOS_MENU_EVENT, {
      detail: { action: "toggle-theme" },
      cancelable: true,
    });
    act(() => {
      window.dispatchEvent(ev);
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "L",
          code: "KeyL",
          metaKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(ev.defaultPrevented).toBe(false);
    expect(document.documentElement.dataset.theme).toBe("paper");
    expect(loadLocalPreferences().theme).toBe("paper");
  });
});
