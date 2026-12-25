import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NativePlatformKind, PlatformBridge } from "@adhd-brainstorm/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadLocalPreferences } from "../../persistence/localPreferences.js";
import {
  dispatchMacosMenuAction,
  initMacosPlatform,
  MACOS_DRAG_STRIP_ATTR,
  MACOS_FULLSCREEN_EVENT,
  MACOS_MENU_EVENT,
  MACOS_TITLEBAR_INSET_FULLSCREEN,
  MACOS_TITLEBAR_INSET_WINDOWED,
  type MacosEventListenerFn,
} from "./index.js";

function createMockBridge(
  platform: NativePlatformKind,
  isNative = platform !== "web",
): {
  readonly bridge: PlatformBridge;
  readonly setThemeSpy: ReturnType<typeof vi.fn>;
} {
  const setThemeSpy = vi.fn(async () => {});
  const bridge: PlatformBridge = {
    platform,
    isNative,
    appVersion: "1.0.0",
    hasLocalCliBridge: false,
    secureStorage: {
      get: async () => null,
      set: async () => {},
      remove: async () => {},
    },
    streamHttp: async () => {},
    windowControls: {
      minimize: async () => {},
      toggleMaximize: async () => {},
      close: async () => {},
      isMaximized: async () => false,
      onCloseRequested: () => () => {},
      setTheme: setThemeSpy,
      startDragging: async () => {},
    },
    safeArea: {
      getInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0, ime: 0 }),
      subscribe: () => () => {},
    },
    onHardwareBack: () => () => {},
    signalFirstFrameReady: async () => {},
    openExternalUrl: async () => {},
  };
  return { bridge, setThemeSpy };
}

function createFakeEventBus() {
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const unlistenCalls: string[] = [];

  const listen: MacosEventListenerFn = async (event, handler) => {
    let set = handlers.get(event);
    if (!set) {
      set = new Set();
      handlers.set(event, set);
    }
    set.add(handler);
    return () => {
      unlistenCalls.push(event);
      set?.delete(handler);
    };
  };

  const emit = (event: string, payload: unknown) => {
    const set = handlers.get(event);
    if (!set) return;
    for (const handler of Array.from(set)) {
      handler(payload);
    }
  };

  const count = (event: string) => handlers.get(event)?.size ?? 0;

  return { listen, emit, count, unlistenCalls };
}

