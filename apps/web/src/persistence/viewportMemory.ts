import type { CameraState } from "../canvas/camera.js";
import { clamp } from "../canvas/math.js";

/** Schema version for persisted local viewport memory. */
export const VIEWPORT_MEMORY_VERSION = 1 as const;

/** Device-local `localStorage` key (zero D1 schema migrations). */
export const VIEWPORT_MEMORY_STORAGE_KEY = "adhd-brainstorm:viewport-memory:v1";

/** Maximum number of workspace cameras kept in `localStorage` (LRU by `updatedAt`). */
export const VIEWPORT_MEMORY_MAX_WORKSPACES = 32;

/** Absolute translation guard preventing corrupted coordinates from throwing the canvas offscreen. */
export const VIEWPORT_MEMORY_MAX_ABS_COORD = 1_000_000;

/** Safe zoom bounds aligned with `MOTION_TOKENS.lod.wsMinZoom` (0.08) through max stretch zoom. */
export const VIEWPORT_MEMORY_MIN_ZOOM = 0.08;
export const VIEWPORT_MEMORY_MAX_ZOOM = 4.0;

export type ViewportMemoryMode = "atlas" | "workspace";

export interface ViewportCameraSnapshot {
  readonly tx: number;
  readonly ty: number;
  readonly zoom: number;
  readonly updatedAt: number;
  /** Optional flag noting whether the pinned left sidebar offset was active when saved. */
  readonly leftSidebarPinned?: boolean;
}

export interface ViewportMemoryState {
  readonly version: 1;
  readonly mode: ViewportMemoryMode;
  readonly activeWorkspaceId: string | null;
  readonly atlasCamera: ViewportCameraSnapshot | null;
  readonly workspaceCameras: Readonly<Record<string, ViewportCameraSnapshot>>;
}

export interface ColdStartRestoreTarget {
  readonly mode: ViewportMemoryMode;
  readonly workspaceId: string | null;
  readonly camera: ViewportCameraSnapshot | null;
}

export interface ViewportStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const FORBIDDEN_RECORD_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function isSafeWorkspaceKey(key: unknown): key is string {
  return typeof key === "string" && key.trim().length > 0 && !FORBIDDEN_RECORD_KEYS.has(key);
}

function resolveStorage(storage?: ViewportStorageLike | null): ViewportStorageLike | null {
  if (storage !== undefined) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function createEmptyViewportMemoryState(): ViewportMemoryState {
  return {
    version: VIEWPORT_MEMORY_VERSION,
    mode: "atlas",
    activeWorkspaceId: null,
    atlasCamera: null,
    workspaceCameras: {},
  };
}

/**
 * Validates and clamps a raw camera snapshot.
 * Rejects `NaN`, `±Infinity`, out-of-range coordinates (`|tx|, |ty| > 1e6`), and non-positive zoom.
 * Positive finite zoom values are clamped to `[VIEWPORT_MEMORY_MIN_ZOOM, VIEWPORT_MEMORY_MAX_ZOOM]`.
 */
export function sanitizeCameraSnapshot(raw: unknown): ViewportCameraSnapshot | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const { tx, ty, zoom, updatedAt, leftSidebarPinned } = rec;

  if (
    typeof tx !== "number" ||
    !Number.isFinite(tx) ||
    Math.abs(tx) > VIEWPORT_MEMORY_MAX_ABS_COORD
  ) {
    return null;
  }
  if (
    typeof ty !== "number" ||
    !Number.isFinite(ty) ||
    Math.abs(ty) > VIEWPORT_MEMORY_MAX_ABS_COORD
  ) {
    return null;
  }
  if (typeof zoom !== "number" || !Number.isFinite(zoom) || zoom <= 0) {
    return null;
  }

  const safeZoom = clamp(zoom, VIEWPORT_MEMORY_MIN_ZOOM, VIEWPORT_MEMORY_MAX_ZOOM);
  const safeUpdatedAt =
    typeof updatedAt === "number" && Number.isFinite(updatedAt) && updatedAt >= 0 ? updatedAt : 0;

  if (typeof leftSidebarPinned === "boolean") {
    return {
      tx: normalizeZero(tx),
      ty: normalizeZero(ty),
      zoom: safeZoom,
      updatedAt: normalizeZero(safeUpdatedAt),
      leftSidebarPinned,
    };
  }

  return {
    tx: normalizeZero(tx),
    ty: normalizeZero(ty),
    zoom: safeZoom,
    updatedAt: normalizeZero(safeUpdatedAt),
  };
}

