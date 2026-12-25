import {
  containsPlaintextSecretField,
  type EncryptedSecretEnvelope,
  isEncryptedSecretEnvelope,
  isForbiddenSecretKey,
} from "../model/adapter.js";
import { isThemeId, type ThemeId } from "../theme/tokens.js";

export const MOTION_PREFERENCES = ["system", "full", "reduced"] as const;

export type MotionPreference = (typeof MOTION_PREFERENCES)[number];

export const FONT_SCALE_IDS = ["compact", "standard", "large", "xlarge"] as const;

export type FontScaleId = (typeof FONT_SCALE_IDS)[number];

export const FONT_SCALE_FACTORS: Readonly<Record<FontScaleId, number>> = {
  compact: 0.94,
  standard: 1.0,
  large: 1.1,
  xlarge: 1.22,
};

export const DEFAULT_USER_SETTINGS_ID = "default" as const;

export const USER_SETTINGS_BOUNDS = {
  maxJsonBytes: 8_192,
  maxProfileIdChars: 128,
} as const;

export const SEARCH_PROVIDER_IDS = [
  "auto",
  "provider_native",
  "tavily",
  "brave",
  "exa",
  "serper",
  "jina",
  "off",
] as const;

export type SearchProviderId = (typeof SEARCH_PROVIDER_IDS)[number];

export const DEFAULT_AGENT_MODES = ["fast", "explore"] as const;

export type DefaultAgentMode = (typeof DEFAULT_AGENT_MODES)[number];

export interface SyncedResearchSettings {
  readonly defaultSearchProvider: SearchProviderId;
  readonly defaultAgentMode?: DefaultAgentMode;
  /** E2EE secret envelopes encrypted via MasterKeyStore; key name strictly avoids forbidden secret keys. */
  readonly encryptedProviderVault?: Readonly<Record<string, EncryptedSecretEnvelope>>;
}

export const DEFAULT_SYNCED_RESEARCH_SETTINGS: Readonly<SyncedResearchSettings> = {
  defaultSearchProvider: "auto",
  defaultAgentMode: "fast",
};

export interface SyncedUserSettings {
  theme: ThemeId;
  enablePromptCache: boolean;
  defaultNewWorkspaceCardKind: CanvasNodeKind;
  motionPreference: MotionPreference;
  atlasFloatEnabled: boolean;
  defaultProfileId: string | null;
  fontScale: FontScaleId;
  research?: SyncedResearchSettings;
}

export const DEFAULT_SYNCED_USER_SETTINGS: Readonly<SyncedUserSettings> = {
  theme: "paper",
  enablePromptCache: true,
  defaultNewWorkspaceCardKind: "note",
  motionPreference: "system",
  atlasFloatEnabled: true,
  defaultProfileId: null,
  fontScale: "standard",
};

export interface ViewportState {
  x: number;
  y: number;
  zoom: number;
}

