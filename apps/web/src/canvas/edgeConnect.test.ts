import { describe, expect, it } from "vitest";
import { createCamera } from "./camera.js";
import {
  buildRubberBandCurve,
  computeDocCardDriftY,
  EDGE_CONNECT_METRICS,
  findEdgeHotspot,
  findMagneticTarget,
  hitTestRoutedEdge,
  ZoomToDiveController,
} from "./edgeConnect.js";
import { type RectBox, routeEdgesBatch } from "./edgeRouting.js";

describe("edgeConnect: zoom-invariant hotspots, magnetic snap, drift, and Zoom-to-Dive", () => {
  const cardA: RectBox = { id: "A", x: 100, y: 100, w: 300, h: 200, r: 12 };
  const cardB: RectBox = { id: "B", x: 480, y: 120, w: 280, h: 180, r: 12 };

  it("activates edge hotspot strictly within -4px inside to +8px outside and ignores -5px/+9px (Spec §4.1 & §7 #2)", () => {
    const emptyEdit = new Set<string>();
    const opts = { buttons: 0, editingCardIds: emptyEdit };

    // Outside left border (x=100): -8px (x=92) responds, -9px (x=91) does NOT
    expect(findEdgeHotspot([cardA], 92, 200, opts)?.cardId).toBe("A");
    expect(findEdgeHotspot([cardA], 91, 200, opts)).toBeNull();

    // Inside left border (x=100): +4px (x=104) responds, +5px (x=105) does NOT
    expect(findEdgeHotspot([cardA], 104, 200, opts)?.cardId).toBe("A");
    expect(findEdgeHotspot([cardA], 105, 200, opts)).toBeNull();

    // Inside AI card body text (19px in from border): well clear of hotspot
    expect(findEdgeHotspot([cardA], 119, 200, opts)).toBeNull();
  });

  it("NEVER activates edge hotspot while any mouse button is held down (text drag-selection safety, Spec §7 #3)", () => {
    const emptyEdit = new Set<string>();
    // Left button held (buttons=1) right on border -> must return null!
    expect(
      findEdgeHotspot([cardA], 100, 200, { buttons: 1, editingCardIds: emptyEdit }),
    ).toBeNull();
    expect(findEdgeHotspot([cardA], 96, 200, { buttons: 1, editingCardIds: emptyEdit })).toBeNull();
    expect(
      findEdgeHotspot([cardA], 103, 200, { buttons: 1, editingCardIds: emptyEdit }),
    ).toBeNull();
  });

  it("disables inner 4px hotspot while a card has active text focus, keeping outer 8px active (Spec §7 #4)", () => {
    const editingA = new Set<string>(["A"]);
    const opts = { buttons: 0, editingCardIds: editingA };

    // Inner 4px (x=102) MUST NOT trigger while typing in card A
    expect(findEdgeHotspot([cardA], 102, 200, opts)).toBeNull();
    // Outer 8px (x=95) STILL activates cleanly
    expect(findEdgeHotspot([cardA], 95, 200, opts)?.cardId).toBe("A");
  });

  it("picks the closer border when two cards are < 16px apart", () => {
    const left: RectBox = { id: "L", x: 100, y: 100, w: 100, h: 100, r: 8 };
    const right: RectBox = { id: "R", x: 210, y: 100, w: 100, h: 100, r: 8 }; // 10px gap
    const opts = { buttons: 0, editingCardIds: new Set<string>() };

    expect(findEdgeHotspot([left, right], 203, 150, opts)?.cardId).toBe("L");
    expect(findEdgeHotspot([left, right], 207, 150, opts)?.cardId).toBe("R");
  });

  it("magnetically snaps to valid targets within 24px outside OR inside the card and excludes source card (Spec §4.3 & §7 #5)", () => {
    // Source card itself is never a magnetic target
    expect(findMagneticTarget([cardA, cardB], 200, 200, "A")).toBeNull();

    // 24px outside B's left border (x=480 -> 456) snaps to B
    const snap24 = findMagneticTarget([cardA, cardB], 456, 200, "A");
    expect(snap24?.cardId).toBe("B");
    expect(snap24?.contact.x).toBeCloseTo(480, 5);

    // 25px outside B's left border (x=455) does NOT snap
    expect(findMagneticTarget([cardA, cardB], 455, 200, "A")).toBeNull();

    // Inside card B also snaps to B's nearest border point
    const snapInside = findMagneticTarget([cardA, cardB], 520, 200, "A");
    expect(snapInside?.cardId).toBe("B");
    expect(snapInside?.contact.x).toBeCloseTo(480, 5);

    // Rubber-band curve eases smoothly toward snapped border
    const rb1 = buildRubberBandCurve(
      { x: 400, y: 200, nx: 1, ny: 0 },
      520,
      200,
      snapInside?.contact ?? null,
      { x: 440, y: 200 },
    );
    expect(rb1.endPoint.x).toBeCloseTo(440 + (480 - 440) * 0.45, 4);
  });

  it("hit-tests routed edges within 6px and expands keep-zone near × midpoint", () => {
    const cards = new Map<string, RectBox>([
      ["A", cardA],
      ["B", cardB],
    ]);
    const routed = routeEdgesBatch({
      cardsById: cards,
      edges: [{ id: "e1", sourceId: "A", targetId: "B" }],
    });
    const mid = routed[0]?.mid ?? [0, 0];

    const hit = hitTestRoutedEdge(routed, mid[0], mid[1] + 5, null);
    expect(hit?.edge.id).toBe("e1");
    expect(hit?.withinXButton).toBe(true);

    // 8px away from curve misses when not currently hovered
    expect(hitTestRoutedEdge(routed, mid[0], mid[1] + 8, null)).toBeNull();

    // When currently hovered, staying within 18px of × midpoint keeps hover stable
    const kept = hitTestRoutedEdge(routed, mid[0], mid[1] + 15, "e1");
    expect(kept?.edge.id).toBe("e1");
  });

  it("computes ±1.5px breathing float, freezes on pointer proximity, and returns 0 under reduced-motion", () => {
    // Far pointer -> sinusoidal float within ±1.5px
    const floating = computeDocCardDriftY({
      cardId: "ws-hub-0",
      cardIndex: 0,
      cardCenterX: 200,
      cardCenterY: 200,
      cardWidthPx: 180,
      pointerX: 900,
      pointerY: 900,
      pointerInside: true,
      nowSec: 2.3,
      currentDriftY: 0,
      reducedMotion: false,
      interactionFrozen: false,
    });
    expect(Math.abs(floating)).toBeLessThanOrEqual(EDGE_CONNECT_METRICS.driftAmpPx + 1e-6);
    expect(Math.abs(floating)).toBeGreaterThan(0.01);

    // Pointer near card (< cardWidth/2 + 160px) -> freezes at currentDriftY
    const frozen = computeDocCardDriftY({
      cardId: "ws-hub-0",
      cardIndex: 0,
      cardCenterX: 200,
      cardCenterY: 200,
      cardWidthPx: 180,
      pointerX: 250,
      pointerY: 210,
      pointerInside: true,
      nowSec: 4.9,
      currentDriftY: 1.12,
      reducedMotion: false,
      interactionFrozen: false,
    });
    expect(frozen).toBe(1.12);

    // prefers-reduced-motion -> strictly 0
    const reduced = computeDocCardDriftY({
      cardId: "ws-hub-0",
      cardIndex: 0,
      cardCenterX: 200,
      cardCenterY: 200,
      cardWidthPx: 180,
      pointerX: 900,
      pointerY: 900,
      pointerInside: true,
      nowSec: 2.3,
      currentDriftY: 1.12,
      reducedMotion: true,
      interactionFrozen: false,
    });
    expect(reduced).toBe(0);
  });

  it("caps Atlas zoom at 1.8 outside cards, stretches 1.8..2.4 on target card, rebounds early release, dives at 2.4, and caps return <= 1.4 (Spec §7 #8–#10)", () => {
    const ctrl = new ZoomToDiveController();
    const docCard: RectBox = { id: "ws-hub-0", x: 400, y: 300, w: 180, h: 64, r: 10 };

    // 1. Pinching over empty space (> 40px away from card) caps strictly at 1.8
    const emptyCam = createCamera(640, 400, 1.5);
    const emptyRes = ctrl.applyPinchZoom(emptyCam, 100, 100, 2.0, [docCard], 1000);
    expect(emptyCam.zoom).toBeCloseTo(1.8, 5);
    expect(emptyRes.committedCardId).toBeNull();
    expect(emptyRes.stretchQ).toBe(0);

    // 2. Pinching over target card enters stretch zone (e.g. zoom=2.1) with q in (0, 1)
    const cam = createCamera(640, 400, 1.75);
    const midRes = ctrl.applyPinchZoom(cam, 490, 332, 1.2, [docCard], 2000);
    expect(cam.zoom).toBeCloseTo(2.1, 4);
    expect(midRes.committedCardId).toBeNull();
    expect(midRes.targetCardId).toBe("ws-hub-0");
    expect(midRes.stretchQ).toBeGreaterThan(0.4);
    expect(midRes.stretchQ).toBeLessThan(0.6);

    // 3. Releasing early (> 160ms idle) rebounds zoom smoothly back to 1.8 (Spec §7 #8)
    let now = 2200;
    for (let i = 0; i < 40; i += 1) {
      now += 16.67;
      ctrl.stepRebound(cam, docCard, 1 / 60, now);
    }
    expect(cam.zoom).toBeCloseTo(1.8, 3);
    expect(ctrl.getTargetCardId()).toBeNull();

    // 4. Pinching continuously past 2.4 commits dive immediately (Spec §7 #9)
    const diveCam = createCamera(640, 400, 1.7);
    ctrl.applyPinchZoom(diveCam, 490, 332, 1.2, [docCard], 4000); // ~2.04
    const commitRes = ctrl.applyPinchZoom(diveCam, 490, 332, 1.25, [docCard], 4020); // ~2.55
    expect(commitRes.committedCardId).toBe("ws-hub-0");
    expect(commitRes.stretchQ).toBe(1);

    // 5. Returning to Atlas caps zoom <= 1.4 so user is never re-pulled in (Spec §7 #10)
    ctrl.applyReturnCameraCap(diveCam, docCard);
    expect(diveCam.zoom).toBeLessThanOrEqual(EDGE_CONNECT_METRICS.diveReturnCap);
    expect(ctrl.getTargetCardId()).toBeNull();
  });
});
