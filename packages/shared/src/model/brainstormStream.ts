import { fitTableDataToByteCap } from "../graph/tableClamp.js";
import {
  AI_META_BOUNDS,
  isTableData,
  type NodeSourceCitation,
  sanitizeNodeSourceCitations,
  type TableColumn,
  type TableData,
  type TableRow,
  type TimelinePriority,
  type TimelineTaskStatus,
} from "../schema/domain.js";
import { isValidTableJson } from "../sync/protocol.js";
import type { ContextMessage } from "./adapter.js";
import { escapePromptControlTags } from "./promptTags.js";
import {
  type CompressBrainstormHistoryOptions,
  compressBrainstormHistory,
  DEFAULT_WORKING_MEMORY_KEEP_RECENT_TURNS,
} from "./workingMemory.js";

export const BRAINSTORM_CHAT_MARKER = "<!--CHAT-->";
export const BRAINSTORM_OPS_MARKER = "<!--GRAPH_OPS-->";
export const BRAINSTORM_END_OPS_MARKER = "<!--END_OPS-->";
export const BRAINSTORM_STEP_INTENT_MARKER = "<!--STEP_INTENT-->";
export const BRAINSTORM_STEP_STATUS_CONTINUE_MARKER = "<!--STEP_STATUS: continue-->";
export const BRAINSTORM_STEP_STATUS_DONE_MARKER = "<!--STEP_STATUS: done-->";

export type BrainstormStepStatusSignal = "continue" | "done";

export const BRAINSTORM_DETECT_MAX_CHARS = 32;
export const BRAINSTORM_CHAT_TAIL_HOLD_CHARS = 24;
export const BRAINSTORM_STEP_INTENT_MAX_CHARS = 4096;

export const MAX_OPS_PER_TURN = 32;
export const MAX_CREATED_PER_TURN = 16;
export const MAX_CREATED_NODES_PER_TURN = MAX_CREATED_PER_TURN;
export const MAX_EDGE_LABEL_CHARS = 24;
export const MAX_TIMELINE_ITEMS_PER_OP = 50;
export const MAX_TIMELINE_ITEM_TITLE_CHARS = 200;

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
      sources?: readonly NodeSourceCitation[];
    }
  | {
      op: "update_node";
      nodeId: string;
      mode?: "replace" | "append";
      title?: string;
      content?: string;
      keyPoints?: string[];
      table?: TableData;
      timelineItems?: CreateNodeTimelineItemInput[];
      sources?: readonly NodeSourceCitation[];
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
  "Always structure canvas-editing responses in execution-first order with exact protocol markers:",
  BRAINSTORM_OPS_MARKER,
  "Emit one single-line valid JSON object per line (NDJSON). Do NOT wrap in markdown code fences.",
  "Use short node aliases (N1..Nk) from <canvas_state> for existing nodes, and tempId (e.g. t1, t2) to reference nodes created earlier in the same step.",
  BRAINSTORM_END_OPS_MARKER,
  `${BRAINSTORM_STEP_STATUS_CONTINUE_MARKER} (when more batches/work remain) OR ${BRAINSTORM_STEP_STATUS_DONE_MARKER} (when finished)`,
  BRAINSTORM_CHAT_MARKER,
  "Optional 1 concise number-free supplement sentence (<= 80 characters total) explaining the design rationale or next focus.",
  "NEVER promise or invent exact node/edge counts in <!--CHAT--> before or after ops are executed (the system reports real applied counts automatically).",
  "Put all substantive structure, breakdown branches, tables, and plans into canvas nodes—never write long essays in chat.",
  "If the user only asks a question that requires no canvas edits, emit ONLY <!--CHAT--> with your concise answer and omit <!--GRAPH_OPS--> completely.",
  "Reading <canvas_state> L1 topology tags:",
  "- [N#|d#|HUB|ch:#] marks a root or intermediate branch hub with active children—keep hubs pure-title; do NOT stuff body prose or bullet lists into hubs.",
  "- [N#|d#|LEAF] marks an atomic leaf node without extra note text; [N#|d#|LEAF|note:#c] marks a leaf that already has a concise note supplement.",
  "Multi-step <step_observation> execution rules:",
  "- When <step_observation> is present in the user message, read applied, created_nodes, skipped_reasons, intent_check, remaining_targets, and next_directive carefully before emitting ops.",
  "- Focus strictly on the current batch listed in next_directive (typically 2-3 modules per step) rather than trying to cram everything into one truncated response.",
  "- If intent_check reports DRIFT_WARNING or BULLET_HOARDING_DRIFT, you MUST immediately switch to create_node with parentId to externalize those points into clean child nodes and keep parent hub nodes pure-title (keyPoints: []).",
  "- Reuse fresh N* aliases from <canvas_state> / created_nodes for cross-step references, fix any skipped_reasons, and emit <!--STEP_STATUS: continue--> if targets remain or <!--STEP_STATUS: done--> once complete.",
  "Tree-first subnode expansion & layered node contract (树状细分优先、叶子承载补充):",
  "- When the user presents a topic, concept, system design, or open-ended question, grow a clean 3-4 level atomic branch tree via create_node(parentId): NEVER dump decomposable points into a single bloated card, and NEVER flatten all ideas into one long column of level-1 siblings.",
  "- Root & intermediate branch hubs ([HUB]): keep a concise, high-signal pure title (4-16 chars). STRICTLY FORBIDDEN to stuff decomposable points, sub-steps, sub-dimensions, comparisons, or examples into a parent/intermediate node's keyPoints/summaryBullets or long content—leave keyPoints empty ([]) or omitted, and leave content empty or at most 1 brief positioning sentence (<= 40 chars).",
  "- Externalize details directly into child nodes: whenever a node has 2 or more decomposable points, sub-steps, dimensions, or examples, directly create independent child nodes using create_node(parentId) (chained via tempId, e.g. t1 root -> t2/t3 L1 -> t4/t5 L2 -> t6/t7 L3) so the map naturally forms a 3-4 level atomic mind-map tree.",
  "- Leaf nodes ([LEAF]): the title itself should be a crisp, self-contained takeaway. content is an OPTIONAL concise supplement ONLY when explaining a definition, mechanism, formula, concrete example, or boundary condition adds real value—NEVER pad every node with mandatory boilerplate prose or bullet lists, and leave keyPoints empty/omitted by default.",
  "- Edge label contract: parent-child tree edges (kind:'branch', including create_node / reparent_node branch links) MUST ALWAYS leave label / edgeLabel empty or omitted. ONLY add concise 2-4 char semantic labels (e.g. 依赖, 约束, 对比, 触发) on meaningful cross-branch horizontal links (connect_nodes with kind:'cross_link').",
  "- Strict operation distinction: expanding sub-topics or branches MUST use create_node with parentId; enriching or polishing an existing leaf node uses update_node ONLY when requested. NEVER use update_node as a substitute for creating requested child branches.",
  "- Add 1-2 meaningful cross-branch connect_nodes (kind:'cross_link') with 2-4 char labels (e.g. 依赖, 约束, 对比, 触发) when clear logical relations span branches.",
  "- Restraint rule: when the user asks for a targeted local edit (rename, update, merge, delete, or re-link a specific node), execute ONLY that focused edit without over-branching.",
  "Supported ops:",
  '- {"op":"create_node","tempId":"t1","kind":"note|table|timeline_task","title":"...","content":"(optional, leaf-only concise note)","isRoot":false,"parentId":"N1|t1|null","table":{...},"timelineItems":[{"title":"...","status":"todo|doing|done","priority":"low|medium|high"}]}',
  '  TableData example: {"columns":[{"id":"col-1","label":"方案"},{"id":"col-2","label":"延迟"}],"rows":[{"id":"row-1","cells":{"col-1":"Redis","col-2":"1ms"}}]}',
  '- {"op":"update_node","nodeId":"N1","mode":"replace|append","title":"...","content":"...","keyPoints":["..."],"table":{...}}',
  '- {"op":"delete_node","nodeId":"N1","cascade":false}',
  '- {"op":"reparent_node","nodeId":"N2","newParentId":"N1|null"}',
  '- {"op":"connect_nodes","sourceId":"N1","targetId":"N2","kind":"cross_link","label":"对比"}',
  '- {"op":"disconnect_nodes","sourceId":"N1","targetId":"N2"}',
  '- {"op":"convert_node_kind","nodeId":"N1","targetKind":"note|table|timeline_task"}',
  '- {"op":"set_root","nodeId":"N1","isRoot":true}',
  '- {"op":"organize_layout","scope":"workspace|group","rootNodeId":"N1"}',
  `Parent-child branch edges take NO label; keep cross_link labels concise: 2-4 Chinese characters (max ${MAX_EDGE_LABEL_CHARS} chars, e.g. 依赖, 约束, 对比, 触发).`,
  "Example execution-first 4-level atomic branch tree (pure-title hubs, optional concise leaf notes, unlabeled branch edges, labeled cross_link):",
  BRAINSTORM_OPS_MARKER,
  '{"op":"create_node","tempId":"t1","kind":"note","title":"Agent Harness 架构","isRoot":true}',
  '{"op":"create_node","tempId":"t2","kind":"note","title":"执行循环与工具","parentId":"t1"}',
  '{"op":"create_node","tempId":"t3","kind":"note","title":"上下文与记忆治理","parentId":"t1"}',
  '{"op":"create_node","tempId":"t4","kind":"note","title":"失败恢复机制","parentId":"t2"}',
  '{"op":"create_node","tempId":"t5","kind":"note","title":"最小权限沙箱","content":"写操作限定在非锁定节点与受控工作区，确保每轮均可一键原子撤回。","parentId":"t2"}',
  '{"op":"create_node","tempId":"t6","kind":"note","title":"同父幂等去重","content":"按父节点与规范化标题判重，截断重试时避免重复建卡。","parentId":"t4"}',
  '{"op":"create_node","tempId":"t7","kind":"note","title":"零进展防死循环护栏","parentId":"t4"}',
  '{"op":"create_node","tempId":"t8","kind":"note","title":"静态前缀缓存对齐","parentId":"t3"}',
  '{"op":"connect_nodes","sourceId":"t6","targetId":"t3","kind":"cross_link","label":"约束"}',
  BRAINSTORM_END_OPS_MARKER,
  BRAINSTORM_STEP_STATUS_DONE_MARKER,
  BRAINSTORM_CHAT_MARKER,
  "核心思路是先搭好分层主干与原子子节点，再按需沿具体分支继续深化。",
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
  /** Optional deterministic `<step_observation>` XML block appended to the trailing user message for multi-step continuity. */
  readonly stepObservation?: string | null;
  /** Maximum number of recent historical messages to include when uncompressed (default 20). */
  readonly maxHistoryTurns?: number;
  /** Optional L3 deterministic working memory compression overrides. */
  readonly workingMemory?: CompressBrainstormHistoryOptions;
}

