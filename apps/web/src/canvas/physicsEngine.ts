import {
  computeTopologicalDepths,
  MOTION_TOKENS,
  type NetworkPhysicsConfig,
  type SpringConfig,
} from "@adhd-brainstorm/shared";
import type { CameraState, Point2D } from "./camera.js";
import { worldToScreen } from "./camera.js";
import { clamp, lerp } from "./math.js";

export type PhysicsSimulationMode = "atlas" | "workspace_far" | "workspace_near_mid";

export interface PhysicsNodeInput {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly width?: number;
  readonly height?: number;
}

export interface PhysicsEdgeInput {
  readonly sourceId: string;
  readonly targetId: string;
  readonly weight: number;
}

export interface PhysicsNodeState {
  readonly id: string;
  /** Anchor (home) position in world coordinates. */
  hx: number;
  hy: number;
  /** Transient simulated position in world coordinates (never pushed into React state at 60fps). */
  px: number;
  py: number;
  vx: number;
  vy: number;
  /** Pointer proximity hover offset in world coordinates. */
  ox: number;
  oy: number;
  /** Effective anchor stiffness (attenuated by topological depth during rotation). */
  ka: number;
  /** Topological depth from rotation root. */
  depth: number;
  radius: number;
  width: number;
  height: number;
  /** Landing bounce displacement & velocity after exiting a workspace. */
  land: number;
  landV: number;
  /** Press anticipation [0..1] before entering workspace. */
  press: number;
  /** Rotation baseline home coordinates. */
  rotBaseX: number;
  rotBaseY: number;
  /** Target position for critically-damped near-view collision avoidance. */
  avoidTargetX: number;
  avoidTargetY: number;
  avoiding: boolean;
}

export interface PointerFieldState {
  readonly x: number;
  readonly y: number;
  readonly velocityPxPerSec: number;
  readonly inside: boolean;
}

export interface AvoidanceRequest {
  readonly candidateId: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const AVOID_GAP_PX = 24;

/**
 * Displacement-coupled spring network physics engine & near-view stability guard (Designer §4.5 & §5).
 *
 * Key invariants:
 * - Exclusively owns transient coordinates (`px, py, vx, vy`); never pushes 60fps coordinates to React.
 * - Uses 120Hz fixed-timestep accumulator (`dt` clamped to <= 50ms) for unconditional stability.
 * - Spring physics runs ONLY in `atlas` and `workspace_far` modes.
 * - In `workspace_near_mid`, spring forces are strictly zero (zero drift/wobble while reading/editing).
 * - Collision avoidance respects frozen card set (selecting/editing/hovering/selected/reading),
 *   defers until 600ms after selection clears, pushes each non-frozen card at most once with
 *   critically damped `avoid` spring (k=210, c=29, ζ=1.00, 0% overshoot).
 */
export class PhysicsEngine {
  private mode: PhysicsSimulationMode;
  private config: NetworkPhysicsConfig;
  private avoidSpring: SpringConfig;
  private landSpring: SpringConfig;
  private nodes = new Map<string, PhysicsNodeState>();
  private edges: PhysicsEdgeInput[] = [];
  private draggedNodeId: string | null = null;
  private accumulatorSec = 0;

  // Rotation state
  private rotating = false;
  private rotationPivotX = 0;
  private rotationPivotY = 0;
  private rotationStartRad = 0;
  private currentRotationRad = 0;
  private rotationRestoreAtMs: number | null = null;

  // Near-view stability guardrails
  private frozenIds = new Set<string>();
  private hasActiveSelection = false;
  private selectionClearedAtMs: number | null = null;
  private pendingAvoidanceQueue: AvoidanceRequest[] = [];
  private lastGrowthAvoidAtMs = -Infinity;

  constructor(mode: PhysicsSimulationMode = "atlas", config?: Partial<NetworkPhysicsConfig>) {
    this.mode = mode;
    this.config = {
      ...MOTION_TOKENS.network,
      ...config,
    };
    this.avoidSpring = { ...MOTION_TOKENS.springs.avoid };
    this.landSpring = { ...MOTION_TOKENS.springs.land };
  }

  getMode(): PhysicsSimulationMode {
    return this.mode;
  }

  setMode(mode: PhysicsSimulationMode): void {
    if (this.mode === mode) {
      return;
    }
    this.mode = mode;
    if (mode === "workspace_near_mid") {
      // Snap transient spring wobble cleanly back to home when entering near/mid view.
      for (const node of this.nodes.values()) {
        if (!node.avoiding) {
          node.px = node.hx;
          node.py = node.hy;
          node.vx = 0;
          node.vy = 0;
          node.ox = 0;
          node.oy = 0;
        }
      }
      this.accumulatorSec = 0;
    }
  }

