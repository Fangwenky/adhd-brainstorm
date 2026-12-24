import { clampUtf16Safe } from "../graph/tableClamp.js";
import { escapePromptControlTags } from "./promptTags.js";

export const DEFAULT_WORKING_MEMORY_COMPRESS_THRESHOLD_TURNS = 8;
export const DEFAULT_WORKING_MEMORY_COMPRESS_THRESHOLD_CHARS = 6_000;
export const DEFAULT_WORKING_MEMORY_KEEP_RECENT_TURNS = 6;
export const DEFAULT_WORKING_MEMORY_MAX_CHARS = 1_500;

export interface WorkingMemoryHistoryTurn {
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly changeSummaryText?: string | null;
}

export interface CompressBrainstormHistoryOptions {
  /** Conversational turn-pair threshold before compression triggers (default 8). */
  readonly compressThresholdTurns?: number;
  /** Older-history character count threshold before compression triggers (default 6_000). */
  readonly compressThresholdChars?: number;
  /** Number of latest conversational turns to preserve verbatim for Prompt Caching (default 6). */
  readonly keepRecentTurns?: number;
  /** Hard UTF-16 safe character cap on the emitted `<working_memory>` block (default 1_500). */
  readonly maxChars?: number;
}

export interface CompressedBrainstormHistory<
  T extends WorkingMemoryHistoryTurn = WorkingMemoryHistoryTurn,
> {
  readonly workingMemoryBlock: string | null;
  readonly recentHistory: readonly T[];
  readonly compressedTurnCount: number;
  readonly initialGoal: string | null;
  readonly userPreferences: readonly string[];
  readonly completedMilestones: readonly string[];
}

interface ConversationalTurnUnit<T extends WorkingMemoryHistoryTurn> {
  readonly turnNumber: number;
  readonly messages: T[];
}