function finiteBoundedInt(value: number | undefined, fallback: number, min = 0): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.floor(value));
}

/**
 * Builds Prompt-Caching-friendly Brainstorm messages:
 * 1. `system`: 100% static `BRAINSTORM_SYSTEM_PROMPT`.
 * 2. `history[0..N-1]`: byte-stable historical user/assistant turns (`cleanChatText` + concise
 *    `[画布变更: ...]` tag on assistant turns when present), with any leading `assistant` turns
 *    dropped, consecutive same-role turns coalesced, and strict `system?, user, assistant, ..., user`
 *    role alternation guaranteed (ZERO adjacent `user, user` or `assistant, assistant` turns).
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

  const hasExplicitMaxHistory =
    options.maxHistoryTurns !== undefined && Number.isFinite(options.maxHistoryTurns);
  const maxHistory = finiteBoundedInt(options.maxHistoryTurns, 20, 0);
  const history = options.history ?? [];

  let workingMemoryBlock: string | null = null;
  let effectiveHistory: readonly BrainstormHistoryTurn[] = [];

  if (maxHistory > 0 && history.length > 0) {
    const workingMemoryOptions: CompressBrainstormHistoryOptions | undefined =
      hasExplicitMaxHistory && options.workingMemory?.keepRecentTurns === undefined
        ? {
            ...options.workingMemory,
            keepRecentTurns: Math.min(
              DEFAULT_WORKING_MEMORY_KEEP_RECENT_TURNS,
              Math.floor(maxHistory / 2),
            ),
          }
        : options.workingMemory;
    const compressed = compressBrainstormHistory(history, workingMemoryOptions);
    workingMemoryBlock = compressed.workingMemoryBlock;
    if (workingMemoryBlock !== null) {
      effectiveHistory = hasExplicitMaxHistory
        ? compressed.recentHistory.slice(-maxHistory)
        : compressed.recentHistory;
    } else {
      effectiveHistory = history.slice(-maxHistory);
    }
  }

  const historyMessages: ContextMessage[] = [];
  for (const turn of effectiveHistory) {
    const cleanText = escapePromptControlTags(turn.content.trim());
    if (turn.role === "assistant") {
      const summary = escapePromptControlTags(turn.changeSummaryText?.trim() ?? "");
      const combined =
        summary.length > 0
          ? cleanText.length > 0
            ? `${cleanText}\n[画布变更: ${summary}]`
            : `[画布变更: ${summary}]`
          : cleanText;
      if (combined.length > 0) {
        historyMessages.push({ role: "assistant", content: combined });
      }
    } else if (cleanText.length > 0) {
      historyMessages.push({ role: "user", content: cleanText });
    }
  }

  let startIdx = 0;
  while (startIdx < historyMessages.length && historyMessages[startIdx]?.role === "assistant") {
    startIdx += 1;
  }

  // Coalesce consecutive same-role messages so history strictly alternates user, assistant, ...
  const normalizedHistory: ContextMessage[] = [];
  for (let i = startIdx; i < historyMessages.length; i += 1) {
    const msg = historyMessages[i];
    if (!msg) {
      continue;
    }
    const prev = normalizedHistory[normalizedHistory.length - 1];
    if (prev && prev.role === msg.role) {
      prev.content = `${prev.content}\n\n${msg.content}`;
    } else {
      normalizedHistory.push({ role: msg.role, content: msg.content });
    }
  }

  const safeCanvasState = escapePromptControlTags(options.canvasStatePrompt.trim());
  const safeUserMessage = escapePromptControlTags(options.userMessage.trim());
  const trimmedStepObs = options.stepObservation?.trim() ?? "";
  const finalUserBlock =
    trimmedStepObs.length > 0
      ? `<canvas_state>\n${safeCanvasState}\n</canvas_state>\n\n<user_message>\n${safeUserMessage}\n</user_message>\n\n${trimmedStepObs}`
      : `<canvas_state>\n${safeCanvasState}\n</canvas_state>\n\n<user_message>\n${safeUserMessage}\n</user_message>`;

  if (normalizedHistory.length === 0) {
    messages.push({
      role: "user",
      content:
        workingMemoryBlock !== null ? `${workingMemoryBlock}\n\n${finalUserBlock}` : finalUserBlock,
    });
    return messages;
  }

  if (workingMemoryBlock !== null) {
    const firstMsg = normalizedHistory[0];
    if (firstMsg) {
      firstMsg.content = `${workingMemoryBlock}\n\n${firstMsg.content}`;
    }
  }

  // Never emit adjacent [user, user]: if normalizedHistory ends with a user turn, merge it into the final user turn.
  const lastHist = normalizedHistory[normalizedHistory.length - 1];
  if (lastHist && lastHist.role === "user") {
    normalizedHistory.pop();
    for (const msg of normalizedHistory) {
      messages.push(msg);
    }
    messages.push({
      role: "user",
      content: `${lastHist.content}\n\n${finalUserBlock}`,
    });
    return messages;
  }

  for (const msg of normalizedHistory) {
    messages.push(msg);
  }
  messages.push({
    role: "user",
    content: finalUserBlock,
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
  /** Optional multi-step continuation signal emitted via `<!--STEP_STATUS: continue|done-->`. */
  readonly stepStatus: BrainstormStepStatusSignal | null;
  /** Optional raw `<!--STEP_INTENT-->` body when emitted before ops/chat. */
  readonly stepIntentRaw: string | null;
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

