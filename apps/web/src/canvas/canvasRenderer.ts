import {
  type CanvasEdge,
  type CanvasNode,
  edgeCurveSign,
  MOTION_TOKENS,
  type ResolvedTheme,
  resolveTheme,
  staggeredPhaseDelaySec,
} from "@adhd-brainstorm/shared";
import type { CameraState } from "./camera.js";
import { worldToScreen } from "./camera.js";
import type { LodMetrics } from "./lod.js";
import { clamp, lerp, smoothstep } from "./math.js";
import type { PhysicsNodeState, PointerFieldState } from "./physicsEngine.js";

export interface AtlasRenderNode {
  readonly id: string;
  readonly label: string;
  readonly hub: boolean;
  readonly cards: number;
  readonly ageDays: number;
  readonly streaming: boolean;
  readonly physics: Readonly<PhysicsNodeState>;
}

export interface AtlasRenderEdge {
  readonly id: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly weak: boolean;
}

export interface AtlasRenderFrame {
  readonly dtSec: number;
  readonly nowSec: number;
  readonly camera: Readonly<CameraState>;
  readonly pointer: Readonly<PointerFieldState>;
  readonly nodes: readonly AtlasRenderNode[];
  readonly edges: readonly AtlasRenderEdge[];
  readonly hoveredNodeId: string | null;
  readonly hoverDurationSec: number;
  readonly focusedNodeId: string | null;
  readonly transitionProgress: number;
  readonly targetNodeId: string | null;
  readonly diveScale: number;
  readonly reducedMotion: boolean;
  readonly fontUi: string;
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
  readonly camera: Readonly<CameraState>;
  readonly lod: Readonly<LodMetrics>;
  readonly nodes: readonly WorkspaceNodeGeometry[];
  readonly edges: readonly CanvasEdge[];
  readonly highlightedEdgeTargetId: string | null;
  readonly reducedMotion: boolean;
}

