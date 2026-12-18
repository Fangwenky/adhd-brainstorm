import { type CameraState, type Point2D, type PointerSample, zoomAtPoint } from "./camera.js";
import { distanceToBezier, type RoutedEdge } from "./edgeRouting.js";
import { clamp } from "./math.js";

export const LONG_PRESS_MS = 300;

export const TOUCH_GESTURE_METRICS = {
  tapSlopPx: 8,
  longPressMs: LONG_PRESS_MS,
  doubleTapMaxMs: 300,
  doubleTapMaxDistPx: 24,
  minPinchDistPx: 12,
  minPinchStepScale: 0.7,
  maxPinchStepScale: 1.45,
  edgeTapHitPx: 18,
  panHistoryWindowMs: 80,
} as const;

export type TouchGesturePhase =
  | "idle"
  | "single_pan"
  | "card_pending"
  | "card_longpress_lifted"
  | "card_longpress_drag"
  | "pinch_zoom"
  | "pinch_release_settle";

export interface TouchPointerSample {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly startX: number;
  readonly startY: number;
  readonly startTimeMs: number;
}

export interface PinchCameraStep {
  readonly scaleFactor: number;
  readonly prevMid: Point2D;
  readonly nextMid: Point2D;
  readonly dx: number;
  readonly dy: number;
}

export interface TouchTapStamp {
  readonly cardId: string | null;
  readonly x: number;
  readonly y: number;
  readonly timeMs: number;
}

export type TouchGestureEvent =
  | { readonly type: "noop" }
  | { readonly type: "idle" }
  | { readonly type: "pan_start" }
  | {
      readonly type: "card_pending";
      readonly cardId: string;
      readonly scheduleLongPressMs: number;
    }
  | {
      readonly type: "card_lifted";
      readonly cardId: string;
    }
  | {
      readonly type: "card_drag_start";
      readonly cardId: string;
      readonly dx: number;
      readonly dy: number;
      readonly clientX: number;
      readonly clientY: number;
    }
  | {
      readonly type: "card_drag_move";
      readonly cardId: string;
      readonly dx: number;
      readonly dy: number;
      readonly clientX: number;
      readonly clientY: number;
    }
  | {
      readonly type: "card_drag_commit";
      readonly cardId: string;
      readonly dx: number;
      readonly dy: number;
      readonly clientX: number;
      readonly clientY: number;
    }
  | {
      readonly type: "card_tap";
      readonly cardId: string;
      readonly isDoubleTap: boolean;
      readonly x: number;
      readonly y: number;
      readonly cancelLongPress: boolean;
    }
  | {
      readonly type: "card_longpress_action";
      readonly cardId: string;
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "pan_move";
      readonly dx: number;
      readonly dy: number;
      readonly cancelLongPress: boolean;
      readonly promotedFromCard: boolean;
    }
  | {
      readonly type: "pan_end";
      readonly history: readonly PointerSample[];
    }
  | {
      readonly type: "blank_tap";
      readonly x: number;
      readonly y: number;
      readonly isDoubleTap: boolean;
    }
  | {
      readonly type: "pinch_start";
      readonly cancelLongPress: boolean;
      readonly rollbackCardId: string | null;
    }
  | {
      readonly type: "pinch_move";
      readonly step: PinchCameraStep;
    }
  | {
      readonly type: "pinch_release_settle";
    }
  | {
      readonly type: "cancelled";
      readonly cancelLongPress: boolean;
      readonly rollbackCardId: string | null;
    };

export interface TouchGestureSnapshot {
  readonly phase: TouchGesturePhase;
  readonly activePointerCount: number;
  readonly targetCardId: string | null;
}

/**
 * Pure two-finger midpoint pinch step computation:
 * - Clamps incremental scale factor to `[0.70, 1.45]`
 * - Guards against divide-by-zero / near-coincident fingers (`minPinchDistPx = 12`)
 * - Computes live midpoint translation `(nextMid - prevMid)` simultaneously
 */