export interface Workspace {
  id: string;
  title: string;
  summary: string;
  x: number;
  y: number;
  themeToken: ThemeId;
  pinned: boolean;
  defaultCardKind: CanvasNodeKind;
  viewport: ViewportState;
  hub: boolean;
  cardCount: number;
  lastVisitedDaysAgo: number;
  streaming: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface WorkspaceLink {
  id: string;
  sourceWorkspaceId: string;
  targetWorkspaceId: string;
  label: string;
  weight: number;
  weak: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface SourceSelection {
  sourceNodeId: string;
  quote: string;
  startOffset: number;
  endOffset: number;
  anchorIndex?: number;
}

export type TimelineTaskStatus = "todo" | "doing" | "done";
export type TimelinePriority = "low" | "medium" | "high";

export interface TimelineTaskItem {
  id: string;
  title: string;
  status: TimelineTaskStatus;
  startRatio: number;
  endRatio: number;
  priority: TimelinePriority;
}

export interface TimelineTask {
  lane: string;
  startAt: number;
  endAt: number;
  status: TimelineTaskStatus;
  priority: TimelinePriority;
  nowRatio: number;
  axisLabels: readonly string[];
  items: TimelineTaskItem[];
  description?: string;
}

export type TableColumnAlign = "left" | "center" | "right";

export interface TableColumn {
  id: string;
  label: string;
  align?: TableColumnAlign;
  width?: number;
}

export interface TableRow {
  id: string;
  /** Keyed by column.id so adding/removing/reordering columns never scrambles cells. */
  cells: Record<string, string>;
}

export interface TableData {
  columns: TableColumn[];
  rows: TableRow[];
  caption?: string;
}

export const TABLE_BOUNDS = {
  maxColumns: 20,
  maxRows: 200,
  maxIdChars: 128,
  maxLabelChars: 200,
  maxCellChars: 2_000,
  maxCaptionChars: 500,
  minColumnWidth: 40,
  maxColumnWidth: 1_200,
  maxJsonBytes: 256 * 1024,
} as const;

export interface StreamUsageStats {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
}

export type KeyPointsSource = "stream" | "fallback" | "manual";

export const MAX_NODE_SOURCE_CITATIONS = 8;

export const NODE_SOURCE_CITATION_BOUNDS = {
  maxCount: MAX_NODE_SOURCE_CITATIONS,
  maxUrlChars: 512,
  maxTitleChars: 160,
  maxSiteNameChars: 64,
  maxSnippetChars: 240,
} as const;

export interface NodeSourceCitation {
  readonly url: string;
  readonly title: string;
  readonly siteName?: string;
  readonly snippet?: string;
  readonly fetchedAt?: number;
}

export const AI_META_BOUNDS = {
  maxKeyPoints: 20,
  maxKeyPointChars: 500,
  maxSources: MAX_NODE_SOURCE_CITATIONS,
} as const;

export type AiNodeStatus = "draft" | "queued" | "streaming" | "completed" | "aborted" | "error";

export interface AiNodeMeta {
  providerId: string;
  model: string;
  status: AiNodeStatus;
  timestampLabel: string;
  error?: string;
  errorCode?: string;
  retryable?: boolean;
  thinking?: string;
  completedAt?: number;
  keyPoints?: string[];
  keyPointsSource?: KeyPointsSource;
  usage?: StreamUsageStats;
  editedByUser?: boolean;
  /** Verified web research source citations persisted inside existing `nodes.ai_meta_json` (zero D1 migration). */
  sources?: readonly NodeSourceCitation[];
}

/** Persistent 4-value node kind enum retained for 100% D1/sync backward compatibility. */
export const CANVAS_NODE_KINDS = ["ai_branch", "note", "table", "timeline_task"] as const;

export type CanvasNodeKind = (typeof CANVAS_NODE_KINDS)[number];

/** v0.4 user-visible 3-kind enum (AI is a capability on `note`, not a separate card kind). */
export const USER_VISIBLE_NODE_KINDS = ["note", "table", "timeline_task"] as const;

export type UserVisibleNodeKind = (typeof USER_VISIBLE_NODE_KINDS)[number];

export function isNoteLikeKind(kind: CanvasNodeKind): kind is "note" | "ai_branch" {
  return kind === "note" || kind === "ai_branch";
}

export function normalizeVisibleNodeKind(kind: CanvasNodeKind): UserVisibleNodeKind {
  return kind === "ai_branch" ? "note" : kind;
}

export function hasAiMetadata(node: CanvasNode): boolean {
  return isNoteLikeKind(node.kind) && node.aiMeta !== undefined;
}

/**
 * Returns true strictly when a note-like node (`"note"` or legacy `"ai_branch"`) carries an actual
 * AI answer or active/attempted AI run — distinguishing it from plain handwritten notes that only
 * store manual `keyPoints` in a draft placeholder `aiMeta` (`status: "draft"`, empty `providerId`/`model`).
 *
 * Semantics:
 * - Non-note-like nodes (`table`, `timeline_task`) or missing `aiMeta` -> `false`.
 * - `status === "completed" | "streaming" | "queued"` -> `true`.
 * - `status === "aborted" | "error"` -> `true` when any AI session metadata or answer/prompt
 *   (`providerId`, `model`, `prompt`, `content`, `error`, `thinking`) is non-empty.
 * - `status === "draft"` -> `false` (including pure manual-keyPoints handwritten notes), EXCEPT
 *   legacy `kind === "ai_branch"` rows that already carry both non-empty `prompt` and `content`
 *   (e.g. v0.1 rows hydrated with `ai_meta_json: null`).
 */
export function hasAiAnswer(node: CanvasNode): boolean {
  if (!isNoteLikeKind(node.kind) || node.aiMeta === undefined) {
    return false;
  }
  const { status, providerId, model, error, thinking } = node.aiMeta;
  if (status === "completed" || status === "streaming" || status === "queued") {
    return true;
  }
  const hasPrompt = (node.prompt?.trim().length ?? 0) > 0;
  const hasContent = node.content.trim().length > 0;
  if (status === "aborted" || status === "error") {
    return (
      providerId.trim().length > 0 ||
      model.trim().length > 0 ||
      hasPrompt ||
      hasContent ||
      (error?.trim().length ?? 0) > 0 ||
      (thinking?.trim().length ?? 0) > 0
    );
  }
  return node.kind === "ai_branch" && hasPrompt && hasContent;
}

export interface CanvasNodeBase {
  id: string;
  workspaceId: string;
  kind: CanvasNodeKind;
  parentId: string | null;
  x: number;
  y: number;
  width: number;
  height: number | null;
  title: string;
  content: string;
  summary: string;
  isRoot: boolean;
  collapsed: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
  /** Preserved sidecar fields enabling lossless 4-kind round-trip conversions. */
  prompt?: string;
  sourceSelection?: SourceSelection | null;
  aiMeta?: AiNodeMeta;
  table?: TableData;
  timeline?: TimelineTask;
}

export interface AiBranchNode extends CanvasNodeBase {
  kind: "ai_branch";
  prompt: string;
  sourceSelection: SourceSelection | null;
  aiMeta: AiNodeMeta;
}

export interface NoteNode extends CanvasNodeBase {
  kind: "note";
  prompt?: string;
  sourceSelection?: SourceSelection | null;
  aiMeta?: AiNodeMeta;
}

export interface TableNode extends CanvasNodeBase {
  kind: "table";
  table: TableData;
}

export interface TimelineTaskNode extends CanvasNodeBase {
  kind: "timeline_task";
  timeline: TimelineTask;
}

export type CanvasNode = AiBranchNode | NoteNode | TableNode | TimelineTaskNode;

export type CanvasEdgeKind = "branch" | "cross_link";

export interface CanvasEdge {
  id: string;
  workspaceId: string;
  sourceNodeId: string;
  targetNodeId: string;
  kind: CanvasEdgeKind;
  label: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export const CHAT_MESSAGE_ROLES = ["user", "assistant"] as const;

export type ChatMessageRole = (typeof CHAT_MESSAGE_ROLES)[number];

export const CHAT_MESSAGE_BOUNDS = {
  maxContentBytes: 64 * 1024,
  maxOpsJsonBytes: 64 * 1024,
  maxReferencedNodeIdsJsonBytes: 16 * 1024,
  maxAppliedSummaryJsonBytes: 32 * 1024,
  maxModelChars: 256,
} as const;

export interface ChatMessage {
  id: string;
  workspaceId: string;
  role: ChatMessageRole;
  content: string;
  opsJson: string | null;
  referencedNodeIds: string[];
  appliedSummaryJson: string | null;
  model: string;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface MacroGraphNode {
  id: string;
  label: string;
  hub: boolean;
  cards: number;
  x: number;
  y: number;
  ageDays: number;
  streaming: boolean;
}

export interface MacroGraphEdge {
  id: string;
  sourceId: string;
  targetId: string;
  weight: number;
  weak: boolean;
}

export interface MacroGraphData {
  nodes: MacroGraphNode[];
  edges: MacroGraphEdge[];
}

export const DEFAULT_CARD_WIDTHS: Readonly<Record<CanvasNodeKind, number>> = {
  ai_branch: 420,
  note: 268,
  table: 480,
  timeline_task: 480,
};

export const CARD_WIDTH_BOUNDS = {
  min: 220,
  max: 640,
} as const;

export function createWorkspace(
  input: Pick<Workspace, "id" | "title"> &
    Partial<Omit<Workspace, "id" | "title" | "viewport">> & {
      viewport?: Partial<ViewportState>;
    },
): Workspace {
  if (input.id.trim().length === 0) {
    throw new RangeError("Workspace id must be non-empty.");
  }
  if (input.title.trim().length === 0) {
    throw new RangeError("Workspace title must be non-empty.");
  }

  const now = input.createdAt ?? Date.now();
  const defaultCardKind: CanvasNodeKind =
    input.defaultCardKind !== undefined && isCanvasNodeKind(input.defaultCardKind)
      ? input.defaultCardKind
      : "note";
  return {
    id: input.id,
    title: input.title,
    summary: input.summary ?? "",
    x: input.x ?? 0,
    y: input.y ?? 0,
    themeToken: input.themeToken ?? "paper",
    pinned: input.pinned ?? false,
    defaultCardKind,
    viewport: {
      x: input.viewport?.x ?? 0,
      y: input.viewport?.y ?? 0,
      zoom: input.viewport?.zoom ?? 0.78,
    },
    hub: input.hub ?? false,
    cardCount: input.cardCount ?? 1,
    lastVisitedDaysAgo: input.lastVisitedDaysAgo ?? 0,
    streaming: input.streaming ?? false,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
  };
}

export function createWorkspaceLink(
  input: Pick<WorkspaceLink, "id" | "sourceWorkspaceId" | "targetWorkspaceId"> &
    Partial<Omit<WorkspaceLink, "id" | "sourceWorkspaceId" | "targetWorkspaceId">>,
): WorkspaceLink {
  if (input.sourceWorkspaceId === input.targetWorkspaceId) {
    throw new RangeError("WorkspaceLink cannot connect a workspace to itself.");
  }
  const now = input.createdAt ?? Date.now();
  const weak = input.weak ?? false;
  return {
    id: input.id,
    sourceWorkspaceId: input.sourceWorkspaceId,
    targetWorkspaceId: input.targetWorkspaceId,
    label: input.label ?? "",
    weight: input.weight ?? (weak ? 0.3 : 1.0),
    weak,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
  };
}

export function createSourceSelection(input: SourceSelection): SourceSelection {
  if (input.sourceNodeId.trim().length === 0) {
    throw new RangeError("SourceSelection sourceNodeId must be non-empty.");
  }
  if (input.quote.trim().length === 0) {
    throw new RangeError("SourceSelection quote must be non-empty.");
  }
  if (input.startOffset < 0 || input.endOffset < input.startOffset) {
    throw new RangeError("SourceSelection offsets must satisfy 0 <= startOffset <= endOffset.");
  }
  return {
    sourceNodeId: input.sourceNodeId,
    quote: input.quote,
    startOffset: input.startOffset,
    endOffset: input.endOffset,
    ...(input.anchorIndex !== undefined ? { anchorIndex: input.anchorIndex } : {}),
  };
}

export function createAiBranchNode(
  input: Pick<AiBranchNode, "id" | "workspaceId" | "prompt"> &
    Partial<Omit<AiBranchNode, "id" | "workspaceId" | "kind" | "prompt" | "aiMeta">> & {
      aiMeta?: Partial<AiNodeMeta>;
    },
): AiBranchNode {
  const now = input.createdAt ?? Date.now();
  const sourceSelection = input.sourceSelection
    ? createSourceSelection(input.sourceSelection)
    : null;
  const parentId = input.parentId ?? sourceSelection?.sourceNodeId ?? null;

  if (sourceSelection && parentId !== sourceSelection.sourceNodeId) {
    throw new RangeError("AiBranchNode parentId must match sourceSelection.sourceNodeId.");
  }

  const content = input.content ?? "";

  return {
    id: input.id,
    workspaceId: input.workspaceId,
    kind: "ai_branch",
    parentId,
    x: input.x ?? 0,
    y: input.y ?? 0,
    width: clampCardWidth(input.width ?? DEFAULT_CARD_WIDTHS.ai_branch),
    height: input.height ?? null,
    title: input.title ?? input.prompt,
    prompt: input.prompt,
    content,
    summary: input.summary ?? deriveSummary(content.trim().length > 0 ? content : input.prompt),
    sourceSelection,
    aiMeta: {
      providerId: input.aiMeta?.providerId ?? "mock-local",
      model: input.aiMeta?.model ?? "claude-sonnet",
      status: input.aiMeta?.status ?? "completed",
      timestampLabel: input.aiMeta?.timestampLabel ?? "刚刚",
      ...(input.aiMeta?.error !== undefined ? { error: input.aiMeta.error } : {}),
      ...(input.aiMeta?.errorCode !== undefined ? { errorCode: input.aiMeta.errorCode } : {}),
      ...(input.aiMeta?.retryable !== undefined ? { retryable: input.aiMeta.retryable } : {}),
      ...(input.aiMeta?.thinking !== undefined ? { thinking: input.aiMeta.thinking } : {}),
      ...(input.aiMeta?.completedAt !== undefined ? { completedAt: input.aiMeta.completedAt } : {}),
      ...(input.aiMeta?.keyPoints !== undefined ? { keyPoints: [...input.aiMeta.keyPoints] } : {}),
      ...(input.aiMeta?.keyPointsSource !== undefined
        ? { keyPointsSource: input.aiMeta.keyPointsSource }
        : {}),
      ...(input.aiMeta?.usage !== undefined ? { usage: { ...input.aiMeta.usage } } : {}),
      ...(input.aiMeta?.editedByUser !== undefined
        ? { editedByUser: input.aiMeta.editedByUser }
        : {}),
      ...(input.aiMeta?.sources !== undefined
        ? { sources: sanitizeNodeSourceCitations(input.aiMeta.sources) }
        : {}),
    },
    isRoot: input.isRoot ?? false,
    collapsed: input.collapsed ?? false,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
    ...(input.table !== undefined ? { table: input.table } : {}),
    ...(input.timeline !== undefined ? { timeline: input.timeline } : {}),
  };
}

function cloneSanitizedAiMeta(aiMeta: AiNodeMeta): AiNodeMeta {
  return {
    ...aiMeta,
    ...(aiMeta.keyPoints !== undefined ? { keyPoints: [...aiMeta.keyPoints] } : {}),
    ...(aiMeta.usage !== undefined ? { usage: { ...aiMeta.usage } } : {}),
    ...(aiMeta.sources !== undefined
      ? { sources: sanitizeNodeSourceCitations(aiMeta.sources) }
      : {}),
  };
}

export function createNoteNode(
  input: Pick<NoteNode, "id" | "workspaceId"> &
    Partial<Omit<NoteNode, "id" | "workspaceId" | "kind">>,
): NoteNode {
  const now = input.createdAt ?? Date.now();
  const title = input.title ?? "自由笔记";
  const content = input.content ?? "";
  const sourceSelection =
    input.sourceSelection !== undefined && input.sourceSelection !== null
      ? createSourceSelection(input.sourceSelection)
      : input.sourceSelection;
  const parentId =
    input.parentId ??
    (sourceSelection !== undefined && sourceSelection !== null
      ? sourceSelection.sourceNodeId
      : null);

  if (
    sourceSelection !== undefined &&
    sourceSelection !== null &&
    parentId !== sourceSelection.sourceNodeId
  ) {
    throw new RangeError("NoteNode parentId must match sourceSelection.sourceNodeId.");
  }

  const aiMeta: AiNodeMeta | undefined =
    input.aiMeta !== undefined ? cloneSanitizedAiMeta(input.aiMeta) : undefined;

  return {
    id: input.id,
    workspaceId: input.workspaceId,
    kind: "note",
    parentId,
    x: input.x ?? 0,
    y: input.y ?? 0,
    width: clampCardWidth(input.width ?? DEFAULT_CARD_WIDTHS.note),
    height: input.height ?? null,
    title,
    content,
    summary: input.summary ?? deriveSummary(content || title),
    isRoot: input.isRoot ?? false,
    collapsed: input.collapsed ?? false,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
    ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
    ...(sourceSelection !== undefined ? { sourceSelection } : {}),
    ...(aiMeta !== undefined ? { aiMeta } : {}),
    ...(input.table !== undefined ? { table: input.table } : {}),
    ...(input.timeline !== undefined ? { timeline: input.timeline } : {}),
  };
}

export function summarizeTableData(table: Pick<TableData, "columns" | "rows">): string {
  return `${table.columns.length} 列 × ${table.rows.length} 行`;
}

export function createTableData(input?: Partial<TableData>): TableData {
  const columns: TableColumn[] =
    input?.columns && input.columns.length > 0
      ? input.columns.map((col) => ({
          id: col.id,
          label: col.label,
          ...(col.align !== undefined ? { align: col.align } : {}),
          ...(col.width !== undefined ? { width: col.width } : {}),
        }))
      : [
          { id: "col-1", label: "列 1" },
          { id: "col-2", label: "列 2" },
        ];
  const rows: TableRow[] =
    input?.rows !== undefined
      ? input.rows.map((row) => ({
          id: row.id,
          cells: { ...row.cells },
        }))
      : [
          {
            id: "row-1",
            cells: Object.fromEntries(columns.map((col) => [col.id, ""])),
          },
        ];

  const candidate: TableData = {
    columns,
    rows,
    ...(input?.caption !== undefined ? { caption: input.caption } : {}),
  };
  if (!isTableData(candidate)) {
    throw new RangeError("TableData violates schema or bounds constraints.");
  }
  return candidate;
}

export function createTableNode(
  input: Pick<TableNode, "id" | "workspaceId"> &
    Partial<Omit<TableNode, "id" | "workspaceId" | "kind" | "table">> & {
      table?: Partial<TableData>;
    },
): TableNode {
  const now = input.createdAt ?? Date.now();
  const title = input.title ?? "表格";
  const table = createTableData(input.table);
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    kind: "table",
    parentId: input.parentId ?? null,
    x: input.x ?? 0,
    y: input.y ?? 0,
    width: clampCardWidth(input.width ?? DEFAULT_CARD_WIDTHS.table),
    height: input.height ?? null,
    title,
    content: input.content ?? "",
    summary: input.summary ?? summarizeTableData(table),
    table,
    isRoot: input.isRoot ?? false,
    collapsed: input.collapsed ?? false,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
    ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
    ...(input.sourceSelection !== undefined ? { sourceSelection: input.sourceSelection } : {}),
    ...(input.aiMeta !== undefined ? { aiMeta: cloneSanitizedAiMeta(input.aiMeta) } : {}),
    ...(input.timeline !== undefined ? { timeline: input.timeline } : {}),
  };
}

export function createTimelineTaskItem(
  input: Pick<TimelineTaskItem, "id" | "title"> & Partial<Omit<TimelineTaskItem, "id" | "title">>,
): TimelineTaskItem {
  const rawStart =
    input.startRatio !== undefined && Number.isFinite(input.startRatio) ? input.startRatio : 0;
  const startRatio = Math.max(0, Math.min(0.95, rawStart));
  const rawEnd =
    input.endRatio !== undefined && Number.isFinite(input.endRatio)
      ? input.endRatio
      : startRatio + 0.25;
  const endRatio = Math.min(1, Math.max(startRatio + 0.05, rawEnd));
  return {
    id: input.id,
    title: input.title,
    status: input.status ?? "todo",
    startRatio,
    endRatio,
    priority: input.priority ?? "medium",
  };
}

export function summarizeTimelineTasks(items: readonly TimelineTaskItem[]): string {
  const doingCount = items.filter((item) => item.status === "doing").length;
  const doneCount = items.filter((item) => item.status === "done").length;
  if (doingCount > 0) {
    return `${items.length} 项任务 · ${doingCount} 进行中`;
  }
  if (doneCount === items.length && items.length > 0) {
    return `${items.length} 项任务 · 全部完成`;
  }
  return `${items.length} 项任务 · ${doneCount} 已完成`;
}

export function cycleTimelineTaskStatus(status: TimelineTaskStatus): TimelineTaskStatus {
  switch (status) {
    case "todo":
      return "doing";
    case "doing":
      return "done";
    case "done":
      return "todo";
  }
}

export function createTimelineTaskNode(
  input: Pick<TimelineTaskNode, "id" | "workspaceId" | "title"> &
    Partial<Omit<TimelineTaskNode, "id" | "workspaceId" | "kind" | "title" | "timeline">> & {
      timeline?: Partial<TimelineTask>;
    },
): TimelineTaskNode {
  const now = input.createdAt ?? Date.now();
  const items = input.timeline?.items ?? [];
  const lane = input.timeline?.lane ?? input.title;
  const derivedStatus: TimelineTaskStatus = items.some((item) => item.status === "doing")
    ? "doing"
    : items.length > 0 && items.every((item) => item.status === "done")
      ? "done"
      : "todo";

  const timeline: TimelineTask = {
    lane,
    startAt: input.timeline?.startAt ?? now,
    endAt: input.timeline?.endAt ?? now + 7 * 24 * 60 * 60 * 1000,
    status: input.timeline?.status ?? derivedStatus,
    priority: input.timeline?.priority ?? "medium",
    nowRatio: input.timeline?.nowRatio ?? 0.43,
    axisLabels: input.timeline?.axisLabels ?? ["一", "二", "三", "四", "五", "六", "日"],
    items: [...items],
    ...(input.timeline?.description !== undefined
      ? { description: input.timeline.description }
      : {}),
  };

  return {
    id: input.id,
    workspaceId: input.workspaceId,
    kind: "timeline_task",
    parentId: input.parentId ?? null,
    x: input.x ?? 0,
    y: input.y ?? 0,
    width: clampCardWidth(input.width ?? DEFAULT_CARD_WIDTHS.timeline_task),
    height: input.height ?? null,
    title: input.title,
    content: input.content ?? "",
    summary: input.summary ?? summarizeTimelineTasks(timeline.items),
    timeline,
    isRoot: input.isRoot ?? false,
    collapsed: input.collapsed ?? false,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
    ...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
    ...(input.sourceSelection !== undefined ? { sourceSelection: input.sourceSelection } : {}),
    ...(input.aiMeta !== undefined ? { aiMeta: cloneSanitizedAiMeta(input.aiMeta) } : {}),
    ...(input.table !== undefined ? { table: input.table } : {}),
  };
}

export function createCanvasEdge(
  input: Pick<CanvasEdge, "id" | "workspaceId" | "sourceNodeId" | "targetNodeId" | "kind"> &
    Partial<Omit<CanvasEdge, "id" | "workspaceId" | "sourceNodeId" | "targetNodeId" | "kind">>,
): CanvasEdge {
  if (input.sourceNodeId === input.targetNodeId) {
    throw new RangeError("CanvasEdge cannot connect a node to itself.");
  }
  const now = input.createdAt ?? Date.now();
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    sourceNodeId: input.sourceNodeId,
    targetNodeId: input.targetNodeId,
    kind: input.kind,
    label: input.label ?? "",
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
  };
}

export function createChatMessage(
  input: Pick<ChatMessage, "id" | "workspaceId" | "role"> &
    Partial<Omit<ChatMessage, "id" | "workspaceId" | "role">>,
): ChatMessage {
  if (input.id.trim().length === 0) {
    throw new RangeError("ChatMessage id must be non-empty.");
  }
  if (input.workspaceId.trim().length === 0) {
    throw new RangeError("ChatMessage workspaceId must be non-empty.");
  }
  if (!isChatMessageRole(input.role)) {
    throw new RangeError("ChatMessage role must be 'user' or 'assistant'.");
  }
  const now = input.createdAt ?? Date.now();
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    role: input.role,
    content: input.content ?? "",
    opsJson: input.opsJson ?? null,
    referencedNodeIds: input.referencedNodeIds ? [...input.referencedNodeIds] : [],
    appliedSummaryJson: input.appliedSummaryJson ?? null,
    model: input.model ?? "",
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
  };
}

export function clampCardWidth(width: number): number {
  return Math.max(CARD_WIDTH_BOUNDS.min, Math.min(CARD_WIDTH_BOUNDS.max, width));
}

export function deriveSummary(text: string, maxChars = 24): string {
  const compact = text.replace(/\s+/g, " ").trim();
  if (compact.length <= maxChars) {
    return compact;
  }
  return `${compact.slice(0, maxChars - 1)}…`;
}

const VALID_CANVAS_NODE_KINDS: ReadonlySet<string> = new Set<CanvasNodeKind>(CANVAS_NODE_KINDS);

const VALID_AI_NODE_STATUSES: ReadonlySet<string> = new Set<AiNodeStatus>([
  "draft",
  "queued",
  "streaming",
  "completed",
  "aborted",
  "error",
]);

const VALID_KEY_POINTS_SOURCES: ReadonlySet<string> = new Set<KeyPointsSource>([
  "stream",
  "fallback",
  "manual",
]);

const VALID_TABLE_ALIGNS: ReadonlySet<string> = new Set<TableColumnAlign>([
  "left",
  "center",
  "right",
]);

const VALID_TIMELINE_STATUSES: ReadonlySet<string> = new Set<TimelineTaskStatus>([
  "todo",
  "doing",
  "done",
]);

const VALID_TIMELINE_PRIORITIES: ReadonlySet<string> = new Set<TimelinePriority>([
  "low",
  "medium",
  "high",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isCanvasNodeKind(value: unknown): value is CanvasNodeKind {
  return typeof value === "string" && VALID_CANVAS_NODE_KINDS.has(value);
}

export function isKeyPointsSource(value: unknown): value is KeyPointsSource {
  return typeof value === "string" && VALID_KEY_POINTS_SOURCES.has(value);
}

export function isStreamUsageStats(value: unknown): value is StreamUsageStats {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    (value.inputTokens === undefined || isNonNegativeFinite(value.inputTokens)) &&
    (value.outputTokens === undefined || isNonNegativeFinite(value.outputTokens)) &&
    (value.cacheReadInputTokens === undefined || isNonNegativeFinite(value.cacheReadInputTokens)) &&
    (value.cacheCreationInputTokens === undefined ||
      isNonNegativeFinite(value.cacheCreationInputTokens))
  );
}

function sanitizeCitationText(value: unknown, maxChars: number): string {
  if (typeof value !== "string") {
    return "";
  }
  let cleaned = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      cleaned += " ";
    } else {
      cleaned += value[i];
    }
  }
  const compact = cleaned.replace(/\s+/g, " ").trim();
  if (compact.length <= maxChars) {
    return compact;
  }
  // Avoid splitting a UTF-16 surrogate pair at the boundary.
  let end = maxChars;
  if (end > 0) {
    const lastCode = compact.charCodeAt(end - 1);
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      end -= 1;
    }
  }
  return compact.slice(0, end).trimEnd();
}

