export type ThemeId = "paper" | "star";
export type ThemeScheme = "light" | "dark";
export type BackgroundKind = "plain" | "dots" | "grid" | "stars" | "paper";

export interface SpringConfig {
  readonly k: number;
  readonly c: number;
  readonly m: number;
}

export interface NetworkPhysicsConfig {
  readonly ka: number;
  readonly kl: number;
  readonly c: number;
  readonly weakWeight: number;
  readonly fixedHz: number;
  readonly maxDtSec: number;
  readonly hoverRadiusPx: number;
  readonly hoverMaxPx: number;
  readonly hitPadPx: number;
  readonly hitMinPx: number;
  readonly dimDelaySec: number;
  readonly sweepVelocityThreshold: number;
  readonly rotationDepthAttenuation: number;
  readonly rotationDepthMinRatio: number;
  readonly rotationSettleDelayMs: number;
  readonly postSelectionSettleMs: number;
}

export interface LodThresholds {
  readonly nearMin: number;
  readonly nearMax: number;
  readonly farMin: number;
  readonly farMax: number;
  readonly wsMinZoom: number;
  readonly wsMaxZoom: number;
  readonly atlasMinZoom: number;
  readonly atlasMaxZoom: number;
}

export interface PortalFlipConfig {
  readonly pressDelayMs: number;
  readonly flipDeg: number;
  readonly classicFlipDeg: number;
  readonly diveScale: number;
  readonly overPullHintThreshold: number;
  readonly overPullCommitThreshold: number;
  readonly reducedMotionDurationMs: number;
}

export interface MotionTokens {
  readonly springs: {
    readonly camera: SpringConfig;
    readonly enter: SpringConfig;
    readonly exit: SpringConfig;
    readonly land: SpringConfig;
    readonly hover: SpringConfig;
    readonly avoid: SpringConfig;
    readonly rubber: SpringConfig;
    readonly lift: SpringConfig;
  };
  readonly network: NetworkPhysicsConfig;
  readonly lod: LodThresholds;
  readonly portal: PortalFlipConfig;
}

export interface ThemeBackgroundConfig {
  readonly kind: BackgroundKind;
  readonly params?: Readonly<Record<string, number | string>>;
}

export interface ThemeSurfaceTokens {
  readonly canvas: string;
  readonly card: string;
  readonly sunken: string;
}

export interface ThemeInkTokens {
  readonly 1: string;
  readonly 2: string;
  readonly 3: string;
  readonly 4: string;
  readonly on: string;
  readonly rgb: readonly [number, number, number];
}

export interface ThemeLineTokens {
  readonly 1: string;
  readonly 2: string;
  readonly 3: string;
  readonly 4: string;
  readonly 5: string;
  readonly 6: string;
}

export interface ThemeTintTokens {
  readonly 1: string;
  readonly 2: string;
  readonly sel: string;
}

export interface ThemeDefinition {
  readonly id: ThemeId;
  readonly label: string;
  readonly scheme: ThemeScheme;
  readonly surface: ThemeSurfaceTokens;
  readonly ink: ThemeInkTokens;
  readonly line: ThemeLineTokens;
  readonly tint: ThemeTintTokens;
  readonly glowAlpha: number;
  readonly shadowLift: string;
  readonly background: ThemeBackgroundConfig;
}

export interface ResolvedTheme {
  readonly id: ThemeId;
  readonly scheme: ThemeScheme;
  readonly canvas: string;
  readonly card: string;
  readonly sunken: string;
  readonly ink1: string;
  readonly ink2: string;
  readonly ink3: string;
  readonly ink4: string;
  readonly onInk: string;
  readonly rgbString: string;
  readonly glowAlpha: number;
  readonly background: ThemeBackgroundConfig;
  readonly inkAlpha: (alpha: number) => string;
}

/** Layer 1: Primitive palette — isolated strictly to this module. */
const PRIMITIVE_PALETTES = {
  paper: {
    canvas: "#FAF9F6",
    card: "#FFFFFF",
    sunken: "#F2F1EC",
    ink1: "#1C1B19",
    ink2: "#4A4844",
    ink3: "#6F6C66",
    ink4: "#A6A39C",
    onInk: "#FAF9F6",
    rgb: [28, 27, 25] as const,
  },
  star: {
    canvas: "#0D0D0F",
    card: "#16161A",
    sunken: "#1E1E23",
    ink1: "#ECEAE4",
    ink2: "#B4B1AA",
    ink3: "#8C8982",
    ink4: "#5A5852",
    onInk: "#0D0D0F",
    rgb: [236, 234, 228] as const,
  },
} as const;

