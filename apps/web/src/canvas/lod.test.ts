import { describe, expect, it } from "vitest";
import { computeDomMountHysteresis, computeLodMetrics } from "./lod.js";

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
});
