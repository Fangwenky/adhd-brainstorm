import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearBoundServerConfig,
  flushServerConfigBackupForTest,
  hydrateServerConfigFromNative,
  loadServerConfigSync,
  NATIVE_SERVER_CONFIG_SECURE_KEY,
  normalizeServerUrlInput,
  SERVER_CONFIG_STORAGE_KEY,
  saveServerConfig,
  setPersistedApiBaseUrl,
} from "../persistence/serverConfigStore.js";
import {
  __resetNativeRuntimeForTest,
  __resetPlatformBridgeForTest,
  __setNativeRuntimeOverrideForTest,
  __setPlatformBridgeForTest,
  createTauriPlatformBridge,
  createWebPlatformBridge,
  detectNativePlatform,
  formatPlatformDisplayName,
  formatShortcut,
  getPlatformBridge,
  getShortcutLabel,
  initPlatformShell,
  isDesktopNativeRuntime,
  isNativeRuntime,
  type TauriHttpStreamEventPayload,
  type TauriIpcBindings,
} from "./index.js";

describe("v1.0-M0 PlatformBridge, runtime detection, shortcuts & adapters", () => {
  afterEach(() => {
    __resetNativeRuntimeForTest();
    __resetPlatformBridgeForTest();
    delete document.documentElement.dataset.platform;
    delete document.documentElement.dataset.native;
    vi.restoreAllMocks();
  });

  it("detects web vs native runtimes across tauri://, http://tauri.localhost, https://tauri.localhost, and __TAURI_INTERNALS__", () => {
    expect(isNativeRuntime()).toBe(false);
    expect(detectNativePlatform()).toBe("web");
    expect(isDesktopNativeRuntime()).toBe(false);

    const makeWin = (protocol: string, hostname: string, extra: Record<string, unknown> = {}) =>
      ({
        location: { protocol, hostname },
        ...extra,
      }) as unknown as Window;

    expect(isNativeRuntime(makeWin("tauri:", "localhost"))).toBe(true);
    expect(isNativeRuntime(makeWin("http:", "tauri.localhost"))).toBe(true);
    expect(isNativeRuntime(makeWin("https:", "tauri.localhost"))).toBe(true);
    expect(isNativeRuntime(makeWin("https:", "app.tauri.localhost"))).toBe(true);
    expect(isNativeRuntime(makeWin("https:", "example.com", { __TAURI_INTERNALS__: {} }))).toBe(
      true,
    );
    expect(isNativeRuntime(makeWin("https:", "example.com"))).toBe(false);

    expect(
      detectNativePlatform(makeWin("tauri:", "localhost"), {
        platform: "MacIntel",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
      }),
    ).toBe("macos");
    expect(
      detectNativePlatform(makeWin("https:", "tauri.localhost"), {
        platform: "Win32",
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      }),
    ).toBe("windows");
    expect(
      detectNativePlatform(makeWin("https:", "tauri.localhost"), {
        platform: "Linux armv8l",
        userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9)",
      }),
    ).toBe("android");

    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "windows" });
    expect(isNativeRuntime()).toBe(true);
    expect(detectNativePlatform()).toBe("windows");
    expect(isDesktopNativeRuntime()).toBe(true);
    expect(formatPlatformDisplayName("windows")).toBe("Windows");
    expect(formatPlatformDisplayName("macos")).toBe("macOS");
    expect(formatPlatformDisplayName("android")).toBe("Android");
  });

  it("formats cross-platform keyboard shortcuts for macOS vs Windows", () => {
    expect(formatShortcut({ modifiers: ["shift", "mod"], key: "z" }, "macos")).toBe("⇧⌘Z");
    expect(formatShortcut({ modifiers: ["mod"], key: "Enter" }, "macos")).toBe("⌘↩");
    expect(formatShortcut({ modifiers: ["ctrl", "alt", "mod"], key: "k" }, "macos")).toBe("⌃⌥⌘K");

    expect(formatShortcut({ modifiers: ["shift", "mod"], key: "z" }, "windows")).toBe(
      "Ctrl+Shift+Z",
    );
    expect(formatShortcut({ modifiers: ["mod"], key: "Enter" }, "windows")).toBe("Ctrl+Enter");
    expect(formatShortcut({ modifiers: ["alt", "mod"], key: "k" }, "windows")).toBe("Ctrl+Alt+K");

    expect(getShortcutLabel("settings", "macos")).toBe("⌘,");
    expect(getShortcutLabel("settings", "windows")).toBe("Ctrl+,");
    expect(getShortcutLabel("redo", "macos")).toBe("⇧⌘Z");
    expect(getShortcutLabel("redo", "windows")).toBe("Ctrl+Y");
    expect(getShortcutLabel("search", "windows")).toBe("Ctrl+K");
  });

  it("provides zero-overhead webAdapter streaming, storage, and safe openExternalUrl", async () => {
    const encoder = new TextEncoder();
    const mockFetch: typeof fetch = vi.fn(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode("data: hello\n\n"));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    });

    const bridge = createWebPlatformBridge(mockFetch);
    expect(bridge.platform).toBe("web");
    expect(bridge.isNative).toBe(false);
    expect(bridge.hasLocalCliBridge).toBe(false);

    await bridge.secureStorage.set("k1", "v1");
    expect(await bridge.secureStorage.get("k1")).toBe("v1");
    await bridge.secureStorage.remove("k1");
    expect(await bridge.secureStorage.get("k1")).toBeNull();

    const received: string[] = [];
    const decoder = new TextDecoder();
    let gotStatus = 0;
    let doneCalled = false;

    await bridge.streamHttp(
      {
        url: "https://api.example.com/stream",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      },
      {
        onMeta(meta) {
          gotStatus = meta.status;
        },
        onChunk(chunk) {
          received.push(decoder.decode(chunk));
        },
        onDone() {
          doneCalled = true;
        },
      },
    );

    expect(gotStatus).toBe(200);
    expect(received.join("")).toBe("data: hello\n\ndata: [DONE]\n\n");
    expect(doneCalled).toBe(true);

    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    await bridge.openExternalUrl("javascript:alert(1)");
    expect(openSpy).not.toHaveBeenCalled();
    await bridge.openExternalUrl("https://github.com/Fangwenky/adhd-brainstorm");
    expect(openSpy).toHaveBeenCalledWith(
      "https://github.com/Fangwenky/adhd-brainstorm",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("bridges Tauri IPC commands for secureStorage, Channel SSE streaming, AbortSignal cancellation, window controls & back button", async () => {
    const store = new Map<string, string>();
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
          case "plugin:window|is_maximized":
            return true as T;
          case "native_http_stream_start": {
            const channel = args?.onEvent as { id: number };
            const emit = channels.get(channel.id);
            if (args?.url === "https://stream.example.com/ok") {
              queueMicrotask(() => {
                emit?.({
                  event: "meta",
                  data: { status: 200, headers: { "content-type": "text/event-stream" } },
                });
                emit?.({
                  event: "chunk",
                  data: { bytes: Array.from(new TextEncoder().encode("chunk-1|")) },
                });
                emit?.({
                  event: "chunk",
                  data: { bytes: Array.from(new TextEncoder().encode("chunk-2")) },
                });
                emit?.({ event: "done" });
              });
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

    const bridge = createTauriPlatformBridge({ platform: "macos", appVersion: "1.0.0", bindings });
    expect(bridge.isNative).toBe(true);
    expect(bridge.platform).toBe("macos");
    expect(bridge.hasLocalCliBridge).toBe(false);

    // Secure storage commands
    await bridge.secureStorage.set("tok", "secret-jwt");
    expect(await bridge.secureStorage.get("tok")).toBe("secret-jwt");
    await bridge.secureStorage.remove("tok");
    expect(await bridge.secureStorage.get("tok")).toBeNull();

    // Streaming SSE via Channel
    const chunks: string[] = [];
    let metaStatus = 0;
    await bridge.streamHttp(
      {
        url: "https://stream.example.com/ok",
        method: "POST",
        headers: { Authorization: "Bearer test" },
        body: '{"hello":true}',
      },
      {
        onMeta(meta) {
          metaStatus = meta.status;
        },
        onChunk(bytes) {
          chunks.push(new TextDecoder().decode(bytes));
        },
      },
    );
    expect(metaStatus).toBe(200);
    expect(chunks).toEqual(["chunk-1|", "chunk-2"]);

    // Mid-stream AbortSignal cancellation invokes native_http_stream_abort
    const ac = new AbortController();
    const pendingStream = bridge.streamHttp(
      {
        url: "https://stream.example.com/hang",
        method: "POST",
        headers: {},
        signal: ac.signal,
      },
      {
        onChunk() {},
      },
    );
    await Promise.resolve();
    ac.abort();
    await expect(pendingStream).rejects.toThrow();
    expect(invoked.some((entry) => entry.cmd === "native_http_stream_abort")).toBe(true);

    // Window controls + close requested + first frame + opener + safe area + hardware back
    expect(await bridge.windowControls.isMaximized()).toBe(true);
    await bridge.windowControls.setTheme("dark");
    await bridge.signalFirstFrameReady();
    await bridge.openExternalUrl("https://example.com/docs");
    expect(invoked.some((entry) => entry.cmd === "plugin:window|set_theme")).toBe(true);
    expect(invoked.some((entry) => entry.cmd === "native_signal_first_frame_ready")).toBe(true);
    expect(invoked.some((entry) => entry.cmd === "plugin:opener|open_url")).toBe(true);

    const unsubClose = bridge.windowControls.onCloseRequested(() => false);
    expect(await bridge.dispatchCloseRequested()).toBe(false);
    unsubClose();
    expect(await bridge.dispatchCloseRequested()).toBe(true);

    const insetsReceived: number[] = [];
    const unsubInsets = bridge.safeArea.subscribe((i) => insetsReceived.push(i.top));
    bridge.updateSafeAreaInsets({ top: 32, bottom: 24, left: 0, right: 0, ime: 280 });
    expect(bridge.safeArea.getInsets().top).toBe(32);
    expect(insetsReceived).toEqual([32]);
    unsubInsets();

    const unsubBack = bridge.onHardwareBack(() => true);
    expect(bridge.dispatchHardwareBack()).toBe(true);
    unsubBack();
    expect(bridge.dispatchHardwareBack()).toBe(false);

    // Platform shell init attaches data attributes
    __setPlatformBridgeForTest(bridge);
    expect(getPlatformBridge()).toBe(bridge);
    const cleanupShell = initPlatformShell();
    expect(document.documentElement.dataset.platform).toBe("macos");
    expect(document.documentElement.dataset.native).toBe("true");
    cleanupShell();
  });

  it("[R2 P2-1] detects darwin as macos rather than misclassifying via 'darwin'.includes('win')", () => {
    const makeWin = (protocol: string, hostname: string) =>
      ({
        location: { protocol, hostname },
      }) as unknown as Window;

    expect(
      detectNativePlatform(makeWin("https:", "tauri.localhost"), {
        platform: "darwin",
        userAgent: "Darwin/24.0.0",
      }),
    ).toBe("macos");
    expect(
      detectNativePlatform(makeWin("https:", "tauri.localhost"), {
        userAgentData: { platform: "darwin" },
        platform: "",
        userAgent: "",
      } as Partial<Navigator>),
    ).toBe("macos");
  });

  it("[R2 P0-1] reorders out-of-order Tauri v2 Channel messages by index (Done before large Chunk) with zero truncation", async () => {
    const callbacks = new Map<number, (raw: unknown) => void>();
    const unregistered: number[] = [];
    let nextCbId = 10;

    const winRec = window as unknown as Record<string, unknown>;
    const prevInternals = winRec.__TAURI_INTERNALS__;
    winRec.__TAURI_INTERNALS__ = {
      transformCallback(cb: (raw: unknown) => void) {
        const id = nextCbId++;
        callbacks.set(id, cb);
        return id;
      },
      unregisterCallback(id: number) {
        unregistered.push(id);
        callbacks.delete(id);
      },
      async invoke(cmd: string, args?: Record<string, unknown>) {
        if (cmd === "native_http_stream_start") {
          const ch = args?.onEvent as { id: number };
          const deliver = callbacks.get(ch.id);
          const bigPayload = new TextEncoder().encode("A".repeat(16_384));
          queueMicrotask(() => {
            // Index 0 (Meta) arrives first
            deliver?.({
              index: 0,
              message: {
                event: "meta",
                data: { status: 200, headers: { "content-type": "text/event-stream" } },
              },
            });
            // Index 2 (Done) and Index 3 (end: true) arrive BEFORE Index 1 (large Chunk)!
            deliver?.({ index: 2, message: { event: "done" } });
            deliver?.({ index: 3, end: true });
            // Index 1 (large Chunk) arrives last
            deliver?.({
              index: 1,
              message: { event: "chunk", data: { bytes: bigPayload } },
            });
          });
        }
        return undefined;
      },
    };

    try {
      const bridge = createTauriPlatformBridge({ platform: "macos", appVersion: "1.0.0" });
      const events: string[] = [];
      let totalBytes = 0;

      await bridge.streamHttp(
        {
          url: "https://api.example.com/stream",
          method: "POST",
          headers: {},
          body: "{}",
        },
        {
          onMeta(meta) {
            events.push(`meta:${meta.status}`);
          },
          onChunk(chunk) {
            events.push(`chunk:${chunk.byteLength}`);
            totalBytes += chunk.byteLength;
          },
          onDone() {
            events.push("done");
          },
        },
      );

      expect(events).toEqual(["meta:200", "chunk:16384", "done"]);
      expect(totalBytes).toBe(16_384);
      expect(unregistered.length).toBe(1);
    } finally {
      if (prevInternals === undefined) {
        delete winRec.__TAURI_INTERNALS__;
      } else {
        winRec.__TAURI_INTERNALS__ = prevInternals;
      }
    }
  });

  it("[R2 P0-2] listens for tauri://close-requested with Window target label, calls unregisterListener on cleanup, and never hangs on throwing handler", async () => {
    const callbacks = new Map<number, (raw: unknown) => void>();
    const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    const unregisteredListeners: Array<{ event: string; eventId: number }> = [];
    let nextCbId = 1;

    const winRec = window as unknown as Record<string, unknown>;
    const prevInternals = winRec.__TAURI_INTERNALS__;
    const prevEventInternals = winRec.__TAURI_EVENT_PLUGIN_INTERNALS__;

    winRec.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: "workspace-main" },
      },
      transformCallback(cb: (raw: unknown) => void) {
        const id = nextCbId++;
        callbacks.set(id, cb);
        return id;
      },
      unregisterCallback(id: number) {
        callbacks.delete(id);
      },
      async invoke(cmd: string, args?: Record<string, unknown>) {
        invoked.push({ cmd, args });
        if (cmd === "plugin:event|listen") {
          return 42;
        }
        return undefined;
      },
    };
    winRec.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(event: string, eventId: number) {
        unregisteredListeners.push({ event, eventId });
      },
    };

    try {
      const bridge = createTauriPlatformBridge({ platform: "macos", appVersion: "1.0.0" });
      const unsub = bridge.windowControls.onCloseRequested(async () => {
        throw new Error("boom during close check");
      });

      await Promise.resolve();
      const listenCall = invoked.find((entry) => entry.cmd === "plugin:event|listen");
      expect(listenCall?.args).toMatchObject({
        event: "tauri://close-requested",
        target: { kind: "Window", label: "workspace-main" },
      });

      // Trigger the native event callback; throwing handler must still allow window destroy instead of deadlocking
      const handlerId = listenCall?.args?.handler as number;
      callbacks.get(handlerId)?.({ payload: null });
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(invoked.some((entry) => entry.cmd === "plugin:window|destroy")).toBe(true);

      // Unsubscribe invokes plugin:event|unlisten AND __TAURI_EVENT_PLUGIN_INTERNALS__.unregisterListener
      unsub();
      expect(unregisteredListeners).toEqual([{ event: "tauri://close-requested", eventId: 42 }]);
      expect(
        invoked.some(
          (entry) =>
            entry.cmd === "plugin:event|unlisten" &&
            entry.args?.event === "tauri://close-requested" &&
            entry.args?.eventId === 42,
        ),
      ).toBe(true);
    } finally {
      if (prevInternals === undefined) {
        delete winRec.__TAURI_INTERNALS__;
      } else {
        winRec.__TAURI_INTERNALS__ = prevInternals;
      }
      if (prevEventInternals === undefined) {
        delete winRec.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        winRec.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  it("[R2 P1-2] aborts orphan native stream if aborted during native_http_stream_start with zero unhandledrejection", async () => {
    const invoked: Array<{ cmd: string; args?: Record<string, unknown> }> = [];
    let resolveStart!: () => void;

    const bindings: TauriIpcBindings = {
      async invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
        invoked.push({ cmd, args });
        if (cmd === "native_http_stream_start") {
          await new Promise<void>((resolve) => {
            resolveStart = resolve;
          });
        }
        return undefined as T;
      },
      createChannel() {
        return {
          id: 1,
          toJSON: () => "__CHANNEL__:1",
          cleanup: () => {},
        };
      },
    };

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      const bridge = createTauriPlatformBridge({ platform: "macos", bindings });
      const ac = new AbortController();
      const streamPromise = bridge.streamHttp(
        {
          url: "https://api.example.com/slow-start",
          method: "POST",
          headers: {},
          signal: ac.signal,
        },
        {
          onChunk() {},
        },
      );

      // Abort BEFORE native_http_stream_start resolves
      ac.abort();
      resolveStart();

      await expect(streamPromise).rejects.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 10));

      const abortCalls = invoked.filter((entry) => entry.cmd === "native_http_stream_abort");
      expect(abortCalls.length).toBeGreaterThanOrEqual(2);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("[R2 P1-11] normalizes host:port server inputs, enforces offlineModeChosen invariant, and prevents stale hydration from resurrecting cleared config", async () => {
    window.localStorage.clear();
    expect(normalizeServerUrlInput("localhost:8787")).toEqual({
      ok: true,
      value: "http://localhost:8787",
    });
    expect(normalizeServerUrlInput("127.0.0.1:8787/")).toEqual({
      ok: true,
      value: "http://127.0.0.1:8787",
    });
    expect(normalizeServerUrlInput("worker.example.com:8443")).toEqual({
      ok: true,
      value: "https://worker.example.com:8443",
    });
    expect(normalizeServerUrlInput("javascript:alert(1)").ok).toBe(false);

    // Invariant: non-empty apiBaseUrl forces offlineModeChosen = false
    const forced = saveServerConfig({
      apiBaseUrl: "worker.example.com:8443",
      recentServerUrls: [],
      offlineModeChosen: true,
    });
    expect(forced.apiBaseUrl).toBe("https://worker.example.com:8443");
    expect(forced.offlineModeChosen).toBe(false);

    // Explicit clear in localStorage MUST NOT be resurrected by stale native secureStorage
    __setNativeRuntimeOverrideForTest({ isNative: true, platform: "macos" });
    let resolveDelayedGet!: (value: string | null) => void;
    const delayedBindings: TauriIpcBindings = {
      async invoke<T = unknown>(cmd: string): Promise<T> {
        if (cmd === "native_secure_store_get") {
          return (await new Promise<string | null>((resolve) => {
            resolveDelayedGet = resolve;
          })) as T;
        }
        return undefined as T;
      },
      createChannel() {
        return { id: 1, toJSON: () => "__CHANNEL__:1", cleanup: () => {} };
      },
    };
    __setPlatformBridgeForTest(
      createTauriPlatformBridge({ platform: "macos", bindings: delayedBindings }),
    );

    // 1. Cleared localStorage entry (valid JSON with apiBaseUrl: "") -> hydrate returns cleared config without reading native backup
    setPersistedApiBaseUrl("https://old.example.com");
    await flushServerConfigBackupForTest();
    clearBoundServerConfig();
    const afterClearHydrate = await hydrateServerConfigFromNative();
    expect(afterClearHydrate.apiBaseUrl).toBe("");

    // 2. Concurrent write during in-flight hydrate (when localStorage was initially missing) -> newer write wins
    window.localStorage.removeItem(SERVER_CONFIG_STORAGE_KEY);
    const pendingHydrate = hydrateServerConfigFromNative();
    setPersistedApiBaseUrl("https://newer.example.com");
    resolveDelayedGet(
      JSON.stringify({
        apiBaseUrl: "https://stale.example.com",
        recentServerUrls: ["https://stale.example.com"],
        offlineModeChosen: false,
      }),
    );
    const hydratedAfterRace = await pendingHydrate;
    expect(hydratedAfterRace.apiBaseUrl).toBe("https://newer.example.com");
    expect(loadServerConfigSync().apiBaseUrl).toBe("https://newer.example.com");
    expect(NATIVE_SERVER_CONFIG_SECURE_KEY).toBeTruthy();
  });
});
