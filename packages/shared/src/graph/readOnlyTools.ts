import type {
  CanvasEdge,
  CanvasNode,
  NodeSourceCitation,
  TableData,
  TimelineTask,
  UserVisibleNodeKind,
} from "../schema/domain.js";

export interface ReadNodesToolInput {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly nodeIds: readonly string[];
  readonly aliasToRealId?: Readonly<Record<string, string>>;
  readonly realIdToAlias?: Readonly<Record<string, string>>;
  readonly includeContent?: boolean;
  readonly maxCharsPerNode?: number;
}

export interface ReadNodeDetailItem {
  readonly nodeId: string;
  readonly alias: string;
  readonly kind: UserVisibleNodeKind;
  readonly title: string;
  readonly parentId: string | null;
  readonly isRoot: boolean;
  readonly collapsed: boolean;
  readonly content?: string;
  readonly contentTruncated?: boolean;
  readonly keyPoints?: readonly string[];
  readonly table?: TableData;
  readonly timeline?: TimelineTask;
  readonly sources?: readonly NodeSourceCitation[];
}

export interface ReadNodesToolResult {
  readonly nodes: readonly ReadNodeDetailItem[];
  readonly missingIds: readonly string[];
}

export interface SearchWorkspaceToolInput {
  readonly nodes: readonly CanvasNode[];
  readonly query: string;
  readonly kinds?: readonly UserVisibleNodeKind[];
  readonly limit?: number;
  readonly realIdToAlias?: Readonly<Record<string, string>>;
}

export interface SearchWorkspaceHitItem {
  readonly nodeId: string;
  readonly alias: string;
  readonly kind: UserVisibleNodeKind;
  readonly title: string;
  readonly snippet: string;
  readonly score: number;
  readonly matchedField?: string;
}

export interface SearchWorkspaceToolResult {
  readonly query: string;
  readonly totalMatches: number;
  readonly hits: readonly SearchWorkspaceHitItem[];
}

export interface InspectBranchToolInput {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly rootNodeId: string;
  readonly maxDepth?: number;
  readonly aliasToRealId?: Readonly<Record<string, string>>;
  readonly realIdToAlias?: Readonly<Record<string, string>>;
}

export interface InspectBranchNodeEntry {
  readonly nodeId: string;
  readonly alias: string;
  readonly title: string;
  readonly kind: UserVisibleNodeKind;
  readonly depth: number;
  readonly parentId: string | null;
  readonly collapsed: boolean;
  readonly hiddenDescendantCount: number;
  readonly directChildCount: number;
  readonly hasContent: boolean;
  readonly sourceCount: number;
}

export interface InspectBranchCrossLink {
  readonly edgeId: string;
  readonly sourceId: string;
  readonly sourceAlias: string;
  readonly targetId: string;
  readonly targetAlias: string;
  readonly label: string;
}

export interface InspectBranchToolResult {
  readonly found: boolean;
  readonly rootNodeId: string;
  readonly rootAlias: string;
  readonly totalDescendantCount: number;
  readonly truncatedByDepth: boolean;
  readonly nodes: readonly InspectBranchNodeEntry[];
  readonly crossLinks: readonly InspectBranchCrossLink[];
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 */
export function executeReadNodesTool(_input: ReadNodesToolInput): ReadNodesToolResult {
  return {
    nodes: [],
    missingIds: [],
  };
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 */
export function executeSearchWorkspaceTool(
  input: SearchWorkspaceToolInput,
): SearchWorkspaceToolResult {
  return {
    query: input.query,
    totalMatches: 0,
    hits: [],
  };
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 */
export function executeInspectBranchTool(input: InspectBranchToolInput): InspectBranchToolResult {
  return {
    found: false,
    rootNodeId: input.rootNodeId,
    rootAlias: input.realIdToAlias?.[input.rootNodeId] ?? input.rootNodeId,
    totalDescendantCount: 0,
    truncatedByDepth: false,
    nodes: [],
    crossLinks: [],
  };
}
