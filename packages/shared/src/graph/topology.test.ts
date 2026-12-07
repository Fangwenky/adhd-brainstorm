import { describe, expect, it } from "vitest";
import { createCanvasEdge } from "../schema/domain.js";
import { isThemeId, MOTION_TOKENS, resolveTheme, THEMES } from "../theme/tokens.js";
import {
  computeTopologicalDepths,
  edgeCurveSign,
  getBranchChildCount,
  staggeredPhaseDelaySec,
  wouldCreateBranchCycle,
} from "./topology.js";

describe("graph topology & theme tokens", () => {
  it("exposes exact frozen Paper Light and Starfield Dark tokens", () => {
    expect(THEMES.paper.surface.canvas).toBe("#FAF9F6");
    expect(THEMES.paper.surface.card).toBe("#FFFFFF");
    expect(THEMES.paper.ink[1]).toBe("#1C1B19");
    expect(THEMES.star.surface.canvas).toBe("#0D0D0F");
    expect(THEMES.star.background.kind).toBe("stars");

    expect(isThemeId("paper")).toBe(true);
    expect(isThemeId("star")).toBe(true);
    expect(isThemeId("neon")).toBe(false);

    const resolvedPaper = resolveTheme("paper");
    expect(resolvedPaper.inkAlpha(0.32)).toBe("rgba(28, 27, 25, 0.32)");
    expect(resolvedPaper.inkAlpha(1.5)).toBe("rgba(28, 27, 25, 1)");
  });

  it("preserves exact frozen motion spring parameters", () => {
    expect(MOTION_TOKENS.springs.enter).toEqual({ k: 170, c: 26, m: 1 });
    expect(MOTION_TOKENS.springs.exit).toEqual({ k: 200, c: 28, m: 1 });
    expect(MOTION_TOKENS.springs.land).toEqual({ k: 260, c: 18, m: 1 });
    expect(MOTION_TOKENS.springs.avoid).toEqual({ k: 210, c: 29, m: 1 });
    expect(MOTION_TOKENS.network.ka).toBe(24);
    expect(MOTION_TOKENS.network.kl).toBe(30);
    expect(MOTION_TOKENS.network.c).toBe(9);
    expect(MOTION_TOKENS.network.fixedHz).toBe(120);
    expect(MOTION_TOKENS.network.postSelectionSettleMs).toBe(600);
  });

  it("detects DAG branch cycles while ignoring cross_link edges", () => {
    const edges = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "w",
        sourceNodeId: "A",
        targetNodeId: "B",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "w",
        sourceNodeId: "B",
        targetNodeId: "C",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: "w",
        sourceNodeId: "C",
        targetNodeId: "D",
        kind: "cross_link",
      }),
    ];

    expect(wouldCreateBranchCycle(edges, "C", "A")).toBe(true);
    expect(wouldCreateBranchCycle(edges, "B", "A")).toBe(true);
    expect(wouldCreateBranchCycle(edges, "A", "A")).toBe(true);
    expect(wouldCreateBranchCycle(edges, "A", "C")).toBe(false);
    expect(wouldCreateBranchCycle(edges, "D", "A")).toBe(false);
    expect(getBranchChildCount(edges, "A")).toBe(1);
    expect(getBranchChildCount(edges, "C")).toBe(0);
  });

  it("computes undirected BFS topological depths for rotation wave lag", () => {
    const depths = computeTopologicalDepths(
      ["hub", "n1", "n2", "n3", "isolated"],
      [
        { sourceId: "hub", targetId: "n1" },
        { sourceId: "n1", targetId: "n2" },
        { sourceId: "n2", targetId: "n3" },
      ],
      "hub",
    );

    expect(depths.get("hub")).toBe(0);
    expect(depths.get("n1")).toBe(1);
    expect(depths.get("n2")).toBe(2);
    expect(depths.get("n3")).toBe(3);
    expect(depths.get("isolated")).toBe(9);
  });

  it("ignores edges with endpoints outside nodeIds in computeTopologicalDepths", () => {
    const depths = computeTopologicalDepths(
      ["hub", "n1", "n2"],
      [
        { sourceId: "hub", targetId: "n1" },
        { sourceId: "n1", targetId: "ghost-node" },
        { sourceId: "ghost-node", targetId: "n2" },
        { sourceId: "external-a", targetId: "external-b" },
      ],
      "hub",
    );

    expect(Array.from(depths.keys())).toEqual(["hub", "n1", "n2"]);
    expect(depths.has("ghost-node")).toBe(false);
    expect(depths.has("external-a")).toBe(false);
    expect(depths.get("hub")).toBe(0);
    expect(depths.get("n1")).toBe(1);
    // n2 is NOT reachable because the only path goes through excluded ghost-node
    expect(depths.get("n2")).toBe(9);
  });

  it("produces deterministic curve signs and staggered streaming phases", () => {
    expect(edgeCurveSign("A", "B")).toBe(edgeCurveSign("B", "A"));
    const phaseA = staggeredPhaseDelaySec("branch-1");
    const phaseB = staggeredPhaseDelaySec("branch-2");
    expect(phaseA).toBeLessThanOrEqual(0);
    expect(phaseA).toBeGreaterThan(-2.4);
    expect(phaseA).not.toBe(phaseB);
  });
});
