import {
  APP_VERSION,
  type NativePlatformKind,
  type PlatformBridge,
  type PlatformSafeAreaInsets,
  type PlatformStreamHttpCallbacks,
  type PlatformStreamHttpRequest,
} from "@adhd-brainstorm/shared";
import { detectNativePlatform } from "./runtime.js";

export type TauriHttpStreamEventPayload =
  | {
      readonly event: "meta";
      readonly data: {
        readonly status: number;
        readonly headers: Readonly<Record<string, string>>;
      };
    }
  | {
      readonly event: "chunk";
      readonly data: {
        readonly bytes: readonly number[] | Uint8Array;
      };
    }
  | {
      readonly event: "done";
    }
  | {
      readonly event: "error";
      readonly data: {
        readonly message: string;
      };
    };

export interface TauriChannelHandle {
  readonly id: number;
  readonly toJSON: () => string;
  readonly cleanup: () => void;
}

export interface TauriIpcBindings {
  readonly invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  readonly createChannel: (
    onMessage: (event: TauriHttpStreamEventPayload) => void,
  ) => TauriChannelHandle;
  readonly listen?: (event: string, handler: (payload: unknown) => void) => Promise<() => void>;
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

const ZERO_SAFE_AREA_INSETS: PlatformSafeAreaInsets = {
  top: 0,
  bottom: 0,
  left: 0,
  right: 0,
  ime: 0,
};

let streamRequestCounter = 0;

function generateStreamRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  streamRequestCounter += 1;
  return `stream-${Date.now().toString(36)}-${streamRequestCounter}`;
}

function createAbortError(message = "The operation was aborted."): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function normalizeSafeExternalUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function parseCssPixelValue(raw: string): number {
  const num = Number.parseFloat(raw.trim());
  return Number.isFinite(num) && num >= 0 ? num : 0;
}

function readDomSafeAreaInsets(): PlatformSafeAreaInsets {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return ZERO_SAFE_AREA_INSETS;
  }
  const style = window.getComputedStyle(document.documentElement);
  return {
    top: parseCssPixelValue(style.getPropertyValue("--sat")),
    bottom: parseCssPixelValue(style.getPropertyValue("--sab")),
    left: parseCssPixelValue(style.getPropertyValue("--sal")),
    right: parseCssPixelValue(style.getPropertyValue("--sar")),
    ime: parseCssPixelValue(
      style.getPropertyValue("--ime") || style.getPropertyValue("--kb-inset"),
    ),
  };
}

function getDefaultTauriInternals(): TauriInternalsLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const rec = window as unknown as {
    __TAURI_INTERNALS__?: TauriInternalsLike;
    __TAURI__?: { core?: TauriInternalsLike };
  };
  return rec.__TAURI_INTERNALS__ ?? rec.__TAURI__?.core ?? null;
}

function getDefaultTauriEventPluginInternals(): TauriEventPluginInternalsLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  const rec = window as unknown as {
    __TAURI_EVENT_PLUGIN_INTERNALS__?: TauriEventPluginInternalsLike;
  };
  return rec.__TAURI_EVENT_PLUGIN_INTERNALS__ ?? null;
}

function unwrapChannelMessage(raw: unknown): TauriHttpStreamEventPayload | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const candidate =
    "message" in rec && rec.message && typeof rec.message === "object"
      ? (rec.message as Record<string, unknown>)
      : rec;
  if (typeof candidate.event === "string") {
    return candidate as unknown as TauriHttpStreamEventPayload;
  }
  return null;
}

