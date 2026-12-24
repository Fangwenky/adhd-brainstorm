import {
  FONT_SCALE_FACTORS,
  type FontScaleId,
  type LodThresholds,
  MOTION_TOKENS,
} from "@adhd-brainstorm/shared";
import { clamp, smoothstep } from "./math.js";

export { FONT_SCALE_FACTORS, type FontScaleId };

/**
 * v0.8-M2 3-level semantic zoom LOD for pure-title nodes:
 * - `"full"` (`z >= 0.70`): complete pure-title capsules (root inverted, branch bold, leaf regular)
 * - `"mid"` (`0.45 <= z < 0.70`): root & branch keep title capsules; leaves simplify to 8px monochrome bars
 * - `"far"` (`z < 0.45`): minimal dot-and-line network (solid dots for root/branch, hollow rings for leaves)
 */
export type WorkspaceLodState = "full" | "mid" | "far";

export const WORKSPACE_LOD_FULL_THRESHOLD = 0.7;
export const WORKSPACE_LOD_FAR_THRESHOLD = 0.45;
export const WORKSPACE_LOD_HYSTERESIS = 0.05;
export const WORKSPACE_EXPAND_MIN_ZOOM = 0.6;

export interface WorkspaceLodThresholds {
  readonly fullDown: number;
  readonly fullUp: number;
  readonly farDown: number;
  readonly farUp: number;
  /** Legacy aliases kept for backwards readability (`fullDown` / `fullUp`). */
  readonly zDown: number;
  readonly zUp: number;
  readonly bodyFontSizePx: number;
}

const BASE_BODY_FONT_SIZE_PX = 16;

/**
 * Computes v0.8-M2 3-level workspace LOD hysteresis thresholds (`0.05` symmetric band
 * centered on `0.70` for Full ↔ Mid and `0.45` for Mid ↔ Far).
 */
export function computeWorkspaceLodThresholds(
  fontScale: FontScaleId = "standard",
): WorkspaceLodThresholds {
  const factor = FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
  const bodyFontSizePx = BASE_BODY_FONT_SIZE_PX * factor;
  const halfHys = WORKSPACE_LOD_HYSTERESIS / 2; // 0.025
  const fullDown = WORKSPACE_LOD_FULL_THRESHOLD - halfHys; // 0.675
  const fullUp = WORKSPACE_LOD_FULL_THRESHOLD + halfHys; // 0.725
  const farDown = WORKSPACE_LOD_FAR_THRESHOLD - halfHys; // 0.425
  const farUp = WORKSPACE_LOD_FAR_THRESHOLD + halfHys; // 0.475
  return {
    fullDown,
    fullUp,
    farDown,
    farUp,
    zDown: fullDown,
    zUp: fullUp,
    bodyFontSizePx,
  };
}

/**
 * Exclusive 3-level Schmitt-trigger hysteresis resolver for workspace pure-title LOD
 * (`"full"` | `"mid"` | `"far"`), enforcing a `0.05` hysteresis band at both `0.70` and `0.45`.
 */
export function resolveNextWorkspaceLod(
  prev: WorkspaceLodState,
  zoom: number,
  fontScale: FontScaleId = "standard",
): WorkspaceLodState {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0.01, zoom) : 1;
  const { fullDown, fullUp, farDown, farUp } = computeWorkspaceLodThresholds(fontScale);

  if (safeZoom < farDown) {
    return "far";
  }
  if (safeZoom > fullUp) {
    return "full";
  }

  if (prev === "full") {
    return safeZoom < fullDown ? "mid" : "full";
  }
  if (prev === "far") {
    return safeZoom > farUp ? "mid" : "far";
  }
  // prev === "mid"
  return "mid";
}

/**
 * Computes mid-LOD scaled title size (retained as utility export; v0.8-M2 removes inverse-scaled giant overlays).
 */
export function computeMidTitleFontSizePx(
  zoom: number,
  fontScale: FontScaleId = "standard",
): number {
  const safeZoom = Number.isFinite(zoom) ? Math.max(0.01, zoom) : 1;
  const factor = FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
  const minPx = 14 * factor;
  return clamp(minPx / safeZoom, minPx, 32);
}

export type LodBand = "near" | "near_mid" | "mid" | "mid_far" | "far";

export interface LodMetrics {
  readonly zoom: number;
  readonly band: LodBand;
  readonly label: string;
  /** Opacity of full pure-title layer (1 at >= 0.725, 0 at <= 0.675). */
  readonly nearOpacity: number;
  /** Opacity of mid leaf-bar layer (1 - nearOpacity). */
  readonly midOpacity: number;
  /** Far transition progress m in [0, 1]: 0 at >= 0.475, 1 at <= 0.425. */
  readonly farProgress: number;
  /** Overall DOM card opacity: fades out cleanly before dots appear. */
  readonly domOpacity: number;
  /** Silhouette-to-dot morph progress u in [0, 1]. */
  readonly morphProgress: number;
  /** Scaled title font size utility value. */
  readonly midTitleFontSizePx: number;
  /** Whether far-view spring physics should be active (strictly in Far LOD). */
  readonly physicsActive: boolean;
  /** Whether DOM cards accept pointer events. */
  readonly domInteractive: boolean;
}

const LOD_LABELS: Readonly<Record<LodBand, string>> = {
  near: "近景 · 标题图谱",
  near_mid: "近景 ↔ 中景",
  mid: "中景 · 主干脉络",
  mid_far: "中景 ↔ 远景",
  far: "远景 · 点线网络",
};

/**
 * Computes continuous 3-layer semantic zoom LOD weights for v0.8-M2 pure-title nodes.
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
    midTitleFontSizePx: clamp(14 / safeZoom, 14, 32),
    physicsActive: farProgress >= 0.999,
    domInteractive: domOpacity >= 0.5,
  };
}

/**
 * Hysteresis rule for mounting/unmounting DOM cards deep inside Far LOD
 * (unmount when z < 0.34 and idle >= 300ms; mount when z > 0.38 while still hidden).
 */
export function computeDomMountHysteresis(
  currentlyMounted: boolean,
  zoom: number,
  idleMs: number,
): boolean {
  if (currentlyMounted) {
    return !(zoom < 0.34 && idleMs >= 300);
  }
  return zoom > 0.38;
}