const ALLOWED_NODE_SOURCE_CITATION_KEYS: ReadonlySet<string> = new Set([
  "url",
  "title",
  "siteName",
  "snippet",
  "fetchedAt",
]);

function parseAllowedCitationUrl(rawUrl: unknown): { href: string; hostname: string } | null {
  if (typeof rawUrl !== "string") {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > NODE_SOURCE_CITATION_BOUNDS.maxUrlChars ||
    hasControlCharacters(trimmed)
  ) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return null;
  }
  if (parsed.hostname.trim().length === 0) {
    return null;
  }
  if (parsed.href.length > NODE_SOURCE_CITATION_BOUNDS.maxUrlChars) {
    return null;
  }
  return { href: parsed.href, hostname: parsed.hostname };
}

export function isNodeSourceCitation(value: unknown): value is NodeSourceCitation {
  if (!isPlainRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key) || !ALLOWED_NODE_SOURCE_CITATION_KEYS.has(key)) {
      return false;
    }
  }
  const parsedUrl = parseAllowedCitationUrl(value.url);
  if (parsedUrl === null) {
    return false;
  }
  if (
    typeof value.title !== "string" ||
    value.title.trim().length === 0 ||
    value.title.length > NODE_SOURCE_CITATION_BOUNDS.maxTitleChars ||
    hasControlCharacters(value.title)
  ) {
    return false;
  }
  if (
    value.siteName !== undefined &&
    (typeof value.siteName !== "string" ||
      value.siteName.length > NODE_SOURCE_CITATION_BOUNDS.maxSiteNameChars ||
      hasControlCharacters(value.siteName))
  ) {
    return false;
  }
  if (
    value.snippet !== undefined &&
    (typeof value.snippet !== "string" ||
      value.snippet.length > NODE_SOURCE_CITATION_BOUNDS.maxSnippetChars ||
      hasControlCharacters(value.snippet))
  ) {
    return false;
  }
  if (value.fetchedAt !== undefined && !isNonNegativeFinite(value.fetchedAt)) {
    return false;
  }
  return true;
}