function createDefaultTauriIpcBindings(): TauriIpcBindings {
  let fallbackChannelId = 1;

  return {
    async invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
      const internals = getDefaultTauriInternals();
      if (!internals?.invoke) {
        throw new Error(`Tauri IPC invoke unavailable for command: ${cmd}`);
      }
      return internals.invoke<T>(cmd, args);
    },
    createChannel(onMessage: (event: TauriHttpStreamEventPayload) => void): TauriChannelHandle {
      const internals = getDefaultTauriInternals();
      if (internals?.transformCallback) {
        let nextMessageIndex = 0;
        const pendingMessages = new Map<number, unknown>();
        let closed = false;
        let unregistered = false;
        let channelId = 0;

        const unregisterOnce = () => {
          if (unregistered) {
            return;
          }
          unregistered = true;
          internals.unregisterCallback?.(channelId);
        };

        const deliverItem = (item: unknown) => {
          if (closed) {
            return;
          }
          if (item && typeof item === "object" && (item as Record<string, unknown>).end === true) {
            closed = true;
            pendingMessages.clear();
            unregisterOnce();
            return;
          }
          const parsed = unwrapChannelMessage(item);
          if (parsed) {
            onMessage(parsed);
          }
        };

        channelId = internals.transformCallback((raw: unknown) => {
          if (closed) {
            return;
          }
          if (raw && typeof raw === "object") {
            const rec = raw as Record<string, unknown>;
            if (typeof rec.index === "number" && Number.isInteger(rec.index) && rec.index >= 0) {
              if (rec.index < nextMessageIndex) {
                return;
              }
              pendingMessages.set(rec.index, raw);
              while (!closed && pendingMessages.has(nextMessageIndex)) {
                const nextItem = pendingMessages.get(nextMessageIndex);
                pendingMessages.delete(nextMessageIndex);
                nextMessageIndex += 1;
                deliverItem(nextItem);
              }
              return;
            }
          }
          deliverItem(raw);
        }, false);

        return {
          id: channelId,
          toJSON: () => `__CHANNEL__:${channelId}`,
          cleanup: () => {
            closed = true;
            pendingMessages.clear();
            unregisterOnce();
          },
        };
      }
      const id = fallbackChannelId++;
      return {
        id,
        toJSON: () => `__CHANNEL__:${id}`,
        cleanup: () => {},
      };
    },
    async listen(event: string, handler: (payload: unknown) => void): Promise<() => void> {
      const internals = getDefaultTauriInternals();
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
          getDefaultTauriEventPluginInternals()?.unregisterListener?.(event, eventId);
          void internals.invoke?.("plugin:event|unlisten", { event, eventId }).catch(() => {});
          internals.unregisterCallback?.(handlerId);
        };
      } catch {
        internals.unregisterCallback?.(handlerId);
        return () => {};
      }
    },
  };
}

export interface CreateTauriPlatformBridgeOptions {
  readonly platform?: Exclude<NativePlatformKind, "web">;
  readonly appVersion?: string;
  readonly bindings?: TauriIpcBindings;
}

export interface TauriPlatformBridgeHandle extends PlatformBridge {
  /** Test/native hook to simulate or dispatch a window close request through registered handlers. */
  readonly dispatchCloseRequested: () => Promise<boolean>;
  /** Test/native hook to push updated safe-area insets (e.g. Android WindowInsetsCompat). */
  readonly updateSafeAreaInsets: (insets: PlatformSafeAreaInsets) => void;
  /** Test/native hook to dispatch an Android hardware/gesture back press through registered handlers. */
  readonly dispatchHardwareBack: () => boolean;
}