const FORBIDDEN_TABLE_CELL_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function normalizeTablePayloadForValidation(raw: unknown): unknown {
  if (!isPlainRecord(raw) || !Array.isArray(raw.columns) || !Array.isArray(raw.rows)) {
    return raw;
  }

  let hasArrayCells = false;
  for (const row of raw.rows) {
    if (isPlainRecord(row) && Array.isArray(row.cells)) {
      hasArrayCells = true;
      break;
    }
  }
  if (!hasArrayCells) {
    return raw;
  }

  const normalizedRows: unknown[] = [];
  for (const row of raw.rows) {
    if (!isPlainRecord(row)) {
      return null;
    }
    if (Array.isArray(row.cells)) {
      const cellsRecord = Object.create(null) as Record<string, string>;
      for (const entry of row.cells) {
        if (
          !isPlainRecord(entry) ||
          typeof entry.columnId !== "string" ||
          typeof entry.value !== "string"
        ) {
          return null;
        }
        const colId = entry.columnId.trim();
        if (colId.length === 0 || FORBIDDEN_TABLE_CELL_KEYS.has(colId)) {
          continue;
        }
        cellsRecord[colId] = entry.value;
      }
      normalizedRows.push({
        ...row,
        cells: cellsRecord,
      });
    } else {
      normalizedRows.push(row);
    }
  }

  return {
    ...raw,
    rows: normalizedRows,
  };
}

/**
 * Normalizes and validates an AI-supplied `TableData` payload (accepting both legacy
 * `Record<string, string>` row cells and v1.2 structured `Array<{ columnId, value }>` cells):
 * 1. Rejects non-TableData or 0-column tables.
 * 2. Deterministically remaps column IDs to `col-1..col-k` (and remaps row cell keys) so
 *    LLM-invented IDs such as `"token"` or `"secret"` never trigger secret-key detectors.
 * 3. Fits oversized tables to the 256 KiB UTF-8 JSON cap via `fitTableDataToByteCap` and
 *    verifies `isTableData(result) && isValidTableJson(JSON.stringify(result))`.
 */
export function sanitizeAiTableData(raw: unknown): TableData | null {
  const normalizedInput = normalizeTablePayloadForValidation(raw);
  if (!isTableData(normalizedInput) || normalizedInput.columns.length === 0) {
    return null;
  }

  const colIdMap = new Map<string, string>();
  const normalizedColumns: TableColumn[] = normalizedInput.columns.map((col, idx) => {
    const nextId = `col-${idx + 1}`;
    colIdMap.set(col.id, nextId);
    return {
      id: nextId,
      label: col.label,
      ...(col.align ? { align: col.align } : {}),
      ...(col.width !== undefined ? { width: col.width } : {}),
    };
  });

  const normalizedRows: TableRow[] = normalizedInput.rows.map((row) => {
    const nextCells: Record<string, string> = {};
    for (const [oldColId, cellVal] of Object.entries(row.cells)) {
      const mappedId = colIdMap.get(oldColId);
      if (mappedId !== undefined) {
        nextCells[mappedId] = cellVal;
      }
    }
    return {
      id: row.id,
      cells: nextCells,
    };
  });

  const normalizedTable: TableData = {
    columns: normalizedColumns,
    rows: normalizedRows,
    ...(normalizedInput.caption !== undefined ? { caption: normalizedInput.caption } : {}),
  };

  const fitted = fitTableDataToByteCap(normalizedTable);
  if (!fitted || fitted.columns.length === 0 || !isTableData(fitted)) {
    return null;
  }
  try {
    if (!isValidTableJson(JSON.stringify(fitted))) {
      return null;
    }
  } catch {
    return null;
  }
  return fitted;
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
    if (out.length < MAX_TIMELINE_ITEMS_PER_OP) {
      out.push({
        title: sliceUtf16Safe(item.title.trim(), MAX_TIMELINE_ITEM_TITLE_CHARS),
        ...(item.status !== undefined ? { status: item.status as TimelineTaskStatus } : {}),
        ...(item.priority !== undefined ? { priority: item.priority as TimelinePriority } : {}),
      });
    }
  }
  return out;
}

