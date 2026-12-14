import { FONT_SCALE_FACTORS, type FontScaleId } from "@adhd-brainstorm/shared";
import type { CameraState } from "./camera.js";
import { worldToScreen } from "./camera.js";
import {
  type EdgeRoutingCache,
  evalBezier,
  type RectBox,
  type RoutedEdge,
  type RouteEdgeInput,
  routeEdgesBatch,
  type SidePair,
} from "./edgeRouting.js";
import { clamp, lerp, sanitizeZoom, smoothstep } from "./math.js";

export type AtlasInteractionMode = "card" | "dot";

/**
 * Frozen v0.2-M3 Atlas 3-zone zoom LOD & summary interaction metrics
 * (Owner-Locked Reconciliation + Designer spec §1.1, §1.2, §9).
 */
export const ATLAS_LOD_METRICS = {
  /** Relaxed Atlas min zoom (smoothly continues into 1.8..2.4 Zoom-to-Dive). */
  minZoom: 0.28,
  /** Pure dot mode upper bound (`z < 0.60`: 8px ink dot + title). */
  dotMaxZoom: 0.6,
  /** Full card mode lower bound (`z >= 0.85`: full document card with summary). */
  cardMinZoom: 0.85,
  /** Interactive mode hysteresis: card -> dot switches at `z <= 0.64`. */
  hysteresisDown: 0.64,
  /** Interactive mode hysteresis: dot -> card switches at `z >= 0.72`. */
  hysteresisUp: 0.72,
  /** Minimum on-screen title height in CSS pixels at every zoom down to 0.28. */
  minTitleScreenPx: 13,
  /** Base world-unit title font size in card mode at standard font scale (matches `--doc-title-size`). */
  baseTitleWorldPx: 16,
  /** Screen-space diameter of the Atlas dot-mode ink dot. */
  dotDiameterScreenPx: 8,
  /** Local dot center inside the document card coordinate box. */
  dotCenterLocalX: 8,
  dotCenterLocalY: 23,
  /** Horizontal gap between the dot right edge and the title in dot mode (screen pixels). */
  dotTitleGapScreenPx: 8,
  /** Card frame heights (world units). */
  docHeightNoSummary: 66,
  docHeightWithSummary: 112,
  docHeightMorphFloor: 46,
  /** Card frame width bounds (world units). */
  docMinWidth: 180,
  docMaxWidth: 248,
  /** Maximum characters stored in `Workspace.summary`. */
  summaryMaxChars: 120,
  /** Owner-locked Home Atlas single-click delay before portal dive (distinguishes double-click). */
  singleClickDelayMs: 220,
  /** Immediate press scale feedback during the 220ms single-click delay window. */
  pressScaleFeedback: 0.98,
} as const;

export interface AtlasLodVisual {
  readonly zoom: number;
  /** Overall continuous morph progress across `[0.60, 0.85]` in `[0, 1]`. */
  readonly t: number;
  /** First half (`t in [0, 0.5]`): outer card frame emerges (`0` = 8px dot, `1` = full card frame). */
  readonly frameProgress: number;
  /** Second half (`t in [0.5, 1.0]`): summary & meta fade in (`0` = hidden, `1` = opaque). */
  readonly infoProgress: number;
  /** Solid ink dot fill opacity (`1 - frameProgress`). */
  readonly inkFillOpacity: number;
  /** Scaled base title font size in world units (`16 * fontScaleFactor`). */
  readonly baseTitleWorldPx: number;
  /** Title font size in world units (`max(16 * fontScaleFactor, 13 / zoom)`), guaranteeing `>= 13px` on screen. */
  readonly titleFontSizeWorldPx: number;
  /** Dot diameter in world units (`8 / zoom`), guaranteeing `8px` on screen. */
  readonly dotDiameterWorldPx: number;
  /** True when strictly below `0.60` (pure dot mode). */
  readonly isPureDot: boolean;
  /** True when at or above `0.85` (full card mode). */
  readonly isFullCard: boolean;
}

/**
 * Computes scaled base world-unit title font size (`16 * fontScaleFactor`) matching `--doc-title-size`.
 */
export function computeAtlasBaseTitleWorldPx(fontScale: FontScaleId = "standard"): number {
  const s = FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
  return ATLAS_LOD_METRICS.baseTitleWorldPx * s;
}

/**
 * Computes world-unit title font size `max(16 * fontScaleFactor, 13 / safeZoom)` so on-screen title
 * height is NEVER smaller than `13px` at every zoom down to `0.28` and never shrinks abruptly under `large`/`xlarge`.
 */