export function computePinchCameraStep(
  prevA: Readonly<Point2D>,
  prevB: Readonly<Point2D>,
  nextA: Readonly<Point2D>,
  nextB: Readonly<Point2D>,
): PinchCameraStep {
  const prevMid: Point2D = {
    x: (prevA.x + prevB.x) / 2,
    y: (prevA.y + prevB.y) / 2,
  };
  const nextMid: Point2D = {
    x: (nextA.x + nextB.x) / 2,
    y: (nextA.y + nextB.y) / 2,
  };
  const dx = nextMid.x - prevMid.x;
  const dy = nextMid.y - prevMid.y;

  const prevDist = Math.hypot(prevB.x - prevA.x, prevB.y - prevA.y);
  const nextDist = Math.hypot(nextB.x - nextA.x, nextB.y - nextA.y);

  let scaleFactor = 1;
  if (
    prevDist >= TOUCH_GESTURE_METRICS.minPinchDistPx &&
    nextDist >= TOUCH_GESTURE_METRICS.minPinchDistPx &&
    Number.isFinite(prevDist) &&
    Number.isFinite(nextDist)
  ) {
    scaleFactor = clamp(
      nextDist / prevDist,
      TOUCH_GESTURE_METRICS.minPinchStepScale,
      TOUCH_GESTURE_METRICS.maxPinchStepScale,
    );
  }

  return {
    scaleFactor,
    prevMid,
    nextMid,
    dx,
    dy,
  };
}

/**
 * Applies a two-finger pinch step to a camera in-place:
 * 1. Anchored zoom around `prevMid` clamped to `[minZoom, maxZoom]`
 * 2. Simultaneous midpoint translation `(dx, dy)`
 * 3. Zeroes inertial velocity (`vx = vy = 0`)
 */
export function applyPinchCameraStep(
  cam: CameraState,
  step: Readonly<PinchCameraStep>,
  minZoom: number,
  maxZoom: number,
): number {
  const nextZoom = zoomAtPoint(
    cam,
    step.prevMid.x,
    step.prevMid.y,
    step.scaleFactor,
    minZoom,
    maxZoom,
  );
  cam.x += step.dx;
  cam.y += step.dy;
  cam.vx = 0;
  cam.vy = 0;
  return nextZoom;
}

/**
 * Hit-tests routed edges for touch taps using an expanded 18px radius (vs desktop 6px hover).
 * Returns the closest routed edge within `hitRadiusPx`, or `null`.
 */
export function hitTestTouchEdge(
  edges: readonly RoutedEdge[],
  px: number,
  py: number,
  hitRadiusPx: number = TOUCH_GESTURE_METRICS.edgeTapHitPx,
): RoutedEdge | null {
  let bestEdge: RoutedEdge | null = null;
  let bestDist = Infinity;
  for (const edge of edges) {
    const dist = distanceToBezier(px, py, edge.curve);
    if (dist <= hitRadiusPx && dist < bestDist) {
      bestDist = dist;
      bestEdge = edge;
    }
  }
  return bestEdge;
}

function isDoubleTapMatch(prev: TouchTapStamp | null, next: TouchTapStamp): boolean {
  if (!prev) {
    return false;
  }
  if (prev.cardId !== next.cardId) {
    return false;
  }
  const dt = next.timeMs - prev.timeMs;
  if (dt < 0 || dt > TOUCH_GESTURE_METRICS.doubleTapMaxMs) {
    return false;
  }
  return Math.hypot(next.x - prev.x, next.y - prev.y) <= TOUCH_GESTURE_METRICS.doubleTapMaxDistPx;
}

/**
 * Pure, framework-free multi-touch gesture state machine for `pointerType === "touch"`.
 * Stored in `useRef` at runtime: zero per-frame React `setState`, zero DOM reflow reads.
 */
