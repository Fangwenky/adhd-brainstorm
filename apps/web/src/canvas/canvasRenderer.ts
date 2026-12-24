import {
  type CanvasEdge,
  type CanvasEdgeKind,
  type CanvasNode,
  hasAiAnswer,
  isNoteLikeKind,
  type ResolvedTheme,
  resolveTheme,
  staggeredPhaseDelaySec,
} from "@adhd-brainstorm/shared";
import type { CameraState, Point2D } from "./camera.js";
import { worldToScreen } from "./camera.js";
import { EDGE_CONNECT_METRICS } from "./edgeConnect.js";
import {
  approximateBezierLength,
  type CubicBezier,
  evalBezier,
  type RoutedEdge,
} from "./edgeRouting.js";
import type { LodMetrics, WorkspaceLodState } from "./lod.js";
import { clamp, lerp, smoothstep } from "./math.js";
import type { NodeTreeTier } from "./nodeExpandStateMachine.js";

/** Minimum camera zoom at which non-hovered edge relationship labels remain visible. */
export const EDGE_LABEL_MIN_ZOOM = 0.75;

/** Extra outer clearance margin (px) around an edge label pill for card-overlap auto-hide checks. */
export const EDGE_LABEL_OVERLAP_MARGIN_PX = 4;

/** Edge label pill geometry tokens (Designer spec §4). */
export const EDGE_LABEL_FONT =
  '500 11px Inter, "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif';
export const EDGE_LABEL_FONT_SIZE_PX = 11;
export const EDGE_LABEL_PADDING_X_PX = 6;
export const EDGE_LABEL_PADDING_Y_PX = 2;
export const EDGE_LABEL_RADIUS_PX = 4;
export const EDGE_LABEL_FADE_IN_MS = 120;

/** Cross-link monochrome stroke style (Designer spec §4: solid 1px, 24% ink — NEVER dashed). */
export const CROSS_LINK_LINE_WIDTH_PX = 1;
export const CROSS_LINK_INK_ALPHA = 0.24;

export interface EdgeLabelRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly radius: number;
}

export interface EdgeLabelCardRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ShouldRenderEdgeLabelParams {
  readonly label: string;
  readonly zoom: number;
  readonly labelRect: Readonly<EdgeLabelRect>;
  readonly cardRects: readonly EdgeLabelCardRect[];
  readonly isHoveredOrSelected: boolean;
  /** When supplied, enforces v0.8 rule: parent-child `branch` edges NEVER render text labels. */
  readonly edgeKind?: CanvasEdgeKind;
  readonly minZoom?: number;
  readonly overlapMarginPx?: number;
}

/**
 * v0.8-M2 edge label eligibility rule:
 * - Parent-child tree edges (`branch`) NEVER render text labels (eliminating trunk label clutter).
 * - Only lateral cross-branch association edges (`cross_link`) may render monochrome labels.
 */
export function shouldAllowEdgeLabelForKind(edgeKind: CanvasEdgeKind): boolean {
  return edgeKind === "cross_link";
}

/**
 * Evaluates the exact cubic Bézier midpoint (`t = 0.5`) for horizontal relationship label placement.
 */
export function evaluateCubicBezierMidpoint(curve: CubicBezier): Point2D {
  const [x, y] = evalBezier(curve, 0.5);
  return { x, y };
}

/**
 * Computes the centered rounded-rectangle knockout pill bounding box for an edge label.
 */
export function computeEdgeLabelRect(
  midX: number,
  midY: number,
  textWidth: number,
  options?: {
    readonly paddingX?: number;
    readonly paddingY?: number;
    readonly fontSize?: number;
    readonly radius?: number;
  },
): EdgeLabelRect {
  const paddingX = options?.paddingX ?? EDGE_LABEL_PADDING_X_PX;
  const paddingY = options?.paddingY ?? EDGE_LABEL_PADDING_Y_PX;
  const fontSize = options?.fontSize ?? EDGE_LABEL_FONT_SIZE_PX;
  const radius = options?.radius ?? EDGE_LABEL_RADIUS_PX;
  const safeTextW = Math.max(0, Number.isFinite(textWidth) ? textWidth : 0);
  const w = safeTextW + paddingX * 2;
  const h = Math.ceil(fontSize * 1.25) + paddingY * 2;
  return {
    x: midX - w / 2,
    y: midY - h / 2,
    w,
    h,
    radius,
  };
}