describe("macOS platform shell adapter", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    delete document.documentElement.dataset.nativePlatform;
    delete document.documentElement.dataset.nativeFullscreen;
    delete document.documentElement.dataset.theme;
    document.documentElement.style.removeProperty("--titlebar-inset-left");
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is a strict no-op on non-macOS platforms (web, windows, android)", () => {
    for (const platform of ["web", "windows", "android"] as const) {
      const { bridge } = createMockBridge(platform);
      const bus = createFakeEventBus();
      const cleanup = initMacosPlatform(bridge, { listen: bus.listen });

      expect(document.documentElement.dataset.nativePlatform).toBeUndefined();
      expect(document.documentElement.style.getPropertyValue("--titlebar-inset-left")).toBe("");
      expect(document.querySelector(`[${MACOS_DRAG_STRIP_ATTR}]`)).toBeNull();
      expect(bus.count(MACOS_MENU_EVENT)).toBe(0);
      expect(bus.count(MACOS_FULLSCREEN_EVENT)).toBe(0);

      cleanup();
    }
  });

  it("mounts data-native-platform, 80px inset, and 44px drag strip, and updates smoothly on fullscreen", async () => {
    const { bridge } = createMockBridge("macos");
    const bus = createFakeEventBus();

    const cleanup = initMacosPlatform(bridge, { listen: bus.listen });
    await Promise.resolve();

    expect(document.documentElement.dataset.nativePlatform).toBe("macos");
    expect(document.documentElement.dataset.nativeFullscreen).toBe("false");
    expect(document.documentElement.style.getPropertyValue("--titlebar-inset-left")).toBe(
      MACOS_TITLEBAR_INSET_WINDOWED,
    );

    const strip = document.querySelector<HTMLElement>(`[${MACOS_DRAG_STRIP_ATTR}="true"]`);
    expect(strip).not.toBeNull();
    expect(strip?.hasAttribute("data-tauri-drag-region")).toBe(true);
    expect(strip?.getAttribute("aria-hidden")).toBe("true");
    expect(document.body.firstElementChild).toBe(strip);

    // Enter fullscreen -> inset shrinks to 12px
    bus.emit(MACOS_FULLSCREEN_EVENT, true);
    expect(document.documentElement.dataset.nativeFullscreen).toBe("true");
    expect(document.documentElement.style.getPropertyValue("--titlebar-inset-left")).toBe(
      MACOS_TITLEBAR_INSET_FULLSCREEN,
    );

    // Non-boolean payloads are safely ignored
    bus.emit(MACOS_FULLSCREEN_EVENT, "invalid");
    expect(document.documentElement.dataset.nativeFullscreen).toBe("true");

    // Exit fullscreen -> inset restores to 80px
    bus.emit(MACOS_FULLSCREEN_EVENT, false);
    expect(document.documentElement.dataset.nativeFullscreen).toBe("false");
    expect(document.documentElement.style.getPropertyValue("--titlebar-inset-left")).toBe(
      MACOS_TITLEBAR_INSET_WINDOWED,
    );

    // Cleanup tears down attributes, drag strip, and Tauri listeners
    cleanup();
    expect(document.documentElement.dataset.nativePlatform).toBeUndefined();
    expect(document.documentElement.dataset.nativeFullscreen).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--titlebar-inset-left")).toBe("");
    expect(document.querySelector(`[${MACOS_DRAG_STRIP_ATTR}]`)).toBeNull();
    expect(bus.count(MACOS_MENU_EVENT)).toBe(0);
    expect(bus.count(MACOS_FULLSCREEN_EVENT)).toBe(0);
  });

  it("prevents duplicate listener registration and handles teardown before async listen resolves", async () => {
    const { bridge } = createMockBridge("macos");
    const bus = createFakeEventBus();

    const firstCleanup = initMacosPlatform(bridge, { listen: bus.listen });
    const secondCleanup = initMacosPlatform(bridge, { listen: bus.listen });
    await Promise.resolve();

    expect(document.querySelectorAll(`[${MACOS_DRAG_STRIP_ATTR}]`)).toHaveLength(1);
    expect(bus.count(MACOS_MENU_EVENT)).toBe(1);
    expect(bus.count(MACOS_FULLSCREEN_EVENT)).toBe(1);

    // Calling stale firstCleanup does not break active second session
    firstCleanup();
    expect(document.documentElement.dataset.nativePlatform).toBe("macos");
    expect(bus.count(MACOS_MENU_EVENT)).toBe(1);

    secondCleanup();
    expect(bus.count(MACOS_MENU_EVENT)).toBe(0);

    // Async race: cleanup invoked synchronously before listen resolves still unregisters cleanly
    let resolvePendingUnlisten!: (fn: () => void) => void;
    const unlistenSpy = vi.fn();
    const slowListen: MacosEventListenerFn = () =>
      new Promise<() => void>((resolve) => {
        resolvePendingUnlisten = resolve;
      });
    const earlyCleanup = initMacosPlatform(bridge, { listen: slowListen });
    earlyCleanup();
    resolvePendingUnlisten(unlistenSpy);
    await Promise.resolve();
    expect(unlistenSpy).toHaveBeenCalledTimes(1);
  });

  it("bridges native-macos-menu keyboard, sidebar, chat, create, zoom, and theme actions cleanly", async () => {
    const { bridge, setThemeSpy } = createMockBridge("macos");
    const bus = createFakeEventBus();

    // Build minimal DOM fixture mirroring SpatialApp controls
    document.documentElement.dataset.theme = "paper";
    const root = document.createElement("div");
    root.className = "spatial-root";
    root.dataset.viewMode = "workspace";

    const wsLayer = document.createElement("div");
    wsLayer.className = "stage-layer workspace-layer";
    const wsWorld = document.createElement("div");
    wsWorld.className = "world-container workspace-world";
    wsWorld.style.setProperty("--world-zoom", "1.5");
    wsLayer.appendChild(wsWorld);
    root.appendChild(wsLayer);

    const sidebarBtn = document.createElement("button");
    sidebarBtn.dataset.leftSidebarToggle = "true";
    const sidebarClicks = vi.fn();
    sidebarBtn.addEventListener("click", sidebarClicks);

    const chatBtn = document.createElement("button");
    chatBtn.dataset.brainstormLaunchBtn = "true";
    const chatClicks = vi.fn();
    chatBtn.addEventListener("click", chatClicks);

    const newNoteBtn = document.createElement("button");
    newNoteBtn.dataset.dockCreateDefault = "note";
    const newNoteClicks = vi.fn();
    newNoteBtn.addEventListener("click", newNoteClicks);

    document.body.append(root, sidebarBtn, chatBtn, newNoteBtn);

    const capturedKeys: Array<{ key: string; metaKey: boolean }> = [];
    const onKeyDown = (e: KeyboardEvent) => {
      capturedKeys.push({ key: e.key, metaKey: e.metaKey });
    };
    window.addEventListener("keydown", onKeyDown);

    const capturedWheels: Array<{ deltaY: number; metaKey: boolean; ctrlKey: boolean }> = [];
    wsLayer.addEventListener("wheel", (e: WheelEvent) => {
      capturedWheels.push({ deltaY: e.deltaY, metaKey: e.metaKey, ctrlKey: e.ctrlKey });
    });

    const cleanup = initMacosPlatform(bridge, { listen: bus.listen });
    await Promise.resolve();

    bus.emit(MACOS_MENU_EVENT, "search");
    bus.emit(MACOS_MENU_EVENT, "settings");
    bus.emit(MACOS_MENU_EVENT, "ask-ai");
    expect(capturedKeys).toEqual([
      { key: "k", metaKey: true },
      { key: ",", metaKey: true },
      { key: "j", metaKey: true },
    ]);

    bus.emit(MACOS_MENU_EVENT, "toggle-sidebar");
    expect(sidebarClicks).toHaveBeenCalledTimes(1);

    bus.emit(MACOS_MENU_EVENT, "open-chat");
    expect(chatClicks).toHaveBeenCalledTimes(1);

    bus.emit(MACOS_MENU_EVENT, "new-note");
    expect(newNoteClicks).toHaveBeenCalledTimes(1);

    bus.emit(MACOS_MENU_EVENT, "zoom-in");
    bus.emit(MACOS_MENU_EVENT, "zoom-out");
    bus.emit(MACOS_MENU_EVENT, "zoom-fit");
    expect(capturedWheels.length).toBeGreaterThanOrEqual(3);
    expect(capturedWheels[0]).toMatchObject({ metaKey: true, ctrlKey: false });
    expect(capturedWheels[0]?.deltaY).toBeLessThan(0);
    expect(capturedWheels[1]?.deltaY).toBeGreaterThan(0);
    expect(capturedWheels[2]?.deltaY).toBeGreaterThan(0);

    // Toggle theme switches paper -> star, persists preference, and notifies native window
    bus.emit(MACOS_MENU_EVENT, "toggle-theme");
    expect(document.documentElement.dataset.theme).toBe("star");
    expect(loadLocalPreferences().theme).toBe("star");
    expect(setThemeSpy).toHaveBeenCalledWith("dark");

    // Toggle again switches star -> paper
    bus.emit(MACOS_MENU_EVENT, "toggle-theme");
    expect(document.documentElement.dataset.theme).toBe("paper");
    expect(setThemeSpy).toHaveBeenCalledWith("light");

    // Unknown action returns false without throwing
    expect(dispatchMacosMenuAction("non-existent-action", bridge)).toBe(false);

    // Defense-in-depth WebView zoom hotkey guard prevents default on Cmd+= / Cmd+- / Cmd+0
    const zoomKeyEvent = new KeyboardEvent("keydown", {
      key: "=",
      metaKey: true,
      cancelable: true,
    });
    window.dispatchEvent(zoomKeyEvent);
    expect(zoomKeyEvent.defaultPrevented).toBe(true);

    window.removeEventListener("keydown", onKeyDown);
    cleanup();
  });

  it("keeps macos.css strictly scoped to html[data-native-platform='macos'] with zero hardcoded colors", () => {
    const candidates = [
      resolve(process.cwd(), "src/platform/macos/macos.css"),
      resolve(process.cwd(), "apps/web/src/platform/macos/macos.css"),
    ];
    const cssPath = candidates.find((p) => existsSync(p));
    expect(cssPath).toBeDefined();
    const css = readFileSync(cssPath ?? "", "utf8");
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");

    // Zero hardcoded colors (no hex, rgb/rgba, hsl/hsla)
    expect(stripped).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stripped).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/i);

    // Every non-@media selector block must scope under html[data-native-platform="macos"]
    const selectorLines = stripped
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => (line.endsWith("{") || line.endsWith(",")) && !line.startsWith("@"));
    expect(selectorLines.length).toBeGreaterThan(0);
    for (const line of selectorLines) {
      expect(line).toContain('html[data-native-platform="macos"]');
    }
  });
});
