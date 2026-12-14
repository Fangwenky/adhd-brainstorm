import {
  FONT_SCALE_FACTORS,
  type FontScaleId,
  type LodThresholds,
  MOTION_TOKENS,
} from "@adhd-brainstorm/shared";
import { clamp, smoothstep } from "./math.js";

export { FONT_SCALE_FACTORS, type FontScaleId };

export type WorkspaceLodState = "full" | "mid";

export interface WorkspaceLodThresholds {
  readonly zDown: number;
  readonly zUp: number;
  readonly bodyFontSizePx: number;
}

const BASE_BODY_FONT_SIZE_PX = 16;
const LOD_MIN_READABLE_PX = 9.5;
const LOD_HYSTERESIS_BAND = 0.06;

/**
 * Computes font-scale-aware workspace LOD hysteresis thresholds (v0.3.2 Spec §1.1):
 * - `bodyFontSizePx = 16 * FONT_SCALE_FACTORS[fontScale]`
 * - `zDown = clamp(9.5 / bodyFontSizePx, 0.45, 0.70)`
 * - `zUp = zDown + 0.06`
 */
export function computeWorkspaceLodThresholds(
  fontScale: FontScaleId = "standard",
): WorkspaceLodThresholds {
  const factor = FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
  const bodyFontSizePx = BASE_BODY_FONT_SIZE_PX * factor;
  const zDown = clamp(LOD_MIN_READABLE_PX / bodyFontSizePx, 0.45, 0.7);
  const zUp = zDown + LOD_HYSTERESIS_BAND;
  return { zDown, zUp, bodyFontSizePx };
}

/**
 * Exclusive Schmitt-trigger hysteresis resolver for workspace card LOD (`"full"` vs `"mid"`).
 * Guarantees that only ONE text layer is active at any zoom level with zero ghosting overlap.
 */
export function resolveNextWorkspaceLod(
  prev: WorkspaceLodState,
  zoom: number,
  fontScale: FontScaleId = "standard",
): WorkspaceLodState {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0.01, zoom) : 1;
  const { zDown, zUp } = computeWorkspaceLodThresholds(fontScale);
  if (safeZoom < zDown) {
    return "mid";
  }
  if (safeZoom > zUp) {
    return "full";
  }
  return prev;
}

/**
 * Computes mid-LOD inverse-scaled title size `clamp(15 * s / zoom, 15 * s, 44)`.
 */
export function computeMidTitleFontSizePx(
  zoom: number,
  fontScale: FontScaleId = "standard",
): number {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0.01, zoom) : 1;
  const factor = FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
  const minPx = 15 * factor;
  return clamp(minPx / safeZoom, minPx, 44);
}

export type LodBand = "near" | "near_mid" | "mid" | "mid_far" | "far";

export interface LodMetrics {
  readonly zoom: number;
  readonly band: LodBand;
  readonly label: string;
  /** Opacity of full near-view card content (1 in near, 0 in mid/far). */
  readonly nearOpacity: number;
  /** Opacity of collapsed mid-view overlay (1 - nearOpacity). */
  readonly midOpacity: number;
  /** Far transition progress m in [0, 1]: 0 at >=0.30, 1 at <=0.20. */
  readonly farProgress: number;
  /** Overall DOM card opacity: fades text out in the FIRST half of mid->far (m in [0, 0.5]). */
  readonly domOpacity: number;
  /** Silhouette-to-node morph progress u in [0, 1]: collapses in the SECOND half (m in [0.5, 1]). */
  readonly morphProgress: number;
  /** Inverse-scaled title font size in world pixels for mid-view readability. */
  readonly midTitleFontSizePx: number;
  /** Whether far-view spring physics should be active (strictly false in near/mid). */
  readonly physicsActive: boolean;
  /** Whether DOM cards accept pointer events. */
  readonly domInteractive: boolean;
}

const LOD_LABELS: Readonly<Record<LodBand, string>> = {
  near: "近景 · 阅读编辑",
  near_mid: "近景 ↔ 中景",
  mid: "中景 · 思绪脉络",
  mid_far: "中景 ↔ 远景",
  far: "远景 · 灵动网络",
};

/**
 * Computes continuous 3-layer semantic zoom LOD weights (Designer spec §4.1).
 *
 * Guarantees:
 * - Zero discontinuous threshold jumps
 * - Two-step mid->far transition: DOM text fades out (m: 0 -> 0.5) BEFORE silhouettes collapse into dots (m: 0.5 -> 1)
 * - Spring physics active ONLY in far LOD (z <= 0.20)
 */
export function computeLodMetrics(
  zoom: number,
  thresholds: LodThresholds = MOTION_TOKENS.lod,
): LodMetrics {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0.01, zoom) : 1;
  const nearOpacity = smoothstep(thresholds.nearMin, thresholds.nearMax, safeZoom);
  const midOpacity = 1 - nearOpacity;
  const farProgress = 1 - smoothstep(thresholds.farMin, thresholds.farMax, safeZoom);
  const domOpacity = 1 - smoothstep(0, 0.5, farProgress);
  const morphProgress = smoothstep(0.5, 1, farProgress);

  let band: LodBand;
  if (safeZoom >= thresholds.nearMax) {
    band = "near";
  } else if (safeZoom >= thresholds.nearMin) {
    band = "near_mid";
  } else if (safeZoom >= thresholds.farMax) {
    band = "mid";
  } else if (safeZoom >= thresholds.farMin) {
    band = "mid_far";
  } else {
    band = "far";
  }

  return {
    zoom: safeZoom,
    band,
    label: LOD_LABELS[band],
    nearOpacity,
    midOpacity,
    farProgress,
    domOpacity,
    morphProgress,
    midTitleFontSizePx: clamp(15 / safeZoom, 15, 44),
    physicsActive: farProgress >= 0.999,
    domInteractive: domOpacity >= 0.5,
  };
}

/**
 * Hysteresis rule for mounting/unmounting DOM cards near the far LOD boundary
 * (unmount when z < 0.16 and idle >= 300ms; mount when z > 0.18 while domOpacity is still 0).
 */
export function computeDomMountHysteresis(
  currentlyMounted: boolean,
  zoom: number,
  idleMs: number,
): boolean {
  if (currentlyMounted) {
    return !(zoom < 0.16 && idleMs >= 300);
  }
  return zoom > 0.18;
}
