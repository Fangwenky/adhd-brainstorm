import type { ThemeId } from "../theme/tokens.js";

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
}

export type AiNodeStatus = "draft" | "queued" | "streaming" | "completed" | "aborted" | "error";

export interface AiNodeMeta {
  providerId: string;
  model: string;
  status: AiNodeStatus;
  timestampLabel: string;
  error?: string;
  completedAt?: number;
}

export type CanvasNodeKind = "ai_branch" | "note" | "timeline_task";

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
  collapsed: boolean;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface AiBranchNode extends CanvasNodeBase {
  kind: "ai_branch";
  prompt: string;
  sourceSelection: SourceSelection | null;
  aiMeta: AiNodeMeta;
}

export interface NoteNode extends CanvasNodeBase {
  kind: "note";
}

export interface TimelineTaskNode extends CanvasNodeBase {
  kind: "timeline_task";
  timeline: TimelineTask;
}

export type CanvasNode = AiBranchNode | NoteNode | TimelineTaskNode;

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
  note: 340,
  timeline_task: 480,
};

export const CARD_WIDTH_BOUNDS = {
  min: 280,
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
  return {
    id: input.id,
    title: input.title,
    summary: input.summary ?? "",
    x: input.x ?? 0,
    y: input.y ?? 0,
    themeToken: input.themeToken ?? "paper",
    pinned: input.pinned ?? false,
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
    content: input.content ?? "",
    summary: input.summary ?? deriveSummary(input.content ?? input.prompt),
    sourceSelection,
    aiMeta: {
      providerId: input.aiMeta?.providerId ?? "mock-local",
      model: input.aiMeta?.model ?? "claude-sonnet",
      status: input.aiMeta?.status ?? "completed",
      timestampLabel: input.aiMeta?.timestampLabel ?? "刚刚",
      ...(input.aiMeta?.error !== undefined ? { error: input.aiMeta.error } : {}),
      ...(input.aiMeta?.completedAt !== undefined ? { completedAt: input.aiMeta.completedAt } : {}),
    },
    collapsed: input.collapsed ?? false,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
  };
}

export function createNoteNode(
  input: Pick<NoteNode, "id" | "workspaceId"> &
    Partial<Omit<NoteNode, "id" | "workspaceId" | "kind">>,
): NoteNode {
  const now = input.createdAt ?? Date.now();
  const title = input.title ?? "自由笔记";
  const content = input.content ?? "";
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    kind: "note",
    parentId: input.parentId ?? null,
    x: input.x ?? 0,
    y: input.y ?? 0,
    width: clampCardWidth(input.width ?? DEFAULT_CARD_WIDTHS.note),
    height: input.height ?? null,
    title,
    content,
    summary: input.summary ?? deriveSummary(content || title),
    collapsed: input.collapsed ?? false,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
  };
}

export function createTimelineTaskItem(
  input: Pick<TimelineTaskItem, "id" | "title"> & Partial<Omit<TimelineTaskItem, "id" | "title">>,
): TimelineTaskItem {
  const startRatio = Math.max(0, Math.min(1, input.startRatio ?? 0));
  const endRatio = Math.max(startRatio + 0.05, Math.min(1, input.endRatio ?? startRatio + 0.25));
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
    collapsed: input.collapsed ?? false,
    createdAt: now,
    updatedAt: input.updatedAt ?? now,
    deletedAt: input.deletedAt ?? null,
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

export function isSourceSelection(value: unknown): value is SourceSelection {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const c = value as Record<string, unknown>;
  return (
    typeof c.sourceNodeId === "string" &&
    c.sourceNodeId.trim().length > 0 &&
    typeof c.quote === "string" &&
    c.quote.trim().length > 0 &&
    typeof c.startOffset === "number" &&
    typeof c.endOffset === "number" &&
    c.startOffset >= 0 &&
    c.endOffset >= c.startOffset
  );
}

export function isCanvasNode(value: unknown): value is CanvasNode {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const c = value as Record<string, unknown>;
  const baseValid =
    typeof c.id === "string" &&
    c.id.length > 0 &&
    typeof c.workspaceId === "string" &&
    c.workspaceId.length > 0 &&
    typeof c.x === "number" &&
    typeof c.y === "number" &&
    typeof c.width === "number" &&
    typeof c.title === "string" &&
    typeof c.content === "string";

  if (!baseValid) {
    return false;
  }

  if (c.kind === "ai_branch") {
    return (
      typeof c.prompt === "string" &&
      typeof c.aiMeta === "object" &&
      c.aiMeta !== null &&
      (c.sourceSelection === null || isSourceSelection(c.sourceSelection))
    );
  }
  if (c.kind === "note") {
    return true;
  }
  if (c.kind === "timeline_task") {
    return typeof c.timeline === "object" && c.timeline !== null;
  }
  return false;
}

export function isCanvasEdge(value: unknown): value is CanvasEdge {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const c = value as Record<string, unknown>;
  return (
    typeof c.id === "string" &&
    c.id.length > 0 &&
    typeof c.workspaceId === "string" &&
    c.workspaceId.length > 0 &&
    typeof c.sourceNodeId === "string" &&
    typeof c.targetNodeId === "string" &&
    c.sourceNodeId !== c.targetNodeId &&
    (c.kind === "branch" || c.kind === "cross_link")
  );
}
