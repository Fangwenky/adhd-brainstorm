import type { LayoutDensity, SpatialOrganizeMode } from "../model/agentTools.js";
import { extractFallbackKeyPoints } from "../model/structuredOutput.js";
import {
  type CanvasEdge,
  type CanvasNode,
  type CanvasNodeKind,
  DEFAULT_CARD_WIDTHS,
  hasAiAnswer,
  isNoteLikeKind,
} from "../schema/domain.js";
import { type DerivedWorkspaceGroup, deriveWorkspaceGroups } from "./groups.js";

/** Default horizontal column gap (px) between parent and child columns (v0.8 right-tree compatibility). */
export const AUTO_LAYOUT_COLUMN_GAP_PX = 56;

/** Compact horizontal column gap (px) for balanced bidirectional contour tree layout. */
export const AUTO_LAYOUT_BALANCED_COLUMN_GAP_PX = 48;

/** Default minimum clearance (px) enforced between sibling cards on both axes. */
export const AUTO_LAYOUT_MIN_GAP_PX = 12;

/** Default vertical gap (px) separating adjacent sibling subtrees in a tree column. */
export const AUTO_LAYOUT_SUBTREE_GAP_PX = 16;

/** Default vertical gap (px) separating distinct workspace groups. */
export const AUTO_LAYOUT_GROUP_GAP_PX = 28;

const AUTO_LAYOUT_DENSITY_PRESETS: Readonly<
  Record<
    LayoutDensity,
    {
      readonly columnGap: number;
      readonly siblingGap: number;
      readonly subtreeGap: number;
      readonly groupGap: number;
    }
  >
> = {
  compact: { columnGap: 40, siblingGap: 8, subtreeGap: 12, groupGap: 22 },
  balanced: {
    columnGap: AUTO_LAYOUT_BALANCED_COLUMN_GAP_PX,
    siblingGap: AUTO_LAYOUT_MIN_GAP_PX,
    subtreeGap: AUTO_LAYOUT_SUBTREE_GAP_PX,
    groupGap: AUTO_LAYOUT_GROUP_GAP_PX,
  },
  spacious: { columnGap: 64, siblingGap: 16, subtreeGap: 24, groupGap: 40 },
};

/** Maximum iterations for bounded local 2-hop collision relaxation. */
export const AUTO_LAYOUT_DEFAULT_RELAX_ITERATIONS = 8;

/** Maximum downward/upward travel (px) within a column before shifting to the next column. */
export const AUTO_LAYOUT_MAX_VERTICAL_TRAVEL_PX = 1400;

/** Conservative collapsed pure-title capsule heights (px) by card kind when DOM dimensions are unavailable. */
export const AUTO_LAYOUT_CONSERVATIVE_HEIGHTS: Readonly<Record<CanvasNodeKind, number>> = {
  ai_branch: 38,
  note: 38,
  table: 38,
  timeline_task: 38,
};

/** Default collapsed pure-title capsule widths (px) by card kind when no title/DOM width is given. */
export const AUTO_LAYOUT_COLLAPSED_DEFAULT_WIDTHS: Readonly<Record<CanvasNodeKind, number>> = {
  ai_branch: 180,
  note: 180,
  table: 210,
  timeline_task: 200,
};

export interface LayoutPoint {
  readonly x: number;
  readonly y: number;
}

export interface NodeSizeInput {
  readonly width: number;
  readonly height: number;
}

export type LayoutSize = NodeSizeInput;

export interface EstimateNodeSizeOptions {
  readonly fontScaleFactor?: number;
  /**
   * When false (default in v0.8-M2), returns the collapsed pure-title capsule dimensions used by
   * all layout computations and edge routing anchors. When true, returns the expanded floating
   * detail card dimensions.
   */
  readonly expanded?: boolean;
  /** Optional explicit tree-root override (defaults to `node.isRoot`). */
  readonly isRoot?: boolean;
}

export interface RelaxAfterNodeResizeOptions {
  readonly updatedNodeIds: readonly string[];
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeSizes?: ReadonlyMap<string, LayoutSize>;
  readonly pinnedNodeIds?: ReadonlySet<string>;
  readonly busyNodeIds?: ReadonlySet<string>;
  readonly minGap?: number;
  readonly fontScaleFactor?: number;
}

export interface LayoutRect {
  readonly id?: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type AutoLayoutMode = "balanced" | "right";
export type AutoLayoutDirection = "bidirectional" | "right";
export type NodeBranchSide = "left" | "right";

export interface PlaceNewBrainstormNodeOptions {
  readonly parentId: string | null;
  readonly newNodeKind?: CanvasNodeKind;
  readonly newNodeSize?: Partial<NodeSizeInput>;
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeSizes?: ReadonlyMap<string, NodeSizeInput>;
  readonly pinnedNodeIds?: ReadonlySet<string>;
  readonly hiddenNodeIds?: ReadonlySet<string>;
  readonly layoutMode?: AutoLayoutMode;
  readonly layoutDirection?: AutoLayoutDirection;
  readonly viewportAnchor?: Readonly<LayoutPoint> | null;
  readonly columnGap?: number;
  readonly minGap?: number;
  readonly groupGap?: number;
  readonly maxVerticalTravel?: number;
  readonly fontScaleFactor?: number;
}

export interface LayoutReparentedSubtreeOptions {
  readonly nodeId: string;
  readonly newParentId: string | null;
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeSizes?: ReadonlyMap<string, NodeSizeInput>;
  readonly pinnedNodeIds?: ReadonlySet<string>;
  readonly columnGap?: number;
  readonly minGap?: number;
  readonly groupGap?: number;
  readonly maxRelaxIterations?: number;
  readonly maxVerticalTravel?: number;
  readonly fontScaleFactor?: number;
}

export interface LayoutDeltaResult {
  readonly positions: ReadonlyMap<string, LayoutPoint>;
  readonly previousPositions: ReadonlyMap<string, LayoutPoint>;
  readonly movedNodeIds: readonly string[];
}

export interface OrganizeWorkspaceLayoutOptions {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeSizes?: ReadonlyMap<string, NodeSizeInput>;
  readonly pinnedNodeIds?: ReadonlySet<string>;
  /** Nodes currently being dragged or edited by the user; always strictly immovable. */
  readonly busyNodeIds?: ReadonlySet<string>;
  /** When true (default), pinned nodes stay at their exact (x, y) and unpinned nodes route around them. */
  readonly respectPinned?: boolean;
  readonly scope?: "workspace" | "group";
  readonly rootNodeId?: string;
  /**
   * Layout mode:
   * - `"balanced"` (default): bilateral contour tree centered on root when L1 branches >= 2;
   *   single branch grows right.
   * - `"right"`: legacy single-sided rightward contour tree.
   * - `"by_group"`: 2D aspect-ratio bin packing across multiple independent workspace groups.
   */
  readonly layoutMode?: SpatialOrganizeMode;
  /** Alias for `layoutMode`. */
  readonly mode?: SpatialOrganizeMode;
  /** Alias for `layoutMode` (`"bidirectional"` === `"balanced"`, `"right"` === `"right"`). */
  readonly layoutDirection?: AutoLayoutDirection;
  /** Optional spacing density preset (`"compact" | "balanced" | "spacious"`). */
  readonly density?: LayoutDensity;
  /**
   * Optional explicit side locks for level-1 branches (`branchRootId -> "left" | "right"`).
   * Takes precedence over existing side inference while keeping unspecified branches stable.
   */
  readonly branchSideOverrides?: ReadonlyMap<string, NodeBranchSide>;
  /**
   * When true (default), locks L1 branches that already reside clearly left/right of root to
   * their current side so multi-turn incremental edits never flip branches across the root.
   */
  readonly preserveExistingSides?: boolean;
  /** When true, ignores existing L1 branch sides and globally rebalances unpinned branches. */
  readonly forceRebalance?: boolean;
  /** Optional hidden node IDs (e.g. collapsed subtrees) excluded from layout & left untouched. */
  readonly hiddenNodeIds?: ReadonlySet<string>;
  readonly columnGap?: number;
  readonly siblingGap?: number;
  readonly subtreeGap?: number;
  readonly groupGap?: number;
  readonly fontScaleFactor?: number;
}

function finiteOr(value: number | undefined | null, fallback: number): number {
  return value !== undefined && value !== null && Number.isFinite(value) ? value : fallback;
}

function positiveFiniteOr(value: number | undefined | null, fallback: number): number {
  return value !== undefined && value !== null && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function compareNodesDeterministic(a: CanvasNode, b: CanvasNode): number {
  if (a.createdAt !== b.createdAt) {
    return a.createdAt - b.createdAt;
  }
  if (a.id < b.id) {
    return -1;
  }
  if (a.id > b.id) {
    return 1;
  }
  return 0;
}

const MAX_CANVAS_NOTE_KEY_POINTS = 5;
const MAX_CANVAS_NOTE_BROWSE_LINES = 8;
const MAX_CANVAS_TABLE_ROWS = 8;
const MAX_CANVAS_TIMELINE_ITEMS = 8;
const NOTE_BODY_HINT_CHAR_THRESHOLD = 120;
const EXPANDED_NOTE_CARD_WIDTH_PX = 300;
const EXPANDED_STRUCTURED_CARD_MAX_WIDTH_PX = 460;

function isBrainstormGeneratedNoteLike(node: CanvasNode): boolean {
  if (!hasAiAnswer(node)) {
    return false;
  }
  if ((node.prompt?.trim().length ?? 0) > 0) {
    return false;
  }
  return node.aiMeta?.status !== "streaming" && node.aiMeta?.status !== "queued";
}

function getNodeCollapsedTitle(node: CanvasNode): string {
  const cleanTitle = node.title.trim();
  if (cleanTitle.length > 0) {
    return cleanTitle;
  }
  if (isNoteLikeKind(node.kind)) {
    const promptFirstLine = (node.prompt ?? "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/^#{1,6}\s+/, "").trim())
      .find((line) => line.length > 0);
    if (promptFirstLine) {
      return promptFirstLine;
    }
    return "自由笔记";
  }
  if (node.kind === "table") {
    return "未命名表格";
  }
  return "未命名时间线";
}

function nodeHasCollapsedDetailIndicator(node: CanvasNode): boolean {
  if (isNoteLikeKind(node.kind)) {
    const hasKeyPoints = (node.aiMeta?.keyPoints ?? []).some((p) => p.trim().length > 0);
    return hasKeyPoints || node.content.trim().length > 0;
  }
  if (node.kind === "table") {
    return (node.table?.rows.length ?? 0) > 0 || (node.table?.caption?.trim().length ?? 0) > 0;
  }
  return (
    (node.timeline?.items.length ?? 0) > 0 || (node.timeline?.description?.trim().length ?? 0) > 0
  );
}

function estimateTextVisualWidthPx(text: string, fontSizePx: number): number {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x2e80 || cp > 0xffff) {
      width += fontSizePx * 1.05;
    } else if (cp === 9) {
      width += fontSizePx * 2;
    } else {
      width += fontSizePx * 0.6;
    }
  }
  return width;
}

function estimateWrappedLines(text: string, innerWidthPx: number, fontSizePx: number): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return 0;
  }
  const safeWidth = Math.max(48, innerWidthPx);
  const rawLines = trimmed.split(/\r?\n/);
  let totalLines = 0;
  let prevBlank = false;
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (line.length === 0) {
      if (!prevBlank && totalLines > 0) {
        totalLines += 0.4;
      }
      prevBlank = true;
      continue;
    }
    prevBlank = false;
    const visualWidth = estimateTextVisualWidthPx(line, fontSizePx);
    totalLines += Math.max(1, Math.ceil(visualWidth / safeWidth));
  }
  return Math.ceil(totalLines);
}

/**
 * Estimates a node's rendered `(width, height)` in px.
 *
 * - Default (`expanded: false`): pure-title collapsed capsule size (single-line ~36–40px,
 *   two-line ~56–62px, adaptive title width 140–230px, root up to 300px, table/timeline
 *   including compact badge width). Used by ALL layout calculations and edge routing anchors.
 * - Expanded (`expanded: true`): floating detail card size (~300px wide for notes, up to
 *   460px for tables/timelines).
 */
