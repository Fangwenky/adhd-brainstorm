import type { LayoutPoint, NodeBranchSide } from "../graph/autoLayout.js";
import type {
  CanvasEdgeKind,
  NodeSourceCitation,
  TableColumn,
  UserVisibleNodeKind,
} from "../schema/domain.js";
import type { ToolDefinition, ToolParameterSchema, ToolParameterSchemaType } from "./adapter.js";
import type { CreateNodeTimelineItemInput } from "./brainstormStream.js";

export type AgentExecutionMode = "fast" | "explore";

export type ExplorePhase =
  | "idle"
  | "clarifying"
  | "waiting_user_answer"
  | "planning_and_executing"
  | "critic_self_check"
  | "converged"
  | "aborted";

export interface ExploreClarifyOption {
  readonly label: string;
  readonly value: string;
  readonly recommended?: boolean;
}

export interface ExploreClarifyQuestion {
  readonly id: string;
  readonly question: string;
  readonly options: readonly ExploreClarifyOption[];
  readonly allowCustom?: boolean;
  readonly multiSelect?: boolean;
}

export interface ExploreClarifyAnswer {
  readonly questionId: string;
  readonly selectedValues: readonly string[];
  readonly customText?: string;
}

export interface ExploreClarifySubmission {
  readonly skipped: boolean;
  readonly answers: readonly ExploreClarifyAnswer[];
  readonly customNote?: string;
  readonly submittedAt: number;
}

export type ExploreProgressStatus = "pending" | "active" | "done" | "degraded" | "aborted";

export type ExploreProgressStepId = "orient" | "research" | "build" | "critic";

export interface ExploreProgressSourceDomain {
  readonly domain: string;
  readonly url: string;
  readonly title?: string;
}

export interface ExploreProgressStep {
  readonly id: ExploreProgressStepId;
  readonly label: string;
  readonly status: ExploreProgressStatus;
  readonly metric?: string;
  readonly detail?: string;
  readonly queries?: readonly string[];
  readonly domains?: readonly ExploreProgressSourceDomain[];
}

export type ExploreConvergenceReason =
  | "completed"
  | "critic_completed"
  | "stall_fuse"
  | "duplicate_tool_fuse"
  | "aborted";

export interface ExploreConvergenceSummary {
  readonly summary: string;
  readonly keyFindings?: readonly string[];
  readonly suggestedFollowUps?: readonly string[];
  readonly createdNodeCount?: number;
  readonly sourceCount?: number;
  readonly reason?: ExploreConvergenceReason;
}

export type ResearchRecency = "day" | "week" | "month" | "year" | "any";

export interface ResearchSearchResultItem {
  readonly title: string;
  readonly url: string;
  readonly siteName: string;
  readonly snippet: string;
  readonly publishedAt?: string;
}

export interface ResearchFetchResult {
  readonly ok: boolean;
  readonly url: string;
  readonly finalUrl: string;
  readonly title: string;
  readonly siteName: string;
  readonly content: string;
  readonly truncated: boolean;
  readonly fetchedAt: number;
  readonly error?: string;
  readonly hint?: string;
}

export type LayoutDensity = "compact" | "balanced" | "spacious";

export type SpatialPlacement =
  | "left_of"
  | "right_of"
  | "above"
  | "below"
  | "top_left"
  | "top_right"
  | "bottom_left"
  | "bottom_right"
  | "near_viewport_center";

export type SpatialArrangePattern =
  | "row"
  | "column"
  | "grid"
  | "two_column_compare"
  | "timeline_horizontal";

export type SpatialArrangeAnchor = "in_place" | SpatialPlacement | "below_all" | "right_of_all";

export type SpatialOrganizeMode = "balanced" | "right" | "by_group";

export interface SpatialZoneHighlight {
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly nodeIds: readonly string[];
}

export interface SpatialLayoutOpResult {
  readonly positions: ReadonlyMap<string, LayoutPoint>;
  readonly previousPositions: ReadonlyMap<string, LayoutPoint>;
  readonly movedNodeIds: readonly string[];
  readonly skippedPinnedIds: readonly string[];
  readonly skippedBusyIds?: readonly string[];
  readonly pinnedUpdates?: ReadonlyMap<string, boolean>;
  readonly resolvedOverlaps?: number;
  readonly zoneHighlights?: readonly SpatialZoneHighlight[];
  readonly summary?: string;
}

