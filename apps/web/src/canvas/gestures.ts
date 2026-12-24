import { clamp } from "./math.js";

export interface WheelGestureInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly deltaMode?: number;
}

export type WheelGestureAction =
  | {
      readonly kind: "pinch_zoom";
      readonly scaleFactor: number;
      readonly discrete: boolean;
    }
  | {
      readonly kind: "noop";
    };

export interface PointerGestureInput {
  readonly altKey: boolean;
  readonly hitNodeId: string | null;
}

export type PointerGestureAction =
  | { readonly kind: "rotate_graph" }
  | { readonly kind: "drag_node"; readonly nodeId: string }
  | { readonly kind: "pan_canvas" };

export interface SafariGestureDelta {
  readonly scaleFactor: number;
  readonly rotationDeltaRad: number;
}

export const DEFAULT_PINCH_ZOOM_SENSITIVITY = 0.01;
/** Calibrated so a 100px mouse-wheel notch produces ~10.5% zoom (`exp(0.1) ≈ 1.105`). */
export const DEFAULT_WHEEL_ZOOM_SENSITIVITY = 0.001;
export const WHEEL_DELTA_LINE_PX = 16;
export const WHEEL_DELTA_PAGE_PX = 400;
/** Per-event delta clamps prevent a fast wheel flick from snapping straight to min/max zoom. */
export const MAX_ABS_WHEEL_DELTA_PX = 240;
export const MAX_ABS_PINCH_DELTA_PX = 60;

/**
 * Normalizes `WheelEvent.deltaY` to CSS pixels across `DOM_DELTA_PIXEL`, `DOM_DELTA_LINE`,
 * and `DOM_DELTA_PAGE`.
 */
export function normalizeWheelDeltaY(
  input: Pick<WheelGestureInput, "deltaY" | "deltaMode">,
): number {
  if (!Number.isFinite(input.deltaY)) {
    return 0;
  }
  if (input.deltaMode === 1) {
    return input.deltaY * WHEEL_DELTA_LINE_PX;
  }
  if (input.deltaMode === 2) {
    return input.deltaY * WHEEL_DELTA_PAGE_PX;
  }
  return input.deltaY;
}

/**
 * Classifies trackpad/mouse wheel input (v0.6.1 unified desktop zoom):
 * - ALL canvas wheel events (plain mouse wheel, trackpad scroll, or Ctrl/Meta pinch) smoothly zoom
 *   centered on the mouse cursor position; panning uses canvas drag (left/middle/Space+drag).
 * - Pure horizontal noise / zero vertical delta (`|normalizedDeltaY| < 0.01`) and horizontal-dominant
 *   non-pinch trackpad swipes (`|deltaX| > |normalizedDeltaY| * 1.5`) return `{ kind: "noop" }`.
 */
export function classifyWheelGesture(
  input: WheelGestureInput,
  zoomSensitivity?: number,
): WheelGestureAction {
  const normalizedDeltaY = normalizeWheelDeltaY(input);
  if (Math.abs(normalizedDeltaY) < 0.01) {
    return { kind: "noop" };
  }

  const isPinch = Boolean(input.ctrlKey || input.metaKey);
  const rawDeltaX = Number.isFinite(input.deltaX) ? input.deltaX : 0;
  const normalizedDeltaX =
    input.deltaMode === 1
      ? rawDeltaX * WHEEL_DELTA_LINE_PX
      : input.deltaMode === 2
        ? rawDeltaX * WHEEL_DELTA_PAGE_PX
        : rawDeltaX;
  if (!isPinch && Math.abs(normalizedDeltaX) > Math.abs(normalizedDeltaY) * 1.5) {
    return { kind: "noop" };
  }

  const sensitivity =
    zoomSensitivity ?? (isPinch ? DEFAULT_PINCH_ZOOM_SENSITIVITY : DEFAULT_WHEEL_ZOOM_SENSITIVITY);
  const maxAbsDelta = isPinch ? MAX_ABS_PINCH_DELTA_PX : MAX_ABS_WHEEL_DELTA_PX;
  const clampedDeltaY = clamp(normalizedDeltaY, -maxAbsDelta, maxAbsDelta);
  const discrete =
    input.deltaMode === 1 || input.deltaMode === 2 || Math.abs(normalizedDeltaY) >= 40;

  return {
    kind: "pinch_zoom",
    scaleFactor: Math.exp(-clampedDeltaY * sensitivity),
    discrete,
  };
}