/**
 * Estimates screen width (px) for an edge label when Canvas 2D `measureText` is unavailable.
 * Distinguishes wide CJK/fullwidth glyphs (~11px) from narrow ASCII glyphs (~6.5px).
 */
export function estimateEdgeLabelTextWidth(
  label: string,
  fontSize = EDGE_LABEL_FONT_SIZE_PX,
): number {
  let width = 0;
  for (const ch of label) {
    const cp = ch.codePointAt(0) ?? 0;
    const isWide = cp > 0x7f;
    width += isWide ? fontSize : fontSize * 0.6;
  }
  return width;
}

/**
 * Computes the screen coordinates for the hover/selected `×` disconnect button.
 * When the edge has a non-empty relationship label, offsets the `×` button cleanly outside
 * the top edge of the label pill bounds so it never obscures short labels (e.g. `依赖`, `对比`).
 */
export function computeEdgeDisconnectButtonPos(
  midX: number,
  midY: number,
  rawLabel: string | undefined,
  options?: {
    readonly textWidth?: number;
    readonly buttonRadiusPx?: number;
    readonly gapPx?: number;
  },
): Point2D {
  const label = rawLabel?.trim() ?? "";
  if (label.length === 0) {
    return { x: midX, y: midY };
  }
  const textWidth =
    options?.textWidth !== undefined && Number.isFinite(options.textWidth)
      ? options.textWidth
      : estimateEdgeLabelTextWidth(label);
  const pill = computeEdgeLabelRect(midX, midY, textWidth);
  const buttonRadius = options?.buttonRadiusPx ?? EDGE_CONNECT_METRICS.xSizePx / 2;
  const gap = Math.max(0, options?.gapPx ?? 4);
  return {
    x: midX,
    y: Math.round(pill.y - gap - buttonRadius),
  };
}

/**
 * Pure visibility predicate for edge midpoint relationship labels (Designer spec §4):
 * - Hidden when label is empty.
 * - ALWAYS visible when the edge is hovered or selected (overrides zoom & card-overlap rules).
 * - Otherwise hidden when `zoom < 0.75` OR when the label pill expanded by `4px` overlaps any active card rect.
 */
export function shouldRenderEdgeLabel(params: ShouldRenderEdgeLabelParams): boolean {
  if (params.edgeKind !== undefined && !shouldAllowEdgeLabelForKind(params.edgeKind)) {
    return false;
  }
  if (params.label.trim().length === 0) {
    return false;
  }
  if (params.isHoveredOrSelected) {
    return true;
  }
  const minZoom = params.minZoom ?? EDGE_LABEL_MIN_ZOOM;
  if (!Number.isFinite(params.zoom) || params.zoom < minZoom) {
    return false;
  }
  const margin = Math.max(0, params.overlapMarginPx ?? EDGE_LABEL_OVERLAP_MARGIN_PX);
  const lx1 = params.labelRect.x - margin;
  const ly1 = params.labelRect.y - margin;
  const lx2 = params.labelRect.x + params.labelRect.w + margin;
  const ly2 = params.labelRect.y + params.labelRect.h + margin;

  for (const card of params.cardRects) {
    if (lx1 < card.x + card.w && lx2 > card.x && ly1 < card.y + card.h && ly2 > card.y) {
      return false;
    }
  }
  return true;
}

export interface FadingEdgeGhost {
  readonly curve: CubicBezier;
  readonly startedAtMs: number;
}

export interface RubberBandRenderState {
  readonly curve: CubicBezier;
  readonly endPoint: Point2D;
}

export interface AtlasRenderFrame {
  readonly nowMs: number;
  readonly camera: Readonly<CameraState>;
  readonly routedEdges: readonly RoutedEdge[];
  readonly hoveredEdgeId: string | null;
  readonly selectedEdgeId: string | null;
  /** Stretch-zone dimming factor (`1 - 0.6 * diveQ`). */
  readonly edgeOpacityMultiplier: number;
  readonly bornAtMsByEdgeId: ReadonlyMap<string, number>;
  readonly fadingEdges: readonly FadingEdgeGhost[];
  readonly rubberBand: RubberBandRenderState | null;
  readonly reducedMotion: boolean;
}