export interface UserSteeringMessage {
  readonly id: string;
  readonly text: string;
  readonly createdAt: number;
  readonly immediate?: boolean;
}

// ---------------------------------------------------------------------------
// Strongly-typed Tool Argument Contracts (all 17 tools)
// ---------------------------------------------------------------------------

export interface ReadNodesArgs {
  readonly nodeIds: readonly string[];
  readonly includeContent?: boolean;
  readonly maxCharsPerNode?: number;
}

export interface SearchWorkspaceArgs {
  readonly query: string;
  readonly kinds?: readonly UserVisibleNodeKind[];
  readonly limit?: number;
}

export interface InspectBranchArgs {
  readonly rootNodeId: string;
  readonly maxDepth?: number;
}

export interface TableToolCellEntry {
  readonly columnId: string;
  readonly value: string;
}

export interface TableToolRowParameter {
  readonly id: string;
  readonly cells: readonly TableToolCellEntry[];
}

export interface TableParameter {
  readonly columns: readonly TableColumn[];
  readonly rows: readonly TableToolRowParameter[];
  readonly caption?: string;
}

export interface CreateNodeToolArgs {
  readonly tempId?: string;
  readonly kind?: UserVisibleNodeKind;
  readonly title: string;
  readonly content?: string;
  readonly keyPoints?: readonly string[];
  readonly parentId?: string | null;
  readonly isRoot?: boolean;
  readonly table?: TableParameter;
  readonly timelineItems?: readonly CreateNodeTimelineItemInput[];
  readonly sources?: readonly NodeSourceCitation[];
}

export interface UpdateNodeToolArgs {
  readonly nodeId: string;
  readonly mode?: "replace" | "append";
  readonly title?: string;
  readonly content?: string;
  readonly keyPoints?: readonly string[];
  readonly table?: TableParameter;
  readonly timelineItems?: readonly CreateNodeTimelineItemInput[];
  readonly sources?: readonly NodeSourceCitation[];
}

export interface DeleteNodeToolArgs {
  readonly nodeId: string;
  readonly cascade?: boolean;
}

export interface ReparentNodeToolArgs {
  readonly nodeId: string;
  readonly newParentId: string | null;
}

export interface ConnectNodesToolArgs {
  readonly sourceId: string;
  readonly targetId: string;
  readonly kind?: CanvasEdgeKind;
  readonly label?: string;
}

export interface ConvertNodeKindToolArgs {
  readonly nodeId: string;
  readonly targetKind: UserVisibleNodeKind;
}

export type InspectSpatialScope = "workspace" | "viewport" | "group" | "subtree" | "nodes";

export interface InspectSpatialLayoutArgs {
  readonly includeViewport?: boolean;
  readonly groupKey?: string;
  readonly scope?: InspectSpatialScope;
  readonly targetIds?: readonly string[];
}

export interface MoveSubtreeArgs {
  readonly nodeId: string;
  readonly placement: SpatialPlacement;
  readonly referenceNodeId?: string;
  readonly respectPinned?: boolean;
  readonly forcePinned?: boolean;
  readonly pin?: boolean;
}

export interface SetBranchSideArgs {
  readonly nodeId: string;
  readonly side: NodeBranchSide;
  readonly respectPinned?: boolean;
  readonly forcePinned?: boolean;
}

export interface ArrangeNodesArgs {
  readonly nodeIds: readonly string[];
  readonly pattern: SpatialArrangePattern;
  readonly anchor?: SpatialArrangeAnchor;
  readonly referenceNodeId?: string;
  readonly gap?: LayoutDensity;
  readonly columns?: number;
  readonly respectPinned?: boolean;
  readonly forcePinned?: boolean;
}

export interface OrganizeLayoutToolArgs {
  readonly scope?: "workspace" | "group";
  readonly rootNodeId?: string;
  readonly mode?: SpatialOrganizeMode;
  readonly density?: LayoutDensity;
  readonly forceRebalance?: boolean;
  readonly respectPinned?: boolean;
  readonly forcePinned?: boolean;
}

export interface WebSearchArgs {
  readonly query: string;
  readonly maxResults?: number;
  readonly recency?: ResearchRecency;
}

export interface FetchUrlArgs {
  readonly url: string;
  readonly maxChars?: number;
}

export interface AskUserArgs {
  readonly summary?: string;
  readonly questions: readonly ExploreClarifyQuestion[];
}

