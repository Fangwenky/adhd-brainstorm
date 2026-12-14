import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  computeDomMountHysteresis,
  computeLodMetrics,
  computeMidTitleFontSizePx,
  computeWorkspaceLodThresholds,
  FONT_SCALE_FACTORS,
  resolveNextWorkspaceLod,
} from "./lod.js";

describe("3-layer semantic zoom LOD", () => {
  it("classifies exact Near, Mid, Far and transition bands", () => {
    expect(computeLodMetrics(1.0).band).toBe("near");
    expect(computeLodMetrics(0.75).band).toBe("near");
    expect(computeLodMetrics(0.65).band).toBe("near_mid");
    expect(computeLodMetrics(0.55).band).toBe("near_mid");
    expect(computeLodMetrics(0.42).band).toBe("mid");
    expect(computeLodMetrics(0.3).band).toBe("mid");
    expect(computeLodMetrics(0.25).band).toBe("mid_far");
    expect(computeLodMetrics(0.19).band).toBe("far");
    expect(computeLodMetrics(0.1).band).toBe("far");
  });

  it("produces monotonic smooth transition weights across 0.55–0.75 and 0.20–0.30", () => {
    const nearMidSamples = [0.55, 0.59, 0.65, 0.71, 0.75].map((z) => computeLodMetrics(z));
    for (let i = 1; i < nearMidSamples.length; i += 1) {
      const prev = nearMidSamples[i - 1];
      const curr = nearMidSamples[i];
      expect(curr?.nearOpacity).toBeGreaterThanOrEqual(prev?.nearOpacity ?? 0);
      expect(curr?.midOpacity).toBeLessThanOrEqual(prev?.midOpacity ?? 1);
    }
    expect(nearMidSamples[0]?.nearOpacity).toBe(0);
    expect(nearMidSamples[nearMidSamples.length - 1]?.nearOpacity).toBe(1);

    const midFarSamples = [0.3, 0.28, 0.25, 0.22, 0.2].map((z) => computeLodMetrics(z));
    for (let i = 1; i < midFarSamples.length; i += 1) {
      const prev = midFarSamples[i - 1];
      const curr = midFarSamples[i];
      expect(curr?.farProgress).toBeGreaterThanOrEqual(prev?.farProgress ?? 0);
      expect(curr?.domOpacity).toBeLessThanOrEqual(prev?.domOpacity ?? 1);
      expect(curr?.morphProgress).toBeGreaterThanOrEqual(prev?.morphProgress ?? 0);
    }
  });

  it("fades DOM text out completely before collapsing silhouettes into geometric nodes", () => {
    // First half of mid->far (z ~ 0.275 -> m < 0.5): text is fading out, morph hasn't started
    const firstHalf = computeLodMetrics(0.275);
    expect(firstHalf.farProgress).toBeGreaterThan(0);
    expect(firstHalf.farProgress).toBeLessThan(0.5);
    expect(firstHalf.domOpacity).toBeLessThan(1);
    expect(firstHalf.domOpacity).toBeGreaterThan(0);
    expect(firstHalf.morphProgress).toBe(0);

    // Midpoint (z = 0.25 -> m = 0.5): text is completely faded out right as morph begins
    const midpoint = computeLodMetrics(0.25);
    expect(midpoint.domOpacity).toBe(0);
    expect(midpoint.morphProgress).toBe(0);

    // Second half (z = 0.22 -> m > 0.5): text remains hidden while silhouettes morph to dots
    const secondHalf = computeLodMetrics(0.22);
    expect(secondHalf.domOpacity).toBe(0);
    expect(secondHalf.morphProgress).toBeGreaterThan(0);
    expect(secondHalf.morphProgress).toBeLessThan(1);
  });

  it("activates spring physics strictly in Far LOD and respects DOM mount hysteresis", () => {
    expect(computeLodMetrics(0.9).physicsActive).toBe(false);
    expect(computeLodMetrics(0.4).physicsActive).toBe(false);
    expect(computeLodMetrics(0.25).physicsActive).toBe(false);
    expect(computeLodMetrics(0.19).physicsActive).toBe(true);

    // Hysteresis prevents flapping right on the boundary
    expect(computeDomMountHysteresis(true, 0.15, 100)).toBe(true);
    expect(computeDomMountHysteresis(true, 0.15, 350)).toBe(false);
    expect(computeDomMountHysteresis(false, 0.17, 0)).toBe(false);
    expect(computeDomMountHysteresis(false, 0.19, 0)).toBe(true);
  });

  it("computes v0.3.2 font-scale-aware Schmitt-trigger thresholds across all 4 tiers", () => {
    expect(FONT_SCALE_FACTORS).toEqual({
      compact: 0.94,
      standard: 1.0,
      large: 1.1,
      xlarge: 1.22,
    });

    const compact = computeWorkspaceLodThresholds("compact");
    const standard = computeWorkspaceLodThresholds("standard");
    const large = computeWorkspaceLodThresholds("large");
    const xlarge = computeWorkspaceLodThresholds("xlarge");

    expect(compact.zDown).toBeCloseTo(9.5 / (16 * 0.94), 4);
    expect(compact.zUp).toBeCloseTo(compact.zDown + 0.06, 4);

    expect(standard.zDown).toBeCloseTo(9.5 / 16, 4); // ~0.59375
    expect(standard.zUp).toBeCloseTo(standard.zDown + 0.06, 4); // ~0.65375

    expect(large.zDown).toBeCloseTo(9.5 / (16 * 1.1), 4); // ~0.53977
    expect(large.zUp).toBeCloseTo(large.zDown + 0.06, 4); // ~0.59977

    expect(xlarge.zDown).toBeCloseTo(9.5 / (16 * 1.22), 4); // ~0.48668
    expect(xlarge.zUp).toBeCloseTo(xlarge.zDown + 0.06, 4); // ~0.54668

    // Monotonically lower switching threshold for larger font scales
    expect(compact.zDown).toBeGreaterThan(standard.zDown);
    expect(standard.zDown).toBeGreaterThan(large.zDown);
    expect(large.zDown).toBeGreaterThan(xlarge.zDown);
  });

  it("applies exclusive hysteresis switching in resolveNextWorkspaceLod without flapping", () => {
    // Standard tier: zDown ~ 0.59375, zUp ~ 0.65375
    expect(resolveNextWorkspaceLod("full", 0.62, "standard")).toBe("full"); // inside hysteresis band -> stays full
    expect(resolveNextWorkspaceLod("mid", 0.62, "standard")).toBe("mid"); // inside hysteresis band -> stays mid
    expect(resolveNextWorkspaceLod("full", 0.58, "standard")).toBe("mid"); // below zDown -> switches to mid
    expect(resolveNextWorkspaceLod("mid", 0.66, "standard")).toBe("full"); // above zUp -> switches to full

    // Changing fontScale at fixed zoom 0.56 switches immediately from mid (standard) -> full (xlarge zUp ~ 0.547)
    expect(resolveNextWorkspaceLod("mid", 0.56, "standard")).toBe("mid");
    expect(resolveNextWorkspaceLod("mid", 0.56, "xlarge")).toBe("full");
  });

  it("scales Mid-LOD inverse title size within [15*scale, 44] px", () => {
    expect(computeMidTitleFontSizePx(1.0, "standard")).toBe(15);
    expect(computeMidTitleFontSizePx(0.5, "standard")).toBe(30);
    expect(computeMidTitleFontSizePx(0.2, "standard")).toBe(44); // capped at 44px
    expect(computeMidTitleFontSizePx(1.0, "xlarge")).toBeCloseTo(18.3, 4);
    expect(computeMidTitleFontSizePx(0.4, "xlarge")).toBe(44);
  });

  it("declares exclusive [data-lod] sequential fade rules in styles.css with zero --near opacity cross-fade", () => {
    const stylesPath = resolve(process.cwd(), "src/styles.css");
    const css = readFileSync(stylesPath, "utf8");
    expect(css).not.toContain("opacity: var(--near)");
    expect(css).not.toContain("opacity: calc(1 - var(--near))");
    expect(css).toContain('[data-lod="full"] .card__full');
    expect(css).toContain('[data-lod="mid"] .card__mid');
    expect(css).toContain('[data-lod="full"] .card__mid');
    expect(css).toContain('[data-lod="mid"] .card__full');
    expect(css).toContain("visibility: hidden");
    expect(css).toContain("var(--lod-fade-out, 90ms)");
    expect(css).toContain("var(--lod-fade-in, 140ms)");
  });
});
