import {
  DEFAULT_PINCH_ZOOM_SENSITIVITY,
  DEFAULT_WHEEL_ZOOM_SENSITIVITY,
  MAX_ABS_PINCH_DELTA_PX,
  MAX_ABS_WHEEL_DELTA_PX,
  WHEEL_DELTA_LINE_PX,
  WHEEL_DELTA_PAGE_PX,
} from "./gestures.js";
import { clamp } from "./math.js";

export type CanvasWheelMode = "auto" | "trackpad" | "mouse";
export type DetectedWheelSource = "trackpad" | "mouse";

export interface WheelClassifierEvent {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number; // 0 = PIXEL, 1 = LINE, 2 = PAGE
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  /** Chromium/Safari non-standard integer step (discrete mouse notch is typically a multiple of ±120). */
  readonly wheelDeltaY?: number;
  readonly timestampMs: number;
}

export type ClassifiedWheelAction =
  | {
      readonly kind: "zoom";
      readonly scaleFactor: number;
      readonly discrete: boolean;
      readonly source: DetectedWheelSource | "pinch";
      /** Non-null ONLY when an unambiguous device signal was observed in "auto" mode. */
      readonly detectedDevice: DetectedWheelSource | null;
    }
  | {
      readonly kind: "pan";
      readonly dx: number;
      readonly dy: number;
      readonly source: DetectedWheelSource;
      /** Non-null ONLY when an unambiguous device signal was observed in "auto" mode. */
      readonly detectedDevice: DetectedWheelSource | null;
    }
  | {
      readonly kind: "noop";
      readonly detectedDevice: null;
    };

export interface WheelSessionState {
  lastTimestampMs: number;
  lockedSource: DetectedWheelSource | null;
  safariGestureActive: boolean;
  safariGestureLastMs: number;
}

/** Idle gap beyond which a continuous wheel gesture session resets its device lock. */
export const WHEEL_SESSION_IDLE_MS = 220;
/** Timeout beyond which a Safari gesture session expires automatically if gestureend is missed. */
export const SAFARI_GESTURE_STALE_MS = 1000;

/** Local-only (per-device) storage keys — never synced to D1 or cloud user_settings. */
export const CANVAS_WHEEL_MODE_STORAGE_KEY = "adhd-brainstorm:canvas-wheel-mode";
export const CANVAS_WHEEL_DETECTED_STORAGE_KEY = "adhd-brainstorm:canvas-wheel-detected";
export const CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY = "adhd-brainstorm:canvas-wheel-hint-shown";
export const WHEEL_HINT_TOAST_DURATION_MS = 6000;

export function createWheelSessionState(): WheelSessionState {
  return {
    lastTimestampMs: -Infinity,
    lockedSource: null,
    safariGestureActive: false,
    safariGestureLastMs: 0,
  };
}

export function resetWheelSessionState(session: WheelSessionState): void {
  session.lastTimestampMs = -Infinity;
  session.lockedSource = null;
  session.safariGestureActive = false;
  session.safariGestureLastMs = 0;
}

function resolveSafariGestureTimestamp(session: WheelSessionState, timestampMs?: number): number {
  if (timestampMs !== undefined && Number.isFinite(timestampMs)) {
    return timestampMs;
  }
  if (Number.isFinite(session.lastTimestampMs) && session.lastTimestampMs > 0) {
    return session.lastTimestampMs;
  }
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function beginSafariGestureSession(session: WheelSessionState, timestampMs?: number): void {
  session.safariGestureActive = true;
  session.safariGestureLastMs = resolveSafariGestureTimestamp(session, timestampMs);
}

export function touchSafariGestureSession(session: WheelSessionState, timestampMs?: number): void {
  session.safariGestureActive = true;
  session.safariGestureLastMs = resolveSafariGestureTimestamp(session, timestampMs);
}

export function endSafariGestureSession(session: WheelSessionState): void {
  session.safariGestureActive = false;
  session.safariGestureLastMs = 0;
}

export function isCanvasWheelMode(value: unknown): value is CanvasWheelMode {
  return value === "auto" || value === "trackpad" || value === "mouse";
}

export function isDetectedWheelSource(value: unknown): value is DetectedWheelSource {
  return value === "trackpad" || value === "mouse";
}

export function loadCanvasWheelMode(): CanvasWheelMode {
  if (typeof window === "undefined") {
    return "auto";
  }
  try {
    const raw = window.localStorage.getItem(CANVAS_WHEEL_MODE_STORAGE_KEY);
    return isCanvasWheelMode(raw) ? raw : "auto";
  } catch {
    return "auto";
  }
}

export function saveCanvasWheelMode(mode: CanvasWheelMode): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(CANVAS_WHEEL_MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage quota or private-browsing errors gracefully.
  }
}