  getConfig(): Readonly<NetworkPhysicsConfig> {
    return this.config;
  }

  updateConfig(partial: Partial<NetworkPhysicsConfig>): void {
    this.config = { ...this.config, ...partial };
    if (partial.ka !== undefined && !this.rotating) {
      for (const node of this.nodes.values()) {
        node.ka = partial.ka;
      }
    }
  }

  loadGraph(nodes: readonly PhysicsNodeInput[], edges: readonly PhysicsEdgeInput[]): void {
    const nextNodes = new Map<string, PhysicsNodeState>();
    for (const input of nodes) {
      const existing = this.nodes.get(input.id);
      if (existing) {
        existing.hx = input.x;
        existing.hy = input.y;
        existing.radius = input.radius;
        existing.width = input.width ?? existing.width;
        existing.height = input.height ?? existing.height;
        if (this.mode === "workspace_near_mid" && !existing.avoiding) {
          existing.px = input.x;
          existing.py = input.y;
          existing.vx = 0;
          existing.vy = 0;
        }
        nextNodes.set(input.id, existing);
      } else {
        nextNodes.set(input.id, {
          id: input.id,
          hx: input.x,
          hy: input.y,
          px: input.x,
          py: input.y,
          vx: 0,
          vy: 0,
          ox: 0,
          oy: 0,
          ka: this.config.ka,
          depth: 0,
          radius: input.radius,
          width: input.width ?? 0,
          height: input.height ?? 0,
          land: 0,
          landV: 0,
          press: 0,
          rotBaseX: input.x,
          rotBaseY: input.y,
          avoidTargetX: input.x,
          avoidTargetY: input.y,
          avoiding: false,
        });
      }
    }
    this.nodes = nextNodes;
    this.edges = edges.map((e) => ({ ...e }));
  }

  getNode(id: string): PhysicsNodeState | undefined {
    return this.nodes.get(id);
  }

  getAllNodes(): IterableIterator<PhysicsNodeState> {
    return this.nodes.values();
  }

  getRotationRad(): number {
    return this.currentRotationRad;
  }

  // ===== Dragging =====

  beginDrag(nodeId: string): void {
    if (this.nodes.has(nodeId)) {
      this.draggedNodeId = nodeId;
    }
  }

  moveDrag(nodeId: string, worldX: number, worldY: number): void {
    const node = this.nodes.get(nodeId);
    if (!node) {
      return;
    }
    this.draggedNodeId = nodeId;
    node.px = worldX;
    node.py = worldY;
    node.vx = 0;
    node.vy = 0;
    if (this.mode === "workspace_near_mid") {
      node.hx = worldX;
      node.hy = worldY;
    }
  }

  endDrag(commitHome = true): Point2D | null {
    if (!this.draggedNodeId) {
      return null;
    }
    const node = this.nodes.get(this.draggedNodeId);
    this.draggedNodeId = null;
    if (!node) {
      return null;
    }
    if (commitHome) {
      node.hx = node.px;
      node.hy = node.py;
    }
    return { x: node.hx, y: node.hy };
  }

  // ===== Topological-depth lagged rotation =====

  beginRotation(pivotWorldX: number, pivotWorldY: number): string | null {
    if (this.mode === "workspace_near_mid") {
      return null;
    }
    this.rotating = true;
    this.rotationRestoreAtMs = null;
    this.rotationPivotX = pivotWorldX;
    this.rotationPivotY = pivotWorldY;
    this.rotationStartRad = this.currentRotationRad;

    let nearestId: string | null = null;
    let bestDist = Infinity;
    for (const node of this.nodes.values()) {
      const dist = Math.hypot(node.hx - pivotWorldX, node.hy - pivotWorldY);
      if (dist < bestDist) {
        bestDist = dist;
        nearestId = node.id;
      }
      node.rotBaseX = node.hx;
      node.rotBaseY = node.hy;
    }

    if (nearestId !== null) {
      const depths = computeTopologicalDepths(Array.from(this.nodes.keys()), this.edges, nearestId);
      for (const node of this.nodes.values()) {
        const depth = depths.get(node.id) ?? 9;
        node.depth = depth;
        const ratio = Math.max(
          this.config.rotationDepthMinRatio,
          this.config.rotationDepthAttenuation ** depth,
        );
        node.ka = this.config.ka * ratio;
      }
    }

    return nearestId;
  }

