import { MOTION_TOKENS, type PortalFlipConfig, type SpringConfig } from "@adhd-brainstorm/shared";
import { clamp, lerp, sanitizeDt, smoothstep } from "./math.js";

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
  readonly clearedPressNodeId: string | null;
}

/**
 * Exact closed-form integration step for a 1D damped harmonic oscillator
 * `m x'' + c x' + k (x - target) = 0`.
 * Eliminates numerical Euler damping so spring settling matches exact analytical budgets.
 */
function stepAnalyticalSpring(
  value: number,
  velocity: number,
  target: number,
  spring: Readonly<SpringConfig>,
  dtSec: number,
): readonly [number, number] {
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return [value, velocity];
  }
  const m = Number.isFinite(spring.m) && spring.m > 0 ? spring.m : 1;
  const k = Number.isFinite(spring.k) && spring.k > 0 ? spring.k : 170;
  const c = Number.isFinite(spring.c) && spring.c >= 0 ? spring.c : 26;

  const x0 = value - target;
  const wn = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));

  let x: number;
  let nextV: number;

  if (zeta < 1 - 1e-6) {
    const wd = wn * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * wn * dtSec);
    const cos = Math.cos(wd * dtSec);
    const sin = Math.sin(wd * dtSec);
    const a = x0;
    const b = (velocity + zeta * wn * x0) / wd;
    x = decay * (a * cos + b * sin);
    nextV = decay * ((-zeta * wn * a + wd * b) * cos + (-zeta * wn * b - wd * a) * sin);
  } else if (zeta > 1 + 1e-6) {
    const r = Math.sqrt(zeta * zeta - 1);
    const r1 = -wn * (zeta - r);
    const r2 = -wn * (zeta + r);
    const c1 = (velocity - r2 * x0) / (r1 - r2);
    const c2 = x0 - c1;
    const e1 = Math.exp(r1 * dtSec);
    const e2 = Math.exp(r2 * dtSec);
    x = c1 * e1 + c2 * e2;
    nextV = c1 * r1 * e1 + c2 * r2 * e2;
  } else {
    const decay = Math.exp(-wn * dtSec);
    const a = x0;
    const b = velocity + wn * x0;
    x = decay * (a + b * dtSec);
    nextV = decay * (b - wn * (a + b * dtSec));
  }

  return [target + x, nextV];
}

const PORTAL_SETTLE_POSITION_EPS = 0.01;
const PORTAL_SETTLE_VELOCITY_EPS = 0.15;