export function computeAtlasTitleFontSize(
  zoom: number,
  fontScale: FontScaleId = "standard",
): number {
  const safeZoom = sanitizeZoom(zoom, 1);
  return Math.max(
    computeAtlasBaseTitleWorldPx(fontScale),
    ATLAS_LOD_METRICS.minTitleScreenPx / safeZoom,
  );
}

/**
 * Computes continuous visual morph weights across `0.60..0.85`:
 * - Zooming in: frame emerges first (`frameProgress`), then summary & meta fade in (`infoProgress`).
 * - Zooming out: reverses smoothly with zero threshold flicker.
 */
export function computeAtlasLodVisual(
  zoom: number,
  fontScale: FontScaleId = "standard",
): AtlasLodVisual {
  const safeZoom = sanitizeZoom(zoom, 1);
  const t = smoothstep(ATLAS_LOD_METRICS.dotMaxZoom, ATLAS_LOD_METRICS.cardMinZoom, safeZoom);
  const frameProgress = smoothstep(0, 0.5, t);
  const infoProgress = smoothstep(0.5, 1, t);
  const baseTitleWorldPx = computeAtlasBaseTitleWorldPx(fontScale);

  return {
    zoom: safeZoom,
    t,
    frameProgress,
    infoProgress,
    inkFillOpacity: 1 - frameProgress,
    baseTitleWorldPx,
    titleFontSizeWorldPx: Math.max(baseTitleWorldPx, ATLAS_LOD_METRICS.minTitleScreenPx / safeZoom),
    dotDiameterWorldPx: ATLAS_LOD_METRICS.dotDiameterScreenPx / safeZoom,
    isPureDot: safeZoom < ATLAS_LOD_METRICS.dotMaxZoom,
    isFullCard: safeZoom >= ATLAS_LOD_METRICS.cardMinZoom,
  };
}

/**
 * Schmitt-trigger hysteresis for Atlas interactive mode:
 * - `"card"` -> `"dot"` at `zoom <= 0.64`
 * - `"dot"` -> `"card"` at `zoom >= 0.72`
 * - Between `(0.64, 0.72)`: keeps current mode with zero oscillation.
 */
export function stepAtlasInteractionMode(
  currentMode: AtlasInteractionMode,
  zoom: number,
): AtlasInteractionMode {
  const safeZoom = sanitizeZoom(zoom, 1);
  if (currentMode === "card" && safeZoom <= ATLAS_LOD_METRICS.hysteresisDown) {
    return "dot";
  }
  if (currentMode === "dot" && safeZoom >= ATLAS_LOD_METRICS.hysteresisUp) {
    return "card";
  }
  return currentMode;
}

/**
 * Pure zero-DOM estimate of single-line title width in world pixels (CJK ~1.0em, ASCII ~0.62em).
 * Avoids any `getBoundingClientRect()` or `scrollWidth` reads during RAF / zoom!
 */
export function estimateTitleTextWidthWorldPx(title: string, fontSizePx: number): number {
  const safeFont = Number.isFinite(fontSizePx) && fontSizePx > 0 ? fontSizePx : 15;
  let units = 0;
  for (const ch of title) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x20) {
      units += 0.35;
    } else if (code < 0x7f) {
      units += 0.62;
    } else {
      units += 1.02;
    }
  }
  return Math.max(safeFont * 1.5, units * safeFont);
}

export interface AtlasCardMorphInput {
  readonly id: string;
  readonly title: string;
  readonly worldX: number;
  readonly worldY: number;
  readonly baseWidth: number;
  readonly baseHeight: number;
  readonly camera: Readonly<CameraState>;
  readonly visual?: AtlasLodVisual;
}

export interface AtlasCardMorphLayout {
  readonly id: string;
  readonly frameLocalX: number;
  readonly frameLocalY: number;
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly frameBorderRadius: number;
  readonly inkFillOpacity: number;
  readonly titleLocalX: number;
  readonly titleLocalY: number;
  readonly titleFontSizeWorldPx: number;
  readonly infoOpacity: number;
  /** Screen-space hit/anchor rectangle (full card rect in card mode, dot rect in dot mode). */
  readonly hitRect: RectBox;
  /** Screen-space bounding box of the workspace title label (used as edge obstacle in dot mode). */
  readonly titleObstacleRect: RectBox;
}

/**
 * Computes continuous morph geometry & screen-space hit/obstacle boxes for an Atlas document card
 * without touching DOM layout properties (`0` `getBoundingClientRect()` calls).
 */
