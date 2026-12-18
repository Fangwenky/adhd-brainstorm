export type MobileSheetSnap = "half" | "full";
export type MobileSheetReleaseOutcome = MobileSheetSnap | "close";

export interface SheetVelocitySample {
  readonly y: number;
  readonly t: number;
}

export interface SheetReleaseInput {
  readonly startSnap: MobileSheetSnap;
  readonly currentHeightPx: number;
  readonly viewportHeight: number;
  /** Screen-space vertical velocity in px/s (positive = downward, negative = upward). */
  readonly velocityYPxPerSec: number;
  readonly safeAreaTopPx?: number;
}

export const MOBILE_SHEET_METRICS = {
  halfRatio: 0.56,
  fullRatio: 0.92,
  closeBelowRatio: 0.35,
  flingVelocityPxPerSec: 800,
  topSafeGapPx: 8,
  topbarHeightPx: 48,
  minDragHeightPx: 96,
  velocityWindowMs: 120,
  snapTransitionMs: 370,
  drawerCloseDistancePx: 64,
  drawerCloseVelocityPxPerSec: 500,
} as const;

function sanitizeViewportHeight(viewportHeight: number): number {
  return Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 800;
}

function sanitizeSafeAreaTop(safeAreaTopPx = 0): number {
  return Number.isFinite(safeAreaTopPx) && safeAreaTopPx > 0 ? safeAreaTopPx : 0;
}

/**
 * Computes the target pixel height for a given bottom-sheet snap detent (`half` = 56dvh,
 * `full` = min(92dvh, vvh - sat - 8px)).
 */
export function computeSheetSnapHeightPx(
  snap: MobileSheetSnap,
  viewportHeight: number,
  safeAreaTopPx = 0,
): number {
  const vh = sanitizeViewportHeight(viewportHeight);
  const sat = sanitizeSafeAreaTop(safeAreaTopPx);
  const maxFull = Math.max(
    Math.min(vh, 200),
    Math.round(
      Math.min(
        vh * MOBILE_SHEET_METRICS.fullRatio,
        Math.max(120, vh - sat - MOBILE_SHEET_METRICS.topSafeGapPx),
      ),
    ),
  );
  if (snap === "full") {
    return maxFull;
  }
  const half = Math.round(vh * MOBILE_SHEET_METRICS.halfRatio);
  return Math.min(maxFull, Math.max(120, half));
}

/**
 * Clamps live drag height during pointermove so the sheet never collapses below minimum drag floor
 * or exceeds the `full` ceiling above the top safe area.
 */
export function clampSheetDragHeightPx(
  heightPx: number,
  viewportHeight: number,
  safeAreaTopPx = 0,
): number {
  const vh = sanitizeViewportHeight(viewportHeight);
  const maxHeight = computeSheetSnapHeightPx("full", vh, safeAreaTopPx);
  const minHeight = Math.min(MOBILE_SHEET_METRICS.minDragHeightPx, Math.round(vh * 0.2));
  if (!Number.isFinite(heightPx)) {
    return minHeight;
  }
  return Math.max(minHeight, Math.min(maxHeight, Math.round(heightPx)));
}

/**
 * Computes pointer vertical velocity (px/s; positive = downward, negative = upward) from recent
 * pointer samples within the trailing 120ms window.
 */
export function computeSheetVelocityPxPerSec(
  samples: readonly SheetVelocitySample[],
  nowMs?: number,
): number {
  if (samples.length < 2) {
    return 0;
  }
  const last = samples[samples.length - 1];
  if (!last) {
    return 0;
  }
  const referenceTime = nowMs !== undefined && Number.isFinite(nowMs) ? nowMs : last.t;
  const cutoff = referenceTime - MOBILE_SHEET_METRICS.velocityWindowMs;
  let anchor = samples[0] ?? last;
  for (let i = samples.length - 2; i >= 0; i -= 1) {
    const candidate = samples[i];
    if (!candidate) continue;
    anchor = candidate;
    if (candidate.t <= cutoff) {
      break;
    }
  }
  const dtMs = last.t - anchor.t;
  if (dtMs <= 0) {
    return 0;
  }
  return ((last.y - anchor.y) / dtMs) * 1000;
}

/**
 * Resolves final detent on pointer release (Designer §3.2):
 * - Upward fling (`velocityY < -800px/s`): snap to `"full"`.
 * - Downward fling (`velocityY > 800px/s`): step down (`"full" -> "half"`, `"half" -> "close"`).
 * - Otherwise if height < 35dvh: `"close"`.
 * - Otherwise snap to whichever detent (`half` or `full`) is closer.
 */
export function resolveSheetRelease(input: SheetReleaseInput): MobileSheetReleaseOutcome {
  const vh = sanitizeViewportHeight(input.viewportHeight);
  const sat = sanitizeSafeAreaTop(input.safeAreaTopPx);
  const velocity = Number.isFinite(input.velocityYPxPerSec) ? input.velocityYPxPerSec : 0;

  if (velocity < -MOBILE_SHEET_METRICS.flingVelocityPxPerSec) {
    return "full";
  }
  if (velocity > MOBILE_SHEET_METRICS.flingVelocityPxPerSec) {
    return input.startSnap === "full" ? "half" : "close";
  }

  const closeThresholdPx = vh * MOBILE_SHEET_METRICS.closeBelowRatio;
  if (input.currentHeightPx < closeThresholdPx) {
    return "close";
  }

  const halfHeight = computeSheetSnapHeightPx("half", vh, sat);
  const fullHeight = computeSheetSnapHeightPx("full", vh, sat);
  const distToFull = Math.abs(input.currentHeightPx - fullHeight);
  const distToHalf = Math.abs(input.currentHeightPx - halfHeight);
  return distToFull <= distToHalf ? "full" : "half";
}

/**
 * Returns whether bottom-sheet snap transitions should animate (disabled under reduced motion).
 */
export function shouldAnimateSheetSnap(reducedMotion: boolean): boolean {
  return !reducedMotion;
}

/**
 * Computes the screen-space vertical center of the visible canvas strip between the mobile
 * 48px topbar (+ top safe area) and the top edge of a `half`-snapped bottom sheet.
 */
export function computeMobileHalfCardCenterY(
  viewportHeight: number,
  safeAreaTopPx = 0,
  topbarHeightPx: number = MOBILE_SHEET_METRICS.topbarHeightPx,
): number {
  const vh = sanitizeViewportHeight(viewportHeight);
  const sat = sanitizeSafeAreaTop(safeAreaTopPx);
  const stripTop = Math.max(0, topbarHeightPx + sat);
  const halfHeight = computeSheetSnapHeightPx("half", vh, sat);
  const stripBottom = Math.max(stripTop + 40, vh - halfHeight);
  return Math.round((stripTop + stripBottom) / 2);
}

/**
 * Evaluates whether a leftward swipe on the mobile `LeftGroupSidebar` overlay drawer should
 * dismiss it (`dx < -64px` OR leftward velocity `> 500px/s`).
 */
export function shouldDismissLeftDrawerSwipe(deltaXPx: number, velocityXPxPerSec: number): boolean {
  if (Number.isFinite(deltaXPx) && deltaXPx < -MOBILE_SHEET_METRICS.drawerCloseDistancePx) {
    return true;
  }
  if (
    Number.isFinite(velocityXPxPerSec) &&
    velocityXPxPerSec < -MOBILE_SHEET_METRICS.drawerCloseVelocityPxPerSec
  ) {
    return true;
  }
  return false;
}
