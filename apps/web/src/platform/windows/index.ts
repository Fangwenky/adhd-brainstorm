import type { PlatformBridge } from "@adhd-brainstorm/shared";

const SVG_NS = "http://www.w3.org/2000/svg";
export const WINDOWS_MAXIMIZED_EVENT = "native-windows-maximized";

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

interface CloseGuardCapableBridge extends PlatformBridge {
  readonly dispatchCloseRequested?: () => Promise<boolean>;
}

let activeWindowsShellCleanup: (() => void) | null = null;

function createSvgElement<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Readonly<Record<string, string>>,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, value);
  }
  return el;
}

function createCaptionIcon(
  doc: Document,
  kind: "minimize" | "maximize" | "restore" | "close",
): SVGSVGElement {
  const svg = createSvgElement(doc, "svg", {
    class: "native-win-caption__icon",
    width: "10",
    height: "10",
    viewBox: "0 0 10 10",
    "aria-hidden": "true",
    focusable: "false",
  });

  if (kind === "minimize") {
    svg.appendChild(
      createSvgElement(doc, "line", {
        x1: "0.5",
        y1: "5",
        x2: "9.5",
        y2: "5",
        stroke: "currentColor",
        "stroke-width": "1",
      }),
    );
  } else if (kind === "maximize") {
    svg.appendChild(
      createSvgElement(doc, "rect", {
        x: "0.5",
        y: "0.5",
        width: "9",
        height: "9",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1",
      }),
    );
  } else if (kind === "restore") {
    svg.appendChild(
      createSvgElement(doc, "path", {
        d: "M2.5 2.5V0.5H9.5V7.5H7.5M0.5 2.5H7.5V9.5H0.5Z",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1",
      }),
    );
  } else {
    svg.appendChild(
      createSvgElement(doc, "path", {
        d: "M1 1L9 9M9 1L1 9",
        stroke: "currentColor",
        "stroke-width": "1",
        "stroke-linecap": "square",
      }),
    );
  }

  return svg;
}

function isEditableElement(node: EventTarget | Element | null): boolean {
  if (!(node instanceof Element)) {
    return false;
  }
  const tag = node.tagName.toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") {
    return true;
  }
  if (node instanceof HTMLElement && node.isContentEditable) {
    return true;
  }
  const contentEditableAttr = node.getAttribute("contenteditable");
  if (contentEditableAttr === "" || contentEditableAttr === "true") {
    return true;
  }
  return Boolean(
    node.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], .cm-editor, .cm-content',
    ),
  );
}

function hasBlockingModalOpen(doc: Document): boolean {
  return Boolean(
    doc.querySelector(".settings-modal, .native-connect, .auth-gate, .native-modal-scrim"),
  );
}

function isWebViewZoomShortcut(event: KeyboardEvent): boolean {
  if (!event.ctrlKey || event.metaKey || event.altKey) {
    return false;
  }
  if (
    event.key === "0" ||
    event.key === "=" ||
    event.key === "+" ||
    event.key === "-" ||
    event.key === "_"
  ) {
    return true;
  }
  return (
    event.code === "Digit0" ||
    event.code === "Equal" ||
    event.code === "Minus" ||
    event.code === "Numpad0" ||
    event.code === "NumpadAdd" ||
    event.code === "NumpadSubtract"
  );
}

function getTauriInternals(): TauriInternalsLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as unknown as {
    __TAURI_INTERNALS__?: TauriInternalsLike;
    __TAURI__?: { core?: TauriInternalsLike };
  };
  return win.__TAURI_INTERNALS__ ?? win.__TAURI__?.core ?? null;
}

function getTauriEventPluginInternals(): TauriEventPluginInternalsLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as unknown as {
    __TAURI_EVENT_PLUGIN_INTERNALS__?: TauriEventPluginInternalsLike;
  };
  return win.__TAURI_EVENT_PLUGIN_INTERNALS__ ?? null;
}