export function loadDetectedWheelDevice(): DetectedWheelSource | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(CANVAS_WHEEL_DETECTED_STORAGE_KEY);
    return isDetectedWheelSource(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function saveDetectedWheelDevice(device: DetectedWheelSource): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(CANVAS_WHEEL_DETECTED_STORAGE_KEY, device);
  } catch {
    // Ignore storage errors gracefully.
  }
}

export function clearDetectedWheelDevice(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.removeItem(CANVAS_WHEEL_DETECTED_STORAGE_KEY);
  } catch {
    // Ignore storage errors gracefully.
  }
}

export function loadWheelHintShown(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  try {
    return window.localStorage.getItem(CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveWheelHintShown(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY, "1");
  } catch {
    // Ignore storage errors gracefully.
  }
}

export function clearWheelHintShown(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.removeItem(CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY);
  } catch {
    // Ignore storage errors gracefully.
  }
}

export function extractWheelDeltaY(
  event: Pick<WheelEvent, "deltaY"> & { readonly wheelDeltaY?: unknown },
): number | undefined {
  return typeof event.wheelDeltaY === "number" && Number.isFinite(event.wheelDeltaY)
    ? event.wheelDeltaY
    : undefined;
}

function normalizeDeltaPx(rawDelta: number, deltaMode: number): number {
  if (!Number.isFinite(rawDelta)) {
    return 0;
  }
  if (deltaMode === 1) {
    return rawDelta * WHEEL_DELTA_LINE_PX;
  }
  if (deltaMode === 2) {
    return rawDelta * WHEEL_DELTA_PAGE_PX;
  }
  return rawDelta;
}

function buildMouseAction(
  normX: number,
  normY: number,
  deltaMode: number,
  shiftKey: boolean,
  detectedDevice: DetectedWheelSource | null,
): ClassifiedWheelAction {
  // Shift + wheel ALWAYS pans horizontally along the dominant axis (never falls through to zoom)
  if (shiftKey) {
    if (Math.abs(normX) < 0.01 && Math.abs(normY) < 0.01) {
      return { kind: "noop", detectedDevice: null };
    }
    return {
      kind: "pan",
      dx: Math.abs(normX) >= Math.abs(normY) ? -normX : -normY,
      dy: 0,
      source: "mouse",
      detectedDevice,
    };
  }

  if (Math.abs(normY) < 0.01) {
    return { kind: "noop", detectedDevice: null };
  }

  const clampedDeltaY = clamp(normY, -MAX_ABS_WHEEL_DELTA_PX, MAX_ABS_WHEEL_DELTA_PX);
  const discrete = deltaMode === 1 || deltaMode === 2 || Math.abs(normY) >= 40;
  return {
    kind: "zoom",
    scaleFactor: Math.exp(-clampedDeltaY * DEFAULT_WHEEL_ZOOM_SENSITIVITY),
    discrete,
    source: "mouse",
    detectedDevice,
  };
}

function buildTrackpadAction(
  normX: number,
  normY: number,
  detectedDevice: DetectedWheelSource | null,
  shiftHorizontal = false,
): ClassifiedWheelAction {
  if (Math.abs(normX) < 0.01 && Math.abs(normY) < 0.01) {
    return { kind: "noop", detectedDevice: null };
  }
  if (shiftHorizontal && Math.abs(normX) < 0.01 && Math.abs(normY) >= 0.01) {
    return {
      kind: "pan",
      dx: -normY,
      dy: 0,
      source: "trackpad",
      detectedDevice,
    };
  }
  return {
    kind: "pan",
    dx: -normX,
    dy: -normY,
    source: "trackpad",
    detectedDevice,
  };
}

