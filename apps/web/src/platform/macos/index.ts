import type { PlatformBridge } from "@adhd-brainstorm/shared";
import { loadLocalPreferences, saveLocalPreferences } from "../../persistence/localPreferences.js";

export const MACOS_MENU_EVENT = "native-macos-menu";
export const MACOS_FULLSCREEN_EVENT = "native-macos-fullscreen";
export const MACOS_DRAG_STRIP_ATTR = "data-macos-drag-region";

export const MACOS_TITLEBAR_INSET_WINDOWED = "80px";
export const MACOS_TITLEBAR_INSET_FULLSCREEN = "12px";

export type MacosMenuActionId =
  | "settings"
  | "new-canvas"
  | "new-note"
  | "ask-ai"
  | "toggle-sidebar"
  | "open-chat"
  | "search"
  | "zoom-in"
  | "zoom-out"
  | "zoom-fit"
  | "toggle-theme";

export type MacosEventListenerFn = (
  event: string,
  handler: (payload: unknown) => void,
) => Promise<() => void>;

export interface InitMacosPlatformOptions {
  /** Optional injectable event listener for deterministic unit tests. */
  readonly listen?: MacosEventListenerFn;
}

interface TauriInternalsLike {
  readonly invoke?: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  readonly transformCallback?: (callback?: (response: unknown) => void, once?: boolean) => number;
  readonly unregisterCallback?: (id: number) => void;
  readonly metadata?: {
    readonly currentWindow?: {
      readonly label?: string;
    };
  };
}

interface TauriEventPluginInternalsLike {
  readonly unregisterListener?: (event: string, eventId: number) => void;
}

const PINCH_ZOOM_SENSITIVITY = 0.008;
const MENU_ZOOM_STEP_DELTA_Y = 28;
const MAX_FIT_ZOOM_ITERATIONS = 16;

let activeMacosCleanup: (() => void) | null = null;

function getTauriInternals(): TauriInternalsLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const rec = window as unknown as {
    __TAURI_INTERNALS__?: TauriInternalsLike;
    __TAURI__?: { core?: TauriInternalsLike };
  };
  return rec.__TAURI_INTERNALS__ ?? rec.__TAURI__?.core ?? null;
}

function getTauriEventPluginInternals(): TauriEventPluginInternalsLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const rec = window as unknown as {
    __TAURI_EVENT_PLUGIN_INTERNALS__?: TauriEventPluginInternalsLike;
  };
  return rec.__TAURI_EVENT_PLUGIN_INTERNALS__ ?? null;
}

async function defaultListenTauriEvent(
  event: string,
  handler: (payload: unknown) => void,
): Promise<() => void> {
  const internals = getTauriInternals();
  if (!internals?.invoke || !internals.transformCallback) {
    return () => {};
  }

  const rawLabel = internals.metadata?.currentWindow?.label;
  const label =
    typeof rawLabel === "string" && rawLabel.trim().length > 0 ? rawLabel.trim() : "main";
  const target = { kind: "Window", label };

  const handlerId = internals.transformCallback((raw: unknown) => {
    if (raw && typeof raw === "object" && "payload" in (raw as Record<string, unknown>)) {
      handler((raw as { payload: unknown }).payload);
    } else {
      handler(raw);
    }
  }, false);

  try {
    const eventId = await internals.invoke<number>("plugin:event|listen", {
      event,
      target,
      handler: handlerId,
    });
    let unlistened = false;
    return () => {
      if (unlistened) {
        return;
      }
      unlistened = true;
      getTauriEventPluginInternals()?.unregisterListener?.(event, eventId);
      void internals.invoke?.("plugin:event|unlisten", { event, eventId }).catch(() => {});
      internals.unregisterCallback?.(handlerId);
    };
  } catch {
    internals.unregisterCallback?.(handlerId);
    return () => {};
  }
}