/**
 * Pure deterministic Portal Flip state machine (Designer spec §3).
 *
 * Single `{ progress, velocity }` spring source:
 * - Forward enter: 90ms press anticipation, then spring (k=170, c=26) from p=0 -> 1 (<= 600ms total)
 * - Exit: spring (k=200, c=28) from p -> 0 (<= 480ms total)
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
  private pendingClearedPressNodeId: string | null = null;
  private style: PortalTransitionStyle = "portal";
  private reducedMotion = false;
  private springs: PortalSprings;
  private readonly config: PortalFlipConfig;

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

  isPressActive(): boolean {
    return this.pressActive;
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

  startEnter(
    nodeId: string,
    nowMs: number,
    options?: { readonly initialVelocity?: number; readonly skipPress?: boolean },
  ): void {
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;

    if ((this.mode === "workspace" || this.mode === "entering") && this.activeNodeId === nodeId) {
      return;
    }

    if (this.mode === "exiting" && this.activeNodeId === nodeId) {
      // Mid-flight reversal back into workspace: keep current progress & velocity!
      this.mode = "entering";
      this.target = 1;
      this.pressActive = false;
      return;
    }

    if (this.pressActive && this.activeNodeId && this.activeNodeId !== nodeId) {
      this.pendingClearedPressNodeId = this.activeNodeId;
    }

    this.activeNodeId = nodeId;
    this.mode = "entering";
    this.target = 1;
    this.progress = 0;
    this.velocity =
      options?.initialVelocity !== undefined && Number.isFinite(options.initialVelocity)
        ? options.initialVelocity
        : 0;

    if (this.reducedMotion || options?.skipPress) {
      this.pressActive = false;
      this.pressUntilMs = safeNow;
    } else {
      this.pressActive = true;
      this.pressUntilMs = safeNow + this.config.pressDelayMs;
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
    this.pendingClearedPressNodeId = null;
  }

  /**
   * Immediately settles back to the macro Atlas with zero animation (e.g., when the active
   * workspace is deleted remotely via sync).
   */
  snapToAtlas(): void {
    this.activeNodeId = null;
    this.mode = "atlas";
    this.target = 0;
    this.progress = 0;
    this.velocity = 0;
    this.pressActive = false;
    this.pendingClearedPressNodeId = null;
  }

  /**
   * Starts exit back to Atlas.
   * Works cleanly both from settled `workspace` AND mid-flight `entering` (smooth reversal).
   * Returns the canceled press node ID if canceled during the 90ms preparation phase.
   */
  startExit(): string | null {
    if (this.mode === "atlas") {
      return null;
    }
    if (this.mode === "entering" && this.pressActive) {
      // Canceled during press anticipation before motion even began: record node to clear press state.
      const canceledId = this.activeNodeId;
      this.pendingClearedPressNodeId = canceledId;
      this.pressActive = false;
      this.progress = 0;
      this.velocity = 0;
      this.target = 0;
      this.mode = "atlas";
      this.activeNodeId = null;
      return canceledId;
    }
    this.pressActive = false;
    this.mode = "exiting";
    this.target = 0;
    return null;
  }

  step(dtSec: number, nowMs: number): PortalStepResult {
    const safeDt = sanitizeDt(dtSec, MOTION_TOKENS.network.maxDtSec);
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    let justLandedNodeId: string | null = null;
    let justEnteredNodeId: string | null = null;
    const clearedPressNodeId = this.pendingClearedPressNodeId;
    this.pendingClearedPressNodeId = null;

    if (this.mode === "atlas" || this.mode === "workspace") {
      return {
        mode: this.mode,
        progress: this.progress,
        pressFactor: 0,
        justLandedNodeId,
        justEnteredNodeId,
        clearedPressNodeId,
      };
    }

    if (this.pressActive) {
      if (safeNow < this.pressUntilMs) {
        const elapsed = this.config.pressDelayMs - (this.pressUntilMs - safeNow);
        const t = clamp(elapsed / Math.max(1, this.config.pressDelayMs), 0, 1);
        // Ease-out press anticipation (node shrinks toward 0.92x).
        const pressFactor = 1 - (1 - t) * (1 - t);
        return {
          mode: this.mode,
          progress: this.progress,
          pressFactor,
          justLandedNodeId,
          justEnteredNodeId,
          clearedPressNodeId,
        };
      }
      this.pressActive = false;
    }

    if (this.reducedMotion) {
      const durationSec = Math.max(0.001, this.config.reducedMotionDurationMs / 1000);
      const direction = this.target === 1 ? 1 : -1;
      this.progress = clamp(this.progress + (direction * safeDt) / durationSec, 0, 1);
      this.velocity = 0;
    } else if (safeDt > 0) {
      const spring = this.target === 1 ? this.springs.enter : this.springs.exit;
      const [nextP, nextV] = stepAnalyticalSpring(
        this.progress,
        this.velocity,
        this.target,
        spring,
        safeDt,
      );
      this.progress = nextP;
      this.velocity = nextV;
    }

    const settled = this.reducedMotion
      ? (this.target === 1 && this.progress >= 1) || (this.target === 0 && this.progress <= 0)
      : Math.abs(this.progress - this.target) <= PORTAL_SETTLE_POSITION_EPS &&
        Math.abs(this.velocity) <= PORTAL_SETTLE_VELOCITY_EPS;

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
      clearedPressNodeId,
    };
  }

  computeVisualState(
    nodeScreenX: number,
    nodeScreenY: number,
    nodeScreenRadius: number,
    viewportWidth: number,
    viewportHeight: number,
    cardRect?: {
      readonly x: number;
      readonly y: number;
      readonly w: number;
      readonly h: number;
      readonly r: number;
    },
  ): PortalVisualState {
    const safeX = Number.isFinite(nodeScreenX) ? nodeScreenX : 0;
    const safeY = Number.isFinite(nodeScreenY) ? nodeScreenY : 0;
    const safeR = Number.isFinite(nodeScreenRadius) ? Math.max(0, nodeScreenRadius) : 12;
    const safeVw = Number.isFinite(viewportWidth) ? Math.max(1, viewportWidth) : 1280;
    const safeVh = Number.isFinite(viewportHeight) ? Math.max(1, viewportHeight) : 800;

    const p = clamp(this.progress, 0, 1);
    const origin = `${safeX.toFixed(1)}px ${safeY.toFixed(1)}px`;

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

    // Default frozen Portal Flip: 0° -> +28° handed off to -28° -> 0°
    // When `cardRect` is supplied (v0.1.1 floating document cards), portal expands from the card's
    // rounded rectangle via `inset(... round r)`. Otherwise preserves circular portal fallback.
    const s = smoothstep(0.25, 1, p);
    let portalClipPath: string;
    if (
      cardRect &&
      Number.isFinite(cardRect.x) &&
      Number.isFinite(cardRect.y) &&
      Number.isFinite(cardRect.w) &&
      Number.isFinite(cardRect.h)
    ) {
      const top = clamp(cardRect.y, 0, safeVh) * (1 - p);
      const right = clamp(safeVw - cardRect.x - cardRect.w, 0, safeVw) * (1 - p);
      const bottom = clamp(safeVh - cardRect.y - cardRect.h, 0, safeVh) * (1 - p);
      const left = clamp(cardRect.x, 0, safeVw) * (1 - p);
      const radius = lerp(Number.isFinite(cardRect.r) ? Math.max(0, cardRect.r) : 10, 0, p);
      portalClipPath = `inset(${top.toFixed(1)}px ${right.toFixed(1)}px ${bottom.toFixed(1)}px ${left.toFixed(1)}px round ${radius.toFixed(1)}px)`;
    } else {
      const screenDiag = Math.hypot(safeVw, safeVh);
      const portalRadius = Math.max(
        safeR * atlasDiveScale,
        lerp(safeR, screenDiag, smoothstep(0.2, 0.9, p)),
      );
      portalClipPath = `circle(${portalRadius.toFixed(1)}px at ${safeX.toFixed(1)}px ${safeY.toFixed(1)}px)`;
    }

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
      portalClipPath,
      transformOrigin: origin,
      clearTransforms: false,
    };
  }
}

