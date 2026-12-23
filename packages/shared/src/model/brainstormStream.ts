import {
  AI_META_BOUNDS,
  isTableData,
  type TableData,
  type TimelinePriority,
  type TimelineTaskStatus,
} from "../schema/domain.js";
import type { ContextMessage } from "./adapter.js";

export const BRAINSTORM_CHAT_MARKER = "<!--CHAT-->";
export const BRAINSTORM_OPS_MARKER = "<!--GRAPH_OPS-->";
export const BRAINSTORM_END_OPS_MARKER = "<!--END_OPS-->";

export const BRAINSTORM_DETECT_MAX_CHARS = 32;
export const BRAINSTORM_CHAT_TAIL_HOLD_CHARS = 24;

export const MAX_OPS_PER_TURN = 24;
export const MAX_CREATED_PER_TURN = 12;
export const MAX_CREATED_NODES_PER_TURN = MAX_CREATED_PER_TURN;
export const MAX_EDGE_LABEL_CHARS = 24;

export type GraphOpNodeKind = "note" | "table" | "timeline_task";

export interface CreateNodeTimelineItemInput {
  title: string;
  status?: TimelineTaskStatus;
  priority?: TimelinePriority;
}

export type GraphOp =
  | {
      op: "create_node";
      tempId?: string;
      kind?: GraphOpNodeKind;
      title: string;
      content?: string;
      keyPoints?: string[];
      isRoot?: boolean;
      parentId?: string | null;
      edgeLabel?: string;
      table?: TableData;
      timelineItems?: CreateNodeTimelineItemInput[];
    }
  | {
      op: "update_node";
      nodeId: string;
      mode?: "replace" | "append";
      title?: string;
      content?: string;
      keyPoints?: string[];
      table?: TableData;
    }
  | { op: "delete_node"; nodeId: string; cascade?: boolean }
  | { op: "reparent_node"; nodeId: string; newParentId: string | null; edgeLabel?: string }
  | {
      op: "connect_nodes";
      sourceId: string;
      targetId: string;
      kind?: "branch" | "cross_link";
      label?: string;
    }
  | { op: "disconnect_nodes"; sourceId: string; targetId: string }
  | { op: "convert_node_kind"; nodeId: string; targetKind: GraphOpNodeKind }
  | { op: "set_root"; nodeId: string; isRoot: boolean }
  | { op: "organize_layout"; scope?: "workspace" | "group"; rootNodeId?: string };

/**
 * 100% static Brainstorm system prompt designed for maximum Prompt Caching hits across
 * Anthropic, OpenAI, Gemini, DeepSeek, MiniMax, OpenRouter, and Ollama.
 */
export const BRAINSTORM_SYSTEM_PROMPT = [
  "You are ADHD-Brainstorm's spatial thinking partner. Respond in the user's language.",
  "Always structure your response with exact protocol markers:",
  BRAINSTORM_CHAT_MARKER,
  "Write 1-3 concise sentences (<= 80 characters total) explaining what you changed and why, with at most 1 short follow-up suggestion.",
  "Put all substantive knowledge, details, comparisons, tables, and plans into canvas nodes—never write long essays in chat.",
  "If the user only asks a question that requires no canvas edits, omit the ops section completely.",
  BRAINSTORM_OPS_MARKER,
  "Emit one single-line valid JSON object per line (NDJSON). Do NOT wrap in markdown code fences.",
  "Use short node aliases (N1..Nk) from <canvas_state> for existing nodes, and tempId (e.g. t1, t2) to reference nodes created earlier in the same turn.",
  "Supported ops (max 24 ops and max 12 create_node per turn):",
  '- {"op":"create_node","tempId":"t1","kind":"note|table|timeline_task","title":"...","content":"...","keyPoints":["..."],"isRoot":false,"parentId":"N1|t1|null","edgeLabel":"...","table":{...},"timelineItems":[{"title":"...","status":"todo|doing|done","priority":"low|medium|high"}]}',
  '- {"op":"update_node","nodeId":"N1","mode":"replace|append","title":"...","content":"...","keyPoints":["..."],"table":{...}}',
  '- {"op":"delete_node","nodeId":"N1","cascade":false}',
  '- {"op":"reparent_node","nodeId":"N2","newParentId":"N1|null","edgeLabel":"..."}',
  '- {"op":"connect_nodes","sourceId":"N1","targetId":"N2","kind":"branch|cross_link","label":"对比"}',
  '- {"op":"disconnect_nodes","sourceId":"N1","targetId":"N2"}',
  '- {"op":"convert_node_kind","nodeId":"N1","targetKind":"note|table|timeline_task"}',
  '- {"op":"set_root","nodeId":"N1","isRoot":true}',
  '- {"op":"organize_layout","scope":"workspace|group","rootNodeId":"N1"}',
  `Keep cross_link labels concise: 2-4 Chinese characters (max ${MAX_EDGE_LABEL_CHARS} chars, e.g. 依赖, 对比, 实现).`,
  BRAINSTORM_END_OPS_MARKER,
].join("\n");

