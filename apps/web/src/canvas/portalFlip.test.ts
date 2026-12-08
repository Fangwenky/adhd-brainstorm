import { describe, expect, it } from "vitest";
import { OverPullController, PortalFlipController } from "./portalFlip.js";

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

  it("settles enter within <= 600ms (including 90ms press) and exit within <= 480ms at 1% budget", () => {
    const controller = new PortalFlipController();
    controller.startEnter("ws-hub-0", 0);

    let nowMs = 0;
    const dtMs = 1000 / 60;
    while (controller.getMode() !== "workspace" && nowMs < 1000) {
      nowMs += dtMs;
      controller.step(dtMs / 1000, nowMs);
    }
    expect(controller.getMode()).toBe("workspace");
    expect(nowMs).toBeLessThanOrEqual(600);

    const exitStartMs = nowMs;
    controller.startExit();
    while (controller.getMode() !== "atlas" && nowMs - exitStartMs < 1000) {
      nowMs += dtMs;
      controller.step(dtMs / 1000, nowMs);
    }
    expect(controller.getMode()).toBe("atlas");
    expect(nowMs - exitStartMs).toBeLessThanOrEqual(480);
  });

  it("handles duplicate startEnter, cancel during 90ms prep, and exiting -> entering mid-flight reversal", () => {
    const controller = new PortalFlipController();
    controller.startEnter("ws-hub-0", 0);
    controller.step(1 / 60, 45);
    expect(controller.isPressActive()).toBe(true);

    // Cancel during 90ms prep clears press state cleanly
    const canceledNodeId = controller.startExit();
    expect(canceledNodeId).toBe("ws-hub-0");
    expect(controller.getMode()).toBe("atlas");
    expect(controller.isPressActive()).toBe(false);
    const postCancelStep = controller.step(1 / 60, 62);
    expect(postCancelStep.clearedPressNodeId).toBe("ws-hub-0");
    expect(postCancelStep.pressFactor).toBe(0);

    // Advance into entering motion, then verify duplicate startEnter on same node is a no-op
    controller.startEnter("ws-hub-0", 100);
    let nowMs = 200;
    for (let i = 0; i < 8; i += 1) {
      nowMs += 16.67;
      controller.step(1 / 60, nowMs);
    }
    const progressBeforeDup = controller.getProgress();
    const velBeforeDup = controller.getVelocity();
    expect(progressBeforeDup).toBeGreaterThan(0.15);

    controller.startEnter("ws-hub-0", nowMs);
    expect(controller.getProgress()).toBe(progressBeforeDup);
    expect(controller.getVelocity()).toBe(velBeforeDup);
    expect(controller.isPressActive()).toBe(false);

    // Reverse entering -> exiting, then reverse exiting -> entering smoothly without snapping
    controller.startExit();
    expect(controller.getMode()).toBe("exiting");
    for (let i = 0; i < 6; i += 1) {
      nowMs += 16.67;
      controller.step(1 / 60, nowMs);
    }
    const progressMidExit = controller.getProgress();
    const velMidExit = controller.getVelocity();
    expect(progressMidExit).toBeGreaterThan(0.05);

    controller.startEnter("ws-hub-0", nowMs);
    expect(controller.getMode()).toBe("entering");
    expect(controller.getProgress()).toBe(progressMidExit);
    expect(controller.getVelocity()).toBe(velMidExit);

    for (let i = 0; i < 60 && controller.getMode() !== "workspace"; i += 1) {
      nowMs += 16.67;
      controller.step(1 / 60, nowMs);
    }
    expect(controller.getMode()).toBe("workspace");
    expect(controller.getProgress()).toBe(1);
  });

  it("guards against NaN, Infinity, and negative dt without poisoning state", () => {
    const controller = new PortalFlipController();
    controller.startEnter("ws-hub-0", Number.NaN);
    controller.step(Number.NaN, Number.NaN);
    controller.step(Number.POSITIVE_INFINITY, 120);
    controller.step(Number.NEGATIVE_INFINITY, 140);
    controller.step(-0.5, 160);

    expect(Number.isFinite(controller.getProgress())).toBe(true);
    expect(Number.isFinite(controller.getVelocity())).toBe(true);
    const vis = controller.computeVisualState(
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -5,
      Number.NaN,
      0,
    );
    expect(vis.portalClipPath.includes("NaN")).toBe(false);
    expect(vis.transformOrigin.includes("NaN")).toBe(false);
  });

  it("expands rounded-rect inset clip-path from document card with zero pause when Zoom-to-Dive commits (Spec §3.1 & §7 #9)", () => {
    const controller = new PortalFlipController();
    controller.startEnter("ws-hub-0", 1000, { initialVelocity: 2, skipPress: true });
    expect(controller.isPressActive()).toBe(false);
    expect(controller.getVelocity()).toBe(2);

    // First frame immediately advances progress (zero press pause!)
    controller.step(1 / 60, 1016.67);
    expect(controller.getProgress()).toBeGreaterThan(0.03);

    const cardRect = { x: 420, y: 280, w: 180, h: 64, r: 24 };
    const vis = controller.computeVisualState(510, 312, 12, 1280, 800, cardRect);
    expect(vis.portalClipPath).toMatch(
      /^inset\([\d.]+px [\d.]+px [\d.]+px [\d.]+px round [\d.]+px\)$/,
    );

    let now = 1016.67;
    for (let i = 0; i < 60 && controller.getMode() !== "workspace"; i += 1) {
      now += 16.67;
      controller.step(1 / 60, now);
    }
    expect(controller.getMode()).toBe("workspace");
    expect(controller.computeVisualState(510, 312, 12, 1280, 800, cardRect).clearTransforms).toBe(
      true,
    );
  });
});