function rgbaFromTuple(rgb: readonly [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

function buildThemeDefinition(
  id: ThemeId,
  label: string,
  scheme: ThemeScheme,
  palette: (typeof PRIMITIVE_PALETTES)[ThemeId],
  glowAlpha: number,
  background: ThemeBackgroundConfig,
): ThemeDefinition {
  const rgb = palette.rgb;
  return {
    id,
    label,
    scheme,
    surface: {
      canvas: palette.canvas,
      card: palette.card,
      sunken: palette.sunken,
    },
    ink: {
      1: palette.ink1,
      2: palette.ink2,
      3: palette.ink3,
      4: palette.ink4,
      on: palette.onInk,
      rgb,
    },
    line: {
      1: rgbaFromTuple(rgb, 0.06),
      2: rgbaFromTuple(rgb, 0.1),
      3: rgbaFromTuple(rgb, 0.16),
      4: rgbaFromTuple(rgb, 0.28),
      5: rgbaFromTuple(rgb, 0.48),
      6: rgbaFromTuple(rgb, 0.8),
    },
    tint: {
      1: rgbaFromTuple(rgb, 0.04),
      2: rgbaFromTuple(rgb, 0.08),
      sel: rgbaFromTuple(rgb, 0.14),
    },
    glowAlpha,
    shadowLift: `0 1px 2px ${rgbaFromTuple(rgb, 0.06)}, 0 8px 24px ${rgbaFromTuple(rgb, 0.08)}`,
    background,
  };
}

/** Layer 2: Semantic theme definitions. */
export const THEMES: Readonly<Record<ThemeId, ThemeDefinition>> = {
  paper: buildThemeDefinition("paper", "纸白 Paper", "light", PRIMITIVE_PALETTES.paper, 0.07, {
    kind: "plain",
  }),
  star: buildThemeDefinition("star", "星图 Starfield", "dark", PRIMITIVE_PALETTES.star, 0.12, {
    kind: "stars",
    params: {
      count: 140,
      minRadius: 0.3,
      maxRadius: 1.2,
      minAlpha: 0.1,
      maxAlpha: 0.35,
      parallax: 0.15,
    },
  }),
};

/** Layer 3: Theme-independent frozen motion tokens (Designer spec §5.2–5.4). */
export const MOTION_TOKENS: MotionTokens = {
  springs: {
    camera: { k: 300, c: 34, m: 1 },
    enter: { k: 170, c: 26, m: 1 },
    exit: { k: 200, c: 28, m: 1 },
    land: { k: 260, c: 18, m: 1 },
    hover: { k: 120, c: 14, m: 1 },
    avoid: { k: 210, c: 29, m: 1 },
    rubber: { k: 260, c: 32, m: 1 },
    lift: { k: 400, c: 30, m: 1 },
  },
  network: {
    ka: 24,
    kl: 30,
    c: 9,
    weakWeight: 0.3,
    fixedHz: 120,
    maxDtSec: 0.05,
    hoverRadiusPx: 120,
    hoverMaxPx: 6,
    hitPadPx: 6,
    hitMinPx: 14,
    dimDelaySec: 0.18,
    sweepVelocityThreshold: 1200,
    rotationDepthAttenuation: 0.8,
    rotationDepthMinRatio: 0.4,
    rotationSettleDelayMs: 700,
    postSelectionSettleMs: 600,
  },
  lod: {
    nearMin: 0.675,
    nearMax: 0.725,
    farMin: 0.425,
    farMax: 0.475,
    wsMinZoom: 0.08,
    wsMaxZoom: 2.5,
    atlasMinZoom: 0.35,
    atlasMaxZoom: 3.0,
  },
  portal: {
    pressDelayMs: 90,
    flipDeg: 28,
    classicFlipDeg: 90,
    diveScale: 4,
    overPullHintThreshold: 0.05,
    overPullCommitThreshold: 0.35,
    reducedMotionDurationMs: 140,
  },
};

export function isThemeId(value: unknown): value is ThemeId {
  return value === "paper" || value === "star";
}

export function resolveTheme(id: ThemeId): ResolvedTheme {
  const def = THEMES[id];
  const rgbString = `${def.ink.rgb[0]}, ${def.ink.rgb[1]}, ${def.ink.rgb[2]}`;
  return {
    id: def.id,
    scheme: def.scheme,
    canvas: def.surface.canvas,
    card: def.surface.card,
    sunken: def.surface.sunken,
    ink1: def.ink[1],
    ink2: def.ink[2],
    ink3: def.ink[3],
    ink4: def.ink[4],
    onInk: def.ink.on,
    rgbString,
    glowAlpha: def.glowAlpha,
    background: def.background,
    inkAlpha(alpha: number): string {
      const clamped = Math.max(0, Math.min(1, alpha));
      return `rgba(${rgbString}, ${clamped})`;
    },
  };
}