export interface BrainstormHistoryTurn {
  readonly role: "user" | "assistant";
  readonly content: string;
  /** Optional concise summary of canvas changes applied during an assistant turn (e.g. "+3节点 +2连线"). */
  readonly changeSummaryText?: string | null;
}

export interface BuildBrainstormPromptOptions {
  readonly history?: readonly BrainstormHistoryTurn[];
  readonly canvasStatePrompt: string;
  readonly userMessage: string;
  readonly systemPrompt?: string;
  /** Maximum number of recent historical turns to include (default 20). */
  readonly maxHistoryTurns?: number;
}

function escapePromptXmlClosingTags(text: string): string {
  return text.replace(
    /<\/(canvas_state|user_message)(\s*)>/gi,
    (_match, tag: string, ws: string) => `&lt;/${tag}${ws}&gt;`,
  );
}

/**
 * Builds Prompt-Caching-friendly Brainstorm messages:
 * 1. `system`: 100% static `BRAINSTORM_SYSTEM_PROMPT`.
 * 2. `history[0..N-1]`: byte-stable historical user/assistant turns (`cleanChatText` + concise
 *    `[画布变更: ...]` tag on assistant turns when present).
 * 3. Final `user` message: `<canvas_state>...</canvas_state>\n\n<user_message>...</user_message>`.
 *    Dynamic canvas state ONLY lives in the trailing user turn so system + history prefix stays byte-stable.
 */
export function buildBrainstormPromptMessages(
  options: BuildBrainstormPromptOptions,
): ContextMessage[] {
  const messages: ContextMessage[] = [
    {
      role: "system",
      content: options.systemPrompt ?? BRAINSTORM_SYSTEM_PROMPT,
    },
  ];

  const maxHistory = Math.max(0, Math.floor(options.maxHistoryTurns ?? 20));
  const history = options.history ?? [];
  const slicedHistory = maxHistory > 0 ? history.slice(-maxHistory) : [];

  for (const turn of slicedHistory) {
    const cleanText = turn.content.trim();
    if (turn.role === "assistant") {
      const summary = turn.changeSummaryText?.trim() ?? "";
      const combined =
        summary.length > 0
          ? cleanText.length > 0
            ? `${cleanText}\n[画布变更: ${summary}]`
            : `[画布变更: ${summary}]`
          : cleanText;
      if (combined.length > 0) {
        messages.push({ role: "assistant", content: combined });
      }
    } else if (cleanText.length > 0) {
      messages.push({ role: "user", content: cleanText });
    }
  }

  const safeCanvasState = escapePromptXmlClosingTags(options.canvasStatePrompt.trim());
  const safeUserMessage = escapePromptXmlClosingTags(options.userMessage.trim());
  messages.push({
    role: "user",
    content: `<canvas_state>\n${safeCanvasState}\n</canvas_state>\n\n<user_message>\n${safeUserMessage}\n</user_message>`,
  });

  return messages;
}

export type BrainstormParserPhase = "detecting" | "in_chat" | "in_ops" | "done";

export type BrainstormDiagnosticReason =
  | "malformed_json"
  | "invalid_schema"
  | "max_ops_exceeded"
  | "max_created_exceeded"
  | "repaired_trailing_brace";

export interface BrainstormParserDiagnostic {
  readonly reason: BrainstormDiagnosticReason;
  readonly rawLine: string;
  readonly detail?: string;
}

export interface BrainstormStreamSnapshot {
  readonly phase: BrainstormParserPhase;
  readonly chatText: string;
  /** Newly committed clean chat text emitted by the most recent `push()` or `flush()` call. */
  readonly chatDelta: string;
  readonly ops: readonly GraphOp[];
  /** Newly validated ops emitted by the most recent `push()` or `flush()` call. */
  readonly newOps: readonly GraphOp[];
  readonly skippedOps: readonly BrainstormParserDiagnostic[];
  readonly diagnostics: readonly BrainstormParserDiagnostic[];
  readonly done: boolean;
}