export function estimateNodeSize(
  node: CanvasNode,
  options?: EstimateNodeSizeOptions,
): NodeSizeInput {
  const scale = positiveFiniteOr(options?.fontScaleFactor, 1);

  if (options?.expanded !== true) {
    const isRoot = options?.isRoot ?? node.isRoot;
    const title = getNodeCollapsedTitle(node);
    const hasDetail = nodeHasCollapsedDetailIndicator(node);
    const fontSize = (isRoot ? 16 : 14) * scale;
    const padX = (isRoot ? 28 : 22) * scale;
    const rootPrefixW = isRoot ? 16 * scale : 0;
    const detailDotW = hasDetail ? 12 * scale : 0;

    let badgeW = 0;
    if (node.kind === "table") {
      const rowCount = node.table?.rows.length ?? 0;
      const colCount = node.table?.columns.length ?? 0;
      const badgeLabel = `${rowCount}×${colCount} 表`;
      badgeW = estimateTextVisualWidthPx(badgeLabel, 11 * scale) + 20 * scale;
    } else if (node.kind === "timeline_task") {
      const itemCount = node.timeline?.items.length ?? 0;
      const badgeLabel = `${itemCount} 项`;
      badgeW = estimateTextVisualWidthPx(badgeLabel, 11 * scale) + 20 * scale;
    }

    const chromeW = padX + rootPrefixW + detailDotW + badgeW;
    const titleVisualW = estimateTextVisualWidthPx(title, fontSize);
    const minW = Math.round(140 * scale);
    const maxW = isRoot
      ? Math.round(300 * scale)
      : node.kind === "table" || node.kind === "timeline_task"
        ? Math.round(268 * scale)
        : Math.round(230 * scale);
    const width = Math.round(Math.max(minW, Math.min(maxW, Math.ceil(titleVisualW + chromeW + 4))));

    const innerTitleW = Math.max(48, width - chromeW);
    const wrappedLines = Math.min(
      2,
      Math.max(1, estimateWrappedLines(title, innerTitleW, fontSize)),
    );
    const singleLineH = Math.ceil((isRoot ? 40 : 36) * scale);
    const twoLineH = Math.ceil((isRoot ? 62 : 56) * scale);
    const height = wrappedLines >= 2 ? twoLineH : singleLineH;
    return { width, height };
  }

  const width = isNoteLikeKind(node.kind)
    ? EXPANDED_NOTE_CARD_WIDTH_PX
    : Math.min(
        EXPANDED_STRUCTURED_CARD_MAX_WIDTH_PX,
        positiveFiniteOr(node.width, DEFAULT_CARD_WIDTHS[node.kind]),
      );
  const floorHeight = Math.ceil(120 * scale);

  if (isNoteLikeKind(node.kind)) {
    const nodeHasAi = hasAiAnswer(node);
    const isStreamingOrQueued =
      node.aiMeta?.status === "streaming" || node.aiMeta?.status === "queued";
    const isBrainstormCard = isBrainstormGeneratedNoteLike(node);
    const explicitKeyPoints = (node.aiMeta?.keyPoints ?? [])
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
      .slice(0, MAX_CANVAS_NOTE_KEY_POINTS);
    const keyPoints =
      explicitKeyPoints.length > 0
        ? explicitKeyPoints
        : nodeHasAi && !isStreamingOrQueued && node.content.trim().length > 0
          ? extractFallbackKeyPoints(node.content, MAX_CANVAS_NOTE_KEY_POINTS).slice(
              0,
              MAX_CANVAS_NOTE_KEY_POINTS,
            )
          : [];

    if (keyPoints.length > 0) {
      const baseChromeH = isBrainstormCard ? 74 : 74;
      const titleInnerW = Math.max(80, width - 36 - (node.isRoot ? 14 : 0));
      const titleLines = Math.max(
        1,
        estimateWrappedLines(node.title || "自由笔记", titleInnerW, 15 * scale),
      );
      const titleH = titleLines * (22 * scale);
      const dividerH = 14;
      const kpInnerW = Math.max(80, width - 44);
      let keyPointsH = 0;
      for (const kp of keyPoints) {
        const lines = Math.max(1, estimateWrappedLines(kp, kpInnerW, 13 * scale));
        keyPointsH += lines * (20 * scale);
      }
      keyPointsH += Math.max(0, keyPoints.length - 1) * (4 * scale);
      const bodyPreviewLines = Math.min(
        3,
        estimateWrappedLines(node.content, kpInnerW, 13 * scale),
      );
      const bodyPreviewH = bodyPreviewLines > 0 ? bodyPreviewLines * (20 * scale) + 8 : 0;
      const hasBodyHint =
        !isStreamingOrQueued && node.content.trim().length > NOTE_BODY_HINT_CHAR_THRESHOLD;
      const bodyHintH = hasBodyHint ? Math.ceil(16 * scale) : 0;
      const estimated = Math.ceil(
        baseChromeH + titleH + dividerH + keyPointsH + bodyPreviewH + bodyHintH,
      );
      return { width, height: Math.max(floorHeight, estimated) };
    }

    const baseChromeH = 68;
    const innerW = Math.max(80, width - 36);
    const titleLines = Math.max(1, estimateWrappedLines(node.title || "标题", innerW, 15 * scale));
    const titleH = titleLines * (22 * scale) + 6;
    const bodyLines = Math.min(
      MAX_CANVAS_NOTE_BROWSE_LINES,
      estimateWrappedLines(node.content, innerW, 13 * scale),
    );
    const bodyH = bodyLines * (21 * scale);
    const estimated = Math.ceil(baseChromeH + titleH + bodyH);
    return { width, height: Math.max(floorHeight, estimated) };
  }

  if (node.kind === "table") {
    const table = node.table;
    const baseChromeH = 56;
    const titleLines = Math.max(
      1,
      estimateWrappedLines(node.title || "未命名表格", Math.max(100, width - 56), 15 * scale),
    );
    const titleH = titleLines * (22 * scale) + 8;
    const captionH = table?.caption?.trim() ? Math.ceil(20 * scale) : 0;
    const cols = table?.columns ?? [];
    const colCount = Math.max(1, cols.length);
    const colInnerW = Math.max(48, (width - 28) / colCount - 20);
    let maxHeaderLines = 1;
    for (const col of cols) {
      const lines = Math.max(1, estimateWrappedLines(col.label, colInnerW, 13 * scale));
      if (lines > maxHeaderLines) {
        maxHeaderLines = lines;
      }
    }
    const headerRowH = maxHeaderLines * (19 * scale) + 17;
    const rows = table?.rows ?? [];
    const visibleRows = rows.slice(0, MAX_CANVAS_TABLE_ROWS);
    let rowsH = 0;
    for (const row of visibleRows) {
      let maxCellLines = 1;
      for (const col of cols) {
        const cellVal = Object.hasOwn(row.cells, col.id) ? (row.cells[col.id] ?? "") : "";
        const lines = Math.max(1, estimateWrappedLines(cellVal, colInnerW, 14 * scale));
        if (lines > maxCellLines) {
          maxCellLines = lines;
        }
      }
      rowsH += maxCellLines * (21 * scale) + 15;
    }
    const footerH = rows.length > MAX_CANVAS_TABLE_ROWS ? Math.ceil(26 * scale) : 0;
    const estimated = Math.ceil(baseChromeH + titleH + captionH + headerRowH + rowsH + footerH);
    return { width, height: Math.max(Math.ceil(160 * scale), estimated) };
  }

  // timeline_task (expanded)
  const timeline = node.timeline;
  const baseChromeH = 38;
  const innerW = Math.max(80, width - 44);
  const titleLines = Math.max(
    1,
    estimateWrappedLines(node.title || "未命名时间线", Math.max(80, width - 56), 15 * scale),
  );
  const titleH = titleLines * (22 * scale) + 8;
  const descH = timeline?.description?.trim()
    ? estimateWrappedLines(timeline.description, innerW, 13 * scale) * (19 * scale) + 6
    : 0;
  const axisH = Math.ceil(26 * scale);
  const items = timeline?.items ?? [];
  const visibleItems = items.slice(0, MAX_CANVAS_TIMELINE_ITEMS);
  const labelInnerW = Math.max(80, Math.min(innerW, width * 0.42));
  let itemsH = 0;
  for (const item of visibleItems) {
    const lines = Math.max(1, estimateWrappedLines(item.title, labelInnerW, 13 * scale));
    itemsH += lines * (20 * scale) + 12;
  }
  const footerH = items.length > MAX_CANVAS_TIMELINE_ITEMS ? Math.ceil(26 * scale) : 0;
  const estimated = Math.ceil(baseChromeH + titleH + descH + axisH + itemsH + footerH);
  return { width, height: Math.max(Math.ceil(160 * scale), estimated) };
}

/**
 * Resolves effective collapsed layout width and height (px) for a node, preferring measured/cached
 * `nodeSizes` (which are always collapsed title-capsule sizes), then explicit persisted fixture
 * dimensions, then collapsed pure-title `estimateNodeSize(node, { expanded: false })`.
 */
export function resolveLayoutNodeSize(
  node: CanvasNode,
  nodeSizes?: ReadonlyMap<string, NodeSizeInput>,
  options?: {
    readonly conservativeUpperBound?: boolean;
    readonly fontScaleFactor?: number;
    readonly isRoot?: boolean;
  },
): NodeSizeInput {
  const override = nodeSizes?.get(node.id);
  const estimateOpts: EstimateNodeSizeOptions = {
    expanded: false,
    ...(options?.fontScaleFactor !== undefined ? { fontScaleFactor: options.fontScaleFactor } : {}),
    ...(options?.isRoot !== undefined ? { isRoot: options.isRoot } : {}),
  };
  const estimated = estimateNodeSize(node, estimateOpts);
  const promotedImplicitRoot = options?.isRoot === true && !node.isRoot;

  if (override) {
    const rawWidth = positiveFiniteOr(override.width, estimated.width);
    const width = promotedImplicitRoot ? Math.max(rawWidth, estimated.width) : rawWidth;
    const measuredH = positiveFiniteOr(override.height, 0);
    if (measuredH > 0) {
      return {
        width,
        height:
          options?.conservativeUpperBound || promotedImplicitRoot
            ? Math.max(measuredH, estimated.height)
            : measuredH,
      };
    }
    return { width, height: estimated.height };
  }

  const persistedHeight = positiveFiniteOr(node.height, 0);
  if (persistedHeight > 0) {
    const rawWidth = positiveFiniteOr(node.width, estimated.width);
    const width = promotedImplicitRoot ? Math.max(rawWidth, estimated.width) : rawWidth;
    return {
      width,
      height:
        options?.conservativeUpperBound || promotedImplicitRoot
          ? Math.max(persistedHeight, estimated.height)
          : persistedHeight,
    };
  }

  return estimated;
}

/**
 * Returns true if two axis-aligned rectangles overlap or come strictly closer than `minGap` px.
 */