export interface AgentToolArgsMap {
  readonly read_nodes: ReadNodesArgs;
  readonly search_workspace: SearchWorkspaceArgs;
  readonly inspect_branch: InspectBranchArgs;
  readonly create_node: CreateNodeToolArgs;
  readonly update_node: UpdateNodeToolArgs;
  readonly delete_node: DeleteNodeToolArgs;
  readonly reparent_node: ReparentNodeToolArgs;
  readonly connect_nodes: ConnectNodesToolArgs;
  readonly convert_node_kind: ConvertNodeKindToolArgs;
  readonly inspect_spatial_layout: InspectSpatialLayoutArgs;
  readonly move_subtree: MoveSubtreeArgs;
  readonly set_branch_side: SetBranchSideArgs;
  readonly arrange_nodes: ArrangeNodesArgs;
  readonly organize_layout: OrganizeLayoutToolArgs;
  readonly web_search: WebSearchArgs;
  readonly fetch_url: FetchUrlArgs;
  readonly ask_user: AskUserArgs;
}

// ---------------------------------------------------------------------------
// Frozen 17-Tool Registry & Cross-Provider JSON Schema Definitions
// ---------------------------------------------------------------------------

export const AGENT_TOOL_NAMES = [
  // Read-only graph (3)
  "read_nodes",
  "search_workspace",
  "inspect_branch",
  // Graph mutations (6)
  "create_node",
  "update_node",
  "delete_node",
  "reparent_node",
  "connect_nodes",
  "convert_node_kind",
  // Spatial awareness & layout (5)
  "inspect_spatial_layout",
  "move_subtree",
  "set_branch_side",
  "arrange_nodes",
  "organize_layout",
  // Web research & explore interaction (3)
  "web_search",
  "fetch_url",
  "ask_user",
] as const;

export type AgentToolName = (typeof AGENT_TOOL_NAMES)[number];

const READ_ONLY_TOOL_NAME_SET: ReadonlySet<string> = new Set<AgentToolName>([
  "read_nodes",
  "search_workspace",
  "inspect_branch",
  "inspect_spatial_layout",
  "web_search",
  "fetch_url",
]);

const MUTATING_TOOL_NAME_SET: ReadonlySet<string> = new Set<AgentToolName>([
  "create_node",
  "update_node",
  "delete_node",
  "reparent_node",
  "connect_nodes",
  "convert_node_kind",
  "move_subtree",
  "set_branch_side",
  "arrange_nodes",
  "organize_layout",
]);

const SPATIAL_TOOL_NAME_SET: ReadonlySet<string> = new Set<AgentToolName>([
  "inspect_spatial_layout",
  "move_subtree",
  "set_branch_side",
  "arrange_nodes",
  "organize_layout",
]);

const RESEARCH_TOOL_NAME_SET: ReadonlySet<string> = new Set<AgentToolName>([
  "web_search",
  "fetch_url",
]);

const INTERACTIVE_TOOL_NAME_SET: ReadonlySet<string> = new Set<AgentToolName>(["ask_user"]);

const TABLE_PARAMETER_SCHEMA: ToolParameterSchema = {
  type: "object",
  description: "Structured comparison or specification table payload.",
  properties: {
    columns: {
      type: "array",
      description: "Ordered table column definitions.",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Stable column identifier (e.g. col-1)." },
          label: { type: "string", description: "Display header label for the column." },
          align: {
            type: "string",
            enum: ["left", "center", "right"],
            description: "Optional text alignment.",
          },
          width: { type: "number", description: "Optional preferred column width in px." },
        },
        required: ["id", "label"],
        additionalProperties: false,
      },
    },
    rows: {
      type: "array",
      description: "Ordered table rows with explicit columnId/value cell entries.",
      items: {
        type: "object",
        properties: {
          id: { type: "string", description: "Stable row identifier (e.g. row-1)." },
          cells: {
            type: "array",
            description: "Cell entries pairing each declared columnId with its cell text.",
            items: {
              type: "object",
              properties: {
                columnId: {
                  type: "string",
                  description: "Declared column id from columns[].id.",
                },
                value: { type: "string", description: "Cell display text." },
              },
              required: ["columnId", "value"],
              additionalProperties: false,
            },
          },
        },
        required: ["id", "cells"],
        additionalProperties: false,
      },
    },
    caption: { type: "string", description: "Optional concise table caption." },
  },
  required: ["columns", "rows"],
  additionalProperties: false,
};

