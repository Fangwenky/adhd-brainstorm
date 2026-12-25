import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { NativePlatformKind, PlatformBridge } from "@adhd-brainstorm/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PINCH_ZOOM_SENSITIVITY } from "../../canvas/gestures.js";
import {
  dispatchMacosMenuAction,
  hasBlockingModalOpen,
  hasSettingsModalOpen,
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

function resolveWebSrcFile(relativePath: string): string {
  const candidates = [
    resolve(process.cwd(), "src", relativePath),
    resolve(process.cwd(), "apps/web/src", relativePath),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(`Could not resolve ${relativePath} from ${process.cwd()}`);
  }
  return found;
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
    vi.useRealTimers();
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

  it("mounts data-native-platform, 80px inset, drag strip with data-ui-overlay, and updates on fullscreen", async () => {
    const { bridge } = createMockBridge("macos");
    const bus = createFakeEventBus();

    const cleanup = initMacosPlatform(bridge, {
      listen: bus.listen,
      queryIsFullscreen: async () => false,
    });
    await Promise.resolve();

    expect(document.documentElement.dataset.nativePlatform).toBe("macos");
    expect(document.documentElement.dataset.nativeFullscreen).toBe("false");
    expect(document.documentElement.style.getPropertyValue("--titlebar-inset-left")).toBe(
      MACOS_TITLEBAR_INSET_WINDOWED,
    );

    const strip = document.querySelector<HTMLElement>(`[${MACOS_DRAG_STRIP_ATTR}="true"]`);
    expect(strip).not.toBeNull();
    expect(strip?.hasAttribute("data-tauri-drag-region")).toBe(true);
    expect(strip?.getAttribute("data-ui-overlay")).toBe("true");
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

  it("hydrates initial fullscreen state via plugin:window|is_fullscreen and gracefully falls back on error", async () => {
    const { bridge } = createMockBridge("macos");
    const bus = createFakeEventBus();

    const cleanupFs = initMacosPlatform(bridge, {
      listen: bus.listen,
      queryIsFullscreen: async () => true,
    });
    await Promise.resolve();
    expect(document.documentElement.dataset.nativeFullscreen).toBe("true");
    expect(document.documentElement.style.getPropertyValue("--titlebar-inset-left")).toBe(
      MACOS_TITLEBAR_INSET_FULLSCREEN,
    );
    cleanupFs();

    const cleanupFallback = initMacosPlatform(bridge, {
      listen: bus.listen,
      queryIsFullscreen: async () => {
        throw new Error("permission denied");
      },
    });
    await Promise.resolve();
    expect(document.documentElement.dataset.nativeFullscreen).toBe("false");
    expect(document.documentElement.style.getPropertyValue("--titlebar-inset-left")).toBe(
      MACOS_TITLEBAR_INSET_WINDOWED,
    );
    cleanupFallback();
  });

  it("prevents duplicate registration, ignores late callbacks after dispose, and clears pending new-canvas timer", async () => {
    vi.useFakeTimers();
    const { bridge } = createMockBridge("macos");
    const bus = createFakeEventBus();

    const firstCleanup = initMacosPlatform(bridge, {
      listen: bus.listen,
      queryIsFullscreen: async () => null,
    });
    const secondCleanup = initMacosPlatform(bridge, {
      listen: bus.listen,
      queryIsFullscreen: async () => null,
    });
    await Promise.resolve();

    expect(document.querySelectorAll(`[${MACOS_DRAG_STRIP_ATTR}]`)).toHaveLength(1);
    expect(bus.count(MACOS_MENU_EVENT)).toBe(1);
    expect(bus.count(MACOS_FULLSCREEN_EVENT)).toBe(1);

    // Stale firstCleanup does not break active second session
    firstCleanup();
    expect(document.documentElement.dataset.nativePlatform).toBe("macos");
    expect(bus.count(MACOS_MENU_EVENT)).toBe(1);

    // Schedule new-canvas timer from workspace mode then immediately cleanup before timer fires
    const root = document.createElement("div");
    root.className = "spatial-root";
    root.dataset.viewMode = "workspace";
    const crumb = document.createElement("nav");
    crumb.className = "hud--crumb";
    const backBtn = document.createElement("button");
    backBtn.className = "hud__link";
    crumb.appendChild(backBtn);
    const dock = document.createElement("div");
    dock.setAttribute("data-hud-dock", "");
    const createCanvasBtn = document.createElement("button");
    createCanvasBtn.className = "hud__pill";
    const createCanvasClicks = vi.fn();
    createCanvasBtn.addEventListener("click", createCanvasClicks);
    dock.appendChild(createCanvasBtn);
    document.body.append(root, crumb, dock);

    bus.emit(MACOS_MENU_EVENT, "new-canvas");
    secondCleanup();
    vi.runAllTimers();
    expect(createCanvasClicks).not.toHaveBeenCalled();

    // Async race: cleanup invoked synchronously before listen resolves unregisters & suppresses late payloads
    let capturedHandler!: (payload: unknown) => void;
    let resolvePendingUnlisten!: (fn: () => void) => void;
    const unlistenSpy = vi.fn();
    const slowListen: MacosEventListenerFn = (_event, handler) => {
      capturedHandler = handler;
      return new Promise<() => void>((resolve) => {
        resolvePendingUnlisten = resolve;
      });
    };
    const earlyCleanup = initMacosPlatform(bridge, {
      listen: slowListen,
      queryIsFullscreen: async () => null,
    });
    earlyCleanup();
    // Even if a late native callback arrives before unlisten runs, disposed guard blocks it
    capturedHandler(true);
    expect(document.documentElement.dataset.nativeFullscreen).toBeUndefined();
    resolvePendingUnlisten(unlistenSpy);
    await Promise.resolve();
    expect(unlistenSpy).toHaveBeenCalledTimes(1);
  });

  it("bridges native-macos-menu actions and computes Cmd+0 zoom-fit via real .workspace-layer .world-container & DEFAULT_PINCH_ZOOM_SENSITIVITY", async () => {
    const { bridge, setThemeSpy } = createMockBridge("macos");
    const bus = createFakeEventBus();

    // Build DOM fixture matching SpatialApp's exact .workspace-layer > .world-container structure
    document.documentElement.dataset.theme = "paper";
    const root = document.createElement("div");
    root.className = "spatial-root";
    root.dataset.viewMode = "workspace";

    const wsLayer = document.createElement("div");
    wsLayer.className = "stage-layer workspace-layer";
    const wsWorld = document.createElement("div");
    wsWorld.className = "world-container";
    wsWorld.style.setProperty("--world-zoom", "2");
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

    const capturedMenuEvents: string[] = [];
    const onMenuCustomEvent = (e: Event) => {
      const detail = (e as CustomEvent<{ action?: string }>).detail;
      if (detail?.action) {
        capturedMenuEvents.push(detail.action);
      }
    };
    window.addEventListener(MACOS_MENU_EVENT, onMenuCustomEvent);

    const capturedWheels: Array<{ deltaY: number; metaKey: boolean; ctrlKey: boolean }> = [];
    wsLayer.addEventListener("wheel", (e: WheelEvent) => {
      capturedWheels.push({ deltaY: e.deltaY, metaKey: e.metaKey, ctrlKey: e.ctrlKey });
    });

    const cleanup = initMacosPlatform(bridge, {
      listen: bus.listen,
      queryIsFullscreen: async () => null,
    });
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
    expect(capturedWheels).toHaveLength(2);
    expect(capturedWheels[0]).toMatchObject({ metaKey: true, ctrlKey: false });
    expect(capturedWheels[0]?.deltaY).toBeLessThan(0);
    expect(capturedWheels[1]?.deltaY).toBeGreaterThan(0);

    // Cmd+0 zoom-fit on --world-zoom: 2 dispatches exact total deltaY = ln(2) / DEFAULT_PINCH_ZOOM_SENSITIVITY
    capturedWheels.length = 0;
    bus.emit(MACOS_MENU_EVENT, "zoom-fit");
    const totalFitDeltaY = capturedWheels.reduce((sum, w) => sum + w.deltaY, 0);
    const expectedFitDeltaY = Math.log(2) / DEFAULT_PINCH_ZOOM_SENSITIVITY;
    expect(capturedWheels.length).toBeGreaterThanOrEqual(2);
    expect(totalFitDeltaY).toBeCloseTo(expectedFitDeltaY, 3);

    // P1-2: toggle-theme outside SettingsModal NEVER mutates dataset.theme/localStorage directly;
    // it only dispatches CustomEvent(MACOS_MENU_EVENT, { detail: { action: "toggle-theme" } }).
    capturedMenuEvents.length = 0;
    bus.emit(MACOS_MENU_EVENT, "toggle-theme");
    expect(document.documentElement.dataset.theme).toBe("paper");
    expect(window.localStorage.length).toBe(0);
    expect(setThemeSpy).not.toHaveBeenCalled();
    expect(capturedMenuEvents).toEqual(["toggle-theme"]);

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
    window.removeEventListener(MACOS_MENU_EVENT, onMenuCustomEvent);
    cleanup();
  });

  it("blocks menu actions behind blocking modals, restricts settings-modal actions, and guards editable focus for toggle-sidebar", () => {
    const { bridge } = createMockBridge("macos");

    const capturedKeys: string[] = [];
    const onKeyDown = (e: KeyboardEvent) => {
      capturedKeys.push(e.key);
    };
    window.addEventListener("keydown", onKeyDown);

    const sidebarBtn = document.createElement("button");
    sidebarBtn.dataset.leftSidebarToggle = "true";
    const sidebarClicks = vi.fn();
    sidebarBtn.addEventListener("click", sidebarClicks);
    document.body.appendChild(sidebarBtn);

    // 1. Blocking modals (.native-connect, .auth-gate, .native-modal-scrim) block ALL menu actions
    for (const modalClass of ["native-connect", "auth-gate", "native-modal-scrim"]) {
      const modal = document.createElement("div");
      modal.className = modalClass;
      document.body.appendChild(modal);

      expect(hasBlockingModalOpen()).toBe(true);
      for (const action of [
        "settings",
        "search",
        "toggle-sidebar",
        "open-chat",
        "new-canvas",
        "new-note",
        "ask-ai",
        "zoom-in",
        "zoom-out",
        "zoom-fit",
        "toggle-theme",
      ]) {
        expect(dispatchMacosMenuAction(action, bridge)).toBe(false);
      }
      modal.remove();
    }
    expect(capturedKeys).toEqual([]);
    expect(sidebarClicks).not.toHaveBeenCalled();

    // 2. Settings modal blocks canvas/create/zoom/sidebar/search/ask-ai, allows settings close
    //    and allows clicking mounted Settings appearance theme button
    const settingsModal = document.createElement("div");
    settingsModal.className = "settings-modal";
    document.body.appendChild(settingsModal);
    expect(hasSettingsModalOpen()).toBe(true);

    for (const blockedAction of [
      "search",
      "toggle-sidebar",
      "open-chat",
      "new-canvas",
      "new-note",
      "ask-ai",
      "zoom-in",
      "zoom-out",
      "zoom-fit",
      "toggle-theme",
    ]) {
      expect(dispatchMacosMenuAction(blockedAction, bridge)).toBe(false);
    }
    expect(dispatchMacosMenuAction("settings", bridge)).toBe(true);
    expect(capturedKeys).toEqual([","]);

    // When Appearance tab theme buttons are mounted inside SettingsModal, toggle-theme clicks the inactive button
    const fieldset = document.createElement("fieldset");
    fieldset.setAttribute("aria-label", "主题");
    const activeThemeBtn = document.createElement("button");
    activeThemeBtn.setAttribute("aria-pressed", "true");
    const inactiveThemeBtn = document.createElement("button");
    inactiveThemeBtn.setAttribute("aria-pressed", "false");
    const themeBtnClicks = vi.fn();
    inactiveThemeBtn.addEventListener("click", themeBtnClicks);
    fieldset.append(activeThemeBtn, inactiveThemeBtn);
    settingsModal.appendChild(fieldset);

    expect(dispatchMacosMenuAction("toggle-theme", bridge)).toBe(true);
    expect(themeBtnClicks).toHaveBeenCalledTimes(1);
    settingsModal.remove();

    // 3. Editable focus guard blocks toggle-sidebar inside input, textarea, contenteditable, and .cm-editor
    const input = document.createElement("input");
    const textarea = document.createElement("textarea");
    const editableDiv = document.createElement("div");
    editableDiv.setAttribute("contenteditable", "true");
    editableDiv.tabIndex = 0;
    const cmEditor = document.createElement("div");
    cmEditor.className = "cm-editor";
    const cmContent = document.createElement("div");
    cmContent.tabIndex = 0;
    cmEditor.appendChild(cmContent);
    document.body.append(input, textarea, editableDiv, cmEditor);

    for (const target of [input, textarea, editableDiv, cmContent]) {
      target.focus();
      expect(dispatchMacosMenuAction("toggle-sidebar", bridge)).toBe(false);
    }
    expect(sidebarClicks).not.toHaveBeenCalled();

    // Outside editable targets, toggle-sidebar succeeds
    sidebarBtn.focus();
    expect(dispatchMacosMenuAction("toggle-sidebar", bridge)).toBe(true);
    expect(sidebarClicks).toHaveBeenCalledTimes(1);

    window.removeEventListener("keydown", onKeyDown);
  });

  it("keeps macos.css strictly scoped, zero hardcoded colors, drag strip z-index < 15, and all selectors aligned with styles.css", () => {
    const macosCss = readFileSync(resolveWebSrcFile("platform/macos/macos.css"), "utf8");
    const mainCss = readFileSync(resolveWebSrcFile("styles.css"), "utf8");
    const stripped = macosCss.replace(/\/\*[\s\S]*?\*\//g, "");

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

    // .native-macos-drag-strip z-index must stay strictly below .hud (15)
    const dragStripBlock = /\.native-macos-drag-strip\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? "";
    const zIndexMatch = /z-index\s*:\s*(\d+)/.exec(dragStripBlock);
    expect(zIndexMatch).not.toBeNull();
    expect(Number(zIndexMatch?.[1])).toBeLessThan(15);

    // Anti-drift check: every referenced component class name (except our own .native-macos-drag-strip)
    // must exist in styles.css
    const referencedClasses = new Set<string>();
    for (const line of selectorLines) {
      for (const match of line.matchAll(/\.([a-zA-Z_-][a-zA-Z0-9_-]*)/g)) {
        const className = match[1];
        if (className && className !== "native-macos-drag-strip") {
          referencedClasses.add(className);
        }
      }
    }
    expect(referencedClasses.size).toBeGreaterThan(0);
    for (const className of referencedClasses) {
      const pattern = new RegExp(
        `\\.${className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-zA-Z0-9_-])`,
      );
      expect(mainCss, `Class .${className} in macos.css missing from styles.css`).toMatch(pattern);
    }
  });
});