/**
 * Sanitizes and normalizes an untrusted list of web research citations:
 * - Strictly allows only `http://` and `https://` URLs (`<= 512` chars, no control characters)
 * - Rejects `javascript:`, `data:`, `file:`, empty, or malformed URLs
 * - Truncates overlong `title` (`<= 160`), `siteName` (`<= 64`), and `snippet` (`<= 240`)
 * - Deduplicates by normalized URL and caps total count at `MAX_NODE_SOURCE_CITATIONS` (8)
 */
export function sanitizeNodeSourceCitations(raw: unknown): NodeSourceCitation[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: NodeSourceCitation[] = [];
  const seenUrls = new Set<string>();

  for (const item of raw) {
    if (result.length >= MAX_NODE_SOURCE_CITATIONS) {
      break;
    }
    if (!isPlainRecord(item)) {
      continue;
    }
    const parsedUrl = parseAllowedCitationUrl(item.url);
    if (parsedUrl === null || seenUrls.has(parsedUrl.href)) {
      continue;
    }
    seenUrls.add(parsedUrl.href);

    const cleanSiteName = sanitizeCitationText(
      item.siteName,
      NODE_SOURCE_CITATION_BOUNDS.maxSiteNameChars,
    );
    const cleanTitle =
      sanitizeCitationText(item.title, NODE_SOURCE_CITATION_BOUNDS.maxTitleChars) ||
      cleanSiteName ||
      sanitizeCitationText(parsedUrl.hostname, NODE_SOURCE_CITATION_BOUNDS.maxTitleChars);
    if (cleanTitle.length === 0) {
      continue;
    }
    const cleanSnippet = sanitizeCitationText(
      item.snippet,
      NODE_SOURCE_CITATION_BOUNDS.maxSnippetChars,
    );
    const validFetchedAt = isNonNegativeFinite(item.fetchedAt) ? item.fetchedAt : undefined;

    result.push({
      url: parsedUrl.href,
      title: cleanTitle,
      ...(cleanSiteName.length > 0 ? { siteName: cleanSiteName } : {}),
      ...(cleanSnippet.length > 0 ? { snippet: cleanSnippet } : {}),
      ...(validFetchedAt !== undefined ? { fetchedAt: validFetchedAt } : {}),
    });
  }

  return result;
}