const TIMELINE_ITEMS_PARAMETER_SCHEMA: ToolParameterSchema = {
  type: "array",
  description: "Ordered milestone or task items for a timeline_task node.",
  items: {
    type: "object",
    properties: {
      title: { type: "string", description: "Concise task or milestone title." },
      status: {
        type: "string",
        enum: ["todo", "doing", "done"],
        description: "Task status (defaults to todo).",
      },
      priority: {
        type: "string",
        enum: ["low", "medium", "high"],
        description: "Task priority (defaults to medium).",
      },
    },
    required: ["title"],
  },
};

const SOURCES_PARAMETER_SCHEMA: ToolParameterSchema = {
  type: "array",
  description: "Verified http/https web citations supporting this node (up to 8).",
  items: {
    type: "object",
    properties: {
      url: { type: "string", description: "Canonical http:// or https:// source URL." },
      title: { type: "string", description: "Concise article or document title." },
      siteName: { type: "string", description: "Optional domain or publication name." },
      snippet: { type: "string", description: "Optional brief quoted or paraphrased excerpt." },
      fetchedAt: { type: "number", description: "Optional Unix epoch ms when fetched." },
    },
    required: ["url", "title"],
  },
};

export const AGENT_TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  // 1. Read-only graph (3)
  {
    name: "read_nodes",
    description:
      "Read complete content, keyPoints, tables, timelines, and verified source citations for specific canvas nodes.",
    parameters: {
      type: "object",
      properties: {
        nodeIds: {
          type: "array",
          description: "List of node aliases (e.g. N1, N2) or node IDs to inspect.",
          items: { type: "string" },
        },
        includeContent: {
          type: "boolean",
          description: "Whether to include full node body text (defaults to true).",
        },
        maxCharsPerNode: {
          type: "integer",
          description: "Optional maximum character budget per returned node body.",
        },
      },
      required: ["nodeIds"],
      additionalProperties: false,
    },
  },
  {
    name: "search_workspace",
    description:
      "Search the active workspace graph by keyword across titles, bodies, tables, and timeline items.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword or phrase to search for." },
        kinds: {
          type: "array",
          description: "Optional card kind filter.",
          items: {
            type: "string",
            enum: ["note", "table", "timeline_task"],
          },
        },
        limit: {
          type: "integer",
          description: "Optional maximum number of matching hits to return.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "inspect_branch",
    description:
      "Inspect a subtree's full hierarchy, collapsed state, hidden descendant count, and cross-branch links.",
    parameters: {
      type: "object",
      properties: {
        rootNodeId: {
          type: "string",
          description: "Alias or ID of the branch root node to inspect.",
        },
        maxDepth: {
          type: "integer",
          description: "Optional maximum traversal depth below rootNodeId.",
        },
      },
      required: ["rootNodeId"],
      additionalProperties: false,
    },
  },

  // 2. Graph mutations (6)
  {
    name: "create_node",
    description:
      "Create a single atomic canvas node (note, table, or timeline_task). Supports chaining parentId via tempId in the same turn.",
    parameters: {
      type: "object",
      properties: {
        tempId: {
          type: "string",
          description: "Optional temporary alias (e.g. t1) referenced by later calls in this turn.",
        },
        kind: {
          type: "string",
          enum: ["note", "table", "timeline_task"],
          description: "Node card kind (defaults to note).",
        },
        title: { type: "string", description: "Concise, high-signal node title." },
        content: {
          type: "string",
          description: "Optional concise leaf supplement or note body.",
        },
        keyPoints: {
          type: "array",
          description: "Optional key bullet points (leave empty on branch hubs).",
          items: { type: "string" },
        },
        parentId: {
          type: "string",
          description: "Parent node alias/ID or earlier tempId; omit to create a standalone root.",
        },
        isRoot: {
          type: "boolean",
          description: "Whether to mark this node as a workspace root.",
        },
        table: TABLE_PARAMETER_SCHEMA,
        timelineItems: TIMELINE_ITEMS_PARAMETER_SCHEMA,
        sources: SOURCES_PARAMETER_SCHEMA,
      },
      required: ["title"],
      additionalProperties: false,
    },
  },
  {
    name: "update_node",
    description:
      "Update an existing canvas node's title, content, keyPoints, table, timelineItems, or sources.",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Alias or ID of the node to update." },
        mode: {
          type: "string",
          enum: ["replace", "append"],
          description: "Content update mode (defaults to replace).",
        },
        title: { type: "string", description: "Optional replacement title." },
        content: { type: "string", description: "Optional replacement or appended body text." },
        keyPoints: {
          type: "array",
          description: "Optional updated key bullet points.",
          items: { type: "string" },
        },
        table: TABLE_PARAMETER_SCHEMA,
        timelineItems: TIMELINE_ITEMS_PARAMETER_SCHEMA,
        sources: SOURCES_PARAMETER_SCHEMA,
      },
      required: ["nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "delete_node",
    description: "Soft-delete a canvas node (optionally cascading to descendants).",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Alias or ID of the node to delete." },
        cascade: {
          type: "boolean",
          description: "When true, also soft-deletes descendant nodes in its subtree.",
        },
      },
      required: ["nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "reparent_node",
    description: "Change a node's parent in the tree hierarchy and reflow its subtree cleanly.",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Alias or ID of the node to reparent." },
        newParentId: {
          type: "string",
          description: "New parent node alias/ID, or empty string to detach as a standalone root.",
        },
      },
      required: ["nodeId", "newParentId"],
      additionalProperties: false,
    },
  },
  {
    name: "connect_nodes",
    description:
      "Connect two nodes with either an unlabeled branch edge or a labeled cross-branch semantic link.",
    parameters: {
      type: "object",
      properties: {
        sourceId: { type: "string", description: "Source node alias, ID, or tempId." },
        targetId: { type: "string", description: "Target node alias, ID, or tempId." },
        kind: {
          type: "string",
          enum: ["branch", "cross_link"],
          description: "Edge kind (defaults to cross_link when connecting distinct branches).",
        },
        label: {
          type: "string",
          description: "Optional concise 2-4 char semantic label (only for cross_link edges).",
        },
      },
      required: ["sourceId", "targetId"],
      additionalProperties: false,
    },
  },
  {
    name: "convert_node_kind",
    description: "Losslessly convert a canvas node between note, table, and timeline_task kinds.",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Alias or ID of the node to convert." },
        targetKind: {
          type: "string",
          enum: ["note", "table", "timeline_task"],
          description: "Target visible card kind.",
        },
      },
      required: ["nodeId", "targetKind"],
      additionalProperties: false,
    },
  },

  // 3. Spatial awareness & layout (5)
  {
    name: "inspect_spatial_layout",
    description:
      "Return a compact semantic spatial layout snapshot of groups, branch sides, bounding boxes, pinned/collapsed markers, and overlap/balance diagnostics.",
    parameters: {
      type: "object",
      properties: {
        includeViewport: {
          type: "boolean",
          description: "Whether to include current viewport bounds and visible node aliases.",
        },
        groupKey: {
          type: "string",
          description: "Optional group identifier to focus the spatial inspection on.",
        },
        scope: {
          type: "string",
          enum: ["workspace", "viewport", "group", "subtree", "nodes"],
          description: "Spatial inspection scope (defaults to workspace).",
        },
        targetIds: {
          type: "array",
          description: "Optional node aliases/IDs when scope is subtree or nodes.",
          items: { type: "string" },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "move_subtree",
    description:
      "Rigidly move a node and all of its descendants (including collapsed descendants) to a semantic placement with deterministic zero-overlap collision resolution.",
    parameters: {
      type: "object",
      properties: {
        nodeId: { type: "string", description: "Alias or ID of the subtree root to move." },
        placement: {
          type: "string",
          enum: [
            "left_of",
            "right_of",
            "above",
            "below",
            "top_left",
            "top_right",
            "bottom_left",
            "bottom_right",
            "near_viewport_center",
          ],
          description:
            "Semantic destination placement relative to referenceNodeId or canvas bounds.",
        },
        referenceNodeId: {
          type: "string",
          description: "Optional reference node alias/ID used by directional placements.",
        },
        respectPinned: {
          type: "boolean",
          description: "Keep pinned nodes as static obstacles (defaults to true).",
        },
        forcePinned: {
          type: "boolean",
          description: "Allow moving an explicitly named pinned target node (defaults to false).",
        },
        pin: {
          type: "boolean",
          description: "Whether to mark the moved subtree root as pinned after moving.",
        },
      },
      required: ["nodeId", "placement"],
      additionalProperties: false,
    },
  },
  {
    name: "set_branch_side",
    description:
      "Move a level-1 branch subtree to the left or right side of its tree root and rebalance the affected side.",
    parameters: {
      type: "object",
      properties: {
        nodeId: {
          type: "string",
          description: "Alias or ID of the level-1 branch root node.",
        },
        side: {
          type: "string",
          enum: ["left", "right"],
          description: "Target side relative to the tree root.",
        },
        respectPinned: {
          type: "boolean",
          description: "Respect pinned sibling nodes as static obstacles (defaults to true).",
        },
        forcePinned: {
          type: "boolean",
          description: "Allow flipping the target branch even if it is pinned (defaults to false).",
        },
      },
      required: ["nodeId", "side"],
      additionalProperties: false,
    },
  },
  {
    name: "arrange_nodes",
    description:
      "Arrange a specified set of nodes into a clean, collision-free geometric pattern (row, column, grid, two_column_compare, or timeline_horizontal).",
    parameters: {
      type: "object",
      properties: {
        nodeIds: {
          type: "array",
          description: "Ordered node aliases or IDs to arrange.",
          items: { type: "string" },
        },
        pattern: {
          type: "string",
          enum: ["row", "column", "grid", "two_column_compare", "timeline_horizontal"],
          description: "Target geometric arrangement pattern.",
        },
        anchor: {
          type: "string",
          enum: [
            "in_place",
            "left_of",
            "right_of",
            "above",
            "below",
            "top_left",
            "top_right",
            "bottom_left",
            "bottom_right",
            "near_viewport_center",
            "below_all",
            "right_of_all",
          ],
          description: "Where to anchor the arranged block (defaults to in_place).",
        },
        referenceNodeId: {
          type: "string",
          description: "Optional reference node alias/ID when anchor is directional.",
        },
        gap: {
          type: "string",
          enum: ["compact", "balanced", "spacious"],
          description: "Spacing density preset (defaults to balanced).",
        },
        columns: {
          type: "integer",
          description: "Optional column count when pattern is grid.",
        },
        respectPinned: {
          type: "boolean",
          description: "Keep pinned nodes immovable unless forcePinned is true (defaults to true).",
        },
        forcePinned: {
          type: "boolean",
          description: "Allow repositioning explicitly targeted pinned nodes (defaults to false).",
        },
      },
      required: ["nodeIds", "pattern"],
      additionalProperties: false,
    },
  },
  {
    name: "organize_layout",
    description:
      "Deterministically organize the workspace or a single group using balanced, right, or by_group packing with chosen spacing density.",
    parameters: {
      type: "object",
      properties: {
        scope: {
          type: "string",
          enum: ["workspace", "group"],
          description:
            "Whether to organize the whole workspace or one group (defaults to workspace).",
        },
        rootNodeId: {
          type: "string",
          description: "Optional root node alias/ID when scope is group.",
        },
        mode: {
          type: "string",
          enum: ["balanced", "right", "by_group"],
          description: "Layout packing strategy (defaults to balanced).",
        },
        density: {
          type: "string",
          enum: ["compact", "balanced", "spacious"],
          description: "Spacing density preset (defaults to balanced).",
        },
        forceRebalance: {
          type: "boolean",
          description: "When true, globally rebalances unpinned L1 branch sides.",
        },
        respectPinned: {
          type: "boolean",
          description:
            "When true (default), preserves pinned node positions unless forcePinned is true.",
        },
        forcePinned: {
          type: "boolean",
          description:
            "Allow repositioning pinned nodes during layout organization (defaults to false).",
        },
      },
      additionalProperties: false,
    },
  },

  // 4. Web research & explore interaction (3)
  {
    name: "web_search",
    description: "Search public web sources for up-to-date facts, papers, docs, and comparisons.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Focused search query." },
        maxResults: {
          type: "integer",
          description: "Optional number of search results to request (typically 1-8).",
        },
        recency: {
          type: "string",
          enum: ["day", "week", "month", "year", "any"],
          description: "Optional recency filter (defaults to any).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "fetch_url",
    description:
      "Fetch a public http/https webpage and extract clean readable Markdown/text for deep synthesis.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public http:// or https:// URL to fetch." },
        maxChars: {
          type: "integer",
          description: "Optional character budget for extracted clean content.",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "ask_user",
    description:
      "Explore-mode only: pause once before deep research to ask 1-3 high-leverage clarifying questions with clickable options.",
    parameters: {
      type: "object",
      properties: {
        summary: {
          type: "string",
          description: "Optional 1-sentence framing explaining why clarification helps.",
        },
        questions: {
          type: "array",
          description: "1 to 3 concise, high-leverage clarifying questions.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Stable question identifier (e.g. q1)." },
              question: { type: "string", description: "Concise question prompt." },
              options: {
                type: "array",
                description: "2 to 4 clickable answer options.",
                items: {
                  type: "object",
                  properties: {
                    label: { type: "string", description: "Short chip display label." },
                    value: { type: "string", description: "Canonical option value." },
                    recommended: {
                      type: "boolean",
                      description:
                        "Whether this option is pre-selected as the recommended default.",
                    },
                  },
                  required: ["label", "value"],
                },
              },
              allowCustom: {
                type: "boolean",
                description: "Whether user can add a custom short answer.",
              },
              multiSelect: {
                type: "boolean",
                description: "Whether multiple options may be selected.",
              },
            },
            required: ["id", "question", "options"],
          },
        },
      },
      required: ["questions"],
      additionalProperties: false,
    },
  },
];

