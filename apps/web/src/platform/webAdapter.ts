import {
  APP_VERSION,
  type PlatformBridge,
  type PlatformSafeAreaInsets,
  type PlatformStreamHttpCallbacks,
  type PlatformStreamHttpRequest,
} from "@adhd-brainstorm/shared";

const ZERO_SAFE_AREA_INSETS: PlatformSafeAreaInsets = {
  top: 0,
  bottom: 0,
  left: 0,
  right: 0,
  ime: 0,
};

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

export function createWebPlatformBridge(fetchImpl?: typeof fetch): PlatformBridge {
  const memoryStore = new Map<string, string>();

  const streamHttp = async (
    req: PlatformStreamHttpRequest,
    callbacks: PlatformStreamHttpCallbacks,
  ): Promise<void> => {
    const fetcher =
      fetchImpl ??
      (typeof globalThis.fetch === "function"
        ? (input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init)
        : null);
    if (!fetcher) {
      const err = new Error("Fetch API is unavailable in this environment");
      callbacks.onError?.(err);
      throw err;
    }

    try {
      const response = await fetcher(req.url, {
        method: req.method,
        headers: { ...req.headers },
        ...(req.body !== undefined ? { body: req.body } : {}),
        ...(req.signal ? { signal: req.signal } : {}),
      });

      const responseHeaders: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        responseHeaders[key.toLowerCase()] = value;
      });
      callbacks.onMeta?.({ status: response.status, headers: responseHeaders });

      if (response.body) {
        const reader = response.body.getReader();
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) {
              break;
            }
            if (value && value.byteLength > 0) {
              callbacks.onChunk(value);
            }
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        const buf = await response.arrayBuffer();
        if (buf.byteLength > 0) {
          callbacks.onChunk(new Uint8Array(buf));
        }
      }
      callbacks.onDone?.();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      callbacks.onError?.(error);
      throw error;
    }
  };

  return {
    platform: "web",
    isNative: false,
    appVersion: APP_VERSION,
    hasLocalCliBridge: false,
    secureStorage: {
      async get(key: string): Promise<string | null> {
        return memoryStore.get(key) ?? null;
      },
      async set(key: string, value: string): Promise<void> {
        memoryStore.set(key, value);
      },
      async remove(key: string): Promise<void> {
        memoryStore.delete(key);
      },
    },
    streamHttp,
    windowControls: {
      async minimize(): Promise<void> {},
      async toggleMaximize(): Promise<void> {},
      async close(): Promise<void> {},
      async isMaximized(): Promise<boolean> {
        return false;
      },
      onCloseRequested(): () => void {
        return () => {};
      },
      async setTheme(): Promise<void> {},
    },
    safeArea: {
      getInsets(): PlatformSafeAreaInsets {
        return ZERO_SAFE_AREA_INSETS;
      },
      subscribe(): () => void {
        return () => {};
      },
    },
    onHardwareBack(): () => void {
      return () => {};
    },
    async signalFirstFrameReady(): Promise<void> {},
    async openExternalUrl(url: string): Promise<void> {
      const safeHref = normalizeSafeExternalUrl(url);
      if (!safeHref) {
        return;
      }
      if (typeof window !== "undefined" && typeof window.open === "function") {
        window.open(safeHref, "_blank", "noopener,noreferrer");
      }
    },
  };
}