describe("OverPullController rubber spring (k=260, c=32)", () => {
  it("rebounds smoothly to 0 after gesture end and after 150ms idle, hiding the pinch-return hint", () => {
    const ctrl = new OverPullController();

    // Feed partial over-pull below commit threshold (0.35) -> hint becomes visible
    expect(ctrl.addInput(0.18, 1000)).toBe(false);
    expect(ctrl.getValue()).toBeCloseTo(0.18, 5);
    expect(ctrl.getHintOpacity()).toBeGreaterThan(0.5);

    // Before 150ms idle, holds value waiting for continued pinch
    ctrl.step(1 / 60, 1100);
    expect(ctrl.getValue()).toBeCloseTo(0.18, 5);

    // After 150ms idle without pinch input, rubber spring drives overPull smoothly back to 0
    let nowMs = 1150;
    let prevVal = ctrl.getValue();
    let sawSmoothDecay = false;
    for (let i = 0; i < 45; i += 1) {
      nowMs += 16.67;
      const nextVal = ctrl.step(1 / 60, nowMs);
      expect(nextVal).toBeGreaterThanOrEqual(0);
      expect(nextVal).toBeLessThanOrEqual(prevVal + 1e-4);
      if (nextVal > 0 && nextVal < 0.16) {
        sawSmoothDecay = true;
      }
      prevVal = nextVal;
    }
    expect(sawSmoothDecay).toBe(true);
    expect(ctrl.getValue()).toBe(0);
    expect(ctrl.getHintOpacity()).toBe(0);

    // Gesture end triggers immediate rebound without waiting 150ms
    expect(ctrl.addInput(0.22, 2000)).toBe(false);
    expect(ctrl.getHintOpacity()).toBeGreaterThan(0.8);
    ctrl.endGesture();
    const afterOneFrame = ctrl.step(1 / 60, 2016);
    expect(afterOneFrame).toBeLessThan(0.22);
    for (let i = 0; i < 45; i += 1) {
      ctrl.step(1 / 60, 2032 + i * 16.67);
    }
    expect(ctrl.getValue()).toBe(0);
    expect(ctrl.getHintOpacity()).toBe(0);
  });
});
