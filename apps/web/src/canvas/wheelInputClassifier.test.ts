import { afterEach, describe, expect, it, vi } from "vitest";
import { classifySafariGesture, shouldAllowNativeWheelScroll } from "./gestures.js";
import {
  beginSafariGestureSession,
  CANVAS_WHEEL_DETECTED_STORAGE_KEY,
  CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY,
  CANVAS_WHEEL_MODE_STORAGE_KEY,
  classifyWheelInput,
  clearDetectedWheelDevice,
  clearWheelHintShown,
  createWheelSessionState,
  detectWheelSignal,
  endSafariGestureSession,
  extractWheelDeltaY,
  loadCanvasWheelMode,
  loadDetectedWheelDevice,
  loadWheelHintShown,
  resetWheelSessionState,
  SAFARI_GESTURE_STALE_MS,
  saveCanvasWheelMode,
  saveDetectedWheelDevice,
  saveWheelHintShown,
  touchSafariGestureSession,
  WHEEL_SESSION_IDLE_MS,
  type WheelClassifierEvent,
} from "./wheelInputClassifier.js";

function makeEvent(overrides: Partial<WheelClassifierEvent> = {}): WheelClassifierEvent {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    timestampMs: 1000,
    ...overrides,
  };
}

describe("wheelInputClassifier (v0.8-M1 macOS Trackpad vs Mouse Engine)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("classifies macOS Chrome/Safari/Firefox trackpad 2-finger horizontal, diagonal, fine vertical, and fractional swipes as 2D pan", () => {
    // Horizontal 2-finger swipe
    const s1 = createWheelSessionState();
    const horiz = classifyWheelInput(
      s1,
      makeEvent({ deltaX: 18, deltaY: 0, timestampMs: 100 }),
      "auto",
    );
    expect(horiz).toEqual({
      kind: "pan",
      dx: -18,
      dy: -0,
      source: "trackpad",
      detectedDevice: "trackpad",
    });

    // Diagonal 2-finger swipe
    const s2 = createWheelSessionState();
    const diag = classifyWheelInput(
      s2,
      makeEvent({ deltaX: -9, deltaY: 14, timestampMs: 200 }),
      "auto",
    );
    expect(diag).toEqual({
      kind: "pan",
      dx: 9,
      dy: -14,
      source: "trackpad",
      detectedDevice: "trackpad",
    });

    // Pure vertical fine pixel stream (|deltaY| < 32)
    const s3 = createWheelSessionState();
    const fineVert = classifyWheelInput(
      s3,
      makeEvent({ deltaX: 0, deltaY: 8, timestampMs: 300 }),
      "auto",
    );
    expect(fineVert).toEqual({
      kind: "pan",
      dx: -0,
      dy: -8,
      source: "trackpad",
      detectedDevice: "trackpad",
    });

    // Retina fractional deltaY (even >= 32) -> trackpad
    const s4 = createWheelSessionState();
    const fractional = classifyWheelInput(
      s4,
      makeEvent({ deltaX: 0, deltaY: 36.5, timestampMs: 400 }),
      "auto",
    );
    expect(fractional).toEqual({
      kind: "pan",
      dx: -0,
      dy: -36.5,
      source: "trackpad",
      detectedDevice: "trackpad",
    });
  });

  it("handles trackpad pinch (ctrlKey / metaKey) and Safari gesturestart/change/end with double-zoom suppression", () => {
    const session = createWheelSessionState();

    // Chrome/Firefox/Edge trackpad 2-finger pinch (ctrlKey=true, metaKey=false) -> zoom + detects trackpad
    const pinchIn = classifyWheelInput(
      session,
      makeEvent({ deltaY: -15, ctrlKey: true, metaKey: false, timestampMs: 500 }),
      "auto",
    );
    expect(pinchIn.kind).toBe("zoom");
    if (pinchIn.kind === "zoom") {
      expect(pinchIn.source).toBe("pinch");
      expect(pinchIn.scaleFactor).toBeGreaterThan(1.1);
      expect(pinchIn.detectedDevice).toBe("trackpad");
    }

    // Cmd + wheel (metaKey=true) -> always zooms, does NOT falsely tag trackpad
    const metaZoom = classifyWheelInput(
      session,
      makeEvent({ deltaY: 20, ctrlKey: false, metaKey: true, timestampMs: 520 }),
      "auto",
    );
    expect(metaZoom.kind).toBe("zoom");
    if (metaZoom.kind === "zoom") {
      expect(metaZoom.source).toBe("pinch");
      expect(metaZoom.scaleFactor).toBeLessThan(1);
      expect(metaZoom.detectedDevice).toBeNull();
    }

    // Safari gesturestart..gestureend window suppresses concurrent ctrlKey/metaKey wheel pinch
    beginSafariGestureSession(session, 580);
    expect(session.safariGestureLastMs).toBe(580);
    expect(
      classifyWheelInput(
        session,
        makeEvent({ deltaY: -12, ctrlKey: true, timestampMs: 600 }),
        "auto",
      ),
    ).toEqual({ kind: "noop", detectedDevice: null });

    const safariDelta = classifySafariGesture(1.0, 1.3, 0, 0);
    expect(safariDelta.scaleFactor).toBeCloseTo(1.3, 6);

    endSafariGestureSession(session);
    expect(session.safariGestureLastMs).toBe(0);
    const afterSafari = classifyWheelInput(
      session,
      makeEvent({ deltaY: -12, ctrlKey: true, timestampMs: 650 }),
      "auto",
    );
    expect(afterSafari.kind).toBe("zoom");

    // Round 2 [P1-2]: Safari gesturechange refreshes timestamp; missing gestureend auto-expires after 1000ms
    const staleSession = createWheelSessionState();
    beginSafariGestureSession(staleSession, 1000);
    expect(
      classifyWheelInput(
        staleSession,
        makeEvent({ deltaY: -12, ctrlKey: true, timestampMs: 1500 }),
        "auto",
      ),
    ).toEqual({ kind: "noop", detectedDevice: null });

    touchSafariGestureSession(staleSession, 1800);
    expect(staleSession.safariGestureLastMs).toBe(1800);
    expect(
      classifyWheelInput(
        staleSession,
        makeEvent({ deltaY: -12, ctrlKey: true, timestampMs: 1800 + SAFARI_GESTURE_STALE_MS }),
        "auto",
      ),
    ).toEqual({ kind: "noop", detectedDevice: null });
    expect(staleSession.safariGestureActive).toBe(true);

    // > 1000ms without gesturechange/gestureend -> auto-expires and does NOT permanently lock wheel zoom
    const recoveredPinch = classifyWheelInput(
      staleSession,
      makeEvent({ deltaY: -12, ctrlKey: true, timestampMs: 1800 + SAFARI_GESTURE_STALE_MS + 1 }),
      "auto",
    );
    expect(staleSession.safariGestureActive).toBe(false);
    expect(staleSession.safariGestureLastMs).toBe(0);
    expect(recoveredPinch.kind).toBe("zoom");
  });

  it("classifies discrete mouse wheel signals (LINE, PAGE, wheelDeltaY ±120, 100/120/53px steps, macOS external step) as zoom and Shift+wheel as horizontal pan", () => {
    // Firefox / Windows DOM_DELTA_LINE (deltaMode === 1)
    const lineAction = classifyWheelInput(
      createWheelSessionState(),
      makeEvent({ deltaMode: 1, deltaY: -3, timestampMs: 100 }),
      "auto",
    );
    expect(lineAction.kind).toBe("zoom");
    if (lineAction.kind === "zoom") {
      expect(lineAction.source).toBe("mouse");
      expect(lineAction.detectedDevice).toBe("mouse");
      expect(lineAction.discrete).toBe(true);
      expect(lineAction.scaleFactor).toBeGreaterThan(1);
    }

    // DOM_DELTA_PAGE (deltaMode === 2)
    const pageAction = classifyWheelInput(
      createWheelSessionState(),
      makeEvent({ deltaMode: 2, deltaY: 1, timestampMs: 100 }),
      "auto",
    );
    expect(pageAction.kind).toBe("zoom");
    if (pageAction.kind === "zoom") {
      expect(pageAction.source).toBe("mouse");
      expect(pageAction.detectedDevice).toBe("mouse");
      expect(pageAction.scaleFactor).toBeLessThan(1);
    }

    // Chromium/Safari wheelDeltaY = ±120 with |deltaY| >= 40
    const chromeMouse = classifyWheelInput(
      createWheelSessionState(),
      makeEvent({ deltaY: -100, wheelDeltaY: 120, timestampMs: 100 }),
      "auto",
    );
    expect(chromeMouse.kind).toBe("zoom");
    if (chromeMouse.kind === "zoom") {
      expect(chromeMouse.source).toBe("mouse");
      expect(chromeMouse.detectedDevice).toBe("mouse");
    }

    // Classic discrete pixel steps: 100, 120, 53
    for (const step of [100, -120, 53]) {
      const action = classifyWheelInput(
        createWheelSessionState(),
        makeEvent({ deltaY: step, timestampMs: 100 }),
        "auto",
      );
      expect(action.kind).toBe("zoom");
      if (action.kind === "zoom") {
        expect(action.source).toBe("mouse");
        expect(action.detectedDevice).toBe("mouse");
      }
    }

    // macOS external discrete mouse integer step on Chrome/Safari (wheelDeltaY = ±120, not 3× ratio)
    const macMouse = classifyWheelInput(
      createWheelSessionState(),
      makeEvent({ deltaY: -36, wheelDeltaY: 120, timestampMs: 100 }),
      "auto",
    );
    expect(macMouse.kind).toBe("zoom");
    if (macMouse.kind === "zoom") {
      expect(macMouse.source).toBe("mouse");
      expect(macMouse.detectedDevice).toBe("mouse");
    }

    // Shift + mouse wheel -> horizontal pan (both deltaMode=1 and explicit mouse mode)
    const shiftLinePan = classifyWheelInput(
      createWheelSessionState(),
      makeEvent({ deltaMode: 1, deltaY: 3, shiftKey: true, timestampMs: 100 }),
      "auto",
    );
    expect(shiftLinePan).toEqual({
      kind: "pan",
      dx: -48,
      dy: 0,
      source: "mouse",
      detectedDevice: "mouse",
    });

    const shiftMouseModeSwapped = classifyWheelInput(
      createWheelSessionState(),
      makeEvent({ deltaX: 100, deltaY: 0, shiftKey: true, timestampMs: 100 }),
      "mouse",
    );
    expect(shiftMouseModeSwapped).toEqual({
      kind: "pan",
      dx: -100,
      dy: 0,
      source: "mouse",
      detectedDevice: null,
    });
  });

  it("enforces 220ms Gesture Session Lock: trackpad inertia tail NEVER flips to mouse, resets after >220ms, and horizontal deltaX overrides mouse lock", () => {
    const session = createWheelSessionState();

    // Frame 1: Trackpad 2-finger swipe locks session to "trackpad"
    const f1 = classifyWheelInput(
      session,
      makeEvent({ deltaX: 6, deltaY: 16, timestampMs: 1000 }),
      "auto",
    );
    expect(f1.kind).toBe("pan");
    expect(session.lockedSource).toBe("trackpad");

    // Frame 2 (dt=16ms): Inertia deceleration with deltaX=0, |deltaY|=1 -> stays pan
    const f2 = classifyWheelInput(
      session,
      makeEvent({ deltaX: 0, deltaY: 1, timestampMs: 1016 }),
      "auto",
    );
    expect(f2).toEqual({
      kind: "pan",
      dx: -0,
      dy: -1,
      source: "trackpad",
      detectedDevice: null,
    });

    // Frame 3 (dt=180ms <= 220ms): Even a huge discrete-looking vertical spike MUST NOT flip to mouse
    const f3 = classifyWheelInput(
      session,
      makeEvent({ deltaX: 0, deltaY: 100, wheelDeltaY: -120, timestampMs: 1196 }),
      "auto",
    );
    expect(f3.kind).toBe("pan");
    expect(session.lockedSource).toBe("trackpad");

    // Frame 4 (dt=221ms > 220ms): Session resets -> discrete mouse wheel now classifies as mouse zoom
    const f4 = classifyWheelInput(
      session,
      makeEvent({
        deltaX: 0,
        deltaY: -100,
        wheelDeltaY: 120,
        timestampMs: 1196 + WHEEL_SESSION_IDLE_MS + 1,
      }),
      "auto",
    );
    expect(f4.kind).toBe("zoom");
    expect(session.lockedSource).toBe("mouse");

    // Frame 5 (dt=50ms <= 220ms): While locked to mouse, unambiguous horizontal trackpad proof overrides immediately!
    const f5 = classifyWheelInput(
      session,
      makeEvent({
        deltaX: -14,
        deltaY: 4,
        deltaMode: 0,
        shiftKey: false,
        timestampMs: 1196 + WHEEL_SESSION_IDLE_MS + 51,
      }),
      "auto",
    );
    expect(f5).toEqual({
      kind: "pan",
      dx: 14,
      dy: -4,
      source: "trackpad",
      detectedDevice: "trackpad",
    });
    expect(session.lockedSource).toBe("trackpad");
  });

  it("supports explicit trackpad/mouse modes, ambiguous first-frame fallback without false detection, reset, and storage error guards", () => {
    const session = createWheelSessionState();

    // Explicit trackpad mode converts even a mouse-like deltaY=100 into 2D pan
    expect(
      classifyWheelInput(
        session,
        makeEvent({ deltaY: 100, wheelDeltaY: -120, timestampMs: 100 }),
        "trackpad",
      ),
    ).toEqual({
      kind: "pan",
      dx: -0,
      dy: -100,
      source: "trackpad",
      detectedDevice: null,
    });

    // Explicit mouse mode converts even fine fractional deltaY into zoom
    const mouseForced = classifyWheelInput(
      session,
      makeEvent({ deltaY: -8.5, timestampMs: 120 }),
      "mouse",
    );
    expect(mouseForced.kind).toBe("zoom");
    if (mouseForced.kind === "zoom") {
      expect(mouseForced.source).toBe("mouse");
      expect(mouseForced.detectedDevice).toBeNull();
    }

    // Ambiguous boundary frame (non-120 wheelDeltaY on >= 32px integer vertical flick)
    const ambiguousEvent = makeEvent({
      deltaX: 0,
      deltaY: 36,
      wheelDeltaY: -108,
      timestampMs: 500,
    });
    expect(detectWheelSignal(ambiguousEvent)).toBeNull();

    // Never detected before -> defaults to trackpad pan WITHOUT emitting detectedDevice
    const fallbackDefault = classifyWheelInput(
      createWheelSessionState(),
      ambiguousEvent,
      "auto",
      null,
    );
    expect(fallbackDefault).toEqual({
      kind: "pan",
      dx: -0,
      dy: -36,
      source: "trackpad",
      detectedDevice: null,
    });

    // Previously detected as mouse -> reuses lastDetectedDevice="mouse" WITHOUT emitting detectedDevice
    const fallbackMouse = classifyWheelInput(
      createWheelSessionState(),
      ambiguousEvent,
      "auto",
      "mouse",
    );
    expect(fallbackMouse.kind).toBe("zoom");
    if (fallbackMouse.kind === "zoom") {
      expect(fallbackMouse.source).toBe("mouse");
      expect(fallbackMouse.detectedDevice).toBeNull();
    }

    // Session reset clears state cleanly
    session.lockedSource = "trackpad";
    session.safariGestureActive = true;
    session.safariGestureLastMs = 1234;
    resetWheelSessionState(session);
    expect(session.lockedSource).toBeNull();
    expect(session.safariGestureActive).toBe(false);
    expect(session.safariGestureLastMs).toBe(0);
    expect(session.lastTimestampMs).toBe(-Infinity);

    // Local-only persistence helpers round-trip cleanly
    expect(loadCanvasWheelMode()).toBe("auto");
    saveCanvasWheelMode("mouse");
    expect(localStorage.getItem(CANVAS_WHEEL_MODE_STORAGE_KEY)).toBe("mouse");
    expect(loadCanvasWheelMode()).toBe("mouse");

    expect(loadDetectedWheelDevice()).toBeNull();
    saveDetectedWheelDevice("trackpad");
    expect(localStorage.getItem(CANVAS_WHEEL_DETECTED_STORAGE_KEY)).toBe("trackpad");
    expect(loadDetectedWheelDevice()).toBe("trackpad");
    clearDetectedWheelDevice();
    expect(loadDetectedWheelDevice()).toBeNull();

    expect(loadWheelHintShown()).toBe(false);
    saveWheelHintShown();
    expect(localStorage.getItem(CANVAS_WHEEL_HINT_SHOWN_STORAGE_KEY)).toBe("1");
    expect(loadWheelHintShown()).toBe(true);
    clearWheelHintShown();
    expect(loadWheelHintShown()).toBe(false);

    // Safe extractWheelDeltaY
    expect(extractWheelDeltaY({ deltaY: 100, wheelDeltaY: -120 })).toBe(-120);
    expect(extractWheelDeltaY({ deltaY: 100, wheelDeltaY: "bad" })).toBeUndefined();

    // Private-browsing localStorage exceptions are swallowed safely
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(loadCanvasWheelMode()).toBe("auto");
    expect(loadDetectedWheelDevice()).toBeNull();
    expect(loadWheelHintShown()).toBe(false);
    expect(() => saveCanvasWheelMode("trackpad")).not.toThrow();
    expect(() => saveDetectedWheelDevice("mouse")).not.toThrow();
    expect(() => saveWheelHintShown()).not.toThrow();
  });

  it("[Round 2 P1-3] prevents Firefox macOS trackpad false mouse detection, excludes Chrome/Safari 3x wheelDeltaY collisions, and unifies Shift+wheel horizontal pan", () => {
    // 1. Firefox macOS fast vertical trackpad swipes (wheelDeltaY === undefined, integer 36..44)
    for (const dy of [36, -40, 44, 60]) {
      const ev = makeEvent({ deltaX: 0, deltaY: dy, wheelDeltaY: undefined, timestampMs: 100 });
      expect(detectWheelSignal(ev)).toBeNull();
      const action = classifyWheelInput(createWheelSessionState(), ev, "auto", null);
      expect(action).toEqual({
        kind: "pan",
        dx: -0,
        dy: -dy,
        source: "trackpad",
        detectedDevice: null,
      });
    }

    // 2. Chrome/Safari macOS trackpad 3x ratio collisions (40/-120, 80/-240, 120/-360) must NOT misclassify as mouse
    for (const [dy, wdy] of [
      [40, -120],
      [-40, 120],
      [80, -240],
      [-80, 240],
      [120, -360],
    ] as const) {
      const ev = makeEvent({ deltaX: 0, deltaY: dy, wheelDeltaY: wdy, timestampMs: 100 });
      expect(detectWheelSignal(ev)).toBeNull();
      const action = classifyWheelInput(createWheelSessionState(), ev, "auto", null);
      expect(action).toEqual({
        kind: "pan",
        dx: -0,
        dy: -dy,
        source: "trackpad",
        detectedDevice: null,
      });
    }

    // Genuine Chrome/Safari discrete mouse steps with non-3x wheelDeltaY still detect as mouse
    expect(detectWheelSignal(makeEvent({ deltaY: 100, wheelDeltaY: -120, timestampMs: 100 }))).toBe(
      "mouse",
    );
    expect(detectWheelSignal(makeEvent({ deltaY: 53, wheelDeltaY: -120, timestampMs: 100 }))).toBe(
      "mouse",
    );

    // 3. Shift + wheel in explicit mouse mode ALWAYS pans horizontally along dominant axis (never falls through to zoom)
    expect(
      classifyWheelInput(
        createWheelSessionState(),
        makeEvent({ deltaX: 12, deltaY: 100, shiftKey: true, timestampMs: 100 }),
        "mouse",
      ),
    ).toEqual({
      kind: "pan",
      dx: -100,
      dy: 0,
      source: "mouse",
      detectedDevice: null,
    });
    expect(
      classifyWheelInput(
        createWheelSessionState(),
        makeEvent({ deltaX: -100, deltaY: 18, shiftKey: true, timestampMs: 100 }),
        "mouse",
      ),
    ).toEqual({
      kind: "pan",
      dx: 100,
      dy: 0,
      source: "mouse",
      detectedDevice: null,
    });

    // 4. Shift + vertical wheel in auto mode outputs horizontal pan (-normY, 0), never vertical pan or zoom
    expect(
      classifyWheelInput(
        createWheelSessionState(),
        makeEvent({ deltaX: 0, deltaY: 36, shiftKey: true, timestampMs: 100 }),
        "auto",
        null,
      ),
    ).toEqual({
      kind: "pan",
      dx: -36,
      dy: 0,
      source: "trackpad",
      detectedDevice: null,
    });
    expect(
      classifyWheelInput(
        createWheelSessionState(),
        makeEvent({ deltaX: 0, deltaY: 16, shiftKey: true, timestampMs: 100 }),
        "auto",
        null,
      ),
    ).toEqual({
      kind: "pan",
      dx: -16,
      dy: 0,
      source: "trackpad",
      detectedDevice: "trackpad",
    });

    // Trackpad-locked session + Shift vertical wheel -> still horizontal pan (-normY, 0)
    const lockedSession = createWheelSessionState();
    classifyWheelInput(
      lockedSession,
      makeEvent({ deltaX: 10, deltaY: 0, timestampMs: 100 }),
      "auto",
    );
    expect(
      classifyWheelInput(
        lockedSession,
        makeEvent({ deltaX: 0, deltaY: 24, shiftKey: true, timestampMs: 140 }),
        "auto",
      ),
    ).toEqual({
      kind: "pan",
      dx: -24,
      dy: 0,
      source: "trackpad",
      detectedDevice: null,
    });
  });

  it("preserves native wheel scrolling in .card__expanded-body, right panel, modals, editors, and scrollable card containers", () => {
    const expandedCard = document.createElement("article");
    expandedCard.className = "card";
    const expandedBody = document.createElement("div");
    expandedBody.className = "card__expanded-body";
    const expandedP = document.createElement("p");
    expandedBody.appendChild(expandedP);
    expandedCard.appendChild(expandedBody);

    const panel = document.createElement("aside");
    panel.className = "unified-panel";
    const panelChild = document.createElement("div");
    panel.appendChild(panelChild);

    const modal = document.createElement("div");
    modal.className = "settings-modal";
    const modalChild = document.createElement("div");
    modal.appendChild(modalChild);

    const editor = document.createElement("div");
    editor.className = "cm-editor";
    const editorChild = document.createElement("div");
    editor.appendChild(editorChild);

    const blankCanvas = document.createElement("div");
    blankCanvas.className = "workspace-layer";

    document.body.append(expandedCard, panel, modal, editor, blankCanvas);

    expect(shouldAllowNativeWheelScroll(expandedP)).toBe(true);
    expect(shouldAllowNativeWheelScroll(panelChild)).toBe(true);
    expect(shouldAllowNativeWheelScroll(modalChild)).toBe(true);
    expect(shouldAllowNativeWheelScroll(editorChild)).toBe(true);
    expect(shouldAllowNativeWheelScroll(blankCanvas)).toBe(false);

    expandedCard.remove();
    panel.remove();
    modal.remove();
    editor.remove();
    blankCanvas.remove();
  });
});
