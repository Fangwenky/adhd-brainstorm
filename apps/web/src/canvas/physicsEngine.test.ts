import { describe, expect, it } from "vitest";
import { createCamera } from "./camera.js";
import { PhysicsEngine } from "./physicsEngine.js";

function buildHubClusterEngine() {
  const engine = new PhysicsEngine("atlas");
  const nodes = [{ id: "hub", x: 0, y: 0, radius: 14 }];
  const edges: Array<{ sourceId: string; targetId: string; weight: number }> = [];

  // 1 hub + 6 first-degree neighbors + 12 second-degree neighbors (matches Designer §5.3 benchmark)
  for (let i = 0; i < 6; i += 1) {
    const angle = (i / 6) * Math.PI * 2;
    const n1 = `n1-${i}`;
    nodes.push({ id: n1, x: Math.cos(angle) * 110, y: Math.sin(angle) * 110, radius: 8 });
    edges.push({ sourceId: "hub", targetId: n1, weight: 1 });

    for (let j = 0; j < 2; j += 1) {
      const a2 = angle + (j === 0 ? -0.3 : 0.3);
      const n2 = `n2-${i}-${j}`;
      nodes.push({ id: n2, x: Math.cos(a2) * 200, y: Math.sin(a2) * 200, radius: 6 });
      edges.push({ sourceId: n1, targetId: n2, weight: 1 });
    }
  }

  engine.loadGraph(nodes, edges);
  return engine;
}