function subscribeTauriMaximizedEvent(onMaximized: (maximized: boolean) => void): () => void {
  const internals = getTauriInternals();
  if (!internals?.invoke || !internals.transformCallback) {
    return () => {};
  }

  const rawLabel = internals.metadata?.currentWindow?.label;
  const label =
    typeof rawLabel === "string" && rawLabel.trim().length > 0 ? rawLabel.trim() : "main";
  const target = { kind: "Window", label };

  let disposed = false;
  let eventId: number | null = null;
  let callbackUnregistered = false;
  let eventUnlistened = false;

  const handlerId = internals.transformCallback((raw: unknown) => {
    if (disposed) {
      return;
    }
    const payload =
      raw && typeof raw === "object" && "payload" in (raw as Record<string, unknown>)
        ? (raw as { payload: unknown }).payload
        : raw;
    if (typeof payload === "boolean") {
      onMaximized(payload);
    }
  }, false);

  const unregisterCallbackOnce = () => {
    if (callbackUnregistered) {
      return;
    }
    callbackUnregistered = true;
    internals.unregisterCallback?.(handlerId);
  };

  const unlistenEventOnce = (id: number) => {
    if (eventUnlistened) {
      return;
    }
    eventUnlistened = true;
    getTauriEventPluginInternals()?.unregisterListener?.(WINDOWS_MAXIMIZED_EVENT, id);
    void internals
      .invoke?.("plugin:event|unlisten", { event: WINDOWS_MAXIMIZED_EVENT, eventId: id })
      .catch(() => {});
  };

  void internals
    .invoke<number>("plugin:event|listen", {
      event: WINDOWS_MAXIMIZED_EVENT,
      target,
      handler: handlerId,
    })
    .then((id) => {
      eventId = id;
      if (disposed) {
        unlistenEventOnce(id);
        unregisterCallbackOnce();
      }
    })
    .catch(() => {
      unregisterCallbackOnce();
    });

  return () => {
    disposed = true;
    unregisterCallbackOnce();
    if (eventId !== null) {
      unlistenEventOnce(eventId);
    }
  };
}

/**
 * Stage 1 Lane B (Windows) isolated shell initialization.
 * Mounts monochrome 3-button Windows caption controls, slim top drag strip,
 * Rust maximized-state listener, and Windows keyboard shortcut bridges (`Ctrl+Y` redo,
 * WebView2 zoom hotkey guard) with strict idempotency and full teardown cleanup.
 */