export function layoutRectsCollide(
  a: Readonly<LayoutRect>,
  b: Readonly<LayoutRect>,
  minGap = AUTO_LAYOUT_MIN_GAP_PX,
): boolean {
  const gap = Math.max(0, finiteOr(minGap, AUTO_LAYOUT_MIN_GAP_PX));
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

/**
 * Computes the Chebyshev separation gap between two rectangles.
 * Negative values indicate overlap; values >= `minGap` indicate safe clearance.
 */
export function computeRectAxisGap(a: Readonly<LayoutRect>, b: Readonly<LayoutRect>): number {
  const gapX = Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
  const gapY = Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
  return Math.max(gapX, gapY);
}

function collectActiveNodeRects(
  nodes: readonly CanvasNode[],
  nodeSizes?: ReadonlyMap<string, NodeSizeInput>,
  excludeIds?: ReadonlySet<string>,
  fontScaleFactor?: number,
): LayoutRect[] {
  const rects: LayoutRect[] = [];
  const sizeOpts = fontScaleFactor !== undefined ? { fontScaleFactor } : undefined;
  for (const node of nodes) {
    if (node.deletedAt !== null) {
      continue;
    }
    if (excludeIds?.has(node.id)) {
      continue;
    }
    const size = resolveLayoutNodeSize(node, nodeSizes, sizeOpts);
    rects.push({
      id: node.id,
      x: finiteOr(node.x, 0),
      y: finiteOr(node.y, 0),
      width: size.width,
      height: size.height,
    });
  }
  return rects;
}

function findColumnFreeDown(
  colX: number,
  startY: number,
  size: NodeSizeInput,
  obstacles: readonly LayoutRect[],
  minGap: number,
  maxTravel: number,
): number | null {
  let y = startY;
  for (let step = 0; step <= obstacles.length; step += 1) {
    const candidate: LayoutRect = { x: colX, y, width: size.width, height: size.height };
    let maxCollidingBottom = -Infinity;
    for (const obs of obstacles) {
      if (layoutRectsCollide(candidate, obs, minGap)) {
        const bottom = obs.y + obs.height;
        if (bottom > maxCollidingBottom) {
          maxCollidingBottom = bottom;
        }
      }
    }
    if (maxCollidingBottom === -Infinity) {
      return y;
    }
    const nextY = Math.ceil(maxCollidingBottom + minGap);
    const steppedY = nextY > y ? nextY : y + 1;
    if (steppedY - startY > maxTravel) {
      return null;
    }
    y = steppedY;
  }
  return null;
}

function findColumnFreeUp(
  colX: number,
  startY: number,
  size: NodeSizeInput,
  obstacles: readonly LayoutRect[],
  minGap: number,
  maxTravel: number,
): number | null {
  let y = startY;
  for (let step = 0; step <= obstacles.length; step += 1) {
    const candidate: LayoutRect = { x: colX, y, width: size.width, height: size.height };
    let minCollidingTop = Infinity;
    for (const obs of obstacles) {
      if (layoutRectsCollide(candidate, obs, minGap)) {
        if (obs.y < minCollidingTop) {
          minCollidingTop = obs.y;
        }
      }
    }
    if (minCollidingTop === Infinity) {
      return y;
    }
    const nextY = Math.floor(minCollidingTop - minGap - size.height);
    const steppedY = nextY < y ? nextY : y - 1;
    if (startY - steppedY > maxTravel) {
      return null;
    }
    y = steppedY;
  }
  return null;
}

function findBidirectionalCollisionFreePosition(
  anchor: Readonly<LayoutPoint>,
  size: NodeSizeInput,
  obstacles: readonly LayoutRect[],
  options: {
    readonly minGap: number;
    readonly columnGap: number;
    readonly maxVerticalTravel: number;
    readonly preferDirection: 1 | -1;
    readonly allowUpward?: boolean;
    readonly horizontalDirection?: 1 | -1;
  },
): LayoutPoint {
  const startX = Math.round(finiteOr(anchor.x, 0));
  const startY = Math.round(finiteOr(anchor.y, 0));
  const minGap = Math.max(0, options.minGap);
  const columnGap = Math.max(minGap, options.columnGap);
  const maxTravel = Math.max(size.height + minGap, options.maxVerticalTravel);
  const allowUpward = options.allowUpward ?? true;
  const horizontalDir: 1 | -1 = options.horizontalDirection ?? 1;
  const colStep = Math.ceil(size.width + columnGap);
  const maxCols = Math.max(16, obstacles.length + 2);

  for (let col = 0; col < maxCols; col += 1) {
    const colX = startX + col * horizontalDir * colStep;
    const downY = findColumnFreeDown(colX, startY, size, obstacles, minGap, maxTravel);
    const upY = allowUpward
      ? findColumnFreeUp(colX, startY, size, obstacles, minGap, maxTravel)
      : null;

    if (downY !== null && upY !== null) {
      const downDist = Math.abs(downY - startY);
      const upDist = Math.abs(upY - startY);
      if (downDist < upDist) {
        return { x: colX, y: downY };
      }
      if (upDist < downDist) {
        return { x: colX, y: upY };
      }
      return { x: colX, y: options.preferDirection >= 0 ? downY : upY };
    }
    if (downY !== null) {
      return { x: colX, y: downY };
    }
    if (upY !== null) {
      return { x: colX, y: upY };
    }
  }

  if (horizontalDir < 0) {
    let minLeft = startX;
    for (const obs of obstacles) {
      if (obs.x < minLeft) {
        minLeft = obs.x;
      }
    }
    return {
      x: Math.floor(Math.min(startX, minLeft - columnGap - size.width)),
      y: startY,
    };
  }

  let maxRight = startX;
  for (const obs of obstacles) {
    const right = obs.x + obs.width;
    if (right > maxRight) {
      maxRight = right;
    }
  }
  return {
    x: Math.ceil(Math.max(startX, maxRight + columnGap)),
    y: startY,
  };
}

function resolveEffectiveLayoutMode(
  layoutMode?: AutoLayoutMode,
  layoutDirection?: AutoLayoutDirection,
): AutoLayoutMode {
  if (layoutMode === "right" || layoutMode === "balanced") {
    return layoutMode;
  }
  return layoutDirection === "right" ? "right" : "balanced";
}

function resolveEffectiveOrganizeMode(
  layoutMode?: SpatialOrganizeMode,
  mode?: SpatialOrganizeMode,
  layoutDirection?: AutoLayoutDirection,
): SpatialOrganizeMode {
  const explicit = layoutMode ?? mode;
  if (explicit === "right" || explicit === "balanced" || explicit === "by_group") {
    return explicit;
  }
  return layoutDirection === "right" ? "right" : "balanced";
}

function buildActiveParentMap(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  hiddenNodeIds?: ReadonlySet<string>,
): {
  readonly activeById: ReadonlyMap<string, CanvasNode>;
  readonly parentById: ReadonlyMap<string, string>;
} {
  const activeById = new Map<string, CanvasNode>();
  for (const node of nodes) {
    if (node.deletedAt !== null || hiddenNodeIds?.has(node.id)) {
      continue;
    }
    activeById.set(node.id, node);
  }
  const parentById = new Map<string, string>();
  for (const edge of edges) {
    if (
      edge.deletedAt !== null ||
      edge.kind !== "branch" ||
      edge.sourceNodeId === edge.targetNodeId ||
      !activeById.has(edge.sourceNodeId) ||
      !activeById.has(edge.targetNodeId)
    ) {
      continue;
    }
    if (!parentById.has(edge.targetNodeId)) {
      parentById.set(edge.targetNodeId, edge.sourceNodeId);
    }
  }
  for (const node of activeById.values()) {
    if (
      node.parentId !== null &&
      node.parentId !== node.id &&
      activeById.has(node.parentId) &&
      !parentById.has(node.id)
    ) {
      parentById.set(node.id, node.parentId);
    }
  }
  return { activeById, parentById };
}

/**
 * Resolves whether each active node belongs to the `"left"` or `"right"` side of its tree root,
 * enabling UI controls (such as collapse/expand toggles) and incremental child placement to
 * attach on the outward growth edge away from the parent.
 */
export function resolveNodeBranchSide(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  nodeSizes?: ReadonlyMap<string, NodeSizeInput>,
  fontScaleFactor?: number,
): ReadonlyMap<string, NodeBranchSide> {
  const { activeById, parentById } = buildActiveParentMap(nodes, edges);
  const sideById = new Map<string, NodeBranchSide>();
  const sizeOpts = fontScaleFactor !== undefined ? { fontScaleFactor } : undefined;
  const centerXCache = new Map<string, number>();

  const getCenterX = (node: CanvasNode, isRoot: boolean): number => {
    const cacheKey = `${node.id}:${isRoot ? 1 : 0}`;
    const cached = centerXCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const size = resolveLayoutNodeSize(
      node,
      nodeSizes,
      isRoot ? { ...sizeOpts, isRoot: true } : sizeOpts,
    );
    const cx = finiteOr(node.x, 0) + size.width / 2;
    centerXCache.set(cacheKey, cx);
    return cx;
  };

  for (const node of activeById.values()) {
    const immediateParentId = parentById.get(node.id);
    if (!immediateParentId) {
      sideById.set(node.id, "right");
      continue;
    }

    // Walk up to tree root while tracking the depth-1 ancestor on this branch.
    let currId = node.id;
    let l1AncestorId = node.id;
    const visited = new Set<string>([currId]);
    let rootId = currId;
    while (true) {
      const pId = parentById.get(currId);
      if (!pId || visited.has(pId)) {
        rootId = currId;
        break;
      }
      visited.add(pId);
      l1AncestorId = currId;
      currId = pId;
      if (!parentById.has(currId)) {
        rootId = currId;
        break;
      }
    }

    const rootNode = activeById.get(rootId);
    const l1Node = activeById.get(l1AncestorId);
    if (rootNode && l1Node && rootId !== l1AncestorId) {
      const rootCx = getCenterX(rootNode, true);
      const l1Cx = getCenterX(l1Node, false);
      if (l1Cx < rootCx - 1) {
        sideById.set(node.id, "left");
        continue;
      }
      if (l1Cx > rootCx + 1) {
        sideById.set(node.id, "right");
        continue;
      }
    }

    const immediateParent = activeById.get(immediateParentId);
    if (immediateParent) {
      const parentCx = getCenterX(immediateParent, !parentById.has(immediateParent.id));
      const nodeCx = getCenterX(node, false);
      sideById.set(node.id, nodeCx < parentCx - 1 ? "left" : "right");
    } else {
      sideById.set(node.id, "right");
    }
  }

  return sideById;
}

function getActiveBranchChildIds(
  parentId: string,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
  excludeNodeId?: string,
  hiddenNodeIds?: ReadonlySet<string>,
): string[] {
  const activeIds = new Set<string>();
  for (const n of nodes) {
    if (n.deletedAt === null && !hiddenNodeIds?.has(n.id)) {
      activeIds.add(n.id);
    }
  }
  const childSet = new Set<string>();
  for (const edge of edges) {
    if (
      edge.deletedAt === null &&
      edge.kind === "branch" &&
      edge.sourceNodeId === parentId &&
      edge.targetNodeId !== parentId &&
      edge.targetNodeId !== excludeNodeId &&
      activeIds.has(edge.targetNodeId)
    ) {
      childSet.add(edge.targetNodeId);
    }
  }
  for (const node of nodes) {
    if (
      node.deletedAt === null &&
      !hiddenNodeIds?.has(node.id) &&
      node.parentId === parentId &&
      node.id !== parentId &&
      node.id !== excludeNodeId
    ) {
      childSet.add(node.id);
    }
  }
  return Array.from(childSet);
}

/**
 * Stable-anchor, direction-aware incremental placement for a newly added Brainstorm node.
 *
 * Invariants:
 * - Existing nodes and `pinnedNodeIds` are NEVER moved (displacement strictly `0`).
 * - With `parentId`:
 *   - If `parent` resides on a left-side subtree, new children extend to the LEFT
 *     (`parent.x - columnGap - newWidth`), preventing cross-back edges.
 *   - If `parent` is a tree root in `"balanced"` mode and already has >= 1 child, balances
 *     new L1 branches between right (+1) and left (-1); first branch always grows right.
 *   - Fans siblings symmetrically around the parent's vertical center and resolves collisions
 *     with `minGap` clearance.
 * - Without `parentId`: places at `(0, 0)` (or `viewportAnchor`) when the workspace is empty,
 *   or left-aligned `groupGap` below the existing bounding box.
 */
export function placeNewBrainstormNode(options: PlaceNewBrainstormNodeOptions): LayoutPoint {
  const kind: CanvasNodeKind = options.newNodeKind ?? "note";
  const resolvedMode = resolveEffectiveLayoutMode(options.layoutMode, options.layoutDirection);
  const newSize: NodeSizeInput = {
    width: positiveFiniteOr(options.newNodeSize?.width, AUTO_LAYOUT_COLLAPSED_DEFAULT_WIDTHS[kind]),
    height: positiveFiniteOr(options.newNodeSize?.height, AUTO_LAYOUT_CONSERVATIVE_HEIGHTS[kind]),
  };
  const defaultColGap =
    resolvedMode === "balanced" ? AUTO_LAYOUT_BALANCED_COLUMN_GAP_PX : AUTO_LAYOUT_COLUMN_GAP_PX;
  const columnGap = Math.max(0, finiteOr(options.columnGap, defaultColGap));
  const minGap = Math.max(0, finiteOr(options.minGap, AUTO_LAYOUT_MIN_GAP_PX));
  const groupGap = Math.max(minGap, finiteOr(options.groupGap, AUTO_LAYOUT_GROUP_GAP_PX));
  const maxVerticalTravel = Math.max(
    newSize.height + minGap,
    finiteOr(options.maxVerticalTravel, AUTO_LAYOUT_MAX_VERTICAL_TRAVEL_PX),
  );

  const obstacles = collectActiveNodeRects(
    options.nodes,
    options.nodeSizes,
    options.hiddenNodeIds,
    options.fontScaleFactor,
  );

  // Parented branch placement
  if (options.parentId !== null) {
    const parent = options.nodes.find(
      (n) => n.id === options.parentId && n.deletedAt === null && !options.hiddenNodeIds?.has(n.id),
    );
    if (parent) {
      const parentIsRoot =
        parent.isRoot ||
        (parent.parentId === null &&
          !options.edges.some(
            (e) =>
              e.deletedAt === null &&
              e.kind === "branch" &&
              e.targetNodeId === parent.id &&
              e.sourceNodeId !== parent.id &&
              !options.hiddenNodeIds?.has(e.sourceNodeId),
          ));
      const parentSize = resolveLayoutNodeSize(parent, options.nodeSizes, {
        ...(options.fontScaleFactor !== undefined
          ? { fontScaleFactor: options.fontScaleFactor }
          : {}),
        ...(parentIsRoot ? { isRoot: true } : {}),
      });
      // Keep parent obstacle rect aligned with promoted root width (up to 300px) to prevent overlap.
      if (parentIsRoot) {
        const obsIdx = obstacles.findIndex((obs) => obs.id === parent.id);
        if (obsIdx >= 0) {
          const existingObs = obstacles[obsIdx];
          if (existingObs) {
            obstacles[obsIdx] = {
              ...existingObs,
              width: Math.max(existingObs.width, parentSize.width),
              height: Math.max(existingObs.height, parentSize.height),
            };
          }
        }
      }
      const parentX = finiteOr(parent.x, 0);
      const parentY = finiteOr(parent.y, 0);
      const parentCenterX = parentX + parentSize.width / 2;
      const parentCenterY = parentY + parentSize.height / 2;

      const existingSiblings = getActiveBranchChildIds(
        parent.id,
        options.nodes,
        options.edges,
        undefined,
        options.hiddenNodeIds,
      );

      const visibleNodes = options.hiddenNodeIds
        ? options.nodes.filter((n) => !options.hiddenNodeIds?.has(n.id))
        : options.nodes;
      const visibleById = new Map<string, CanvasNode>();
      for (const n of visibleNodes) {
        if (n.deletedAt === null) {
          visibleById.set(n.id, n);
        }
      }
      const sizeOpts =
        options.fontScaleFactor !== undefined
          ? { fontScaleFactor: options.fontScaleFactor }
          : undefined;

      let horizontalDirection: 1 | -1 = 1;
      let sameSideCount = existingSiblings.length;

      if (!parentIsRoot) {
        const branchSides = resolveNodeBranchSide(
          visibleNodes,
          options.edges,
          options.nodeSizes,
          options.fontScaleFactor,
        );
        const parentSide = branchSides.get(parent.id) ?? "right";
        horizontalDirection = parentSide === "left" ? -1 : 1;
      } else if (resolvedMode === "balanced" && existingSiblings.length >= 1) {
        let rightCount = 0;
        let leftCount = 0;
        for (const sibId of existingSiblings) {
          const sibNode = visibleById.get(sibId);
          if (!sibNode) continue;
          const sibSize = resolveLayoutNodeSize(sibNode, options.nodeSizes, sizeOpts);
          const sibCx = finiteOr(sibNode.x, 0) + sibSize.width / 2;
          if (sibCx < parentCenterX - 1) {
            leftCount += 1;
          } else {
            rightCount += 1;
          }
        }
        if (rightCount > leftCount) {
          horizontalDirection = -1;
          sameSideCount = leftCount;
        } else {
          horizontalDirection = 1;
          sameSideCount = rightCount;
        }
      }

      const siblingIndex = sameSideCount;
      const ring = Math.ceil(siblingIndex / 2);
      const preferDirection: 1 | -1 = siblingIndex % 2 === 1 ? 1 : -1;
      const verticalStep = newSize.height + minGap;
      const idealY =
        siblingIndex === 0
          ? Math.round(parentCenterY - newSize.height / 2)
          : Math.round(parentCenterY - newSize.height / 2 + preferDirection * ring * verticalStep);
      const idealX =
        horizontalDirection < 0
          ? Math.round(parentX - columnGap - newSize.width)
          : Math.round(parentX + parentSize.width + columnGap);

      return findBidirectionalCollisionFreePosition({ x: idealX, y: idealY }, newSize, obstacles, {
        minGap,
        columnGap,
        maxVerticalTravel,
        preferDirection,
        allowUpward: true,
        horizontalDirection,
      });
    }
  }

  // Root / parentless placement
  if (obstacles.length === 0) {
    if (
      options.viewportAnchor &&
      Number.isFinite(options.viewportAnchor.x) &&
      Number.isFinite(options.viewportAnchor.y)
    ) {
      return {
        x: Math.round(options.viewportAnchor.x),
        y: Math.round(options.viewportAnchor.y),
      };
    }
    return { x: 0, y: 0 };
  }

  let minX = Infinity;
  let maxBottom = -Infinity;
  for (const obs of obstacles) {
    if (obs.x < minX) {
      minX = obs.x;
    }
    const bottom = obs.y + obs.height;
    if (bottom > maxBottom) {
      maxBottom = bottom;
    }
  }

  const rootAnchor: LayoutPoint = {
    x: Math.round(minX),
    y: Math.ceil(maxBottom + groupGap),
  };

  return findBidirectionalCollisionFreePosition(rootAnchor, newSize, obstacles, {
    minGap,
    columnGap,
    maxVerticalTravel,
    preferDirection: 1,
    allowUpward: false,
  });
}

function collectBranchSubtreeNodeIds(
  rootId: string,
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): string[] {
  const activeById = new Map<string, CanvasNode>();
  for (const node of nodes) {
    if (node.deletedAt === null) {
      activeById.set(node.id, node);
    }
  }
  if (!activeById.has(rootId)) {
    return [];
  }

  const childrenByParent = new Map<string, Set<string>>();
  for (const edge of edges) {
    if (
      edge.deletedAt === null &&
      edge.kind === "branch" &&
      activeById.has(edge.sourceNodeId) &&
      activeById.has(edge.targetNodeId)
    ) {
      let set = childrenByParent.get(edge.sourceNodeId);
      if (!set) {
        set = new Set<string>();
        childrenByParent.set(edge.sourceNodeId, set);
      }
      set.add(edge.targetNodeId);
    }
  }
  for (const node of activeById.values()) {
    if (node.parentId !== null && activeById.has(node.parentId)) {
      let set = childrenByParent.get(node.parentId);
      if (!set) {
        set = new Set<string>();
        childrenByParent.set(node.parentId, set);
      }
      set.add(node.id);
    }
  }

  const visited = new Set<string>([rootId]);
  const ordered: string[] = [rootId];
  let head = 0;
  while (head < ordered.length) {
    const currentId = ordered[head];
    head += 1;
    if (!currentId) {
      break;
    }
    const children = childrenByParent.get(currentId);
    if (!children) {
      continue;
    }
    const sortedChildren = Array.from(children)
      .map((id) => activeById.get(id))
      .filter((n): n is CanvasNode => n !== undefined)
      .sort(compareNodesDeterministic);
    for (const child of sortedChildren) {
      if (!visited.has(child.id)) {
        visited.add(child.id);
        ordered.push(child.id);
      }
    }
  }
  return ordered;
}

interface SubtreeMemberRel {
  readonly id: string;
  readonly relX: number;
  readonly relY: number;
  readonly width: number;
  readonly height: number;
  readonly origX: number;
  readonly origY: number;
}

function subtreeCollidesWithObstacles(
  rootX: number,
  rootY: number,
  members: readonly SubtreeMemberRel[],
  obstacles: readonly LayoutRect[],
  minGap: number,
): boolean {
  for (const member of members) {
    const rect: LayoutRect = {
      id: member.id,
      x: Math.round(rootX + member.relX),
      y: Math.round(rootY + member.relY),
      width: member.width,
      height: member.height,
    };
    for (const obs of obstacles) {
      if (layoutRectsCollide(rect, obs, minGap)) {
        return true;
      }
    }
  }
  return false;
}

function findRigidSubtreeAnchor(
  anchor: Readonly<LayoutPoint>,
  members: readonly SubtreeMemberRel[],
  obstacles: readonly LayoutRect[],
  options: {
    readonly minGap: number;
    readonly columnGap: number;
    readonly maxVerticalTravel: number;
    readonly preferDirection: 1 | -1;
    readonly allowUpward: boolean;
  },
): LayoutPoint {
  let relMinX = Infinity;
  let relMaxX = -Infinity;
  let relMinY = Infinity;
  let relMaxY = -Infinity;
  for (const m of members) {
    relMinX = Math.min(relMinX, m.relX);
    relMaxX = Math.max(relMaxX, m.relX + m.width);
    relMinY = Math.min(relMinY, m.relY);
    relMaxY = Math.max(relMaxY, m.relY + m.height);
  }
  const boxWidth = Math.max(1, relMaxX - relMinX);
  const boxHeight = Math.max(1, relMaxY - relMinY);
  const startX = Math.round(anchor.x);
  const startY = Math.round(anchor.y);
  const minGap = Math.max(0, options.minGap);
  const columnGap = Math.max(minGap, options.columnGap);
  const colStep = Math.ceil(boxWidth + columnGap);
  const maxTravel = Math.max(boxHeight + minGap, options.maxVerticalTravel);
  const maxCols = Math.max(16, obstacles.length + 2);

  const scanDown = (colX: number, colObstacles: readonly LayoutRect[]): number | null => {
    let y = startY;
    const maxSteps = colObstacles.length * Math.max(1, members.length);
    for (let step = 0; step <= maxSteps; step += 1) {
      let maxPush = 0;
      for (const m of members) {
        const rx = Math.round(colX + m.relX);
        const ry = Math.round(y + m.relY);
        const rect: LayoutRect = {
          x: rx,
          y: ry,
          width: m.width,
          height: m.height,
        };
        for (const obs of colObstacles) {
          if (layoutRectsCollide(rect, obs, minGap)) {
            const needed = Math.ceil(obs.y + obs.height + minGap - ry);
            if (needed > maxPush) {
              maxPush = needed;
            }
          }
        }
      }
      if (maxPush === 0) {
        return y;
      }
      const nextY = y + Math.max(1, maxPush);
      if (nextY - startY > maxTravel) {
        return null;
      }
      y = nextY;
    }
    return null;
  };

  const scanUp = (colX: number, colObstacles: readonly LayoutRect[]): number | null => {
    let y = startY;
    const maxSteps = colObstacles.length * Math.max(1, members.length);
    for (let step = 0; step <= maxSteps; step += 1) {
      let maxPull = 0;
      for (const m of members) {
        const rx = Math.round(colX + m.relX);
        const ry = Math.round(y + m.relY);
        const rect: LayoutRect = {
          x: rx,
          y: ry,
          width: m.width,
          height: m.height,
        };
        for (const obs of colObstacles) {
          if (layoutRectsCollide(rect, obs, minGap)) {
            const needed = Math.ceil(ry + m.height + minGap - obs.y);
            if (needed > maxPull) {
              maxPull = needed;
            }
          }
        }
      }
      if (maxPull === 0) {
        return y;
      }
      const nextY = y - Math.max(1, maxPull);
      if (startY - nextY > maxTravel) {
        return null;
      }
      y = nextY;
    }
    return null;
  };

  for (let col = 0; col < maxCols; col += 1) {
    const colX = startX + col * colStep;
    const colMinX = Math.floor(colX + relMinX);
    const colMaxX = Math.ceil(colX + relMaxX);
    const colObstacles = obstacles.filter(
      (obs) => obs.x < colMaxX + minGap && obs.x + obs.width + minGap > colMinX,
    );
    if (
      colObstacles.length === 0 ||
      !subtreeCollidesWithObstacles(colX, startY, members, colObstacles, minGap)
    ) {
      return { x: colX, y: startY };
    }
    const downY = scanDown(colX, colObstacles);
    const upY = options.allowUpward ? scanUp(colX, colObstacles) : null;
    if (downY !== null && upY !== null) {
      const dDown = Math.abs(downY - startY);
      const dUp = Math.abs(upY - startY);
      if (dDown < dUp) {
        return { x: colX, y: downY };
      }
      if (dUp < dDown) {
        return { x: colX, y: upY };
      }
      return { x: colX, y: options.preferDirection >= 0 ? downY : upY };
    }
    if (downY !== null) {
      return { x: colX, y: downY };
    }
    if (upY !== null) {
      return { x: colX, y: upY };
    }
  }

  let maxRight = startX;
  for (const obs of obstacles) {
    maxRight = Math.max(maxRight, obs.x + obs.width);
  }
  return {
    x: Math.ceil(Math.max(startX, maxRight + columnGap - relMinX)),
    y: startY,
  };
}

/**
 * Relocates a reparented subtree anchored at `nodeId` cleanly to the right of `newParentId`
 * (or to a new root slot when `newParentId === null`).
 *
 * Invariants:
 * - Preserves internal relative `(dx, dy)` geometry of the moved subtree.
 * - Stationary unrelated nodes and `pinnedNodeIds` have strictly `0` displacement.
 * - Enforces `>= minGap` (24px) separation with bounded local 2-hop relaxation (`<= 8` iterations).
 * - Returns exact `positions` and `previousPositions` maps for animation and atomic undo snapshots.
 */
export function layoutReparentedSubtree(
  options: LayoutReparentedSubtreeOptions,
): LayoutDeltaResult {
  const emptyResult: LayoutDeltaResult = {
    positions: new Map(),
    previousPositions: new Map(),
    movedNodeIds: [],
  };

  const pinned = options.pinnedNodeIds ?? new Set<string>();
  if (pinned.has(options.nodeId)) {
    return emptyResult;
  }

  const activeById = new Map<string, CanvasNode>();
  for (const node of options.nodes) {
    if (node.deletedAt === null) {
      activeById.set(node.id, node);
    }
  }
  const rootNode = activeById.get(options.nodeId);
  if (!rootNode) {
    return emptyResult;
  }

  const rawSubtreeIds = collectBranchSubtreeNodeIds(options.nodeId, options.nodes, options.edges);
  const rawSubtreeSet = new Set(rawSubtreeIds);
  const newParent = options.newParentId !== null ? activeById.get(options.newParentId) : undefined;
  if (options.newParentId !== null && (!newParent || rawSubtreeSet.has(newParent.id))) {
    return emptyResult;
  }

  const movableIds = rawSubtreeIds.filter((id) => !pinned.has(id));
  if (movableIds.length === 0) {
    return emptyResult;
  }

  const movableSet = new Set(movableIds);
  const columnGap = Math.max(0, finiteOr(options.columnGap, AUTO_LAYOUT_COLUMN_GAP_PX));
  const minGap = Math.max(0, finiteOr(options.minGap, AUTO_LAYOUT_MIN_GAP_PX));
  const groupGap = Math.max(minGap, finiteOr(options.groupGap, AUTO_LAYOUT_GROUP_GAP_PX));
  const maxRelaxIterations = Math.max(
    0,
    Math.floor(finiteOr(options.maxRelaxIterations, AUTO_LAYOUT_DEFAULT_RELAX_ITERATIONS)),
  );

  const rootOrigX = finiteOr(rootNode.x, 0);
  const rootOrigY = finiteOr(rootNode.y, 0);
  const sizeOpts =
    options.fontScaleFactor !== undefined
      ? { fontScaleFactor: options.fontScaleFactor }
      : undefined;
  const rootSize = resolveLayoutNodeSize(rootNode, options.nodeSizes, sizeOpts);

  const members: SubtreeMemberRel[] = [];
  let relMinX = Infinity;
  let relMinY = Infinity;
  for (const id of movableIds) {
    const node = activeById.get(id);
    if (!node) {
      continue;
    }
    const size = resolveLayoutNodeSize(node, options.nodeSizes, sizeOpts);
    const ox = finiteOr(node.x, 0);
    const oy = finiteOr(node.y, 0);
    const relX = ox - rootOrigX;
    const relY = oy - rootOrigY;
    relMinX = Math.min(relMinX, relX);
    relMinY = Math.min(relMinY, relY);
    members.push({
      id,
      relX,
      relY,
      width: size.width,
      height: size.height,
      origX: ox,
      origY: oy,
    });
  }

  const stationaryObstacles = collectActiveNodeRects(
    options.nodes,
    options.nodeSizes,
    movableSet,
    options.fontScaleFactor,
  );

  let desiredRootAnchor: LayoutPoint;
  let preferDirection: 1 | -1 = 1;
  let allowUpward = true;

  if (newParent) {
    const parentSize = resolveLayoutNodeSize(newParent, options.nodeSizes, sizeOpts);
    const parentX = finiteOr(newParent.x, 0);
    const parentY = finiteOr(newParent.y, 0);
    const parentCenterY = parentY + parentSize.height / 2;

    const existingSiblings = getActiveBranchChildIds(
      newParent.id,
      options.nodes,
      options.edges,
      options.nodeId,
    );
    const siblingIndex = existingSiblings.length;
    const ring = Math.ceil(siblingIndex / 2);
    preferDirection = siblingIndex % 2 === 1 ? 1 : -1;
    const step = rootSize.height + minGap;

    const idealX = Math.round(parentX + parentSize.width + columnGap - Math.min(0, relMinX));
    const idealY =
      siblingIndex === 0
        ? Math.round(parentCenterY - rootSize.height / 2)
        : Math.round(parentCenterY - rootSize.height / 2 + preferDirection * ring * step);
    desiredRootAnchor = { x: idealX, y: idealY };
  } else {
    allowUpward = false;
    if (stationaryObstacles.length === 0) {
      desiredRootAnchor = { x: Math.round(-relMinX), y: Math.round(-relMinY) };
    } else {
      let minX = Infinity;
      let maxBottom = -Infinity;
      for (const obs of stationaryObstacles) {
        minX = Math.min(minX, obs.x);
        maxBottom = Math.max(maxBottom, obs.y + obs.height);
      }
      desiredRootAnchor = {
        x: Math.round(minX - relMinX),
        y: Math.ceil(maxBottom + groupGap - relMinY),
      };
    }
  }

  const maxVerticalTravel = Math.max(
    rootSize.height + minGap,
    finiteOr(options.maxVerticalTravel, AUTO_LAYOUT_MAX_VERTICAL_TRAVEL_PX),
  );

  const placedAnchor = findRigidSubtreeAnchor(desiredRootAnchor, members, stationaryObstacles, {
    minGap,
    columnGap,
    maxVerticalTravel,
    preferDirection,
    allowUpward,
  });

  // Working coordinates for movable subtree nodes (initialized by exact rigid translation).
  const working = members.map((m) => ({
    id: m.id,
    x: Math.round(placedAnchor.x + m.relX),
    y: Math.round(placedAnchor.y + m.relY),
    width: m.width,
    height: m.height,
    origX: m.origX,
    origY: m.origY,
  }));

  // Re-verify rounded coordinates against stationary obstacles so sub-pixel rounding never intrudes into minGap.
  const verifyAgainstStationaryObstacles = (): void => {
    const placedInSubtree: LayoutRect[] = [];
    for (const item of working) {
      const combinedObstacles = [...stationaryObstacles, ...placedInSubtree];
      const collides = combinedObstacles.some((obs) => layoutRectsCollide(item, obs, minGap));
      if (collides) {
        const safePos = findBidirectionalCollisionFreePosition(
          { x: item.x, y: item.y },
          { width: item.width, height: item.height },
          combinedObstacles,
          {
            minGap,
            columnGap,
            maxVerticalTravel,
            preferDirection: 1,
            allowUpward: false,
          },
        );
        item.x = safePos.x;
        item.y = safePos.y;
      }
      placedInSubtree.push({
        id: item.id,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
      });
    }
  };

  // Bounded local 2-hop collision relaxation ONLY among movable subtree nodes (never touching stationary/pinned nodes).
  for (let iter = 0; iter < maxRelaxIterations; iter += 1) {
    let anyAdjusted = false;
    for (let i = 0; i < working.length; i += 1) {
      const a = working[i];
      if (!a) continue;
      for (let j = i + 1; j < working.length; j += 1) {
        const b = working[j];
        if (!b) continue;
        if (!layoutRectsCollide(a, b, minGap)) {
          continue;
        }
        const pushDown = Math.ceil(a.y + a.height + minGap - b.y);
        const pushRight = Math.ceil(a.x + a.width + minGap - b.x);
        if (pushDown <= pushRight && pushDown > 0) {
          b.y += pushDown;
        } else if (pushRight > 0) {
          b.x += pushRight;
        } else {
          b.y = Math.ceil(a.y + a.height + minGap);
        }
        anyAdjusted = true;
      }
    }

    // Re-verify each relaxed movable node against stationary obstacles so zero overlap is ever introduced.
    if (anyAdjusted) {
      verifyAgainstStationaryObstacles();
    } else {
      break;
    }
  }

  // Final post-rounding safety check against stationary obstacles even when internal relaxation did not run.
  if (
    working.some((item) => stationaryObstacles.some((obs) => layoutRectsCollide(item, obs, minGap)))
  ) {
    verifyAgainstStationaryObstacles();
  }

  const positions = new Map<string, LayoutPoint>();
  const previousPositions = new Map<string, LayoutPoint>();
  const movedNodeIds: string[] = [];

  for (const item of working) {
    if (item.x !== item.origX || item.y !== item.origY) {
      positions.set(item.id, { x: item.x, y: item.y });
      previousPositions.set(item.id, { x: item.origX, y: item.origY });
      movedNodeIds.push(item.id);
    }
  }

  return { positions, previousPositions, movedNodeIds };
}

interface TreeLayoutNode {
  readonly id: string;
  readonly node: CanvasNode;
  readonly width: number;
  readonly height: number;
  readonly depth: number;
  readonly children: TreeLayoutNode[];
  side: NodeBranchSide;
  anchoredByPinnedAncestor: boolean;
  subtreeNodeCount: number;
  topContour: number[];
  bottomContour: number[];
  offsetFromParentY: number;
  contourSpan: number;
  idealX: number;
  idealY: number;
}

function packSiblingContourSubtrees(
  siblings: readonly TreeLayoutNode[],
  siblingGap: number,
  subtreeGap: number,
): {
  readonly shifts: readonly number[];
  readonly accTop: readonly number[];
  readonly accBottom: readonly number[];
  readonly firstCenter: number;
  readonly lastCenter: number;
} {
  if (siblings.length === 0) {
    return { shifts: [], accTop: [], accBottom: [], firstCenter: 0, lastCenter: 0 };
  }
  const first = siblings[0] as TreeLayoutNode;
  const shifts: number[] = [0];
  const accTop = [...first.topContour];
  const accBottom = [...first.bottomContour];

  for (let i = 1; i < siblings.length; i += 1) {
    const prev = siblings[i - 1] as TreeLayoutNode;
    const curr = siblings[i] as TreeLayoutNode;
    const overlapDepth = Math.min(accBottom.length, curr.topContour.length);
    const level0Gap =
      prev.children.length > 0 || curr.children.length > 0 ? subtreeGap : siblingGap;

    let rawShift = -Infinity;
    for (let d = 0; d < overlapDepth; d += 1) {
      const gap = d === 0 ? level0Gap : siblingGap;
      const candidate = (accBottom[d] ?? 0) + gap - (curr.topContour[d] ?? 0);
      if (candidate > rawShift) {
        rawShift = candidate;
      }
    }
    const shift = Number.isFinite(rawShift) ? Math.ceil(rawShift) : 0;
    shifts.push(shift);

    for (let d = 0; d < curr.topContour.length; d += 1) {
      const shiftedTop = (curr.topContour[d] ?? 0) + shift;
      const shiftedBottom = (curr.bottomContour[d] ?? 0) + shift;
      if (d < accTop.length) {
        accTop[d] = Math.min(accTop[d] as number, shiftedTop);
        accBottom[d] = Math.max(accBottom[d] as number, shiftedBottom);
      } else {
        accTop.push(shiftedTop);
        accBottom.push(shiftedBottom);
      }
    }
  }

  const last = siblings[siblings.length - 1] as TreeLayoutNode;
  const firstCenter = (shifts[0] ?? 0) + first.height / 2;
  const lastCenter = (shifts[shifts.length - 1] ?? 0) + last.height / 2;
  return { shifts, accTop, accBottom, firstCenter, lastCenter };
}

function computeSubtreeContour(
  tNode: TreeLayoutNode,
  siblingGap: number,
  subtreeGap: number,
): void {
  if (tNode.children.length === 0) {
    tNode.subtreeNodeCount = 1;
    tNode.topContour = [0];
    tNode.bottomContour = [tNode.height];
    tNode.contourSpan = tNode.height;
    return;
  }

  let totalNodes = 1;
  for (const child of tNode.children) {
    computeSubtreeContour(child, siblingGap, subtreeGap);
    totalNodes += child.subtreeNodeCount;
  }
  tNode.subtreeNodeCount = totalNodes;

  const packed = packSiblingContourSubtrees(tNode.children, siblingGap, subtreeGap);
  const childrenMidY = (packed.firstCenter + packed.lastCenter) / 2;
  const parentTopInChildCoords = Math.round(childrenMidY - tNode.height / 2);

  for (let i = 0; i < tNode.children.length; i += 1) {
    const child = tNode.children[i];
    if (!child) continue;
    child.offsetFromParentY = (packed.shifts[i] ?? 0) - parentTopInChildCoords;
  }

  const topContour: number[] = [0];
  const bottomContour: number[] = [tNode.height];
  let minY = 0;
  let maxY = tNode.height;
  for (let d = 0; d < packed.accTop.length; d += 1) {
    const relTop = (packed.accTop[d] ?? 0) - parentTopInChildCoords;
    const relBottom = (packed.accBottom[d] ?? 0) - parentTopInChildCoords;
    topContour.push(relTop);
    bottomContour.push(relBottom);
    if (relTop < minY) minY = relTop;
    if (relBottom > maxY) maxY = relBottom;
  }

  tNode.topContour = topContour;
  tNode.bottomContour = bottomContour;
  tNode.contourSpan = Math.max(tNode.height, maxY - minY);
}

function subtreeContainsPinned(tNode: TreeLayoutNode, pinned: ReadonlySet<string>): boolean {
  if (pinned.has(tNode.id)) {
    return true;
  }
  for (const child of tNode.children) {
    if (subtreeContainsPinned(child, pinned)) {
      return true;
    }
  }
  return false;
}

function markSubtreeSide(tNode: TreeLayoutNode, side: NodeBranchSide): void {
  tNode.side = side;
  for (const child of tNode.children) {
    markSubtreeSide(child, side);
  }
}

function layoutOneSideContourTree(options: {
  readonly rootTree: TreeLayoutNode;
  readonly sideBranches: readonly TreeLayoutNode[];
  readonly side: NodeBranchSide;
  readonly rootIdealX: number;
  readonly rootIdealY: number;
  readonly columnGap: number;
  readonly siblingGap: number;
  readonly subtreeGap: number;
  readonly pinned: ReadonlySet<string>;
}): void {
  const {
    rootTree,
    sideBranches,
    side,
    rootIdealX,
    rootIdealY,
    columnGap,
    siblingGap,
    subtreeGap,
    pinned,
  } = options;
  if (sideBranches.length === 0) {
    return;
  }

  // 1. Per-side independent column max widths per depth (depth >= 1)
  const sideColMaxWidth = new Map<number, number>();
  const collectSideWidths = (tNode: TreeLayoutNode): void => {
    sideColMaxWidth.set(tNode.depth, Math.max(sideColMaxWidth.get(tNode.depth) ?? 0, tNode.width));
    for (const child of tNode.children) {
      collectSideWidths(child);
    }
  };
  for (const branch of sideBranches) {
    markSubtreeSide(branch, side);
    collectSideWidths(branch);
  }

  const maxDepth = Math.max(1, ...sideColMaxWidth.keys());
  const colEdgeByDepth = new Map<number, number>();
  if (side === "right") {
    let runningLeft = rootIdealX + rootTree.width + columnGap;
    for (let d = 1; d <= maxDepth; d += 1) {
      colEdgeByDepth.set(d, Math.round(runningLeft));
      runningLeft += (sideColMaxWidth.get(d) ?? 0) + columnGap;
    }
  } else {
    let runningRight = rootIdealX - columnGap;
    for (let d = 1; d <= maxDepth; d += 1) {
      colEdgeByDepth.set(d, Math.round(runningRight));
      runningRight -= (sideColMaxWidth.get(d) ?? 0) + columnGap;
    }
  }

  // 2. Pack this side's L1 branches via Reingold-Tilford contour packing and center on rootCenterY
  const packed = packSiblingContourSubtrees(sideBranches, siblingGap, subtreeGap);
  const rootCenterY = rootIdealY + rootTree.height / 2;
  const sideMidY = (packed.firstCenter + packed.lastCenter) / 2;
  const sideBaseY = Math.round(rootCenterY - sideMidY);

  const assignSubtree = (
    tNode: TreeLayoutNode,
    targetY: number,
    pinnedParentOffsetX: number | null,
    hasPinnedAncestor: boolean,
  ): void => {
    const colEdge = colEdgeByDepth.get(tNode.depth) ?? rootIdealX;
    const defaultIdealX = side === "right" ? colEdge : colEdge - tNode.width;
    tNode.idealX = Math.round(
      pinnedParentOffsetX !== null ? defaultIdealX + pinnedParentOffsetX : defaultIdealX,
    );
    tNode.idealY = Math.round(targetY);
    tNode.anchoredByPinnedAncestor = hasPinnedAncestor;

    const nodeIsPinned = pinned.has(tNode.id);
    const effectiveY = nodeIsPinned
      ? Math.round(finiteOr(tNode.node.y, tNode.idealY))
      : tNode.idealY;
    const effectiveX = nodeIsPinned
      ? Math.round(finiteOr(tNode.node.x, tNode.idealX))
      : tNode.idealX;
    const colMaxW = sideColMaxWidth.get(tNode.depth) ?? tNode.width;
    // P1-2: Only push child columns outward when a pinned node's outer edge extends beyond the column boundary;
    // never shift children inward into a wider sibling's column.
    const nextPinnedOffsetX = nodeIsPinned
      ? side === "right"
        ? Math.max(0, effectiveX + tNode.width - (colEdge + colMaxW))
        : Math.min(0, effectiveX - (colEdge - colMaxW))
      : pinnedParentOffsetX;
    const childHasPinnedAncestor = hasPinnedAncestor || nodeIsPinned;

    for (const child of tNode.children) {
      assignSubtree(
        child,
        effectiveY + child.offsetFromParentY,
        nextPinnedOffsetX,
        childHasPinnedAncestor,
      );
    }
  };

  for (let i = 0; i < sideBranches.length; i += 1) {
    const branch = sideBranches[i];
    if (!branch) continue;
    assignSubtree(branch, sideBaseY + (packed.shifts[i] ?? 0), null, false);
  }
}

/**
 * Computes a clean balanced bidirectional Reingold-Tilford contour tree layout per group
 * (via `deriveWorkspaceGroups`), respecting `pinnedNodeIds` (default `respectPinned = true`),
 * `hiddenNodeIds` (collapsed subtrees), and `preserveExistingSides` (default `true`).
 *
 * - Default `layoutMode = "balanced"`: when a group root has `>= 2` visible L1 branches,
 *   distributes branches symmetrically across right (+1) and left (-1) with per-side independent
 *   column widths and per-depth contour packing; single branch grows right.
 * - `layoutMode = "right"`: single-sided rightward contour tree for backward compatibility.
 *
 * Returns `{ positions, previousPositions, movedNodeIds }` so a single atomic `⌘Z` restores
 * 100% of moved nodes to their exact prior coordinates.
 */
export function organizeWorkspaceLayout(
  options: OrganizeWorkspaceLayoutOptions,
): LayoutDeltaResult {
  const resolvedMode = resolveEffectiveOrganizeMode(
    options.layoutMode,
    options.mode,
    options.layoutDirection,
  );
  const densityKey: LayoutDensity | undefined =
    options.density !== undefined && Object.hasOwn(AUTO_LAYOUT_DENSITY_PRESETS, options.density)
      ? options.density
      : undefined;
  const densityPreset =
    densityKey !== undefined ? AUTO_LAYOUT_DENSITY_PRESETS[densityKey] : undefined;
  const preserveExistingSides =
    options.forceRebalance === true ? false : (options.preserveExistingSides ?? true);
  const defaultColumnGap =
    densityKey === "compact" || densityKey === "spacious"
      ? AUTO_LAYOUT_DENSITY_PRESETS[densityKey].columnGap
      : resolvedMode === "right"
        ? AUTO_LAYOUT_COLUMN_GAP_PX
        : AUTO_LAYOUT_BALANCED_COLUMN_GAP_PX;
  const columnGap = Math.max(0, finiteOr(options.columnGap, defaultColumnGap));
  const siblingGap = Math.max(
    0,
    finiteOr(options.siblingGap, densityPreset?.siblingGap ?? AUTO_LAYOUT_MIN_GAP_PX),
  );
  const groupGap = Math.max(
    siblingGap,
    finiteOr(options.groupGap, densityPreset?.groupGap ?? AUTO_LAYOUT_GROUP_GAP_PX),
  );
  const defaultSubtreeGap = densityPreset?.subtreeGap ?? AUTO_LAYOUT_SUBTREE_GAP_PX;
  const subtreeGap = Math.max(
    siblingGap,
    Math.min(groupGap, finiteOr(options.subtreeGap, defaultSubtreeGap)),
  );
  const respectPinned = options.respectPinned ?? true;
  const immovable = new Set<string>();
  if (respectPinned && options.pinnedNodeIds) {
    for (const id of options.pinnedNodeIds) {
      immovable.add(id);
    }
  }
  if (options.busyNodeIds) {
    for (const id of options.busyNodeIds) {
      immovable.add(id);
    }
  }
  const branchSideOverrides = options.branchSideOverrides;
  const hidden = options.hiddenNodeIds;
  const scope = options.scope ?? "workspace";

  const visibleActiveNodes = options.nodes.filter(
    (n) => n.deletedAt === null && !hidden?.has(n.id),
  );
  if (visibleActiveNodes.length === 0) {
    return { positions: new Map(), previousPositions: new Map(), movedNodeIds: [] };
  }

  const activeById = new Map<string, CanvasNode>();
  for (const node of visibleActiveNodes) {
    activeById.set(node.id, node);
  }
  const visibleEdges =
    hidden && hidden.size > 0
      ? options.edges.filter(
          (e) =>
            e.deletedAt === null &&
            activeById.has(e.sourceNodeId) &&
            activeById.has(e.targetNodeId),
        )
      : options.edges;

  const derived = deriveWorkspaceGroups({ nodes: visibleActiveNodes, edges: visibleEdges });
  let targetGroups = derived.groups;
  if (scope === "group") {
    const trimmedRootId = options.rootNodeId?.trim();
    if (!trimmedRootId || !activeById.has(trimmedRootId)) {
      return { positions: new Map(), previousPositions: new Map(), movedNodeIds: [] };
    }
    const key = derived.groupKeyByNodeId.get(trimmedRootId);
    targetGroups = key !== undefined ? derived.groups.filter((g) => g.groupKey === key) : [];
  }

  if (targetGroups.length === 0) {
    return { positions: new Map(), previousPositions: new Map(), movedNodeIds: [] };
  }

  const targetMemberIds = new Set<string>();
  for (const group of targetGroups) {
    for (const memberId of group.memberIds) {
      targetMemberIds.add(memberId);
    }
  }

  // P1-4: Identify implicit roots (depth-0 group anchors with >= 1 child) so stationary/pinned
  // obstacle rects resolve the full promoted root width (up to 300px) instead of leaf width (230px).
  const implicitRootIds = new Set<string>();
  for (const group of derived.groups) {
    if (group.memberIds.length > 1) {
      implicitRootIds.add(group.anchorNodeId);
      if (group.rootNodeId !== null) {
        implicitRootIds.add(group.rootNodeId);
      }
    }
  }

  // Stationary rects: all visible active nodes NOT being organized + all pinned/busy nodes inside target groups.
  const sizeOpts =
    options.fontScaleFactor !== undefined
      ? { fontScaleFactor: options.fontScaleFactor }
      : undefined;
  const placedRects: LayoutRect[] = [];
  for (const node of visibleActiveNodes) {
    if (!targetMemberIds.has(node.id) || immovable.has(node.id)) {
      const isRootObstacle = node.isRoot || implicitRootIds.has(node.id);
      const size = resolveLayoutNodeSize(
        node,
        options.nodeSizes,
        isRootObstacle ? { ...sizeOpts, isRoot: true } : sizeOpts,
      );
      placedRects.push({
        id: node.id,
        x: finiteOr(node.x, 0),
        y: finiteOr(node.y, 0),
        width: size.width,
        height: size.height,
      });
    }
  }

  // Build active visible branch adjacency once.
  const branchChildren = new Map<string, string[]>();
  const undirectedNeighbors = new Map<string, string[]>();
  for (const node of visibleActiveNodes) {
    branchChildren.set(node.id, []);
    undirectedNeighbors.set(node.id, []);
  }
  for (const edge of visibleEdges) {
    if (
      edge.deletedAt !== null ||
      !activeById.has(edge.sourceNodeId) ||
      !activeById.has(edge.targetNodeId) ||
      edge.sourceNodeId === edge.targetNodeId
    ) {
      continue;
    }
    if (edge.kind === "branch") {
      branchChildren.get(edge.sourceNodeId)?.push(edge.targetNodeId);
    }
    undirectedNeighbors.get(edge.sourceNodeId)?.push(edge.targetNodeId);
    undirectedNeighbors.get(edge.targetNodeId)?.push(edge.sourceNodeId);
  }
  for (const node of visibleActiveNodes) {
    if (node.parentId !== null && activeById.has(node.parentId) && node.parentId !== node.id) {
      const list = branchChildren.get(node.parentId);
      if (list && !list.includes(node.id)) {
        list.push(node.id);
      }
    }
  }

  // Determine layout origin X/Y cleanly.
  let originX = 0;
  let nextGroupTopY = 0;
  if (scope === "group" && targetGroups.length === 1) {
    const anchor = activeById.get(targetGroups[0]?.anchorNodeId ?? "");
    originX = Math.round(finiteOr(anchor?.x, 0));
    nextGroupTopY = Math.round(finiteOr(anchor?.y, 0));
  }

  const finalCoords = new Map<string, LayoutPoint>();

  interface PreparedGroupLayout {
    readonly group: DerivedWorkspaceGroup;
    readonly anchorNode: CanvasNode;
    readonly allTreeNodes: TreeLayoutNode[];
    readonly keepAnchorStationary: boolean;
    readonly hasImmovableMember: boolean;
    readonly localMinX: number;
    readonly localMinY: number;
    readonly localWidth: number;
    readonly localHeight: number;
  }

  const buildPreparedGroup = (
    group: DerivedWorkspaceGroup,
    rootTargetX: number,
    rootTargetY: number,
  ): PreparedGroupLayout | null => {
    const memberSet = new Set(group.memberIds);
    const anchorNode = activeById.get(group.anchorNodeId);
    if (!anchorNode) {
      return null;
    }

    // Build deterministic spanning tree rooted at anchorNode using directed branch edges first.
    const childrenMap = new Map<string, string[]>();
    for (const id of group.memberIds) {
      childrenMap.set(id, []);
    }
    const visited = new Set<string>([anchorNode.id]);
    const bfsQueue: string[] = [anchorNode.id];
    let head = 0;

    while (head < bfsQueue.length) {
      const currentId = bfsQueue[head];
      head += 1;
      if (!currentId) break;
      const rawChildren = (branchChildren.get(currentId) ?? [])
        .filter((cid) => memberSet.has(cid) && !visited.has(cid))
        .map((cid) => activeById.get(cid))
        .filter((n): n is CanvasNode => n !== undefined)
        .sort(compareNodesDeterministic);
      for (const child of rawChildren) {
        if (!visited.has(child.id)) {
          visited.add(child.id);
          childrenMap.get(currentId)?.push(child.id);
          bfsQueue.push(child.id);
        }
      }
    }

    // Attach any remaining group members (connected via cross_link or reverse branch) deterministically.
    const unvisited = group.memberIds
      .filter((id) => !visited.has(id))
      .map((id) => activeById.get(id))
      .filter((n): n is CanvasNode => n !== undefined)
      .sort(compareNodesDeterministic);

    for (const orphan of unvisited) {
      if (visited.has(orphan.id)) continue;
      const neighbors = (undirectedNeighbors.get(orphan.id) ?? []).filter((nid) =>
        visited.has(nid),
      );
      const attachParent = neighbors[0] ?? anchorNode.id;
      visited.add(orphan.id);
      childrenMap.get(attachParent)?.push(orphan.id);
      const subQueue: string[] = [orphan.id];
      let subHead = 0;
      while (subHead < subQueue.length) {
        const cur = subQueue[subHead];
        subHead += 1;
        if (!cur) break;
        const subChildren = (branchChildren.get(cur) ?? [])
          .filter((cid) => memberSet.has(cid) && !visited.has(cid))
          .map((cid) => activeById.get(cid))
          .filter((n): n is CanvasNode => n !== undefined)
          .sort(compareNodesDeterministic);
        for (const sc of subChildren) {
          if (!visited.has(sc.id)) {
            visited.add(sc.id);
            childrenMap.get(cur)?.push(sc.id);
            subQueue.push(sc.id);
          }
        }
      }
    }

    // Construct TreeLayoutNode hierarchy & compute per-branch contours.
    const allTreeNodes: TreeLayoutNode[] = [];
    const buildTree = (id: string, depth: number): TreeLayoutNode => {
      const node = activeById.get(id) as CanvasNode;
      const childIds = childrenMap.get(id) ?? [];
      const isRootNode = node.isRoot || (depth === 0 && childIds.length > 0);
      const size = resolveLayoutNodeSize(
        node,
        options.nodeSizes,
        isRootNode ? { ...sizeOpts, isRoot: true } : sizeOpts,
      );
      const children = childIds.map((cid) => buildTree(cid, depth + 1));
      const tNode: TreeLayoutNode = {
        id,
        node,
        width: size.width,
        height: size.height,
        depth,
        children,
        side: "right",
        anchoredByPinnedAncestor: false,
        subtreeNodeCount: 1,
        topContour: [0],
        bottomContour: [size.height],
        offsetFromParentY: 0,
        contourSpan: size.height,
        idealX: 0,
        idealY: 0,
      };
      allTreeNodes.push(tNode);
      return tNode;
    };

    const rootTree = buildTree(anchorNode.id, 0);
    for (const l1Branch of rootTree.children) {
      computeSubtreeContour(l1Branch, siblingGap, subtreeGap);
    }

    // Partition L1 branches into rightBranches & leftBranches
    let rightBranches: TreeLayoutNode[] = [];
    const leftBranches: TreeLayoutNode[] = [];

    if (resolvedMode === "right") {
      rightBranches = [...rootTree.children];
    } else if (rootTree.children.length <= 1) {
      const onlyBranch = rootTree.children[0];
      if (onlyBranch) {
        const overrideSide = branchSideOverrides?.get(onlyBranch.id);
        if (subtreeContainsPinned(onlyBranch, immovable)) {
          const rootExistingCx = finiteOr(anchorNode.x, 0) + rootTree.width / 2;
          const branchCx = finiteOr(onlyBranch.node.x, 0) + onlyBranch.width / 2;
          if (branchCx < rootExistingCx) {
            leftBranches.push(onlyBranch);
          } else {
            rightBranches.push(onlyBranch);
          }
        } else if (overrideSide === "left") {
          leftBranches.push(onlyBranch);
        } else {
          rightBranches.push(onlyBranch);
        }
      }
    } else {
      const rootExistingCx = finiteOr(anchorNode.x, 0) + rootTree.width / 2;
      const sideThreshold = Math.max(24, rootTree.width * 0.25);

      const branchMeta = rootTree.children.map((branch) => {
        const weight = branch.contourSpan + branch.subtreeNodeCount * 4;
        const hasPinned = subtreeContainsPinned(branch, immovable);
        const overrideSide = branchSideOverrides?.get(branch.id);
        const branchCx = finiteOr(branch.node.x, 0) + branch.width / 2;
        let existingSide: NodeBranchSide | null = null;
        if (branchCx < rootExistingCx - sideThreshold) {
          existingSide = "left";
        } else if (branchCx > rootExistingCx + sideThreshold) {
          existingSide = "right";
        }
        return { branch, weight, hasPinned, overrideSide, existingSide };
      });

      const hasGroupOverride = branchMeta.some((item) => item.overrideSide !== undefined);

      let rightWeight = 0;
      let leftWeight = 0;
      const unassigned: typeof branchMeta = [];

      // Count existing distribution to detect degenerate one-sided unorganized trees
      let existingLeftCount = 0;
      let existingRightCount = 0;
      for (const item of branchMeta) {
        if (item.hasPinned) {
          const pinSide: NodeBranchSide = item.existingSide ?? "right";
          if (pinSide === "left") existingLeftCount += 1;
          else existingRightCount += 1;
        } else if (item.overrideSide !== undefined) {
          if (item.overrideSide === "left") existingLeftCount += 1;
          else existingRightCount += 1;
        } else if (preserveExistingSides && item.existingSide === "left") {
          existingLeftCount += 1;
        } else if (preserveExistingSides && item.existingSide === "right") {
          existingRightCount += 1;
        }
      }
      const oneSideEmpty =
        !hasGroupOverride &&
        ((existingLeftCount === 0 && existingRightCount >= 2) ||
          (existingRightCount === 0 && existingLeftCount >= 2));

      for (const item of branchMeta) {
        if (item.hasPinned) {
          const pinSide: NodeBranchSide =
            item.existingSide ??
            (finiteOr(item.branch.node.x, 0) + item.branch.width / 2 < rootExistingCx
              ? "left"
              : "right");
          if (pinSide === "left") {
            leftBranches.push(item.branch);
            leftWeight += item.weight;
          } else {
            rightBranches.push(item.branch);
            rightWeight += item.weight;
          }
        } else if (item.overrideSide !== undefined) {
          if (item.overrideSide === "left") {
            leftBranches.push(item.branch);
            leftWeight += item.weight;
          } else {
            rightBranches.push(item.branch);
            rightWeight += item.weight;
          }
        } else if (preserveExistingSides && !oneSideEmpty && item.existingSide !== null) {
          if (item.existingSide === "left") {
            leftBranches.push(item.branch);
            leftWeight += item.weight;
          } else {
            rightBranches.push(item.branch);
            rightWeight += item.weight;
          }
        } else {
          unassigned.push(item);
        }
      }

      // LPT greedy balance by contour weight descending (tie-break deterministically)
      unassigned.sort(
        (a, b) => b.weight - a.weight || compareNodesDeterministic(a.branch.node, b.branch.node),
      );
      for (const item of unassigned) {
        if (rightWeight <= leftWeight) {
          rightBranches.push(item.branch);
          rightWeight += item.weight;
        } else {
          leftBranches.push(item.branch);
          leftWeight += item.weight;
        }
      }

      // Restore deterministic logical creation order top-to-bottom within each side
      rightBranches.sort((a, b) => compareNodesDeterministic(a.node, b.node));
      leftBranches.sort((a, b) => compareNodesDeterministic(a.node, b.node));
    }

    const anchorIsImmovable = immovable.has(anchorNode.id);
    const hasImmovableMember = allTreeNodes.some((t) => immovable.has(t.id));
    const keepAnchorStationary =
      (scope === "group" && targetGroups.length === 1) ||
      anchorIsImmovable ||
      (resolvedMode === "by_group" && hasImmovableMember);
    const rootIdealX = keepAnchorStationary ? Math.round(finiteOr(anchorNode.x, 0)) : rootTargetX;
    const rootIdealY = keepAnchorStationary ? Math.round(finiteOr(anchorNode.y, 0)) : rootTargetY;

    rootTree.idealX = rootIdealX;
    rootTree.idealY = rootIdealY;

    layoutOneSideContourTree({
      rootTree,
      sideBranches: rightBranches,
      side: "right",
      rootIdealX,
      rootIdealY,
      columnGap,
      siblingGap,
      subtreeGap,
      pinned: immovable,
    });
    layoutOneSideContourTree({
      rootTree,
      sideBranches: leftBranches,
      side: "left",
      rootIdealX,
      rootIdealY,
      columnGap,
      siblingGap,
      subtreeGap,
      pinned: immovable,
    });

    let localMinX = Infinity;
    let localMinY = Infinity;
    let localMaxX = -Infinity;
    let localMaxY = -Infinity;
    for (const item of allTreeNodes) {
      const ix = immovable.has(item.id) ? finiteOr(item.node.x, item.idealX) : item.idealX;
      const iy = immovable.has(item.id) ? finiteOr(item.node.y, item.idealY) : item.idealY;
      localMinX = Math.min(localMinX, ix);
      localMinY = Math.min(localMinY, iy);
      localMaxX = Math.max(localMaxX, ix + item.width);
      localMaxY = Math.max(localMaxY, iy + item.height);
    }

    return {
      group,
      anchorNode,
      allTreeNodes,
      keepAnchorStationary,
      hasImmovableMember,
      localMinX: Number.isFinite(localMinX) ? localMinX : 0,
      localMinY: Number.isFinite(localMinY) ? localMinY : 0,
      localWidth: Number.isFinite(localMaxX - localMinX) ? Math.max(1, localMaxX - localMinX) : 1,
      localHeight: Number.isFinite(localMaxY - localMinY) ? Math.max(1, localMaxY - localMinY) : 1,
    };
  };

  const commitPreparedGroup = (prepared: PreparedGroupLayout): number => {
    const placementOrder = [...prepared.allTreeNodes].sort(
      (a, b) =>
        a.depth - b.depth || a.idealY - b.idealY || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );

    let groupMaxBottom = -Infinity;

    for (const item of placementOrder) {
      if (immovable.has(item.id)) {
        const py = finiteOr(item.node.y, 0);
        groupMaxBottom = Math.max(groupMaxBottom, py + item.height);
        continue;
      }
      const candidate: LayoutRect = {
        id: item.id,
        x: item.idealX,
        y: item.idealY,
        width: item.width,
        height: item.height,
      };
      const collides = placedRects.some((obs) => layoutRectsCollide(candidate, obs, siblingGap));
      let chosen: LayoutPoint = { x: item.idealX, y: item.idealY };
      if (collides) {
        chosen = findBidirectionalCollisionFreePosition(
          chosen,
          { width: item.width, height: item.height },
          placedRects,
          {
            minGap: siblingGap,
            columnGap,
            maxVerticalTravel: AUTO_LAYOUT_MAX_VERTICAL_TRAVEL_PX,
            preferDirection: 1,
            allowUpward: true,
            horizontalDirection: item.side === "left" ? -1 : 1,
          },
        );
      }
      finalCoords.set(item.id, chosen);
      placedRects.push({
        id: item.id,
        x: chosen.x,
        y: chosen.y,
        width: item.width,
        height: item.height,
      });
      groupMaxBottom = Math.max(groupMaxBottom, chosen.y + item.height);
    }

    return groupMaxBottom;
  };

  if (resolvedMode === "by_group" && scope === "workspace" && targetGroups.length >= 2) {
    // 2D aspect-ratio bin packing across independent workspace groups.
    const preparedGroups: PreparedGroupLayout[] = [];
    for (const group of targetGroups) {
      const prepared = buildPreparedGroup(group, 0, 0);
      if (prepared) {
        preparedGroups.push(prepared);
      }
    }

    // 1. Commit groups containing immovable (pinned/busy) nodes first in place so free groups route around them.
    const anchoredGroups = preparedGroups.filter((g) => g.hasImmovableMember);
    const freeGroups = preparedGroups.filter((g) => !g.hasImmovableMember);

    for (const anchored of anchoredGroups) {
      commitPreparedGroup(anchored);
    }

    // 2. Sort free groups so the largest primary group anchors the top-left of the 2D canvas,
    //    followed by secondary/auxiliary groups (tables, timelines, smaller trees) in deterministic order.
    const groupKindRank: Readonly<Record<DerivedWorkspaceGroup["kind"], number>> = {
      rooted: 0,
      unrooted: 1,
      isolated: 2,
    };
    freeGroups.sort((a, b) => {
      if (b.group.memberIds.length !== a.group.memberIds.length) {
        return b.group.memberIds.length - a.group.memberIds.length;
      }
      const kindDiff = groupKindRank[a.group.kind] - groupKindRank[b.group.kind];
      if (kindDiff !== 0) {
        return kindDiff;
      }
      return compareNodesDeterministic(a.anchorNode, b.anchorNode);
    });

    if (freeGroups.length > 0) {
      let totalArea = 0;
      let maxGroupWidth = 0;
      for (const fg of freeGroups) {
        totalArea += (fg.localWidth + groupGap) * (fg.localHeight + groupGap);
        if (fg.localWidth > maxGroupWidth) {
          maxGroupWidth = fg.localWidth;
        }
      }
      const targetAspect = 1.6;
      const shelfMaxWidth = Math.max(
        maxGroupWidth,
        Math.ceil(Math.sqrt(totalArea * targetAspect) * 1.15),
      );

      interface PackingShelf {
        y: number;
        height: number;
        rightX: number;
      }
      const shelves: PackingShelf[] = [];

      for (const fg of freeGroups) {
        // Prefer an existing shelf that fits within shelfMaxWidth without expanding shelf height;
        // fallback to the last shelf if it fits horizontally (safe to expand its height since no shelf lies below it).
        let chosenShelf: PackingShelf | null = null;
        for (const shelf of shelves) {
          if (
            Math.ceil(shelf.rightX + groupGap) + fg.localWidth <= shelfMaxWidth &&
            fg.localHeight <= shelf.height
          ) {
            chosenShelf = shelf;
            break;
          }
        }
        if (!chosenShelf && shelves.length > 0) {
          const lastShelf = shelves[shelves.length - 1];
          if (
            lastShelf &&
            Math.ceil(lastShelf.rightX + groupGap) + fg.localWidth <= shelfMaxWidth
          ) {
            chosenShelf = lastShelf;
          }
        }

        let targetX: number;
        let targetY: number;
        if (chosenShelf) {
          targetX = Math.ceil(chosenShelf.rightX + groupGap);
          targetY = Math.ceil(chosenShelf.y);
          chosenShelf.rightX = targetX + fg.localWidth;
          if (fg.localHeight > chosenShelf.height) {
            chosenShelf.height = fg.localHeight;
          }
        } else {
          const lastShelf = shelves[shelves.length - 1];
          targetX = Math.ceil(originX);
          targetY = lastShelf ? Math.ceil(lastShelf.y + lastShelf.height + groupGap) : 0;
          shelves.push({
            y: targetY,
            height: fg.localHeight,
            rightX: targetX + fg.localWidth,
          });
        }

        let shiftX = Math.ceil(targetX - fg.localMinX);
        let shiftY = Math.ceil(targetY - fg.localMinY);

        // If anchored/pinned groups already occupy this region, shift the entire group rigidly
        // to preserve its internal tree contour geometry before committing.
        if (placedRects.length > 0) {
          const groupMembers: SubtreeMemberRel[] = fg.allTreeNodes.map((t) => ({
            id: t.id,
            relX: t.idealX - fg.localMinX,
            relY: t.idealY - fg.localMinY,
            width: t.width,
            height: t.height,
            origX: finiteOr(t.node.x, 0),
            origY: finiteOr(t.node.y, 0),
          }));
          if (subtreeCollidesWithObstacles(targetX, targetY, groupMembers, placedRects, groupGap)) {
            const safeOrigin = findRigidSubtreeAnchor(
              { x: targetX, y: targetY },
              groupMembers,
              placedRects,
              {
                minGap: groupGap,
                columnGap: groupGap,
                maxVerticalTravel: AUTO_LAYOUT_MAX_VERTICAL_TRAVEL_PX,
                preferDirection: 1,
                allowUpward: false,
              },
            );
            shiftX = Math.round(safeOrigin.x - fg.localMinX);
            shiftY = Math.round(safeOrigin.y - fg.localMinY);
          }
        }

        for (const item of fg.allTreeNodes) {
          item.idealX += shiftX;
          item.idealY += shiftY;
        }
        commitPreparedGroup(fg);
      }
    }
  } else {
    for (const group of targetGroups) {
      const prepared = buildPreparedGroup(group, originX, nextGroupTopY);
      if (!prepared) {
        continue;
      }

      // Shift non-anchored workspace groups cleanly below previous groups so groups never collide.
      // P1-3: Exclude pinned non-root nodes and descendants anchored to a pinned ancestor so their
      // subtrees remain tightly attached to their stationary pinned parent.
      if (!prepared.keepAnchorStationary) {
        let groupMinY = Infinity;
        for (const item of prepared.allTreeNodes) {
          if (immovable.has(item.id) || item.anchoredByPinnedAncestor) {
            continue;
          }
          if (item.idealY < groupMinY) {
            groupMinY = item.idealY;
          }
        }
        if (Number.isFinite(groupMinY) && groupMinY !== nextGroupTopY) {
          const shiftY = Math.round(nextGroupTopY - groupMinY);
          for (const item of prepared.allTreeNodes) {
            if (immovable.has(item.id) || item.anchoredByPinnedAncestor) {
              continue;
            }
            item.idealY += shiftY;
          }
        }
      }

      const groupMaxBottom = commitPreparedGroup(prepared);
      if (Number.isFinite(groupMaxBottom)) {
        nextGroupTopY = Math.ceil(groupMaxBottom + groupGap);
      }
    }
  }

  const positions = new Map<string, LayoutPoint>();
  const previousPositions = new Map<string, LayoutPoint>();
  const movedNodeIds: string[] = [];

  for (const [id, nextPos] of finalCoords.entries()) {
    const node = activeById.get(id);
    if (!node) continue;
    const origX = finiteOr(node.x, 0);
    const origY = finiteOr(node.y, 0);
    if (nextPos.x !== origX || nextPos.y !== origY) {
      positions.set(id, nextPos);
      previousPositions.set(id, { x: origX, y: origY });
      movedNodeIds.push(id);
    }
  }

  return { positions, previousPositions, movedNodeIds };
}

interface RelaxResizeItem {
  readonly id: string;
  readonly x: number;
  y: number;
  readonly origX: number;
  readonly origY: number;
  readonly width: number;
  readonly height: number;
  readonly isUpdated: boolean;
  readonly immovable: boolean;
  pushed: boolean;
}

function xIntervalsIntersect(
  a: Readonly<LayoutRect>,
  b: Readonly<LayoutRect>,
  minGap: number,
): boolean {
  return a.x < b.x + b.width + minGap && a.x + a.width + minGap > b.x;
}

/**
 * Local cascading downward relaxation after one or more nodes grow taller (e.g. `update_node`).
 *
 * Strict Stable-Anchor Invariants:
 * - Updated node(s) themselves NEVER move (displacement `0`).
 * - Any node in `pinnedNodeIds` or `busyNodeIds` NEVER moves (displacement `0`).
 * - Any unrelated node whose X-interval does not intersect an updated or pushed blocker (within
 *   `minGap`) NEVER moves (displacement `0`).
 * - Nodes strictly above a growing node NEVER move.
 * - Effective height of updated nodes uses `Math.max(measuredHeight, estimateNodeSize(node).height)`
 *   so stale pre-update DOM measurements never underestimate freshly expanded content.
 * - Pushed nodes that would land on an immovable (pinned/busy/updated) obstacle skip cleanly below it.
 * - Bounded iteration cap & finite-coordinate guards guarantee deterministic termination.
 */
export function relaxAfterNodeResize(options: RelaxAfterNodeResizeOptions): LayoutDeltaResult {
  const emptyResult: LayoutDeltaResult = {
    positions: new Map(),
    previousPositions: new Map(),
    movedNodeIds: [],
  };

  if (options.updatedNodeIds.length === 0) {
    return emptyResult;
  }

  const minGap = Math.max(0, finiteOr(options.minGap, AUTO_LAYOUT_MIN_GAP_PX));
  const updatedSet = new Set(options.updatedNodeIds);
  const pinnedSet = options.pinnedNodeIds ?? new Set<string>();
  const busySet = options.busyNodeIds ?? new Set<string>();

  const items: RelaxResizeItem[] = [];
  let hasActiveUpdated = false;

  for (const node of options.nodes) {
    if (node.deletedAt !== null) {
      continue;
    }
    if (!Number.isFinite(node.x) || !Number.isFinite(node.y)) {
      continue;
    }
    const isUpdated = updatedSet.has(node.id);
    if (isUpdated) {
      hasActiveUpdated = true;
    }
    const size = resolveLayoutNodeSize(node, options.nodeSizes, {
      conservativeUpperBound: isUpdated,
      ...(options.fontScaleFactor !== undefined
        ? { fontScaleFactor: options.fontScaleFactor }
        : {}),
    });
    const immovable = isUpdated || pinnedSet.has(node.id) || busySet.has(node.id);
    items.push({
      id: node.id,
      x: node.x,
      y: node.y,
      origX: node.x,
      origY: node.y,
      width: size.width,
      height: size.height,
      isUpdated,
      immovable,
      pushed: false,
    });
  }

  if (!hasActiveUpdated || items.length <= 1) {
    return emptyResult;
  }

  const immovableItems = items.filter((item) => item.immovable);
  const movableItems = items.filter((item) => !item.immovable);
  if (movableItems.length === 0) {
    return emptyResult;
  }

  const activeBlockers = new Set<string>();
  for (const item of items) {
    if (item.isUpdated) {
      activeBlockers.add(item.id);
    }
  }

  const skipImmovableObstaclesDown = (item: RelaxResizeItem): void => {
    const maxSteps = immovableItems.length + 1;
    for (let step = 0; step < maxSteps; step += 1) {
      let nextY = item.y;
      for (const obs of immovableItems) {
        if (layoutRectsCollide(item, obs, minGap)) {
          const clearedY = Math.ceil(obs.y + obs.height + minGap);
          if (clearedY > nextY) {
            nextY = clearedY;
          }
        }
      }
      if (nextY === item.y) {
        break;
      }
      item.y = nextY;
    }
  };

  const maxPasses = Math.min(Math.max(8, movableItems.length + 2), 256);

  for (let pass = 0; pass < maxPasses; pass += 1) {
    movableItems.sort((a, b) => a.y - b.y || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let anyMovedInPass = false;

    for (const item of movableItems) {
      let requiredY = item.y;

      for (const blocker of items) {
        if (blocker.id === item.id || !activeBlockers.has(blocker.id)) {
          continue;
        }
        if (!xIntervalsIntersect(item, blocker, minGap)) {
          continue;
        }
        if (!layoutRectsCollide(item, blocker, minGap)) {
          continue;
        }
        // Only push nodes at or below the blocker (never push nodes strictly above a growing card)
        if (item.y + item.height / 2 < blocker.y) {
          continue;
        }
        const candidateY = Math.ceil(blocker.y + blocker.height + minGap);
        if (candidateY > requiredY) {
          requiredY = candidateY;
        }
      }

      if (requiredY > item.y) {
        item.y = requiredY;
        item.pushed = true;
        activeBlockers.add(item.id);
        skipImmovableObstaclesDown(item);
        anyMovedInPass = true;
      }
    }

    if (!anyMovedInPass) {
      break;
    }
  }

  const positions = new Map<string, LayoutPoint>();
  const previousPositions = new Map<string, LayoutPoint>();
  const movedNodeIds: string[] = [];

  for (const item of movableItems) {
    if (item.pushed && item.y !== item.origY && Number.isFinite(item.y)) {
      positions.set(item.id, { x: item.x, y: item.y });
      previousPositions.set(item.id, { x: item.origX, y: item.origY });
      movedNodeIds.push(item.id);
    }
  }

  return { positions, previousPositions, movedNodeIds };
}
