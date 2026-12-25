import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PlatformBridge } from "@adhd-brainstorm/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTauriPlatformBridge } from "../tauriAdapter.js";
import { initWindowsPlatform, WINDOWS_MAXIMIZED_EVENT } from "./index.js";

function createMockWindowsBridge(options?: {
  initialMaximized?: boolean;
  dispatchCloseRequested?: () => Promise<boolean>;
}) {
  let maximized = options?.initialMaximized ?? false;
  const minimize = vi.fn(async () => {});
  const toggleMaximize = vi.fn(async () => {
    maximized = !maximized;
  });
  const close = vi.fn(async () => {});
  const isMaximized = vi.fn(async () => maximized);

  const bridge: PlatformBridge & {
    dispatchCloseRequested?: () => Promise<boolean>;
  } = {
    platform: "windows",
    isNative: true,
    appVersion: "1.0.0",
    hasLocalCliBridge: false,
    secureStorage: {
      get: vi.fn(async () => null),
      set: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
    },
    streamHttp: vi.fn(async () => {}),
    windowControls: {
      minimize,
      toggleMaximize,
      close,
      isMaximized,
      onCloseRequested: vi.fn(() => () => {}),
      setTheme: vi.fn(async () => {}),
      startDragging: vi.fn(async () => {}),
    },
    safeArea: {
      getInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0, ime: 0 }),
      subscribe: () => () => {},
    },
    onHardwareBack: () => () => {},
    signalFirstFrameReady: vi.fn(async () => {}),
    openExternalUrl: vi.fn(async () => {}),
    ...(options?.dispatchCloseRequested
      ? { dispatchCloseRequested: options.dispatchCloseRequested }
      : {}),
  };

  return {
    bridge,
    spies: { minimize, toggleMaximize, close, isMaximized },
    setMaximized: (next: boolean) => {
      maximized = next;
    },
  };
}