export interface WorkspaceNodeGeometry {
  readonly node: CanvasNode;
  /** Collapsed pure-title capsule width (falls back to `node.width`). */
  readonly width?: number;
  readonly height: number;
  readonly tier?: NodeTreeTier;
  readonly renderX?: number;
  readonly renderY?: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly textLength: number;
  readonly streaming: boolean;
  readonly anchorOffsetYByTargetId?: ReadonlyMap<string, number>;
}

export interface WorkspaceRenderFrame {
  readonly nowSec: number;
  readonly nowMs: number;
  readonly camera: Readonly<CameraState>;
  readonly lod: Readonly<LodMetrics>;
  readonly workspaceLod?: WorkspaceLodState;
  readonly nodes: readonly WorkspaceNodeGeometry[];
  readonly edges: readonly CanvasEdge[];
  readonly routedEdges: readonly RoutedEdge[];
  readonly hoveredEdgeId: string | null;
  readonly selectedEdgeId: string | null;
  readonly highlightedEdgeTargetId: string | null;
  readonly highlightedGroupMemberIds?: ReadonlySet<string> | null;
  readonly bornAtMsByEdgeId: ReadonlyMap<string, number>;
  readonly fadingEdges: readonly FadingEdgeGhost[];
  readonly rubberBand: RubberBandRenderState | null;
  readonly reducedMotion: boolean;
}

/**
 * Abstract underlying renderer interface.
 * v0.1.1 renders unified binary routed Bezier edges, rubber-band links, Starfield/Paper
 * backgrounds, and workspace Far-LOD geometric node morphs on Canvas 2D.
 */
export interface CanvasRenderer {
  setTheme(theme: ResolvedTheme): void;
  resize(width: number, height: number, dpr: number): void;
  renderAtlas(frame: AtlasRenderFrame): void;
  renderWorkspace(frame: WorkspaceRenderFrame): void;
  dispose(): void;
}

interface StarParticle {
  readonly xNorm: number;
  readonly yNorm: number;
  readonly radius: number;
  readonly alphaWeight: number;
}

