import type { CameraState, Point2D } from "./camera.js";
import {
  type AnchorPoint,
  type BorderContact,
  type CubicBezier,
  distanceToBezier,
  nearestBorderPoint,
  nearestCircleBorderPoint,
  type RectBox,
  type RoutedEdge,
} from "./edgeRouting.js";
import { clamp, lerp, sanitizeZoom, smoothstep } from "./math.js";

/**
 * Frozen v0.1.1 screen-pixel geometry & timing constants (Designer spec §3, §4, §6).
 */
export const EDGE_CONNECT_METRICS = {
  bandInPx: 4,
  bandOutPx: 8,
  magnetPx: 24,
  lineHitPx: 6,
  xSizePx: 20,
  xHitPx: 14,
  xKeepPx: 18,
  xHideDelayMs: 200,
  dwellMs: 60,
  clickSlopPx: 4,
  drawInMs: 180,
  fadeOutMs: 160,
  undoDurationMs: 3000,
  wheelSuppressMs: 150,
  diveStart: 1.8,
  diveCommit: 2.4,
  diveReturnCap: 1.4,
  diveFocusMarginPx: 40,
  diveIdleReboundMs: 160,
  diveReboundTauSec: 0.08,
  divePostCommitIgnoreMs: 300,
  atlasMinZoom: 0.28,
  atlasMaxZoomStretch: 3.0,
  driftAmpPx: 1.5,
  driftFreezePx: 160,
} as const;

export interface EdgeHotspotMatch {
  readonly cardId: string;
  readonly contact: BorderContact;
}

export interface FindEdgeHotspotOptions {
  /** Current pointer button bitmask (`event.buttons`). Any held button disables hotspots! */
  readonly buttons: number;
  /** Set of card IDs currently containing active text focus / IME composition (disables inner 4px). */
  readonly editingCardIds: ReadonlySet<string>;
  /** True during wheel/pinch cooldown (150ms), open menus, or portal transitions. */
  readonly suppressed?: boolean;
  /** True in workspace far-LOD (zoom < 0.20) when cards collapse into circular dots. */
  readonly farMode?: boolean;
}

/**
 * Screen-pixel zoom-invariant edge hotspot detector (Designer spec §4.1):
 * - Outer band: 8px outside card border (`sd <= 8`)
 * - Inner band: 4px inside card border (`sd >= -4`), disabled (`0px`) while card has text focus
 * - Never activates when any mouse button is held down (guarantees text drag-selection safety)
 * - When two cards are < 16px apart, picks the border closest to the pointer (`min |sd|`).
 */
export function findEdgeHotspot(
  cards: readonly RectBox[],
  px: number,
  py: number,
  options: FindEdgeHotspotOptions,
): EdgeHotspotMatch | null {
  if (options.buttons !== 0 || options.suppressed) {
    return null;
  }

  let best: EdgeHotspotMatch | null = null;
  for (const card of cards) {
    const contact = options.farMode
      ? nearestCircleBorderPoint(
          card.x + card.w / 2,
          card.y + card.h / 2,
          Math.max(4, Math.min(card.w, card.h) / 2),
          px,
          py,
        )
      : nearestBorderPoint(card, px, py);

    const innerBand =
      options.farMode || options.editingCardIds.has(card.id) ? 0 : EDGE_CONNECT_METRICS.bandInPx;

    if (contact.sd >= -innerBand && contact.sd <= EDGE_CONNECT_METRICS.bandOutPx) {
      if (!best || Math.abs(contact.sd) < Math.abs(best.contact.sd)) {
        best = { cardId: card.id, contact };
      }
    }
  }

  return best;
}

export interface MagneticTargetMatch {
  readonly cardId: string;
  readonly contact: BorderContact;
}

/**
 * Finds the nearest valid target card within 24 screen pixels of its border (including inside card).
 * Excludes `sourceCardId`.
 */
export function findMagneticTarget(
  cards: readonly RectBox[],
  px: number,
  py: number,
  sourceCardId: string,
): MagneticTargetMatch | null {
  let best: MagneticTargetMatch | null = null;
  for (const card of cards) {
    if (card.id === sourceCardId) {
      continue;
    }
    const contact = nearestBorderPoint(card, px, py);
    if (contact.sd <= EDGE_CONNECT_METRICS.magnetPx) {
      if (!best || contact.sd < best.contact.sd) {
        best = { cardId: card.id, contact };
      }
    }
  }
  return best;
}

export interface RubberBandResult {
  readonly curve: CubicBezier;
  readonly endPoint: Point2D;
  readonly smoothedSnapEnd: Point2D | null;
}