export const EXPLORE_MODE_TOOL_DEFINITIONS: readonly ToolDefinition[] = AGENT_TOOL_DEFINITIONS;

export const FAST_MODE_TOOL_DEFINITIONS: readonly ToolDefinition[] = AGENT_TOOL_DEFINITIONS.filter(
  (tool) => tool.name !== "ask_user",
);

export interface GetToolsForModeOptions {
  readonly webSearchEnabled?: boolean;
}

export function getToolsForMode(
  mode: AgentExecutionMode,
  options?: GetToolsForModeOptions,
): readonly ToolDefinition[] {
  const baseTools = mode === "explore" ? EXPLORE_MODE_TOOL_DEFINITIONS : FAST_MODE_TOOL_DEFINITIONS;
  if (options?.webSearchEnabled === false) {
    return baseTools.filter((tool) => !RESEARCH_TOOL_NAME_SET.has(tool.name));
  }
  return baseTools;
}

export function isReadOnlyAgentTool(name: string): boolean {
  return READ_ONLY_TOOL_NAME_SET.has(name);
}

export function isMutatingAgentTool(name: string): boolean {
  return MUTATING_TOOL_NAME_SET.has(name);
}

export function isSpatialAgentTool(name: string): boolean {
  return SPATIAL_TOOL_NAME_SET.has(name);
}

