import { describe, expect, it } from "vitest";
import { PortalFlipController } from "./portalFlip.js";

describe("PortalFlipController", () => {
  it("runs forward Portal Flip (90ms press -> 56° relay + circular portal -> clean settled transforms)", () => {
    const controller = new PortalFlipController();
    controller.startEnter("ws-hub-0", 0);
    expect(controller.getMode()).toBe("entering");

    // During 90ms press anticipation, progress stays 0 and pressFactor ramps up
    const pressStep = controller.step(1 / 60, 45);
    expect(pressStep.progress).toBe(0);
    expect(pressStep.pressFactor).toBeGreaterThan(0);

    // After 90ms press delay, spring drives progress smoothly from 0 -> 1
    let sawMidFlightPortal = false;
    let nowMs = 95;
    for (let i = 0; i < 60; i += 1) {
      nowMs += 16.67;
      controller.step(1 / 60, nowMs);
      const p = controller.getProgress();
      if (p > 0.3 && p < 0.7) {
        const vis = controller.computeVisualState(640, 400, 14, 1280, 800);
        expect(vis.atlasRotateYDeg).toBeGreaterThan(0);
        expect(vis.atlasRotateYDeg).toBeLessThanOrEqual(28);
        expect(vis.workspaceRotateYDeg).toBeLessThan(0);
        expect(vis.workspaceRotateYDeg).toBeGreaterThanOrEqual(-28);
        expect(vis.portalClipPath).toContain("circle(");
        expect(vis.clearTransforms).toBe(false);
        sawMidFlightPortal = true;
      }
      if (controller.getMode() === "workspace") {
        break;
      }
    }

    expect(sawMidFlightPortal).toBe(true);
    expect(controller.getMode()).toBe("workspace");
    expect(controller.getProgress()).toBe(1);

    // Settled state clears transforms & clip-path so DOM text stays sharp
    const settled = controller.computeVisualState(640, 400, 14, 1280, 800);
    expect(settled.clearTransforms).toBe(true);
    expect(settled.portalClipPath).toBe("");
    expect(settled.atlasVisible).toBe(false);
    expect(settled.workspaceVisible).toBe(true);
  });

  it("exits back to Atlas smoothly and emits landing bounce node id", () => {
    const controller = new PortalFlipController();
    controller.startEnter("ws-hub-0", 0);
    let nowMs = 100;
    for (let i = 0; i < 60 && controller.getMode() !== "workspace"; i += 1) {
      nowMs += 16.67;
      controller.step(1 / 60, nowMs);
    }
    expect(controller.getMode()).toBe("workspace");

    controller.startExit();
    expect(controller.getMode()).toBe("exiting");

    let landedId: string | null = null;
    for (let i = 0; i < 60 && controller.getMode() !== "atlas"; i += 1) {
      nowMs += 16.67;
      const res = controller.step(1 / 60, nowMs);
      if (res.justLandedNodeId) {
        landedId = res.justLandedNodeId;
      }
    }

    expect(controller.getMode()).toBe("atlas");
    expect(controller.getProgress()).toBe(0);
    expect(landedId).toBe("ws-hub-0");
  });

  it("supports mid-flight interruption and smooth reversal without snapping", () => {
    const controller = new PortalFlipController();
    controller.startEnter("ws-hub-0", 0);

    let nowMs = 95;
    for (let i = 0; i < 10; i += 1) {
      nowMs += 16.67;
      controller.step(1 / 60, nowMs);
    }

    const progressBeforeInterrupt = controller.getProgress();
    const velocityBeforeInterrupt = controller.getVelocity();
    expect(progressBeforeInterrupt).toBeGreaterThan(0.2);
    expect(progressBeforeInterrupt).toBeLessThan(0.85);
    expect(velocityBeforeInterrupt).toBeGreaterThan(0);

    // Interrupt mid-flight (e.g. pressing Esc)
    controller.startExit();
    expect(controller.getMode()).toBe("exiting");
    // Must preserve current progress & velocity — zero snap!
    expect(controller.getProgress()).toBe(progressBeforeInterrupt);
    expect(controller.getVelocity()).toBe(velocityBeforeInterrupt);

    // Step until settled back in atlas; verify continuity (no sudden jump > 0.12 per frame)
    let prevP = controller.getProgress();
    for (let i = 0; i < 60 && controller.getMode() !== "atlas"; i += 1) {
      nowMs += 16.67;
      controller.step(1 / 60, nowMs);
      const currP = controller.getProgress();
      expect(Math.abs(currP - prevP)).toBeLessThan(0.12);
      prevP = currP;
    }

    expect(controller.getMode()).toBe("atlas");
    expect(controller.getProgress()).toBe(0);
  });

  it("degrades to a 140ms linear cross-fade under prefers-reduced-motion", () => {
    const controller = new PortalFlipController({ reducedMotion: true });
    controller.startEnter("ws-hub-0", 0);

    // Halfway through 140ms (70ms)
    controller.step(0.035, 35);
    controller.step(0.035, 70);
    expect(controller.getProgress()).toBeCloseTo(0.5, 2);

    const midVis = controller.computeVisualState(640, 400, 14, 1280, 800);
    expect(midVis.atlasOpacity).toBeCloseTo(0.5, 2);
    expect(midVis.workspaceOpacity).toBeCloseTo(0.5, 2);
    expect(midVis.atlasRotateYDeg).toBe(0);
    expect(midVis.workspaceRotateYDeg).toBe(0);
    expect(midVis.portalClipPath).toBe("");

    // Complete after remaining 70ms
    controller.step(0.035, 105);
    controller.step(0.035, 140);
    expect(controller.getMode()).toBe("workspace");
    expect(controller.getProgress()).toBe(1);
  });

  it("supports 180° classic flip comparison mode for ?lab=1", () => {
    const controller = new PortalFlipController({ style: "classic180" });
    controller.startEnter("ws-hub-0", 0);

    let nowMs = 95;
    let sawFirstHalf = false;
    let sawSecondHalf = false;
    for (let i = 0; i < 50 && controller.getMode() !== "workspace"; i += 1) {
      nowMs += 16.67;
      controller.step(1 / 60, nowMs);
      const p = controller.getProgress();
      const vis = controller.computeVisualState(640, 400, 14, 1280, 800);
      if (p > 0.1 && p < 0.45) {
        expect(vis.atlasVisible).toBe(true);
        expect(vis.workspaceVisible).toBe(false);
        expect(vis.atlasRotateYDeg).toBeGreaterThan(15);
        sawFirstHalf = true;
      }
      if (p > 0.55 && p < 0.9) {
        expect(vis.atlasVisible).toBe(false);
        expect(vis.workspaceVisible).toBe(true);
        expect(vis.workspaceRotateYDeg).toBeLessThan(-10);
        sawSecondHalf = true;
      }
    }

    expect(sawFirstHalf).toBe(true);
    expect(sawSecondHalf).toBe(true);
  });
});