export function createTauriPlatformBridge(
  options: CreateTauriPlatformBridgeOptions = {},
): TauriPlatformBridgeHandle {
  const detected = detectNativePlatform();
  const platform: Exclude<NativePlatformKind, "web"> =
    options.platform ?? (detected === "web" ? "macos" : detected);
  const appVersion = options.appVersion ?? APP_VERSION;
  const ipc = options.bindings ?? createDefaultTauriIpcBindings();

  const closeHandlers = new Set<() => Promise<boolean> | boolean>();
  const backHandlers: Array<() => boolean> = [];
  const safeAreaSubscribers = new Set<(insets: PlatformSafeAreaInsets) => void>();
  let currentInsets: PlatformSafeAreaInsets = readDomSafeAreaInsets();
  let tauriCloseUnlisten: (() => void) | null = null;
  let tauriCloseListenerRequested = false;
  let allowImmediateClose = false;

  const destroyOrCloseWindow = async (): Promise<void> => {
    allowImmediateClose = true;
    await ipc
      .invoke("plugin:window|destroy")
      .catch(() => ipc.invoke("plugin:window|close").catch(() => {}));
  };

  const dispatchCloseRequested = async (): Promise<boolean> => {
    if (allowImmediateClose) {
      return true;
    }
    const snapshot = Array.from(closeHandlers);
    for (const handler of snapshot) {
      const allow = await handler();
      if (!allow) {
        return false;
      }
    }
    return true;
  };

  const ensureNativeCloseListener = () => {
    if (tauriCloseListenerRequested || !ipc.listen) {
      return;
    }
    tauriCloseListenerRequested = true;
    void ipc
      .listen("tauri://close-requested", () => {
        if (allowImmediateClose) {
          return;
        }
        void (async () => {
          let allowClose = true;
          try {
            allowClose = await dispatchCloseRequested();
          } catch {
            allowClose = true;
          }
          if (allowClose) {
            await destroyOrCloseWindow();
          }
        })();
      })
      .then((unlisten) => {
        if (closeHandlers.size === 0) {
          unlisten();
          tauriCloseListenerRequested = false;
        } else {
          tauriCloseUnlisten = unlisten;
        }
      })
      .catch(() => {
        tauriCloseListenerRequested = false;
      });
  };

  const updateSafeAreaInsets = (insets: PlatformSafeAreaInsets) => {
    currentInsets = insets;
    for (const cb of safeAreaSubscribers) {
      cb(insets);
    }
  };

  const dispatchHardwareBack = (): boolean => {
    for (let i = backHandlers.length - 1; i >= 0; i -= 1) {
      const handler = backHandlers[i];
      if (handler?.()) {
        return true;
      }
    }
    return false;
  };

  // Expose lightweight global hooks for native shells (Android MainActivity.kt in Stage 1)
  if (typeof window !== "undefined") {
    const winRec = window as unknown as Record<string, unknown>;
    winRec.__abNativeBack = dispatchHardwareBack;
    winRec.__abUpdateNativeSafeArea = updateSafeAreaInsets;
  }

  const streamHttp = async (
    req: PlatformStreamHttpRequest,
    callbacks: PlatformStreamHttpCallbacks,
  ): Promise<void> => {
    if (req.signal?.aborted) {
      const abortErr = createAbortError();
      callbacks.onError?.(abortErr);
      throw abortErr;
    }

    const requestId = generateStreamRequestId();
    let settled = false;
    let completedNormally = false;
    let resolveDone!: () => void;
    let rejectDone!: (err: Error) => void;

    const completion = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    // Prevent unhandledrejection if finishError fires before `await completion` is reached.
    completion.catch(() => {});

    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      completedNormally = true;
      callbacks.onDone?.();
      resolveDone();
    };

    const finishError = (error: Error) => {
      if (settled) return;
      settled = true;
      callbacks.onError?.(error);
      rejectDone(error);
    };

    const channel = ipc.createChannel((payload) => {
      if (settled) {
        return;
      }
      try {
        switch (payload.event) {
          case "meta":
            callbacks.onMeta?.({
              status: payload.data.status,
              headers: payload.data.headers ?? {},
            });
            break;
          case "chunk": {
            const rawBytes = payload.data.bytes;
            const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes);
            if (bytes.byteLength > 0) {
              callbacks.onChunk(bytes);
            }
            break;
          }
          case "done":
            finishSuccess();
            break;
          case "error":
            finishError(new Error(payload.data.message || "Native HTTP stream failed"));
            break;
        }
      } catch (cbErr) {
        void ipc.invoke("native_http_stream_abort", { requestId }).catch(() => {});
        finishError(cbErr instanceof Error ? cbErr : new Error(String(cbErr)));
      }
    });

    const onAbort = () => {
      void ipc.invoke("native_http_stream_abort", { requestId }).catch(() => {});
      finishError(createAbortError());
    };

    req.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      await ipc.invoke("native_http_stream_start", {
        requestId,
        url: req.url,
        method: req.method,
        headers: { ...req.headers },
        body: req.body ?? null,
        onEvent: channel,
      });
      if (req.signal?.aborted || (settled && !completedNormally)) {
        void ipc.invoke("native_http_stream_abort", { requestId }).catch(() => {});
        if (!settled) {
          finishError(createAbortError());
        }
      }
      await completion;
    } catch (err) {
      if (!settled) {
        const error = req.signal?.aborted
          ? createAbortError()
          : err instanceof Error
            ? err
            : new Error(String(err));
        finishError(error);
      }
      await completion;
    } finally {
      req.signal?.removeEventListener("abort", onAbort);
      channel.cleanup();
    }
  };

  return {
    platform,
    isNative: true,
    appVersion,
    hasLocalCliBridge: false,
    secureStorage: {
      async get(key: string): Promise<string | null> {
        const result = await ipc.invoke<string | null>("native_secure_store_get", { key });
        return typeof result === "string" ? result : null;
      },
      async set(key: string, value: string): Promise<void> {
        await ipc.invoke("native_secure_store_set", { key, value });
      },
      async remove(key: string): Promise<void> {
        await ipc.invoke("native_secure_store_remove", { key });
      },
    },
    streamHttp,
    windowControls: {
      async minimize(): Promise<void> {
        await ipc.invoke("plugin:window|minimize").catch(() => {});
      },
      async toggleMaximize(): Promise<void> {
        await ipc.invoke("plugin:window|toggle_maximize").catch(() => {});
      },
      async close(): Promise<void> {
        // Destroy closes cleanly without re-triggering onCloseRequested loops.
        await destroyOrCloseWindow();
      },
      async isMaximized(): Promise<boolean> {
        try {
          const result = await ipc.invoke<boolean>("plugin:window|is_maximized");
          return result === true;
        } catch {
          return false;
        }
      },
      onCloseRequested(handler: () => Promise<boolean> | boolean): () => void {
        closeHandlers.add(handler);
        ensureNativeCloseListener();
        return () => {
          closeHandlers.delete(handler);
          if (closeHandlers.size === 0 && tauriCloseUnlisten) {
            tauriCloseUnlisten();
            tauriCloseUnlisten = null;
            tauriCloseListenerRequested = false;
          }
        };
      },
      async setTheme(theme: "light" | "dark"): Promise<void> {
        await ipc.invoke("plugin:window|set_theme", { value: theme }).catch(() => {});
      },
      async startDragging(): Promise<void> {
        await ipc.invoke("plugin:window|start_dragging").catch(() => {});
      },
    },
    safeArea: {
      getInsets(): PlatformSafeAreaInsets {
        return currentInsets;
      },
      subscribe(cb: (insets: PlatformSafeAreaInsets) => void): () => void {
        safeAreaSubscribers.add(cb);
        return () => {
          safeAreaSubscribers.delete(cb);
        };
      },
    },
    onHardwareBack(handler: () => boolean): () => void {
      backHandlers.push(handler);
      return () => {
        const idx = backHandlers.indexOf(handler);
        if (idx >= 0) {
          backHandlers.splice(idx, 1);
        }
      };
    },
    async signalFirstFrameReady(): Promise<void> {
      await ipc.invoke("native_signal_first_frame_ready").catch(() => {});
    },
    async openExternalUrl(url: string): Promise<void> {
      const safeHref = normalizeSafeExternalUrl(url);
      if (!safeHref) {
        return;
      }
      try {
        await ipc.invoke("plugin:opener|open_url", { url: safeHref });
      } catch {
        if (typeof window !== "undefined" && typeof window.open === "function") {
          window.open(safeHref, "_blank", "noopener,noreferrer");
        }
      }
    },
    dispatchCloseRequested,
    updateSafeAreaInsets,
    dispatchHardwareBack,
  };
}
