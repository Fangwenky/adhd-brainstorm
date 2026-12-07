import { MOTION_TOKENS, type PortalFlipConfig, type SpringConfig } from "@adhd-brainstorm/shared";
import { clamp, lerp, smoothstep } from "./math.js";

export type PortalMode = "atlas" | "entering" | "workspace" | "exiting";
export type PortalTransitionStyle = "portal" | "classic180";

export interface PortalSprings {
  enter: SpringConfig;
  exit: SpringConfig;
  land: SpringConfig;
}

export interface PortalVisualState {
  readonly mode: PortalMode;
  readonly progress: number;
  readonly atlasVisible: boolean;
  readonly workspaceVisible: boolean;
  readonly atlasOpacity: number;
  readonly workspaceOpacity: number;
  readonly atlasRotateYDeg: number;
  readonly workspaceRotateYDeg: number;
  readonly workspaceScale: number;
  readonly atlasDiveScale: number;
  readonly portalClipPath: string;
  readonly transformOrigin: string;
  /** True when settled at p=0 or p=1 so DOM transforms/clip-paths are cleared for crisp text. */
  readonly clearTransforms: boolean;
}

export interface PortalStepResult {
  readonly mode: PortalMode;
  readonly progress: number;
  readonly pressFactor: number;
  readonly justLandedNodeId: string | null;
  readonly justEnteredNodeId: string | null;
}

/**
 * Pure deterministic Portal Flip state machine (Designer spec §3).
 *
 * Single `{ progress, velocity }` spring source:
 * - Forward enter: 90ms press anticipation, then spring (k=170, c=26) from p=0 -> 1
 * - Exit: spring (k=200, c=28) from p -> 0
 * - Mid-flight interruption & reversal: updates target while preserving current progress & velocity
 * - Reduced motion: 140ms linear cross-fade with zero rotation/scale/clip-path
 * - Supports `?lab=1` comparison between Portal Flip (56° relay) and 180° flip
 */
export class PortalFlipController {
  private mode: PortalMode = "atlas";
  private progress = 0;
  private velocity = 0;
  private target: 0 | 1 = 0;
  private activeNodeId: string | null = null;
  private pressUntilMs = 0;
  private pressActive = false;
  private style: PortalTransitionStyle = "portal";
  private reducedMotion = false;
  private springs: PortalSprings;
  private readonly config: PortalFlipConfig;
  private readonly fixedHz: number;

  constructor(
    options?: Partial<{
      springs: Partial<PortalSprings>;
      config: Partial<PortalFlipConfig>;
      reducedMotion: boolean;
      style: PortalTransitionStyle;
      fixedHz: number;
    }>,
  ) {
    this.springs = {
      enter: options?.springs?.enter ?? { ...MOTION_TOKENS.springs.enter },
      exit: options?.springs?.exit ?? { ...MOTION_TOKENS.springs.exit },
      land: options?.springs?.land ?? { ...MOTION_TOKENS.springs.land },
    };
    this.config = {
      ...MOTION_TOKENS.portal,
      ...options?.config,
    };
    this.reducedMotion = options?.reducedMotion ?? false;
    this.style = options?.style ?? "portal";
    this.fixedHz = options?.fixedHz ?? MOTION_TOKENS.network.fixedHz;
  }

  getMode(): PortalMode {
    return this.mode;
  }

  getProgress(): number {
    return this.progress;
  }

  getVelocity(): number {
    return this.velocity;
  }

  getActiveNodeId(): string | null {
    return this.activeNodeId;
  }

  getStyle(): PortalTransitionStyle {
    return this.style;
  }

  isReducedMotion(): boolean {
    return this.reducedMotion;
  }

  setStyle(style: PortalTransitionStyle): void {
    this.style = style;
  }

  setReducedMotion(enabled: boolean): void {
    this.reducedMotion = enabled;
  }

  updateSprings(partial: Partial<PortalSprings>): void {
    if (partial.enter) {
      this.springs.enter = { ...partial.enter };
    }
    if (partial.exit) {
      this.springs.exit = { ...partial.exit };
    }
    if (partial.land) {
      this.springs.land = { ...partial.land };
    }
  }