export function computeAtlasCardMorph(input: AtlasCardMorphInput): AtlasCardMorphLayout {
  const visual = input.visual ?? computeAtlasLodVisual(input.camera.zoom);
  const z = visual.zoom;
  const u = visual.frameProgress;
  const info = visual.infoProgress;
  const dot = visual.dotDiameterWorldPx;
  const fs = visual.titleFontSizeWorldPx;
  const dcx = ATLAS_LOD_METRICS.dotCenterLocalX;
  const dcy = ATLAS_LOD_METRICS.dotCenterLocalY;

  const frameLocalX = lerp(dcx - dot / 2, 0, u);
  const frameLocalY = lerp(dcy - dot / 2, 0, u);
  const frameWidth = lerp(dot, input.baseWidth, u);
  const frameHeight = lerp(
    dot,
    lerp(ATLAS_LOD_METRICS.docHeightMorphFloor, input.baseHeight, info),
    u,
  );
  const frameBorderRadius = lerp(dot / 2, 10, u);

  const titleLocalX = lerp(dcx + dot / 2 + ATLAS_LOD_METRICS.dotTitleGapScreenPx / z, 16, u);
  const titleLocalY = lerp(dcy, 23, u) - fs * 0.725;

  const frameScreen = worldToScreen(
    input.camera,
    input.worldX + frameLocalX,
    input.worldY + frameLocalY,
  );
  const hitW = frameWidth * z;
  const hitH = frameHeight * z;
  const hitRect: RectBox = {
    id: input.id,
    x: frameScreen.x,
    y: frameScreen.y,
    w: hitW,
    h: hitH,
    r: u > 0.5 ? 10 * z * u : hitW / 2,
  };

  const titleScreen = worldToScreen(
    input.camera,
    input.worldX + titleLocalX,
    input.worldY + titleLocalY,
  );
  const titleWidthScreenPx = estimateTitleTextWidthWorldPx(input.title, fs) * z;
  const titleHeightScreenPx = fs * 1.45 * z;
  const titleObstacleRect: RectBox = {
    id: `label:${input.id}`,
    x: titleScreen.x,
    y: titleScreen.y,
    w: titleWidthScreenPx,
    h: titleHeightScreenPx,
    r: 2,
  };

  return {
    id: input.id,
    frameLocalX,
    frameLocalY,
    frameWidth,
    frameHeight,
    frameBorderRadius,
    inkFillOpacity: visual.inkFillOpacity,
    titleLocalX,
    titleLocalY,
    titleFontSizeWorldPx: fs,
    infoOpacity: info,
    hitRect,
    titleObstacleRect,
  };
}

export interface AtlasDotRoutingCard {
  readonly id: string;
  readonly title: string;
  readonly worldX: number;
  readonly worldY: number;
  readonly baseWidth: number;
  readonly baseHeight: number;
}

export interface RouteAtlasEdgesOptions {
  readonly cards: readonly AtlasDotRoutingCard[];
  readonly edges: readonly RouteEdgeInput[];
  readonly camera: Readonly<CameraState>;
  readonly interactionMode: AtlasInteractionMode;
  readonly previousSides?: ReadonlyMap<string, SidePair>;
  readonly draggingCardId?: string | null;
  readonly preserveSidesHysteresis?: boolean;
  readonly cache?: EdgeRoutingCache;
  readonly fontScale?: FontScaleId;
}

/**
 * Routes Atlas edges using continuous morph rects, and in dot mode (`interactionMode === "dot"`)
 * registers ALL workspace title label bounding boxes as obstacles so routed curves NEVER strike
 * through title text! Strictly driven by hysteresis `interactionMode` (never `frameProgress`).
 */