describe("Windows native platform shell (Stage 1 Lane B)", () => {
  let activeCleanup: (() => void) | null = null;

  afterEach(() => {
    activeCleanup?.();
    activeCleanup = null;
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-native-platform");
    document.documentElement.removeAttribute("data-windows-maximized");
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__?: unknown })
      .__TAURI_EVENT_PLUGIN_INTERNALS__;
  });

  it("mounts data-native-platform, 3 monochrome caption controls, and slim top drag strip, and cleans up completely", async () => {
    const { bridge, spies } = createMockWindowsBridge();
    activeCleanup = initWindowsPlatform(bridge);

    expect(document.documentElement.getAttribute("data-native-platform")).toBe("windows");

    const dragRegion = document.querySelector("[data-windows-drag-region]");
    const captionBar = document.querySelector("[data-windows-caption-bar]");
    expect(dragRegion).not.toBeNull();
    expect(dragRegion?.hasAttribute("data-tauri-drag-region")).toBe(true);
    expect(dragRegion?.getAttribute("data-ui-overlay")).toBe("true");
    expect(captionBar).not.toBeNull();
    expect(captionBar?.getAttribute("data-ui-overlay")).toBe("true");
    expect(captionBar?.getAttribute("data-tauri-drag-region")).toBe("false");

    const minBtn = document.querySelector<HTMLButtonElement>('[data-windows-control="minimize"]');
    const maxBtn = document.querySelector<HTMLButtonElement>('[data-windows-control="maximize"]');
    const closeBtn = document.querySelector<HTMLButtonElement>('[data-windows-control="close"]');
    expect(minBtn).not.toBeNull();
    expect(maxBtn).not.toBeNull();
    expect(closeBtn).not.toBeNull();

    // Clicking minimize/maximize/close invokes PlatformBridge.windowControls
    minBtn?.click();
    expect(spies.minimize).toHaveBeenCalledTimes(1);

    maxBtn?.click();
    await vi.waitFor(() => {
      expect(spies.toggleMaximize).toHaveBeenCalledTimes(1);
      expect(maxBtn?.getAttribute("data-maximized")).toBe("true");
      expect(maxBtn?.getAttribute("aria-label")).toBe("还原窗口");
    });

    closeBtn?.click();
    await vi.waitFor(() => {
      expect(spies.close).toHaveBeenCalledTimes(1);
    });

    // Teardown removes DOM nodes and root attributes cleanly
    activeCleanup();
    activeCleanup = null;
    expect(document.documentElement.getAttribute("data-native-platform")).toBeNull();
    expect(document.documentElement.getAttribute("data-windows-maximized")).toBeNull();
    expect(document.querySelector("[data-windows-caption-bar]")).toBeNull();
    expect(document.querySelector("[data-windows-drag-region]")).toBeNull();
  });

  it("prevents duplicate caption bars and duplicate keyboard listeners on repeated initWindowsPlatform calls", () => {
    const { bridge } = createMockWindowsBridge();
    const firstCleanup = initWindowsPlatform(bridge);
    activeCleanup = initWindowsPlatform(bridge);

    expect(document.querySelectorAll("[data-windows-caption-bar]")).toHaveLength(1);
    expect(document.querySelectorAll("[data-windows-drag-region]")).toHaveLength(1);

    const redoEvents: KeyboardEvent[] = [];
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "z") {
        redoEvents.push(e);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true, cancelable: true }),
    );
    expect(redoEvents).toHaveLength(1);

    // Calling superseded cleanup must not break the active instance
    firstCleanup();
    expect(document.querySelectorAll("[data-windows-caption-bar]")).toHaveLength(1);

    window.removeEventListener("keydown", onKeyDown);
  });

  it("respects Stage 0 close sync guard via TauriPlatformBridgeHandle on close button click", async () => {
    const invoked: string[] = [];
    const tauriBridge = createTauriPlatformBridge({
      platform: "windows",
      bindings: {
        invoke: async <T = unknown>(cmd: string): Promise<T> => {
          invoked.push(cmd);
          if (cmd === "plugin:window|is_maximized") {
            return false as T;
          }
          return undefined as T;
        },
        createChannel: () => ({ id: 1, toJSON: () => "__CHANNEL__:1", cleanup: () => {} }),
      },
    });

    let allowClose = false;
    const closeGuard = vi.fn(async () => allowClose);
    const unsubGuard = tauriBridge.windowControls.onCloseRequested(closeGuard);

    activeCleanup = initWindowsPlatform(tauriBridge);
    const closeBtn = document.querySelector<HTMLButtonElement>('[data-windows-control="close"]');
    expect(closeBtn).not.toBeNull();

    // First click while close guard blocks (e.g. pending cloud sync) -> MUST NOT destroy/close window
    closeBtn?.click();
    await vi.waitFor(() => {
      expect(closeGuard).toHaveBeenCalledTimes(1);
    });
    // Allow first close handler's async finally block to settle before simulating next user click
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      invoked.filter((c) => c === "plugin:window|destroy" || c === "plugin:window|close"),
    ).toHaveLength(0);

    // Second click after guard allows close -> destroys/closes cleanly
    allowClose = true;
    closeBtn?.click();
    await vi.waitFor(() => {
      expect(closeGuard).toHaveBeenCalledTimes(2);
      expect(invoked).toContain("plugin:window|destroy");
    });

    unsubGuard();
  });

  it("toggles maximize on drag strip double-click and syncs maximize/restore icon on native-windows-maximized events", async () => {
    const { bridge, spies } = createMockWindowsBridge();
    const tauriCallbacks = new Map<number, (payload: unknown) => void>();
    let nextCbId = 1;
    const unlistenCalls: unknown[] = [];

    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: (cb: (payload: unknown) => void) => {
        const id = nextCbId++;
        tauriCallbacks.set(id, cb);
        return id;
      },
      unregisterCallback: (id: number) => {
        tauriCallbacks.delete(id);
      },
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "plugin:event|listen") {
          return 42;
        }
        if (cmd === "plugin:event|unlisten") {
          unlistenCalls.push(args);
          return undefined;
        }
        return undefined;
      },
    };

    activeCleanup = initWindowsPlatform(bridge);

    const dragRegion = document.querySelector<HTMLDivElement>("[data-windows-drag-region]");
    const maxBtn = document.querySelector<HTMLButtonElement>('[data-windows-control="maximize"]');
    expect(dragRegion).not.toBeNull();
    expect(maxBtn?.getAttribute("data-maximized")).toBe("false");

    // Double-clicking drag strip calls toggleMaximize
    dragRegion?.dispatchEvent(
      new MouseEvent("dblclick", { button: 0, bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => {
      expect(spies.toggleMaximize).toHaveBeenCalledTimes(1);
      expect(maxBtn?.getAttribute("data-maximized")).toBe("true");
    });

    // Rust native-windows-maximized event updates icon back to non-maximized
    const registeredCallback = Array.from(tauriCallbacks.values())[0];
    expect(registeredCallback).toBeDefined();
    registeredCallback?.({ event: WINDOWS_MAXIMIZED_EVENT, payload: false });
    expect(maxBtn?.getAttribute("data-maximized")).toBe("false");
    expect(document.documentElement.getAttribute("data-windows-maximized")).toBe("false");

    // CustomEvent fallback also updates state
    window.dispatchEvent(new CustomEvent(WINDOWS_MAXIMIZED_EVENT, { detail: true }));
    expect(maxBtn?.getAttribute("data-maximized")).toBe("true");

    // Cleanup unregisters Tauri event listener
    activeCleanup();
    activeCleanup = null;
    expect(unlistenCalls).toHaveLength(1);
    expect(tauriCallbacks.size).toBe(0);
  });

  it("bridges Ctrl+Y to Ctrl+Shift+Z outside editable inputs/CM6 and leaves editable inputs untouched", () => {
    const { bridge } = createMockWindowsBridge();
    activeCleanup = initWindowsPlatform(bridge);

    const bridgedEvents: KeyboardEvent[] = [];
    const listener = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "z") {
        bridgedEvents.push(e);
      }
    };
    window.addEventListener("keydown", listener);

    // Outside editable inputs -> Ctrl+Y prevents default and dispatches Ctrl+Shift+Z
    const canvasKeyEvent = new KeyboardEvent("keydown", {
      key: "y",
      code: "KeyY",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(canvasKeyEvent);
    expect(canvasKeyEvent.defaultPrevented).toBe(true);
    expect(bridgedEvents).toHaveLength(1);

    // Inside <input> -> Ctrl+Y is NOT intercepted
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    const inputKeyEvent = new KeyboardEvent("keydown", {
      key: "y",
      code: "KeyY",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(inputKeyEvent);
    expect(inputKeyEvent.defaultPrevented).toBe(false);
    expect(bridgedEvents).toHaveLength(1);

    // Inside CodeMirror 6 (.cm-editor) -> Ctrl+Y is NOT intercepted
    const cmEditor = document.createElement("div");
    cmEditor.className = "cm-editor";
    const cmContent = document.createElement("div");
    cmContent.className = "cm-content";
    cmContent.setAttribute("contenteditable", "true");
    cmEditor.appendChild(cmContent);
    document.body.appendChild(cmEditor);
    const cmKeyEvent = new KeyboardEvent("keydown", {
      key: "y",
      code: "KeyY",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    cmContent.dispatchEvent(cmKeyEvent);
    expect(cmKeyEvent.defaultPrevented).toBe(false);
    expect(bridgedEvents).toHaveLength(1);

    window.removeEventListener("keydown", listener);
  });

  it("blocks WebView2 page zoom hotkeys (Ctrl+0, Ctrl+=, Ctrl+-) and cleans up listener on unmount", () => {
    const { bridge } = createMockWindowsBridge();
    activeCleanup = initWindowsPlatform(bridge);

    for (const combo of [
      { key: "0", code: "Digit0" },
      { key: "=", code: "Equal" },
      { key: "+", code: "Equal" },
      { key: "-", code: "Minus" },
    ]) {
      const ev = new KeyboardEvent("keydown", {
        key: combo.key,
        code: combo.code,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }

    // After cleanup, listener is removed and shortcuts are no longer intercepted
    activeCleanup();
    activeCleanup = null;

    const afterCleanup = new KeyboardEvent("keydown", {
      key: "=",
      code: "Equal",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(afterCleanup);
    expect(afterCleanup.defaultPrevented).toBe(false);
  });

  it("windows.css is strictly scoped to html[data-native-platform='windows'] and contains zero hardcoded colors", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, "windows.css"), "utf8");

    // Zero raw hex/rgb/rgba/hsl colors
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).not.toMatch(/\bhsla?\s*\(/i);

    // Every CSS rule selector must be scoped under html[data-native-platform="windows"]
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
    const selectorLines = stripped
      .split("{")
      .slice(0, -1)
      .map((chunk) => chunk.split("}").pop()?.trim() ?? "")
      .filter((sel) => sel.length > 0 && !sel.startsWith("@"));
    expect(selectorLines.length).toBeGreaterThan(0);
    for (const sel of selectorLines) {
      for (const part of sel.split(",")) {
        expect(part.trim().startsWith('html[data-native-platform="windows"]')).toBe(true);
      }
    }

    // [P1-2] Drag strip z-index must stay strictly below .hud/.hud--banner (z-index: 15)
    const dragBlockMatch = stripped.match(/\.native-win-drag-region\s*\{([^}]*)\}/);
    expect(dragBlockMatch).not.toBeNull();
    const zMatch = dragBlockMatch?.[1]?.match(/z-index\s*:\s*(\d+)/);
    expect(zMatch).not.toBeNull();
    const dragZIndex = Number(zMatch?.[1]);
    expect(dragZIndex).toBeGreaterThan(0);
    expect(dragZIndex).toBeLessThan(15);
  });

  it("[P1-1] unlistens Tauri maximized event even when plugin:event|listen resolves after cleanup (React StrictMode)", async () => {
    const { bridge } = createMockWindowsBridge();
    let resolveListen!: (eventId: number) => void;
    const listenPromise = new Promise<number>((resolve) => {
      resolveListen = resolve;
    });
    const unlistenCalls: Array<Record<string, unknown> | undefined> = [];
    const unregisterListenerCalls: Array<{ event: string; eventId: number }> = [];
    const unregisterCallbackCalls: number[] = [];

    (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" } },
      transformCallback: () => 7,
      unregisterCallback: (id: number) => {
        unregisterCallbackCalls.push(id);
      },
      invoke: async (cmd: string, args?: Record<string, unknown>) => {
        if (cmd === "plugin:event|listen") {
          return listenPromise;
        }
        if (cmd === "plugin:event|unlisten") {
          unlistenCalls.push(args);
          return undefined;
        }
        return undefined;
      },
    };
    (
      window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }
    ).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: (event: string, eventId: number) => {
        unregisterListenerCalls.push({ event, eventId });
      },
    };

    const cleanup = initWindowsPlatform(bridge);
    // Unmount synchronously BEFORE plugin:event|listen resolves (StrictMode double-mount pattern)
    cleanup();
    expect(unregisterCallbackCalls).toEqual([7]);
    expect(unlistenCalls).toHaveLength(0);

    // Late resolution of listen must still cleanly unlisten the Rust backend listener
    resolveListen(42);
    await vi.waitFor(() => {
      expect(unlistenCalls).toEqual([{ event: WINDOWS_MAXIMIZED_EVENT, eventId: 42 }]);
    });
    expect(unregisterListenerCalls).toEqual([{ event: WINDOWS_MAXIMIZED_EVENT, eventId: 42 }]);
    expect(unregisterCallbackCalls).toEqual([7]);
  });

  it("[P2-1] Ctrl+Y bridge skips open modals, supports code KeyY, and ignores key repeat", () => {
    const { bridge } = createMockWindowsBridge();
    activeCleanup = initWindowsPlatform(bridge);

    const bridgedEvents: KeyboardEvent[] = [];
    const listener = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "z") {
        bridgedEvents.push(e);
      }
    };
    window.addEventListener("keydown", listener);

    // Non-Latin layout emitting code="KeyY" still bridges
    const codeKeyYEvent = new KeyboardEvent("keydown", {
      key: "н",
      code: "KeyY",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(codeKeyYEvent);
    expect(codeKeyYEvent.defaultPrevented).toBe(true);
    expect(bridgedEvents).toHaveLength(1);

    // Key repeat is ignored to prevent runaway redo bursts
    const repeatEvent = new KeyboardEvent("keydown", {
      key: "y",
      code: "KeyY",
      ctrlKey: true,
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(repeatEvent);
    expect(repeatEvent.defaultPrevented).toBe(false);
    expect(bridgedEvents).toHaveLength(1);

    // Open modals (.settings-modal, .native-connect, .auth-gate) exempt Ctrl+Y
    for (const modalClass of ["settings-modal", "native-connect", "auth-gate"]) {
      const modal = document.createElement("div");
      modal.className = modalClass;
      document.body.appendChild(modal);

      const modalEvent = new KeyboardEvent("keydown", {
        key: "y",
        code: "KeyY",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(modalEvent);
      expect(modalEvent.defaultPrevented).toBe(false);
      expect(bridgedEvents).toHaveLength(1);

      modal.remove();
    }

    window.removeEventListener("keydown", listener);
  });
});