  startEnter(nodeId: string, nowMs: number): void {
    if (this.mode === "workspace" && this.activeNodeId === nodeId) {
      return;
    }

    if (this.mode === "exiting" && this.activeNodeId === nodeId) {
      // Mid-flight reversal back into workspace: keep current progress & velocity!
      this.mode = "entering";
      this.target = 1;
      this.pressActive = false;
      return;
    }

    this.activeNodeId = nodeId;
    this.mode = "entering";
    this.target = 1;
    this.progress = 0;
    this.velocity = 0;

    if (this.reducedMotion) {
      this.pressActive = false;
      this.pressUntilMs = nowMs;
    } else {
      this.pressActive = true;
      this.pressUntilMs = nowMs + this.config.pressDelayMs;
    }
  }

  /**
   * Immediately settles into the given workspace with zero animation (used for direct entry / tests).
   */
  snapToWorkspace(nodeId: string): void {
    this.activeNodeId = nodeId;
    this.mode = "workspace";
    this.target = 1;
    this.progress = 1;
    this.velocity = 0;
    this.pressActive = false;
  }

  /**
   * Starts exit back to Atlas.
   * Works cleanly both from settled `workspace` AND mid-flight `entering` (smooth reversal).
   */
  startExit(): void {
    if (this.mode === "atlas") {
      return;
    }
    if (this.mode === "entering" && this.pressActive) {
      // Canceled during press anticipation before motion even began.
      this.pressActive = false;
      this.progress = 0;
      this.velocity = 0;
      this.target = 0;
      this.mode = "atlas";
      this.activeNodeId = null;
      return;
    }
    this.pressActive = false;
    this.mode = "exiting";
    this.target = 0;
  }

  step(dtSec: number, nowMs: number): PortalStepResult {
    const safeDt = clamp(dtSec, 0, MOTION_TOKENS.network.maxDtSec);
    let justLandedNodeId: string | null = null;
    let justEnteredNodeId: string | null = null;

    if (this.mode === "atlas" || this.mode === "workspace") {
      return {
        mode: this.mode,
        progress: this.progress,
        pressFactor: 0,
        justLandedNodeId,
        justEnteredNodeId,
      };
    }

    if (this.pressActive) {
      if (nowMs < this.pressUntilMs) {
        const elapsed = this.config.pressDelayMs - (this.pressUntilMs - nowMs);
        const t = clamp(elapsed / Math.max(1, this.config.pressDelayMs), 0, 1);
        // Ease-out press anticipation (node shrinks toward 0.92x).
        const pressFactor = 1 - (1 - t) * (1 - t);
        return {
          mode: this.mode,
          progress: this.progress,
          pressFactor,
          justLandedNodeId,
          justEnteredNodeId,
        };
      }
      this.pressActive = false;
    }

    if (this.reducedMotion) {
      const durationSec = Math.max(0.001, this.config.reducedMotionDurationMs / 1000);
      const direction = this.target === 1 ? 1 : -1;
      this.progress = clamp(this.progress + (direction * safeDt) / durationSec, 0, 1);
      this.velocity = 0;
    } else {
      const spring = this.target === 1 ? this.springs.enter : this.springs.exit;
      const h = 1 / this.fixedHz;
      let remaining = safeDt;
      while (remaining > 1e-7) {
        const stepDt = Math.min(h, remaining);
        const accel =
          (-spring.k * (this.progress - this.target) - spring.c * this.velocity) / spring.m;
        this.velocity += accel * stepDt;
        this.progress += this.velocity * stepDt;
        remaining -= stepDt;
      }
    }

    const settled = this.reducedMotion
      ? (this.target === 1 && this.progress >= 1) || (this.target === 0 && this.progress <= 0)
      : Math.abs(this.progress - this.target) < 0.001 && Math.abs(this.velocity) < 0.01;

    if (settled && this.target === 1 && this.mode === "entering") {
      this.progress = 1;
      this.velocity = 0;
      this.mode = "workspace";
      justEnteredNodeId = this.activeNodeId;
    } else if (settled && this.target === 0 && this.mode === "exiting") {
      this.progress = 0;
      this.velocity = 0;
      this.mode = "atlas";
      justLandedNodeId = this.activeNodeId;
      this.activeNodeId = null;
    }

    return {
      mode: this.mode,
      progress: clamp(this.progress, 0, 1.02),
      pressFactor: 0,
      justLandedNodeId,
      justEnteredNodeId,
    };
  }

