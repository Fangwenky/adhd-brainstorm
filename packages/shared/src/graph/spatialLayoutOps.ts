import type {
  LayoutDensity,
  SpatialArrangeAnchor,
  SpatialArrangePattern,
  SpatialLayoutOpResult,
  SpatialOrganizeMode,
  SpatialPlacement,
} from "../model/agentTools.js";
import type { CanvasEdge, CanvasNode } from "../schema/domain.js";
import type { LayoutSize, NodeBranchSide } from "./autoLayout.js";
import type { SpatialViewportBounds } from "./spatialContext.js";

export interface LayoutDensityPreset {
  readonly columnGap: number;
  readonly siblingGap: number;
  readonly subtreeGap: number;
  readonly groupGap: number;
}

export const LAYOUT_DENSITY_PRESETS: Readonly<Record<LayoutDensity, LayoutDensityPreset>> = {
  compact: {
    columnGap: 40,
    siblingGap: 8,
    subtreeGap: 12,
    groupGap: 22,
  },
  balanced: {
    columnGap: 48,
    siblingGap: 10,
    subtreeGap: 16,
    groupGap: 28,
  },
  spacious: {
    columnGap: 64,
    siblingGap: 16,
    subtreeGap: 24,
    groupGap: 40,
  },
};

export interface SpatialLayoutBaseInput {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeSizes?: ReadonlyMap<string, LayoutSize>;
  readonly pinnedNodeIds?: ReadonlySet<string>;
  readonly busyNodeIds?: ReadonlySet<string>;
  readonly hiddenNodeIds?: ReadonlySet<string>;
  readonly viewport?: SpatialViewportBounds | null;
  readonly respectPinned?: boolean;
  readonly forcePinned?: boolean;
  readonly fontScaleFactor?: number;
}

export interface MoveSubtreeInput extends SpatialLayoutBaseInput {
  readonly nodeId: string;
  readonly placement: SpatialPlacement;
  readonly referenceNodeId?: string;
  readonly density?: LayoutDensity;
  readonly pin?: boolean;
}

export interface SetBranchSideInput extends SpatialLayoutBaseInput {
  readonly nodeId: string;
  readonly side: NodeBranchSide;
  readonly density?: LayoutDensity;
}

export interface ArrangeNodesInput extends SpatialLayoutBaseInput {
  readonly nodeIds: readonly string[];
  readonly pattern: SpatialArrangePattern;
  readonly anchor?: SpatialArrangeAnchor;
  readonly referenceNodeId?: string;
  readonly gap?: LayoutDensity;
  readonly columns?: number;
}

export interface OrganizeLayoutOpInput extends SpatialLayoutBaseInput {
  readonly scope?: "workspace" | "group";
  readonly rootNodeId?: string;
  readonly mode?: SpatialOrganizeMode;
  readonly density?: LayoutDensity;
  readonly forceRebalance?: boolean;
}

function createEmptySpatialLayoutOpResult(): SpatialLayoutOpResult {
  return {
    positions: new Map(),
    previousPositions: new Map(),
    movedNodeIds: [],
    skippedPinnedIds: [],
  };
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane C).
 */
export function solveMoveSubtree(_input: MoveSubtreeInput): SpatialLayoutOpResult {
  return createEmptySpatialLayoutOpResult();
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane C).
 */
export function solveSetBranchSide(_input: SetBranchSideInput): SpatialLayoutOpResult {
  return createEmptySpatialLayoutOpResult();
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane C).
 */
export function solveArrangeNodes(_input: ArrangeNodesInput): SpatialLayoutOpResult {
  return createEmptySpatialLayoutOpResult();
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane C).
 */
export function solveOrganizeLayout(_input: OrganizeLayoutOpInput): SpatialLayoutOpResult {
  return createEmptySpatialLayoutOpResult();
}
