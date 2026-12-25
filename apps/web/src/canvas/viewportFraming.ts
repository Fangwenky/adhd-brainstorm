import {
  type CanvasEdge,
  type CanvasNode,
  type NodeSizeInput,
  resolveLayoutNodeSize,
} from "@adhd-brainstorm/shared";
import { clamp } from "./math.js";

export const DEFAULT_BALANCED_TREE_MIN_ZOOM = 0.65;
export const DEFAULT_BALANCED_TREE_MAX_ZOOM = 1.0;
export const DEFAULT_BALANCED_TREE_PADDING_PX = 48;

export interface SafeViewportRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
}

export interface FramedWorldBounds {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly width: number;
  readonly height: number;
}

export interface BalancedTreeCameraTarget {
  readonly tx: number;
  readonly ty: number;
  readonly zoom: number;
  /** True when the entire visible bounding box fits inside the safe viewport at `zoom >= minZoom`. */
  readonly fitsAll: boolean;
  /** True when the graph exceeded `minZoom` and camera centered on the root node to keep text readable. */
  readonly centeredOnRoot: boolean;
  readonly safeRect: SafeViewportRect;
  readonly bounds: FramedWorldBounds | null;
}

export interface ComputeSafeViewportRectOptions {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly rightPanelWidth?: number;
  readonly leftSidebarWidth?: number;
  readonly topInset?: number;
  readonly bottomInset?: number;
  readonly padding?: number;
}

export interface ComputeBalancedTreeCameraOptions extends ComputeSafeViewportRectOptions {
  readonly nodes: readonly CanvasNode[];
  readonly nodeSizes?: ReadonlyMap<string, NodeSizeInput>;
  readonly hiddenNodeIds?: ReadonlySet<string>;
  readonly rootNodeId?: string | null;
  readonly minZoom?: number;
  readonly maxZoom?: number;
  readonly fontScaleFactor?: number;
}

export interface ComputeSmartViewportFrameOptions extends ComputeBalancedTreeCameraOptions {
  readonly edges?: readonly CanvasEdge[];
  /** Node IDs created or affected in the latest Brainstorm turn. */
  readonly affectedNodeIds?: readonly string[];
}

function finiteOr(value: number | undefined | null, fallback: number): number {
  return value !== undefined && value !== null && Number.isFinite(value) ? value : fallback;
}

