import { useCallback, useEffect, useRef } from "react";
import {
  clearViewportMemory,
  createEmptyViewportMemoryState,
  pruneDeletedWorkspaces,
  readViewportMemory,
  sanitizeCameraSnapshot,
  upsertWorkspaceCamera,
  VIEWPORT_MEMORY_VERSION,
  type ViewportCameraSnapshot,
  type ViewportMemoryMode,
  type ViewportMemoryState,
  type ViewportStorageLike,
  writeViewportMemory,
} from "../persistence/viewportMemory.js";

/** Default debounce delay (ms) for camera writes to avoid synchronous 60fps localStorage I/O. */
export const VIEWPORT_MEMORY_DEBOUNCE_MS = 250;

/** Minimum screen-pixel translation delta required to schedule a camera write. */
export const VIEWPORT_CAMERA_POS_EPSILON_PX = 0.5;

/** Minimum zoom delta required to schedule a camera write. */
export const VIEWPORT_CAMERA_ZOOM_EPSILON = 0.002;

export type ViewportCameraTarget =
  | { readonly mode: "atlas" }
  | { readonly mode: "workspace"; readonly workspaceId: string };

export interface ViewportCameraCoords {
  readonly tx: number;
  readonly ty: number;
  readonly zoom: number;
  readonly leftSidebarPinned?: boolean;
}

export interface UseViewportMemoryOptions {
  /** Debounce delay for camera writes in ms. Defaults to 250ms. */
  readonly debounceMs?: number;
  /** Optional storage override for deterministic tests; defaults to `window.localStorage`. */
  readonly storage?: ViewportStorageLike | null;
  /** Optional clock override; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Disable reading/writing (e.g., when a test explicitly passes `initialWorkspaceId`). */
  readonly disabled?: boolean;
  /** Optional lifecycle hook registrar (e.g., native platform before-flush hook). */
  readonly onBeforeFlush?: (listener: () => void) => () => void;
}

export interface UseViewportMemoryResult {
  /**
   * Synchronously read once during initial mount so callers can seed initial `uiMode`,
   * `activeWorkspaceId`, and camera refs with zero first-frame flicker.
   */
  readonly initialMemory: ViewportMemoryState | null;
  /** Immediately updates location (`atlas` / `workspace`) and flushes to `localStorage`. */
  readonly recordLocation: (mode: ViewportMemoryMode, activeWorkspaceId: string | null) => void;
  /** Debounced (250ms default) camera snapshot persistence — safe to invoke from 60fps RAF loops. */
  readonly scheduleCameraSave: (target: ViewportCameraTarget, cam: ViewportCameraCoords) => void;
  /** Immediately flushes any pending debounced write and cancels the timer. */
  readonly flushNow: () => void;
  /** Clears persisted viewport memory and resets in-memory state (e.g., logout / account switch). */
  readonly clearAll: () => void;
  /** Prunes deleted workspace IDs from memory and flushes if anything was removed. */
  readonly pruneWorkspaces: (activeWorkspaceIds: Iterable<string>) => void;
  /** Returns `true` if cold-start memory held a valid Atlas camera and initial restore is pending. */
  readonly hasRestoredAtlasCamera: () => boolean;
  /**
   * Returns `true` if cold-start memory held a valid camera for `workspaceId` and initial restore
   * has not yet been marked handled. Unvisited workspaces always return `false`.
   */
  readonly hasRestoredWorkspaceCamera: (workspaceId: string | null | undefined) => boolean;
  /** Marks the one-time cold-start restore complete so subsequent workspace entries auto-center normally. */
  readonly markInitialRestoreHandled: () => void;
  /** Returns whether `markInitialRestoreHandled()` (or `clearAll()`) has already been invoked. */
  readonly isInitialRestoreHandled: () => boolean;
  /** Reads the latest in-memory viewport state snapshot without hitting `localStorage`. */
  readonly getCurrentMemory: () => ViewportMemoryState;
}