export interface BrainstormStreamParserOptions {
  readonly maxOpsPerTurn?: number;
  readonly maxCreatedPerTurn?: number;
  readonly maxEdgeLabelChars?: number;
  readonly detectMaxChars?: number;
  readonly chatTailHoldChars?: number;
}

export interface BrainstormStreamParser {
  push(chunk: string): BrainstormStreamSnapshot;
  flush(): BrainstormStreamSnapshot;
  finish(): BrainstormStreamSnapshot;
  getSnapshot(): BrainstormStreamSnapshot;
}

const VALID_NODE_KINDS: ReadonlySet<string> = new Set<GraphOpNodeKind>([
  "note",
  "table",
  "timeline_task",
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

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function sliceUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  if (text.length <= maxChars) {
    return text;
  }
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return text.slice(0, end);
}

function normalizeEdgeLabel(raw: unknown, maxChars: number): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const compact = raw.replace(/[\r\n]+/g, " ").trim();
  if (compact.length === 0) {
    return "";
  }
  return sliceUtf16Safe(compact, maxChars).trim();
}

function normalizeKeyPoints(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return null;
    }
    const trimmed = item.trim();
    if (trimmed.length > 0) {
      out.push(sliceUtf16Safe(trimmed, AI_META_BOUNDS.maxKeyPointChars));
    }
    if (out.length >= AI_META_BOUNDS.maxKeyPoints) {
      break;
    }
  }
  return out;
}

function normalizeTimelineItems(raw: unknown): CreateNodeTimelineItemInput[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const out: CreateNodeTimelineItemInput[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item) || !isNonEmptyString(item.title)) {
      return null;
    }
    if (
      item.status !== undefined &&
      (typeof item.status !== "string" || !VALID_TIMELINE_STATUSES.has(item.status))
    ) {
      return null;
    }
    if (
      item.priority !== undefined &&
      (typeof item.priority !== "string" || !VALID_TIMELINE_PRIORITIES.has(item.priority))
    ) {
      return null;
    }
    out.push({
      title: item.title.trim(),
      ...(item.status !== undefined ? { status: item.status as TimelineTaskStatus } : {}),
      ...(item.priority !== undefined ? { priority: item.priority as TimelinePriority } : {}),
    });
  }
  return out;
}