  applyRotationDelta(deltaRad: number): void {
    if (!this.rotating) {
      return;
    }
    const cos = Math.cos(deltaRad);
    const sin = Math.sin(deltaRad);
    for (const node of this.nodes.values()) {
      const dx = node.rotBaseX - this.rotationPivotX;
      const dy = node.rotBaseY - this.rotationPivotY;
      node.hx = this.rotationPivotX + dx * cos - dy * sin;
      node.hy = this.rotationPivotY + dx * sin + dy * cos;
    }
    this.currentRotationRad = this.rotationStartRad + deltaRad;
  }

  /**
   * Rotates anchors incrementally by `stepRad` (used for Safari gesturechange or keyboard `[`/`]`).
   */
  rotateStep(pivotWorldX: number, pivotWorldY: number, stepRad: number, nowMs: number): void {
    if (this.mode === "workspace_near_mid") {
      return;
    }
    this.beginRotation(pivotWorldX, pivotWorldY);
    this.applyRotationDelta(stepRad);
    this.endRotation(nowMs);
  }

  endRotation(nowMs: number, snapToleranceDeg = 4): void {
    if (!this.rotating) {
      return;
    }
    this.rotating = false;
    this.rotationRestoreAtMs = nowMs + this.config.rotationSettleDelayMs;

    // Snap to 0/90/180/270 deg if within ±snapToleranceDeg.
    const deg = ((this.currentRotationRad * 180) / Math.PI) % 360;
    const normalizedDeg = (deg + 360) % 360;
    const cardinals = [0, 90, 180, 270, 360];
    for (const cardinal of cardinals) {
      const diff = cardinal - normalizedDeg;
      if (Math.abs(diff) <= snapToleranceDeg) {
        const snapRad = (diff * Math.PI) / 180;
        const cos = Math.cos(snapRad);
        const sin = Math.sin(snapRad);
        for (const node of this.nodes.values()) {
          const dx = node.hx - this.rotationPivotX;
          const dy = node.hy - this.rotationPivotY;
          node.hx = this.rotationPivotX + dx * cos - dy * sin;
          node.hy = this.rotationPivotY + dx * sin + dy * cos;
        }
        this.currentRotationRad = ((cardinal % 360) * Math.PI) / 180;
        break;
      }
    }
  }

  resetRotationToNorth(pivotWorldX: number, pivotWorldY: number, nowMs: number): void {
    if (Math.abs(this.currentRotationRad) < 1e-4) {
      this.currentRotationRad = 0;
      return;
    }
    const delta = -this.currentRotationRad;
    this.beginRotation(pivotWorldX, pivotWorldY);
    this.applyRotationDelta(delta);
    this.currentRotationRad = 0;
    this.rotating = false;
    this.rotationRestoreAtMs = nowMs + this.config.rotationSettleDelayMs;
  }

  triggerLandingBounce(nodeId: string, impulse = 0.12): void {
    const node = this.nodes.get(nodeId);
    if (!node) {
      return;
    }
    node.land = impulse;
    node.landV = 0;
  }

  setNodePress(nodeId: string, press: number): void {
    const node = this.nodes.get(nodeId);
    if (node) {
      node.press = clamp(press, 0, 1);
    }
  }

  // ===== Near-view Stability Guardrails & Collision Avoidance =====

  setFrozenNodes(ids: Iterable<string>): void {
    this.frozenIds = new Set(ids);
  }

  setSelectionActive(active: boolean, nowMs: number): void {
    if (active) {
      this.hasActiveSelection = true;
      this.selectionClearedAtMs = null;
    } else if (this.hasActiveSelection) {
      this.hasActiveSelection = false;
      this.selectionClearedAtMs = nowMs;
    }
  }

  /**
   * Schedules collision avoidance for a newly spawned card.
   * If text selection is active or within the 600ms post-selection cooldown, queues the work.
   */
  requestAvoidance(request: AvoidanceRequest, nowMs: number): boolean {
    if (this.isAvoidanceDeferred(nowMs)) {
      this.pendingAvoidanceQueue.push(request);
      return false;
    }
    this.applyAvoidanceImmediate(request);
    return true;
  }

  /**
   * Batches streaming height growth avoidance (at most once per 500ms, never touching frozen cards).
   */
  requestStreamingGrowthAvoidance(request: AvoidanceRequest, nowMs: number): boolean {
    if (this.isAvoidanceDeferred(nowMs) || nowMs - this.lastGrowthAvoidAtMs < 500) {
      return false;
    }
    this.lastGrowthAvoidAtMs = nowMs;
    this.applyAvoidanceImmediate(request);
    return true;
  }