const PREFERENCE_DIRECTIVE_PATTERN =
  /(?:保持|简洁|简短|精简|详细|充实|展开|拆解|细分|分层|树状|子节点|纯标题|堆字|不要|别|禁止|避免|只|仅|用中文|用英文|重点|聚焦|风格|格式|层级|深度|表格|时间线|控制|限制|偏好|约束|要求|必须|\b(?:keep|concise|brief|detailed|avoid|don't|do not|never|only|focus on|in english|in chinese|format|style|depth|prefer|constraint|must|should|subnode|child\s+nodes?|branch\s+tree|title[- ]?only)\b)/i;

function finiteBoundedInt(value: number | undefined, fallback: number, min = 0): number {
  if (value === undefined || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(min, Math.floor(value));
}

function sanitizeInline(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateSafe(text: string, maxChars: number): string {
  const limit = Math.max(0, Math.floor(maxChars));
  if (limit === 0) {
    return "";
  }
  if (text.length <= limit) {
    return text;
  }
  if (limit === 1) {
    return "…";
  }
  return `${clampUtf16Safe(text, limit - 1).trimEnd()}…`;
}

/**
 * Escapes open & close delimiter XML tags used in Brainstorm prompts so user/assistant history
 * can never break out of `<working_memory>`, `<canvas_state>`, `<user_message>`, or `<step_observation>`.
 */
export function escapeWorkingMemoryXmlTags(text: string): string {
  return escapePromptControlTags(text);
}

function groupHistoryIntoTurnUnits<T extends WorkingMemoryHistoryTurn>(
  history: readonly T[],
): ConversationalTurnUnit<T>[] {
  const units: ConversationalTurnUnit<T>[] = [];
  let current: ConversationalTurnUnit<T> | null = null;

  for (const msg of history) {
    if (msg.role === "user") {
      current = { turnNumber: units.length + 1, messages: [msg] };
      units.push(current);
    } else if (current !== null) {
      current.messages.push(msg);
    } else {
      // Orphan leading assistant turn
      const orphan: ConversationalTurnUnit<T> = { turnNumber: units.length + 1, messages: [msg] };
      units.push(orphan);
    }
  }

  return units;
}

function measureUnitChars<T extends WorkingMemoryHistoryTurn>(
  units: readonly ConversationalTurnUnit<T>[],
): number {
  let total = 0;
  for (const unit of units) {
    for (const msg of unit.messages) {
      total += msg.content.length;
      if (msg.changeSummaryText) {
        total += msg.changeSummaryText.length;
      }
    }
  }
  return total;
}

function extractUserPreferences<T extends WorkingMemoryHistoryTurn>(
  olderUnits: readonly ConversationalTurnUnit<T>[],
): string[] {
  const prefs: string[] = [];
  const seen = new Set<string>();

  for (const unit of olderUnits) {
    for (const msg of unit.messages) {
      if (msg.role !== "user") {
        continue;
      }
      const clauses = msg.content.split(/[。！？.!?\n;；]+/);
      for (const rawClause of clauses) {
        const cleaned = sanitizeInline(rawClause);
        if (cleaned.length < 3 || !PREFERENCE_DIRECTIVE_PATTERN.test(cleaned)) {
          continue;
        }
        const safe = truncateSafe(escapeWorkingMemoryXmlTags(cleaned), 110);
        const key = safe.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          prefs.push(safe);
          if (prefs.length >= 6) {
            return prefs;
          }
        }
      }
    }
  }

  return prefs;
}

function extractCompletedMilestones<T extends WorkingMemoryHistoryTurn>(
  olderUnits: readonly ConversationalTurnUnit<T>[],
): string[] {
  const all: string[] = [];

  for (const unit of olderUnits) {
    const userText = unit.messages
      .filter((m) => m.role === "user")
      .map((m) => sanitizeInline(m.content))
      .filter((t) => t.length > 0)
      .join(" / ");
    const assistantChanges = unit.messages
      .filter((m) => m.role === "assistant")
      .map((m) => sanitizeInline(m.changeSummaryText ?? ""))
      .filter((t) => t.length > 0);
    const assistantText = unit.messages
      .filter((m) => m.role === "assistant")
      .map((m) => sanitizeInline(m.content))
      .filter((t) => t.length > 0)
      .join(" ");

    const topic = userText.length > 0 ? truncateSafe(escapeWorkingMemoryXmlTags(userText), 48) : "";
    const outcome =
      assistantChanges.length > 0
        ? truncateSafe(escapeWorkingMemoryXmlTags(assistantChanges.join("; ")), 64)
        : assistantText.length > 0
          ? truncateSafe(escapeWorkingMemoryXmlTags(assistantText), 64)
          : "";

    if (topic.length === 0 && outcome.length === 0) {
      continue;
    }
    const line =
      topic.length > 0 && outcome.length > 0
        ? `T${unit.turnNumber}: ${topic} → ${outcome}`
        : topic.length > 0
          ? `T${unit.turnNumber}: ${topic}`
          : `T${unit.turnNumber}: ${outcome}`;
    all.push(line);
  }

  if (all.length <= 10) {
    return all;
  }
  return [...all.slice(0, 2), `... (${all.length - 10} earlier turns omitted)`, ...all.slice(-8)];
}

function renderWorkingMemoryBlock(
  initialGoal: string | null,
  userPreferences: readonly string[],
  completedMilestones: readonly string[],
): string {
  const lines: string[] = [];
  if (initialGoal && initialGoal.length > 0) {
    lines.push(`initial_goal: ${initialGoal}`);
  }
  if (userPreferences.length > 0) {
    lines.push("user_preferences:");
    for (const pref of userPreferences) {
      lines.push(`- ${pref}`);
    }
  }
  if (completedMilestones.length > 0) {
    lines.push("completed_milestones:");
    for (const milestone of completedMilestones) {
      lines.push(`- ${milestone}`);
    }
  }
  return `<working_memory>\n${lines.join("\n")}\n</working_memory>`;
}

function fitWorkingMemoryToMaxChars(
  initialGoal: string | null,
  userPreferences: readonly string[],
  completedMilestones: readonly string[],
  maxChars: number,
): string {
  const cap = Math.max(1, Math.floor(maxChars));
  let goal = initialGoal;
  const prefs = [...userPreferences];
  const milestones = [...completedMilestones];

  let rendered = renderWorkingMemoryBlock(goal, prefs, milestones);
  if (rendered.length <= cap) {
    return rendered;
  }

  // 1. Trim older middle milestones first (keep initial & latest progress)
  while (milestones.length > 1 && rendered.length > cap) {
    milestones.shift();
    rendered = renderWorkingMemoryBlock(goal, prefs, milestones);
  }
  if (rendered.length <= cap) {
    return rendered;
  }

  // 2. Trim excess preferences
  while (prefs.length > 1 && rendered.length > cap) {
    prefs.pop();
    rendered = renderWorkingMemoryBlock(goal, prefs, milestones);
  }
  if (rendered.length <= cap) {
    return rendered;
  }

  // 3. Shorten remaining milestone / preference / goal
  if (milestones.length > 0) {
    milestones.length = 0;
    rendered = renderWorkingMemoryBlock(goal, prefs, milestones);
    if (rendered.length <= cap) {
      return rendered;
    }
  }
  if (prefs.length > 0) {
    prefs.length = 0;
    rendered = renderWorkingMemoryBlock(goal, prefs, milestones);
    if (rendered.length <= cap) {
      return rendered;
    }
  }

  const openTag = "<working_memory>\n";
  const closeTag = "\n</working_memory>";
  const wrapperLen = openTag.length + closeTag.length;
  if (cap <= wrapperLen) {
    return clampUtf16Safe(rendered, cap);
  }

  const innerBudget = cap - wrapperLen;
  if (goal) {
    const prefix = "initial_goal: ";
    const goalRoom = Math.max(0, innerBudget - prefix.length);
    goal = truncateSafe(goal, goalRoom);
    rendered = renderWorkingMemoryBlock(goal, [], []);
    if (rendered.length <= cap) {
      return rendered;
    }
  }

  const inner = rendered.slice(openTag.length, rendered.length - closeTag.length);
  return `${openTag}${truncateSafe(inner, innerBudget)}${closeTag}`;
}

/**
 * Pure, zero-LLM-cost L3 deterministic working memory compression for Brainstorm chat history.
 *
 * - Keeps the latest `keepRecentTurns` (default 6) conversational turns verbatim so Prompt Caching
 *   prefix breakpoints stay byte-stable.
 * - Triggers ONLY when `turnCount > compressThresholdTurns` (default 8) OR older history exceeds
 *   `compressThresholdChars` (default 6_000) while there is at least 1 older turn to compress.
 * - Escapes XML delimiter tags and guarantees UTF-16 safe output `<= maxChars` (default 1_500).
 */
export function compressBrainstormHistory<T extends WorkingMemoryHistoryTurn>(
  history: readonly T[],
  options: CompressBrainstormHistoryOptions = {},
): CompressedBrainstormHistory<T> {
  const compressThresholdTurns = finiteBoundedInt(
    options.compressThresholdTurns,
    DEFAULT_WORKING_MEMORY_COMPRESS_THRESHOLD_TURNS,
    1,
  );
  const compressThresholdChars = finiteBoundedInt(
    options.compressThresholdChars,
    DEFAULT_WORKING_MEMORY_COMPRESS_THRESHOLD_CHARS,
    1,
  );
  const keepRecentTurns = finiteBoundedInt(
    options.keepRecentTurns,
    DEFAULT_WORKING_MEMORY_KEEP_RECENT_TURNS,
    0,
  );
  const maxChars = finiteBoundedInt(options.maxChars, DEFAULT_WORKING_MEMORY_MAX_CHARS, 1);

  if (history.length === 0) {
    return {
      workingMemoryBlock: null,
      recentHistory: [],
      compressedTurnCount: 0,
      initialGoal: null,
      userPreferences: [],
      completedMilestones: [],
    };
  }

  const turnUnits = groupHistoryIntoTurnUnits(history);
  const splitIdx = Math.max(0, turnUnits.length - keepRecentTurns);
  const olderUnits = turnUnits.slice(0, splitIdx);
  const recentUnits = turnUnits.slice(splitIdx);

  const olderChars = measureUnitChars(olderUnits);
  const shouldCompress =
    olderUnits.length > 0 &&
    (turnUnits.length > compressThresholdTurns || olderChars > compressThresholdChars);

  if (!shouldCompress) {
    return {
      workingMemoryBlock: null,
      recentHistory: history,
      compressedTurnCount: 0,
      initialGoal: null,
      userPreferences: [],
      completedMilestones: [],
    };
  }

  // Extract initial_goal from the earliest non-empty user message in olderUnits
  let initialGoal: string | null = null;
  for (const unit of olderUnits) {
    for (const msg of unit.messages) {
      if (msg.role === "user") {
        const cleaned = sanitizeInline(msg.content);
        if (cleaned.length > 0) {
          initialGoal = truncateSafe(escapeWorkingMemoryXmlTags(cleaned), 220);
          break;
        }
      }
    }
    if (initialGoal !== null) {
      break;
    }
  }

  const userPreferences = extractUserPreferences(olderUnits);
  const completedMilestones = extractCompletedMilestones(olderUnits);
  if (initialGoal === null && userPreferences.length === 0 && completedMilestones.length === 0) {
    return {
      workingMemoryBlock: null,
      recentHistory: history,
      compressedTurnCount: 0,
      initialGoal: null,
      userPreferences: [],
      completedMilestones: [],
    };
  }
  const workingMemoryBlock = fitWorkingMemoryToMaxChars(
    initialGoal,
    userPreferences,
    completedMilestones,
    maxChars,
  );

  const recentHistory: T[] = [];
  for (const unit of recentUnits) {
    for (const msg of unit.messages) {
      recentHistory.push(msg);
    }
  }

  return {
    workingMemoryBlock,
    recentHistory,
    compressedTurnCount: olderUnits.length,
    initialGoal,
    userPreferences,
    completedMilestones,
  };
}