function normalizeTolerantRawOp(raw: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = { ...raw };
  const opName = normalized.op;

  // Node-targeted ops: map id / targetId -> nodeId
  if (
    opName === "update_node" ||
    opName === "delete_node" ||
    opName === "reparent_node" ||
    opName === "convert_node_kind" ||
    opName === "set_root"
  ) {
    if (normalized.nodeId === undefined || normalized.nodeId === null) {
      if (normalized.id !== undefined && normalized.id !== null) {
        normalized.nodeId = normalized.id;
      } else if (normalized.targetId !== undefined && normalized.targetId !== null) {
        normalized.nodeId = normalized.targetId;
      }
    }
  }

  // Edge ops: map from / sourceNodeId -> sourceId, to / targetNodeId -> targetId, type -> kind
  if (opName === "connect_nodes" || opName === "disconnect_nodes") {
    if (normalized.sourceId === undefined || normalized.sourceId === null) {
      if (normalized.from !== undefined && normalized.from !== null) {
        normalized.sourceId = normalized.from;
      } else if (normalized.sourceNodeId !== undefined && normalized.sourceNodeId !== null) {
        normalized.sourceId = normalized.sourceNodeId;
      }
    }
    if (normalized.targetId === undefined || normalized.targetId === null) {
      if (normalized.to !== undefined && normalized.to !== null) {
        normalized.targetId = normalized.to;
      } else if (normalized.targetNodeId !== undefined && normalized.targetNodeId !== null) {
        normalized.targetId = normalized.targetNodeId;
      }
    }
    if (opName === "connect_nodes") {
      if (
        (normalized.kind === undefined || normalized.kind === null) &&
        normalized.type !== undefined &&
        normalized.type !== null
      ) {
        normalized.kind = normalized.type;
      }
      if (normalized.label === null) {
        delete normalized.label;
      }
    }
  }

  // Field drift normalization for parentId / newParentId & kind
  if (opName === "create_node") {
    if (normalized.parentId === undefined && normalized.parent !== undefined) {
      normalized.parentId = normalized.parent;
    }
    if (typeof normalized.parentId === "string" && normalized.parentId.trim().length === 0) {
      normalized.parentId = null;
    }
    if (
      (normalized.kind === undefined || normalized.kind === null) &&
      normalized.type !== undefined &&
      normalized.type !== null
    ) {
      normalized.kind = normalized.type;
    }
    if (normalized.edgeLabel === null) {
      delete normalized.edgeLabel;
    }
    if (normalized.timelineItems === null) {
      delete normalized.timelineItems;
    }
  } else if (opName === "reparent_node") {
    if (normalized.newParentId === undefined) {
      if (normalized.parentId !== undefined) {
        normalized.newParentId = normalized.parentId;
      } else if (normalized.parent !== undefined) {
        normalized.newParentId = normalized.parent;
      }
    }
    if (typeof normalized.newParentId === "string" && normalized.newParentId.trim().length === 0) {
      normalized.newParentId = null;
    }
    if (normalized.edgeLabel === null) {
      delete normalized.edgeLabel;
    }
  }

  // Field drift normalization for keyPoints, content, table on create_node / update_node
  if (opName === "create_node" || opName === "update_node") {
    if (normalized.keyPoints === undefined || normalized.keyPoints === null) {
      if (normalized.summaryPoints !== undefined && normalized.summaryPoints !== null) {
        normalized.keyPoints = normalized.summaryPoints;
      } else if (normalized.bullets !== undefined && normalized.bullets !== null) {
        normalized.keyPoints = normalized.bullets;
      } else if (normalized.points !== undefined && normalized.points !== null) {
        normalized.keyPoints = normalized.points;
      }
    }
    if (normalized.keyPoints === null) {
      delete normalized.keyPoints;
    }

    // Map body / markdown / text -> content BEFORE stripping content: null
    if (normalized.content === undefined || normalized.content === null) {
      if (normalized.body !== undefined && normalized.body !== null) {
        normalized.content = normalized.body;
      } else if (normalized.markdown !== undefined && normalized.markdown !== null) {
        normalized.content = normalized.markdown;
      } else if (normalized.text !== undefined && normalized.text !== null) {
        normalized.content = normalized.text;
      }
    }
    if (normalized.content === null) {
      delete normalized.content;
    }

    if (normalized.table === null) {
      delete normalized.table;
    }
    if (normalized.sources === null) {
      delete normalized.sources;
    }
    if (normalized.timelineItems === null) {
      delete normalized.timelineItems;
    }
  }

  return normalized;
}