function applyFullscreenInset(isFullscreen: boolean): void {
  if (typeof document === "undefined") {
    return;
  }
  const root = document.documentElement;
  root.dataset.nativeFullscreen = isFullscreen ? "true" : "false";
  root.style.setProperty(
    "--titlebar-inset-left",
    isFullscreen ? MACOS_TITLEBAR_INSET_FULLSCREEN : MACOS_TITLEBAR_INSET_WINDOWED,
  );
}

function mountDragStrip(): HTMLDivElement | null {
  if (typeof document === "undefined" || !document.body) {
    return null;
  }
  const existing = document.querySelector<HTMLDivElement>(`[${MACOS_DRAG_STRIP_ATTR}="true"]`);
  if (existing) {
    return existing;
  }
  const strip = document.createElement("div");
  strip.className = "native-macos-drag-strip";
  strip.setAttribute(MACOS_DRAG_STRIP_ATTR, "true");
  strip.setAttribute("data-tauri-drag-region", "");
  strip.setAttribute("aria-hidden", "true");
  document.body.prepend(strip);
  return strip;
}

function isElementInteractable(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) {
    return false;
  }
  if ("disabled" in el && (el as HTMLButtonElement).disabled) {
    return false;
  }
  return !el.closest("[inert]");
}

function dispatchWindowShortcut(key: string, code: string, shiftKey = false): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code,
      metaKey: true,
      shiftKey,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function getActiveCanvasLayer(): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  const viewMode = document
    .querySelector<HTMLElement>(".spatial-root")
    ?.getAttribute("data-view-mode");
  if (viewMode === "atlas") {
    return document.querySelector<HTMLElement>(".atlas-layer");
  }
  return (
    document.querySelector<HTMLElement>(".workspace-layer") ??
    document.querySelector<HTMLElement>(".atlas-layer")
  );
}

function dispatchCanvasZoomWheel(deltaY: number): boolean {
  const layer = getActiveCanvasLayer();
  if (!layer || typeof window === "undefined") {
    return false;
  }
  const clientX = Math.round((window.innerWidth || 1280) / 2);
  const clientY = Math.round((window.innerHeight || 820) / 2);
  const event = new WheelEvent("wheel", {
    deltaX: 0,
    deltaY,
    deltaMode: 0,
    metaKey: true,
    ctrlKey: false,
    clientX,
    clientY,
    bubbles: true,
    cancelable: true,
  });
  layer.dispatchEvent(event);
  return true;
}

