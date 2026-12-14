import {
  computeTopologicalDepths,
  MOTION_TOKENS,
  type NetworkPhysicsConfig,
  type SpringConfig,
} from "@adhd-brainstorm/shared";
import type { CameraState, Point2D } from "./camera.js";
import { worldToScreen } from "./camera.js";
import { clamp, lerp, sanitizeDt, sanitizeZoom } from "./math.js";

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
  /** True unrotated world coordinates (never polluted by child far-LOD rotation). */
  baseX: number;
  baseY: number;
  /** Anchor (home) position in world coordinates (may be rotated in Atlas / far LOD). */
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
  /** Optional transaction key so multi-card spawns share a single movedOnce set. */
  readonly transactionId?: string;
}

export interface SettledNodePosition {
  readonly id: string;
  readonly x: number;
  readonly y: number;
}

const AVOID_GAP_PX = 24;

function finiteOr(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Displacement-coupled spring network physics engine & near-view stability guard (Designer §4.5 & §5).
 *
 * Key invariants:
 * - Exclusively owns transient coordinates (`px, py, vx, vy`); never pushes 60fps coordinates to React.
 * - Uses 120Hz fixed-timestep accumulator (`dt` clamped to <= 50ms) for unconditional stability.
 * - Spring physics runs ONLY in `atlas` and `workspace_far` modes.
 * - In `workspace_near_mid`, spring forces are strictly zero (zero drift/wobble while reading/editing).
 * - Child far-LOD rotation never mutates true unrotated `baseX/baseY` coordinates.
 * - Collision avoidance respects frozen card set (selecting/editing/hovering/selected/reading + 600ms cooldown),
 *   defers until 600ms after selection clears, pushes each non-frozen card at most once per branching
 *   batch with critically damped `avoid` spring (k=210, c=29, ζ=1.00, 0% overshoot), and returns settled
 *   coordinates from `step()` so callers persist them once.
 */
export class PhysicsEngine {
  private mode: PhysicsSimulationMode;
  private config: NetworkPhysicsConfig;
  private avoidSpring: SpringConfig;
  private landSpring: SpringConfig;
  private nodes = new Map<string, PhysicsNodeState>();
  private edges: PhysicsEdgeInput[] = [];
  private draggedNodeId: string | null = null;
  private dragStartState: {
    baseX: number;
    baseY: number;
    hx: number;
    hy: number;
    px: number;
    py: number;
  } | null = null;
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
  private frozenCooldownUntilMs = new Map<string, number>();
  private explicitAvoidanceIds = new Set<string>();
  private hasActiveSelection = false;
  private selectionClearedAtMs: number | null = null;
  private pendingAvoidanceQueue: AvoidanceRequest[] = [];
  private activeTransactionId: string | null = null;
  private activeTransactionMoved = new Set<string>();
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
      // Child far-LOD rotation must never pollute near/mid world coordinates: reset angle & restore baseX/baseY.
      this.rotating = false;
      this.rotationRestoreAtMs = null;
      this.currentRotationRad = 0;
      for (const node of this.nodes.values()) {
        node.hx = node.baseX;
        node.hy = node.baseY;
        node.rotBaseX = node.baseX;
        node.rotBaseY = node.baseY;
        node.ka = this.config.ka;
        if (!node.avoiding) {
          node.px = node.baseX;
          node.py = node.baseY;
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
    const preserveAtlasRotation = this.mode === "atlas" && Math.abs(this.currentRotationRad) > 1e-4;
    const cos = preserveAtlasRotation ? Math.cos(this.currentRotationRad) : 1;
    const sin = preserveAtlasRotation ? Math.sin(this.currentRotationRad) : 0;

    for (const input of nodes) {
      const ix = finiteOr(input.x, 0);
      const iy = finiteOr(input.y, 0);
      const ir = Math.max(1, finiteOr(input.radius, 8));
      const existing = this.nodes.get(input.id);

      if (existing) {
        const baseUnchanged =
          Math.abs(ix - existing.baseX) < 1e-6 && Math.abs(iy - existing.baseY) < 1e-6;
        existing.radius = ir;
        existing.width =
          input.width !== undefined && Number.isFinite(input.width) ? input.width : existing.width;
        existing.height =
          input.height !== undefined && Number.isFinite(input.height)
            ? input.height
            : existing.height;

        if (preserveAtlasRotation && baseUnchanged) {
          // Keep already-rotated macro graph pose intact when adding new topics/links.
        } else {
          existing.baseX = ix;
          existing.baseY = iy;
          if (this.mode === "workspace_far" && Math.abs(this.currentRotationRad) > 1e-4) {
            const dx = ix - this.rotationPivotX;
            const dy = iy - this.rotationPivotY;
            const fc = Math.cos(this.currentRotationRad);
            const fs = Math.sin(this.currentRotationRad);
            existing.hx = this.rotationPivotX + dx * fc - dy * fs;
            existing.hy = this.rotationPivotY + dx * fs + dy * fc;
          } else {
            existing.hx = ix;
            existing.hy = iy;
          }
          if (this.mode === "workspace_near_mid" && !existing.avoiding) {
            existing.px = ix;
            existing.py = iy;
            existing.vx = 0;
            existing.vy = 0;
          }
        }
        nextNodes.set(input.id, existing);
      } else {
        let initialHx = ix;
        let initialHy = iy;
        if (preserveAtlasRotation) {
          const dx = ix - this.rotationPivotX;
          const dy = iy - this.rotationPivotY;
          initialHx = this.rotationPivotX + dx * cos - dy * sin;
          initialHy = this.rotationPivotY + dx * sin + dy * cos;
        }
        nextNodes.set(input.id, {
          id: input.id,
          baseX: ix,
          baseY: iy,
          hx: initialHx,
          hy: initialHy,
          px: initialHx,
          py: initialHy,
          vx: 0,
          vy: 0,
          ox: 0,
          oy: 0,
          ka: this.config.ka,
          depth: 0,
          radius: ir,
          width: input.width !== undefined && Number.isFinite(input.width) ? input.width : 0,
          height: input.height !== undefined && Number.isFinite(input.height) ? input.height : 0,
          land: 0,
          landV: 0,
          press: 0,
          rotBaseX: initialHx,
          rotBaseY: initialHy,
          avoidTargetX: ix,
          avoidTargetY: iy,
          avoiding: false,
        });
      }
    }
    this.nodes = nextNodes;
    for (const id of this.explicitAvoidanceIds) {
      if (!nextNodes.has(id)) {
        this.explicitAvoidanceIds.delete(id);
      }
    }
    this.edges = edges.map((e) => ({
      sourceId: e.sourceId,
      targetId: e.targetId,
      weight: finiteOr(e.weight, 1),
    }));
  }

  updateNodeHeight(nodeId: string, height: number): void {
    const node = this.nodes.get(nodeId);
    if (node && Number.isFinite(height) && height > 0) {
      node.height = height;
    }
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
    const node = this.nodes.get(nodeId);
    if (node) {
      this.explicitAvoidanceIds.delete(nodeId);
      this.draggedNodeId = nodeId;
      this.dragStartState = {
        baseX: node.baseX,
        baseY: node.baseY,
        hx: node.hx,
        hy: node.hy,
        px: node.px,
        py: node.py,
      };
    }
  }

  moveDrag(nodeId: string, worldX: number, worldY: number): void {
    const node = this.nodes.get(nodeId);
    if (!node || !Number.isFinite(worldX) || !Number.isFinite(worldY)) {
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
      node.baseX = worldX;
      node.baseY = worldY;
      node.avoidTargetX = worldX;
      node.avoidTargetY = worldY;
      node.avoiding = false;
      this.explicitAvoidanceIds.delete(nodeId);
    }
  }

  endDrag(commitHome = true): Point2D | null {
    if (!this.draggedNodeId) {
      this.dragStartState = null;
      return null;
    }
    const node = this.nodes.get(this.draggedNodeId);
    const startState = this.dragStartState;
    this.draggedNodeId = null;
    this.dragStartState = null;
    if (!node) {
      return null;
    }
    if (commitHome) {
      node.hx = node.px;
      node.hy = node.py;
      if (this.mode !== "workspace_far") {
        node.baseX = node.px;
        node.baseY = node.py;
      }
    } else if (startState) {
      node.baseX = startState.baseX;
      node.baseY = startState.baseY;
      node.hx = startState.hx;
      node.hy = startState.hy;
      if (this.mode === "workspace_near_mid") {
        node.px = startState.px;
        node.py = startState.py;
        node.vx = 0;
        node.vy = 0;
        node.avoidTargetX = startState.baseX;
        node.avoidTargetY = startState.baseY;
        node.avoiding = false;
      }
    }
    return { x: node.hx, y: node.hy };
  }

  // ===== Topological-depth lagged rotation =====

  beginRotation(pivotWorldX: number, pivotWorldY: number): string | null {
    if (this.mode === "workspace_near_mid") {
      return null;
    }
    const safePivotX = finiteOr(pivotWorldX, 0);
    const safePivotY = finiteOr(pivotWorldY, 0);
    this.rotating = true;
    this.rotationRestoreAtMs = null;
    this.rotationPivotX = safePivotX;
    this.rotationPivotY = safePivotY;
    this.rotationStartRad = this.currentRotationRad;

    let nearestId: string | null = null;
    let bestDist = Infinity;
    for (const node of this.nodes.values()) {
      const dist = Math.hypot(node.hx - safePivotX, node.hy - safePivotY);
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
    if (!this.rotating || !Number.isFinite(deltaRad)) {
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
    if (this.mode === "workspace_near_mid" || !Number.isFinite(stepRad)) {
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
    const safeNow = finiteOr(nowMs, 0);
    const safeTol = finiteOr(snapToleranceDeg, 4);
    this.rotating = false;
    this.rotationRestoreAtMs = safeNow + this.config.rotationSettleDelayMs;

    // Snap to 0/90/180/270 deg if within ±snapToleranceDeg.
    const deg = ((this.currentRotationRad * 180) / Math.PI) % 360;
    const normalizedDeg = (deg + 360) % 360;
    const cardinals = [0, 90, 180, 270, 360];
    for (const cardinal of cardinals) {
      const diff = cardinal - normalizedDeg;
      if (Math.abs(diff) <= safeTol) {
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
    const safeNow = finiteOr(nowMs, 0);
    if (Math.abs(this.currentRotationRad) < 1e-4) {
      this.currentRotationRad = 0;
      return;
    }
    const delta = -this.currentRotationRad;
    this.beginRotation(pivotWorldX, pivotWorldY);
    this.applyRotationDelta(delta);
    this.currentRotationRad = 0;
    this.rotating = false;
    this.rotationRestoreAtMs = safeNow + this.config.rotationSettleDelayMs;
  }

  triggerLandingBounce(nodeId: string, impulse = 0.12): void {
    const node = this.nodes.get(nodeId);
    if (!node || !Number.isFinite(impulse)) {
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

  setFrozenNodes(ids: Iterable<string>, nowMs?: number): void {
    const nextFrozen = new Set(ids);
    if (nowMs !== undefined && Number.isFinite(nowMs)) {
      for (const prevId of this.frozenIds) {
        if (!nextFrozen.has(prevId)) {
          this.frozenCooldownUntilMs.set(prevId, nowMs + this.config.postSelectionSettleMs);
        }
      }
      for (const id of nextFrozen) {
        this.frozenCooldownUntilMs.delete(id);
      }
    }
    this.frozenIds = nextFrozen;
  }

  clearFrozenCooldowns(): void {
    this.frozenCooldownUntilMs.clear();
  }

  isNodeFrozen(id: string, nowMs = 0): boolean {
    if (this.frozenIds.has(id)) {
      return true;
    }
    const until = this.frozenCooldownUntilMs.get(id);
    if (until !== undefined) {
      if (nowMs < until) {
        return true;
      }
      this.frozenCooldownUntilMs.delete(id);
    }
    return false;
  }

  getFrozenNodeIds(): ReadonlySet<string> {
    return this.frozenIds;
  }

  setSelectionActive(active: boolean, nowMs: number): void {
    const safeNow = finiteOr(nowMs, 0);
    if (active) {
      this.hasActiveSelection = true;
      this.selectionClearedAtMs = null;
    } else if (this.hasActiveSelection) {
      this.hasActiveSelection = false;
      this.selectionClearedAtMs = safeNow;
    }
  }

  /**
   * Arms an explicit critically damped avoidance glide for `nodeId` toward `(targetX, targetY)`.
   * Unfreezes the node and guards the glide against passive reading-card re-freezes until settled.
   */
  startAvoidance(nodeId: string, targetX: number, targetY: number): boolean {
    const node = this.nodes.get(nodeId);
    if (!node || !Number.isFinite(targetX) || !Number.isFinite(targetY)) {
      return false;
    }
    if (this.draggedNodeId === nodeId) {
      return false;
    }
    this.frozenIds.delete(nodeId);
    this.frozenCooldownUntilMs.delete(nodeId);
    this.explicitAvoidanceIds.add(nodeId);
    node.avoidTargetX = targetX;
    node.avoidTargetY = targetY;
    node.avoiding = true;
    return true;
  }

  /**
   * Schedules collision avoidance for a single newly spawned card.
   * If text selection is active or within the 600ms post-selection cooldown, queues the work.
   */
  requestAvoidance(request: AvoidanceRequest, nowMs: number): boolean {
    const safeNow = finiteOr(nowMs, 0);
    if (this.isAvoidanceDeferred(safeNow)) {
      this.pendingAvoidanceQueue.push(request);
      return false;
    }
    let movedOnce: Set<string>;
    if (request.transactionId !== undefined) {
      if (this.activeTransactionId !== request.transactionId) {
        this.activeTransactionId = request.transactionId;
        this.activeTransactionMoved = new Set<string>();
      }
      movedOnce = this.activeTransactionMoved;
    } else {
      movedOnce = new Set<string>();
    }
    this.applyAvoidanceImmediate(request, movedOnce, safeNow, false);
    return true;
  }

  /**
   * Schedules collision avoidance for a batch of cards created in a single branching operation.
   * Guarantees each non-frozen card moves at most once across the entire batch.
   */
  requestAvoidanceBatch(requests: readonly AvoidanceRequest[], nowMs: number): boolean {
    if (requests.length === 0) {
      return true;
    }
    const safeNow = finiteOr(nowMs, 0);
    if (this.isAvoidanceDeferred(safeNow)) {
      this.pendingAvoidanceQueue.push(...requests);
      return false;
    }
    const movedOnce = new Set<string>();
    for (const req of requests) {
      this.applyAvoidanceImmediate(req, movedOnce, safeNow, false);
    }
    return true;
  }

  /**
   * Batches streaming height growth avoidance (at most once per 500ms, never touching frozen cards,
   * strictly downward-only displacement with zero horizontal/rightward push).
   */
  requestStreamingGrowthAvoidance(request: AvoidanceRequest, nowMs: number): boolean {
    const safeNow = finiteOr(nowMs, 0);
    if (this.isAvoidanceDeferred(safeNow) || safeNow - this.lastGrowthAvoidAtMs < 500) {
      return false;
    }
    this.lastGrowthAvoidAtMs = safeNow;
    const movedOnce = new Set<string>();
    this.applyAvoidanceImmediate(request, movedOnce, safeNow, true);
    return true;
  }

  isAvoidanceDeferred(nowMs: number): boolean {
    const safeNow = finiteOr(nowMs, 0);
    if (this.hasActiveSelection) {
      return true;
    }
    if (
      this.selectionClearedAtMs !== null &&
      safeNow - this.selectionClearedAtMs < this.config.postSelectionSettleMs
    ) {
      return true;
    }
    return false;
  }

  private applyAvoidanceImmediate(
    request: AvoidanceRequest,
    movedOnce: Set<string>,
    nowMs: number,
    downOnly: boolean,
  ): void {
    const rx1 = finiteOr(request.x, 0);
    const ry1 = finiteOr(request.y, 0);
    const rw = Math.max(0, finiteOr(request.width, 0));
    const rh = Math.max(0, finiteOr(request.height, 0));
    const rx2 = rx1 + rw;
    const ry2 = ry1 + rh;

    for (const node of this.nodes.values()) {
      if (node.id === request.candidateId) {
        continue;
      }
      if (this.isNodeFrozen(node.id, nowMs) || movedOnce.has(node.id)) {
        continue;
      }
      const nw = node.width > 0 ? node.width : 360;
      const nh = node.height > 0 ? node.height : 200;
      // Evaluate overlap against pending target coordinates when already avoiding.
      const nx1 = node.avoiding ? node.avoidTargetX : node.hx;
      const ny1 = node.avoiding ? node.avoidTargetY : node.hy;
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

      const pushDown = Math.max(0, ry2 + AVOID_GAP_PX - ny1);

      if (downOnly) {
        if (pushDown <= 0) {
          continue;
        }
        // Streaming growth guardrail: downward-only displacement (zero horizontal/rightward shove).
        node.avoidTargetX = nx1;
        node.avoidTargetY = ny1 + pushDown;
      } else {
        const pushRight = Math.max(0, rx2 + AVOID_GAP_PX - nx1);
        if (pushDown <= pushRight) {
          node.avoidTargetX = nx1;
          node.avoidTargetY = ny1 + pushDown;
        } else {
          node.avoidTargetX = nx1 + pushRight;
          node.avoidTargetY = ny1;
        }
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
  ): SettledNodePosition[] {
    const safeDt = sanitizeDt(dtSec, this.config.maxDtSec);
    const nowMs = finiteOr(options?.nowMs ?? 0, 0);
    const reducedMotion = options?.reducedMotion ?? false;

    if (this.rotationRestoreAtMs !== null && nowMs >= this.rotationRestoreAtMs) {
      this.rotationRestoreAtMs = null;
      for (const node of this.nodes.values()) {
        node.ka = this.config.ka;
      }
    }

    // Flush queued collision avoidance once post-selection 600ms delay has elapsed,
    // sharing one movedOnce set across the entire flushed batch.
    if (this.pendingAvoidanceQueue.length > 0 && !this.isAvoidanceDeferred(nowMs)) {
      const batch = this.pendingAvoidanceQueue.splice(0, this.pendingAvoidanceQueue.length);
      const movedOnce = new Set<string>();
      for (const req of batch) {
        this.applyAvoidanceImmediate(req, movedOnce, nowMs, false);
      }
    }

    if (this.mode === "workspace_near_mid") {
      // STRICT GUARDRAIL: Zero network spring physics in near/mid view.
      // Only critically damped `avoid` springs for non-frozen cards run here.
      return this.stepAvoidanceSprings(safeDt, nowMs, reducedMotion);
    }

    if (safeDt <= 0) {
      return [];
    }

    // Update pointer proximity hover offsets (Atlas / Far LOD only).
    const pointer = options?.pointer;
    const camera = options?.camera;
    const allowHoverPull =
      pointer !== undefined &&
      camera !== undefined &&
      pointer.inside &&
      Number.isFinite(pointer.x) &&
      Number.isFinite(pointer.y) &&
      Number.isFinite(pointer.velocityPxPerSec) &&
      pointer.velocityPxPerSec < this.config.sweepVelocityThreshold &&
      !reducedMotion &&
      this.draggedNodeId === null &&
      !(options?.panning ?? false);

    const safeZoom = camera ? sanitizeZoom(camera.zoom, 1) : 1;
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
            ((1 - dist / this.config.hoverRadiusPx) ** 2 * this.config.hoverMaxPx) / safeZoom;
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

    return [];
  }

  private stepAvoidanceSprings(
    dtSec: number,
    nowMs: number,
    reducedMotion: boolean,
  ): SettledNodePosition[] {
    const settled: SettledNodePosition[] = [];
    const h = 1 / this.config.fixedHz;

    for (const node of this.nodes.values()) {
      if (!node.avoiding) {
        continue;
      }
      if (node.id === this.draggedNodeId) {
        node.avoiding = false;
        this.explicitAvoidanceIds.delete(node.id);
        continue;
      }
      if (this.isNodeFrozen(node.id, nowMs) && !this.explicitAvoidanceIds.has(node.id)) {
        // Never continue moving a card if it entered the frozen set!
        node.avoiding = false;
        node.vx = 0;
        node.vy = 0;
        node.avoidTargetX = node.px;
        node.avoidTargetY = node.py;
        node.hx = node.px;
        node.hy = node.py;
        node.baseX = node.px;
        node.baseY = node.py;
        settled.push({ id: node.id, x: node.hx, y: node.hy });
        continue;
      }
      if (reducedMotion) {
        node.px = node.avoidTargetX;
        node.py = node.avoidTargetY;
        node.hx = node.avoidTargetX;
        node.hy = node.avoidTargetY;
        node.baseX = node.avoidTargetX;
        node.baseY = node.avoidTargetY;
        node.vx = 0;
        node.vy = 0;
        node.avoiding = false;
        this.explicitAvoidanceIds.delete(node.id);
        settled.push({ id: node.id, x: node.hx, y: node.hy });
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
        node.baseX = node.avoidTargetX;
        node.baseY = node.avoidTargetY;
        node.vx = 0;
        node.vy = 0;
        node.avoiding = false;
        this.explicitAvoidanceIds.delete(node.id);
        settled.push({ id: node.id, x: node.hx, y: node.hy });
      }
    }

    return settled;
  }
}