export function isAiNodeMeta(value: unknown): value is AiNodeMeta {
  if (!isPlainRecord(value)) {
    return false;
  }
  const keyPointsValid =
    value.keyPoints === undefined ||
    (Array.isArray(value.keyPoints) &&
      value.keyPoints.length <= AI_META_BOUNDS.maxKeyPoints &&
      value.keyPoints.every(
        (point) => typeof point === "string" && point.length <= AI_META_BOUNDS.maxKeyPointChars,
      ));
  const sourcesValid =
    value.sources === undefined ||
    (Array.isArray(value.sources) &&
      value.sources.length <= MAX_NODE_SOURCE_CITATIONS &&
      value.sources.every((source) => isNodeSourceCitation(source)));
  return (
    typeof value.providerId === "string" &&
    typeof value.model === "string" &&
    typeof value.status === "string" &&
    VALID_AI_NODE_STATUSES.has(value.status) &&
    typeof value.timestampLabel === "string" &&
    (value.error === undefined || typeof value.error === "string") &&
    (value.errorCode === undefined || typeof value.errorCode === "string") &&
    (value.retryable === undefined || typeof value.retryable === "boolean") &&
    (value.thinking === undefined || typeof value.thinking === "string") &&
    (value.completedAt === undefined || isFiniteNumber(value.completedAt)) &&
    keyPointsValid &&
    (value.keyPointsSource === undefined || isKeyPointsSource(value.keyPointsSource)) &&
    (value.usage === undefined || isStreamUsageStats(value.usage)) &&
    (value.editedByUser === undefined || typeof value.editedByUser === "boolean") &&
    sourcesValid
  );
}