describe("PhysicsEngine", () => {
  it("propagates displacement-coupled hub drag to 1-hop (~35%) and 2-hop (~20%) neighbors and converges cleanly to rest", () => {
    const engine = buildHubClusterEngine();
    const dragOffset = 80;

    engine.beginDrag("hub");
    engine.moveDrag("hub", dragOffset, 0);

    // Hold drag for 0.6s at 60fps frames (internally stepped at 120Hz)
    for (let i = 0; i < 36; i += 1) {
      engine.step(1 / 60, { nowMs: i * 16.67 });
    }

    const n1 = engine.getNode("n1-0");
    const n2 = engine.getNode("n2-0-0");
    expect(n1).toBeDefined();
    expect(n2).toBeDefined();

    const follow1Ratio = ((n1?.px ?? 0) - (n1?.hx ?? 0)) / dragOffset;
    const follow2Ratio = ((n2?.px ?? 0) - (n2?.hx ?? 0)) / dragOffset;

    // Designer spec §5.3 & §5.5 Scene 1 targets: 1-hop 30-40%, 2-hop 15-25%
    expect(follow1Ratio).toBeGreaterThanOrEqual(0.28);
    expect(follow1Ratio).toBeLessThanOrEqual(0.42);
    expect(follow2Ratio).toBeGreaterThanOrEqual(0.14);
    expect(follow2Ratio).toBeLessThanOrEqual(0.26);

    // Release hub: hub stays at its new dragged home position, neighbors settle back to their homes
    const committed = engine.endDrag(true);
    expect(committed).toEqual({ x: dragOffset, y: 0 });

    for (let i = 0; i < 72; i += 1) {
      engine.step(1 / 60, { nowMs: 600 + i * 16.67 });
    }

    let maxResidual = 0;
    for (const node of engine.getAllNodes()) {
      maxResidual = Math.max(maxResidual, Math.hypot(node.px - node.hx, node.py - node.hy));
    }
    expect(maxResidual).toBeLessThan(1.0);
    expect(engine.getNode("hub")?.hx).toBe(dragOffset);
  });

  it("attenuates anchor stiffness by topological depth during rotation and restores KA after 700ms", () => {
    const engine = new PhysicsEngine("atlas");
    // Place root at pivot (0,0) and depth-1 / depth-2 / depth-3 nodes at equal radius (150px)
    // so rotation displacement magnitude is identical and topological KA lag is cleanly isolated.
    engine.loadGraph(
      [
        { id: "root", x: 0, y: 0, radius: 12 },
        { id: "d1", x: 150, y: 0, radius: 8 },
        { id: "d2", x: 0, y: 150, radius: 8 },
        { id: "d3", x: -150, y: 0, radius: 8 },
      ],
      [
        { sourceId: "root", targetId: "d1", weight: 0.3 },
        { sourceId: "d1", targetId: "d2", weight: 0.3 },
        { sourceId: "d2", targetId: "d3", weight: 0.3 },
      ],
    );

    const rootId = engine.beginRotation(0, 0);
    expect(rootId).toBe("root");

    const root = engine.getNode("root");
    const d1 = engine.getNode("d1");
    const d2 = engine.getNode("d2");
    const d3 = engine.getNode("d3");

    expect(root?.ka).toBeCloseTo(24, 5);
    expect(d1?.ka).toBeCloseTo(24 * 0.8, 5);
    expect(d2?.ka).toBeCloseTo(24 * 0.64, 5);
    expect(d3?.ka).toBeCloseTo(24 * 0.512, 5);

    // Rotate 45 degrees and step briefly: shallower topological depth leads deeper nodes
    engine.applyRotationDelta(Math.PI / 4);
    for (let i = 0; i < 6; i += 1) {
      engine.step(1 / 60, { nowMs: i * 16.67 });
    }

    const progressRatio = (node: typeof d1) => {
      if (!node) return 0;
      const total = Math.hypot(node.hx - node.rotBaseX, node.hy - node.rotBaseY) || 1;
      const moved = Math.hypot(node.px - node.rotBaseX, node.py - node.rotBaseY);
      return moved / total;
    };

    expect(progressRatio(d1)).toBeGreaterThan(progressRatio(d3));

    // End rotation at t=1000ms -> KA restores at t >= 1700ms
    engine.endRotation(1000);
    engine.step(1 / 60, { nowMs: 1500 });
    expect(d3?.ka).toBeCloseTo(24 * 0.512, 5);

    engine.step(1 / 60, { nowMs: 1750 });
    expect(d3?.ka).toBeCloseTo(24, 5);
  });

  it("snaps rotation to nearest cardinal angle within ±4°", () => {
    const engine = buildHubClusterEngine();
    engine.beginRotation(0, 0);
    engine.applyRotationDelta((88 * Math.PI) / 180);
    engine.endRotation(1000, 4);

    expect((engine.getRotationRad() * 180) / Math.PI).toBeCloseTo(90, 5);
  });

  it("enforces near-view zero-drift guardrail and 600ms post-selection settle timing", () => {
    const engine = new PhysicsEngine("workspace_near_mid");
    engine.loadGraph(
      [
        { id: "card-active", x: 0, y: 0, radius: 10, width: 420, height: 220 },
        { id: "card-free", x: 500, y: 0, radius: 10, width: 400, height: 220 },
      ],
      [{ sourceId: "card-active", targetId: "card-free", weight: 1 }],
    );

    const cam = createCamera(0, 0, 1);

    // Pointer hover/movement in near view MUST cause zero displacement
    for (let i = 0; i < 30; i += 1) {
      engine.step(1 / 60, {
        nowMs: i * 16.67,
        camera: cam,
        pointer: { x: 20, y: 20, velocityPxPerSec: 50, inside: true },
      });
    }
    expect(engine.getNode("card-active")?.px).toBe(0);
    expect(engine.getNode("card-active")?.py).toBe(0);
    expect(engine.getNode("card-free")?.px).toBe(500);
    expect(engine.getNode("card-free")?.py).toBe(0);

    // Freeze active card + mark text selection active at t=1000ms
    engine.setFrozenNodes(["card-active"]);
    engine.setSelectionActive(true, 1000);

    // Request avoidance for a newly spawned card overlapping BOTH cards
    const appliedImmediately = engine.requestAvoidance(
      { candidateId: "card-new", x: 360, y: 0, width: 400, height: 220 },
      1050,
    );
    expect(appliedImmediately).toBe(false);

    // While selection is active, neither card moves
    engine.step(1 / 60, { nowMs: 1200 });
    expect(engine.getNode("card-active")?.px).toBe(0);
    expect(engine.getNode("card-free")?.px).toBe(500);

    // Clear selection at t=1500ms -> avoidance MUST remain deferred until t >= 2100ms (600ms delay)
    engine.setSelectionActive(false, 1500);
    engine.step(1 / 60, { nowMs: 1900 });
    expect(engine.getNode("card-free")?.avoiding).toBe(false);
    expect(engine.getNode("card-free")?.py).toBe(0);

    // At t=2120ms (> 600ms after clearing), queued avoidance activates ONLY for non-frozen card
    let maxFreeY = 0;
    for (let i = 0; i < 45; i += 1) {
      engine.step(1 / 60, { nowMs: 2120 + i * 16.67 });
      maxFreeY = Math.max(maxFreeY, engine.getNode("card-free")?.py ?? 0);
    }

    const active = engine.getNode("card-active");
    const free = engine.getNode("card-free");

    // Active (frozen) card moved 0px!
    expect(active?.px).toBe(0);
    expect(active?.py).toBe(0);

    // Free card avoided along minimal axis (down by 220 + 24 = 244px) with critical damping (0 overshoot)
    expect(free?.py).toBeCloseTo(244, 0);
    expect(maxFreeY).toBeLessThanOrEqual(244.5);
  });

  it("returns settled avoidance coordinates from step() so coordinates survive subsequent loadGraph updates", () => {
    const engine = new PhysicsEngine("workspace_near_mid");
    const graphNodes = [
      { id: "parent", x: 0, y: 0, radius: 10, width: 420, height: 220 },
      { id: "neighbor", x: 520, y: 0, radius: 10, width: 400, height: 220 },
    ];
    engine.loadGraph(graphNodes, []);
    engine.setFrozenNodes(["parent"]);

    engine.requestAvoidanceBatch(
      [{ candidateId: "new-1", x: 520, y: 0, width: 400, height: 220 }],
      100,
    );

    const settledAll: Array<{ id: string; x: number; y: number }> = [];
    for (let i = 0; i < 90; i += 1) {
      const settled = engine.step(1 / 60, { nowMs: 100 + i * 16.67 });
      settledAll.push(...settled);
    }

    expect(settledAll.length).toBe(1);
    expect(settledAll[0]?.id).toBe("neighbor");
    expect(settledAll[0]?.x).toBe(520);
    expect(settledAll[0]?.y).toBeCloseTo(244, 1);

    // Persisting settled coordinates back into loadGraph (as SpatialApp does) keeps neighbor at 244 across streaming ticks
    const persistedY = settledAll[0]?.y ?? 0;
    engine.loadGraph(
      [
        { id: "parent", x: 0, y: 0, radius: 10, width: 420, height: 220 },
        { id: "neighbor", x: 520, y: persistedY, radius: 10, width: 400, height: 220 },
        { id: "new-1", x: 520, y: 0, radius: 10, width: 400, height: 220 },
      ],
      [],
    );
    expect(engine.getNode("neighbor")?.px).toBe(520);
    expect(engine.getNode("neighbor")?.py).toBeCloseTo(244, 1);
  });

  it("moves each non-frozen card at most once per branching batch and checks pending avoid targets", () => {
    const engine = new PhysicsEngine("workspace_near_mid");
    engine.loadGraph([{ id: "neighbor", x: 520, y: 0, radius: 10, width: 400, height: 220 }], []);

    // Spawn 2 overlapping cards in one branching batch:
    // card 1 overlaps (520, 0) -> pushes neighbor to y = 244;
    // card 2 overlaps (520, 240) -> MUST NOT shove neighbor a second time in the same batch!
    engine.requestAvoidanceBatch(
      [
        { candidateId: "fork-1", x: 520, y: 0, width: 400, height: 220 },
        { candidateId: "fork-2", x: 520, y: 240, width: 400, height: 220 },
      ],
      100,
    );

    const neighbor = engine.getNode("neighbor");
    expect(neighbor?.avoiding).toBe(true);
    expect(neighbor?.avoidTargetX).toBe(520);
    expect(neighbor?.avoidTargetY).toBe(244);
  });

  it("resets child far-LOD rotation to 0 with exact zero drift on world x/y when returning to near/mid LOD", () => {
    const engine = new PhysicsEngine("workspace_far");
    engine.loadGraph(
      [
        { id: "c1", x: 0, y: 0, radius: 10, width: 420, height: 220 },
        { id: "c2", x: 520, y: -110, radius: 10, width: 400, height: 220 },
        { id: "c3", x: 520, y: 230, radius: 10, width: 400, height: 220 },
      ],
      [
        { sourceId: "c1", targetId: "c2", weight: 1 },
        { sourceId: "c1", targetId: "c3", weight: 1 },
      ],
    );

    // Rotate child workspace by 60° in Far LOD and step springs
    engine.rotateStep(260, 60, Math.PI / 3, 100);
    expect(Math.abs(engine.getRotationRad())).toBeGreaterThan(0.5);
    for (let i = 0; i < 30; i += 1) {
      engine.step(1 / 60, { nowMs: 100 + i * 16.67 });
    }
    expect(engine.getNode("c2")?.px).not.toBe(520);

    // Zoom back into Mid/Near LOD -> rotation returns to 0 with EXACT 0 drift on world x/y
    engine.setMode("workspace_near_mid");
    expect(engine.getRotationRad()).toBe(0);
    expect(engine.getNode("c1")?.px).toBe(0);
    expect(engine.getNode("c1")?.py).toBe(0);
    expect(engine.getNode("c2")?.px).toBe(520);
    expect(engine.getNode("c2")?.py).toBe(-110);
    expect(engine.getNode("c2")?.hx).toBe(520);
    expect(engine.getNode("c2")?.hy).toBe(-110);
    expect(engine.getNode("c3")?.px).toBe(520);
    expect(engine.getNode("c3")?.py).toBe(230);
  });

  it("enforces 500ms-throttled downward-only streaming growth avoidance and 600ms frozen card cooldown", () => {
    const engine = new PhysicsEngine("workspace_near_mid");
    engine.loadGraph(
      [
        { id: "streaming-card", x: 0, y: 0, radius: 10, width: 400, height: 200 },
        // Place target card mostly overlapping right & bottom so pushRight < pushDown;
        // streaming growth MUST STILL push strictly downward (zero horizontal displacement)!
        { id: "below-card", x: 350, y: 210, radius: 10, width: 400, height: 200 },
        { id: "frozen-card", x: 0, y: 210, radius: 10, width: 400, height: 200 },
      ],
      [],
    );

    // Freeze frozen-card, then release it at t=1000ms -> remains protected during 600ms cooldown
    engine.setFrozenNodes(["frozen-card"], 900);
    engine.setFrozenNodes([], 1000);
    expect(engine.isNodeFrozen("frozen-card", 1200)).toBe(true);

    // First streaming height growth at t=1200ms: height grows from 200 -> 360
    const applied1 = engine.requestStreamingGrowthAvoidance(
      { candidateId: "streaming-card", x: 0, y: 0, width: 400, height: 360 },
      1200,
    );
    expect(applied1).toBe(true);

    // Second growth 200ms later is throttled (< 500ms)
    const appliedTooSoon = engine.requestStreamingGrowthAvoidance(
      { candidateId: "streaming-card", x: 0, y: 0, width: 400, height: 420 },
      1400,
    );
    expect(appliedTooSoon).toBe(false);

    // Frozen card in 600ms cooldown did NOT move
    expect(engine.getNode("frozen-card")?.avoiding).toBe(false);
    // Below card moved strictly downward (avoidTargetX unchanged at 350, avoidTargetY = 360 + 24 = 384)
    expect(engine.getNode("below-card")?.avoiding).toBe(true);
    expect(engine.getNode("below-card")?.avoidTargetX).toBe(350);
    expect(engine.getNode("below-card")?.avoidTargetY).toBe(384);

    // After 600ms cooldown expires (t=1750ms) and >= 500ms throttle elapsed, growth can move previously-frozen card downward
    const applied2 = engine.requestStreamingGrowthAvoidance(
      { candidateId: "streaming-card", x: 0, y: 0, width: 400, height: 420 },
      1750,
    );
    expect(applied2).toBe(true);
    expect(engine.getNode("frozen-card")?.avoidTargetX).toBe(0);
    expect(engine.getNode("frozen-card")?.avoidTargetY).toBe(444);
  });

  it("preserves already-rotated Atlas macro graph pose when adding a new topic via loadGraph", () => {
    const engine = new PhysicsEngine("atlas");
    engine.loadGraph(
      [
        { id: "ws-0", x: 0, y: 0, radius: 14 },
        { id: "ws-1", x: 200, y: 0, radius: 10 },
      ],
      [{ sourceId: "ws-0", targetId: "ws-1", weight: 1 }],
    );

    engine.rotateStep(0, 0, Math.PI / 2, 100);
    const rotatedHx = engine.getNode("ws-1")?.hx ?? 0;
    const rotatedHy = engine.getNode("ws-1")?.hy ?? 0;
    expect(rotatedHx).toBeCloseTo(0, 4);
    expect(rotatedHy).toBeCloseTo(200, 4);

    // Adding a new topic calls loadGraph with original unrotated ws.x/ws.y for existing topics
    engine.loadGraph(
      [
        { id: "ws-0", x: 0, y: 0, radius: 14 },
        { id: "ws-1", x: 200, y: 0, radius: 10 },
        { id: "ws-new", x: 100, y: 100, radius: 8 },
      ],
      [
        { sourceId: "ws-0", targetId: "ws-1", weight: 1 },
        { sourceId: "ws-0", targetId: "ws-new", weight: 0.3 },
      ],
    );

    expect(engine.getNode("ws-1")?.hx).toBeCloseTo(rotatedHx, 4);
    expect(engine.getNode("ws-1")?.hy).toBeCloseTo(rotatedHy, 4);
  });

  it("guards against NaN, Infinity, negative dt, and zoom <= 0 without producing NaN", () => {
    const engine = new PhysicsEngine("atlas");
    engine.loadGraph([{ id: "n1", x: 10, y: 20, radius: 10 }], []);

    const badCam = { x: 0, y: 0, zoom: 0, vx: 0, vy: 0 };
    const pointer = { x: 15, y: 25, velocityPxPerSec: 10, inside: true };

    engine.step(Number.NaN, { nowMs: Number.NaN, camera: badCam, pointer });
    engine.step(Number.POSITIVE_INFINITY, { nowMs: 100, camera: badCam, pointer });
    engine.step(Number.NEGATIVE_INFINITY, { nowMs: 120, camera: { ...badCam, zoom: -2 }, pointer });
    engine.step(-1, { nowMs: 140, camera: { ...badCam, zoom: Number.NaN }, pointer });
    engine.step(1 / 60, { nowMs: 160, camera: badCam, pointer });

    const n1 = engine.getNode("n1");
    expect(Number.isFinite(n1?.px)).toBe(true);
    expect(Number.isFinite(n1?.py)).toBe(true);
    expect(Number.isFinite(n1?.vx)).toBe(true);
    expect(Number.isFinite(n1?.vy)).toBe(true);
    expect(Number.isFinite(n1?.ox)).toBe(true);
    expect(Number.isFinite(n1?.oy)).toBe(true);
  });

  it("rolls back dragged node coordinates in workspace_near_mid when endDrag(false) cancels a drag", () => {
    const engine = new PhysicsEngine("workspace_near_mid");
    engine.loadGraph([{ id: "card-1", x: 120, y: 240, radius: 10, width: 400, height: 220 }], []);

    engine.beginDrag("card-1");
    engine.moveDrag("card-1", 500, 680);
    expect(engine.getNode("card-1")?.px).toBe(500);
    expect(engine.getNode("card-1")?.py).toBe(680);

    engine.endDrag(false);
    const rolledBack = engine.getNode("card-1");
    expect(rolledBack?.px).toBe(120);
    expect(rolledBack?.py).toBe(240);
    expect(rolledBack?.hx).toBe(120);
    expect(rolledBack?.hy).toBe(240);
    expect(rolledBack?.baseX).toBe(120);
    expect(rolledBack?.baseY).toBe(240);
  });
});
