import type { InspectSpatialScope } from "../model/agentTools.js";
import type { CanvasEdge, CanvasNode } from "../schema/domain.js";
import type { LayoutRect, LayoutSize, NodeBranchSide } from "./autoLayout.js";

export interface SpatialViewportBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly zoom?: number;
}

export interface SpatialLayoutContextInput {
  readonly workspaceTitle?: string;
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeSizes?: ReadonlyMap<string, LayoutSize>;
  readonly pinnedNodeIds?: ReadonlySet<string>;
  readonly hiddenNodeIds?: ReadonlySet<string>;
  readonly collapsedNodeIds?: ReadonlySet<string>;
  readonly selectedNodeId?: string | null;
  readonly viewport?: SpatialViewportBounds | null;
  readonly realIdToAlias?: Readonly<Record<string, string>>;
  readonly scope?: InspectSpatialScope;
  readonly groupKey?: string;
  readonly targetIds?: readonly string[];
  readonly includeViewport?: boolean;
  readonly fontScaleFactor?: number;
}

export interface SpatialBranchSummary {
  readonly nodeId: string;
  readonly alias: string;
  readonly title: string;
  readonly side: NodeBranchSide | "center";
  readonly nodeCount: number;
  readonly hiddenCount: number;
  readonly pinned: boolean;
  readonly collapsed: boolean;
  readonly minY: number;
  readonly maxY: number;
}

export interface SpatialGroupOverview {
  readonly groupKey: string;
  readonly rootNodeId: string;
  readonly rootAlias: string;
  readonly title: string;
  readonly bbox: LayoutRect;
  readonly aspectRatio: number;
  readonly nodeCount: number;
  readonly visibleNodeCount: number;
  readonly pinnedNodeIds: readonly string[];
  readonly collapsedNodeIds: readonly string[];
  readonly leftBranchCount: number;
  readonly leftNodeCount: number;
  readonly rightBranchCount: number;
  readonly rightNodeCount: number;
  readonly branches: readonly SpatialBranchSummary[];
  readonly relativePosition?: string;
}

export type SpatialDiagnosticKind = "overlap" | "imbalance" | "crowding" | "offscreen" | "isolated";

export interface SpatialDiagnostic {
  readonly kind: SpatialDiagnosticKind;
  readonly severity: "info" | "warning";
  readonly message: string;
  readonly nodeIds: readonly string[];
  readonly groupKey?: string;
}

export interface SpatialLayoutSnapshot {
  readonly workspaceTitle?: string;
  readonly viewport: SpatialViewportBounds | null;
  readonly visibleNodeIds: readonly string[];
  readonly totalNodeCount: number;
  readonly groups: readonly SpatialGroupOverview[];
  readonly diagnostics: readonly SpatialDiagnostic[];
  readonly openRegions: readonly string[];
  readonly summaryText: string;
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane C).
 */
export function buildSpatialLayoutSnapshot(
  input: SpatialLayoutContextInput,
): SpatialLayoutSnapshot {
  const activeNodes = input.nodes.filter((node) => node.deletedAt === null);
  return {
    ...(input.workspaceTitle !== undefined ? { workspaceTitle: input.workspaceTitle } : {}),
    viewport: input.viewport ?? null,
    visibleNodeIds: [],
    totalNodeCount: activeNodes.length,
    groups: [],
    diagnostics: [],
    openRegions: [],
    summaryText: "",
  };
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane C).
 */
export function formatSpatialLayoutOverview(snapshot: SpatialLayoutSnapshot): string {
  return snapshot.summaryText;
}
