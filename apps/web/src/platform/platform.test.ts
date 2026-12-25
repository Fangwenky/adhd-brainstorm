import { afterEach, describe, expect, it, vi } from "vitest";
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
});
