import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cameraStateToViewportSnapshot,
  clearViewportMemory,
  createEmptyViewportMemoryState,
  pruneDeletedWorkspaces,
  readViewportMemory,
  resolveColdStartRestoreTarget,
  sanitizeCameraSnapshot,
  sanitizeViewportMemoryState,
  sanitizeWorkspaceCameras,
  upsertWorkspaceCamera,
  VIEWPORT_MEMORY_MAX_ABS_COORD,
  VIEWPORT_MEMORY_MAX_WORKSPACES,
  VIEWPORT_MEMORY_MAX_ZOOM,
  VIEWPORT_MEMORY_MIN_ZOOM,
  VIEWPORT_MEMORY_STORAGE_KEY,
  VIEWPORT_MEMORY_VERSION,
  type ViewportCameraSnapshot,
  type ViewportMemoryState,
  type ViewportStorageLike,
  viewportSnapshotToCameraState,
  writeViewportMemory,
} from "./viewportMemory.js";

function createMemoryStorage(initial: Record<string, string> = {}): ViewportStorageLike {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

describe("viewportMemory persistence module", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it("round-trips valid viewport memory via localStorage using the frozen v1 storage key", () => {
    expect(VIEWPORT_MEMORY_STORAGE_KEY).toBe("adhd-brainstorm:viewport-memory:v1");
    expect(VIEWPORT_MEMORY_VERSION).toBe(1);
    expect(VIEWPORT_MEMORY_MAX_WORKSPACES).toBe(32);

    const state: ViewportMemoryState = {
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "ws-alpha",
      atlasCamera: { tx: 420.5, ty: -180.25, zoom: 0.95, updatedAt: 1000, leftSidebarPinned: true },
      workspaceCameras: {
        "ws-alpha": { tx: -320, ty: 240, zoom: 1.25, updatedAt: 2000, leftSidebarPinned: false },
        "ws-beta": { tx: 10, ty: 20, zoom: 0.65, updatedAt: 1500 },
      },
    };

    expect(writeViewportMemory(state)).toBe(true);
    expect(window.localStorage.getItem(VIEWPORT_MEMORY_STORAGE_KEY)).not.toBeNull();

    const loaded = readViewportMemory();
    expect(loaded).toEqual(state);

    expect(clearViewportMemory()).toBe(true);
    expect(readViewportMemory()).toBeNull();
  });

  it("sanitizes camera snapshots: rejects NaN, Infinity, extreme coordinates, and non-positive zoom; clamps positive out-of-range zoom", () => {
    expect(sanitizeCameraSnapshot(null)).toBeNull();
    expect(sanitizeCameraSnapshot("invalid")).toBeNull();
    expect(sanitizeCameraSnapshot([])).toBeNull();
    expect(sanitizeCameraSnapshot({ tx: Number.NaN, ty: 0, zoom: 1, updatedAt: 1 })).toBeNull();
    expect(
      sanitizeCameraSnapshot({ tx: 0, ty: Number.POSITIVE_INFINITY, zoom: 1, updatedAt: 1 }),
    ).toBeNull();
    expect(
      sanitizeCameraSnapshot({ tx: Number.NEGATIVE_INFINITY, ty: 0, zoom: 1, updatedAt: 1 }),
    ).toBeNull();
    expect(
      sanitizeCameraSnapshot({
        tx: VIEWPORT_MEMORY_MAX_ABS_COORD + 1,
        ty: 0,
        zoom: 1,
        updatedAt: 1,
      }),
    ).toBeNull();
    expect(
      sanitizeCameraSnapshot({
        tx: 0,
        ty: -(VIEWPORT_MEMORY_MAX_ABS_COORD + 0.01),
        zoom: 1,
        updatedAt: 1,
      }),
    ).toBeNull();
    expect(sanitizeCameraSnapshot({ tx: 10, ty: 20, zoom: 0, updatedAt: 1 })).toBeNull();
    expect(sanitizeCameraSnapshot({ tx: 10, ty: 20, zoom: -0.5, updatedAt: 1 })).toBeNull();
    expect(sanitizeCameraSnapshot({ tx: 10, ty: 20, zoom: Number.NaN, updatedAt: 1 })).toBeNull();
    expect(
      sanitizeCameraSnapshot({ tx: 10, ty: 20, zoom: Number.POSITIVE_INFINITY, updatedAt: 1 }),
    ).toBeNull();

    // Boundary coordinates and zoom clamping
    expect(
      sanitizeCameraSnapshot({
        tx: -0,
        ty: VIEWPORT_MEMORY_MAX_ABS_COORD,
        zoom: 0.01,
        updatedAt: -50,
      }),
    ).toEqual({
      tx: 0,
      ty: VIEWPORT_MEMORY_MAX_ABS_COORD,
      zoom: VIEWPORT_MEMORY_MIN_ZOOM,
      updatedAt: 0,
    });

    expect(
      sanitizeCameraSnapshot({
        tx: 123,
        ty: -456,
        zoom: 99,
        updatedAt: 5000,
        leftSidebarPinned: true,
      }),
    ).toEqual({
      tx: 123,
      ty: -456,
      zoom: VIEWPORT_MEMORY_MAX_ZOOM,
      updatedAt: 5000,
      leftSidebarPinned: true,
    });
  });

  it("handles corrupt JSON, wrong version, and workspace mode with empty activeWorkspaceId", () => {
    window.localStorage.setItem(VIEWPORT_MEMORY_STORAGE_KEY, "{not valid json");
    expect(readViewportMemory()).toBeNull();

    window.localStorage.setItem(
      VIEWPORT_MEMORY_STORAGE_KEY,
      JSON.stringify({ version: 2, mode: "atlas", activeWorkspaceId: null }),
    );
    expect(readViewportMemory()).toBeNull();

    // Workspace mode with empty or whitespace activeWorkspaceId downgrades to atlas
    const downgradedEmpty = sanitizeViewportMemoryState({
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "",
      atlasCamera: { tx: 100, ty: 200, zoom: 1, updatedAt: 10 },
      workspaceCameras: {
        "": { tx: 1, ty: 2, zoom: 1, updatedAt: 10 },
        "   ": { tx: 1, ty: 2, zoom: 1, updatedAt: 10 },
        __proto__: { tx: 1, ty: 2, zoom: 1, updatedAt: 10 },
        "ws-good": { tx: 50, ty: 60, zoom: 1.5, updatedAt: 20 },
        "ws-bad": { tx: Number.NaN, ty: 60, zoom: 1.5, updatedAt: 20 },
      },
    });
    expect(downgradedEmpty).toEqual({
      version: 1,
      mode: "atlas",
      activeWorkspaceId: null,
      atlasCamera: { tx: 100, ty: 200, zoom: 1, updatedAt: 10 },
      workspaceCameras: {
        "ws-good": { tx: 50, ty: 60, zoom: 1.5, updatedAt: 20 },
      },
    });

    // Atlas mode with stray activeWorkspaceId clears activeWorkspaceId
    const atlasNormalized = sanitizeViewportMemoryState({
      version: 1,
      mode: "atlas",
      activeWorkspaceId: "ws-stray",
      atlasCamera: null,
      workspaceCameras: {},
    });
    expect(atlasNormalized).toEqual(createEmptyViewportMemoryState());
  });

  it("enforces LRU eviction at 32 workspaces ordered by updatedAt", () => {
    const rawCameras: Record<string, ViewportCameraSnapshot> = {};
    for (let i = 1; i <= 40; i += 1) {
      rawCameras[`ws-${i}`] = {
        tx: i * 10,
        ty: i * 20,
        zoom: 1,
        updatedAt: i * 100,
      };
    }

    const sanitized = sanitizeWorkspaceCameras(rawCameras);
    const keys = Object.keys(sanitized);
    expect(keys).toHaveLength(VIEWPORT_MEMORY_MAX_WORKSPACES);

    // Oldest 8 (ws-1 .. ws-8) must be evicted; newest 32 (ws-9 .. ws-40) must remain.
    for (let i = 1; i <= 8; i += 1) {
      expect(sanitized[`ws-${i}`]).toBeUndefined();
    }
    for (let i = 9; i <= 40; i += 1) {
      expect(sanitized[`ws-${i}`]).toEqual(rawCameras[`ws-${i}`]);
    }

    // Upserting a 33rd workspace evicts the oldest remaining one (ws-9)
    const state: ViewportMemoryState = {
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "ws-40",
      atlasCamera: null,
      workspaceCameras: sanitized,
    };
    const updated = upsertWorkspaceCamera(state, "ws-41", {
      tx: 999,
      ty: 888,
      zoom: 1.2,
      updatedAt: 5000,
    });
    expect(Object.keys(updated.workspaceCameras)).toHaveLength(32);
    expect(updated.workspaceCameras["ws-9"]).toBeUndefined();
    expect(updated.workspaceCameras["ws-10"]).toBeDefined();
    expect(updated.workspaceCameras["ws-41"]).toEqual({
      tx: 999,
      ty: 888,
      zoom: 1.2,
      updatedAt: 5000,
    });
  });

  it("prunes deleted workspaces and downgrades active mode when active workspace is deleted", () => {
    const state: ViewportMemoryState = {
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "ws-deleted",
      atlasCamera: { tx: 100, ty: 200, zoom: 1, updatedAt: 1000 },
      workspaceCameras: {
        "ws-alive": { tx: 10, ty: 20, zoom: 1.1, updatedAt: 1000 },
        "ws-deleted": { tx: 30, ty: 40, zoom: 0.9, updatedAt: 2000 },
      },
    };

    const pruned = pruneDeletedWorkspaces(state, ["ws-alive"]);
    expect(pruned).toEqual({
      version: 1,
      mode: "atlas",
      activeWorkspaceId: null,
      atlasCamera: { tx: 100, ty: 200, zoom: 1, updatedAt: 1000 },
      workspaceCameras: {
        "ws-alive": { tx: 10, ty: 20, zoom: 1.1, updatedAt: 1000 },
      },
    });

    // When active workspace still exists, mode & activeWorkspaceId are preserved
    const keptState: ViewportMemoryState = {
      ...state,
      activeWorkspaceId: "ws-alive",
    };
    const prunedKeep = pruneDeletedWorkspaces(keptState, new Set(["ws-alive"]));
    expect(prunedKeep.mode).toBe("workspace");
    expect(prunedKeep.activeWorkspaceId).toBe("ws-alive");
    expect(Object.keys(prunedKeep.workspaceCameras)).toEqual(["ws-alive"]);
  });

  it("resolves cold-start restore target cleanly and degrades deleted workspaces back to Atlas", () => {
    expect(resolveColdStartRestoreTarget(null, ["ws-1"])).toEqual({
      mode: "atlas",
      workspaceId: null,
      camera: null,
    });

    const memory: ViewportMemoryState = {
      version: 1,
      mode: "workspace",
      activeWorkspaceId: "ws-1",
      atlasCamera: { tx: 300, ty: 400, zoom: 0.9, updatedAt: 500 },
      workspaceCameras: {
        "ws-1": { tx: -120, ty: 80, zoom: 1.3, updatedAt: 1000 },
      },
    };

    // Active workspace exists -> restore workspace and its saved camera
    expect(resolveColdStartRestoreTarget(memory, ["ws-1", "ws-2"])).toEqual({
      mode: "workspace",
      workspaceId: "ws-1",
      camera: { tx: -120, ty: 80, zoom: 1.3, updatedAt: 1000 },
    });

    // Active workspace exists but has no saved camera yet -> restore workspace with null camera
    const memoryWithoutWsCam: ViewportMemoryState = {
      ...memory,
      workspaceCameras: {},
    };
    expect(resolveColdStartRestoreTarget(memoryWithoutWsCam, ["ws-1"])).toEqual({
      mode: "workspace",
      workspaceId: "ws-1",
      camera: null,
    });

    // Active workspace was deleted -> safely degrade to Atlas with saved atlasCamera
    expect(resolveColdStartRestoreTarget(memory, ["ws-2"])).toEqual({
      mode: "atlas",
      workspaceId: null,
      camera: { tx: 300, ty: 400, zoom: 0.9, updatedAt: 500 },
    });
  });

  it("converts between runtime CameraState and persisted ViewportCameraSnapshot", () => {
    const snap = cameraStateToViewportSnapshot(
      { x: -150.5, y: 275.25, zoom: 1.4 },
      { updatedAt: 4200, leftSidebarPinned: true },
    );
    expect(snap).toEqual({
      tx: -150.5,
      ty: 275.25,
      zoom: 1.4,
      updatedAt: 4200,
      leftSidebarPinned: true,
    });
    expect(snap && viewportSnapshotToCameraState(snap)).toEqual({
      x: -150.5,
      y: 275.25,
      zoom: 1.4,
      vx: 0,
      vy: 0,
    });

    expect(
      cameraStateToViewportSnapshot({ x: Number.NaN, y: 0, zoom: 1 }, { updatedAt: 1 }),
    ).toBeNull();
  });

  it("never throws when localStorage throws QuotaExceededError or SecurityError", () => {
    const quotaError = new DOMException("Quota exceeded", "QuotaExceededError");
    const brokenStorage: ViewportStorageLike = {
      getItem: () => {
        throw new DOMException("Denied", "SecurityError");
      },
      setItem: () => {
        throw quotaError;
      },
      removeItem: () => {
        throw new DOMException("Denied", "SecurityError");
      },
    };

    expect(readViewportMemory(brokenStorage)).toBeNull();
    expect(writeViewportMemory(createEmptyViewportMemoryState(), brokenStorage)).toBe(false);
    expect(clearViewportMemory(brokenStorage)).toBe(false);

    // Null storage degrades cleanly
    expect(readViewportMemory(null)).toBeNull();
    expect(writeViewportMemory(createEmptyViewportMemoryState(), null)).toBe(false);
    expect(clearViewportMemory(null)).toBe(false);

    // Working injected storage works independently of window.localStorage
    const customStorage = createMemoryStorage();
    expect(writeViewportMemory(createEmptyViewportMemoryState(), customStorage)).toBe(true);
    expect(readViewportMemory(customStorage)).toEqual(createEmptyViewportMemoryState());
    expect(window.localStorage.getItem(VIEWPORT_MEMORY_STORAGE_KEY)).toBeNull();
  });
});
