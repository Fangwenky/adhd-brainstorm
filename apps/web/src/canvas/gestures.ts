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
      readonly kind: "pan";
      readonly dx: number;
      readonly dy: number;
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

/**
 * Classifies trackpad/mouse wheel input following Figma & tldraw conventions:
 * - Two-finger scroll => canvas pan
 * - Two-finger pinch (ctrlKey) or Cmd/Ctrl + wheel => cursor-anchored zoom
 */
export function classifyWheelGesture(
  input: WheelGestureInput,
  zoomSensitivity = DEFAULT_PINCH_ZOOM_SENSITIVITY,
): WheelGestureAction {
  if (input.ctrlKey || input.metaKey) {
    const normalizedDeltaY = input.deltaMode === 1 ? input.deltaY * 16 : input.deltaY;
    const discrete = input.deltaMode === 1 || Math.abs(normalizedDeltaY) >= 40;
    return {
      kind: "pinch_zoom",
      scaleFactor: Math.exp(-normalizedDeltaY * zoomSensitivity),
      discrete,
    };
  }

  return {
    kind: "pan",
    dx: -input.deltaX,
    dy: -input.deltaY,
  };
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