function isCameraWithinEpsilon(
  prev: ViewportCameraSnapshot | null | undefined,
  next: ViewportCameraSnapshot,
): boolean {
  if (!prev) {
    return false;
  }
  return (
    Math.abs(next.tx - prev.tx) < VIEWPORT_CAMERA_POS_EPSILON_PX &&
    Math.abs(next.ty - prev.ty) < VIEWPORT_CAMERA_POS_EPSILON_PX &&
    Math.abs(next.zoom - prev.zoom) < VIEWPORT_CAMERA_ZOOM_EPSILON &&
    next.leftSidebarPinned === prev.leftSidebarPinned
  );
}

/**
 * Side-effect-safe viewport memory controller for Stage 2 integration in `SpatialApp`.
 *
 * Guarantees:
 * - Synchronous single-shot cold-start read (`initialMemory`) with zero React re-renders.
 * - 250ms debounced camera writes with delta noise filtering (zero synchronous RAF writes).
 * - Automatic synchronous flush on `pagehide`, `beforeunload`, and `visibilitychange (hidden)`.
 * - Clean listener and timer teardown on unmount.
 */
export function useViewportMemory(options: UseViewportMemoryOptions = {}): UseViewportMemoryResult {
  const debounceMs =
    typeof options.debounceMs === "number" &&
    Number.isFinite(options.debounceMs) &&
    options.debounceMs >= 0
      ? options.debounceMs
      : VIEWPORT_MEMORY_DEBOUNCE_MS;
  const disabled = Boolean(options.disabled);
  const storageOpt = options.storage;
  const nowOpt = options.now;
  const onBeforeFlushOpt = options.onBeforeFlush;

  const debounceMsRef = useRef<number>(debounceMs);
  debounceMsRef.current = debounceMs;

  const disabledRef = useRef<boolean>(disabled);
  disabledRef.current = disabled;

  const storageRef = useRef<ViewportStorageLike | null | undefined>(storageOpt);
  storageRef.current = storageOpt;

  const nowRef = useRef<() => number>(nowOpt ?? Date.now);
  nowRef.current = nowOpt ?? Date.now;

  // Synchronous one-shot cold-start read (avoids first-frame Atlas flash).
  const initialMemoryRef = useRef<ViewportMemoryState | null | undefined>(undefined);
  if (initialMemoryRef.current === undefined) {
    initialMemoryRef.current = disabled ? null : readViewportMemory(storageOpt);
  }
  const initialMemory = initialMemoryRef.current;

  const stateRef = useRef<ViewportMemoryState>(initialMemory ?? createEmptyViewportMemoryState());
  const dirtyRef = useRef<boolean>(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialRestoreHandledRef = useRef<boolean>(initialMemory === null);

  const clearPendingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flushNow = useCallback(() => {
    clearPendingTimer();
    if (disabledRef.current || !dirtyRef.current) {
      return;
    }
    dirtyRef.current = false;
    writeViewportMemory(stateRef.current, storageRef.current);
  }, [clearPendingTimer]);

  const recordLocation = useCallback(
    (mode: ViewportMemoryMode, activeWorkspaceId: string | null) => {
      if (disabledRef.current) {
        return;
      }
      const trimmedId =
        typeof activeWorkspaceId === "string" && activeWorkspaceId.trim().length > 0
          ? activeWorkspaceId
          : null;
      const normalizedMode: ViewportMemoryMode =
        mode === "workspace" && trimmedId !== null ? "workspace" : "atlas";
      const normalizedWorkspaceId = normalizedMode === "workspace" ? trimmedId : null;

      stateRef.current = {
        ...stateRef.current,
        version: VIEWPORT_MEMORY_VERSION,
        mode: normalizedMode,
        activeWorkspaceId: normalizedWorkspaceId,
      };
      dirtyRef.current = true;
      flushNow();
    },
    [flushNow],
  );

  const scheduleCameraSave = useCallback(
    (target: ViewportCameraTarget, cam: ViewportCameraCoords) => {
      if (disabledRef.current) {
        return;
      }
      const snapshot = sanitizeCameraSnapshot({
        tx: cam.tx,
        ty: cam.ty,
        zoom: cam.zoom,
        updatedAt: nowRef.current(),
        ...(cam.leftSidebarPinned !== undefined
          ? { leftSidebarPinned: cam.leftSidebarPinned }
          : {}),
      });
      if (snapshot === null) {
        return;
      }

      if (target.mode === "atlas") {
        if (isCameraWithinEpsilon(stateRef.current.atlasCamera, snapshot)) {
          return;
        }
        stateRef.current = {
          ...stateRef.current,
          atlasCamera: snapshot,
        };
      } else {
        const wsId = target.workspaceId;
        if (typeof wsId !== "string" || wsId.trim().length === 0) {
          return;
        }
        const prevSnapshot = Object.hasOwn(stateRef.current.workspaceCameras, wsId)
          ? stateRef.current.workspaceCameras[wsId]
          : undefined;
        if (isCameraWithinEpsilon(prevSnapshot, snapshot)) {
          return;
        }
        stateRef.current = upsertWorkspaceCamera(stateRef.current, wsId, snapshot);
      }

      dirtyRef.current = true;
      clearPendingTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        flushNow();
      }, debounceMsRef.current);
    },
    [clearPendingTimer, flushNow],
  );

  const clearAll = useCallback(() => {
    clearPendingTimer();
    dirtyRef.current = false;
    stateRef.current = createEmptyViewportMemoryState();
    initialMemoryRef.current = null;
    initialRestoreHandledRef.current = true;
    if (!disabledRef.current) {
      clearViewportMemory(storageRef.current);
    }
  }, [clearPendingTimer]);

  const pruneWorkspaces = useCallback(
    (activeWorkspaceIds: Iterable<string>) => {
      if (disabledRef.current) {
        return;
      }
      const prev = stateRef.current;
      const next = pruneDeletedWorkspaces(prev, activeWorkspaceIds);
      const prevKeys = Object.keys(prev.workspaceCameras);
      const nextKeys = Object.keys(next.workspaceCameras);
      const changed =
        prev.mode !== next.mode ||
        prev.activeWorkspaceId !== next.activeWorkspaceId ||
        prevKeys.length !== nextKeys.length;
      stateRef.current = next;
      if (changed) {
        dirtyRef.current = true;
        flushNow();
      }
    },
    [flushNow],
  );

  const hasRestoredAtlasCamera = useCallback((): boolean => {
    if (initialRestoreHandledRef.current) {
      return false;
    }
    return (
      initialMemoryRef.current?.atlasCamera !== null &&
      initialMemoryRef.current?.atlasCamera !== undefined
    );
  }, []);

  const hasRestoredWorkspaceCamera = useCallback(
    (workspaceId: string | null | undefined): boolean => {
      if (initialRestoreHandledRef.current) {
        return false;
      }
      if (!workspaceId || workspaceId.trim().length === 0) {
        return false;
      }
      const initial = initialMemoryRef.current;
      if (!initial) {
        return false;
      }
      return Object.hasOwn(initial.workspaceCameras, workspaceId);
    },
    [],
  );

  const markInitialRestoreHandled = useCallback(() => {
    initialRestoreHandledRef.current = true;
  }, []);

  const isInitialRestoreHandled = useCallback((): boolean => {
    return initialRestoreHandledRef.current;
  }, []);

  const getCurrentMemory = useCallback((): ViewportMemoryState => {
    return stateRef.current;
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }

    const handleFlush = () => {
      flushNow();
    };

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushNow();
      }
    };

    window.addEventListener("pagehide", handleFlush);
    window.addEventListener("beforeunload", handleFlush);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    const unsubscribeBeforeFlush = onBeforeFlushOpt?.(handleFlush);

    return () => {
      window.removeEventListener("pagehide", handleFlush);
      window.removeEventListener("beforeunload", handleFlush);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      unsubscribeBeforeFlush?.();
      clearPendingTimer();
    };
  }, [clearPendingTimer, flushNow, onBeforeFlushOpt]);

  return {
    initialMemory,
    recordLocation,
    scheduleCameraSave,
    flushNow,
    clearAll,
    pruneWorkspaces,
    hasRestoredAtlasCamera,
    hasRestoredWorkspaceCamera,
    markInitialRestoreHandled,
    isInitialRestoreHandled,
    getCurrentMemory,
  };
}