function readCurrentCanvasZoom(): number | null {
  if (typeof document === "undefined") {
    return null;
  }
  const viewMode = document
    .querySelector<HTMLElement>(".spatial-root")
    ?.getAttribute("data-view-mode");
  if (viewMode === "atlas") {
    const atlasWorld = document.querySelector<HTMLElement>(".atlas-world");
    const transform = atlasWorld?.style.transform ?? "";
    const match = /scale\(([0-9.]+)\)/.exec(transform);
    const parsed = match?.[1] ? Number.parseFloat(match[1]) : Number.NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  const wsWorld = document.querySelector<HTMLElement>(".workspace-world");
  const rawZoom = wsWorld?.style.getPropertyValue("--world-zoom") ?? "";
  const parsed = Number.parseFloat(rawZoom);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function dispatchCanvasZoomFit(): boolean {
  const currentZoom = readCurrentCanvasZoom();
  if (currentZoom === null) {
    return false;
  }
  // scaleFactor = exp(-deltaY * PINCH_ZOOM_SENSITIVITY) => deltaY = ln(currentZoom) / sensitivity
  let remainingDeltaY = Math.log(currentZoom) / PINCH_ZOOM_SENSITIVITY;
  if (Math.abs(remainingDeltaY) < 0.5) {
    return true;
  }
  let dispatched = false;
  for (let i = 0; i < MAX_FIT_ZOOM_ITERATIONS && Math.abs(remainingDeltaY) >= 0.5; i += 1) {
    const step = Math.max(-60, Math.min(60, remainingDeltaY));
    dispatched = dispatchCanvasZoomWheel(step) || dispatched;
    remainingDeltaY -= step;
  }
  return dispatched;
}

function handleToggleTheme(bridge: PlatformBridge): void {
  if (typeof document === "undefined") {
    return;
  }
  // If SettingsModal Appearance tab is mounted, click the inactive theme button so React state updates natively.
  const inactiveThemeBtn = document.querySelector<HTMLButtonElement>(
    'fieldset[aria-label="主题"] button[aria-pressed="false"]',
  );
  if (isElementInteractable(inactiveThemeBtn)) {
    inactiveThemeBtn.click();
    return;
  }

  const currentTheme = document.documentElement.dataset.theme === "star" ? "star" : "paper";
  const nextTheme = currentTheme === "star" ? "paper" : "star";
  document.documentElement.dataset.theme = nextTheme;
  const prefs = loadLocalPreferences();
  saveLocalPreferences({ ...prefs, theme: nextTheme });
  void bridge.windowControls.setTheme(nextTheme === "star" ? "dark" : "light");
}

function handleOpenChat(): void {
  if (typeof document === "undefined") {
    return;
  }
  const modeChatBtn = document.querySelector<HTMLButtonElement>('[data-panel-mode-btn="chat"]');
  if (isElementInteractable(modeChatBtn)) {
    modeChatBtn.click();
    return;
  }
  const launchBtn = document.querySelector<HTMLButtonElement>(
    '[data-brainstorm-launch-btn="true"]',
  );
  if (isElementInteractable(launchBtn)) {
    launchBtn.click();
  }
}

function handleNewCanvas(): void {
  if (typeof document === "undefined") {
    return;
  }
  const viewMode = document
    .querySelector<HTMLElement>(".spatial-root")
    ?.getAttribute("data-view-mode");
  if (viewMode === "atlas" || !viewMode) {
    const createCanvasBtn = document.querySelector<HTMLButtonElement>(
      "[data-hud-dock] button.hud__pill:not([data-dock-create-default]):not([data-dock-create-more])",
    );
    if (isElementInteractable(createCanvasBtn)) {
      createCanvasBtn.click();
      return;
    }
  }
  const atlasBackLink = document.querySelector<HTMLButtonElement>(".hud--crumb .hud__link");
  if (isElementInteractable(atlasBackLink)) {
    atlasBackLink.click();
    window.setTimeout(() => {
      const createCanvasBtn = document.querySelector<HTMLButtonElement>(
        "[data-hud-dock] button.hud__pill:not([data-dock-create-default]):not([data-dock-create-more])",
      );
      if (isElementInteractable(createCanvasBtn)) {
        createCanvasBtn.click();
      }
    }, 0);
  }
}

function handleNewNote(): void {
  if (typeof document === "undefined") {
    return;
  }
  const defaultNoteBtn = document.querySelector<HTMLButtonElement>(
    '[data-dock-create-default="note"]',
  );
  if (isElementInteractable(defaultNoteBtn)) {
    defaultNoteBtn.click();
    return;
  }
  const kindNoteBtn = document.querySelector<HTMLButtonElement>('[data-dock-create-kind="note"]');
  if (isElementInteractable(kindNoteBtn)) {
    kindNoteBtn.click();
    return;
  }
  const defaultCreateBtn = document.querySelector<HTMLButtonElement>("[data-dock-create-default]");
  if (isElementInteractable(defaultCreateBtn)) {
    defaultCreateBtn.click();
  }
}

export function dispatchMacosMenuAction(actionId: string, bridge: PlatformBridge): boolean {
  if (typeof window !== "undefined") {
    const customEvent = new CustomEvent(MACOS_MENU_EVENT, {
      detail: { action: actionId },
      cancelable: true,
    });
    if (!window.dispatchEvent(customEvent)) {
      return true;
    }
  }

  switch (actionId as MacosMenuActionId) {
    case "search":
      dispatchWindowShortcut("k", "KeyK");
      return true;
    case "settings":
      dispatchWindowShortcut(",", "Comma");
      return true;
    case "toggle-sidebar": {
      const toggleBtn =
        typeof document !== "undefined"
          ? document.querySelector<HTMLButtonElement>('[data-left-sidebar-toggle="true"]')
          : null;
      if (isElementInteractable(toggleBtn)) {
        toggleBtn.click();
      } else {
        dispatchWindowShortcut("\\", "Backslash");
      }
      return true;
    }
    case "open-chat":
      handleOpenChat();
      return true;
    case "new-canvas":
      handleNewCanvas();
      return true;
    case "new-note":
      handleNewNote();
      return true;
    case "ask-ai":
      dispatchWindowShortcut("j", "KeyJ");
      return true;
    case "zoom-in":
      dispatchCanvasZoomWheel(-MENU_ZOOM_STEP_DELTA_Y);
      return true;
    case "zoom-out":
      dispatchCanvasZoomWheel(MENU_ZOOM_STEP_DELTA_Y);
      return true;
    case "zoom-fit":
      dispatchCanvasZoomFit();
      return true;
    case "toggle-theme":
      handleToggleTheme(bridge);
      return true;
    default:
      return false;
  }
}

/**
 * Stage 1 Lane A (macOS) isolated shell initialization slot.
 * Configures Overlay titlebar safe area (`--titlebar-inset-left`), top 44px drag strip,
 * fullscreen inset transitions, and native macOS menu bar command bridging.
 */
export function initMacosPlatform(
  bridge: PlatformBridge,
  options: InitMacosPlatformOptions = {},
): () => void {
  if (bridge.platform !== "macos" || !bridge.isNative || typeof document === "undefined") {
    return () => {};
  }

  // Prevent duplicate listeners/DOM nodes on re-initialization (e.g. React StrictMode).
  if (activeMacosCleanup !== null) {
    activeMacosCleanup();
  }

  let disposed = false;
  const unlisteners: Array<() => void> = [];
  const listen = options.listen ?? defaultListenTauriEvent;

  document.documentElement.dataset.nativePlatform = "macos";
  applyFullscreenInset(Boolean(document.fullscreenElement));
  const dragStrip = mountDragStrip();

  // Defense-in-depth: block browser/WebView page zoom hotkeys while letting canvas zoom handle them.
  const onKeyDownGuard = (event: KeyboardEvent) => {
    if (!event.metaKey || event.altKey || event.ctrlKey) {
      return;
    }
    if (event.key === "=" || event.key === "+" || event.key === "-" || event.key === "0") {
      event.preventDefault();
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDownGuard);
  }

  const registerTauriListener = (eventName: string, handler: (payload: unknown) => void) => {
    void listen(eventName, handler)
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlisteners.push(unlisten);
        }
      })
      .catch(() => {});
  };

  registerTauriListener(MACOS_FULLSCREEN_EVENT, (payload) => {
    if (typeof payload === "boolean") {
      applyFullscreenInset(payload);
    }
  });

  registerTauriListener(MACOS_MENU_EVENT, (payload) => {
    if (typeof payload === "string") {
      dispatchMacosMenuAction(payload, bridge);
    }
  });

  const cleanup = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (activeMacosCleanup === cleanup) {
      activeMacosCleanup = null;
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDownGuard);
    }
    for (const unlisten of unlisteners.splice(0)) {
      try {
        unlisten();
      } catch {
        // Ignore teardown errors
      }
    }
    if (dragStrip?.parentNode) {
      dragStrip.parentNode.removeChild(dragStrip);
    }
    delete document.documentElement.dataset.nativePlatform;
    delete document.documentElement.dataset.nativeFullscreen;
    document.documentElement.style.removeProperty("--titlebar-inset-left");
  };

  activeMacosCleanup = cleanup;
  return cleanup;
}