export class TouchGestureController {
  private readonly pointers = new Map<number, TouchPointerSample>();
  private phase: TouchGesturePhase = "idle";
  private targetCardId: string | null = null;
  private panHistory: PointerSample[] = [];
  private panMovedBeyondSlop = false;
  private promotedFromCard = false;
  private lastTap: TouchTapStamp | null = null;

  getSnapshot(): TouchGestureSnapshot {
    return {
      phase: this.phase,
      activePointerCount: this.pointers.size,
      targetCardId: this.targetCardId,
    };
  }

  getActivePointers(): ReadonlyMap<number, TouchPointerSample> {
    return this.pointers;
  }

  isActive(): boolean {
    return this.pointers.size > 0 || this.phase !== "idle";
  }

  pointerDown(input: {
    readonly pointerId: number;
    readonly x: number;
    readonly y: number;
    readonly timeMs: number;
    readonly cardId: string | null;
  }): TouchGestureEvent {
    const sample: TouchPointerSample = {
      id: input.pointerId,
      x: input.x,
      y: input.y,
      startX: input.x,
      startY: input.y,
      startTimeMs: input.timeMs,
    };

    const wasDuplicate = this.pointers.has(input.pointerId);
    this.pointers.set(input.pointerId, sample);
    const activeCount = this.pointers.size;

    if (activeCount === 1) {
      if (wasDuplicate && this.phase !== "idle") {
        return { type: "noop" };
      }
      this.panMovedBeyondSlop = false;
      this.promotedFromCard = false;
      this.panHistory = [{ x: input.x, y: input.y, timeMs: input.timeMs }];

      if (input.cardId !== null) {
        this.phase = "card_pending";
        this.targetCardId = input.cardId;
        return {
          type: "card_pending",
          cardId: input.cardId,
          scheduleLongPressMs: TOUCH_GESTURE_METRICS.longPressMs,
        };
      }

      this.phase = "single_pan";
      this.targetCardId = null;
      return { type: "pan_start" };
    }

    if (activeCount === 2 && !wasDuplicate) {
      const rollbackCardId =
        this.phase === "card_longpress_lifted" || this.phase === "card_longpress_drag"
          ? this.targetCardId
          : null;
      const cancelLongPress = this.phase === "card_pending";
      this.phase = "pinch_zoom";
      this.targetCardId = null;
      this.panHistory = [];
      this.panMovedBeyondSlop = true;
      this.promotedFromCard = false;
      return {
        type: "pinch_start",
        cancelLongPress,
        rollbackCardId,
      };
    }

    // 3rd+ finger or duplicate pointerId during active pinch does not disrupt the primary pair.
    return { type: "noop" };
  }

  triggerLongPress(): TouchGestureEvent {
    if (this.phase !== "card_pending" || this.pointers.size !== 1 || this.targetCardId === null) {
      return { type: "noop" };
    }
    const only = this.pointers.values().next().value;
    if (!only) {
      return { type: "noop" };
    }
    if (Math.hypot(only.x - only.startX, only.y - only.startY) >= TOUCH_GESTURE_METRICS.tapSlopPx) {
      return { type: "noop" };
    }
    this.phase = "card_longpress_lifted";
    return {
      type: "card_lifted",
      cardId: this.targetCardId,
    };
  }