/**
 * Computes the live rubber-band curve while connecting two cards (Designer spec §4.3).
 * Smoothly eases the snapped tip toward the target border (`lerp` factor 0.45 per frame).
 */
export function buildRubberBandCurve(
  source: Readonly<AnchorPoint>,
  pointerX: number,
  pointerY: number,
  snappedTarget: Readonly<BorderContact> | null,
  prevSmoothedEnd: Readonly<Point2D> | null,
): RubberBandResult {
  if (snappedTarget) {
    const endPoint: Point2D = prevSmoothedEnd
      ? {
          x: lerp(prevSmoothedEnd.x, snappedTarget.x, 0.45),
          y: lerp(prevSmoothedEnd.y, snappedTarget.y, 0.45),
        }
      : { x: snappedTarget.x, y: snappedTarget.y };
    const dist = Math.hypot(endPoint.x - source.x, endPoint.y - source.y);
    const k = clamp(dist * 0.4, 24, 120);
    return {
      curve: [
        source.x,
        source.y,
        source.x + source.nx * k,
        source.y + source.ny * k,
        endPoint.x + snappedTarget.nx * k,
        endPoint.y + snappedTarget.ny * k,
        endPoint.x,
        endPoint.y,
      ],
      endPoint,
      smoothedSnapEnd: endPoint,
    };
  }

  const dx = source.x - pointerX;
  const dy = source.y - pointerY;
  const dist = Math.hypot(dx, dy) || 1;
  const k = clamp(dist * 0.4, 24, 120);
  const backNx = (dx / dist) * 0.5;
  const backNy = (dy / dist) * 0.5;

  return {
    curve: [
      source.x,
      source.y,
      source.x + source.nx * k,
      source.y + source.ny * k,
      pointerX + backNx * k,
      pointerY + backNy * k,
      pointerX,
      pointerY,
    ],
    endPoint: { x: pointerX, y: pointerY },
    smoothedSnapEnd: null,
  };
}

export interface EdgeHoverHit {
  readonly edge: RoutedEdge;
  readonly distancePx: number;
  readonly withinXButton: boolean;
}

/**
 * Hit-tests routed edges within 6px on either side of the curve (or within 18px of the
 * currently visible `×` midpoint button to keep it stable while moving onto `×`).
 */
export function hitTestRoutedEdge(
  edges: readonly RoutedEdge[],
  px: number,
  py: number,
  currentHoveredEdgeId: string | null,
  currentXButtonPos?: readonly [number, number] | null,
): EdgeHoverHit | null {
  let best: EdgeHoverHit | null = null;
  for (const edge of edges) {
    const dist = distanceToBezier(px, py, edge.curve);
    const xPos =
      currentHoveredEdgeId === edge.id && currentXButtonPos ? currentXButtonPos : edge.mid;
    const distToX = Math.hypot(px - xPos[0], py - xPos[1]);
    const keepForX = currentHoveredEdgeId === edge.id && distToX <= EDGE_CONNECT_METRICS.xKeepPx;

    if (dist <= EDGE_CONNECT_METRICS.lineHitPx || keepForX) {
      const score = keepForX ? Math.min(dist, distToX * 0.25) : dist;
      if (!best || score < best.distancePx) {
        best = {
          edge,
          distancePx: score,
          withinXButton: distToX <= EDGE_CONNECT_METRICS.xHitPx,
        };
      }
    }
  }
  return best;
}

/**
 * Quiet breathing float offset for Home Atlas floating document cards (Designer spec §2.3):
 * - ±1.5px vertical sinusoidal drift, period 8–11s, deterministic per-card phase
 * - Freezes cleanly when pointer is within `cardWidth/2 + 160px`, during drag/link/dive, or under reduced-motion
 */
export function computeDocCardDriftY(params: {
  readonly cardId: string;
  readonly cardIndex: number;
  readonly cardCenterX: number;
  readonly cardCenterY: number;
  readonly cardWidthPx: number;
  readonly pointerX: number;
  readonly pointerY: number;
  readonly pointerInside: boolean;
  readonly nowSec: number;
  readonly currentDriftY: number;
  readonly reducedMotion: boolean;
  readonly interactionFrozen: boolean;
}): number {
  if (params.reducedMotion) {
    return 0;
  }
  const nearPointer =
    params.pointerInside &&
    Math.hypot(params.pointerX - params.cardCenterX, params.pointerY - params.cardCenterY) <
      params.cardWidthPx / 2 + EDGE_CONNECT_METRICS.driftFreezePx;

  if (nearPointer || params.interactionFrozen) {
    return params.currentDriftY;
  }

  let hash = 0;
  for (let i = 0; i < params.cardId.length; i += 1) {
    hash = (hash * 31 + params.cardId.charCodeAt(i)) | 0;
  }
  const periodSec = 8 + (Math.abs(params.cardIndex) % 4);
  const phaseRad = (Math.abs(hash) % 628) / 100;
  return (
    Math.sin((params.nowSec * Math.PI * 2) / periodSec + phaseRad) * EDGE_CONNECT_METRICS.driftAmpPx
  );
}

