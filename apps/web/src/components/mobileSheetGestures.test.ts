import { describe, expect, it } from "vitest";
import {
  clampSheetDragHeightPx,
  computeMobileHalfCardCenterY,
  computeSheetSnapHeightPx,
  computeSheetVelocityPxPerSec,
  MOBILE_SHEET_METRICS,
  resolveSheetRelease,
  shouldAnimateSheetSnap,
  shouldDismissLeftDrawerSwipe,
} from "./mobileSheetGestures.js";

describe("mobileSheetGestures pure math (v0.5-M2)", () => {
  it("computes half (56dvh) and full (min(92dvh, vvh - sat - 8px)) detent heights", () => {
    expect(computeSheetSnapHeightPx("half", 800, 0)).toBe(448);
    expect(computeSheetSnapHeightPx("full", 800, 0)).toBe(736);

    // Safe-area inset top caps full height when 92dvh would intrude into status bar + 8px gap
    expect(computeSheetSnapHeightPx("full", 600, 80)).toBe(512);
    expect(computeSheetSnapHeightPx("half", 600, 80)).toBe(336);
  });

  it("clamps live drag height between drag floor and full ceiling", () => {
    expect(clampSheetDragHeightPx(20, 800, 0)).toBe(MOBILE_SHEET_METRICS.minDragHeightPx);
    expect(clampSheetDragHeightPx(999, 800, 0)).toBe(736);
    expect(clampSheetDragHeightPx(500, 800, 0)).toBe(500);
    expect(clampSheetDragHeightPx(Number.NaN, 800, 0)).toBe(MOBILE_SHEET_METRICS.minDragHeightPx);
  });

  it("resolves upward fling (> 800px/s upward) to full snap", () => {
    expect(
      resolveSheetRelease({
        startSnap: "half",
        currentHeightPx: 420,
        viewportHeight: 800,
        velocityYPxPerSec: -850,
      }),
    ).toBe("full");

    expect(
      resolveSheetRelease({
        startSnap: "full",
        currentHeightPx: 500,
        viewportHeight: 800,
        velocityYPxPerSec: -1200,
      }),
    ).toBe("full");
  });

  it("resolves downward fling (> 800px/s downward) by stepping down one detent (full -> half, half -> close)", () => {
    expect(
      resolveSheetRelease({
        startSnap: "full",
        currentHeightPx: 680,
        viewportHeight: 800,
        velocityYPxPerSec: 900,
      }),
    ).toBe("half");

    expect(
      resolveSheetRelease({
        startSnap: "half",
        currentHeightPx: 430,
        viewportHeight: 800,
        velocityYPxPerSec: 900,
      }),
    ).toBe("close");
  });

  it("closes when released below 35dvh threshold without fast fling, else snaps to nearest detent", () => {
    // 35% of 800 = 280px
    expect(
      resolveSheetRelease({
        startSnap: "half",
        currentHeightPx: 279,
        viewportHeight: 800,
        velocityYPxPerSec: 100,
      }),
    ).toBe("close");

    // At 280px (not below 35dvh), nearest detent is half (448 vs 736)
    expect(
      resolveSheetRelease({
        startSnap: "half",
        currentHeightPx: 280,
        viewportHeight: 800,
        velocityYPxPerSec: 0,
      }),
    ).toBe("half");

    // Midpoint between 448 and 736 is 592
    expect(
      resolveSheetRelease({
        startSnap: "half",
        currentHeightPx: 590,
        viewportHeight: 800,
        velocityYPxPerSec: 0,
      }),
    ).toBe("half");

    expect(
      resolveSheetRelease({
        startSnap: "half",
        currentHeightPx: 595,
        viewportHeight: 800,
        velocityYPxPerSec: 0,
      }),
    ).toBe("full");
  });

  it("computes vertical pointer velocity accurately over trailing 120ms window", () => {
    expect(computeSheetVelocityPxPerSec([])).toBe(0);
    expect(computeSheetVelocityPxPerSec([{ y: 100, t: 1000 }])).toBe(0);

    const downwardFast = computeSheetVelocityPxPerSec(
      [
        { y: 100, t: 1000 },
        { y: 150, t: 1050 },
        { y: 220, t: 1100 },
      ],
      1100,
    );
    expect(downwardFast).toBe(1200);

    const upwardFast = computeSheetVelocityPxPerSec(
      [
        { y: 400, t: 2000 },
        { y: 280, t: 2100 },
      ],
      2100,
    );
    expect(upwardFast).toBe(-1200);
  });

  it("disables snap animation under prefers-reduced-motion", () => {
    expect(shouldAnimateSheetSnap(false)).toBe(true);
    expect(shouldAnimateSheetSnap(true)).toBe(false);
  });

  it("centers card vertically in visible canvas strip between 48px topbar (+ sat) and half sheet top", () => {
    // vh = 800, sat = 24 -> top = 72, halfHeight = 448 -> bottom = 352 -> center = 212
    expect(computeMobileHalfCardCenterY(800, 24, 48)).toBe(212);
    // vh = 844, sat = 0 -> top = 48, halfHeight = 473 -> bottom = 371 -> center = 210
    expect(computeMobileHalfCardCenterY(844, 0, 48)).toBe(210);
  });

  it("evaluates left drawer swipe dismissal threshold (dx < -64px or velocity < -500px/s)", () => {
    expect(shouldDismissLeftDrawerSwipe(-30, -100)).toBe(false);
    expect(shouldDismissLeftDrawerSwipe(-65, -50)).toBe(true);
    expect(shouldDismissLeftDrawerSwipe(-20, -520)).toBe(true);
    expect(shouldDismissLeftDrawerSwipe(80, 600)).toBe(false);
  });
});
