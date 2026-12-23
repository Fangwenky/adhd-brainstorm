import { describe, expect, it } from "vitest";
import { atlasNodeHitRadius } from "../components/SpatialApp.js";
import {
  computeReleaseVelocity,
  createCamera,
  fitBoundsToCamera,
  screenToWorld,
  stepCameraInertia,
  worldToScreen,
  zoomAtPoint,
} from "./camera.js";
import {
  classifyPointerGesture,
  classifySafariGesture,
  classifyWheelGesture,
  shouldAllowNativeWheelScroll,
} from "./gestures.js";
import { clamp, sanitizeDt, sanitizeZoom } from "./math.js";

describe("Camera transforms & Gesture classifier", () => {
  it("round-trips world <-> screen coordinates accurately", () => {
    const cam = createCamera(320, -145, 1.35);
    const screen = worldToScreen(cam, 128.5, -42.25);
    const back = screenToWorld(cam, screen.x, screen.y);

    expect(back.x).toBeCloseTo(128.5, 6);
    expect(back.y).toBeCloseTo(-42.25, 6);
  });

  it("anchors pinch-zoom cleanly around the cursor position", () => {
    const cam = createCamera(400, 300, 0.9);
    const cursorX = 620;
    const cursorY = 240;

    const worldBefore = screenToWorld(cam, cursorX, cursorY);
    zoomAtPoint(cam, cursorX, cursorY, 1.4, 0.08, 2.5);
    const worldAfter = screenToWorld(cam, cursorX, cursorY);

    expect(cam.zoom).toBeCloseTo(1.26, 6);
    expect(worldAfter.x).toBeCloseTo(worldBefore.x, 5);
    expect(worldAfter.y).toBeCloseTo(worldBefore.y, 5);
  });

  it("computes inertial release velocity and decays pan inertia smoothly to zero", () => {
    const samples = [
      { x: 100, y: 100, timeMs: 1000 },
      { x: 160, y: 130, timeMs: 1060 },
    ];
    const vel = computeReleaseVelocity(samples, 1080, false);
    expect(vel.x).toBeCloseTo(1000, 2);
    expect(vel.y).toBeCloseTo(500, 2);

    // Reduced motion disables pan inertia
    expect(computeReleaseVelocity(samples, 1080, true)).toEqual({ x: 0, y: 0 });

    const cam = createCamera(0, 0, 1);
    cam.vx = vel.x;
    cam.vy = vel.y;

    for (let i = 0; i < 150; i += 1) {
      stepCameraInertia(cam, 1 / 60);
    }
    expect(cam.x).toBeGreaterThan(200);
    expect(cam.vx).toBe(0);
    expect(cam.vy).toBe(0);
  });

  it("classifies both plain mouse wheel and ctrlKey/metaKey pinch as smoothly damped cursor zoom, normalizing deltaMode and ignoring zero/horizontal noise", () => {
    // Standard 100px mouse-wheel notch (no ctrl/meta) -> crisp ~8-12% zoom step
    const wheelIn = classifyWheelGesture({
      deltaX: 0,
      deltaY: -100,
      ctrlKey: false,
      metaKey: false,
    });
    expect(wheelIn.kind).toBe("pinch_zoom");
    if (wheelIn.kind === "pinch_zoom") {
      expect(wheelIn.scaleFactor).toBeGreaterThanOrEqual(1.08);
      expect(wheelIn.scaleFactor).toBeLessThanOrEqual(1.13);
      expect(wheelIn.discrete).toBe(true);
    }

    const wheelOut = classifyWheelGesture({
      deltaX: 0,
      deltaY: 100,
      ctrlKey: false,
      metaKey: false,
    });
    expect(wheelOut.kind).toBe("pinch_zoom");
    if (wheelOut.kind === "pinch_zoom") {
      expect(wheelOut.scaleFactor).toBeGreaterThanOrEqual(0.88);
      expect(wheelOut.scaleFactor).toBeLessThanOrEqual(0.92);
    }

    // Fast flick is cleanly clamped so it never snaps instantaneously to min/max
    const fastFlick = classifyWheelGesture({
      deltaX: 0,
      deltaY: -2000,
      ctrlKey: false,
      metaKey: false,
    });
    expect(fastFlick.kind).toBe("pinch_zoom");
    if (fastFlick.kind === "pinch_zoom") {
      expect(fastFlick.scaleFactor).toBeLessThan(1.35);
      expect(fastFlick.scaleFactor).toBeGreaterThan(1.2);
    }

    // DOM_DELTA_LINE (1 -> *16) & DOM_DELTA_PAGE (2 -> *400) normalization
    const lineWheel = classifyWheelGesture({
      deltaX: 0,
      deltaY: -6,
      deltaMode: 1,
      ctrlKey: false,
      metaKey: false,
    });
    expect(lineWheel.kind).toBe("pinch_zoom");
    if (lineWheel.kind === "pinch_zoom") {
      expect(lineWheel.scaleFactor).toBeCloseTo(Math.exp(96 * 0.001), 6);
    }

    const pageWheel = classifyWheelGesture({
      deltaX: 0,
      deltaY: 1,
      deltaMode: 2,
      ctrlKey: false,
      metaKey: false,
    });
    expect(pageWheel.kind).toBe("pinch_zoom");
    if (pageWheel.kind === "pinch_zoom") {
      expect(pageWheel.scaleFactor).toBeLessThan(1);
    }

    // Pure horizontal trackpad micro-noise / zero deltaY -> noop
    expect(
      classifyWheelGesture({
        deltaX: 42,
        deltaY: 0,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toEqual({ kind: "noop" });

    const pinchIn = classifyWheelGesture({
      deltaX: 0,
      deltaY: -12,
      ctrlKey: true,
      metaKey: false,
    });
    expect(pinchIn.kind).toBe("pinch_zoom");
    if (pinchIn.kind === "pinch_zoom") {
      expect(pinchIn.scaleFactor).toBeGreaterThan(1);
    }

    const pinchOut = classifyWheelGesture({
      deltaX: 0,
      deltaY: 12,
      ctrlKey: false,
      metaKey: true,
    });
    expect(pinchOut.kind).toBe("pinch_zoom");
    if (pinchOut.kind === "pinch_zoom") {
      expect(pinchOut.scaleFactor).toBeLessThan(1);
    }
  });

  it("classifies Option/Alt + drag as graph rotation and extracts Safari gesture deltas", () => {
    expect(classifyPointerGesture({ altKey: true, hitNodeId: "ws-1" })).toEqual({
      kind: "rotate_graph",
    });
    expect(classifyPointerGesture({ altKey: false, hitNodeId: "ws-1" })).toEqual({
      kind: "drag_node",
      nodeId: "ws-1",
    });
    expect(classifyPointerGesture({ altKey: false, hitNodeId: null })).toEqual({
      kind: "pan_canvas",
    });

    const safari = classifySafariGesture(1.0, 1.25, 10, 25);
    expect(safari.scaleFactor).toBeCloseTo(1.25, 6);
    expect(safari.rotationDeltaRad).toBeCloseTo((15 * Math.PI) / 180, 6);
  });

  it("guards clamp, camera transforms, zoomAtPoint, and inertia against NaN, Infinity, and zoom <= 0", () => {
    expect(clamp(Number.NaN, 0, 10)).toBe(0);
    expect(clamp(Number.POSITIVE_INFINITY, 0, 10)).toBe(10);
    expect(clamp(Number.NEGATIVE_INFINITY, 0, 10)).toBe(0);
    expect(sanitizeDt(Number.NaN, 0.05)).toBe(0);
    expect(sanitizeDt(Number.POSITIVE_INFINITY, 0.05)).toBe(0);
    expect(sanitizeDt(-0.2, 0.05)).toBe(0);
    expect(sanitizeZoom(0)).toBeGreaterThan(0);
    expect(sanitizeZoom(-5)).toBeGreaterThan(0);
    expect(sanitizeZoom(Number.NaN)).toBe(1);

    const zeroZoomCam = { x: 100, y: 50, zoom: 0, vx: 100, vy: 100 };
    const worldPt = screenToWorld(zeroZoomCam, 200, 150);
    expect(Number.isFinite(worldPt.x)).toBe(true);
    expect(Number.isFinite(worldPt.y)).toBe(true);

    const screenPt = worldToScreen({ ...zeroZoomCam, zoom: -3 }, 10, 20);
    expect(Number.isFinite(screenPt.x)).toBe(true);
    expect(Number.isFinite(screenPt.y)).toBe(true);

    const zoomed = zoomAtPoint(zeroZoomCam, 300, 200, Number.NaN, 0.08, 2.5);
    expect(Number.isFinite(zoomed)).toBe(true);
    expect(zoomed).toBeGreaterThanOrEqual(0.08);
    expect(Number.isFinite(zeroZoomCam.x)).toBe(true);
    expect(Number.isFinite(zeroZoomCam.y)).toBe(true);

    expect(stepCameraInertia(zeroZoomCam, Number.NaN)).toBe(false);
    expect(stepCameraInertia(zeroZoomCam, Number.POSITIVE_INFINITY)).toBe(false);
    expect(stepCameraInertia(zeroZoomCam, -0.1)).toBe(false);
    expect(Number.isFinite(zeroZoomCam.x)).toBe(true);
    expect(Number.isFinite(zeroZoomCam.vx)).toBe(true);

    const fit = fitBoundsToCamera(
      { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      1280,
      800,
      Number.NaN,
    );
    expect(Number.isFinite(fit.zoom)).toBe(true);
    expect(fit.zoom).toBeGreaterThan(0);
  });

  it("aligns macro graph hit radius with sub-linear visual radius Math.max(r * sqrt(zoom) + 6, 14)", () => {
    expect(atlasNodeHitRadius(10, 4)).toBeCloseTo(10 * Math.sqrt(4) + 6, 6);
    expect(atlasNodeHitRadius(10, 0.25)).toBe(14);
    expect(atlasNodeHitRadius(16, 0.64)).toBeCloseTo(16 * Math.sqrt(0.64) + 6, 6);
  });

  it("[v0.6.1 R2 P1-3] debounces horizontal-dominant non-pinch trackpad swipes as noop and allows horizontal native scroll inside wide card tables/code blocks", () => {
    // Non-pinch horizontal swipe (|deltaX| > |deltaY| * 1.5) -> noop
    expect(
      classifyWheelGesture({
        deltaX: 30,
        deltaY: 10,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toEqual({ kind: "noop" });
    expect(
      classifyWheelGesture({
        deltaX: -48,
        deltaY: -12,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toEqual({ kind: "noop" });

    // Vertical-dominant wheel with minor horizontal noise STILL zooms cleanly
    const mostlyVertical = classifyWheelGesture({
      deltaX: 12,
      deltaY: -100,
      ctrlKey: false,
      metaKey: false,
    });
    expect(mostlyVertical.kind).toBe("pinch_zoom");

    // Pinch (ctrlKey / metaKey) with horizontal delta STILL zooms
    const pinchWithX = classifyWheelGesture({
      deltaX: 40,
      deltaY: -10,
      ctrlKey: true,
      metaKey: false,
    });
    expect(pinchWithX.kind).toBe("pinch_zoom");

    // Horizontally scrollable .md__table-wrap inside a .card allows deltaX and shiftKey+deltaY
    const card = document.createElement("article");
    card.className = "card";
    const mdTableWrap = document.createElement("div");
    mdTableWrap.className = "md__table-wrap";
    const td = document.createElement("td");
    mdTableWrap.appendChild(td);
    card.appendChild(mdTableWrap);
    document.body.appendChild(card);

    Object.defineProperty(mdTableWrap, "scrollHeight", { value: 100, configurable: true });
    Object.defineProperty(mdTableWrap, "clientHeight", { value: 100, configurable: true });
    Object.defineProperty(mdTableWrap, "scrollWidth", { value: 640, configurable: true });
    Object.defineProperty(mdTableWrap, "clientWidth", { value: 260, configurable: true });

    // Pure vertical scroll over horizontally-only scrollable table -> still zooms canvas
    expect(shouldAllowNativeWheelScroll(td, { deltaX: 0, deltaY: -100, shiftKey: false })).toBe(
      false,
    );
    // Horizontal wheel (deltaX) -> passes through to native horizontal scroll
    expect(shouldAllowNativeWheelScroll(td, { deltaX: 40, deltaY: 0, shiftKey: false })).toBe(true);
    // Shift + vertical wheel -> passes through to native horizontal scroll
    expect(shouldAllowNativeWheelScroll(td, { deltaX: 0, deltaY: 80, shiftKey: true })).toBe(true);

    // Custom overflow-x: auto container inside card also passes through
    const customBox = document.createElement("div");
    customBox.style.overflowX = "auto";
    const customChild = document.createElement("span");
    customBox.appendChild(customChild);
    card.appendChild(customBox);
    Object.defineProperty(customBox, "scrollHeight", { value: 80, configurable: true });
    Object.defineProperty(customBox, "clientHeight", { value: 80, configurable: true });
    Object.defineProperty(customBox, "scrollWidth", { value: 520, configurable: true });
    Object.defineProperty(customBox, "clientWidth", { value: 220, configurable: true });
    expect(
      shouldAllowNativeWheelScroll(customChild, { deltaX: -24, deltaY: 0, shiftKey: false }),
    ).toBe(true);

    card.remove();
  });
});