/**
 * Finds the Home Atlas document card under the pinch focal point (inside or within 40px of border).
 */
export function findDiveFocusCard(
  cards: readonly RectBox[],
  px: number,
  py: number,
): string | null {
  let bestId: string | null = null;
  let bestSd = Infinity;
  for (const card of cards) {
    const contact = nearestBorderPoint(card, px, py);
    if (contact.sd <= EDGE_CONNECT_METRICS.diveFocusMarginPx && contact.sd < bestSd) {
      bestSd = contact.sd;
      bestId = card.id;
    }
  }
  return bestId;
}

export interface AtlasZoomResult {
  /** Non-null when zoom reached `>= 2.4` and automatically committed dive into this workspace. */
  readonly committedCardId: string | null;
  /** Stretch progress `q = smoothstep(1.8, 2.4, zoom)` in `[0, 1]`. */
  readonly stretchQ: number;
  readonly targetCardId: string | null;
}

/**
 * Pure Zoom-to-Dive controller for Home Atlas (Designer spec §3.2):
 * - Normal zoom range: `[0.5, 1.8]`
 * - Inside card or within `40px` of its border: stretch zone `1.8 -> 2.4`
 * - Reaching `>= 2.4` commits immediate portal dive into the target workspace
 * - Releasing early (`> 160ms` without pinch input) exponentially rebounds zoom back to `1.8` (τ = 80ms)
 * - Returning from child workspace caps Atlas zoom at `<= 1.4` so user is never immediately re-pulled in
 */
export class ZoomToDiveController {
  private targetCardId: string | null = null;
  private preDiveCamera: CameraState | null = null;
  private lastWheelAtMs = -Infinity;
  private ignorePinchUntilMs = -Infinity;

  getTargetCardId(): string | null {
    return this.targetCardId;
  }

  getPreDiveCamera(): Readonly<CameraState> | null {
    return this.preDiveCamera;
  }

  getStretchQ(atlasZoom: number): number {
    if (!this.targetCardId) {
      return 0;
    }
    return smoothstep(EDGE_CONNECT_METRICS.diveStart, EDGE_CONNECT_METRICS.diveCommit, atlasZoom);
  }

  /**
   * Records pre-dive camera for click-to-enter so returning caps zoom cleanly too.
   */
  recordPreDive(cardId: string, cam: Readonly<CameraState>): void {
    this.targetCardId = cardId;
    if (!this.preDiveCamera) {
      this.preDiveCamera = { ...cam };
    }
  }

  /**
   * Ignores trailing trackpad momentum pinch events until transition finishes + 300ms.
   */
  suppressPinchUntil(untilMs: number): void {
    this.ignorePinchUntilMs = Math.max(this.ignorePinchUntilMs, untilMs);
  }

  /**
   * Returns true while post-dive momentum pinch suppression is active.
   */
  isPinchSuppressed(nowMs: number): boolean {
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    return safeNow < this.ignorePinchUntilMs;
  }

  clear(): void {
    this.targetCardId = null;
    this.preDiveCamera = null;
  }