function createDeterministicStars(count: number): StarParticle[] {
  let seed = 11;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const stars: StarParticle[] = [];
  for (let i = 0; i < count; i += 1) {
    stars.push({
      xNorm: rnd(),
      yNorm: rnd(),
      radius: rnd() * 0.9 + 0.3,
      alphaWeight: rnd(),
    });
  }
  return stars;
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
  if (typeof ctx.roundRect === "function") {
    ctx.roundRect(x, y, w, h, radius);
    return;
  }
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function traceCubicBezier(ctx: CanvasRenderingContext2D, c: CubicBezier): void {
  ctx.beginPath();
  ctx.moveTo(c[0], c[1]);
  ctx.bezierCurveTo(c[2], c[3], c[4], c[5], c[6], c[7]);
}

export class Canvas2DRenderer implements CanvasRenderer {
  private ctx: CanvasRenderingContext2D | null;
  private theme: ResolvedTheme;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private readonly stars: StarParticle[];

  constructor(canvas: HTMLCanvasElement, initialTheme: ResolvedTheme = resolveTheme("paper")) {
    this.ctx = canvas.getContext("2d");
    this.theme = initialTheme;
    this.stars = createDeterministicStars(140);
  }

  setTheme(theme: ResolvedTheme): void {
    this.theme = theme;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = width;
    this.height = height;
    this.dpr = Math.min(2, Math.max(1, dpr));
  }

  private drawBackground(ctx: CanvasRenderingContext2D, camera: Readonly<CameraState>): void {
    ctx.fillStyle = this.theme.canvas;
    ctx.fillRect(0, 0, this.width, this.height);

    if (this.theme.background.kind !== "stars") {
      return;
    }

    const parallax = Number(this.theme.background.params?.parallax ?? 0.15);
    const minAlpha = Number(this.theme.background.params?.minAlpha ?? 0.1);
    const maxAlpha = Number(this.theme.background.params?.maxAlpha ?? 0.35);
    const alphaSpan = maxAlpha - minAlpha;

    for (const star of this.stars) {
      const sx =
        (((star.xNorm * this.width + camera.x * parallax) % this.width) + this.width) % this.width;
      const sy =
        (((star.yNorm * this.height + camera.y * parallax) % this.height) + this.height) %
        this.height;
      ctx.fillStyle = this.theme.inkAlpha(minAlpha + star.alphaWeight * alphaSpan);
      ctx.beginPath();
      ctx.arc(sx, sy, star.radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  private drawFadingGhosts(
    ctx: CanvasRenderingContext2D,
    fadingEdges: readonly FadingEdgeGhost[],
    nowMs: number,
    opacityMult: number,
    reducedMotion: boolean,
  ): void {
    if (reducedMotion || fadingEdges.length === 0) {
      return;
    }
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    for (const ghost of fadingEdges) {
      const age = (nowMs - ghost.startedAtMs) / EDGE_CONNECT_METRICS.fadeOutMs;
      if (age >= 1) continue;
      const alpha = (1 - smoothstep(0, 1, age)) * 0.8 * opacityMult;
      traceCubicBezier(ctx, ghost.curve);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = this.theme.inkAlpha(alpha);
      ctx.stroke();
    }
  }

  private drawRubberBand(
    ctx: CanvasRenderingContext2D,
    rubberBand: RubberBandRenderState | null,
  ): void {
    if (!rubberBand) {
      return;
    }
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    traceCubicBezier(ctx, rubberBand.curve);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = this.theme.inkAlpha(0.8);
    ctx.stroke();

    ctx.fillStyle = this.theme.ink1;
    ctx.beginPath();
    ctx.arc(rubberBand.endPoint.x, rubberBand.endPoint.y, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawRoutedEdgeCurve(
    ctx: CanvasRenderingContext2D,
    curve: CubicBezier,
    highlighted: boolean,
    opacityMult: number,
    bornAtMs: number | undefined,
    nowMs: number,
    reducedMotion: boolean,
    edgeKind: CanvasEdgeKind = "branch",
  ): void {
    ctx.lineCap = "round";
    if (!reducedMotion && bornAtMs !== undefined) {
      const age = (nowMs - bornAtMs) / EDGE_CONNECT_METRICS.drawInMs;
      if (age < 1) {
        const len = Math.max(24, approximateBezierLength(curve));
        ctx.setLineDash([len, len]);
        ctx.lineDashOffset = len * (1 - smoothstep(0, 1, clamp(age, 0, 1)));
      } else {
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
      }
    } else {
      ctx.setLineDash([]);
      ctx.lineDashOffset = 0;
    }

    const isCrossLink = edgeKind === "cross_link";
    const baseLineWidth = isCrossLink ? CROSS_LINK_LINE_WIDTH_PX : 1.25;
    const baseAlpha = isCrossLink ? CROSS_LINK_INK_ALPHA : 0.32;

    traceCubicBezier(ctx, curve);
    ctx.lineWidth = highlighted ? 2 : baseLineWidth;
    ctx.strokeStyle = this.theme.inkAlpha((highlighted ? 0.8 : baseAlpha) * opacityMult);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  private drawEdgeRelationshipLabel(
    ctx: CanvasRenderingContext2D,
    curve: CubicBezier,
    rawLabel: string,
    zoom: number,
    cardRects: readonly EdgeLabelCardRect[],
    isHoveredOrSelected: boolean,
    opacityMult: number,
    bornAtMs: number | undefined,
    nowMs: number,
    reducedMotion: boolean,
  ): void {
    const label = rawLabel.trim();
    if (label.length === 0) {
      return;
    }

    let fadeAlpha = 1;
    if (!reducedMotion && bornAtMs !== undefined) {
      const elapsedAfterDraw = nowMs - bornAtMs - EDGE_CONNECT_METRICS.drawInMs;
      if (elapsedAfterDraw <= 0) {
        return;
      }
      fadeAlpha = clamp(elapsedAfterDraw / EDGE_LABEL_FADE_IN_MS, 0, 1);
    }

    const mid = evaluateCubicBezierMidpoint(curve);
    ctx.font = EDGE_LABEL_FONT;
    const measuredWidth =
      typeof ctx.measureText === "function"
        ? ctx.measureText(label).width
        : label.length * EDGE_LABEL_FONT_SIZE_PX;
    const pill = computeEdgeLabelRect(mid.x, mid.y, measuredWidth);

    if (
      !shouldRenderEdgeLabel({
        label,
        zoom,
        labelRect: pill,
        cardRects,
        isHoveredOrSelected,
      })
    ) {
      return;
    }

    const prevAlpha = ctx.globalAlpha;
    const effectiveAlpha = clamp(opacityMult * fadeAlpha, 0, 1);
    if (effectiveAlpha < 1) {
      ctx.globalAlpha = prevAlpha * effectiveAlpha;
    }

    // Surface-canvas rounded knockout pill (no border) so the curve cleanly breaks behind the label.
    ctx.beginPath();
    drawRoundedRectPath(ctx, pill.x, pill.y, pill.w, pill.h, pill.radius);
    ctx.fillStyle = this.theme.canvas;
    ctx.fill();

    // Horizontal monochrome text (never rotated): ink-1 when hovered/selected, ink-2 otherwise.
    ctx.fillStyle = isHoveredOrSelected ? this.theme.ink1 : this.theme.ink2;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, mid.x, mid.y);

    if (effectiveAlpha < 1) {
      ctx.globalAlpha = prevAlpha;
    }
  }

  renderAtlas(frame: AtlasRenderFrame): void {
    const ctx = this.ctx;
    if (!ctx || this.width <= 0 || this.height <= 0) {
      return;
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawBackground(ctx, frame.camera);

    const opacityMult = clamp(frame.edgeOpacityMultiplier, 0, 1);

    // 1. Disconnected edge 160ms fade-out ghosts
    this.drawFadingGhosts(ctx, frame.fadingEdges, frame.nowMs, opacityMult, frame.reducedMotion);

    // 2. Unified binary routed edges (1.25px ink 32%, highlighted 2px ink 80%)
    for (const edge of frame.routedEdges) {
      const highlighted = edge.id === frame.hoveredEdgeId || edge.id === frame.selectedEdgeId;
      this.drawRoutedEdgeCurve(
        ctx,
        edge.curve,
        highlighted,
        opacityMult,
        frame.bornAtMsByEdgeId.get(edge.id),
        frame.nowMs,
        frame.reducedMotion,
      );
    }

    // 3. Live rubber-band connecting curve
    this.drawRubberBand(ctx, frame.rubberBand);
  }

  renderWorkspace(frame: WorkspaceRenderFrame): void {
    const ctx = this.ctx;
    if (!ctx || this.width <= 0 || this.height <= 0) {
      return;
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawBackground(ctx, frame.camera);

    const z = frame.camera.zoom;
    const isFarLod =
      frame.workspaceLod !== undefined ? frame.workspaceLod === "far" : frame.lod.band === "far";
    const u = isFarLod ? 1 : 0;

    interface ScreenRect {
      x: number;
      y: number;
      w: number;
      h: number;
      cx: number;
      cy: number;
      geom: WorkspaceNodeGeometry;
    }

    const rectById = new Map<string, ScreenRect>();
    for (const geom of frame.nodes) {
      const worldX = (geom.renderX ?? geom.node.x) + geom.offsetX * u;
      const worldY = (geom.renderY ?? geom.node.y) + geom.offsetY * u;
      const pos = worldToScreen(frame.camera, worldX, worldY);
      const w = (geom.width ?? geom.node.width) * z;
      const h = geom.height * z;
      rectById.set(geom.node.id, {
        x: pos.x,
        y: pos.y,
        w,
        h,
        cx: pos.x + w / 2,
        cy: pos.y + h / 2,
        geom,
      });
    }

    // 1. Fading disconnected edges
    this.drawFadingGhosts(ctx, frame.fadingEdges, frame.nowMs, 1, frame.reducedMotion);

    const makeUndirectedPairKey = (aId: string, bId: string): string =>
      aId < bId ? `${aId}\u0000${bId}` : `${bId}\u0000${aId}`;
    const edgeById = new Map<string, CanvasEdge>();
    const branchPairKeys = new Set<string>();
    for (const edge of frame.edges) {
      if (edge.deletedAt === null) {
        edgeById.set(edge.id, edge);
        if (edge.kind === "branch") {
          branchPairKeys.add(makeUndirectedPairKey(edge.sourceNodeId, edge.targetNodeId));
        }
      }
    }
    const cardScreenRects: EdgeLabelCardRect[] = Array.from(rectById.values());

    interface PendingLabelDraw {
      readonly curve: CubicBezier;
      readonly label: string;
      readonly isHoveredOrSelected: boolean;
      readonly opacityMult: number;
      readonly bornAtMs: number | undefined;
    }
    const pendingLabels: PendingLabelDraw[] = [];

    // 2. Routed edges: branch (1.25px 32% ink) & cross_link (solid 1px 24% ink, NEVER dashed)
    for (const routed of frame.routedEdges) {
      const a = rectById.get(routed.sourceId);
      const b = rectById.get(routed.targetId);
      if (!a || !b) {
        continue;
      }

      const edgeMeta = edgeById.get(routed.id);
      const edgeKind: CanvasEdgeKind = edgeMeta?.kind ?? "branch";
      const edgeLabel = edgeMeta?.label.trim() ?? "";

      const curve: CubicBezier =
        u > 0.001
          ? [
              lerp(routed.curve[0], a.cx, u),
              lerp(routed.curve[1], a.cy, u),
              lerp(routed.curve[2], lerp(a.cx, b.cx, 0.33), u),
              lerp(routed.curve[3], lerp(a.cy, b.cy, 0.33), u),
              lerp(routed.curve[4], lerp(a.cx, b.cx, 0.67), u),
              lerp(routed.curve[5], lerp(a.cy, b.cy, 0.67), u),
              lerp(routed.curve[6], b.cx, u),
              lerp(routed.curve[7], b.cy, u),
            ]
          : routed.curve;

      const groupMembers = frame.highlightedGroupMemberIds ?? null;
      const inHighlightedGroup = Boolean(
        groupMembers?.has(routed.sourceId) && groupMembers.has(routed.targetId),
      );
      const dimmedByGroupHighlight = groupMembers !== null && !inHighlightedGroup;

      const isHoveredOrSelected =
        routed.id === frame.hoveredEdgeId || routed.id === frame.selectedEdgeId;
      const highlighted =
        inHighlightedGroup ||
        isHoveredOrSelected ||
        (frame.highlightedEdgeTargetId !== null &&
          routed.targetId === frame.highlightedEdgeTargetId);

      const edgeOpacityMult = dimmedByGroupHighlight ? 0.45 : 1;
      const bornAtMs = frame.bornAtMsByEdgeId.get(routed.id);

      this.drawRoutedEdgeCurve(
        ctx,
        curve,
        highlighted,
        edgeOpacityMult,
        bornAtMs,
        frame.nowMs,
        frame.reducedMotion,
        edgeKind,
      );

      const isDirectParentChildPair =
        a.geom.node.parentId === b.geom.node.id ||
        b.geom.node.parentId === a.geom.node.id ||
        branchPairKeys.has(makeUndirectedPairKey(routed.sourceId, routed.targetId));

      if (
        shouldAllowEdgeLabelForKind(edgeKind) &&
        !isDirectParentChildPair &&
        edgeLabel.length > 0
      ) {
        pendingLabels.push({
          curve,
          label: edgeLabel,
          isHoveredOrSelected,
          opacityMult: edgeOpacityMult,
          bornAtMs,
        });
      }

      // Preserve subtle 2.5px ink origin dot for AI branch edges spawned from a quoted sourceSelection
      if (routed.hasSourceAnchorDot && u < 0.05) {
        ctx.fillStyle = this.theme.inkAlpha((highlighted ? 0.85 : 0.6) * edgeOpacityMult);
        ctx.beginPath();
        ctx.arc(curve[0], curve[1], 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2b. Edge midpoint relationship labels drawn on top of curves with surface.canvas knockout pills
    for (const item of pendingLabels) {
      this.drawEdgeRelationshipLabel(
        ctx,
        item.curve,
        item.label,
        z,
        cardScreenRects,
        item.isHoveredOrSelected,
        item.opacityMult,
        item.bornAtMs,
        frame.nowMs,
        frame.reducedMotion,
      );
    }

    // 3. Live rubber-band connecting curve
    this.drawRubberBand(ctx, frame.rubberBand);

    // 4. Far-LOD minimal monochrome dot-and-line network (v0.8-M2):
    //    - Strictly gated on discrete Far LOD (`workspaceLod === "far"`), NEVER drawing card back-boxes in Mid LOD.
    //    - Root & branch nodes: solid filled dots (`ink-1`)
    //    - Leaf nodes: hollow rings (`surface-canvas` fill + `ink-1` stroke)
    if (isFarLod) {
      const groupMembers = frame.highlightedGroupMemberIds ?? null;
      for (const rect of rectById.values()) {
        const { geom } = rect;
        const dimmedByGroup = groupMembers !== null && !groupMembers.has(geom.node.id);
        const prevAlpha = ctx.globalAlpha;
        if (dimmedByGroup) {
          ctx.globalAlpha = prevAlpha * 0.45;
        }

        const tier: NodeTreeTier = geom.tier ?? (geom.node.isRoot ? "root" : "leaf");
        const isRootTier = tier === "root" || geom.node.isRoot;
        const isSolidDot = isRootTier || tier === "branch";

        const phaseOffset = staggeredPhaseDelaySec(geom.node.id, 2.4);
        const pulse =
          geom.streaming && !frame.reducedMotion
            ? 1 + 0.08 * Math.sin(((frame.nowSec + phaseOffset) * Math.PI * 2) / 2.4)
            : 1;
        const baseRadius = isRootTier ? 5.5 : isSolidDot ? 4.5 : 4;
        const r = baseRadius * pulse;

        const w = lerp(rect.w, 2 * r, u);
        const h = lerp(rect.h, 2 * r, u);
        const cornerRadius = lerp((isRootTier ? 10 : 8) * z, r, u);

        ctx.beginPath();
        drawRoundedRectPath(ctx, rect.cx - w / 2, rect.cy - h / 2, w, h, cornerRadius);

        if (isSolidDot) {
          // Root & branch: solid ink-1 dot in Far LOD
          ctx.fillStyle = u > 0.35 ? this.theme.inkAlpha(u) : this.theme.card;
          ctx.fill();
          if (u <= 0.35) {
            ctx.lineWidth = 1;
            ctx.strokeStyle = this.theme.inkAlpha(0.28);
            ctx.stroke();
          }
        } else {
          // Leaf: crisp hollow ring (canvas background fill + 1.5px ink-1 stroke)
          ctx.fillStyle = u > 0.35 ? this.theme.canvas : this.theme.card;
          ctx.fill();
          ctx.lineWidth = lerp(1, 1.5, u);
          ctx.strokeStyle = this.theme.inkAlpha(lerp(0.24, 0.92, u));
          ctx.stroke();

          // Preserve subtle streaming indicator for AI nodes in Far LOD
          if (
            geom.streaming &&
            isNoteLikeKind(geom.node.kind) &&
            hasAiAnswer(geom.node) &&
            u > 0.2
          ) {
            const breatheWave = !frame.reducedMotion
              ? Math.sin(((frame.nowSec + phaseOffset) * Math.PI * 2) / 2.4)
              : 0;
            ctx.beginPath();
            ctx.arc(rect.cx, rect.cy, Math.max(1.2, r * 0.38), 0, Math.PI * 2);
            ctx.fillStyle = this.theme.inkAlpha(u * (0.68 + 0.32 * breatheWave));
            ctx.fill();
          }
        }

        if (dimmedByGroup) {
          ctx.globalAlpha = prevAlpha;
        }
      }
    }
  }

  dispose(): void {
    // No persistent renderer caches to clean up.
  }
}