  pointerMove(input: {
    readonly pointerId: number;
    readonly x: number;
    readonly y: number;
    readonly timeMs: number;
  }): TouchGestureEvent {
    const existing = this.pointers.get(input.pointerId);
    if (!existing) {
      return { type: "noop" };
    }

    if (this.phase === "pinch_zoom" && this.pointers.size >= 2) {
      const entries = Array.from(this.pointers.values());
      const first = entries[0];
      const second = entries[1];
      if (!first || !second) {
        return { type: "noop" };
      }

      const prevA: Point2D = { x: first.x, y: first.y };
      const prevB: Point2D = { x: second.x, y: second.y };

      const updated: TouchPointerSample = {
        ...existing,
        x: input.x,
        y: input.y,
      };
      this.pointers.set(input.pointerId, updated);

      // Ignore movement from 3rd+ non-primary pointers so midpoint stays rock-steady.
      if (input.pointerId !== first.id && input.pointerId !== second.id) {
        return { type: "noop" };
      }

      const nextA: Point2D = input.pointerId === first.id ? { x: input.x, y: input.y } : prevA;
      const nextB: Point2D = input.pointerId === second.id ? { x: input.x, y: input.y } : prevB;

      const step = computePinchCameraStep(prevA, prevB, nextA, nextB);
      return { type: "pinch_move", step };
    }

    const prevX = existing.x;
    const prevY = existing.y;
    const updated: TouchPointerSample = {
      ...existing,
      x: input.x,
      y: input.y,
    };
    this.pointers.set(input.pointerId, updated);

    const totalDist = Math.hypot(input.x - existing.startX, input.y - existing.startY);

    if (this.phase === "card_pending") {
      if (totalDist >= TOUCH_GESTURE_METRICS.tapSlopPx) {
        this.phase = "single_pan";
        this.targetCardId = null;
        this.panMovedBeyondSlop = true;
        this.promotedFromCard = true;
        const dx = input.x - existing.startX;
        const dy = input.y - existing.startY;
        this.panHistory = [
          { x: existing.startX, y: existing.startY, timeMs: existing.startTimeMs },
          { x: input.x, y: input.y, timeMs: input.timeMs },
        ];
        this.trimPanHistory(input.timeMs);
        return {
          type: "pan_move",
          dx,
          dy,
          cancelLongPress: true,
          promotedFromCard: true,
        };
      }
      return { type: "noop" };
    }

    if (this.phase === "card_longpress_lifted") {
      if (totalDist >= TOUCH_GESTURE_METRICS.tapSlopPx && this.targetCardId !== null) {
        this.phase = "card_longpress_drag";
        return {
          type: "card_drag_start",
          cardId: this.targetCardId,
          dx: input.x - existing.startX,
          dy: input.y - existing.startY,
          clientX: input.x,
          clientY: input.y,
        };
      }
      return { type: "noop" };
    }

    if (this.phase === "card_longpress_drag" && this.targetCardId !== null) {
      return {
        type: "card_drag_move",
        cardId: this.targetCardId,
        dx: input.x - existing.startX,
        dy: input.y - existing.startY,
        clientX: input.x,
        clientY: input.y,
      };
    }

    if (this.phase === "pinch_release_settle") {
      this.phase = "single_pan";
      this.panMovedBeyondSlop = true;
      const dx = input.x - prevX;
      const dy = input.y - prevY;
      this.panHistory = [
        { x: prevX, y: prevY, timeMs: existing.startTimeMs },
        { x: input.x, y: input.y, timeMs: input.timeMs },
      ];
      this.trimPanHistory(input.timeMs);
      return {
        type: "pan_move",
        dx,
        dy,
        cancelLongPress: false,
        promotedFromCard: false,
      };
    }

    if (this.phase === "single_pan") {
      if (totalDist >= TOUCH_GESTURE_METRICS.tapSlopPx) {
        this.panMovedBeyondSlop = true;
      }
      const dx = input.x - prevX;
      const dy = input.y - prevY;
      this.panHistory.push({ x: input.x, y: input.y, timeMs: input.timeMs });
      this.trimPanHistory(input.timeMs);
      return {
        type: "pan_move",
        dx,
        dy,
        cancelLongPress: false,
        promotedFromCard: false,
      };
    }

    return { type: "noop" };
  }