const FORBIDDEN_TABLE_COLUMN_IDS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function isSafeTableColumnId(id: string): boolean {
  return (
    id.trim().length > 0 &&
    id.length <= TABLE_BOUNDS.maxIdChars &&
    !FORBIDDEN_TABLE_COLUMN_IDS.has(id) &&
    !(id in Object.prototype)
  );
}

export function isTableColumn(value: unknown): value is TableColumn {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.id === "string" &&
    isSafeTableColumnId(value.id) &&
    typeof value.label === "string" &&
    value.label.length <= TABLE_BOUNDS.maxLabelChars &&
    (value.align === undefined ||
      (typeof value.align === "string" && VALID_TABLE_ALIGNS.has(value.align))) &&
    (value.width === undefined ||
      (isFiniteNumber(value.width) &&
        value.width >= TABLE_BOUNDS.minColumnWidth &&
        value.width <= TABLE_BOUNDS.maxColumnWidth))
  );
}

export function isTableRow(value: unknown): value is TableRow {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (!isNonEmptyString(value.id) || value.id.length > TABLE_BOUNDS.maxIdChars) {
    return false;
  }
  if (!isPlainRecord(value.cells)) {
    return false;
  }
  const entries = Object.entries(value.cells);
  if (entries.length > TABLE_BOUNDS.maxColumns) {
    return false;
  }
  for (const [colId, cellValue] of entries) {
    if (
      !isSafeTableColumnId(colId) ||
      typeof cellValue !== "string" ||
      cellValue.length > TABLE_BOUNDS.maxCellChars
    ) {
      return false;
    }
  }
  return true;
}

export function isTableData(value: unknown): value is TableData {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (!Array.isArray(value.columns) || !Array.isArray(value.rows)) {
    return false;
  }
  if (value.columns.length > TABLE_BOUNDS.maxColumns || value.rows.length > TABLE_BOUNDS.maxRows) {
    return false;
  }
  if (
    value.caption !== undefined &&
    (typeof value.caption !== "string" || value.caption.length > TABLE_BOUNDS.maxCaptionChars)
  ) {
    return false;
  }

  const columnIds = new Set<string>();
  for (const col of value.columns) {
    if (!isTableColumn(col) || columnIds.has(col.id)) {
      return false;
    }
    columnIds.add(col.id);
  }

  const rowIds = new Set<string>();
  for (const row of value.rows) {
    if (!isTableRow(row) || rowIds.has(row.id)) {
      return false;
    }
    for (const colId of Object.keys(row.cells)) {
      if (!columnIds.has(colId)) {
        return false;
      }
    }
    rowIds.add(row.id);
  }
  return true;
}

function isTimelineTaskItem(value: unknown): value is TimelineTaskItem {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value.id) &&
    typeof value.title === "string" &&
    typeof value.status === "string" &&
    VALID_TIMELINE_STATUSES.has(value.status) &&
    typeof value.priority === "string" &&
    VALID_TIMELINE_PRIORITIES.has(value.priority) &&
    isFiniteNumber(value.startRatio) &&
    isFiniteNumber(value.endRatio) &&
    value.startRatio >= 0 &&
    value.startRatio <= 0.95 &&
    value.endRatio >= value.startRatio &&
    value.endRatio <= 1
  );
}

function isTimelineTask(value: unknown): value is TimelineTask {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.lane === "string" &&
    isFiniteNumber(value.startAt) &&
    isFiniteNumber(value.endAt) &&
    typeof value.status === "string" &&
    VALID_TIMELINE_STATUSES.has(value.status) &&
    typeof value.priority === "string" &&
    VALID_TIMELINE_PRIORITIES.has(value.priority) &&
    isFiniteNumber(value.nowRatio) &&
    Array.isArray(value.axisLabels) &&
    value.axisLabels.every((label) => typeof label === "string") &&
    Array.isArray(value.items) &&
    value.items.every((item) => isTimelineTaskItem(item)) &&
    (value.description === undefined || typeof value.description === "string")
  );
}

export function isSourceSelection(value: unknown): value is SourceSelection {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value.sourceNodeId) &&
    isNonEmptyString(value.quote) &&
    isFiniteNumber(value.startOffset) &&
    isFiniteNumber(value.endOffset) &&
    value.startOffset >= 0 &&
    value.endOffset >= value.startOffset &&
    (value.anchorIndex === undefined ||
      (isFiniteNumber(value.anchorIndex) && value.anchorIndex >= 0))
  );
}