  /**
   * Applies a pinch-zoom tick on Home Atlas. Mutates `cam` in-place (anchored at cursor).
   */
  applyPinchZoom(
    cam: CameraState,
    clientX: number,
    clientY: number,
    scaleFactor: number,
    cards: readonly RectBox[],
    nowMs: number,
  ): AtlasZoomResult {
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    this.lastWheelAtMs = safeNow;

    if (safeNow < this.ignorePinchUntilMs) {
      return {
        committedCardId: null,
        stretchQ: this.getStretchQ(cam.zoom),
        targetCardId: this.targetCardId,
      };
    }

    const safeScale = Number.isFinite(scaleFactor) && scaleFactor > 0 ? scaleFactor : 1;
    const prevZoom = sanitizeZoom(cam.zoom, 1);
    const focusId = this.targetCardId ?? findDiveFocusCard(cards, clientX, clientY);

    let nextZoom: number;
    if (!focusId) {
      nextZoom = clamp(
        prevZoom * safeScale,
        EDGE_CONNECT_METRICS.atlasMinZoom,
        EDGE_CONNECT_METRICS.diveStart,
      );
      this.targetCardId = null;
      this.preDiveCamera = null;
    } else {
      if (!this.targetCardId && prevZoom * safeScale > EDGE_CONNECT_METRICS.diveStart) {
        this.targetCardId = focusId;
        this.preDiveCamera = {
          ...cam,
          zoom: Math.min(prevZoom, EDGE_CONNECT_METRICS.diveStart),
        };
      }
      nextZoom = clamp(
        prevZoom * safeScale,
        EDGE_CONNECT_METRICS.atlasMinZoom,
        EDGE_CONNECT_METRICS.atlasMaxZoomStretch,
      );
      if (nextZoom <= EDGE_CONNECT_METRICS.diveStart) {
        this.targetCardId = null;
        this.preDiveCamera = null;
      }
    }

    const actualFactor = nextZoom / prevZoom;
    cam.x = clientX - (clientX - cam.x) * actualFactor;
    cam.y = clientY - (clientY - cam.y) * actualFactor;
    cam.zoom = nextZoom;

    const stretchQ = this.getStretchQ(cam.zoom);
    if (this.targetCardId && cam.zoom >= EDGE_CONNECT_METRICS.diveCommit) {
      const committedCardId = this.targetCardId;
      this.suppressPinchUntil(safeNow + EDGE_CONNECT_METRICS.divePostCommitIgnoreMs);
      return {
        committedCardId,
        stretchQ: 1,
        targetCardId: committedCardId,
      };
    }

    return {
      committedCardId: null,
      stretchQ,
      targetCardId: this.targetCardId,
    };
  }

  /**
   * Rebounds Atlas zoom back to `1.8` anchored on the target card center if pinch stopped early.
   */
  stepRebound(
    cam: CameraState,
    targetCardRect: Readonly<RectBox> | null,
    dtSec: number,
    nowMs: number,
  ): boolean {
    if (!this.targetCardId) {
      return false;
    }
    const z = sanitizeZoom(cam.zoom, 1);
    if (z <= EDGE_CONNECT_METRICS.diveStart) {
      this.targetCardId = null;
      this.preDiveCamera = null;
      return false;
    }
    if (z >= EDGE_CONNECT_METRICS.diveCommit) {
      return false;
    }
    if (nowMs - this.lastWheelAtMs <= EDGE_CONNECT_METRICS.diveIdleReboundMs) {
      return false;
    }

    const alpha = 1 - Math.exp(-Math.max(0, dtSec) / EDGE_CONNECT_METRICS.diveReboundTauSec);
    const nextZoom = lerp(z, EDGE_CONNECT_METRICS.diveStart, alpha);
    const fx = targetCardRect ? targetCardRect.x + targetCardRect.w / 2 : cam.x;
    const fy = targetCardRect ? targetCardRect.y + targetCardRect.h / 2 : cam.y;
    const k = nextZoom / z;
    cam.x = fx - (fx - cam.x) * k;
    cam.y = fy - (fy - cam.y) * k;
    cam.zoom = nextZoom;

    if (
      Math.abs(nextZoom - EDGE_CONNECT_METRICS.diveStart) < 0.002 ||
      nextZoom <= EDGE_CONNECT_METRICS.diveStart
    ) {
      const snapK = EDGE_CONNECT_METRICS.diveStart / nextZoom;
      cam.x = fx - (fx - cam.x) * snapK;
      cam.y = fy - (fy - cam.y) * snapK;
      cam.zoom = EDGE_CONNECT_METRICS.diveStart;
      this.targetCardId = null;
      this.preDiveCamera = null;
    }
    return true;
  }

  /**
   * Restores Atlas camera on exit from a child workspace, strictly capping zoom at `<= 1.4`
   * centered on the returning card so the user is never immediately re-pulled into the stretch zone.
   */
  applyReturnCameraCap(cam: CameraState, returningCardRect: Readonly<RectBox> | null): void {
    const targetBaseZoom = this.preDiveCamera ? this.preDiveCamera.zoom : cam.zoom;
    const cappedZoom = Math.min(
      sanitizeZoom(targetBaseZoom, 1),
      EDGE_CONNECT_METRICS.diveReturnCap,
    );
    const currentZoom = sanitizeZoom(cam.zoom, 1);

    if (returningCardRect) {
      const fx = returningCardRect.x + returningCardRect.w / 2;
      const fy = returningCardRect.y + returningCardRect.h / 2;
      const k = cappedZoom / currentZoom;
      cam.x = fx - (fx - cam.x) * k;
      cam.y = fy - (fy - cam.y) * k;
    } else if (this.preDiveCamera) {
      cam.x = this.preDiveCamera.x;
      cam.y = this.preDiveCamera.y;
    }

    cam.zoom = cappedZoom;
    this.targetCardId = null;
    this.preDiveCamera = null;
  }
}