  pointerUp(input: {
    readonly pointerId: number;
    readonly x: number;
    readonly y: number;
    readonly timeMs: number;
  }): TouchGestureEvent {
    const sample = this.pointers.get(input.pointerId);
    if (!sample) {
      return { type: "noop" };
    }
    this.pointers.delete(input.pointerId);

    if (this.phase === "pinch_zoom") {
      if (this.pointers.size >= 2) {
        return { type: "noop" };
      }
      if (this.pointers.size === 1) {
        // 2 -> 1 finger release: re-anchor remaining finger cleanly with zero velocity
        const remaining = this.pointers.values().next().value;
        if (remaining) {
          this.pointers.set(remaining.id, {
            id: remaining.id,
            x: remaining.x,
            y: remaining.y,
            startX: remaining.x,
            startY: remaining.y,
            startTimeMs: input.timeMs,
          });
        }
        this.panHistory = [];
        this.phase = "pinch_release_settle";
        return { type: "pinch_release_settle" };
      }
      this.resetToIdle();
      return { type: "idle" };
    }

    if (this.phase === "pinch_release_settle") {
      this.resetToIdle();
      return { type: "idle" };
    }

    if (this.phase === "card_pending") {
      const cardId = this.targetCardId;
      this.resetToIdle();
      if (cardId === null) {
        return { type: "idle" };
      }
      const stamp: TouchTapStamp = { cardId, x: input.x, y: input.y, timeMs: input.timeMs };
      const isDoubleTap = isDoubleTapMatch(this.lastTap, stamp);
      this.lastTap = isDoubleTap ? null : stamp;
      return {
        type: "card_tap",
        cardId,
        isDoubleTap,
        x: input.x,
        y: input.y,
        cancelLongPress: true,
      };
    }

    if (this.phase === "card_longpress_lifted") {
      const cardId = this.targetCardId;
      this.resetToIdle();
      this.lastTap = null;
      if (cardId === null) {
        return { type: "idle" };
      }
      return {
        type: "card_longpress_action",
        cardId,
        x: input.x,
        y: input.y,
      };
    }

    if (this.phase === "card_longpress_drag") {
      const cardId = this.targetCardId;
      this.resetToIdle();
      this.lastTap = null;
      if (cardId === null) {
        return { type: "idle" };
      }
      return {
        type: "card_drag_commit",
        cardId,
        dx: input.x - sample.startX,
        dy: input.y - sample.startY,
        clientX: input.x,
        clientY: input.y,
      };
    }

    if (this.phase === "single_pan") {
      const totalDist = Math.hypot(input.x - sample.startX, input.y - sample.startY);
      const wasTap =
        !this.panMovedBeyondSlop &&
        !this.promotedFromCard &&
        totalDist < TOUCH_GESTURE_METRICS.tapSlopPx;
      const history = [...this.panHistory];
      this.resetToIdle();

      if (wasTap) {
        const stamp: TouchTapStamp = { cardId: null, x: input.x, y: input.y, timeMs: input.timeMs };
        const isDoubleTap = isDoubleTapMatch(this.lastTap, stamp);
        this.lastTap = isDoubleTap ? null : stamp;
        return {
          type: "blank_tap",
          x: input.x,
          y: input.y,
          isDoubleTap,
        };
      }

      this.lastTap = null;
      return {
        type: "pan_end",
        history,
      };
    }

    this.resetToIdle();
    return { type: "idle" };
  }

  cancelAll(): TouchGestureEvent {
    const rollbackCardId =
      this.phase === "card_longpress_lifted" || this.phase === "card_longpress_drag"
        ? this.targetCardId
        : null;
    const cancelLongPress = this.phase === "card_pending";
    this.pointers.clear();
    this.resetToIdle();
    this.lastTap = null;
    return {
      type: "cancelled",
      cancelLongPress,
      rollbackCardId,
    };
  }

  private trimPanHistory(nowMs: number): void {
    while (
      this.panHistory.length > 2 &&
      nowMs - (this.panHistory[0]?.timeMs ?? nowMs) > TOUCH_GESTURE_METRICS.panHistoryWindowMs
    ) {
      this.panHistory.shift();
    }
  }

  private resetToIdle(): void {
    this.phase = "idle";
    this.targetCardId = null;
    this.panHistory = [];
    this.panMovedBeyondSlop = false;
    this.promotedFromCard = false;
  }
}
