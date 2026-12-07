import { type LodThresholds, MOTION_TOKENS } from "@adhd-brainstorm/shared";
import { clamp, smoothstep } from "./math.js";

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