/**
 * Abstract underlying renderer interface (Planner §0 & §1.1).
 * v0.1 ships with Canvas2DRenderer; WebGL2 can swap in behind this interface without touching callers.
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

function drawOrganicBezier(
  ctx: CanvasRenderingContext2D,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  sign: 1 | -1,
  curvature: number,
): void {
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const offset = dist * curvature * sign;
  ctx.moveTo(ax, ay);
  ctx.bezierCurveTo(
    ax + dx * 0.3 + nx * offset,
    ay + dy * 0.3 + ny * offset,
    ax + dx * 0.7 + nx * offset,
    ay + dy * 0.7 + ny * offset,
    bx,
    by,
  );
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

export class Canvas2DRenderer implements CanvasRenderer {
  private ctx: CanvasRenderingContext2D | null;
  private theme: ResolvedTheme;
  private width = 0;
  private height = 0;
  private dpr = 1;
  private readonly stars: StarParticle[];
  private readonly nodeDimState = new Map<string, number>();
  private readonly nodeLabelAlpha = new Map<string, number>();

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

  renderAtlas(frame: AtlasRenderFrame): void {
    const ctx = this.ctx;
    if (!ctx || this.width <= 0 || this.height <= 0) {
      return;
    }

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawBackground(ctx, frame.camera);

    const nodeById = new Map<string, AtlasRenderNode>();
    const neighbors = new Map<string, Set<string>>();
    for (const node of frame.nodes) {
      nodeById.set(node.id, node);
      neighbors.set(node.id, new Set());
    }
    // Evict deleted nodes from renderer caches to prevent unbounded memory growth.
    for (const id of this.nodeDimState.keys()) {
      if (!nodeById.has(id)) {
        this.nodeDimState.delete(id);
      }
    }
    for (const id of this.nodeLabelAlpha.keys()) {
      if (!nodeById.has(id)) {
        this.nodeLabelAlpha.delete(id);
      }
    }
    for (const edge of frame.edges) {
      neighbors.get(edge.sourceId)?.add(edge.targetId);
      neighbors.get(edge.targetId)?.add(edge.sourceId);
    }

    const targetNode = frame.targetNodeId ? (nodeById.get(frame.targetNodeId) ?? null) : null;
    const tp = clamp(frame.transitionProgress, 0, 1);
    const diveFactor = 1 + (frame.diveScale - 1) * tp * tp;

    const projectNode = (node: AtlasRenderNode): [number, number] => {
      const base = worldToScreen(frame.camera, node.physics.px, node.physics.py);
      let x = base.x;
      let y = base.y;
      if (tp > 0 && targetNode) {
        const targetScreen = worldToScreen(
          frame.camera,
          targetNode.physics.px,
          targetNode.physics.py,
        );
        x = targetScreen.x + (x - targetScreen.x) * diveFactor;
        y = targetScreen.y + (y - targetScreen.y) * diveFactor;
        if (node.id !== targetNode.id) {
          const dx = x - targetScreen.x;
          const dy = y - targetScreen.y;
          const dist = Math.hypot(dx, dy) || 1;
          x += (dx / dist) * 48 * tp;
          y += (dy / dist) * 48 * tp;
        }
      }
      return [x, y];
    };

    const hoveredNeighbors = frame.hoveredNodeId
      ? (neighbors.get(frame.hoveredNodeId) ?? null)
      : null;
    const dimActive =
      frame.hoveredNodeId !== null && frame.hoverDurationSec > MOTION_TOKENS.network.dimDelaySec;
    const dimAlpha = 1 - Math.exp(-frame.dtSec / 0.12);

    const screenCoords = new Map<string, [number, number]>();
    for (const node of frame.nodes) {
      screenCoords.set(node.id, projectNode(node));
      const targetDim = dimActive
        ? node.id === frame.hoveredNodeId || hoveredNeighbors?.has(node.id)
          ? 1
          : 0.35
        : 1;
      const prevDim = this.nodeDimState.get(node.id) ?? 1;
      this.nodeDimState.set(node.id, lerp(prevDim, targetDim, dimAlpha));
    }

    const fade = 1 - smoothstep(0, 0.6, tp);

    // 1. Organic cubic Bezier edges
    for (const edge of frame.edges) {
      const posA = screenCoords.get(edge.sourceId);
      const posB = screenCoords.get(edge.targetId);
      if (!posA || !posB) {
        continue;
      }
      const isHighlighted =
        frame.hoveredNodeId !== null &&
        (edge.sourceId === frame.hoveredNodeId || edge.targetId === frame.hoveredNodeId);
      const dimA = this.nodeDimState.get(edge.sourceId) ?? 1;
      const dimB = this.nodeDimState.get(edge.targetId) ?? 1;
      const touchesTarget =
        targetNode !== null && (edge.sourceId === targetNode.id || edge.targetId === targetNode.id);

      ctx.beginPath();
      drawOrganicBezier(
        ctx,
        posA[0],
        posA[1],
        posB[0],
        posB[1],
        edgeCurveSign(edge.sourceId, edge.targetId),
        edge.weak ? 0.18 : 0.12,
      );
      ctx.setLineDash(edge.weak ? [2, 4] : []);
      ctx.lineWidth = isHighlighted ? 1.5 : edge.weak ? 1 : 1.25;
      const baseAlpha = isHighlighted ? 0.72 : edge.weak ? 0.16 : 0.32;
      ctx.strokeStyle = this.theme.inkAlpha(
        baseAlpha * Math.min(dimA, dimB) * (touchesTarget ? 1 : fade),
      );
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // 2. Nodes (with glow, canvas-color cutout circle, solid/hollow shape coding)
    for (const node of frame.nodes) {
      const pos = screenCoords.get(node.id);
      if (!pos) {
        continue;
      }
      const [x, y] = pos;
      const freshness = 1 - 0.4 * smoothstep(7, 30, node.ageDays);
      let radius = node.physics.radius * Math.sqrt(frame.camera.zoom) * diveFactor;
      radius *= (1 - 0.08 * node.physics.press) * (1 + node.physics.land);
      if (node.streaming && !frame.reducedMotion) {
        const phaseOffset = staggeredPhaseDelaySec(node.id, 2.4);
        radius *= 1 + 0.06 * Math.sin(((frame.nowSec + phaseOffset) * Math.PI * 2) / 2.4);
      }

      const dim = this.nodeDimState.get(node.id) ?? 1;
      const alpha = freshness * dim * (node.id === targetNode?.id ? 1 : fade);

      if (node.id === frame.hoveredNodeId || node.id === targetNode?.id) {
        const grad = ctx.createRadialGradient(x, y, radius, x, y, radius + 16);
        grad.addColorStop(0, this.theme.inkAlpha(this.theme.glowAlpha));
        grad.addColorStop(1, this.theme.inkAlpha(0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(x, y, radius + 16, 0, Math.PI * 2);
        ctx.fill();
      }

      // Cutout circle so edges never peek through semi-transparent nodes
      ctx.fillStyle = this.theme.canvas;
      ctx.beginPath();
      ctx.arc(x, y, radius + 1.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      if (node.cards < 4) {
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = this.theme.inkAlpha(alpha);
        ctx.stroke();
      } else {
        ctx.fillStyle = this.theme.inkAlpha(alpha);
        ctx.fill();
      }

      // Keyboard focus ring (2px ink-1 offset 2px)
      if (node.id === frame.focusedNodeId) {
        ctx.beginPath();
        ctx.arc(x, y, radius + 4, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = this.theme.ink1;
        ctx.stroke();
      }
    }

    // 3. Always-horizontal labels (hubs permanent at zoom >= 0.6; proximity max 8 non-hub labels)
    interface LabelCandidate {
      node: AtlasRenderNode;
      targetAlpha: number;
      distToPointer: number;
      x: number;
      y: number;
    }

    const candidates: LabelCandidate[] = [];
    const hoverR = MOTION_TOKENS.network.hoverRadiusPx;
    for (const node of frame.nodes) {
      const pos = screenCoords.get(node.id);
      if (!pos) {
        continue;
      }
      const [x, y] = pos;
      const dist = Math.hypot(frame.pointer.x - x, frame.pointer.y - y);
      let targetAlpha = 0;
      if (node.hub && frame.camera.zoom >= 0.6) {
        targetAlpha = 1;
      }
      if (frame.pointer.inside) {
        targetAlpha = Math.max(targetAlpha, smoothstep(hoverR, hoverR * 0.4, dist));
      }
      if (node.id === frame.hoveredNodeId || node.id === frame.focusedNodeId) {
        targetAlpha = 1;
      } else if (
        frame.hoveredNodeId !== null &&
        hoveredNeighbors?.has(node.id) &&
        frame.hoverDurationSec > MOTION_TOKENS.network.dimDelaySec
      ) {
        targetAlpha = Math.max(targetAlpha, 0.85);
      }

      candidates.push({ node, targetAlpha, distToPointer: dist, x, y });
    }

    // Cap simultaneous non-hub proximity labels at 8
    const nonHubs = candidates
      .filter((c) => !c.node.hub)
      .sort((a, b) => a.distToPointer - b.distToPointer);
    for (let i = 8; i < nonHubs.length; i += 1) {
      const extra = nonHubs[i];
      if (extra && extra.node.id !== frame.hoveredNodeId && extra.node.id !== frame.focusedNodeId) {
        extra.targetAlpha = 0;
      }
    }

    const labelSmoothing = 1 - Math.exp(-frame.dtSec / 0.09);
    ctx.textBaseline = "middle";
    for (const item of candidates) {
      const prevAlpha = this.nodeLabelAlpha.get(item.node.id) ?? (item.node.hub ? 1 : 0);
      const nextAlpha = lerp(prevAlpha, item.targetAlpha, labelSmoothing);
      this.nodeLabelAlpha.set(item.node.id, nextAlpha);

      const dim = this.nodeDimState.get(item.node.id) ?? 1;
      const finalAlpha = nextAlpha * dim * (item.node.id === targetNode?.id ? 1 : fade);
      if (finalAlpha < 0.02) {
        continue;
      }

      const r =
        item.node.physics.radius *
        Math.sqrt(frame.camera.zoom) *
        (item.node.id === targetNode?.id ? diveFactor : 1);
      const lx = item.node.hub ? item.x : item.x + r + 8;
      const ly = item.node.hub ? item.y + r + 12 : item.y;

      ctx.font = `${item.node.hub ? "600 13px" : "400 12px"} ${frame.fontUi}`;
      ctx.textAlign = item.node.hub ? "center" : "left";
      ctx.lineJoin = "round";
      ctx.lineWidth = 4;
      ctx.strokeStyle = this.theme.canvas;
      ctx.globalAlpha = finalAlpha;
      ctx.strokeText(item.node.label, lx, ly);
      ctx.fillStyle =
        item.node.hub || item.node.id === frame.hoveredNodeId ? this.theme.ink1 : this.theme.ink3;
      ctx.fillText(item.node.label, lx, ly);

      // Hover second line: branch count & recency (Designer §2.1)
      if (item.node.id === frame.hoveredNodeId && tp < 0.1) {
        const subText = `${Math.max(1, Math.round(item.node.cards))} 卡片 · ${
          item.node.ageDays < 1 ? "今天" : `${Math.round(item.node.ageDays)} 天前`
        }`;
        ctx.font = `400 10px ${frame.fontUi}`;
        ctx.strokeText(subText, lx, ly + 15);
        ctx.fillStyle = this.theme.ink3;
        ctx.fillText(subText, lx, ly + 15);
      }

      ctx.globalAlpha = 1;
    }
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
      // Near-view avoidance & drag pass live renderX/renderY; far-view physics displacement scales by `u`.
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

    // 1. Edges (mind-map horizontal S-curves for branch; dashed Bezier for cross_link)
    for (const edge of frame.edges) {
      if (edge.deletedAt !== null) {
        continue;
      }
      const a = rectById.get(edge.sourceNodeId);
      const b = rectById.get(edge.targetNodeId);
      if (!a || !b) {
        continue;
      }

      if (edge.kind === "branch") {
        const anchorOffset = a.geom.anchorOffsetYByTargetId?.get(edge.targetNodeId);
        const rawStartY = anchorOffset !== undefined ? a.y + anchorOffset * z : a.cy;
        const ax = lerp(a.x + a.w, a.cx, u);
        const ay = lerp(rawStartY, a.cy, u);
        const bx = lerp(b.x, b.cx, u);
        const by = lerp(b.y + Math.min(28 * z, b.h / 2), b.cy, u);
        const dx = bx - ax;

        const highlighted = frame.highlightedEdgeTargetId === edge.targetNodeId;
        ctx.beginPath();
        ctx.setLineDash([]);
        ctx.moveTo(ax, ay);
        ctx.bezierCurveTo(ax + dx * 0.5, ay, bx - dx * 0.5, by, bx, by);
        ctx.lineWidth = highlighted ? 1.5 : 1.25;
        ctx.strokeStyle = this.theme.inkAlpha(highlighted ? 0.72 : 0.32);
        ctx.stroke();

        // Anchor origin dot on parent right edge in near/mid view
        if (b.geom.node.kind === "ai_branch" && b.geom.node.sourceSelection && u < 0.05) {
          ctx.fillStyle = this.theme.inkAlpha(highlighted ? 0.85 : 0.6);
          ctx.beginPath();
          ctx.arc(ax, ay, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      } else {
        // Cross-link dashed organic Bezier
        ctx.beginPath();
        ctx.setLineDash([2, 4]);
        drawOrganicBezier(
          ctx,
          a.cx,
          a.cy,
          b.cx,
          b.cy,
          edgeCurveSign(edge.sourceNodeId, edge.targetNodeId),
          0.18,
        );
        ctx.lineWidth = 1;
        ctx.strokeStyle = this.theme.inkAlpha(0.16 + 0.1 * m);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);

    // 2. Two-step Mid->Far silhouette-to-geometric-node morph (Designer §4.4)
    if (m > 0) {
      for (const rect of rectById.values()) {
        const { geom } = rect;
        const baseRadius = clamp(4 + Math.sqrt(Math.max(16, geom.textLength)) / 2.2, 6, 15);
        const phaseOffset = staggeredPhaseDelaySec(geom.node.id, 2.4);
        const pulse =
          geom.streaming && !frame.reducedMotion
            ? 1 + 0.06 * Math.sin(((frame.nowSec + phaseOffset) * Math.PI * 2) / 2.4)
            : 1;
        const r = baseRadius * pulse;

        const w = lerp(rect.w, 2 * r, u);
        const h = lerp(rect.h, 2 * r, u);

        // Pure B&W shape coding:
        // - ai_branch: 12px card -> solid circle ●
        // - note: 4px card -> hollow circle ○
        // - timeline_task: 12px card -> small solid square ■ (3px radius)
        const radius =
          geom.node.kind === "timeline_task"
            ? lerp(12 * z, 3, u)
            : geom.node.kind === "note"
              ? lerp(4 * z, r, u)
              : lerp(12 * z, r, u);

        ctx.beginPath();
        drawRoundedRectPath(ctx, rect.cx - w / 2, rect.cy - h / 2, w, h, radius);
        ctx.fillStyle = this.theme.card;
        ctx.fill();

        if (geom.node.kind === "note") {
          ctx.lineWidth = lerp(1, 1.5, u);
          ctx.strokeStyle = this.theme.inkAlpha(lerp(0.16, 1, u));
          ctx.stroke();
        } else {
          ctx.lineWidth = 1;
          ctx.strokeStyle = this.theme.inkAlpha(0.16 * (1 - u));
          ctx.stroke();
          ctx.fillStyle = this.theme.inkAlpha(u);
          ctx.fill();
        }
      }
    }
  }

  dispose(): void {
    this.nodeDimState.clear();
    this.nodeLabelAlpha.clear();
  }
}