export function isCanvasNode(value: unknown): value is CanvasNode {
  if (!isPlainRecord(value)) {
    return false;
  }
  const baseValid =
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.workspaceId) &&
    (value.parentId === null || isNonEmptyString(value.parentId)) &&
    isFiniteNumber(value.x) &&
    isFiniteNumber(value.y) &&
    isFiniteNumber(value.width) &&
    value.width > 0 &&
    (value.height === null || (isFiniteNumber(value.height) && value.height >= 0)) &&
    typeof value.title === "string" &&
    typeof value.content === "string" &&
    typeof value.summary === "string" &&
    typeof value.isRoot === "boolean" &&
    typeof value.collapsed === "boolean" &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    (value.deletedAt === null || isFiniteNumber(value.deletedAt));

  if (!baseValid) {
    return false;
  }

  // Validate optional sidecar fields whenever present so lossless round-trip nodes stay well-formed.
  const optionalSidecarsValid =
    (value.prompt === undefined || typeof value.prompt === "string") &&
    (value.sourceSelection === undefined ||
      value.sourceSelection === null ||
      (isSourceSelection(value.sourceSelection) &&
        value.sourceSelection.sourceNodeId === value.parentId)) &&
    (value.aiMeta === undefined || isAiNodeMeta(value.aiMeta)) &&
    (value.table === undefined || isTableData(value.table)) &&
    (value.timeline === undefined || isTimelineTask(value.timeline));

  if (!optionalSidecarsValid) {
    return false;
  }

  if (value.kind === "ai_branch") {
    const selectionValid =
      value.sourceSelection === null ||
      (isSourceSelection(value.sourceSelection) &&
        value.sourceSelection.sourceNodeId === value.parentId);
    return typeof value.prompt === "string" && isAiNodeMeta(value.aiMeta) && selectionValid;
  }
  if (value.kind === "note") {
    return true;
  }
  if (value.kind === "table") {
    return isTableData(value.table);
  }
  if (value.kind === "timeline_task") {
    return isTimelineTask(value.timeline);
  }
  return false;
}

const VALID_MOTION_PREFERENCES: ReadonlySet<string> = new Set<MotionPreference>(MOTION_PREFERENCES);
const VALID_FONT_SCALE_IDS: ReadonlySet<string> = new Set<FontScaleId>(FONT_SCALE_IDS);
const VALID_SEARCH_PROVIDER_IDS: ReadonlySet<string> = new Set<SearchProviderId>(
  SEARCH_PROVIDER_IDS,
);
const VALID_DEFAULT_AGENT_MODES: ReadonlySet<string> = new Set<DefaultAgentMode>(
  DEFAULT_AGENT_MODES,
);

const ALLOWED_RESEARCH_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  "defaultSearchProvider",
  "defaultAgentMode",
  "encryptedProviderVault",
]);
const MAX_RESEARCH_VAULT_ENTRIES = 16;
const MAX_RESEARCH_VAULT_KEY_CHARS = 64;

const REQUIRED_USER_SETTINGS_KEYS = [
  "theme",
  "enablePromptCache",
  "defaultNewWorkspaceCardKind",
  "motionPreference",
  "atlasFloatEnabled",
  "defaultProfileId",
] as const;

const ALLOWED_USER_SETTINGS_KEYS: ReadonlySet<string> = new Set([
  ...REQUIRED_USER_SETTINGS_KEYS,
  "fontScale",
  "research",
]);

const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const SECRET_LIKE_VALUE_PATTERN =
  /^(?:sk-|sk_live_|sk_test_|sk-ant-|sk-or-|AIza[0-9A-Za-z_-]{16,}|Bearer\s+\S)/i;

const userSettingsUtf8Encoder = new TextEncoder();

export function isMotionPreference(value: unknown): value is MotionPreference {
  return typeof value === "string" && VALID_MOTION_PREFERENCES.has(value);
}

export function isFontScaleId(value: unknown): value is FontScaleId {
  return typeof value === "string" && VALID_FONT_SCALE_IDS.has(value);
}

export function isSearchProviderId(value: unknown): value is SearchProviderId {
  return typeof value === "string" && VALID_SEARCH_PROVIDER_IDS.has(value);
}

export function isDefaultAgentMode(value: unknown): value is DefaultAgentMode {
  return typeof value === "string" && VALID_DEFAULT_AGENT_MODES.has(value);
}

function isSafeVaultProviderKey(key: string): boolean {
  const trimmed = key.trim();
  return (
    trimmed.length > 0 &&
    trimmed === key &&
    key.length <= MAX_RESEARCH_VAULT_KEY_CHARS &&
    !hasControlCharacters(key) &&
    !FORBIDDEN_PROTOTYPE_KEYS.has(key) &&
    !isForbiddenSecretKey(key)
  );
}

export function isSyncedResearchSettings(value: unknown): value is SyncedResearchSettings {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (containsPlaintextSecretField(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key) || !ALLOWED_RESEARCH_SETTINGS_KEYS.has(key)) {
      return false;
    }
  }
  if (!isSearchProviderId(value.defaultSearchProvider)) {
    return false;
  }
  if (
    Object.hasOwn(value, "defaultAgentMode") &&
    value.defaultAgentMode !== undefined &&
    !isDefaultAgentMode(value.defaultAgentMode)
  ) {
    return false;
  }
  if (
    Object.hasOwn(value, "encryptedProviderVault") &&
    value.encryptedProviderVault !== undefined
  ) {
    if (!isPlainRecord(value.encryptedProviderVault)) {
      return false;
    }
    const entries = Object.entries(value.encryptedProviderVault);
    if (entries.length > MAX_RESEARCH_VAULT_ENTRIES) {
      return false;
    }
    for (const [providerKey, envelope] of entries) {
      if (
        !isSafeVaultProviderKey(providerKey) ||
        !isEncryptedSecretEnvelope(envelope) ||
        envelope.v !== 2
      ) {
        return false;
      }
    }
  }
  return true;
}

export function normalizeSyncedResearchSettings(value: unknown): SyncedResearchSettings {
  if (!isPlainRecord(value)) {
    return { ...DEFAULT_SYNCED_RESEARCH_SETTINGS };
  }
  const defaultSearchProvider: SearchProviderId = isSearchProviderId(value.defaultSearchProvider)
    ? value.defaultSearchProvider
    : DEFAULT_SYNCED_RESEARCH_SETTINGS.defaultSearchProvider;
  const defaultAgentMode: DefaultAgentMode = isDefaultAgentMode(value.defaultAgentMode)
    ? value.defaultAgentMode
    : (DEFAULT_SYNCED_RESEARCH_SETTINGS.defaultAgentMode ?? "fast");

  let normalizedVault: Record<string, EncryptedSecretEnvelope> | undefined;
  if (isPlainRecord(value.encryptedProviderVault)) {
    const entries = Object.entries(value.encryptedProviderVault);
    const cleanVault: Record<string, EncryptedSecretEnvelope> = {};
    let count = 0;
    for (const [providerKey, envelope] of entries) {
      if (count >= MAX_RESEARCH_VAULT_ENTRIES) {
        break;
      }
      if (
        !isSafeVaultProviderKey(providerKey) ||
        !isEncryptedSecretEnvelope(envelope) ||
        envelope.v !== 2
      ) {
        continue;
      }
      cleanVault[providerKey] = {
        v: envelope.v,
        salt: envelope.salt,
        iv: envelope.iv,
        ct: envelope.ct,
      };
      count += 1;
    }
    if (count > 0) {
      normalizedVault = cleanVault;
    }
  }

  return {
    defaultSearchProvider,
    defaultAgentMode,
    ...(normalizedVault !== undefined ? { encryptedProviderVault: normalizedVault } : {}),
  };
}