/**
 * Sanitizes a workspace camera map and enforces the LRU capacity cap ordered by `updatedAt`.
 */
export function sanitizeWorkspaceCameras(
  raw: unknown,
  maxWorkspaces: number = VIEWPORT_MEMORY_MAX_WORKSPACES,
): Readonly<Record<string, ViewportCameraSnapshot>> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {};
  }
  const safeMax =
    Number.isFinite(maxWorkspaces) && maxWorkspaces > 0 ? Math.floor(maxWorkspaces) : 0;
  if (safeMax <= 0) {
    return {};
  }

  const entries: Array<{
    readonly id: string;
    readonly snapshot: ViewportCameraSnapshot;
    readonly order: number;
  }> = [];

  let order = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafeWorkspaceKey(key)) {
      continue;
    }
    const snapshot = sanitizeCameraSnapshot(value);
    if (snapshot !== null) {
      entries.push({ id: key, snapshot, order });
      order += 1;
    }
  }

  if (entries.length > safeMax) {
    entries.sort((a, b) => {
      if (b.snapshot.updatedAt !== a.snapshot.updatedAt) {
        return b.snapshot.updatedAt - a.snapshot.updatedAt;
      }
      return b.order - a.order;
    });
    entries.length = safeMax;
  }

  const result: Record<string, ViewportCameraSnapshot> = {};
  for (const entry of entries) {
    result[entry.id] = entry.snapshot;
  }
  return result;
}

/**
 * Validates and normalizes an arbitrary parsed payload into a frozen-contract `ViewportMemoryState`.
 * Returns `null` when the payload is not an object or has an unsupported schema version.
 */
export function sanitizeViewportMemoryState(raw: unknown): ViewportMemoryState | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  if (rec.version !== VIEWPORT_MEMORY_VERSION) {
    return null;
  }

  const rawWorkspaceId =
    typeof rec.activeWorkspaceId === "string" && isSafeWorkspaceKey(rec.activeWorkspaceId)
      ? rec.activeWorkspaceId
      : null;

  const isValidWorkspaceMode = rec.mode === "workspace" && rawWorkspaceId !== null;
  const mode: ViewportMemoryMode = isValidWorkspaceMode ? "workspace" : "atlas";
  const activeWorkspaceId: string | null = isValidWorkspaceMode ? rawWorkspaceId : null;

  const atlasCamera = sanitizeCameraSnapshot(rec.atlasCamera);
  const workspaceCameras = sanitizeWorkspaceCameras(rec.workspaceCameras);

  return {
    version: VIEWPORT_MEMORY_VERSION,
    mode,
    activeWorkspaceId,
    atlasCamera,
    workspaceCameras,
  };
}

/**
 * Converts a runtime `CameraState` (`x`, `y`, `zoom`) into a sanitized `ViewportCameraSnapshot`.
 */
export function cameraStateToViewportSnapshot(
  cam: Pick<CameraState, "x" | "y" | "zoom">,
  options?: { readonly updatedAt?: number; readonly leftSidebarPinned?: boolean },
): ViewportCameraSnapshot | null {
  return sanitizeCameraSnapshot({
    tx: cam.x,
    ty: cam.y,
    zoom: cam.zoom,
    updatedAt: options?.updatedAt ?? Date.now(),
    ...(options?.leftSidebarPinned !== undefined
      ? { leftSidebarPinned: options.leftSidebarPinned }
      : {}),
  });
}

/**
 * Converts a sanitized `ViewportCameraSnapshot` back into a stationary runtime `CameraState`.
 */
export function viewportSnapshotToCameraState(snapshot: ViewportCameraSnapshot): CameraState {
  return {
    x: snapshot.tx,
    y: snapshot.ty,
    zoom: snapshot.zoom,
    vx: 0,
    vy: 0,
  };
}

/**
 * Pure helper that inserts/updates one workspace camera snapshot and enforces the LRU cap.
 */
export function upsertWorkspaceCamera(
  state: ViewportMemoryState,
  workspaceId: string,
  snapshot: ViewportCameraSnapshot,
  maxWorkspaces: number = VIEWPORT_MEMORY_MAX_WORKSPACES,
): ViewportMemoryState {
  if (!isSafeWorkspaceKey(workspaceId)) {
    return state;
  }
  const cleanSnapshot = sanitizeCameraSnapshot(snapshot);
  if (cleanSnapshot === null) {
    return state;
  }

  const nextCameras = sanitizeWorkspaceCameras(
    {
      ...state.workspaceCameras,
      [workspaceId]: cleanSnapshot,
    },
    maxWorkspaces,
  );

  return {
    ...state,
    workspaceCameras: nextCameras,
  };
}

