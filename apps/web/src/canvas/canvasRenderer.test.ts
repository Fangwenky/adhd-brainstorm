import { createCanvasEdge, createNoteNode, resolveTheme } from "@adhd-brainstorm/shared";
import { describe, expect, it, vi } from "vitest";
import {
  Canvas2DRenderer,
  CROSS_LINK_INK_ALPHA,
  CROSS_LINK_LINE_WIDTH_PX,
  computeEdgeDisconnectButtonPos,
  computeEdgeLabelRect,
  EDGE_LABEL_MIN_ZOOM,
  EDGE_LABEL_OVERLAP_MARGIN_PX,
  estimateEdgeLabelTextWidth,
  evaluateCubicBezierMidpoint,
  shouldRenderEdgeLabel,
  type WorkspaceRenderFrame,
} from "./canvasRenderer.js";
import type { CubicBezier, RoutedEdge } from "./edgeRouting.js";
import { computeLodMetrics } from "./lod.js";

interface RecordedStroke {
  readonly lineWidth: number;
  readonly strokeStyle: string;
  readonly dash: readonly number[];
}

interface RecordedFillText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly fillStyle: string;
  readonly font: string;
}

function createMockCanvasContext() {
  const strokes: RecordedStroke[] = [];
  const fillTexts: RecordedFillText[] = [];
  const roundRects: Array<{ x: number; y: number; w: number; h: number; r: number }> = [];
  const dashCalls: number[][] = [];
  let currentDash: number[] = [];

  const ctx = {
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineDashOffset: 0,
    font: "",
    textAlign: "start",
    textBaseline: "alphabetic",
    globalAlpha: 1,
    setTransform: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    bezierCurveTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    closePath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    rotate: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 11 })),
    setLineDash: vi.fn((dash: number[]) => {
      currentDash = [...dash];
      dashCalls.push([...dash]);
    }),
    roundRect: vi.fn((x: number, y: number, w: number, h: number, r: number) => {
      roundRects.push({ x, y, w, h, r });
    }),
    stroke: vi.fn(() => {
      strokes.push({
        lineWidth: ctx.lineWidth,
        strokeStyle: String(ctx.strokeStyle),
        dash: [...currentDash],
      });
    }),
    fillText: vi.fn((text: string, x: number, y: number) => {
      fillTexts.push({
        text,
        x,
        y,
        fillStyle: String(ctx.fillStyle),
        font: ctx.font,
      });
    }),
  };

  const canvas = {
    getContext: vi.fn(() => ctx),
  } as unknown as HTMLCanvasElement;

  return { canvas, ctx, strokes, fillTexts, roundRects, dashCalls };
}

function buildFrame(overrides: Partial<WorkspaceRenderFrame> = {}): WorkspaceRenderFrame {
  const n1 = createNoteNode({
    id: "n1",
    workspaceId: "ws-1",
    title: "Source",
    x: 0,
    y: 0,
    width: 240,
    height: 120,
    createdAt: 1_000,
    updatedAt: 1_000,
  });
  const n2 = createNoteNode({
    id: "n2",
    workspaceId: "ws-1",
    title: "Target",
    x: 420,
    y: 0,
    width: 240,
    height: 120,
    createdAt: 1_001,
    updatedAt: 1_001,
  });
  const edge = createCanvasEdge({
    id: "e-cross",
    workspaceId: "ws-1",
    sourceNodeId: "n1",
    targetNodeId: "n2",
    kind: "cross_link",
    label: "依赖",
    createdAt: 1_002,
    updatedAt: 1_002,
  });
  const curve: CubicBezier = [240, 60, 300, 60, 360, 60, 420, 60];
  const routed: RoutedEdge = {
    id: edge.id,
    sourceId: "n1",
    targetId: "n2",
    sides: ["r", "l"],
    curve,
    mid: [330, 60],
    start: [240, 60],
    end: [420, 60],
    hasSourceAnchorDot: false,
  };
  const zoom = overrides.camera?.zoom ?? 1;
  return {
    nowSec: 1,
    nowMs: 1_000,
    camera: { x: 0, y: 0, zoom, vx: 0, vy: 0 },
    lod: computeLodMetrics(zoom),
    nodes: [
      { node: n1, height: 120, offsetX: 0, offsetY: 0, textLength: 10, streaming: false },
      { node: n2, height: 120, offsetX: 0, offsetY: 0, textLength: 10, streaming: false },
    ],
    edges: [edge],
    routedEdges: [routed],
    hoveredEdgeId: null,
    selectedEdgeId: null,
    highlightedEdgeTargetId: null,
    highlightedGroupMemberIds: null,
    bornAtMsByEdgeId: new Map(),
    fadingEdges: [],
    rubberBand: null,
    reducedMotion: true,
    ...overrides,
  };
}

