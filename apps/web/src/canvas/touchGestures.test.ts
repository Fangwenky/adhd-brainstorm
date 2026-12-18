import { describe, expect, it } from "vitest";
import { createCamera } from "./camera.js";
import type { RoutedEdge } from "./edgeRouting.js";
import {
  applyPinchCameraStep,
  computePinchCameraStep,
  hitTestTouchEdge,
  LONG_PRESS_MS,
  TOUCH_GESTURE_METRICS,
  TouchGestureController,
} from "./touchGestures.js";

describe("touchGestures pure multi-touch state machine", () => {
  it("exports unified reconciled thresholds (LONG_PRESS_MS=300, tapSlop=8, edgeTapHit=18)", () => {
    expect(LONG_PRESS_MS).toBe(300);
    expect(TOUCH_GESTURE_METRICS.longPressMs).toBe(300);
    expect(TOUCH_GESTURE_METRICS.tapSlopPx).toBe(8);
    expect(TOUCH_GESTURE_METRICS.edgeTapHitPx).toBe(18);
    expect(TOUCH_GESTURE_METRICS.minPinchDistPx).toBe(12);
    expect(TOUCH_GESTURE_METRICS.minPinchStepScale).toBe(0.7);
    expect(TOUCH_GESTURE_METRICS.maxPinchStepScale).toBe(1.45);
  });

  it("handles single-finger canvas pan from blank canvas with inertial history and blank tap detection", () => {
    const ctrl = new TouchGestureController();

    expect(ctrl.pointerDown({ pointerId: 1, x: 100, y: 100, timeMs: 0, cardId: null })).toEqual({
      type: "pan_start",
    });
    expect(ctrl.getSnapshot().phase).toBe("single_pan");

    const move1 = ctrl.pointerMove({ pointerId: 1, x: 130, y: 120, timeMs: 16 });
    expect(move1).toEqual({
      type: "pan_move",
      dx: 30,
      dy: 20,
      cancelLongPress: false,
      promotedFromCard: false,
    });

    const move2 = ctrl.pointerMove({ pointerId: 1, x: 170, y: 150, timeMs: 32 });
    expect(move2).toEqual({
      type: "pan_move",
      dx: 40,
      dy: 30,
      cancelLongPress: false,
      promotedFromCard: false,
    });

    const end = ctrl.pointerUp({ pointerId: 1, x: 170, y: 150, timeMs: 36 });
    expect(end.type).toBe("pan_end");
    if (end.type === "pan_end") {
      expect(end.history.length).toBeGreaterThanOrEqual(2);
    }
    expect(ctrl.getSnapshot().phase).toBe("idle");

    // Stationary blank tap (< 8px)
    ctrl.pointerDown({ pointerId: 2, x: 200, y: 200, timeMs: 100, cardId: null });
    ctrl.pointerMove({ pointerId: 2, x: 203, y: 204, timeMs: 120 });
    const tap1 = ctrl.pointerUp({ pointerId: 2, x: 203, y: 204, timeMs: 140 });
    expect(tap1).toEqual({ type: "blank_tap", x: 203, y: 204, isDoubleTap: false });

    // Second blank tap within 300ms & 24px -> double tap
    ctrl.pointerDown({ pointerId: 3, x: 210, y: 208, timeMs: 250, cardId: null });
    const tap2 = ctrl.pointerUp({ pointerId: 3, x: 210, y: 208, timeMs: 280 });
    expect(tap2).toEqual({ type: "blank_tap", x: 210, y: 208, isDoubleTap: true });
  });

  it("promotes single-finger movement >= 8px on a card BEFORE 300ms directly into smooth canvas pan", () => {
    const ctrl = new TouchGestureController();

    expect(ctrl.pointerDown({ pointerId: 1, x: 50, y: 50, timeMs: 0, cardId: "card-a" })).toEqual({
      type: "card_pending",
      cardId: "card-a",
      scheduleLongPressMs: 300,
    });

    // Sub-threshold jitter stays pending
    expect(ctrl.pointerMove({ pointerId: 1, x: 54, y: 53, timeMs: 40 })).toEqual({ type: "noop" });
    expect(ctrl.getSnapshot().phase).toBe("card_pending");

    // Moving >= 8px before 300ms cancels long-press and pans the canvas instead of dragging the card
    const promote = ctrl.pointerMove({ pointerId: 1, x: 60, y: 50, timeMs: 80 });
    expect(promote).toEqual({
      type: "pan_move",
      dx: 10,
      dy: 0,
      cancelLongPress: true,
      promotedFromCard: true,
    });
    expect(ctrl.getSnapshot().phase).toBe("single_pan");

    // Late long-press callback is safely ignored
    expect(ctrl.triggerLongPress()).toEqual({ type: "noop" });

    // Lifting ends pan (never emits card_tap)
    const up = ctrl.pointerUp({ pointerId: 1, x: 80, y: 50, timeMs: 110 });
    expect(up.type).toBe("pan_end");
    expect(ctrl.getSnapshot().phase).toBe("idle");
  });

  it("emits immediate card_tap on short tap (< 300ms && < 8px) and detects double-tap", () => {
    const ctrl = new TouchGestureController();

    ctrl.pointerDown({ pointerId: 1, x: 100, y: 100, timeMs: 0, cardId: "note-1" });
    ctrl.pointerMove({ pointerId: 1, x: 103, y: 102, timeMs: 50 });
    const tap1 = ctrl.pointerUp({ pointerId: 1, x: 103, y: 102, timeMs: 90 });
    expect(tap1).toEqual({
      type: "card_tap",
      cardId: "note-1",
      isDoubleTap: false,
      x: 103,
      y: 102,
      cancelLongPress: true,
    });

    ctrl.pointerDown({ pointerId: 2, x: 106, y: 104, timeMs: 220, cardId: "note-1" });
    const tap2 = ctrl.pointerUp({ pointerId: 2, x: 106, y: 104, timeMs: 250 });
    expect(tap2).toEqual({
      type: "card_tap",
      cardId: "note-1",
      isDoubleTap: true,
      x: 106,
      y: 104,
      cancelLongPress: true,
    });
  });

  it("long-press (>= 300ms stationary) -> lift without moving emits card_longpress_action", () => {
    const ctrl = new TouchGestureController();

    ctrl.pointerDown({ pointerId: 1, x: 120, y: 180, timeMs: 0, cardId: "note-2" });
    expect(ctrl.triggerLongPress()).toEqual({
      type: "card_lifted",
      cardId: "note-2",
    });
    expect(ctrl.getSnapshot().phase).toBe("card_longpress_lifted");

    // Micro-jitter (< 8px) stays lifted without dragging
    expect(ctrl.pointerMove({ pointerId: 1, x: 123, y: 182, timeMs: 340 })).toEqual({
      type: "noop",
    });

    // Lift without moving emits action bar trigger
    expect(ctrl.pointerUp({ pointerId: 1, x: 123, y: 182, timeMs: 360 })).toEqual({
      type: "card_longpress_action",
      cardId: "note-2",
      x: 123,
      y: 182,
    });
    expect(ctrl.getSnapshot().phase).toBe("idle");
  });

  it("long-press (>= 300ms) -> move drags card smoothly and commits once on pointerup", () => {
    const ctrl = new TouchGestureController();

    ctrl.pointerDown({ pointerId: 1, x: 100, y: 100, timeMs: 0, cardId: "note-3" });
    expect(ctrl.triggerLongPress()).toEqual({ type: "card_lifted", cardId: "note-3" });

    expect(ctrl.pointerMove({ pointerId: 1, x: 120, y: 115, timeMs: 330 })).toEqual({
      type: "card_drag_start",
      cardId: "note-3",
      dx: 20,
      dy: 15,
      clientX: 120,
      clientY: 115,
    });
    expect(ctrl.getSnapshot().phase).toBe("card_longpress_drag");

    expect(ctrl.pointerMove({ pointerId: 1, x: 160, y: 145, timeMs: 360 })).toEqual({
      type: "card_drag_move",
      cardId: "note-3",
      dx: 60,
      dy: 45,
      clientX: 160,
      clientY: 145,
    });

    expect(ctrl.pointerUp({ pointerId: 1, x: 165, y: 150, timeMs: 400 })).toEqual({
      type: "card_drag_commit",
      cardId: "note-3",
      dx: 65,
      dy: 50,
      clientX: 165,
      clientY: 150,
    });
    expect(ctrl.getSnapshot().phase).toBe("idle");
  });

  it("transitions from card drag to two-finger pinch zoom and requests rollback of uncommitted drag", () => {
    const ctrl = new TouchGestureController();

    ctrl.pointerDown({ pointerId: 1, x: 100, y: 100, timeMs: 0, cardId: "note-4" });
    ctrl.triggerLongPress();
    ctrl.pointerMove({ pointerId: 1, x: 130, y: 120, timeMs: 320 });
    expect(ctrl.getSnapshot().phase).toBe("card_longpress_drag");

    // Second finger lands anywhere -> cancels/rolls back card drag and starts pinch
    expect(ctrl.pointerDown({ pointerId: 2, x: 230, y: 120, timeMs: 340, cardId: null })).toEqual({
      type: "pinch_start",
      cancelLongPress: false,
      rollbackCardId: "note-4",
    });
    expect(ctrl.getSnapshot().phase).toBe("pinch_zoom");
  });

  it("computes two-finger midpoint pinch zoom + pan with [0.70, 1.45] clamping and minPinchDistPx=12 guard", () => {
    // 1. Standard zoom-in + midpoint pan
    const step = computePinchCameraStep(
      { x: 100, y: 200 },
      { x: 200, y: 200 },
      { x: 90, y: 220 },
      { x: 230, y: 220 },
    );
    // prevDist = 100, nextDist = 140 => scaleFactor = 1.4
    expect(step.scaleFactor).toBeCloseTo(1.4, 5);
    expect(step.prevMid).toEqual({ x: 150, y: 200 });
    expect(step.nextMid).toEqual({ x: 160, y: 220 });
    expect(step.dx).toBeCloseTo(10, 5);
    expect(step.dy).toBeCloseTo(20, 5);

    const cam = createCamera(0, 0, 1);
    cam.vx = 500;
    cam.vy = -300;
    applyPinchCameraStep(cam, step, 0.25, 3.0);
    // World point under prevMid (150, 200) should now land at nextMid (160, 220)
    expect(150 * cam.zoom + cam.x).toBeCloseTo(160, 4);
    expect(200 * cam.zoom + cam.y).toBeCloseTo(220, 4);
    expect(cam.zoom).toBeCloseTo(1.4, 5);
    expect(cam.vx).toBe(0);
    expect(cam.vy).toBe(0);

    // 2. Upper clamp 1.45 & lower clamp 0.70
    const hugeZoomIn = computePinchCameraStep(
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 0, y: 0 },
      { x: 200, y: 0 },
    );
    expect(hugeZoomIn.scaleFactor).toBe(1.45);

    const hugeZoomOut = computePinchCameraStep(
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 0, y: 0 },
      { x: 20, y: 0 },
    );
    expect(hugeZoomOut.scaleFactor).toBe(0.7);

    // 3. Guard against coincident fingers (< 12px) -> scaleFactor = 1, translation still preserved
    const tinyDist = computePinchCameraStep(
      { x: 100, y: 100 },
      { x: 105, y: 100 },
      { x: 110, y: 120 },
      { x: 150, y: 120 },
    );
    expect(tinyDist.scaleFactor).toBe(1);
    expect(tinyDist.dx).toBeCloseTo(27.5, 5);
    expect(tinyDist.dy).toBeCloseTo(20, 5);
  });

  it("handles 2->1 finger release with zero camera jump and smooth pan continuation", () => {
    const ctrl = new TouchGestureController();

    ctrl.pointerDown({ pointerId: 1, x: 100, y: 200, timeMs: 0, cardId: "card-1" });
    const pinchStart = ctrl.pointerDown({
      pointerId: 2,
      x: 200,
      y: 200,
      timeMs: 10,
      cardId: "card-2",
    });
    expect(pinchStart).toEqual({
      type: "pinch_start",
      cancelLongPress: true,
      rollbackCardId: null,
    });

    const pinchMove = ctrl.pointerMove({ pointerId: 2, x: 240, y: 200, timeMs: 26 });
    expect(pinchMove.type).toBe("pinch_move");
    if (pinchMove.type === "pinch_move") {
      expect(pinchMove.step.scaleFactor).toBeCloseTo(1.4, 5);
    }

    // Finger 2 lifts -> remaining finger 1 is re-anchored at (100, 200) with zero velocity
    expect(ctrl.pointerUp({ pointerId: 2, x: 240, y: 200, timeMs: 40 })).toEqual({
      type: "pinch_release_settle",
    });
    expect(ctrl.getSnapshot().phase).toBe("pinch_release_settle");

    // Finger 1 moves by (+5, +3) -> pan delta is EXACTLY (+5, +3), zero jump from finger 2's old position!
    const followMove = ctrl.pointerMove({ pointerId: 1, x: 105, y: 203, timeMs: 56 });
    expect(followMove).toEqual({
      type: "pan_move",
      dx: 5,
      dy: 3,
      cancelLongPress: false,
      promotedFromCard: false,
    });
    expect(ctrl.getSnapshot().phase).toBe("single_pan");

    // Lifting finger 1 returns to idle
    const up = ctrl.pointerUp({ pointerId: 1, x: 105, y: 203, timeMs: 70 });
    expect(up.type).toBe("pan_end");
    expect(ctrl.getSnapshot().phase).toBe("idle");
  });

  it("clears pointer pool and rolls back uncommitted drag cleanly on cancelAll (pointercancel / blur / visibilitychange)", () => {
    const ctrl = new TouchGestureController();

    ctrl.pointerDown({ pointerId: 1, x: 100, y: 100, timeMs: 0, cardId: "card-x" });
    ctrl.triggerLongPress();
    ctrl.pointerMove({ pointerId: 1, x: 140, y: 150, timeMs: 350 });

    const cancelled = ctrl.cancelAll();
    expect(cancelled).toEqual({
      type: "cancelled",
      cancelLongPress: false,
      rollbackCardId: "card-x",
    });
    expect(ctrl.getSnapshot()).toEqual({
      phase: "idle",
      activePointerCount: 0,
      targetCardId: null,
    });
    expect(ctrl.isActive()).toBe(false);
  });

  it("hitTestTouchEdge uses 18px touch hit radius and picks the nearest curve", () => {
    const edgeA: RoutedEdge = {
      id: "edge-a",
      sourceId: "n1",
      targetId: "n2",
      sides: ["r", "l"],
      curve: [0, 100, 50, 100, 150, 100, 200, 100],
      mid: [100, 100],
      start: [0, 100],
      end: [200, 100],
      hasSourceAnchorDot: false,
    };
    const edgeB: RoutedEdge = {
      id: "edge-b",
      sourceId: "n1",
      targetId: "n3",
      sides: ["r", "l"],
      curve: [0, 130, 50, 130, 150, 130, 200, 130],
      mid: [100, 130],
      start: [0, 130],
      end: [200, 130],
      hasSourceAnchorDot: false,
    };

    // 17px away from edgeA -> hits edgeA (desktop 6px would miss!)
    expect(hitTestTouchEdge([edgeA, edgeB], 100, 83)?.id).toBe("edge-a");
    // 19px away from edgeA -> misses
    expect(hitTestTouchEdge([edgeA, edgeB], 100, 81)).toBeNull();
    // Between edgeA (y=100) and edgeB (y=130) at y=120 -> closer to edgeB (10px vs 20px)
    expect(hitTestTouchEdge([edgeA, edgeB], 100, 120)?.id).toBe("edge-b");
  });

  it("[P2-5] ignores duplicate pointerId on pointerDown instead of entering a broken 1-finger pinch", () => {
    const ctrl = new TouchGestureController();
    expect(ctrl.pointerDown({ pointerId: 7, x: 100, y: 100, timeMs: 0, cardId: "note-1" })).toEqual(
      {
        type: "card_pending",
        cardId: "note-1",
        scheduleLongPressMs: 300,
      },
    );

    // Duplicate pointerDown with the SAME pointerId must NOT enter pinch_zoom!
    expect(
      ctrl.pointerDown({ pointerId: 7, x: 102, y: 101, timeMs: 10, cardId: "note-1" }),
    ).toEqual({ type: "noop" });
    expect(ctrl.getSnapshot()).toEqual({
      phase: "card_pending",
      activePointerCount: 1,
      targetCardId: "note-1",
    });
  });

  it("[Round3 P2-1] preserves original startX/startY when a duplicate pointerId arrives during card_longpress_drag or active pan", () => {
    // 1. Active card_longpress_drag: duplicate pointerId must NOT overwrite startX/startY or make card jump
    const dragCtrl = new TouchGestureController();
    dragCtrl.pointerDown({ pointerId: 11, x: 100, y: 200, timeMs: 0, cardId: "card-drag" });
    expect(dragCtrl.triggerLongPress()).toEqual({ type: "card_lifted", cardId: "card-drag" });
    expect(dragCtrl.pointerMove({ pointerId: 11, x: 150, y: 240, timeMs: 320 })).toEqual({
      type: "card_drag_start",
      cardId: "card-drag",
      dx: 50,
      dy: 40,
      clientX: 150,
      clientY: 240,
    });

    // Duplicate pointerDown with SAME pointerId at current/other coords -> ignored cleanly
    expect(
      dragCtrl.pointerDown({ pointerId: 11, x: 150, y: 240, timeMs: 330, cardId: "card-drag" }),
    ).toEqual({ type: "noop" });

    // Subsequent drag delta MUST remain relative to original start (100, 200), NOT reset to (150, 240)!
    expect(dragCtrl.pointerMove({ pointerId: 11, x: 165, y: 260, timeMs: 345 })).toEqual({
      type: "card_drag_move",
      cardId: "card-drag",
      dx: 65,
      dy: 60,
      clientX: 165,
      clientY: 260,
    });
    expect(dragCtrl.pointerUp({ pointerId: 11, x: 165, y: 260, timeMs: 360 })).toEqual({
      type: "card_drag_commit",
      cardId: "card-drag",
      dx: 65,
      dy: 60,
      clientX: 165,
      clientY: 260,
    });

    // 2. Active single_pan: duplicate pointerId must NOT overwrite last x/y or cause a camera jump
    const panCtrl = new TouchGestureController();
    panCtrl.pointerDown({ pointerId: 21, x: 100, y: 100, timeMs: 0, cardId: null });
    expect(panCtrl.pointerMove({ pointerId: 21, x: 130, y: 120, timeMs: 16 })).toEqual({
      type: "pan_move",
      dx: 30,
      dy: 20,
      cancelLongPress: false,
      promotedFromCard: false,
    });
    expect(
      panCtrl.pointerDown({ pointerId: 21, x: 500, y: 500, timeMs: 20, cardId: null }),
    ).toEqual({ type: "noop" });
    expect(panCtrl.pointerMove({ pointerId: 21, x: 140, y: 125, timeMs: 32 })).toEqual({
      type: "pan_move",
      dx: 10,
      dy: 5,
      cancelLongPress: false,
      promotedFromCard: false,
    });
  });
});
