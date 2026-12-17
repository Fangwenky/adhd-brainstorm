import {
  type CanvasEdge,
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
import { approximateBezierLength, type CubicBezier, type RoutedEdge } from "./edgeRouting.js";
import type { LodMetrics } from "./lod.js";
import { clamp, lerp, smoothstep } from "./math.js";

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
  readonly height: number;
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

    traceCubicBezier(ctx, curve);
    ctx.lineWidth = highlighted ? 2 : 1.25;
    ctx.strokeStyle = this.theme.inkAlpha((highlighted ? 0.8 : 0.32) * opacityMult);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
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
    const m = frame.lod.farProgress;
    const u = frame.lod.morphProgress;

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
      const w = geom.node.width * z;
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

    // 2. Unified binary routed edges (identical 1.25px 32% ink style for both branch and cross_link)
    for (const routed of frame.routedEdges) {
      const a = rectById.get(routed.sourceId);
      const b = rectById.get(routed.targetId);
      if (!a || !b) {
        continue;
      }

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

      const highlighted =
        inHighlightedGroup ||
        routed.id === frame.hoveredEdgeId ||
        routed.id === frame.selectedEdgeId ||
        (frame.highlightedEdgeTargetId !== null &&
          routed.targetId === frame.highlightedEdgeTargetId);

      const edgeOpacityMult = dimmedByGroupHighlight ? 0.45 : 1;

      this.drawRoutedEdgeCurve(
        ctx,
        curve,
        highlighted,
        edgeOpacityMult,
        frame.bornAtMsByEdgeId.get(routed.id),
        frame.nowMs,
        frame.reducedMotion,
      );

      // Preserve subtle 2.5px ink origin dot for AI branch edges spawned from a quoted sourceSelection
      if (routed.hasSourceAnchorDot && u < 0.05) {
        ctx.fillStyle = this.theme.inkAlpha((highlighted ? 0.85 : 0.6) * edgeOpacityMult);
        ctx.beginPath();
        ctx.arc(curve[0], curve[1], 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 3. Live rubber-band connecting curve
    this.drawRubberBand(ctx, frame.rubberBand);

    // 4. Two-step Mid->Far silhouette-to-geometric-node morph (Designer §4.4, preserved untouched)
    if (m > 0) {
      const groupMembers = frame.highlightedGroupMemberIds ?? null;
      for (const rect of rectById.values()) {
        const { geom } = rect;
        const dimmedByGroup = groupMembers !== null && !groupMembers.has(geom.node.id);
        const prevAlpha = ctx.globalAlpha;
        if (dimmedByGroup) {
          ctx.globalAlpha = prevAlpha * 0.45;
        }
        const baseRadius = clamp(4 + Math.sqrt(Math.max(16, geom.textLength)) / 2.2, 6, 15);
        const phaseOffset = staggeredPhaseDelaySec(geom.node.id, 2.4);
        const pulse =
          geom.streaming && !frame.reducedMotion
            ? 1 + 0.06 * Math.sin(((frame.nowSec + phaseOffset) * Math.PI * 2) / 2.4)
            : 1;
        const r = baseRadius * pulse;

        const w = lerp(rect.w, 2 * r, u);
        const h = lerp(rect.h, 2 * r, u);

        const isNoteLike = isNoteLikeKind(geom.node.kind);
        const nodeHasAi = isNoteLike && hasAiAnswer(geom.node);
        const radius =
          geom.node.kind === "timeline_task"
            ? lerp(12 * z, 3, u)
            : geom.node.kind === "table"
              ? lerp(12 * z, Math.max(1.5, r * 0.2), u)
              : isNoteLike
                ? lerp(4 * z, r, u)
                : lerp(12 * z, r, u);

        ctx.beginPath();
        drawRoundedRectPath(ctx, rect.cx - w / 2, rect.cy - h / 2, w, h, radius);
        ctx.fillStyle = this.theme.card;
        ctx.fill();

        if (isNoteLike) {
          // v0.4 unified Far-LOD glyph: ○ hollow ring for plain note, ◉ hollow ring + 0.38 center dot for AI-answered note
          ctx.lineWidth = lerp(1, 1.5, u);
          ctx.strokeStyle = this.theme.inkAlpha(lerp(0.16, 1, u));
          ctx.stroke();
          if (nodeHasAi && u > 0.08) {
            const breatheWave =
              geom.streaming && !frame.reducedMotion
                ? Math.sin(((frame.nowSec + phaseOffset) * Math.PI * 2) / 2.4)
                : 0;
            const dotScale = geom.streaming && !frame.reducedMotion ? 1 + 0.22 * breatheWave : 1;
            const dotAlpha =
              geom.streaming && !frame.reducedMotion ? u * (0.68 + 0.32 * breatheWave) : u;
            const dotR = Math.max(1.2, r * 0.38 * dotScale);
            ctx.beginPath();
            ctx.arc(rect.cx, rect.cy, dotR, 0, Math.PI * 2);
            ctx.fillStyle = this.theme.inkAlpha(dotAlpha);
            ctx.fill();
          }
        } else if (geom.node.kind === "table") {
          // Far-LOD ⊞ symbol: ONLY stroked square + inner horizontal & vertical cross (Designer §8.2)
          ctx.lineWidth = lerp(1, 1.5, u);
          ctx.strokeStyle = this.theme.inkAlpha(lerp(0.16, 1, u));
          ctx.stroke();
          if (u > 0.15) {
            const halfW = w / 2;
            const halfH = h / 2;
            ctx.beginPath();
            ctx.moveTo(rect.cx - halfW, rect.cy);
            ctx.lineTo(rect.cx + halfW, rect.cy);
            ctx.moveTo(rect.cx, rect.cy - halfH);
            ctx.lineTo(rect.cx, rect.cy + halfH);
            ctx.lineWidth = 1.5;
            ctx.strokeStyle = this.theme.inkAlpha(u);
            ctx.stroke();
          }
        } else {
          ctx.lineWidth = 1;
          ctx.strokeStyle = this.theme.inkAlpha(0.16 * (1 - u));
          ctx.stroke();
          ctx.fillStyle = this.theme.inkAlpha(u);
          ctx.fill();
        }

        // Far-LOD root node outer 1px ink ring (table square uses sqrt(2) clearance for all 4 corners)
        if (geom.node.isRoot && u > 0.2) {
          const haloRadius = geom.node.kind === "table" ? Math.ceil(r * Math.SQRT2) + 4 : r + 4;
          ctx.beginPath();
          ctx.arc(rect.cx, rect.cy, haloRadius, 0, Math.PI * 2);
          ctx.lineWidth = 1;
          ctx.strokeStyle = this.theme.inkAlpha(u);
          ctx.stroke();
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