describe("canvasRenderer — cross_link monochrome styling & edge relationship labels", () => {
  it("evaluates exact cubic Bézier midpoint and computes centered pill rect", () => {
    const curve: CubicBezier = [0, 0, 0, 100, 100, 100, 100, 0];
    const mid = evaluateCubicBezierMidpoint(curve);
    expect(mid.x).toBeCloseTo(50, 5);
    expect(mid.y).toBeCloseTo(75, 5);

    const pill = computeEdgeLabelRect(mid.x, mid.y, 24);
    expect(pill.w).toBe(24 + 12);
    expect(pill.x).toBeCloseTo(mid.x - pill.w / 2, 5);
    expect(pill.y).toBeCloseTo(mid.y - pill.h / 2, 5);
    expect(pill.radius).toBe(4);
  });

  it("auto-hides labels when zoom < 0.75 or overlapping a card rect (+4px margin), unless hovered/selected", () => {
    const pill = computeEdgeLabelRect(330, 60, 22);
    const nonOverlappingCard = { x: 0, y: 0, w: 240, h: 120 };
    const overlappingCard = {
      x: pill.x + pill.w + EDGE_LABEL_OVERLAP_MARGIN_PX - 1,
      y: pill.y,
      w: 100,
      h: 100,
    };

    expect(
      shouldRenderEdgeLabel({
        label: "依赖",
        zoom: 1,
        labelRect: pill,
        cardRects: [nonOverlappingCard],
        isHoveredOrSelected: false,
      }),
    ).toBe(true);

    // Zoom < 0.75 hides label
    expect(
      shouldRenderEdgeLabel({
        label: "依赖",
        zoom: EDGE_LABEL_MIN_ZOOM - 0.01,
        labelRect: pill,
        cardRects: [nonOverlappingCard],
        isHoveredOrSelected: false,
      }),
    ).toBe(false);

    // Card within 4px overlap margin hides label
    expect(
      shouldRenderEdgeLabel({
        label: "依赖",
        zoom: 1,
        labelRect: pill,
        cardRects: [overlappingCard],
        isHoveredOrSelected: false,
      }),
    ).toBe(false);

    // Hover/selected ALWAYS overrides both low zoom and card overlap
    expect(
      shouldRenderEdgeLabel({
        label: "依赖",
        zoom: 0.4,
        labelRect: pill,
        cardRects: [overlappingCard],
        isHoveredOrSelected: true,
      }),
    ).toBe(true);
  });

  it("renders cross_link as solid 1px 24% theme-ink curve (never dashed) with horizontal midpoint knockout label in both Paper & Star themes", () => {
    for (const themeId of ["paper", "star"] as const) {
      const theme = resolveTheme(themeId);
      const mock = createMockCanvasContext();
      const renderer = new Canvas2DRenderer(mock.canvas, theme);
      renderer.resize(1200, 800, 1);

      renderer.renderWorkspace(buildFrame());

      // Never calls setLineDash with non-empty dashes for steady cross_link
      for (const dash of mock.dashCalls) {
        expect(dash).toEqual([]);
      }
      expect(mock.ctx.rotate).not.toHaveBeenCalled();

      // Solid 1px 24% ink stroke from ResolvedTheme
      expect(mock.strokes).toHaveLength(1);
      expect(mock.strokes[0]?.lineWidth).toBe(CROSS_LINK_LINE_WIDTH_PX);
      expect(mock.strokes[0]?.strokeStyle).toBe(theme.inkAlpha(CROSS_LINK_INK_ALPHA));
      expect(mock.strokes[0]?.dash).toEqual([]);

      // Knockout rounded pill + horizontal text at midpoint in ink-2
      expect(mock.roundRects.length).toBeGreaterThanOrEqual(1);
      expect(mock.roundRects[0]?.r).toBe(4);
      expect(mock.fillTexts).toHaveLength(1);
      expect(mock.fillTexts[0]?.text).toBe("依赖");
      expect(mock.fillTexts[0]?.x).toBeCloseTo(330, 5);
      expect(mock.fillTexts[0]?.y).toBeCloseTo(60, 5);
      expect(mock.fillTexts[0]?.fillStyle).toBe(theme.ink2);
    }
  });

  it("hides label at zoom < 0.75 and overrides to show in ink-1 when hovered or selected", () => {
    const theme = resolveTheme("paper");

    // Low zoom without hover -> hidden
    const mockHidden = createMockCanvasContext();
    const rendererHidden = new Canvas2DRenderer(mockHidden.canvas, theme);
    rendererHidden.resize(1200, 800, 1);
    rendererHidden.renderWorkspace(
      buildFrame({
        camera: { x: 0, y: 0, zoom: 0.6, vx: 0, vy: 0 },
        lod: computeLodMetrics(0.6),
        hoveredEdgeId: null,
        selectedEdgeId: null,
      }),
    );
    expect(mockHidden.fillTexts).toHaveLength(0);

    // Low zoom WITH hover -> shown in ink-1
    const mockHovered = createMockCanvasContext();
    const rendererHovered = new Canvas2DRenderer(mockHovered.canvas, theme);
    rendererHovered.resize(1200, 800, 1);
    rendererHovered.renderWorkspace(
      buildFrame({
        camera: { x: 0, y: 0, zoom: 0.6, vx: 0, vy: 0 },
        lod: computeLodMetrics(0.6),
        hoveredEdgeId: "e-cross",
      }),
    );
    expect(mockHovered.fillTexts).toHaveLength(1);
    expect(mockHovered.fillTexts[0]?.text).toBe("依赖");
    expect(mockHovered.fillTexts[0]?.fillStyle).toBe(theme.ink1);
  });

  it("[R2 P2-5] offsets the × disconnect button outside the label pill bounds when edge has a non-empty label", () => {
    // Unlabeled edge -> exact midpoint
    expect(computeEdgeDisconnectButtonPos(300, 150, "")).toEqual({ x: 300, y: 150 });
    expect(computeEdgeDisconnectButtonPos(300, 150, "   ")).toEqual({ x: 300, y: 150 });

    // Short Chinese label ("依赖" / "对比") -> button circle stays strictly outside label pill
    const label = "依赖";
    const pill = computeEdgeLabelRect(300, 150, estimateEdgeLabelTextWidth(label));
    const btnPos = computeEdgeDisconnectButtonPos(300, 150, label);
    const buttonRadius = 10;

    expect(btnPos.x).toBe(300);
    expect(btnPos.y + buttonRadius).toBeLessThan(pill.y);
  });

  it("[v0.8-M2] NEVER renders text labels on parent-child branch edges even when hovered", () => {
    const theme = resolveTheme("paper");
    const mock = createMockCanvasContext();
    const renderer = new Canvas2DRenderer(mock.canvas, theme);
    renderer.resize(1200, 800, 1);

    const branchEdge = createCanvasEdge({
      id: "e-branch",
      workspaceId: "ws-1",
      sourceNodeId: "n1",
      targetNodeId: "n2",
      kind: "branch",
      label: "上下文",
      createdAt: 1_002,
      updatedAt: 1_002,
    });
    const base = buildFrame();
    const firstRouted = base.routedEdges[0];
    expect(firstRouted).toBeDefined();
    if (!firstRouted) return;
    renderer.renderWorkspace({
      ...base,
      edges: [branchEdge],
      routedEdges: [{ ...firstRouted, id: branchEdge.id }],
      hoveredEdgeId: branchEdge.id,
    });
    expect(mock.fillTexts).toHaveLength(0);
  });

  it("[v0.8-M2 R2 P1-6] NEVER draws card-sized far-LOD back-boxes in Mid LOD within (0.425, 0.475)", () => {
    const theme = resolveTheme("paper");
    const mock = createMockCanvasContext();
    const renderer = new Canvas2DRenderer(mock.canvas, theme);
    renderer.resize(1200, 800, 1);

    // Zoom 0.46 is inside the (0.45, 0.475) band where continuous lod.farProgress > 0 & morphProgress === 0,
    // while discrete hysteresis workspaceLod is still "mid".
    renderer.renderWorkspace(
      buildFrame({
        camera: { x: 0, y: 0, zoom: 0.46, vx: 0, vy: 0 },
        lod: computeLodMetrics(0.46),
        workspaceLod: "mid",
        edges: [],
        routedEdges: [],
      }),
    );

    // Zero node silhouettes / opaque card boxes may be drawn on canvas in Mid LOD
    expect(mock.roundRects).toHaveLength(0);
    expect(mock.ctx.fill).not.toHaveBeenCalled();
  });

  it("[v0.8-M2 R2 P2-6] hides cross_link labels between direct parent-child pairs (parentId or parallel branch edge) even when hovered", () => {
    const theme = resolveTheme("paper");
    const base = buildFrame();
    const firstRouted = base.routedEdges[0];
    expect(firstRouted).toBeDefined();
    if (!firstRouted) return;

    // Case 1: Direct parentId link between n1 -> n2 with cross_link
    const n1 = createNoteNode({
      id: "n1",
      workspaceId: "ws-1",
      title: "Parent",
      x: 0,
      y: 0,
      width: 200,
      height: 40,
      createdAt: 1,
      updatedAt: 1,
    });
    const n2Child = createNoteNode({
      id: "n2",
      workspaceId: "ws-1",
      parentId: "n1",
      title: "Child",
      x: 320,
      y: 0,
      width: 200,
      height: 36,
      createdAt: 2,
      updatedAt: 2,
    });
    const mockParentChild = createMockCanvasContext();
    const renderer1 = new Canvas2DRenderer(mockParentChild.canvas, theme);
    renderer1.resize(1200, 800, 1);
    renderer1.renderWorkspace({
      ...base,
      workspaceLod: "full",
      nodes: [
        {
          node: n1,
          width: 200,
          height: 40,
          offsetX: 0,
          offsetY: 0,
          textLength: 6,
          streaming: false,
        },
        {
          node: n2Child,
          width: 200,
          height: 36,
          offsetX: 0,
          offsetY: 0,
          textLength: 5,
          streaming: false,
        },
      ],
      hoveredEdgeId: "e-cross",
    });
    expect(mockParentChild.fillTexts).toHaveLength(0);

    // Case 2: Parallel active branch edge between n1 & n2 (even without parentId field)
    const parallelBranch = createCanvasEdge({
      id: "e-branch-parallel",
      workspaceId: "ws-1",
      sourceNodeId: "n1",
      targetNodeId: "n2",
      kind: "branch",
      label: "",
      createdAt: 3,
      updatedAt: 3,
    });
    const mockParallel = createMockCanvasContext();
    const renderer2 = new Canvas2DRenderer(mockParallel.canvas, theme);
    renderer2.resize(1200, 800, 1);
    renderer2.renderWorkspace({
      ...base,
      workspaceLod: "full",
      edges: [...base.edges, parallelBranch],
      routedEdges: [firstRouted, { ...firstRouted, id: parallelBranch.id }],
      hoveredEdgeId: "e-cross",
    });
    expect(mockParallel.fillTexts).toHaveLength(0);
  });
});