const UI_WHEEL_EXCLUSION_SELECTOR = [
  ".unified-panel",
  ".brainstorm-chat",
  ".left-sidebar",
  ".settings-modal",
  ".settings-scrim",
  ".search-bar",
  ".auth-gate",
  ".popover-menu",
  ".mobile-action-sheet-layer",
  ".drawer",
  ".lab-panel",
  "[data-ui-overlay]",
].join(", ");

const EDITING_WHEEL_EXCLUSION_SELECTOR = [
  ".card.is-editing",
  ".doc-card.is-editing",
  ".cm-editor",
  "textarea",
  "input",
  ".card__scroll",
  ".card__expanded-body",
].join(", ");

const SCROLLABLE_CARD_INNER_SELECTOR =
  ".table-card__scroll, .table-card__scroll-wrap, .md__table-wrap, .md__code-pre, pre";

export interface NativeWheelScrollEventLike {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly shiftKey?: boolean;
}

/**
 * Returns true when a wheel event originates inside a UI panel/modal/overlay, an editing card/input,
 * or a vertically/horizontally scrollable inner card container so native scrolling runs untouched
 * and NEVER zooms the spatial canvas.
 */
export function shouldAllowNativeWheelScroll(
  target: EventTarget | null,
  wheelEvent?: NativeWheelScrollEventLike,
): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  if (target.closest(UI_WHEEL_EXCLUSION_SELECTOR)) {
    return true;
  }
  if (target.closest(EDITING_WHEEL_EXCLUSION_SELECTOR)) {
    return true;
  }

  const wantsHorizontalScroll =
    wheelEvent !== undefined &&
    (Math.abs(Number.isFinite(wheelEvent.deltaX) ? wheelEvent.deltaX : 0) > 0 ||
      (Boolean(wheelEvent.shiftKey) &&
        Math.abs(Number.isFinite(wheelEvent.deltaY) ? wheelEvent.deltaY : 0) > 0));

  const cardEl = target.closest(".card");
  if (cardEl) {
    let cur: Element | null = target;
    while (cur && cur !== cardEl) {
      const canScrollY = cur.scrollHeight > cur.clientHeight + 1;
      const canScrollX = cur.scrollWidth > cur.clientWidth + 1;
      if (canScrollY) {
        if (cur.matches(SCROLLABLE_CARD_INNER_SELECTOR)) {
          return true;
        }
        if (typeof getComputedStyle === "function") {
          const ovY = getComputedStyle(cur).overflowY;
          if (ovY === "auto" || ovY === "scroll") {
            return true;
          }
        }
      }
      if (canScrollX && wantsHorizontalScroll) {
        if (cur.matches(SCROLLABLE_CARD_INNER_SELECTOR)) {
          return true;
        }
        if (typeof getComputedStyle === "function") {
          const ovX = getComputedStyle(cur).overflowX;
          if (ovX === "auto" || ovX === "scroll") {
            return true;
          }
        }
      }
      cur = cur.parentElement;
    }
  }

  return false;
}

/**
 * Classifies pointer-down actions:
 * - Option/Alt + drag => rotate entire graph with topological wave lag
 * - Node hit => drag node
 * - Blank canvas => pan canvas
 */
export function classifyPointerGesture(input: PointerGestureInput): PointerGestureAction {
  if (input.altKey) {
    return { kind: "rotate_graph" };
  }
  if (input.hitNodeId !== null) {
    return { kind: "drag_node", nodeId: input.hitNodeId };
  }
  return { kind: "pan_canvas" };
}

/**
 * Extracts incremental scale and rotation deltas from Safari gesturechange events.
 */
export function classifySafariGesture(
  prevScale: number,
  nextScale: number,
  prevRotationDeg: number,
  nextRotationDeg: number,
): SafariGestureDelta {
  const safePrevScale = prevScale > 0 ? prevScale : 1;
  const safeNextScale = nextScale > 0 ? nextScale : safePrevScale;
  return {
    scaleFactor: safeNextScale / safePrevScale,
    rotationDeltaRad: ((nextRotationDeg - prevRotationDeg) * Math.PI) / 180,
  };
}