export function isResearchAgentTool(name: string): boolean {
  return RESEARCH_TOOL_NAME_SET.has(name);
}

export function isInteractiveAgentTool(name: string): boolean {
  return INTERACTIVE_TOOL_NAME_SET.has(name);
}

// ---------------------------------------------------------------------------
// Cross-Provider JSON Schema Compatibility Validator (OpenAI / Anthropic / Gemini)
// ---------------------------------------------------------------------------

const VALID_TOOL_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;

const VALID_SCHEMA_TYPES: ReadonlySet<string> = new Set<ToolParameterSchemaType>([
  "object",
  "string",
  "number",
  "integer",
  "boolean",
  "array",
]);

const FORBIDDEN_JSON_SCHEMA_KEYWORDS: ReadonlySet<string> = new Set([
  "$ref",
  "$defs",
  "definitions",
  "oneOf",
  "anyOf",
  "allOf",
  "not",
  "patternProperties",
  "dependencies",
  "dependentSchemas",
  "if",
  "then",
  "else",
]);

const MAX_SCHEMA_VALIDATION_DEPTH = 16;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recursively validates that a `ToolDefinition` conforms to the strict OpenAI / Anthropic / Gemini
 * greatest-common-divisor JSON Schema subset:
 * - Valid identifier name and non-empty description
 * - Root `parameters.type === "object"`
 * - Zero `$ref`, `$defs`, `oneOf`, `anyOf`, `allOf`, `not`, or conditional schema keywords
 * - Every `object` schema declares non-empty `properties` (required by Gemini v1beta)
 * - Every `array` schema declares valid `items`
 * - Every `required` entry is declared in `properties`
 *
 * Returns an array of violation strings (`[]` when fully compatible).
 */