export function validateAndNormalizeGraphOp(
  rawInput: unknown,
  maxEdgeLabelChars: number = MAX_EDGE_LABEL_CHARS,
): { ok: true; op: GraphOp } | { ok: false; detail: string } {
  if (!isPlainRecord(rawInput) || typeof rawInput.op !== "string") {
    return { ok: false, detail: "Op must be a JSON object with string 'op' field" };
  }
  const raw = normalizeTolerantRawOp(rawInput);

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
      let sanitizedTable: TableData | undefined;
      if (raw.table !== undefined) {
        const fitted = sanitizeAiTableData(raw.table);
        if (fitted === null) {
          return {
            ok: false,
            detail:
              "create_node 'table' failed TableData schema, non-empty columns, or 256 KiB byte-cap validation",
          };
        }
        sanitizedTable = fitted;
      }
      let timelineItems: CreateNodeTimelineItemInput[] | undefined;
      if (raw.timelineItems !== undefined) {
        const normalized = normalizeTimelineItems(raw.timelineItems);
        if (normalized === null) {
          return { ok: false, detail: "create_node 'timelineItems' invalid" };
        }
        timelineItems = normalized;
      }
      let sources: NodeSourceCitation[] | undefined;
      if (raw.sources !== undefined) {
        if (!Array.isArray(raw.sources)) {
          return { ok: false, detail: "create_node 'sources' must be an array" };
        }
        const cleanedSources = sanitizeNodeSourceCitations(raw.sources);
        if (cleanedSources.length > 0) {
          sources = cleanedSources;
        }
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
          ...(sanitizedTable !== undefined ? { table: sanitizedTable } : {}),
          ...(timelineItems !== undefined ? { timelineItems } : {}),
          ...(sources !== undefined ? { sources } : {}),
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
      if (raw.title !== undefined && !isNonEmptyString(raw.title)) {
        return {
          ok: false,
          detail: "update_node 'title' must be a non-empty string when provided",
        };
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
      let sanitizedTable: TableData | undefined;
      if (raw.table !== undefined) {
        const fitted = sanitizeAiTableData(raw.table);
        if (fitted === null) {
          return {
            ok: false,
            detail:
              "update_node 'table' failed TableData schema, non-empty columns, or 256 KiB byte-cap validation",
          };
        }
        sanitizedTable = fitted;
      }
      let timelineItems: CreateNodeTimelineItemInput[] | undefined;
      if (raw.timelineItems !== undefined) {
        const normalized = normalizeTimelineItems(raw.timelineItems);
        if (normalized === null) {
          return { ok: false, detail: "update_node 'timelineItems' invalid" };
        }
        timelineItems = normalized;
      }
      let sources: NodeSourceCitation[] | undefined;
      if (raw.sources !== undefined) {
        if (!Array.isArray(raw.sources)) {
          return { ok: false, detail: "update_node 'sources' must be an array" };
        }
        const cleanedSources = sanitizeNodeSourceCitations(raw.sources);
        if (cleanedSources.length > 0) {
          sources = cleanedSources;
        }
      }
      if (
        raw.title === undefined &&
        raw.content === undefined &&
        keyPoints === undefined &&
        sanitizedTable === undefined &&
        timelineItems === undefined &&
        sources === undefined
      ) {
        return {
          ok: false,
          detail:
            "update_node requires at least one of title, content, keyPoints, table, timelineItems, or sources",
        };
      }
      return {
        ok: true,
        op: {
          op: "update_node",
          nodeId: raw.nodeId.trim(),
          ...(raw.mode !== undefined ? { mode: raw.mode } : {}),
          ...(raw.title !== undefined ? { title: raw.title.trim() } : {}),
          ...(raw.content !== undefined ? { content: raw.content } : {}),
          ...(keyPoints !== undefined ? { keyPoints } : {}),
          ...(sanitizedTable !== undefined ? { table: sanitizedTable } : {}),
          ...(timelineItems !== undefined ? { timelineItems } : {}),
          ...(sources !== undefined ? { sources } : {}),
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
      if (raw.scope === "group" && !isNonEmptyString(raw.rootNodeId)) {
        return {
          ok: false,
          detail: "organize_layout with scope 'group' requires a non-empty 'rootNodeId'",
        };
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

function isWhitespaceCharCode(code: number): boolean {
  return (
    code === 32 || // ' '
    code === 9 || // '\t'
    code === 10 || // '\n'
    code === 13 || // '\r'
    code === 11 || // '\v'
    code === 12 || // '\f'
    code === 0xa0 || // NBSP
    code === 0xfeff // BOM
  );
}

/** Linear O(N) removal of trailing ``` or ~~~ fence delimiters + preceding whitespace. */
function stripTrailingFence(text: string): string {
  const len = text.length;
  if (len < 3) {
    return text;
  }
  const lastCode = text.charCodeAt(len - 1);
  if (lastCode !== 96 /* '`' */ && lastCode !== 126 /* '~' */) {
    return text;
  }
  let end = len;
  while (end > 0 && text.charCodeAt(end - 1) === lastCode) {
    end -= 1;
  }
  if (len - end < 3) {
    return text;
  }
  while (end > 0 && isWhitespaceCharCode(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  return text.slice(0, end);
}

/** Linear O(N) removal of trailing commas and trailing whitespace. */
function stripTrailingCommasAndWhitespace(text: string): string {
  let end = text.length;
  while (end > 0 && isWhitespaceCharCode(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  let commaEnd = end;
  while (commaEnd > 0 && text.charCodeAt(commaEnd - 1) === 44 /* ',' */) {
    commaEnd -= 1;
  }
  if (commaEnd < end) {
    end = commaEnd;
    while (end > 0 && isWhitespaceCharCode(text.charCodeAt(end - 1))) {
      end -= 1;
    }
  }
  return end === text.length ? text : text.slice(0, end);
}

/** Linear O(N) removal of trailing `\n` characters. */
function stripTrailingNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 10 /* '\n' */) {
    end -= 1;
  }
  return end === text.length ? text : text.slice(0, end);
}

const MAX_DIAGNOSTIC_RAW_LINE_CHARS = 240;

function truncateDiagnosticRawLine(rawLine: string): string {
  return sliceUtf16Safe(rawLine, MAX_DIAGNOSTIC_RAW_LINE_CHARS);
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
  line = stripTrailingFence(line.replace(/^(?:`{3,}|~{3,})(?:jsonl|json)?\s*/i, "")).trim();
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
  line = stripTrailingCommasAndWhitespace(line).trim();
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
  const base = stripTrailingCommasAndWhitespace(rawFragment.trim());
  if (!base.startsWith("{")) {
    return null;
  }
  for (const suffix of ["}", "}}", "]}", "}]}"]) {
    try {
      const parsed: unknown = JSON.parse(`${base}${suffix}`);
      return { parsed, repaired: true };
    } catch {
      // Try next repair suffix.
    }
  }
  return null;
}

function resolveOptionalOpCap(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(0, Math.floor(value));
}

const STEP_STATUS_AT_START_RE = /^<!--\s*STEP_STATUS\s*:\s*(continue|done)\s*-->/i;
const STEP_STATUS_ANYWHERE_RE = /<!--\s*STEP_STATUS\s*:\s*(continue|done)\s*-->/i;
const STEP_STATUS_MAX_HOLD_CHARS = 40;

function matchStepStatusAt(
  text: string,
  index: number,
): { readonly status: BrainstormStepStatusSignal; readonly length: number } | null {
  if (text.charCodeAt(index) !== 60 /* '<' */) {
    return null;
  }
  const slice = text.slice(index, index + STEP_STATUS_MAX_HOLD_CHARS);
  const match = STEP_STATUS_AT_START_RE.exec(slice);
  if (!match?.[1]) {
    return null;
  }
  const normalized = match[1].toLowerCase();
  return {
    status: normalized === "continue" ? "continue" : "done",
    length: match[0].length,
  };
}

function findFirstStepStatus(text: string): {
  readonly index: number;
  readonly length: number;
  readonly status: BrainstormStepStatusSignal;
} | null {
  const match = STEP_STATUS_ANYWHERE_RE.exec(text);
  if (!match?.[1] || match.index === undefined) {
    return null;
  }
  const normalized = match[1].toLowerCase();
  return {
    index: match.index,
    length: match[0].length,
    status: normalized === "continue" ? "continue" : "done",
  };
}

function couldBePartialStepStatus(fragment: string): boolean {
  if (fragment.length === 0 || fragment.length >= STEP_STATUS_MAX_HOLD_CHARS) {
    return false;
  }
  if (!fragment.startsWith("<")) {
    return false;
  }
  const compact = fragment.replace(/\s+/g, "").toUpperCase();
  return (
    "<!--STEP_STATUS:CONTINUE-->".startsWith(compact) ||
    "<!--STEP_STATUS:DONE-->".startsWith(compact)
  );
}

type InternalParserPhase =
  | "detecting"
  | "in_step_intent"
  | "in_chat"
  | "in_ops"
  | "after_ops"
  | "done";

/**
 * Creates an incremental cross-model single-stream Brainstorm parser supporting BOTH classic order
 * (`<!--CHAT-->` -> `<!--GRAPH_OPS-->` -> `<!--END_OPS-->`) AND inverted order (`<!--STEP_INTENT-->`?
 * `<!--GRAPH_OPS-->` -> `<!--END_OPS-->` -> `<!--CHAT-->`), plus `<!--STEP_STATUS: continue|done-->`,
 * with all fault-tolerance & safety defenses.
 *
 * By default (`maxOpsPerTurn` / `maxCreatedPerTurn` omitted), imposes NO artificial low op/node
 * cap (`Infinity`); callers may pass explicit positive finite limits when desired.
 */
export function createBrainstormStreamParser(
  options: BrainstormStreamParserOptions = {},
): BrainstormStreamParser {
  const maxOpsPerTurn = resolveOptionalOpCap(options.maxOpsPerTurn);
  const maxCreatedPerTurn = resolveOptionalOpCap(options.maxCreatedPerTurn);
  const maxEdgeLabelChars = finiteBoundedInt(options.maxEdgeLabelChars, MAX_EDGE_LABEL_CHARS, 1);
  const detectMaxChars = finiteBoundedInt(
    options.detectMaxChars,
    BRAINSTORM_DETECT_MAX_CHARS,
    BRAINSTORM_OPS_MARKER.length,
  );
  const chatTailHoldChars = finiteBoundedInt(
    options.chatTailHoldChars,
    BRAINSTORM_CHAT_TAIL_HOLD_CHARS,
    BRAINSTORM_OPS_MARKER.length,
  );

  let internalPhase: InternalParserPhase = "detecting";
  let seenChat = false;
  let seenOps = false;
  let trailingCR = false;
  let stripLeadingChatNewline = false;
  let detectBuf = "";
  let stepIntentPending = "";
  let stepIntentRaw: string | null = null;
  let stepStatus: BrainstormStepStatusSignal | null = null;
  let chatPending = "";
  let chatText = "";
  let opsBuffer = "";
  let opsScanCursor = 0;
  let opsInString = false;
  let opsEscaped = false;
  let afterOpsPending = "";
  let deferredUnclosedTail: string | null = null;
  const ops: GraphOp[] = [];
  let createdCount = 0;
  const skippedOps: BrainstormParserDiagnostic[] = [];
  const diagnostics: BrainstormParserDiagnostic[] = [];

  let turnChatDelta = "";
  let turnNewOps: GraphOp[] = [];

  const getPublicPhase = (): BrainstormParserPhase => {
    if (internalPhase === "in_step_intent") {
      return "detecting";
    }
    if (internalPhase === "after_ops") {
      return "in_ops";
    }
    return internalPhase;
  };

  const emitChat = (text: string): void => {
    if (text.length === 0) {
      return;
    }
    chatText += text;
    turnChatDelta += text;
  };

  const recordSkipped = (diag: BrainstormParserDiagnostic): void => {
    const bounded: BrainstormParserDiagnostic = {
      ...diag,
      rawLine: truncateDiagnosticRawLine(diag.rawLine),
    };
    skippedOps.push(bounded);
    diagnostics.push(bounded);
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
        rawLine: truncateDiagnosticRawLine(rawLine),
      });
    }
    if (validated.op.op === "create_node") {
      createdCount += 1;
    }
    ops.push(validated.op);
    turnNewOps.push(validated.op);
  };

  const settleDeferredUnclosedTail = (allowRepair: boolean): void => {
    if (deferredUnclosedTail === null) {
      return;
    }
    const tail = deferredUnclosedTail;
    deferredUnclosedTail = null;
    if (allowRepair) {
      const repaired = tryRepairTrailingBraces(tail);
      if (repaired) {
        acceptParsedCandidate(repaired.parsed, tail, true);
        return;
      }
    }
    recordSkipped({
      reason: "malformed_json",
      rawLine: tail,
    });
  };

  const processOpsLine = (
    rawLine: string,
    allowBraceRepair: boolean,
    deferUnclosed = false,
  ): void => {
    const cleaned = stripDirtyLineDecorations(rawLine);
    if (cleaned.length === 0) {
      return;
    }

    // Any subsequent non-empty op line proves the previously deferred tail was NOT the final line.
    settleDeferredUnclosedTail(false);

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
      } else if (deferUnclosed) {
        deferredUnclosedTail = unclosedTail;
        return;
      }
      recordSkipped({
        reason: "malformed_json",
        rawLine: unclosedTail,
      });
    }
  };

  const feedAfterOps = (text: string, isFlush: boolean): void => {
    if (internalPhase !== "after_ops") {
      return;
    }
    afterOpsPending += text;

    while (afterOpsPending.length > 0) {
      const statusMatch = findFirstStepStatus(afterOpsPending);
      const chatIdx = !seenChat ? afterOpsPending.indexOf(BRAINSTORM_CHAT_MARKER) : -1;

      if (statusMatch !== null && (chatIdx === -1 || statusMatch.index < chatIdx)) {
        stepStatus = statusMatch.status;
        afterOpsPending = afterOpsPending.slice(statusMatch.index + statusMatch.length);
        continue;
      }

      if (chatIdx !== -1) {
        seenChat = true;
        const rest = afterOpsPending.slice(chatIdx + BRAINSTORM_CHAT_MARKER.length);
        afterOpsPending = "";
        internalPhase = "in_chat";
        stripLeadingChatNewline = true;
        feedInChat(rest, isFlush);
        return;
      }

      break;
    }

    if (isFlush) {
      afterOpsPending = "";
      internalPhase = "done";
      return;
    }

    // Keep only enough tail to catch chunk-split <!--CHAT--> or <!--STEP_STATUS:...-->
    if (afterOpsPending.length > STEP_STATUS_MAX_HOLD_CHARS) {
      afterOpsPending = afterOpsPending.slice(-STEP_STATUS_MAX_HOLD_CHARS);
    }
  };

  const processOpsBuffer = (isFlush: boolean): void => {
    if (internalPhase !== "in_ops") {
      return;
    }

    // Single-pass incremental quote/escape-aware scan over opsBuffer in O(L) total time:
    // handles complete NDJSON lines, inline/standalone <!--END_OPS-->, and <!--STEP_STATUS:...-->
    // outside JSON strings without re-scanning accumulated long lines on every chunk.
    let lineStart = 0;
    let i = opsScanCursor;
    const len = opsBuffer.length;

    while (i < len) {
      const ch = opsBuffer[i];
      if (ch === undefined) {
        break;
      }

      if (opsInString) {
        if (opsEscaped) {
          opsEscaped = false;
          i += 1;
          continue;
        }
        if (ch === "\\") {
          opsEscaped = true;
          i += 1;
          continue;
        }
        if (ch === '"') {
          opsInString = false;
          i += 1;
          continue;
        }
        if (ch === "\n") {
          // Raw newlines cannot appear inside valid JSON strings; reset so an unclosed quote
          // on one malformed line never swallows the real <!--END_OPS--> marker on a later line.
          opsInString = false;
          opsEscaped = false;
          const line = opsBuffer.slice(lineStart, i);
          lineStart = i + 1;
          processOpsLine(line, false, true);
          i += 1;
          continue;
        }
        i += 1;
        continue;
      }

      if (ch === '"') {
        opsInString = true;
        i += 1;
        continue;
      }

      if (ch === "<") {
        const remainingLen = len - i;
        if (
          remainingLen >= BRAINSTORM_END_OPS_MARKER.length &&
          opsBuffer.startsWith(BRAINSTORM_END_OPS_MARKER, i)
        ) {
          const beforeEnd = opsBuffer.slice(lineStart, i);
          const afterEnd = opsBuffer.slice(i + BRAINSTORM_END_OPS_MARKER.length);
          opsBuffer = "";
          opsScanCursor = 0;
          opsInString = false;
          opsEscaped = false;
          if (stripDirtyLineDecorations(beforeEnd).length > 0) {
            processOpsLine(beforeEnd, true, false);
          } else {
            settleDeferredUnclosedTail(true);
          }
          internalPhase = "after_ops";
          feedAfterOps(afterEnd, isFlush);
          return;
        }

        if (
          !seenChat &&
          remainingLen >= BRAINSTORM_CHAT_MARKER.length &&
          opsBuffer.startsWith(BRAINSTORM_CHAT_MARKER, i)
        ) {
          const beforeChat = opsBuffer.slice(lineStart, i);
          const afterChat = opsBuffer.slice(i + BRAINSTORM_CHAT_MARKER.length);
          opsBuffer = "";
          opsScanCursor = 0;
          opsInString = false;
          opsEscaped = false;
          if (stripDirtyLineDecorations(beforeChat).length > 0) {
            processOpsLine(beforeChat, true, false);
          } else {
            settleDeferredUnclosedTail(true);
          }
          seenChat = true;
          internalPhase = "in_chat";
          stripLeadingChatNewline = true;
          feedInChat(afterChat, isFlush);
          return;
        }

        const stepStatusMatch = matchStepStatusAt(opsBuffer, i);
        if (stepStatusMatch !== null) {
          stepStatus = stepStatusMatch.status;
          const beforeStatus = opsBuffer.slice(lineStart, i);
          if (stripDirtyLineDecorations(beforeStatus).length > 0) {
            processOpsLine(beforeStatus, true, false);
          }
          lineStart = i + stepStatusMatch.length;
          i = lineStart;
          continue;
        }

        const tailSlice = opsBuffer.slice(i);
        if (
          !isFlush &&
          (BRAINSTORM_END_OPS_MARKER.startsWith(tailSlice) ||
            (!seenChat && BRAINSTORM_CHAT_MARKER.startsWith(tailSlice)) ||
            couldBePartialStepStatus(tailSlice))
        ) {
          // Hold at `<` so a chunk-split <!--END_OPS-->, <!--CHAT-->, or <!--STEP_STATUS:...--> is detected once more bytes arrive.
          break;
        }
        i += 1;
        continue;
      }

      if (ch === "\n") {
        const line = opsBuffer.slice(lineStart, i);
        lineStart = i + 1;
        processOpsLine(line, false, true);
        i += 1;
        continue;
      }

      i += 1;
    }

    if (lineStart > 0) {
      opsBuffer = opsBuffer.slice(lineStart);
      opsScanCursor = Math.max(0, i - lineStart);
    } else {
      opsScanCursor = i;
    }

    if (isFlush) {
      const remaining = opsBuffer;
      opsBuffer = "";
      opsScanCursor = 0;
      opsInString = false;
      opsEscaped = false;
      if (stripDirtyLineDecorations(remaining).length > 0) {
        processOpsLine(remaining, true, false);
      } else {
        settleDeferredUnclosedTail(true);
      }
      internalPhase = "done";
    }
  };

  const feedInOps = (text: string): void => {
    if (internalPhase !== "in_ops" || text.length === 0) {
      return;
    }
    opsBuffer += text;
    processOpsBuffer(false);
  };

  const feedInChat = (text: string, isFlush: boolean): void => {
    if (internalPhase !== "in_chat") {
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

    let strippedTrailingStatus = false;
    while (chatPending.length > 0) {
      const opsMarkerIdx = !seenOps ? chatPending.indexOf(BRAINSTORM_OPS_MARKER) : -1;
      const statusMatch = findFirstStepStatus(chatPending);

      if (statusMatch !== null && (opsMarkerIdx === -1 || statusMatch.index < opsMarkerIdx)) {
        stepStatus = statusMatch.status;
        const beforeRaw = chatPending.slice(0, statusMatch.index);
        let afterRaw = chatPending.slice(statusMatch.index + statusMatch.length);
        if (afterRaw.startsWith("\n")) {
          afterRaw = afterRaw.slice(1);
        }
        const beforeClean = afterRaw.length === 0 ? stripTrailingNewlines(beforeRaw) : beforeRaw;
        chatPending = `${beforeClean}${afterRaw}`;
        strippedTrailingStatus = afterRaw.length === 0;
        continue;
      }

      if (opsMarkerIdx !== -1) {
        const beforeMarker = stripTrailingNewlines(chatPending.slice(0, opsMarkerIdx));
        emitChat(beforeMarker);
        let afterMarker = chatPending.slice(opsMarkerIdx + BRAINSTORM_OPS_MARKER.length);
        if (afterMarker.startsWith("\n")) {
          afterMarker = afterMarker.slice(1);
        }
        chatPending = "";
        seenOps = true;
        internalPhase = "in_ops";
        if (afterMarker.length > 0) {
          opsBuffer += afterMarker;
        }
        processOpsBuffer(isFlush);
        return;
      }

      break;
    }

    if (isFlush) {
      emitChat(strippedTrailingStatus ? stripTrailingNewlines(chatPending) : chatPending);
      chatPending = "";
      internalPhase = "done";
      return;
    }

    // Hold enough trailing chars so neither <!--GRAPH_OPS--> nor <!--STEP_STATUS: ...--> can leak.
    // When `<` is inside the tail window, also walk backward over immediately preceding contiguous
    // `\n` chars so 1-char streaming and whole-string parsing strip pre-marker newlines identically.
    const maxHold = Math.max(chatTailHoldChars, STEP_STATUS_MAX_HOLD_CHARS);
    const searchStart = Math.max(0, chatPending.length - maxHold);
    const ltIdx = chatPending.indexOf("<", searchStart);
    let holdStart = chatPending.length - chatTailHoldChars;
    if (ltIdx !== -1) {
      let adjustedLt = ltIdx;
      while (adjustedLt > 0 && chatPending.charCodeAt(adjustedLt - 1) === 10 /* '\n' */) {
        adjustedLt -= 1;
      }
      holdStart = Math.min(holdStart, adjustedLt);
    }
    const effectiveHoldLen = chatPending.length - Math.max(0, holdStart);

    if (chatPending.length > effectiveHoldLen) {
      const emitLen = chatPending.length - effectiveHoldLen;
      const toEmit = sliceUtf16Safe(chatPending, emitLen);
      if (toEmit.length > 0) {
        emitChat(toEmit);
        chatPending = chatPending.slice(toEmit.length);
      }
    }
  };

  const extractStepStatusFromIntentBody = (rawText: string): string => {
    let cleaned = rawText;
    let statusMatch = findFirstStepStatus(cleaned);
    while (statusMatch !== null) {
      stepStatus = statusMatch.status;
      cleaned = `${cleaned.slice(0, statusMatch.index)}${cleaned.slice(statusMatch.index + statusMatch.length)}`;
      statusMatch = findFirstStepStatus(cleaned);
    }
    return sliceUtf16Safe(cleaned.trim(), BRAINSTORM_STEP_INTENT_MAX_CHARS);
  };

  const feedInStepIntent = (text: string, isFlush: boolean): void => {
    if (internalPhase !== "in_step_intent") {
      return;
    }
    const prevLen = stepIntentPending.length;
    stepIntentPending += text;

    // Incremental O(L) scan over only the newly arrived window + marker overlap
    const markerOverlap = Math.max(BRAINSTORM_OPS_MARKER.length, BRAINSTORM_CHAT_MARKER.length);
    const scanStart = Math.max(0, prevLen - markerOverlap);
    const opsIdx = stepIntentPending.indexOf(BRAINSTORM_OPS_MARKER, scanStart);
    const chatIdx = stepIntentPending.indexOf(BRAINSTORM_CHAT_MARKER, scanStart);

    if (opsIdx !== -1 && (chatIdx === -1 || opsIdx < chatIdx)) {
      const raw = extractStepStatusFromIntentBody(stepIntentPending.slice(0, opsIdx));
      stepIntentRaw = raw.length > 0 ? raw : null;
      let rest = stepIntentPending.slice(opsIdx + BRAINSTORM_OPS_MARKER.length);
      if (rest.startsWith("\n")) {
        rest = rest.slice(1);
      }
      stepIntentPending = "";
      seenOps = true;
      internalPhase = "in_ops";
      if (rest.length > 0) {
        opsBuffer += rest;
      }
      processOpsBuffer(isFlush);
      return;
    }

    if (chatIdx !== -1) {
      const raw = extractStepStatusFromIntentBody(stepIntentPending.slice(0, chatIdx));
      stepIntentRaw = raw.length > 0 ? raw : null;
      const rest = stepIntentPending.slice(chatIdx + BRAINSTORM_CHAT_MARKER.length);
      stepIntentPending = "";
      seenChat = true;
      internalPhase = "in_chat";
      stripLeadingChatNewline = true;
      feedInChat(rest, isFlush);
      return;
    }

    // 4 KiB buffer cap: an unclosed/malformed <!--STEP_INTENT--> never swallows the stream or causes O(N^2) work.
    if (stepIntentPending.length > BRAINSTORM_STEP_INTENT_MAX_CHARS) {
      const cut = Math.max(0, BRAINSTORM_STEP_INTENT_MAX_CHARS - markerOverlap);
      const raw = extractStepStatusFromIntentBody(stepIntentPending.slice(0, cut));
      stepIntentRaw = raw.length > 0 ? raw : null;
      const overflowTail = stepIntentPending.slice(cut);
      stepIntentPending = "";
      seenChat = true;
      internalPhase = "in_chat";
      feedInChat(overflowTail, isFlush);
      return;
    }

    if (isFlush) {
      const raw = extractStepStatusFromIntentBody(stepIntentPending);
      stepIntentRaw = raw.length > 0 ? raw : null;
      stepIntentPending = "";
      internalPhase = "done";
    }
  };

  const feedDetecting = (text: string, isFlush: boolean): void => {
    detectBuf += text;

    while (internalPhase === "detecting") {
      const leadingWsLen = detectBuf.length - detectBuf.trimStart().length;
      const trimmed = detectBuf.slice(leadingWsLen);

      if (trimmed.startsWith(BRAINSTORM_STEP_INTENT_MARKER)) {
        let rest = trimmed.slice(BRAINSTORM_STEP_INTENT_MARKER.length);
        if (rest.startsWith("\n")) {
          rest = rest.slice(1);
        }
        detectBuf = "";
        internalPhase = "in_step_intent";
        feedInStepIntent(rest, isFlush);
        return;
      }

      const statusMatch = matchStepStatusAt(trimmed, 0);
      if (statusMatch !== null) {
        stepStatus = statusMatch.status;
        let rest = trimmed.slice(statusMatch.length);
        if (rest.startsWith("\n")) {
          rest = rest.slice(1);
        }
        detectBuf = rest;
        if (rest.length === 0 && isFlush) {
          internalPhase = "done";
          return;
        }
        continue;
      }

      if (trimmed.startsWith(BRAINSTORM_CHAT_MARKER)) {
        const rest = trimmed.slice(BRAINSTORM_CHAT_MARKER.length);
        detectBuf = "";
        seenChat = true;
        internalPhase = "in_chat";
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
        seenOps = true;
        internalPhase = "in_ops";
        opsBuffer += rest;
        processOpsBuffer(isFlush);
        return;
      }

      const couldBeMarker =
        trimmed.length === 0 ||
        BRAINSTORM_CHAT_MARKER.startsWith(trimmed) ||
        BRAINSTORM_OPS_MARKER.startsWith(trimmed) ||
        BRAINSTORM_STEP_INTENT_MARKER.startsWith(trimmed) ||
        couldBePartialStepStatus(trimmed);

      const effectiveDetectLimit = trimmed.startsWith("<")
        ? Math.max(detectMaxChars, STEP_STATUS_MAX_HOLD_CHARS)
        : detectMaxChars;

      if (!couldBeMarker || trimmed.length >= effectiveDetectLimit || isFlush) {
        const fullBuf = detectBuf;
        detectBuf = "";
        seenChat = true;
        internalPhase = "in_chat";
        feedInChat(fullBuf, isFlush);
      }
      return;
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
    phase: getPublicPhase(),
    chatText,
    chatDelta: turnChatDelta,
    ops: [...ops],
    newOps: [...turnNewOps],
    skippedOps: [...skippedOps],
    diagnostics: [...diagnostics],
    stepStatus,
    stepIntentRaw,
    done: internalPhase === "done",
  });

  const push = (chunk: string): BrainstormStreamSnapshot => {
    turnChatDelta = "";
    turnNewOps = [];
    if (internalPhase === "done" || chunk.length === 0) {
      return buildSnapshot();
    }

    const normalized = normalizeChunkNewlines(chunk);
    if (normalized.length === 0) {
      return buildSnapshot();
    }

    if (internalPhase === "detecting") {
      feedDetecting(normalized, false);
    } else if (internalPhase === "in_step_intent") {
      feedInStepIntent(normalized, false);
    } else if (internalPhase === "in_chat") {
      feedInChat(normalized, false);
    } else if (internalPhase === "in_ops") {
      feedInOps(normalized);
    } else if (internalPhase === "after_ops") {
      feedAfterOps(normalized, false);
    }

    return buildSnapshot();
  };

  const flush = (): BrainstormStreamSnapshot => {
    turnChatDelta = "";
    turnNewOps = [];
    if (internalPhase === "done") {
      return buildSnapshot();
    }

    const pendingCr = trailingCR ? "\n" : "";
    trailingCR = false;

    if (internalPhase === "detecting") {
      feedDetecting(pendingCr, true);
    } else if (internalPhase === "in_step_intent") {
      feedInStepIntent(pendingCr, true);
    } else if (internalPhase === "in_chat") {
      feedInChat(pendingCr, true);
    } else if (internalPhase === "in_ops") {
      if (pendingCr.length > 0) {
        opsBuffer += pendingCr;
      }
      processOpsBuffer(true);
    } else if (internalPhase === "after_ops") {
      feedAfterOps(pendingCr, true);
    }

    return buildSnapshot();
  };

  return {
    push,
    flush,
    finish: flush,
    getSnapshot: () => ({
      phase: getPublicPhase(),
      chatText,
      chatDelta: "",
      ops: [...ops],
      newOps: [],
      skippedOps: [...skippedOps],
      diagnostics: [...diagnostics],
      stepStatus,
      stepIntentRaw,
      done: internalPhase === "done",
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