export function routeAtlasEdgesWithObstacles(options: RouteAtlasEdgesOptions): {
  readonly routed: RoutedEdge[];
  readonly layoutsById: Map<string, AtlasCardMorphLayout>;
  readonly labelObstacles: RectBox[];
} {
  const visual = computeAtlasLodVisual(options.camera.zoom, options.fontScale);
  const layoutsById = new Map<string, AtlasCardMorphLayout>();
  const cardsById = new Map<string, RectBox>();
  const labelObstacles: RectBox[] = [];
  const avoidLabels = options.interactionMode === "dot";

  for (const card of options.cards) {
    const layout = computeAtlasCardMorph({
      id: card.id,
      title: card.title,
      worldX: card.worldX,
      worldY: card.worldY,
      baseWidth: card.baseWidth,
      baseHeight: card.baseHeight,
      camera: options.camera,
      visual,
    });
    layoutsById.set(card.id, layout);
    cardsById.set(card.id, layout.hitRect);
    if (avoidLabels) {
      labelObstacles.push(layout.titleObstacleRect);
    }
  }

  const routed = routeEdgesBatch({
    cardsById,
    edges: options.edges,
    previousSides: options.previousSides,
    draggingCardId: options.draggingCardId,
    preserveSidesHysteresis: options.preserveSidesHysteresis,
    cache: options.cache,
    cornerMarginPx: avoidLabels ? 0 : 8,
    extraObstacles: avoidLabels ? labelObstacles : undefined,
  });

  return { routed, layoutsById, labelObstacles };
}

/**
 * Pure geometry check confirming whether any sampled interior point of a routed Bezier curve
 * intersects a given screen-space obstacle rectangle.
 */
export function curveIntersectsRect(
  curve: RoutedEdge["curve"],
  rect: Readonly<RectBox>,
  samples = 32,
): boolean {
  for (let i = 1; i < samples; i += 1) {
    const [x, y] = evalBezier(curve, i / samples);
    if (x > rect.x && x < rect.x + rect.w && y > rect.y && y < rect.y + rect.h) {
      return true;
    }
  }
  return false;
}

export interface DotLabelCandidate {
  readonly id: string;
  readonly updatedAt: number;
  readonly rect: RectBox;
}

function rectsOverlapWithPad(a: Readonly<RectBox>, b: Readonly<RectBox>, padPx = 2): boolean {
  return (
    a.x < b.x + b.w + padPx &&
    a.x + a.w + padPx > b.x &&
    a.y < b.y + b.h + padPx &&
    a.y + a.h + padPx > b.y
  );
}

/**
 * Greedily selects non-overlapping dot-mode title labels ordered by `updatedAt` descending
 * (tie-broken deterministically by `id`). Always includes `hoveredId` so hovering a dot
 * temporarily reveals its title label even when crowded.
 */
export function computeVisibleDotLabelIds(
  candidates: readonly DotLabelCandidate[],
  hoveredId: string | null = null,
  padPx = 2,
): Set<string> {
  const sorted = [...candidates].sort((a, b) => {
    if (b.updatedAt !== a.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const visible = new Set<string>();
  const acceptedRects: RectBox[] = [];

  for (const item of sorted) {
    const collides = acceptedRects.some((kept) => rectsOverlapWithPad(item.rect, kept, padPx));
    if (!collides) {
      visible.add(item.id);
      acceptedRects.push(item.rect);
    }
  }

  if (hoveredId !== null && candidates.some((c) => c.id === hoveredId)) {
    visible.add(hoveredId);
  }

  return visible;
}

/**
 * Conservative zero-DOM height fallback for an Atlas document card before `ResizeObserver` /
 * post-render layout measurement populates `docCardSizesRef`.
 */
export function estimateDocCardHeight(summary: string): number {
  const trimmed = summary.trim();
  if (trimmed.length === 0) {
    return 64;
  }
  const hasNewline = trimmed.includes("\n");
  if (!hasNewline && trimmed.length <= 18) {
    return 88;
  }
  return 108;
}

export function computeAtlasDocWidthBounds(fontScale: FontScaleId = "standard"): {
  readonly minWidth: number;
  readonly maxWidth: number;
} {
  const s = FONT_SCALE_FACTORS[fontScale] ?? FONT_SCALE_FACTORS.standard;
  return {
    minWidth: ATLAS_LOD_METRICS.docMinWidth * s,
    maxWidth: ATLAS_LOD_METRICS.docMaxWidth * s,
  };
}

export function clampAtlasDocWidth(
  measuredWidth: number,
  fontScale: FontScaleId = "standard",
): number {
  const { minWidth, maxWidth } = computeAtlasDocWidthBounds(fontScale);
  return clamp(measuredWidth, minWidth, maxWidth);
}

/**
 * Clamps `Workspace.summary` safely to `ATLAS_LOD_METRICS.summaryMaxChars` (120 chars)
 * without splitting UTF-16 surrogate pairs.
 */
export function clampWorkspaceSummary(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n").trim();
  const max = ATLAS_LOD_METRICS.summaryMaxChars;
  if (normalized.length <= max) {
    return normalized;
  }
  let end = clamp(max, 0, normalized.length);
  const lastCode = normalized.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return normalized.slice(0, end);
}