/**
 * Removes cameras for deleted workspaces and safely downgrades `mode` to `"atlas"` if
 * `activeWorkspaceId` is no longer present in `activeWorkspaceIds`.
 */
export function pruneDeletedWorkspaces(
  state: ViewportMemoryState,
  activeWorkspaceIds: Iterable<string>,
): ViewportMemoryState {
  const activeSet = new Set<string>(activeWorkspaceIds);
  const nextCameras: Record<string, ViewportCameraSnapshot> = {};

  for (const [id, snapshot] of Object.entries(state.workspaceCameras)) {
    if (!activeSet.has(id) || !isSafeWorkspaceKey(id)) {
      continue;
    }
    const clean = sanitizeCameraSnapshot(snapshot);
    if (clean !== null) {
      nextCameras[id] = clean;
    }
  }

  const keepWorkspaceMode =
    state.mode === "workspace" &&
    state.activeWorkspaceId !== null &&
    activeSet.has(state.activeWorkspaceId);

  return {
    version: VIEWPORT_MEMORY_VERSION,
    mode: keepWorkspaceMode ? "workspace" : "atlas",
    activeWorkspaceId: keepWorkspaceMode ? state.activeWorkspaceId : null,
    atlasCamera: sanitizeCameraSnapshot(state.atlasCamera),
    workspaceCameras: sanitizeWorkspaceCameras(nextCameras),
  };
}

/**
 * Resolves the cold-start restore target against the currently available active workspace IDs.
 * If the remembered `activeWorkspaceId` still exists, returns `{ mode: "workspace", workspaceId, camera }`.
 * Otherwise safely degrades to `{ mode: "atlas", workspaceId: null, camera: memory.atlasCamera }`.
 */
export function resolveColdStartRestoreTarget(
  memory: ViewportMemoryState | null,
  availableWorkspaceIds: Iterable<string>,
): ColdStartRestoreTarget {
  if (memory === null) {
    return {
      mode: "atlas",
      workspaceId: null,
      camera: null,
    };
  }

  const sanitized = sanitizeViewportMemoryState(memory);
  if (sanitized === null) {
    return {
      mode: "atlas",
      workspaceId: null,
      camera: null,
    };
  }

  if (sanitized.mode === "workspace" && sanitized.activeWorkspaceId !== null) {
    const availableSet = new Set<string>(availableWorkspaceIds);
    if (availableSet.has(sanitized.activeWorkspaceId)) {
      const workspaceCam = Object.hasOwn(sanitized.workspaceCameras, sanitized.activeWorkspaceId)
        ? (sanitized.workspaceCameras[sanitized.activeWorkspaceId] ?? null)
        : null;
      return {
        mode: "workspace",
        workspaceId: sanitized.activeWorkspaceId,
        camera: workspaceCam,
      };
    }
  }

  return {
    mode: "atlas",
    workspaceId: null,
    camera: sanitized.atlasCamera,
  };
}

/**
 * Synchronously reads and validates persisted viewport memory from `localStorage`.
 * Never throws on unavailable storage, corrupt JSON, or privacy restrictions.
 */
export function readViewportMemory(
  storage?: ViewportStorageLike | null,
): ViewportMemoryState | null {
  const store = resolveStorage(storage);
  if (store === null) {
    return null;
  }
  try {
    const raw = store.getItem(VIEWPORT_MEMORY_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeViewportMemoryState(parsed);
  } catch {
    return null;
  }
}

/**
 * Sanitizes and persists viewport memory to `localStorage`.
 * Returns `true` on success, `false` on invalid state, unavailable storage, or `QuotaExceededError`.
 */
export function writeViewportMemory(
  state: ViewportMemoryState,
  storage?: ViewportStorageLike | null,
): boolean {
  const store = resolveStorage(storage);
  if (store === null) {
    return false;
  }
  const sanitized = sanitizeViewportMemoryState(state);
  if (sanitized === null) {
    return false;
  }
  try {
    store.setItem(VIEWPORT_MEMORY_STORAGE_KEY, JSON.stringify(sanitized));
    return true;
  } catch {
    // Gracefully swallow QuotaExceededError / SecurityError in private mode.
    return false;
  }
}

/**
 * Removes persisted viewport memory from `localStorage`.
 * Never throws on unavailable storage or privacy restrictions.
 */
export function clearViewportMemory(storage?: ViewportStorageLike | null): boolean {
  const store = resolveStorage(storage);
  if (store === null) {
    return false;
  }
  try {
    store.removeItem(VIEWPORT_MEMORY_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}