  isAvoidanceDeferred(nowMs: number): boolean {
    if (this.hasActiveSelection) {
      return true;
    }
    if (
      this.selectionClearedAtMs !== null &&
      nowMs - this.selectionClearedAtMs < this.config.postSelectionSettleMs
    ) {
      return true;
    }
    return false;
  }

  private applyAvoidanceImmediate(request: AvoidanceRequest): void {
    const movedOnce = new Set<string>();
    const rx1 = request.x;
    const ry1 = request.y;
    const rx2 = request.x + request.width;
    const ry2 = request.y + request.height;

    for (const node of this.nodes.values()) {
      if (node.id === request.candidateId) {
        continue;
      }
      if (this.frozenIds.has(node.id) || movedOnce.has(node.id)) {
        continue;
      }
      const nw = node.width > 0 ? node.width : 360;
      const nh = node.height > 0 ? node.height : 200;
      const nx1 = node.hx;
      const ny1 = node.hy;
      const nx2 = nx1 + nw;
      const ny2 = ny1 + nh;

      const overlaps =
        rx1 < nx2 + AVOID_GAP_PX &&
        rx2 + AVOID_GAP_PX > nx1 &&
        ry1 < ny2 + AVOID_GAP_PX &&
        ry2 + AVOID_GAP_PX > ny1;

      if (!overlaps) {
        continue;
      }

      // Single-axis minimal displacement: push either right or down (smallest displacement).
      const pushRight = rx2 + AVOID_GAP_PX - nx1;
      const pushDown = ry2 + AVOID_GAP_PX - ny1;

      if (pushDown <= pushRight) {
        node.avoidTargetX = node.hx;
        node.avoidTargetY = node.hy + Math.max(0, pushDown);
      } else {
        node.avoidTargetX = node.hx + Math.max(0, pushRight);
        node.avoidTargetY = node.hy;
      }
      node.avoiding = true;
      movedOnce.add(node.id);
    }
  }

  // ===== Simulation Step =====