export function validateAndNormalizeGraphOp(
  raw: unknown,
  maxEdgeLabelChars: number = MAX_EDGE_LABEL_CHARS,
): { ok: true; op: GraphOp } | { ok: false; detail: string } {
  if (!isPlainRecord(raw) || typeof raw.op !== "string") {
    return { ok: false, detail: "Op must be a JSON object with string 'op' field" };
  }

  switch (raw.op) {
    case "create_node": {
      if (!isNonEmptyString(raw.title)) {
        return { ok: false, detail: "create_node requires non-empty string 'title'" };
      }
      if (raw.tempId !== undefined && !isNonEmptyString(raw.tempId)) {
        return { ok: false, detail: "create_node 'tempId' must be non-empty string when provided" };
      }
      if (
        raw.kind !== undefined &&
        (typeof raw.kind !== "string" || !VALID_NODE_KINDS.has(raw.kind))
      ) {
        return { ok: false, detail: "create_node 'kind' must be note, table, or timeline_task" };
      }
      if (raw.content !== undefined && typeof raw.content !== "string") {
        return { ok: false, detail: "create_node 'content' must be string" };
      }
      let keyPoints: string[] | undefined;
      if (raw.keyPoints !== undefined) {
        const normalized = normalizeKeyPoints(raw.keyPoints);
        if (normalized === null) {
          return { ok: false, detail: "create_node 'keyPoints' must be string array" };
        }
        keyPoints = normalized;
      }
      if (raw.isRoot !== undefined && typeof raw.isRoot !== "boolean") {
        return { ok: false, detail: "create_node 'isRoot' must be boolean" };
      }
      if (raw.parentId !== undefined && raw.parentId !== null && !isNonEmptyString(raw.parentId)) {
        return { ok: false, detail: "create_node 'parentId' must be non-empty string or null" };
      }
      if (raw.edgeLabel !== undefined && typeof raw.edgeLabel !== "string") {
        return { ok: false, detail: "create_node 'edgeLabel' must be string" };
      }
      if (raw.table !== undefined && !isTableData(raw.table)) {
        return { ok: false, detail: "create_node 'table' failed TableData schema validation" };
      }
      let timelineItems: CreateNodeTimelineItemInput[] | undefined;
      if (raw.timelineItems !== undefined) {
        const normalized = normalizeTimelineItems(raw.timelineItems);
        if (normalized === null) {
          return { ok: false, detail: "create_node 'timelineItems' invalid" };
        }
        timelineItems = normalized;
      }
      const edgeLabel = normalizeEdgeLabel(raw.edgeLabel, maxEdgeLabelChars);
      return {
        ok: true,
        op: {
          op: "create_node",
          title: raw.title.trim(),
          ...(raw.tempId !== undefined ? { tempId: raw.tempId.trim() } : {}),
          ...(raw.kind !== undefined ? { kind: raw.kind as GraphOpNodeKind } : {}),
          ...(raw.content !== undefined ? { content: raw.content } : {}),
          ...(keyPoints !== undefined ? { keyPoints } : {}),
          ...(raw.isRoot !== undefined ? { isRoot: raw.isRoot } : {}),
          ...(raw.parentId !== undefined
            ? { parentId: raw.parentId === null ? null : raw.parentId.trim() }
            : {}),
          ...(edgeLabel !== undefined ? { edgeLabel } : {}),
          ...(raw.table !== undefined ? { table: raw.table } : {}),
          ...(timelineItems !== undefined ? { timelineItems } : {}),
        },
      };
    }

    case "update_node": {
      if (!isNonEmptyString(raw.nodeId)) {
        return { ok: false, detail: "update_node requires non-empty 'nodeId'" };
      }
      if (raw.mode !== undefined && raw.mode !== "replace" && raw.mode !== "append") {
        return { ok: false, detail: "update_node 'mode' must be 'replace' or 'append'" };
      }
      if (raw.title !== undefined && typeof raw.title !== "string") {
        return { ok: false, detail: "update_node 'title' must be string" };
      }
      if (raw.content !== undefined && typeof raw.content !== "string") {
        return { ok: false, detail: "update_node 'content' must be string" };
      }
      let keyPoints: string[] | undefined;
      if (raw.keyPoints !== undefined) {
        const normalized = normalizeKeyPoints(raw.keyPoints);
        if (normalized === null) {
          return { ok: false, detail: "update_node 'keyPoints' must be string array" };
        }
        keyPoints = normalized;
      }
      if (raw.table !== undefined && !isTableData(raw.table)) {
        return { ok: false, detail: "update_node 'table' failed TableData schema validation" };
      }
      if (
        raw.title === undefined &&
        raw.content === undefined &&
        keyPoints === undefined &&
        raw.table === undefined
      ) {
        return {
          ok: false,
          detail: "update_node requires at least one of title, content, keyPoints, or table",
        };
      }
      return {
        ok: true,
        op: {
          op: "update_node",
          nodeId: raw.nodeId.trim(),
          ...(raw.mode !== undefined ? { mode: raw.mode } : {}),
          ...(raw.title !== undefined ? { title: raw.title } : {}),
          ...(raw.content !== undefined ? { content: raw.content } : {}),
          ...(keyPoints !== undefined ? { keyPoints } : {}),
          ...(raw.table !== undefined ? { table: raw.table } : {}),
        },
      };
    }

    case "delete_node": {
      if (!isNonEmptyString(raw.nodeId)) {
        return { ok: false, detail: "delete_node requires non-empty 'nodeId'" };
      }
      if (raw.cascade !== undefined && typeof raw.cascade !== "boolean") {
        return { ok: false, detail: "delete_node 'cascade' must be boolean" };
      }
      return {
        ok: true,
        op: {
          op: "delete_node",
          nodeId: raw.nodeId.trim(),
          ...(raw.cascade !== undefined ? { cascade: raw.cascade } : {}),
        },
      };
    }

    case "reparent_node": {
      if (!isNonEmptyString(raw.nodeId)) {
        return { ok: false, detail: "reparent_node requires non-empty 'nodeId'" };
      }
      if (raw.newParentId !== null && !isNonEmptyString(raw.newParentId)) {
        return { ok: false, detail: "reparent_node requires 'newParentId' (string or null)" };
      }
      if (raw.edgeLabel !== undefined && typeof raw.edgeLabel !== "string") {
        return { ok: false, detail: "reparent_node 'edgeLabel' must be string" };
      }
      const edgeLabel = normalizeEdgeLabel(raw.edgeLabel, maxEdgeLabelChars);
      return {
        ok: true,
        op: {
          op: "reparent_node",
          nodeId: raw.nodeId.trim(),
          newParentId: raw.newParentId === null ? null : raw.newParentId.trim(),
          ...(edgeLabel !== undefined ? { edgeLabel } : {}),
        },
      };
    }

    case "connect_nodes": {
      if (!isNonEmptyString(raw.sourceId) || !isNonEmptyString(raw.targetId)) {
        return { ok: false, detail: "connect_nodes requires non-empty 'sourceId' and 'targetId'" };
      }
      if (raw.kind !== undefined && raw.kind !== "branch" && raw.kind !== "cross_link") {
        return { ok: false, detail: "connect_nodes 'kind' must be 'branch' or 'cross_link'" };
      }
      if (raw.label !== undefined && typeof raw.label !== "string") {
        return { ok: false, detail: "connect_nodes 'label' must be string" };
      }
      const label = normalizeEdgeLabel(raw.label, maxEdgeLabelChars);
      return {
        ok: true,
        op: {
          op: "connect_nodes",
          sourceId: raw.sourceId.trim(),
          targetId: raw.targetId.trim(),
          ...(raw.kind !== undefined ? { kind: raw.kind } : {}),
          ...(label !== undefined ? { label } : {}),
        },
      };
    }

    case "disconnect_nodes": {
      if (!isNonEmptyString(raw.sourceId) || !isNonEmptyString(raw.targetId)) {
        return {
          ok: false,
          detail: "disconnect_nodes requires non-empty 'sourceId' and 'targetId'",
        };
      }
      return {
        ok: true,
        op: {
          op: "disconnect_nodes",
          sourceId: raw.sourceId.trim(),
          targetId: raw.targetId.trim(),
        },
      };
    }

    case "convert_node_kind": {
      if (!isNonEmptyString(raw.nodeId)) {
        return { ok: false, detail: "convert_node_kind requires non-empty 'nodeId'" };
      }
      if (typeof raw.targetKind !== "string" || !VALID_NODE_KINDS.has(raw.targetKind)) {
        return {
          ok: false,
          detail: "convert_node_kind 'targetKind' must be note, table, or timeline_task",
        };
      }
      return {
        ok: true,
        op: {
          op: "convert_node_kind",
          nodeId: raw.nodeId.trim(),
          targetKind: raw.targetKind as GraphOpNodeKind,
        },
      };
    }

    case "set_root": {
      if (!isNonEmptyString(raw.nodeId)) {
        return { ok: false, detail: "set_root requires non-empty 'nodeId'" };
      }
      if (typeof raw.isRoot !== "boolean") {
        return { ok: false, detail: "set_root requires boolean 'isRoot'" };
      }
      return {
        ok: true,
        op: {
          op: "set_root",
          nodeId: raw.nodeId.trim(),
          isRoot: raw.isRoot,
        },
      };
    }

    case "organize_layout": {
      if (raw.scope !== undefined && raw.scope !== "workspace" && raw.scope !== "group") {
        return { ok: false, detail: "organize_layout 'scope' must be 'workspace' or 'group'" };
      }
      if (raw.rootNodeId !== undefined && !isNonEmptyString(raw.rootNodeId)) {
        return { ok: false, detail: "organize_layout 'rootNodeId' must be non-empty string" };
      }
      return {
        ok: true,
        op: {
          op: "organize_layout",
          ...(raw.scope !== undefined ? { scope: raw.scope } : {}),
          ...(raw.rootNodeId !== undefined ? { rootNodeId: raw.rootNodeId.trim() } : {}),
        },
      };
    }

    default:
      return { ok: false, detail: `Unknown GraphOp type: ${raw.op}` };
  }
}