  computeVisualState(
    nodeScreenX: number,
    nodeScreenY: number,
    nodeScreenRadius: number,
    viewportWidth: number,
    viewportHeight: number,
  ): PortalVisualState {
    const p = clamp(this.progress, 0, 1);
    const origin = `${nodeScreenX.toFixed(1)}px ${nodeScreenY.toFixed(1)}px`;

    if (this.mode === "atlas") {
      return {
        mode: "atlas",
        progress: 0,
        atlasVisible: true,
        workspaceVisible: false,
        atlasOpacity: 1,
        workspaceOpacity: 0,
        atlasRotateYDeg: 0,
        workspaceRotateYDeg: 0,
        workspaceScale: 1,
        atlasDiveScale: 1,
        portalClipPath: "",
        transformOrigin: origin,
        clearTransforms: true,
      };
    }

    if (this.mode === "workspace") {
      return {
        mode: "workspace",
        progress: 1,
        atlasVisible: false,
        workspaceVisible: true,
        atlasOpacity: 0,
        workspaceOpacity: 1,
        atlasRotateYDeg: 0,
        workspaceRotateYDeg: 0,
        workspaceScale: 1,
        atlasDiveScale: 1,
        portalClipPath: "",
        transformOrigin: origin,
        clearTransforms: true,
      };
    }

    if (this.reducedMotion) {
      return {
        mode: this.mode,
        progress: p,
        atlasVisible: true,
        workspaceVisible: true,
        atlasOpacity: 1 - p,
        workspaceOpacity: p,
        atlasRotateYDeg: 0,
        workspaceRotateYDeg: 0,
        workspaceScale: 1,
        atlasDiveScale: 1,
        portalClipPath: "",
        transformOrigin: origin,
        clearTransforms: false,
      };
    }

    const atlasDiveScale = 1 + (this.config.diveScale - 1) * p * p;

    if (this.style === "classic180") {
      // Comparison mode (Designer §3.1 B-plan): 0° -> 90° for p in [0, 0.5], -90° -> 0° for p in [0.5, 1]
      const firstHalf = clamp(p / 0.5, 0, 1);
      const secondHalf = clamp((p - 0.5) / 0.5, 0, 1);
      return {
        mode: this.mode,
        progress: p,
        atlasVisible: p < 0.5,
        workspaceVisible: p >= 0.5,
        atlasOpacity: p < 0.5 ? 1 : 0,
        workspaceOpacity: p >= 0.5 ? 1 : 0,
        atlasRotateYDeg: this.config.classicFlipDeg * firstHalf,
        workspaceRotateYDeg: -this.config.classicFlipDeg * (1 - secondHalf),
        workspaceScale: 1,
        atlasDiveScale: 1,
        portalClipPath: "",
        transformOrigin: "50% 50%",
        clearTransforms: false,
      };
    }

    // Default frozen Portal Flip: 0° -> +28° handed off to -28° -> 0° + circular portal anchored at node
    const s = smoothstep(0.25, 1, p);
    const screenDiag = Math.hypot(viewportWidth, viewportHeight);
    const portalRadius = Math.max(
      nodeScreenRadius * atlasDiveScale,
      lerp(nodeScreenRadius, screenDiag, smoothstep(0.2, 0.9, p)),
    );

    return {
      mode: this.mode,
      progress: p,
      atlasVisible: true,
      workspaceVisible: true,
      atlasOpacity: 1 - smoothstep(0.35, 0.75, p),
      workspaceOpacity: smoothstep(0.12, 0.28, p),
      atlasRotateYDeg: this.config.flipDeg * p,
      workspaceRotateYDeg: -this.config.flipDeg * (1 - s),
      workspaceScale: 0.92 + 0.08 * s,
      atlasDiveScale,
      portalClipPath: `circle(${portalRadius.toFixed(1)}px at ${nodeScreenX.toFixed(1)}px ${nodeScreenY.toFixed(1)}px)`,
      transformOrigin: origin,
      clearTransforms: false,
    };
  }
}