  step(
    dtSec: number,
    options?: {
      nowMs?: number;
      camera?: Readonly<CameraState>;
      pointer?: PointerFieldState;
      reducedMotion?: boolean;
      panning?: boolean;
    },
  ): void {
    const safeDt = clamp(dtSec, 0, this.config.maxDtSec);
    const nowMs = options?.nowMs ?? 0;
    const reducedMotion = options?.reducedMotion ?? false;

    if (this.rotationRestoreAtMs !== null && nowMs >= this.rotationRestoreAtMs) {
      this.rotationRestoreAtMs = null;
      for (const node of this.nodes.values()) {
        node.ka = this.config.ka;
      }
    }

    // Flush queued collision avoidance once post-selection 600ms delay has elapsed.
    if (this.pendingAvoidanceQueue.length > 0 && !this.isAvoidanceDeferred(nowMs)) {
      const batch = this.pendingAvoidanceQueue.splice(0, this.pendingAvoidanceQueue.length);
      for (const req of batch) {
        this.applyAvoidanceImmediate(req);
      }
    }

    if (this.mode === "workspace_near_mid") {
      // STRICT GUARDRAIL: Zero network spring physics in near/mid view.
      // Only critically damped `avoid` springs for non-frozen cards run here.
      this.stepAvoidanceSprings(safeDt, reducedMotion);
      return;
    }

    // Update pointer proximity hover offsets (Atlas / Far LOD only).
    const pointer = options?.pointer;
    const camera = options?.camera;
    const allowHoverPull =
      pointer !== undefined &&
      camera !== undefined &&
      pointer.inside &&
      pointer.velocityPxPerSec < this.config.sweepVelocityThreshold &&
      !reducedMotion &&
      this.draggedNodeId === null &&
      !(options?.panning ?? false);

    const hoverAlpha = 1 - Math.exp(-safeDt / 0.09);
    for (const node of this.nodes.values()) {
      let targetOx = 0;
      let targetOy = 0;
      if (allowHoverPull && pointer && camera) {
        const screenPos = worldToScreen(camera, node.px, node.py);
        const dx = pointer.x - screenPos.x;
        const dy = pointer.y - screenPos.y;
        const dist = Math.hypot(dx, dy);
        if (dist < this.config.hoverRadiusPx && dist > 1) {
          const strength =
            ((1 - dist / this.config.hoverRadiusPx) ** 2 * this.config.hoverMaxPx) / camera.zoom;
          targetOx = (dx / dist) * strength;
          targetOy = (dy / dist) * strength;
        }
      }
      node.ox = lerp(node.ox, targetOx, hoverAlpha);
      node.oy = lerp(node.oy, targetOy, hoverAlpha);
    }

    // 120Hz fixed-timestep accumulator (semi-implicit Euler).
    const h = 1 / this.config.fixedHz;
    this.accumulatorSec += safeDt;

    const forces = new Map<string, { fx: number; fy: number }>();
    while (this.accumulatorSec >= h - 1e-9) {
      this.accumulatorSec -= h;

      for (const node of this.nodes.values()) {
        const fx = -node.ka * (node.px - node.hx - node.ox) - this.config.c * node.vx;
        const fy = -node.ka * (node.py - node.hy - node.oy) - this.config.c * node.vy;
        forces.set(node.id, { fx, fy });
      }

      for (const edge of this.edges) {
        const a = this.nodes.get(edge.sourceId);
        const b = this.nodes.get(edge.targetId);
        if (!a || !b) {
          continue;
        }
        const fa = forces.get(a.id);
        const fb = forces.get(b.id);
        if (!fa || !fb) {
          continue;
        }
        const k = this.config.kl * edge.weight;
        const dx = b.px - b.hx - (a.px - a.hx);
        const dy = b.py - b.hy - (a.py - a.hy);
        fa.fx += k * dx;
        fa.fy += k * dy;
        fb.fx -= k * dx;
        fb.fy -= k * dy;
      }

      for (const node of this.nodes.values()) {
        if (node.id === this.draggedNodeId) {
          continue;
        }
        const f = forces.get(node.id);
        if (!f) {
          continue;
        }
        const mass = 1 + 0.03 * node.radius;
        node.vx += (f.fx / mass) * h;
        node.vy += (f.fy / mass) * h;
        node.px += node.vx * h;
        node.py += node.vy * h;
      }

      // Landing bounce springs (120Hz for accuracy & zero overshoot explosion)
      for (const node of this.nodes.values()) {
        if (Math.abs(node.land) > 1e-4 || Math.abs(node.landV) > 1e-4) {
          const la =
            (-this.landSpring.k * node.land - this.landSpring.c * node.landV) / this.landSpring.m;
          node.landV += la * h;
          node.land += node.landV * h;
        } else {
          node.land = 0;
          node.landV = 0;
        }
      }
    }
  }

  private stepAvoidanceSprings(dtSec: number, reducedMotion: boolean): void {
    const h = 1 / this.config.fixedHz;
    for (const node of this.nodes.values()) {
      if (!node.avoiding) {
        continue;
      }
      if (this.frozenIds.has(node.id)) {
        // Never move a card if it entered the frozen set!
        node.avoiding = false;
        node.vx = 0;
        node.vy = 0;
        node.avoidTargetX = node.px;
        node.avoidTargetY = node.py;
        node.hx = node.px;
        node.hy = node.py;
        continue;
      }
      if (reducedMotion) {
        node.px = node.avoidTargetX;
        node.py = node.avoidTargetY;
        node.hx = node.avoidTargetX;
        node.hy = node.avoidTargetY;
        node.vx = 0;
        node.vy = 0;
        node.avoiding = false;
        continue;
      }

      let remaining = dtSec;
      while (remaining > 1e-7) {
        const stepDt = Math.min(h, remaining);
        const ax =
          (-this.avoidSpring.k * (node.px - node.avoidTargetX) - this.avoidSpring.c * node.vx) /
          this.avoidSpring.m;
        const ay =
          (-this.avoidSpring.k * (node.py - node.avoidTargetY) - this.avoidSpring.c * node.vy) /
          this.avoidSpring.m;
        node.vx += ax * stepDt;
        node.vy += ay * stepDt;
        node.px += node.vx * stepDt;
        node.py += node.vy * stepDt;
        remaining -= stepDt;
      }

      if (
        Math.hypot(node.px - node.avoidTargetX, node.py - node.avoidTargetY) < 0.25 &&
        Math.hypot(node.vx, node.vy) < 0.5
      ) {
        node.px = node.avoidTargetX;
        node.py = node.avoidTargetY;
        node.hx = node.avoidTargetX;
        node.hy = node.avoidTargetY;
        node.vx = 0;
        node.vy = 0;
        node.avoiding = false;
      }
    }
  }
}