export function initWindowsPlatform(bridge: PlatformBridge): () => void {
  if (activeWindowsShellCleanup) {
    activeWindowsShellCleanup();
    activeWindowsShellCleanup = null;
  }

  if (typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }

  const doc = document;
  const rootEl = doc.documentElement;
  const hostEl = doc.body ?? rootEl;

  rootEl.setAttribute("data-native-platform", "windows");

  // Remove any stale Windows shell nodes defensively before mounting.
  for (const stale of doc.querySelectorAll(
    "[data-windows-caption-bar], [data-windows-drag-region]",
  )) {
    stale.remove();
  }

  let cleanedUp = false;
  let isMaximized = false;
  let closingInFlight = false;
  let dispatchingSyntheticRedo = false;
  let resizeSyncTimer: ReturnType<typeof setTimeout> | null = null;

  // 1. Slim 32px top drag strip (z-index: 10 sits above canvas and beneath all .hud/banners/panels)
  const dragRegion = doc.createElement("div");
  dragRegion.className = "native-win-drag-region";
  dragRegion.setAttribute("data-windows-drag-region", "true");
  dragRegion.setAttribute("data-tauri-drag-region", "");
  dragRegion.setAttribute("data-ui-overlay", "true");
  dragRegion.setAttribute("aria-hidden", "true");

  // 2. Monochrome 3-button Windows caption bar (46px x 32px x 3)
  const captionBar = doc.createElement("div");
  captionBar.className = "native-win-caption";
  captionBar.setAttribute("data-windows-caption-bar", "true");
  captionBar.setAttribute("data-ui-overlay", "true");
  captionBar.setAttribute("data-tauri-drag-region", "false");
  captionBar.setAttribute("role", "group");
  captionBar.setAttribute("aria-label", "窗口控制");

  const minBtn = doc.createElement("button");
  minBtn.type = "button";
  minBtn.className = "native-win-caption__btn native-win-caption__btn--minimize";
  minBtn.setAttribute("data-windows-control", "minimize");
  minBtn.setAttribute("data-tauri-drag-region", "false");
  minBtn.setAttribute("aria-label", "最小化窗口");
  minBtn.title = "最小化";
  minBtn.appendChild(createCaptionIcon(doc, "minimize"));

  const maxBtn = doc.createElement("button");
  maxBtn.type = "button";
  maxBtn.className = "native-win-caption__btn native-win-caption__btn--maximize";
  maxBtn.setAttribute("data-windows-control", "maximize");
  maxBtn.setAttribute("data-tauri-drag-region", "false");

  const closeBtn = doc.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "native-win-caption__btn native-win-caption__btn--close";
  closeBtn.setAttribute("data-windows-control", "close");
  closeBtn.setAttribute("data-tauri-drag-region", "false");
  closeBtn.setAttribute("aria-label", "关闭窗口");
  closeBtn.title = "关闭";
  closeBtn.appendChild(createCaptionIcon(doc, "close"));

  const applyMaximizedState = (next: boolean) => {
    if (cleanedUp) {
      return;
    }
    isMaximized = next;
    rootEl.setAttribute("data-windows-maximized", next ? "true" : "false");
    maxBtn.setAttribute("data-maximized", next ? "true" : "false");
    maxBtn.setAttribute("aria-label", next ? "还原窗口" : "最大化窗口");
    maxBtn.title = next ? "还原" : "最大化";
    maxBtn.replaceChildren(createCaptionIcon(doc, next ? "restore" : "maximize"));
  };

  applyMaximizedState(false);

  captionBar.append(minBtn, maxBtn, closeBtn);
  hostEl.append(dragRegion, captionBar);

  const syncMaximizedFromBridge = async () => {
    try {
      const state = await bridge.windowControls.isMaximized();
      if (!cleanedUp) {
        applyMaximizedState(state === true);
      }
    } catch {
      // Ignore query failures in non-native/headless environments.
    }
  };

  const handleToggleMaximize = async () => {
    try {
      await bridge.windowControls.toggleMaximize();
      const state = await bridge.windowControls.isMaximized();
      if (!cleanedUp) {
        applyMaximizedState(state === true);
      }
    } catch {
      // Ignore transient IPC errors.
    }
  };

  const handleMinimizeClick = () => {
    void bridge.windowControls.minimize().catch(() => {});
  };

  const handleMaximizeClick = () => {
    void handleToggleMaximize();
  };

  const handleCloseClick = () => {
    if (closingInFlight) {
      return;
    }
    closingInFlight = true;
    void (async () => {
      try {
        const maybeDispatchClose = (bridge as CloseGuardCapableBridge).dispatchCloseRequested;
        if (typeof maybeDispatchClose === "function") {
          const allowClose = await maybeDispatchClose().catch(() => true);
          if (!allowClose) {
            return;
          }
        }
        await bridge.windowControls.close();
      } catch {
        // Ignore transient IPC errors.
      } finally {
        closingInFlight = false;
      }
    })();
  };

  // Prevent Tauri's window-level mousedown double-click drag handler from double-toggling maximize.
  const handleDragMouseDown = (event: MouseEvent) => {
    if (event.button === 0 && event.detail === 2) {
      event.stopPropagation();
    }
  };

  const handleDragDoubleClick = (event: MouseEvent) => {
    if (event.button !== 0) {
      return;
    }
    event.preventDefault();
    void handleToggleMaximize();
  };

  const handleCustomMaximizedEvent = (event: Event) => {
    const detail = (event as CustomEvent<unknown>).detail;
    if (typeof detail === "boolean") {
      applyMaximizedState(detail);
    }
  };

  const handleWindowResize = () => {
    if (resizeSyncTimer !== null) {
      clearTimeout(resizeSyncTimer);
    }
    resizeSyncTimer = setTimeout(() => {
      resizeSyncTimer = null;
      void syncMaximizedFromBridge();
    }, 80);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) {
      return;
    }

    // Block WebView2 browser page zoom shortcuts (Ctrl+0 / Ctrl+= / Ctrl+-)
    if (isWebViewZoomShortcut(event)) {
      event.preventDefault();
      return;
    }

    // Bridge Windows Ctrl+Y redo to existing Ctrl+Shift+Z redo shortcut outside editable inputs/CM6 and modals
    if (
      !dispatchingSyntheticRedo &&
      !event.defaultPrevented &&
      !event.repeat &&
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      (event.key.toLowerCase() === "y" || event.code === "KeyY")
    ) {
      if (
        hasBlockingModalOpen(doc) ||
        isEditableElement(event.target) ||
        isEditableElement(doc.activeElement)
      ) {
        return;
      }
      event.preventDefault();
      dispatchingSyntheticRedo = true;
      try {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Z",
            code: "KeyZ",
            ctrlKey: true,
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      } finally {
        dispatchingSyntheticRedo = false;
      }
    }
  };

  const handleWheel = (event: WheelEvent) => {
    if (event.ctrlKey && !event.defaultPrevented) {
      event.preventDefault();
    }
  };

  minBtn.addEventListener("click", handleMinimizeClick);
  maxBtn.addEventListener("click", handleMaximizeClick);
  closeBtn.addEventListener("click", handleCloseClick);
  dragRegion.addEventListener("mousedown", handleDragMouseDown);
  dragRegion.addEventListener("dblclick", handleDragDoubleClick);
  window.addEventListener(WINDOWS_MAXIMIZED_EVENT, handleCustomMaximizedEvent);
  window.addEventListener("resize", handleWindowResize);
  window.addEventListener("keydown", handleKeyDown);
  window.addEventListener("wheel", handleWheel, { passive: false });

  const unlistenTauriMaximized = subscribeTauriMaximizedEvent((nextMaximized) => {
    if (nextMaximized !== isMaximized) {
      applyMaximizedState(nextMaximized);
    }
  });

  void syncMaximizedFromBridge();

  const cleanup = () => {
    if (cleanedUp) {
      return;
    }
    cleanedUp = true;
    if (activeWindowsShellCleanup === cleanup) {
      activeWindowsShellCleanup = null;
    }
    if (resizeSyncTimer !== null) {
      clearTimeout(resizeSyncTimer);
      resizeSyncTimer = null;
    }
    minBtn.removeEventListener("click", handleMinimizeClick);
    maxBtn.removeEventListener("click", handleMaximizeClick);
    closeBtn.removeEventListener("click", handleCloseClick);
    dragRegion.removeEventListener("mousedown", handleDragMouseDown);
    dragRegion.removeEventListener("dblclick", handleDragDoubleClick);
    window.removeEventListener(WINDOWS_MAXIMIZED_EVENT, handleCustomMaximizedEvent);
    window.removeEventListener("resize", handleWindowResize);
    window.removeEventListener("keydown", handleKeyDown);
    window.removeEventListener("wheel", handleWheel);
    unlistenTauriMaximized();
    dragRegion.remove();
    captionBar.remove();
    if (rootEl.getAttribute("data-native-platform") === "windows") {
      rootEl.removeAttribute("data-native-platform");
    }
    rootEl.removeAttribute("data-windows-maximized");
  };

  activeWindowsShellCleanup = cleanup;
  return cleanup;
}