/**
 * Pure signal detector for a single wheel frame when `mode === "auto"` and no session lock
 * applies yet. Returns `null` for genuinely ambiguous boundary frames so callers can fall back
 * to `lastDetectedDevice ?? "trackpad"` without emitting a false detection toast.
 */
export function detectWheelSignal(event: WheelClassifierEvent): DetectedWheelSource | null {
  const deltaMode = event.deltaMode === 1 || event.deltaMode === 2 ? event.deltaMode : 0;
  const deltaX = Number.isFinite(event.deltaX) ? event.deltaX : 0;
  const deltaY = Number.isFinite(event.deltaY) ? event.deltaY : 0;
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  // Strong Mouse: line or page delta modes (Firefox / Windows / discrete wheel drivers)
  if (deltaMode === 1 || deltaMode === 2) {
    return "mouse";
  }

  // Strong Trackpad: horizontal / diagonal 2-finger pan without Shift modifier
  if (!event.shiftKey && absX > 0) {
    return "trackpad";
  }

  // Strong Trackpad: fractional CSS pixels (Retina / macOS trackpad sub-pixel streams)
  if (!Number.isInteger(deltaY) || !Number.isInteger(deltaX)) {
    return "trackpad";
  }

  // Strong Trackpad: fine high-frequency pixel steps (< 32px)
  if (absY > 0 && absY < 32) {
    return "trackpad";
  }

  // Strong Mouse: vertical discrete step (deltaX === 0)
  if (absX === 0 && absY > 0) {
    const wheelDeltaY =
      event.wheelDeltaY !== undefined && Number.isFinite(event.wheelDeltaY)
        ? Math.abs(event.wheelDeltaY)
        : undefined;
    // macOS Chrome/Safari trackpad produces wheelDeltaY ≈ -3 * deltaY (e.g. deltaY=40, wheelDeltaY=-120 or 80/-240)
    const isThreeXTrackpadRatio = wheelDeltaY !== undefined && wheelDeltaY === Math.round(absY * 3);

    // 1. Chromium / Safari ±120 notch multiple (excluding 3× macOS trackpad ratio collisions)
    if (
      wheelDeltaY !== undefined &&
      !isThreeXTrackpadRatio &&
      wheelDeltaY >= 120 &&
      wheelDeltaY % 120 === 0 &&
      absY >= 32
    ) {
      return "mouse";
    }

    // 2. Classic discrete mouse pixel steps (100 / 120 / 53 multiples, >= 48px; safe even when wheelDeltaY is undefined on Firefox)
    if (
      absY >= 48 &&
      (absY % 100 === 0 || absY % 120 === 0 || absY % 53 === 0) &&
      (wheelDeltaY === undefined || (!isThreeXTrackpadRatio && wheelDeltaY % 120 === 0))
    ) {
      return "mouse";
    }
  }

  return null;
}

/**
 * Classifies a desktop `wheel` event using layered priorities + 220ms unidirectional Gesture
 * Session Lock (trackpad inertia tail NEVER flips to mouse).
 */
