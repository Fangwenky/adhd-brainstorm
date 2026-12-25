import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readViewportMemory,
  VIEWPORT_MEMORY_STORAGE_KEY,
  type ViewportMemoryState,
  type ViewportStorageLike,
  writeViewportMemory,
} from "../persistence/viewportMemory.js";
import { useViewportMemory, VIEWPORT_MEMORY_DEBOUNCE_MS } from "./useViewportMemory.js";

describe("useViewportMemory hook", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("synchronously reads initialMemory on mount and tracks one-time initial restore flags accurately", () => {
    const seeded: ViewportMemoryState = {
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "ws-1",
      atlasCamera: { tx: 500, ty: 300, zoom: 0.9, updatedAt: 100 },
      workspaceCameras: {
        "ws-1": { tx: -200, ty: 150, zoom: 1.2, updatedAt: 200 },
      },
    };
    writeViewportMemory(seeded);

    const { result } = renderHook(() => useViewportMemory());

    expect(result.current.initialMemory).toEqual(seeded);
    expect(result.current.isInitialRestoreHandled()).toBe(false);
    expect(result.current.hasRestoredAtlasCamera()).toBe(true);
    expect(result.current.hasRestoredWorkspaceCamera("ws-1")).toBe(true);
    // Unvisited workspace MUST return false so default auto-centering still runs
    expect(result.current.hasRestoredWorkspaceCamera("ws-new")).toBe(false);
    expect(result.current.hasRestoredWorkspaceCamera(null)).toBe(false);
    expect(result.current.hasRestoredWorkspaceCamera("")).toBe(false);

    // Once initial restore is marked handled, subsequent checks return false
    act(() => {
      result.current.markInitialRestoreHandled();
    });
    expect(result.current.isInitialRestoreHandled()).toBe(true);
    expect(result.current.hasRestoredAtlasCamera()).toBe(false);
    expect(result.current.hasRestoredWorkspaceCamera("ws-1")).toBe(false);
  });

  it("coalesces 60fps camera updates with a 250ms debounce and filters sub-epsilon jitter", () => {
    let clock = 1000;
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    const { result } = renderHook(() =>
      useViewportMemory({
        now: () => {
          clock += 16;
          return clock;
        },
      }),
    );

    expect(VIEWPORT_MEMORY_DEBOUNCE_MS).toBe(250);
    expect(result.current.initialMemory).toBeNull();
    expect(result.current.isInitialRestoreHandled()).toBe(true);

    // Simulate 10 rapid 60fps pan frames (16ms apart)
    act(() => {
      for (let i = 1; i <= 10; i += 1) {
        result.current.scheduleCameraSave(
          { mode: "workspace", workspaceId: "ws-pan" },
          { tx: i * 10, ty: i * -5, zoom: 1 + i * 0.01 },
        );
        vi.advanceTimersByTime(16);
      }
    });

    // Zero synchronous writes during the RAF burst
    expect(setItemSpy).not.toHaveBeenCalled();

    // Advance just under 250ms after the last update -> still not flushed
    act(() => {
      vi.advanceTimersByTime(233);
    });
    expect(setItemSpy).not.toHaveBeenCalled();

    // Cross the 250ms boundary -> exactly ONE write with final frame coordinates
    act(() => {
      vi.advanceTimersByTime(2);
    });
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    const saved = readViewportMemory();
    expect(saved?.workspaceCameras["ws-pan"]).toMatchObject({
      tx: 100,
      ty: -50,
      zoom: 1.1,
    });

    // Sub-epsilon micro-jitter (< 0.5px and < 0.002 zoom) does not trigger another write
    act(() => {
      result.current.scheduleCameraSave(
        { mode: "workspace", workspaceId: "ws-pan" },
        { tx: 100.2, ty: -50.3, zoom: 1.1005 },
      );
      vi.advanceTimersByTime(500);
    });
    expect(setItemSpy).toHaveBeenCalledTimes(1);
  });

  it("flushes immediately on recordLocation and preserves any pending camera snapshot", () => {
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(() => useViewportMemory({ now: () => 5000 }));

    act(() => {
      result.current.scheduleCameraSave(
        { mode: "workspace", workspaceId: "ws-1" },
        { tx: 42, ty: 84, zoom: 1.5 },
      );
      // Immediately switch back to Atlas before 250ms debounce fires
      result.current.recordLocation("atlas", null);
    });

    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(readViewportMemory()).toEqual({
      version: 1,
      mode: "atlas",
      activeWorkspaceId: null,
      atlasCamera: null,
      workspaceCameras: {
        "ws-1": { tx: 42, ty: 84, zoom: 1.5, updatedAt: 5000 },
      },
    });

    // Timer was cleared by flushNow(), so advancing time produces no duplicate write
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // Entering a workspace flushes immediately
    act(() => {
      result.current.recordLocation("workspace", "ws-1");
    });
    expect(setItemSpy).toHaveBeenCalledTimes(2);
    expect(readViewportMemory()?.mode).toBe("workspace");
    expect(readViewportMemory()?.activeWorkspaceId).toBe("ws-1");

    // Empty workspaceId in recordLocation safely downgrades to atlas
    act(() => {
      result.current.recordLocation("workspace", "");
    });
    expect(readViewportMemory()?.mode).toBe("atlas");
    expect(readViewportMemory()?.activeWorkspaceId).toBeNull();
  });

  it("flushes pending snapshots immediately on pagehide, beforeunload, visibilitychange(hidden), and cleans up listeners on unmount", () => {
    const addWinSpy = vi.spyOn(window, "addEventListener");
    const removeWinSpy = vi.spyOn(window, "removeEventListener");
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    let beforeFlushCb: (() => void) | null = null;
    const unsubscribeMock = vi.fn();
    const onBeforeFlush = vi.fn((cb: () => void) => {
      beforeFlushCb = cb;
      return unsubscribeMock;
    });

    const { result, unmount } = renderHook(() =>
      useViewportMemory({ now: () => 7777, onBeforeFlush }),
    );

    expect(addWinSpy).toHaveBeenCalledWith("pagehide", expect.any(Function));
    expect(addWinSpy).toHaveBeenCalledWith("beforeunload", expect.any(Function));
    expect(onBeforeFlush).toHaveBeenCalledTimes(1);

    // 1. pagehide flushes immediately
    act(() => {
      result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 111, ty: 222, zoom: 0.85 });
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(readViewportMemory()?.atlasCamera).toEqual({
      tx: 111,
      ty: 222,
      zoom: 0.85,
      updatedAt: 7777,
    });

    // Advancing timers does NOT double-write
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(setItemSpy).toHaveBeenCalledTimes(1);

    // 2. beforeunload flushes immediately
    act(() => {
      result.current.scheduleCameraSave(
        { mode: "workspace", workspaceId: "ws-unload" },
        { tx: -30, ty: 90, zoom: 1.05 },
      );
      window.dispatchEvent(new Event("beforeunload"));
    });
    expect(setItemSpy).toHaveBeenCalledTimes(2);
    expect(readViewportMemory()?.workspaceCameras["ws-unload"]?.tx).toBe(-30);

    // 3. visibilitychange to hidden flushes immediately
    const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    });
    try {
      act(() => {
        result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 333, ty: 444, zoom: 1.0 });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(setItemSpy).toHaveBeenCalledTimes(3);
      expect(readViewportMemory()?.atlasCamera?.tx).toBe(333);
    } finally {
      if (originalVisibility) {
        Object.defineProperty(document, "visibilityState", originalVisibility);
      } else {
        delete (document as unknown as { visibilityState?: string }).visibilityState;
      }
    }

    // 4. Native lifecycle beforeFlush callback flushes immediately
    act(() => {
      result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 555, ty: 666, zoom: 1.1 });
      beforeFlushCb?.();
    });
    expect(setItemSpy).toHaveBeenCalledTimes(4);
    expect(readViewportMemory()?.atlasCamera?.tx).toBe(555);

    // 5. Unmount removes listeners, unsubscribes native hook, and cancels pending timer
    act(() => {
      result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 999, ty: 999, zoom: 1.2 });
    });
    unmount();

    expect(removeWinSpy).toHaveBeenCalledWith("pagehide", expect.any(Function));
    expect(removeWinSpy).toHaveBeenCalledWith("beforeunload", expect.any(Function));
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);

    // Pending timer was cleared on unmount, so advancing time does not write
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(setItemSpy).toHaveBeenCalledTimes(4);
  });

  it("clears persisted memory and cancels pending debounced writes on clearAll()", () => {
    writeViewportMemory({
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "ws-old",
      atlasCamera: { tx: 10, ty: 20, zoom: 1, updatedAt: 100 },
      workspaceCameras: {
        "ws-old": { tx: 30, ty: 40, zoom: 1.2, updatedAt: 200 },
      },
    });

    const { result } = renderHook(() => useViewportMemory({ now: () => 300 }));
    expect(result.current.hasRestoredWorkspaceCamera("ws-old")).toBe(true);

    act(() => {
      result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 700, ty: 800, zoom: 0.8 });
      result.current.clearAll();
      vi.advanceTimersByTime(500);
    });

    expect(window.localStorage.getItem(VIEWPORT_MEMORY_STORAGE_KEY)).toBeNull();
    expect(readViewportMemory()).toBeNull();
    expect(result.current.hasRestoredAtlasCamera()).toBe(false);
    expect(result.current.hasRestoredWorkspaceCamera("ws-old")).toBe(false);
    expect(result.current.getCurrentMemory()).toEqual({
      version: 1,
      mode: "atlas",
      activeWorkspaceId: null,
      atlasCamera: null,
      workspaceCameras: {},
    });
  });

  it("prunes deleted workspaces and persists the cleaned state", () => {
    writeViewportMemory({
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "ws-gone",
      atlasCamera: { tx: 50, ty: 60, zoom: 1, updatedAt: 100 },
      workspaceCameras: {
        "ws-gone": { tx: 10, ty: 20, zoom: 1, updatedAt: 200 },
        "ws-keep": { tx: 30, ty: 40, zoom: 1.3, updatedAt: 300 },
      },
    });

    const { result } = renderHook(() => useViewportMemory());
    act(() => {
      result.current.pruneWorkspaces(["ws-keep"]);
    });

    expect(readViewportMemory()).toEqual({
      version: 1,
      mode: "atlas",
      activeWorkspaceId: null,
      atlasCamera: { tx: 50, ty: 60, zoom: 1, updatedAt: 100 },
      workspaceCameras: {
        "ws-keep": { tx: 30, ty: 40, zoom: 1.3, updatedAt: 300 },
      },
    });
  });

  it("does not crash when localStorage throws QuotaExceededError or when disabled", () => {
    const quotaStorage: ViewportStorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("Storage full", "QuotaExceededError");
      },
      removeItem: () => {
        throw new DOMException("Denied", "SecurityError");
      },
    };

    const { result } = renderHook(() =>
      useViewportMemory({ storage: quotaStorage, now: () => 1000 }),
    );

    expect(() => {
      act(() => {
        result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 10, ty: 20, zoom: 1 });
        vi.advanceTimersByTime(300);
        result.current.recordLocation("workspace", "ws-1");
        result.current.flushNow();
        result.current.clearAll();
      });
    }).not.toThrow();

    // Disabled mode skips all reads and writes
    writeViewportMemory({
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "ws-existing",
      atlasCamera: null,
      workspaceCameras: {},
    });
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const disabledHook = renderHook(() => useViewportMemory({ disabled: true }));
    expect(disabledHook.result.current.initialMemory).toBeNull();
    act(() => {
      disabledHook.result.current.recordLocation("atlas", null);
      disabledHook.result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 1, ty: 2, zoom: 1 });
      vi.advanceTimersByTime(500);
    });
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("ignores invalid camera coordinates and blank workspaceId in scheduleCameraSave", () => {
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
    const { result } = renderHook(() => useViewportMemory({ now: () => 2000 }));

    act(() => {
      result.current.scheduleCameraSave({ mode: "atlas" }, { tx: Number.NaN, ty: 0, zoom: 1 });
      result.current.scheduleCameraSave(
        { mode: "atlas" },
        { tx: 0, ty: Number.POSITIVE_INFINITY, zoom: 1 },
      );
      result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 2_000_000, ty: 0, zoom: 1 });
      result.current.scheduleCameraSave({ mode: "atlas" }, { tx: 10, ty: 20, zoom: 0 });
      result.current.scheduleCameraSave(
        { mode: "workspace", workspaceId: "   " },
        { tx: 10, ty: 20, zoom: 1 },
      );
      vi.advanceTimersByTime(500);
    });

    expect(setItemSpy).not.toHaveBeenCalled();
    expect(readViewportMemory()).toBeNull();
  });
});