function positiveFiniteOr(value: number | undefined | null, fallback: number): number {
  return value !== undefined && value !== null && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

/**
 * Computes the unobstructed canvas rectangle after subtracting left/right sidebars, top/bottom
 * chrome insets, and visual breathing padding (gracefully adapting on narrow mobile viewports).
 */
export function computeSafeViewportRect(options: ComputeSafeViewportRectOptions): SafeViewportRect {
  const vw = positiveFiniteOr(options.viewportWidth, 1280);
  const vh = positiveFiniteOr(options.viewportHeight, 800);
  const requestedPadding = Math.max(0, finiteOr(options.padding, DEFAULT_BALANCED_TREE_PADDING_PX));

  const minRegionW = Math.min(vw, 120);
  const minRegionH = Math.min(vh, 120);

  const leftInset = clamp(finiteOr(options.leftSidebarWidth, 0), 0, Math.max(0, vw - minRegionW));
  const rightInset = clamp(
    finiteOr(options.rightPanelWidth, 0),
    0,
    Math.max(0, vw - leftInset - minRegionW),
  );
  const topInset = clamp(finiteOr(options.topInset, 0), 0, Math.max(0, vh - minRegionH));
  const bottomInset = clamp(
    finiteOr(options.bottomInset, 0),
    0,
    Math.max(0, vh - topInset - minRegionH),
  );

  const regionW = Math.max(1, vw - leftInset - rightInset);
  const regionH = Math.max(1, vh - topInset - bottomInset);

  const maxPadX = Math.max(0, Math.floor((regionW - minRegionW) / 2));
  const maxPadY = Math.max(0, Math.floor((regionH - minRegionH) / 2));
  const padX = Math.min(requestedPadding, maxPadX);
  const padY = Math.min(requestedPadding, maxPadY);

  const left = leftInset + padX;
  const right = vw - rightInset - padX;
  const top = topInset + padY;
  const bottom = vh - bottomInset - padY;
  const width = Math.max(1, right - left);
  const height = Math.max(1, bottom - top);

  return {
    left,
    top,
    right,
    bottom,
    width,
    height,
    centerX: (left + right) / 2,
    centerY: (top + bottom) / 2,
  };
}

function selectPreferredRootNode(
  visibleNodes: readonly CanvasNode[],
  explicitRootId?: string | null,
): CanvasNode | null {
  if (visibleNodes.length === 0) {
    return null;
  }
  if (explicitRootId) {
    const matched = visibleNodes.find((n) => n.id === explicitRootId);
    if (matched) {
      return matched;
    }
  }
  const explicitRoots = visibleNodes
    .filter((n) => n.isRoot)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (explicitRoots[0]) {
    return explicitRoots[0];
  }
  const parentless = visibleNodes
    .filter((n) => n.parentId === null)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (parentless[0]) {
    return parentless[0];
  }
  return visibleNodes[0] ?? null;
}

/**
 * Pure camera framing helper for balanced bidirectional mind-map trees.
 *
 * - Excludes soft-deleted nodes and collapsed `hiddenNodeIds`.
 * - Subtracts left sidebar and right chat/detail panel widths to compute the unobstructed safe area.
 * - Clamps zoom to `[minZoom, maxZoom]` (default `[0.65, 1.0]`).
 * - When the full visible tree fits at `zoom >= minZoom`, centers the full bounding box cleanly
 *   inside the safe viewport so the user sees the entire bilateral mind map at a glance.
 * - When an oversized graph would shrink below `minZoom`, preserves crisp readable typography at
 *   `minZoom` and centers cleanly on the root node.
 */
export function computeBalancedTreeCamera(
  options: ComputeBalancedTreeCameraOptions,
): BalancedTreeCameraTarget {
  const safeRect = computeSafeViewportRect(options);
  const minZoom = clamp(positiveFiniteOr(options.minZoom, DEFAULT_BALANCED_TREE_MIN_ZOOM), 0.12, 3);
  const maxZoom = Math.max(
    minZoom,
    clamp(positiveFiniteOr(options.maxZoom, DEFAULT_BALANCED_TREE_MAX_ZOOM), minZoom, 3),
  );

  const hidden = options.hiddenNodeIds;
  const visibleNodes = options.nodes.filter(
    (node) =>
      node.deletedAt === null &&
      !hidden?.has(node.id) &&
      Number.isFinite(node.x) &&
      Number.isFinite(node.y),
  );

  if (visibleNodes.length === 0) {
    return {
      tx: safeRect.centerX,
      ty: safeRect.centerY,
      zoom: clamp(1, minZoom, maxZoom),
      fitsAll: true,
      centeredOnRoot: false,
      safeRect,
      bounds: null,
    };
  }

  const preferredRoot = selectPreferredRootNode(visibleNodes, options.rootNodeId);
  const sizeOpts =
    options.fontScaleFactor !== undefined
      ? { fontScaleFactor: options.fontScaleFactor }
      : undefined;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const resolvedSizeById = new Map<string, NodeSizeInput>();

  for (const node of visibleNodes) {
    const isRootNode = node.isRoot || (preferredRoot !== null && node.id === preferredRoot.id);
    const size = resolveLayoutNodeSize(
      node,
      options.nodeSizes,
      isRootNode ? { ...sizeOpts, isRoot: true } : sizeOpts,
    );
    resolvedSizeById.set(node.id, size);
    if (node.x < minX) minX = node.x;
    if (node.y < minY) minY = node.y;
    if (node.x + size.width > maxX) maxX = node.x + size.width;
    if (node.y + size.height > maxY) maxY = node.y + size.height;
  }

  const bboxW = Math.max(1, maxX - minX);
  const bboxH = Math.max(1, maxY - minY);
  const bounds: FramedWorldBounds = {
    minX,
    minY,
    maxX,
    maxY,
    width: bboxW,
    height: bboxH,
  };

  const rawFitZoom = Math.min(safeRect.width / bboxW, safeRect.height / bboxH);
  const fitsAll = rawFitZoom >= minZoom - 1e-6;
  const zoom = clamp(rawFitZoom, minZoom, maxZoom);

  let focusX = (minX + maxX) / 2;
  let focusY = (minY + maxY) / 2;
  let centeredOnRoot = false;

  if (!fitsAll && preferredRoot) {
    const rootSize = resolvedSizeById.get(preferredRoot.id) ?? { width: 180, height: 40 };
    focusX = preferredRoot.x + rootSize.width / 2;
    focusY = preferredRoot.y + rootSize.height / 2;
    centeredOnRoot = true;
  }

  return {
    tx: safeRect.centerX - focusX * zoom,
    ty: safeRect.centerY - focusY * zoom,
    zoom,
    fitsAll,
    centeredOnRoot,
    safeRect,
    bounds,
  };
}

/**
 * Smart Brainstorm post-turn viewport framing:
 * - When affected nodes cover >= 50% of visible nodes (e.g. initial whole-tree construction) or no
 *   `affectedNodeIds` are provided, frames the entire visible balanced tree.
 * - Otherwise frames the affected branch subset together with their immediate visible parents so
 *   follow-up expansions stay contextual without needlessly zooming out an already large map.
 */
export function computeSmartViewportFrame(
  options: ComputeSmartViewportFrameOptions,
): BalancedTreeCameraTarget {
  const hidden = options.hiddenNodeIds;
  const visibleNodes = options.nodes.filter(
    (node) =>
      node.deletedAt === null &&
      !hidden?.has(node.id) &&
      Number.isFinite(node.x) &&
      Number.isFinite(node.y),
  );
  const affectedList = options.affectedNodeIds ?? [];
  if (visibleNodes.length === 0 || affectedList.length === 0) {
    return computeBalancedTreeCamera(options);
  }

  const visibleById = new Map(visibleNodes.map((n) => [n.id, n]));
  const affectedVisibleIds = new Set<string>();
  for (const id of affectedList) {
    if (visibleById.has(id)) {
      affectedVisibleIds.add(id);
    }
  }

  if (affectedVisibleIds.size === 0 || affectedVisibleIds.size / visibleNodes.length >= 0.5) {
    return computeBalancedTreeCamera(options);
  }

  const focusIds = new Set<string>(affectedVisibleIds);
  for (const id of affectedVisibleIds) {
    const node = visibleById.get(id);
    if (node?.parentId && visibleById.has(node.parentId)) {
      focusIds.add(node.parentId);
    }
  }
  if (options.edges) {
    for (const edge of options.edges) {
      if (
        edge.deletedAt === null &&
        edge.kind === "branch" &&
        affectedVisibleIds.has(edge.targetNodeId) &&
        visibleById.has(edge.sourceNodeId)
      ) {
        focusIds.add(edge.sourceNodeId);
      }
    }
  }

  const subsetNodes = visibleNodes.filter((n) => focusIds.has(n.id));
  return computeBalancedTreeCamera({
    ...options,
    nodes: subsetNodes,
  });
}