export function classifyWheelInput(
  session: WheelSessionState,
  event: WheelClassifierEvent,
  mode: CanvasWheelMode,
  lastDetectedDevice: DetectedWheelSource | null = null,
): ClassifiedWheelAction {
  const deltaMode = event.deltaMode === 1 || event.deltaMode === 2 ? event.deltaMode : 0;
  const deltaX = Number.isFinite(event.deltaX) ? event.deltaX : 0;
  const deltaY = Number.isFinite(event.deltaY) ? event.deltaY : 0;
  const normX = normalizeDeltaPx(deltaX, deltaMode);
  const normY = normalizeDeltaPx(deltaY, deltaMode);

  const ts = Number.isFinite(event.timestampMs) ? event.timestampMs : 0;

  // Suppress concurrent wheel pinch events during an active Safari gesturestart..gestureend window,
  // auto-expiring after SAFARI_GESTURE_STALE_MS (1000ms) in case gestureend was missed.
  if (session.safariGestureActive) {
    if (ts - session.safariGestureLastMs > SAFARI_GESTURE_STALE_MS) {
      session.safariGestureActive = false;
      session.safariGestureLastMs = 0;
    } else if (event.ctrlKey || event.metaKey) {
      return { kind: "noop", detectedDevice: null };
    }
  }

  if (Math.abs(normX) < 0.01 && Math.abs(normY) < 0.01) {
    return { kind: "noop", detectedDevice: null };
  }

  // Priority 1: Pinch / Ctrl / Meta modifier ALWAYS zooms (bypasses gesture session lock)
  if (event.ctrlKey || event.metaKey) {
    if (Math.abs(normY) < 0.01) {
      return { kind: "noop", detectedDevice: null };
    }
    const clampedDeltaY = clamp(normY, -MAX_ABS_PINCH_DELTA_PX, MAX_ABS_PINCH_DELTA_PX);
    // Chrome/Firefox/Edge synthesize ctrlKey=true (without metaKey) for trackpad 2-finger pinch
    const detectedDevice: DetectedWheelSource | null =
      mode === "auto" && event.ctrlKey && !event.metaKey ? "trackpad" : null;
    return {
      kind: "zoom",
      scaleFactor: Math.exp(-clampedDeltaY * DEFAULT_PINCH_ZOOM_SENSITIVITY),
      discrete: false,
      source: "pinch",
      detectedDevice,
    };
  }

  // Priority 2: Explicit Trackpad mode -> 2D pan
  if (mode === "trackpad") {
    return buildTrackpadAction(normX, normY, null);
  }

  // Priority 3: Explicit Mouse mode -> zoom (or Shift+wheel horizontal pan)
  if (mode === "mouse") {
    return buildMouseAction(normX, normY, deltaMode, event.shiftKey, null);
  }

  // Priority 4: Auto mode with 220ms Gesture Session Lock
  const dt = Number.isFinite(session.lastTimestampMs) ? ts - session.lastTimestampMs : Infinity;
  if (dt > WHEEL_SESSION_IDLE_MS || dt < 0) {
    session.lockedSource = null;
  }
  session.lastTimestampMs = ts;

  const shiftVerticalToHorizontal = event.shiftKey;

  // Unidirectional inertia invariant: once locked as "trackpad", NEVER flip to "mouse" within 220ms
  if (session.lockedSource === "trackpad") {
    return buildTrackpadAction(normX, normY, null, shiftVerticalToHorizontal);
  }

  // If locked as "mouse", only unambiguous horizontal trackpad proof overrides immediately
  if (session.lockedSource === "mouse") {
    if (deltaMode === 0 && !event.shiftKey && Math.abs(deltaX) > 0) {
      session.lockedSource = "trackpad";
      return buildTrackpadAction(normX, normY, "trackpad");
    }
    return buildMouseAction(normX, normY, deltaMode, event.shiftKey, null);
  }

  // Unlocked session: inspect explicit signals
  const detected = detectWheelSignal(event);
  if (detected === "trackpad") {
    session.lockedSource = "trackpad";
    return buildTrackpadAction(normX, normY, "trackpad", shiftVerticalToHorizontal);
  }
  if (detected === "mouse") {
    session.lockedSource = "mouse";
    return buildMouseAction(normX, normY, deltaMode, event.shiftKey, "mouse");
  }

  // Ambiguous boundary first frame: reuse lastDetectedDevice, or default to "trackpad"
  // without recording a false detection or firing the first-time hint toast.
  const fallbackSource: DetectedWheelSource = lastDetectedDevice ?? "trackpad";
  if (fallbackSource === "mouse") {
    return buildMouseAction(normX, normY, deltaMode, event.shiftKey, null);
  }
  return buildTrackpadAction(normX, normY, null, shiftVerticalToHorizontal);
}