/**
 * Cleans common LLM formatting artifacts from an NDJSON line:
 * - markdown code fences (```json, ```jsonl, ```, ~~~)
 * - leading list markers (- , * , + , 1. , 1) )
 * - trailing commas
 * - wrapper array brackets ([ / ])
 */
function stripDirtyLineDecorations(rawLine: string): string {
  let line = rawLine.trim();
  if (line.length === 0) {
    return "";
  }
  // Pure fence delimiter line
  if (/^(?:`{3,}|~{3,})[a-zA-Z0-9_-]*$/.test(line)) {
    return "";
  }
  // Inline fence prefix/suffix glued to JSON
  line = line
    .replace(/^(?:`{3,}|~{3,})(?:jsonl|json)?\s*/i, "")
    .replace(/\s*(?:`{3,}|~{3,})$/, "")
    .trim();
  // Pure JSON array wrapper lines
  if (line === "[" || line === "]" || line === "],") {
    return "";
  }
  // Leading list bullet or numbered item prefix
  line = line.replace(/^(?:[-*+•]\s+|\d+[.)]\s+)/, "").trim();
  // Leading opening array bracket glued to first object
  if (line.startsWith("[") && line.slice(1).trimStart().startsWith("{")) {
    line = line.slice(1).trimStart();
  }
  // Trailing closing array bracket glued to last object
  if (line.endsWith("]") && line.slice(0, -1).trimEnd().endsWith("}")) {
    line = line.slice(0, -1).trimEnd();
  }
  // Trailing comma(s)
  line = line.replace(/,+\s*$/, "").trim();
  return line;
}

/**
 * Quote/escape-aware brace-depth scanner splitting concatenated JSON objects such as
 * `{"op":"set_root",...}{"op":"delete_node",...}` or `{...}, {...}` on a single line.
 * Returns any trailing unclosed `{...` fragment separately so `flush()` can attempt brace repair.
 */
function splitJsonObjectsFromLine(cleaned: string): {
  objects: string[];
  unclosedTail: string | null;
} {
  const objects: string[] = [];
  let inString = false;
  let escaped = false;
  let depth = 0;
  let startIdx = -1;

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (ch === undefined) {
      break;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) {
        startIdx = i;
      }
      depth += 1;
    } else if (ch === "}") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && startIdx >= 0) {
          objects.push(cleaned.slice(startIdx, i + 1));
          startIdx = -1;
        }
      }
    }
  }

  if (depth > 0 && startIdx >= 0) {
    return {
      objects,
      unclosedTail: cleaned.slice(startIdx),
    };
  }

  // If no `{` was found at all, return the whole line as an unparseable candidate so diagnostics record it.
  if (objects.length === 0 && cleaned.length > 0) {
    return { objects: [cleaned], unclosedTail: null };
  }

  return { objects, unclosedTail: null };
}

function tryRepairTrailingBraces(
  rawFragment: string,
): { parsed: unknown; repaired: boolean } | null {
  const base = rawFragment.trim().replace(/,+\s*$/, "");
  if (!base.startsWith("{")) {
    return null;
  }
  for (const suffix of ["}", "}}"]) {
    try {
      const parsed: unknown = JSON.parse(`${base}${suffix}`);
      return { parsed, repaired: true };
    } catch {
      // Try next repair suffix.
    }
  }
  return null;
}

/**
 * Creates an incremental cross-model single-stream Brainstorm parser (`<!--CHAT-->` + NDJSON
 * `<!--GRAPH_OPS-->` + optional `<!--END_OPS-->`) with all 6 fault-tolerance & safety defenses.
 */
export function createBrainstormStreamParser(
  options: BrainstormStreamParserOptions = {},
): BrainstormStreamParser {
  const maxOpsPerTurn = Math.max(0, Math.floor(options.maxOpsPerTurn ?? MAX_OPS_PER_TURN));
  const maxCreatedPerTurn = Math.max(
    0,
    Math.floor(options.maxCreatedPerTurn ?? MAX_CREATED_PER_TURN),
  );
  const maxEdgeLabelChars = Math.max(
    1,
    Math.floor(options.maxEdgeLabelChars ?? MAX_EDGE_LABEL_CHARS),
  );
  const detectMaxChars = Math.max(
    BRAINSTORM_OPS_MARKER.length,
    Math.floor(options.detectMaxChars ?? BRAINSTORM_DETECT_MAX_CHARS),
  );
  const chatTailHoldChars = Math.max(
    BRAINSTORM_OPS_MARKER.length,
    Math.floor(options.chatTailHoldChars ?? BRAINSTORM_CHAT_TAIL_HOLD_CHARS),
  );

  let phase: BrainstormParserPhase = "detecting";
  let trailingCR = false;
  let stripLeadingChatNewline = false;
  let detectBuf = "";
  let chatPending = "";
  let chatText = "";
  let opsBuffer = "";
  const ops: GraphOp[] = [];
  let createdCount = 0;
  const skippedOps: BrainstormParserDiagnostic[] = [];
  const diagnostics: BrainstormParserDiagnostic[] = [];

  let turnChatDelta = "";
  let turnNewOps: GraphOp[] = [];

  const emitChat = (text: string): void => {
    if (text.length === 0) {
      return;
    }
    chatText += text;
    turnChatDelta += text;
  };

  const recordSkipped = (diag: BrainstormParserDiagnostic): void => {
    skippedOps.push(diag);
    diagnostics.push(diag);
  };

  const acceptParsedCandidate = (parsed: unknown, rawLine: string, wasRepaired: boolean): void => {
    const validated = validateAndNormalizeGraphOp(parsed, maxEdgeLabelChars);
    if (!validated.ok) {
      recordSkipped({
        reason: "invalid_schema",
        rawLine,
        detail: validated.detail,
      });
      return;
    }
    if (ops.length >= maxOpsPerTurn) {
      recordSkipped({
        reason: "max_ops_exceeded",
        rawLine,
        detail: `Exceeded MAX_OPS_PER_TURN (${maxOpsPerTurn})`,
      });
      return;
    }
    if (validated.op.op === "create_node" && createdCount >= maxCreatedPerTurn) {
      recordSkipped({
        reason: "max_created_exceeded",
        rawLine,
        detail: `Exceeded MAX_CREATED_PER_TURN (${maxCreatedPerTurn})`,
      });
      return;
    }
    if (wasRepaired) {
      diagnostics.push({
        reason: "repaired_trailing_brace",
        rawLine,
      });
    }
    if (validated.op.op === "create_node") {
      createdCount += 1;
    }
    ops.push(validated.op);
    turnNewOps.push(validated.op);
  };

  const processOpsLine = (rawLine: string, allowBraceRepair: boolean): void => {
    const cleaned = stripDirtyLineDecorations(rawLine);
    if (cleaned.length === 0) {
      return;
    }

    const { objects, unclosedTail } = splitJsonObjectsFromLine(cleaned);
    for (const candidate of objects) {
      try {
        const parsed: unknown = JSON.parse(candidate);
        acceptParsedCandidate(parsed, candidate, false);
      } catch {
        if (allowBraceRepair) {
          const repaired = tryRepairTrailingBraces(candidate);
          if (repaired) {
            acceptParsedCandidate(repaired.parsed, candidate, true);
            continue;
          }
        }
        recordSkipped({
          reason: "malformed_json",
          rawLine: candidate,
        });
      }
    }

    if (unclosedTail !== null) {
      if (allowBraceRepair) {
        const repaired = tryRepairTrailingBraces(unclosedTail);
        if (repaired) {
          acceptParsedCandidate(repaired.parsed, unclosedTail, true);
          return;
        }
      }
      recordSkipped({
        reason: "malformed_json",
        rawLine: unclosedTail,
      });
    }
  };

  const processOpsBuffer = (isFlush: boolean): void => {
    if (phase !== "in_ops") {
      return;
    }

    // Check for inline or full-line <!--END_OPS--> marker at any position.
    const endMarkerIdx = opsBuffer.indexOf(BRAINSTORM_END_OPS_MARKER);
    if (endMarkerIdx !== -1) {
      const beforeEnd = opsBuffer.slice(0, endMarkerIdx);
      opsBuffer = "";
      const lines = beforeEnd.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] ?? "";
        const isLast = i === lines.length - 1;
        processOpsLine(line, isLast);
      }
      phase = "done";
      return;
    }

    let newlineIdx = opsBuffer.indexOf("\n");
    while (newlineIdx !== -1) {
      const line = opsBuffer.slice(0, newlineIdx);
      opsBuffer = opsBuffer.slice(newlineIdx + 1);
      processOpsLine(line, false);
      newlineIdx = opsBuffer.indexOf("\n");
    }

    if (isFlush) {
      const remaining = opsBuffer;
      opsBuffer = "";
      if (remaining.trim().length > 0) {
        processOpsLine(remaining, true);
      }
      phase = "done";
    }
  };

  const feedInOps = (text: string): void => {
    if (phase !== "in_ops" || text.length === 0) {
      return;
    }
    opsBuffer += text;
    processOpsBuffer(false);
  };

  const feedInChat = (text: string, isFlush: boolean): void => {
    if (phase !== "in_chat") {
      return;
    }
    let incoming = text;
    if (stripLeadingChatNewline && incoming.length > 0) {
      stripLeadingChatNewline = false;
      if (incoming.startsWith("\n")) {
        incoming = incoming.slice(1);
      }
    }
    chatPending += incoming;

    const opsMarkerIdx = chatPending.indexOf(BRAINSTORM_OPS_MARKER);
    if (opsMarkerIdx !== -1) {
      const beforeMarker = chatPending.slice(0, opsMarkerIdx).replace(/\n+$/, "");
      emitChat(beforeMarker);
      let afterMarker = chatPending.slice(opsMarkerIdx + BRAINSTORM_OPS_MARKER.length);
      if (afterMarker.startsWith("\n")) {
        afterMarker = afterMarker.slice(1);
      }
      chatPending = "";
      phase = "in_ops";
      if (afterMarker.length > 0) {
        opsBuffer += afterMarker;
      }
      processOpsBuffer(isFlush);
      return;
    }

    if (isFlush) {
      emitChat(chatPending);
      chatPending = "";
      phase = "done";
      return;
    }

    if (chatPending.length > chatTailHoldChars) {
      const emitLen = chatPending.length - chatTailHoldChars;
      emitChat(chatPending.slice(0, emitLen));
      chatPending = chatPending.slice(emitLen);
    }
  };

  const feedDetecting = (text: string, isFlush: boolean): void => {
    detectBuf += text;

    const leadingWsLen = detectBuf.length - detectBuf.trimStart().length;
    const trimmed = detectBuf.slice(leadingWsLen);

    if (trimmed.startsWith(BRAINSTORM_CHAT_MARKER)) {
      const rest = trimmed.slice(BRAINSTORM_CHAT_MARKER.length);
      detectBuf = "";
      phase = "in_chat";
      stripLeadingChatNewline = true;
      feedInChat(rest, isFlush);
      return;
    }

    if (trimmed.startsWith(BRAINSTORM_OPS_MARKER)) {
      let rest = trimmed.slice(BRAINSTORM_OPS_MARKER.length);
      if (rest.startsWith("\n")) {
        rest = rest.slice(1);
      }
      detectBuf = "";
      phase = "in_ops";
      opsBuffer += rest;
      processOpsBuffer(isFlush);
      return;
    }

    const couldBeMarker =
      trimmed.length === 0 ||
      BRAINSTORM_CHAT_MARKER.startsWith(trimmed) ||
      BRAINSTORM_OPS_MARKER.startsWith(trimmed);

    if (!couldBeMarker || detectBuf.length >= detectMaxChars || isFlush) {
      const fullBuf = detectBuf;
      detectBuf = "";
      phase = "in_chat";
      feedInChat(fullBuf, isFlush);
    }
  };

  const normalizeChunkNewlines = (chunk: string): string => {
    let input = chunk;
    if (trailingCR) {
      trailingCR = false;
      if (input.startsWith("\n")) {
        input = input.slice(1);
      }
      input = `\n${input}`;
    }
    if (input.endsWith("\r")) {
      trailingCR = true;
      input = input.slice(0, -1);
    }
    return input.replace(/\r\n?/g, "\n");
  };

  const buildSnapshot = (): BrainstormStreamSnapshot => ({
    phase,
    chatText,
    chatDelta: turnChatDelta,
    ops: [...ops],
    newOps: [...turnNewOps],
    skippedOps: [...skippedOps],
    diagnostics: [...diagnostics],
    done: phase === "done",
  });

  const push = (chunk: string): BrainstormStreamSnapshot => {
    turnChatDelta = "";
    turnNewOps = [];
    if (phase === "done" || chunk.length === 0) {
      return buildSnapshot();
    }

    const normalized = normalizeChunkNewlines(chunk);
    if (normalized.length === 0) {
      return buildSnapshot();
    }

    if (phase === "detecting") {
      feedDetecting(normalized, false);
    } else if (phase === "in_chat") {
      feedInChat(normalized, false);
    } else if (phase === "in_ops") {
      feedInOps(normalized);
    }

    return buildSnapshot();
  };

  const flush = (): BrainstormStreamSnapshot => {
    turnChatDelta = "";
    turnNewOps = [];
    if (phase === "done") {
      return buildSnapshot();
    }

    const pendingCr = trailingCR ? "\n" : "";
    trailingCR = false;

    if (phase === "detecting") {
      feedDetecting(pendingCr, true);
    } else if (phase === "in_chat") {
      feedInChat(pendingCr, true);
    } else if (phase === "in_ops") {
      if (pendingCr.length > 0) {
        opsBuffer += pendingCr;
      }
      processOpsBuffer(true);
    }

    return buildSnapshot();
  };

  return {
    push,
    flush,
    finish: flush,
    getSnapshot: () => ({
      phase,
      chatText,
      chatDelta: "",
      ops: [...ops],
      newOps: [],
      skippedOps: [...skippedOps],
      diagnostics: [...diagnostics],
      done: phase === "done",
    }),
  };
}

export function parseBrainstormStream(
  rawText: string,
  options?: BrainstormStreamParserOptions,
): BrainstormStreamSnapshot {
  const parser = createBrainstormStreamParser(options);
  parser.push(rawText);
  return parser.flush();
}