/**
 * Child-workspace pinch-out over-pull rubber spring controller (k=260, c=32).
 * Rebounds smoothly to 0 when the pinch gesture ends or after 150ms without pinch input,
 * hiding the "继续捏合 · 松开返回总图谱" hint banner automatically.
 */
export class OverPullController {
  private value = 0;
  private velocity = 0;
  private lastInputAtMs = -Infinity;
  private rebounding = false;
  private readonly spring: SpringConfig;
  private readonly idleReleaseMs: number;
  private readonly hintThreshold: number;
  private readonly commitThreshold: number;

  constructor(
    options?: Partial<{
      spring: SpringConfig;
      idleReleaseMs: number;
      hintThreshold: number;
      commitThreshold: number;
    }>,
  ) {
    this.spring = options?.spring ?? { ...MOTION_TOKENS.springs.rubber };
    this.idleReleaseMs = options?.idleReleaseMs ?? 150;
    this.hintThreshold = options?.hintThreshold ?? MOTION_TOKENS.portal.overPullHintThreshold;
    this.commitThreshold = options?.commitThreshold ?? MOTION_TOKENS.portal.overPullCommitThreshold;
  }

  getValue(): number {
    return this.value;
  }

  getVelocity(): number {
    return this.velocity;
  }

  getHintOpacity(): number {
    return smoothstep(this.hintThreshold, 0.2, this.value);
  }

  /**
   * Adds positive pinch-out over-pull delta. Returns true if the commit threshold is reached.
   */
  addInput(delta: number, nowMs: number): boolean {
    if (!Number.isFinite(delta) || delta <= 0) {
      return false;
    }
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;
    this.value += delta;
    this.velocity = 0;
    this.lastInputAtMs = safeNow;
    this.rebounding = false;
    if (this.value >= this.commitThreshold) {
      this.reset();
      return true;
    }
    return false;
  }

  /**
   * Reduces over-pull immediately when user pinches back inward.
   */
  relieve(amount = 0.04): void {
    if (!Number.isFinite(amount) || amount <= 0) {
      return;
    }
    this.value = Math.max(0, this.value - amount);
    if (this.value === 0) {
      this.velocity = 0;
      this.rebounding = false;
    }
  }

  /**
   * Marks the pinch gesture as ended so the rubber spring immediately rebounds toward 0.
   */
  endGesture(): void {
    if (this.value > 0) {
      this.rebounding = true;
    }
  }

  reset(): void {
    this.value = 0;
    this.velocity = 0;
    this.lastInputAtMs = -Infinity;
    this.rebounding = false;
  }

  step(dtSec: number, nowMs: number, reducedMotion = false): number {
    const safeDt = sanitizeDt(dtSec, MOTION_TOKENS.network.maxDtSec);
    const safeNow = Number.isFinite(nowMs) ? nowMs : 0;

    if (this.value <= 0 && Math.abs(this.velocity) <= 1e-4) {
      this.value = 0;
      this.velocity = 0;
      this.rebounding = false;
      return 0;
    }

    if (!this.rebounding && safeNow - this.lastInputAtMs >= this.idleReleaseMs) {
      this.rebounding = true;
    }

    if (!this.rebounding) {
      return this.value;
    }

    if (reducedMotion) {
      this.reset();
      return 0;
    }

    if (safeDt > 0) {
      const [nextVal, nextVel] = stepAnalyticalSpring(
        this.value,
        this.velocity,
        0,
        this.spring,
        safeDt,
      );
      this.value = Math.max(0, nextVal);
      this.velocity = nextVal <= 0 ? 0 : nextVel;
    }

    if (this.value < 1e-3 && Math.abs(this.velocity) < 1e-2) {
      this.value = 0;
      this.velocity = 0;
      this.rebounding = false;
    }

    return this.value;
  }
}