export function validateToolDefinitionCrossProviderCompatibility(
  def: ToolDefinition,
): readonly string[] {
  const violations: string[] = [];

  if (!isPlainObject(def)) {
    return ["ToolDefinition must be a plain object."];
  }
  if (typeof def.name !== "string" || !VALID_TOOL_NAME_PATTERN.test(def.name)) {
    violations.push(
      `Invalid tool name "${String(def.name)}": must match ${VALID_TOOL_NAME_PATTERN}.`,
    );
  }
  if (typeof def.description !== "string" || def.description.trim().length === 0) {
    violations.push(`Tool "${String(def.name)}" must have a non-empty description.`);
  }
  if (!isPlainObject(def.parameters)) {
    violations.push(`Tool "${String(def.name)}" parameters must be a plain object.`);
    return violations;
  }
  if (def.parameters.type !== "object") {
    violations.push(
      `Tool "${String(def.name)}" root parameters.type must be "object", got "${String(def.parameters.type)}".`,
    );
  }

  const visited = new Set<unknown>();

  const validateSchemaNode = (schema: unknown, path: string, depth: number): void => {
    if (depth > MAX_SCHEMA_VALIDATION_DEPTH) {
      violations.push(`${path}: schema nesting depth exceeds ${MAX_SCHEMA_VALIDATION_DEPTH}.`);
      return;
    }
    if (!isPlainObject(schema)) {
      violations.push(`${path}: schema node must be a plain object.`);
      return;
    }
    if (visited.has(schema)) {
      violations.push(`${path}: circular schema reference is not allowed.`);
      return;
    }
    visited.add(schema);

    for (const key of Object.keys(schema)) {
      if (FORBIDDEN_JSON_SCHEMA_KEYWORDS.has(key)) {
        violations.push(`${path}: forbidden JSON Schema keyword "${key}".`);
      }
    }

    if (typeof schema.type !== "string" || !VALID_SCHEMA_TYPES.has(schema.type)) {
      violations.push(
        `${path}: invalid or missing schema type "${String(schema.type)}" (allowed: object|string|number|integer|boolean|array).`,
      );
      return;
    }

    if (schema.description !== undefined && typeof schema.description !== "string") {
      violations.push(`${path}.description: must be a string when present.`);
    }

    if (schema.enum !== undefined) {
      if (schema.type !== "string") {
        violations.push(
          `${path}.enum: only supported on string schemas for cross-provider safety.`,
        );
      }
      if (
        !Array.isArray(schema.enum) ||
        schema.enum.length === 0 ||
        !schema.enum.every((entry) => typeof entry === "string" && entry.length > 0)
      ) {
        violations.push(`${path}.enum: must be a non-empty array of non-empty strings.`);
      }
    }

    if (schema.type === "array") {
      if (!isPlainObject(schema.items)) {
        violations.push(`${path}: array schema must define an object "items" schema.`);
      } else {
        validateSchemaNode(schema.items, `${path}.items`, depth + 1);
      }
    }

    if (schema.type === "object") {
      if (
        schema.additionalProperties !== undefined &&
        typeof schema.additionalProperties !== "boolean"
      ) {
        violations.push(
          `${path}.additionalProperties: must be a boolean (nested schemas are disallowed).`,
        );
      }

      const declaredProps = new Set<string>();
      if (!isPlainObject(schema.properties) || Object.keys(schema.properties).length === 0) {
        violations.push(
          `${path}.properties: object schema must declare non-empty properties for cross-provider (Gemini v1beta) compatibility.`,
        );
      } else {
        for (const [propName, propSchema] of Object.entries(schema.properties)) {
          declaredProps.add(propName);
          validateSchemaNode(propSchema, `${path}.properties.${propName}`, depth + 1);
        }
      }

      if (schema.required !== undefined) {
        if (!Array.isArray(schema.required)) {
          violations.push(`${path}.required: must be an array of strings.`);
        } else {
          const seenRequired = new Set<string>();
          for (const reqKey of schema.required) {
            if (typeof reqKey !== "string" || reqKey.trim().length === 0) {
              violations.push(`${path}.required: entries must be non-empty strings.`);
              continue;
            }
            if (seenRequired.has(reqKey)) {
              violations.push(`${path}.required: duplicate required key "${reqKey}".`);
              continue;
            }
            seenRequired.add(reqKey);
            if (!declaredProps.has(reqKey)) {
              violations.push(`${path}.required: references undeclared property "${reqKey}".`);
            }
          }
        }
      }
    }
  };

  validateSchemaNode(def.parameters, `${def.name}.parameters`, 0);
  return violations;
}