export function normalizeSyncedUserSettings(value: unknown): SyncedUserSettings {
  if (!isPlainRecord(value)) {
    return { ...DEFAULT_SYNCED_USER_SETTINGS };
  }
  const normalized: SyncedUserSettings = {
    theme: isThemeId(value.theme) ? value.theme : DEFAULT_SYNCED_USER_SETTINGS.theme,
    enablePromptCache:
      typeof value.enablePromptCache === "boolean"
        ? value.enablePromptCache
        : DEFAULT_SYNCED_USER_SETTINGS.enablePromptCache,
    defaultNewWorkspaceCardKind: isCanvasNodeKind(value.defaultNewWorkspaceCardKind)
      ? value.defaultNewWorkspaceCardKind
      : DEFAULT_SYNCED_USER_SETTINGS.defaultNewWorkspaceCardKind,
    motionPreference: isMotionPreference(value.motionPreference)
      ? value.motionPreference
      : DEFAULT_SYNCED_USER_SETTINGS.motionPreference,
    atlasFloatEnabled:
      typeof value.atlasFloatEnabled === "boolean"
        ? value.atlasFloatEnabled
        : DEFAULT_SYNCED_USER_SETTINGS.atlasFloatEnabled,
    defaultProfileId: isSafeProfileIdOrNull(value.defaultProfileId)
      ? value.defaultProfileId
      : DEFAULT_SYNCED_USER_SETTINGS.defaultProfileId,
    fontScale: isFontScaleId(value.fontScale)
      ? value.fontScale
      : DEFAULT_SYNCED_USER_SETTINGS.fontScale,
  };
  if (Object.hasOwn(value, "research") && value.research !== undefined) {
    normalized.research = normalizeSyncedResearchSettings(value.research);
  }
  return normalized;
}

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function isSafeProfileIdOrNull(value: unknown): value is string | null {
  if (value === null) {
    return true;
  }
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > USER_SETTINGS_BOUNDS.maxProfileIdChars) {
    return false;
  }
  // Reject control characters or whitespace-only/padded IDs and secret-like strings.
  if (trimmed !== value || hasControlCharacters(value)) {
    return false;
  }
  if (SECRET_LIKE_VALUE_PATTERN.test(value)) {
    return false;
  }
  return true;
}

/**
 * Strictly validates a `SyncedUserSettings` object:
 * - Plain object with NO prototype-pollution keys (`__proto__`, `constructor`, `prototype`)
 * - Fail-closed plaintext secret rejection (`containsPlaintextSecretField` + secret-like value check)
 * - Strict 7-field whitelist (`fontScale` optional for backward compatibility with legacy 6-field rows;
 *   strictly validated when present)
 */
export function isValidSyncedUserSettings(value: unknown): value is SyncedUserSettings {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (containsPlaintextSecretField(value)) {
    return false;
  }
  const ownKeys = Object.keys(value);
  for (const key of ownKeys) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key) || !ALLOWED_USER_SETTINGS_KEYS.has(key)) {
      return false;
    }
  }
  for (const reqKey of REQUIRED_USER_SETTINGS_KEYS) {
    if (!Object.hasOwn(value, reqKey)) {
      return false;
    }
  }
  if (Object.hasOwn(value, "fontScale") && !isFontScaleId(value.fontScale)) {
    return false;
  }
  if (
    Object.hasOwn(value, "research") &&
    value.research !== undefined &&
    !isSyncedResearchSettings(value.research)
  ) {
    return false;
  }
  return (
    isThemeId(value.theme) &&
    typeof value.enablePromptCache === "boolean" &&
    isCanvasNodeKind(value.defaultNewWorkspaceCardKind) &&
    isMotionPreference(value.motionPreference) &&
    typeof value.atlasFloatEnabled === "boolean" &&
    isSafeProfileIdOrNull(value.defaultProfileId)
  );
}

/**
 * Parses and strictly validates a serialized `user_settings.settings_json` payload.
 * Enforces pre-parse 8192-byte UTF-8 cap, prototype-pollution rejection, plaintext secret rejection,
 * and strict field whitelist. Returns a fresh clean `SyncedUserSettings` object or `null`.
 */
export function parseSyncedUserSettingsJson(rawJson: unknown): SyncedUserSettings | null {
  if (typeof rawJson !== "string") {
    return null;
  }
  if (
    rawJson.length > USER_SETTINGS_BOUNDS.maxJsonBytes ||
    userSettingsUtf8Encoder.encode(rawJson).byteLength > USER_SETTINGS_BOUNDS.maxJsonBytes
  ) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!isValidSyncedUserSettings(parsed)) {
    return null;
  }
  const rawFontScale: unknown = parsed.fontScale;
  const result: SyncedUserSettings = {
    theme: parsed.theme,
    enablePromptCache: parsed.enablePromptCache,
    defaultNewWorkspaceCardKind: parsed.defaultNewWorkspaceCardKind,
    motionPreference: parsed.motionPreference,
    atlasFloatEnabled: parsed.atlasFloatEnabled,
    defaultProfileId: parsed.defaultProfileId,
    fontScale: isFontScaleId(rawFontScale) ? rawFontScale : DEFAULT_SYNCED_USER_SETTINGS.fontScale,
  };
  if (parsed.research !== undefined) {
    result.research = normalizeSyncedResearchSettings(parsed.research);
  }
  return result;
}

export function isCanvasEdge(value: unknown): value is CanvasEdge {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.workspaceId) &&
    isNonEmptyString(value.sourceNodeId) &&
    isNonEmptyString(value.targetNodeId) &&
    value.sourceNodeId !== value.targetNodeId &&
    (value.kind === "branch" || value.kind === "cross_link") &&
    typeof value.label === "string" &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    (value.deletedAt === null || isFiniteNumber(value.deletedAt))
  );
}

const VALID_CHAT_MESSAGE_ROLES: ReadonlySet<string> = new Set<ChatMessageRole>(CHAT_MESSAGE_ROLES);

export function isChatMessageRole(value: unknown): value is ChatMessageRole {
  return typeof value === "string" && VALID_CHAT_MESSAGE_ROLES.has(value);
}

export function isChatMessage(value: unknown): value is ChatMessage {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.workspaceId) &&
    isChatMessageRole(value.role) &&
    typeof value.content === "string" &&
    (value.opsJson === null || typeof value.opsJson === "string") &&
    Array.isArray(value.referencedNodeIds) &&
    value.referencedNodeIds.every((id) => typeof id === "string") &&
    (value.appliedSummaryJson === null || typeof value.appliedSummaryJson === "string") &&
    typeof value.model === "string" &&
    value.model.length <= CHAT_MESSAGE_BOUNDS.maxModelChars &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    (value.deletedAt === null || isFiniteNumber(value.deletedAt))
  );
}
