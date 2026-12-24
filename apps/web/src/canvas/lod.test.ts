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
  WORKSPACE_LOD_FAR_THRESHOLD,
  WORKSPACE_LOD_FULL_THRESHOLD,
  WORKSPACE_LOD_HYSTERESIS,
} from "./lod.js";

describe("3-layer semantic zoom LOD (v0.8-M2 pure-title thresholds)", () => {
  it("classifies exact Near, Mid, Far and transition bands around 0.70 and 0.45", () => {
    expect(computeLodMetrics(1.0).band).toBe("near");
    expect(computeLodMetrics(0.75).band).toBe("near");
    expect(computeLodMetrics(0.7).band).toBe("near_mid");
    expect(computeLodMetrics(0.68).band).toBe("near_mid");
    expect(computeLodMetrics(0.6).band).toBe("mid");
    expect(computeLodMetrics(0.5).band).toBe("mid");
    expect(computeLodMetrics(0.45).band).toBe("mid_far");
    expect(computeLodMetrics(0.4).band).toBe("far");
    expect(computeLodMetrics(0.2).band).toBe("far");
  });

  it("produces monotonic smooth transition weights across 0.675–0.725 and 0.425–0.475", () => {
    const nearMidSamples = [0.675, 0.69, 0.7, 0.71, 0.725].map((z) => computeLodMetrics(z));
    for (let i = 1; i < nearMidSamples.length; i += 1) {
      const prev = nearMidSamples[i - 1];
      const curr = nearMidSamples[i];
      expect(curr?.nearOpacity).toBeGreaterThanOrEqual(prev?.nearOpacity ?? 0);
      expect(curr?.midOpacity).toBeLessThanOrEqual(prev?.midOpacity ?? 1);
    }
    expect(nearMidSamples[0]?.nearOpacity).toBe(0);
    expect(nearMidSamples[nearMidSamples.length - 1]?.nearOpacity).toBe(1);

    const midFarSamples = [0.475, 0.465, 0.45, 0.435, 0.425].map((z) => computeLodMetrics(z));
    for (let i = 1; i < midFarSamples.length; i += 1) {
      const prev = midFarSamples[i - 1];
      const curr = midFarSamples[i];
      expect(curr?.farProgress).toBeGreaterThanOrEqual(prev?.farProgress ?? 0);
      expect(curr?.domOpacity).toBeLessThanOrEqual(prev?.domOpacity ?? 1);
      expect(curr?.morphProgress).toBeGreaterThanOrEqual(prev?.morphProgress ?? 0);
    }
  });

  it("fades DOM text out completely before collapsing silhouettes into geometric dots", () => {
    // First half of mid->far (z = 0.465 -> m < 0.5): text is fading out, morph hasn't started
    const firstHalf = computeLodMetrics(0.465);
    expect(firstHalf.farProgress).toBeGreaterThan(0);
    expect(firstHalf.farProgress).toBeLessThan(0.5);
    expect(firstHalf.domOpacity).toBeLessThan(1);
    expect(firstHalf.domOpacity).toBeGreaterThan(0);
    expect(firstHalf.morphProgress).toBe(0);

    // Midpoint (z = 0.45 -> m = 0.5): text is completely faded out right as morph begins
    const midpoint = computeLodMetrics(0.45);
    expect(midpoint.domOpacity).toBe(0);
    expect(midpoint.morphProgress).toBe(0);

    // Second half (z = 0.435 -> m > 0.5): text remains hidden while silhouettes morph to dots
    const secondHalf = computeLodMetrics(0.435);
    expect(secondHalf.domOpacity).toBe(0);
    expect(secondHalf.morphProgress).toBeGreaterThan(0);
    expect(secondHalf.morphProgress).toBeLessThan(1);
  });

  it("activates spring physics strictly in Far LOD and respects DOM mount hysteresis", () => {
    expect(computeLodMetrics(0.9).physicsActive).toBe(false);
    expect(computeLodMetrics(0.55).physicsActive).toBe(false);
    expect(computeLodMetrics(0.45).physicsActive).toBe(false);
    expect(computeLodMetrics(0.4).physicsActive).toBe(true);

    // Hysteresis prevents flapping deep inside Far LOD
    expect(computeDomMountHysteresis(true, 0.3, 100)).toBe(true);
    expect(computeDomMountHysteresis(true, 0.3, 350)).toBe(false);
    expect(computeDomMountHysteresis(false, 0.36, 0)).toBe(false);
    expect(computeDomMountHysteresis(false, 0.4, 0)).toBe(true);
  });

  it("computes v0.8-M2 symmetric 0.05 hysteresis thresholds at 0.70 and 0.45 across all font scales", () => {
    expect(FONT_SCALE_FACTORS).toEqual({
      compact: 0.94,
      standard: 1.0,
      large: 1.1,
      xlarge: 1.22,
    });
    expect(WORKSPACE_LOD_FULL_THRESHOLD).toBe(0.7);
    expect(WORKSPACE_LOD_FAR_THRESHOLD).toBe(0.45);
    expect(WORKSPACE_LOD_HYSTERESIS).toBe(0.05);

    const standard = computeWorkspaceLodThresholds("standard");
    expect(standard.fullDown).toBeCloseTo(0.675, 4);
    expect(standard.fullUp).toBeCloseTo(0.725, 4);
    expect(standard.farDown).toBeCloseTo(0.425, 4);
    expect(standard.farUp).toBeCloseTo(0.475, 4);
    expect(standard.fullUp - standard.fullDown).toBeCloseTo(0.05, 4);
    expect(standard.farUp - standard.farDown).toBeCloseTo(0.05, 4);
  });

  it("applies exclusive 3-level hysteresis switching in resolveNextWorkspaceLod without flapping", () => {
    // Full <-> Mid around 0.70 ± 0.025
    expect(resolveNextWorkspaceLod("full", 0.7, "standard")).toBe("full");
    expect(resolveNextWorkspaceLod("mid", 0.7, "standard")).toBe("mid");
    expect(resolveNextWorkspaceLod("full", 0.67, "standard")).toBe("mid");
    expect(resolveNextWorkspaceLod("mid", 0.73, "standard")).toBe("full");

    // Mid <-> Far around 0.45 ± 0.025
    expect(resolveNextWorkspaceLod("mid", 0.45, "standard")).toBe("mid");
    expect(resolveNextWorkspaceLod("far", 0.45, "standard")).toBe("far");
    expect(resolveNextWorkspaceLod("mid", 0.42, "standard")).toBe("far");
    expect(resolveNextWorkspaceLod("far", 0.48, "standard")).toBe("mid");

    // Direct cross-band jump
    expect(resolveNextWorkspaceLod("full", 0.35, "standard")).toBe("far");
    expect(resolveNextWorkspaceLod("far", 0.9, "standard")).toBe("full");
  });

  it("bounds computeMidTitleFontSizePx cleanly within [14*scale, 32] px", () => {
    expect(computeMidTitleFontSizePx(1.0, "standard")).toBe(14);
    expect(computeMidTitleFontSizePx(0.5, "standard")).toBe(28);
    expect(computeMidTitleFontSizePx(0.2, "standard")).toBe(32);
  });

  it("declares v0.8-M2 3-level [data-lod] rules in styles.css without old inverse-scaled .card__mid or --near cross-fade", () => {
    const stylesPath = resolve(process.cwd(), "src/styles.css");
    const css = readFileSync(stylesPath, "utf8");
    expect(css).not.toContain("opacity: var(--near)");
    expect(css).not.toContain("opacity: calc(1 - var(--near))");
    expect(css).not.toContain(".card__mid-title");
    expect(css).toContain('.world-container[data-lod="far"]');
    expect(css).toContain('[data-lod="mid"] .card.is-collapsed.card--tier-leaf .card__leaf-bar');
    expect(css).toContain("var(--lod-fade-out, 90ms)");
    expect(css).toContain("var(--lod-fade-in, 140ms)");
  });
});
