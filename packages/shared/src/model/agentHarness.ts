import type {
  BrainstormAppliedSummary,
  BrainstormRemainingTarget,
  BrainstormStepReasonCode,
  BrainstormStepStatus,
  BrainstormStepSummary,
  BrainstormSuggestedAction,
  GraphOpSkippedEntry,
} from "../graph/graphOps.js";
import type { WorkspaceGraphSnapshot } from "../graph/graphSnapshot.js";
import { clampUtf16Safe } from "../graph/tableClamp.js";
import { type CanvasEdge, type CanvasNode, isNoteLikeKind } from "../schema/domain.js";
import type { BrainstormStepStatusSignal } from "./brainstormStream.js";
import { escapePromptControlTags } from "./promptTags.js";

export type BrainstormIntentKind = "fast_path" | "expand_children" | "enrich_content";

export interface ClassifyBrainstormIntentOptions {
  readonly referencedNodeIds?: readonly string[];
  readonly explicitTargetNodeIds?: readonly string[];
}

export interface PlannedBrainstormStep {
  readonly step: number;
  readonly id: string;
  readonly goal: string;
  readonly targetNodeIds: readonly string[];
  readonly targetTitles: readonly string[];
  readonly status: BrainstormStepStatus;
}

export interface PlanBrainstormStepsOptions {
  readonly userPrompt?: string;
  readonly explicitTargetNodeIds?: readonly string[];
  readonly nodeTitleById?: ReadonlyMap<string, string> | Readonly<Record<string, string>>;
  /** Optional explicit batch size override; defaults to balanced 2–3 targets per step. */
  readonly batchSize?: number;
  /** Optional explicit step limit ONLY when caller/test supplies one; defaults to unlimited (Infinity). */
  readonly maxSteps?: number;
}

export const BULLET_HOARDING_MIN_KEY_POINTS = 3;
export const BULLET_HOARDING_MIN_LIST_ITEMS = 3;

export type IntentDriftKind = "update_only_no_create" | "bullet_hoarding";

export interface BulletHoardingNodeSignal {
  readonly nodeId: string;
  readonly alias?: string;
  readonly title: string;
  readonly op: "create_node" | "update_node";
  readonly isHub: boolean;
  readonly keyPointsCount: number;
  readonly markdownListItemCount: number;
  readonly contentChars: number;
  readonly childNodesCreatedInStep: number;
}

export interface StepAppliedMutationRecord {
  readonly op: "create_node" | "update_node";
  readonly nodeId: string;
  readonly parentId?: string | null;
  readonly keyPoints?: readonly string[];
  readonly content?: string;
}

export interface AnalyzeBulletHoardingInput {
  readonly mutations: readonly StepAppliedMutationRecord[];
  readonly postStepNodes: readonly CanvasNode[];
  readonly postStepEdges: readonly CanvasEdge[];
  readonly preStepHubNodeIds?: ReadonlySet<string>;
  readonly expansionTargetNodeIds?: readonly string[];
  readonly realIdToAlias?: Readonly<Record<string, string>>;
}

export interface DetectIntentDriftOptions {
  readonly userPrompt?: string;
}

export interface HarnessStepOutcome {
  readonly createdNodes: number;
  readonly updatedNodes: number;
  readonly createdEdges: number;
  readonly deletedNodes: number;
  readonly deletedEdges?: number;
  readonly skippedOps: number;
  readonly finishReason: "stop" | "length" | "aborted";
  /** Optional per-step bullet/list hoarding signals detected from applied ops and graph topology. */
  readonly bulletHoardingNodes?: readonly BulletHoardingNodeSignal[];
}

export interface IntentDriftResult {
  readonly drifted: boolean;
  readonly kind?: IntentDriftKind;
  readonly warning: string | null;
  readonly offendingNodes?: readonly BulletHoardingNodeSignal[];
}

export interface StepObservationCreatedNode {
  readonly alias: string;
  readonly title: string;
}

export interface StepObservationTarget {
  readonly nodeId: string;
  readonly alias: string;
  readonly title: string;
}

export interface BuildStepObservationInput {
  readonly step: number;
  readonly totalPlannedSteps?: number;
  readonly finishReason: "stop" | "length" | "aborted";
  readonly outcome: HarnessStepOutcome;
  readonly createdNodes?: readonly StepObservationCreatedNode[];
  readonly skippedEntries?: readonly GraphOpSkippedEntry[];
  readonly intentDrift?: IntentDriftResult;
  readonly remainingTargets?: readonly StepObservationTarget[];
  readonly nextBatchTargets?: readonly StepObservationTarget[];
  readonly directive?: string;
  readonly availableAliasesHint?: readonly string[];
  readonly intent?: BrainstormIntentKind;
}

export type HarnessStopReason =
  | "completed"
  | "aborted"
  | "error"
  | "truncated"
  | "intent_drift"
  | "all_skipped"
  | "stalled"
  | "max_steps";

export interface DecideNextHarnessActionInput {
  readonly step: number;
  readonly intent: BrainstormIntentKind;
  readonly outcome: HarnessStepOutcome;
  readonly stepStatus: BrainstormStepStatusSignal | null;
  readonly intentDrift: IntentDriftResult;
  readonly currentBatchTargetIds: readonly string[];
  readonly unresolvedCurrentBatchTargetIds: readonly string[];
  readonly remainingTargetIds: readonly string[];
  readonly consecutiveZeroProgressSteps: number;
  readonly driftRepairCountOnBatch: number;
  readonly truncationRetryCountOnBatch: number;
  readonly aborted: boolean;
  readonly fatalError: boolean;
  /**
   * Number of previously un-enriched empty-body nodes substantively enriched in THIS step
   * (used for monotonic progress verification on `"enrich_content"` when `remainingTargetIds` is empty).
   */
  readonly newlyEnrichedNodeCount?: number;
  /** Cumulative net node delta (`created - deleted`) across the turn including this step. */
  readonly cumulativeNetNodeGrowth?: number;
  /** Highest net node delta (`created - deleted`) reached BEFORE this step. */
  readonly highWaterNetNodeGrowth?: number;
  /** Optional explicit step limit ONLY when caller/test supplies one; defaults to unlimited (Infinity). */
  readonly maxSteps?: number;
  /** Optional explicit batch size override; defaults to balanced 2–3 targets per step. */
  readonly batchSize?: number;
  /** Consecutive zero-progress steps before pathological stall guard stops (default 2). */
  readonly stallGuardLimit?: number;
}

export type HarnessNextAction =
  | {
      readonly action: "converge";
      readonly stopReason: HarnessStopReason;
      readonly nextZeroProgressCount: number;
    }
  | {
      readonly action: "repair_step";
      readonly reason: "intent_drift";
      readonly targetNodeIds: readonly string[];
      readonly nextZeroProgressCount: number;
    }
  | {
      readonly action: "continue_step";
      readonly reason: "truncated" | "model_continue";
      readonly targetNodeIds: readonly string[];
      readonly nextZeroProgressCount: number;
    }
  | {
      readonly action: "next_batch_step";
      readonly targetNodeIds: readonly string[];
      readonly nextZeroProgressCount: number;
    };

export interface BuildHonestFactSummaryOptions {
  readonly intent?: BrainstormIntentKind;
  readonly status: "completed" | "aborted" | "error";
  readonly stopReason?: HarnessStopReason;
  readonly errorMessage?: string;
  /** Optional v0.8 breakdown: cross-branch horizontal links created during this turn. */
  readonly createdCrossLinks?: number;
  /** Optional v0.8 breakdown: leaf nodes that received concise note supplements during this turn. */
  readonly enrichedLeafNodes?: number;
  /** Optional v0.8 signal: whether bullet-hoarding drift remained unresolved at turn end. */
  readonly bulletHoardingUnresolved?: boolean;
}

export interface SanitizeModelSupplementOptions {
  readonly isPureQa?: boolean;
  readonly maxChars?: number;
  /** Optional length of the prepended `factSummary`; computes a monotonic remaining budget within 80 chars. */
  readonly factSummaryLength?: number;
}

export interface DeriveSuggestedNextActionsOptions {
  readonly crossLinkCount?: number;
  readonly intent?: BrainstormIntentKind;
  readonly status?: "completed" | "aborted" | "error";
  readonly stopReason?: HarnessStopReason;
  readonly bulletHoardingUnresolved?: boolean;
  readonly isPureQa?: boolean;
}

const MAX_STEP_GOAL_CHARS = 24;
const DEFAULT_STALL_GUARD_LIMIT = 2;
const DEFAULT_MAX_SUPPLEMENT_CHARS = 80;
const MIN_VIABLE_SUPPLEMENT_CHARS = 12;

const MULTI_MODULE_EXPAND_PATTERN =
  /(?:每个模块|全部模块|所有模块|各模块|各个模块|全面展开|不断展开|逐层展开|逐层拆解|持续展开|深入展开所有|知识图谱|完整图谱|各扩|分别展开|全部展开|所有分支|每个分支|继续展开|(?:(?:把|将)?(?:所有|全部|每个|各个?)叶子(?:节点|卡片)?(?:都)?(?:补全|完善|补齐|展开|细化|扩充|深化))|(?:(?:补全|完善|补齐|展开|细化|扩充|深化)(?:所有|全部|每个|各个?)叶子(?:节点|卡片)?)|\b(?:expand\s+all|each\s+module|every\s+module|all\s+modules|knowledge\s+graph|expand\s+remaining|all\s+branches|all\s+leaf\s+nodes?)\b)/i;

const BROAD_EXPAND_PATTERN =
  /(?:展开|拆解|细化|延伸|深化|扩充|扩展|\b(?:expand|elaborate|break\s+down|deepen)\b)/i;

const ENRICH_CONTENT_PATTERN =
  /(?:补全正文|补充详细内容|补齐正文|补正文|补充正文|写详细|充实正文|补齐内容|补全内容|补精炼说明|补充精炼说明|润色|写详细笔记|详细笔记|\b(?:fill(?:\s+in)?\s+(?:the\s+)?(?:body|content|details|notes?)|enrich\s+(?:content|body|nodes?)|polish|detailed\s+notes?)\b)/i;

const EXPLICIT_SUBNODE_EXPANSION_PATTERN =
  /(?:子节点|拆解成|拆成|展开成|思维导图|知识图谱|脑图|树状|分层拆解|逐层拆解|\b(?:subnodes?|child\s+nodes?|mind\s+map|branch\s+tree|break\s+down\s+into\s+(?:children|subnodes?))\b)/i;

const MARKDOWN_LIST_LINE_PATTERN = /^\s*(?:[-*+]\s+\S|•\s*\S|\d+(?:\.\s*\D|\)\s*\S|、\s*\S))/;

const LOCAL_OR_QA_PATTERN =
  /(?:重命名|改名|改一下标题|删掉|删除|移除|断开|连接|连线|整理布局|重排|一键整理|什么是|为什么|怎么理解|解释一下|\b(?:rename|delete|remove|disconnect|connect|organize|tidy|layout|what\s+is|why\s+is|explain)\b)/i;

// P1-7: Strictly linear-time count-claim detectors targeting ONLY graph/op stat prefixes &
// quantifiers so legitimate domain terms (`01 任务契约`, `HTTP 400`, `OAuth 2.0`, `v0.7`) survive!
const SIGNED_DELTA_COUNT_PATTERN = /(?:^|[\s(（,，、;；:：])(?:\+|−|-(?=[0-9０-９]))\s*[0-9０-９]+/;

const ZH_STAT_PREFIX_COUNT_PATTERN =
  /(?:共(?:计)?|总计|合计|新增(?:了)?|创建(?:了)?|生成(?:了)?|更新(?:了)?|删除(?:了)?|移除(?:了)?|补齐(?:了)?|各扩(?:为)?|扩(?:展|充|为))\s*[0-9０-９零〇一二两三四五六七八九十百千万几若干多]+/;

const ZH_QUANTIFIER_COUNT_PATTERN =
  /(?:[0-9０-９]+(?:\s*[-–—~～到至]\s*[0-9０-９]+)?|[零〇一二两三四五六七八九十百千万几若干多]+)\s*[余多来大]?\s*(?:[个条层步批项处种张组份类]\s*)?(?:子?节点|知识节点|连线|跨分支(?:连线|关系)?|分支|模块|卡片|操作|步骤)/;

const ZH_NUMERAL_UNIT_PATTERN =
  /[零〇一二两三四五六七八九十百千万几若干]+\s*[余多来]?\s*[条层步批项处种张组份]/;

const EN_GRAPH_COUNT_PATTERN =
  /\b(?:[0-9]+(?:\s*[-–—~]\s*[0-9]+)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|multiple|several|all)\s+(?:new\s+|child\s+|sub-?)?(?:nodes?|edges?|links?|cross[_-]?links?|branches?|modules?|cards?|ops?|operations?|steps?|items?)\b/i;

const EN_STAT_VERB_COUNT_PATTERN =
  /\b(?:added|created|updated|deleted|removed|skipped|total)\s+[0-9]+\b/i;

// P1-7: Strictly linear-time (zero nested quantifiers) false-victory claim detectors (ZH + EN)
const FALSE_EXPANSION_VICTORY_ZH_PATTERN =
  /(?:已(?:经)?|完成(?:了)?|成功)[^。！？!?\n]{0,40}(?:展开|扩展|拆解|新增|创建|生成|补建|扩充)/;

const FALSE_EXPANSION_VICTORY_EN_PATTERN =
  /\b(?:expanded|added|created|generated|built)\s+(?:all|every|each|multiple|several|new\s+(?:nodes?|branches?|children|modules?)|(?:[a-z0-9_-]+\s+){0,2}(?:nodes?|edges?|branches?|modules?|cards?|children))\b/i;

function containsCountClaim(sentence: string): boolean {
  return (
    SIGNED_DELTA_COUNT_PATTERN.test(sentence) ||
    ZH_STAT_PREFIX_COUNT_PATTERN.test(sentence) ||
    ZH_QUANTIFIER_COUNT_PATTERN.test(sentence) ||
    ZH_NUMERAL_UNIT_PATTERN.test(sentence) ||
    EN_GRAPH_COUNT_PATTERN.test(sentence) ||
    EN_STAT_VERB_COUNT_PATTERN.test(sentence)
  );
}

function containsFalseExpansionVictory(sentence: string): boolean {
  return (
    FALSE_EXPANSION_VICTORY_ZH_PATTERN.test(sentence) ||
    FALSE_EXPANSION_VICTORY_EN_PATTERN.test(sentence)
  );
}

function sanitizeInline(text: string): string {
  return text
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clampWithEllipsis(text: string, maxChars: number): string {
  const limit = Math.max(1, Math.floor(maxChars));
  if (text.length <= limit) {
    return text;
  }
  if (limit === 1) {
    return "…";
  }
  return `${clampUtf16Safe(text, limit - 1).trimEnd()}…`;
}

function lookupTitle(
  nodeId: string,
  snapshot: WorkspaceGraphSnapshot,
  nodeTitleById?: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): string {
  const fromCoverage = snapshot.moduleCoverage.find((m) => m.nodeId === nodeId)?.title;
  if (fromCoverage && fromCoverage.trim().length > 0) {
    return fromCoverage.trim();
  }
  if (nodeTitleById instanceof Map) {
    const t = nodeTitleById.get(nodeId);
    if (t && t.trim().length > 0) {
      return t.trim();
    }
  } else if (nodeTitleById && Object.hasOwn(nodeTitleById, nodeId)) {
    const t = (nodeTitleById as Readonly<Record<string, string>>)[nodeId];
    if (t && t.trim().length > 0) {
      return t.trim();
    }
  }
  return snapshot.realIdToAlias[nodeId] ?? nodeId;
}

function extractLeadingModuleCode(title: string): string | null {
  const match = /^(\d{1,2})\s*(?:[|｜.\-—:：、\s]|$)/.exec(title.trim());
  return match?.[1] ?? null;
}

function stripLeadingModuleCode(title: string): string {
  return title.replace(/^\d{1,2}\s*[|｜.\-—:：、]\s*/, "").trim();
}

const COUNT_OR_UNIT_SUFFIX_RE =
  /^\s*(?:个|条|层|步|批|项|字|次|倍|分钟|小时|天|周|月|年|%|px|ms|nodes?|edges?|steps?|chars?)/i;

/**
 * Extracts explicit numbered module targets mentioned in a prompt (e.g. `"展开 01、02、03"`,
 * `"展开 04–06"`, `"给 01, 03 补全正文"`) by matching leading module codes in `snapshot.moduleCoverage`
 * while excluding counts (`2-3 个`), versions (`v0.7`, `2.0`), and status codes (`HTTP 400`).
 */
export function extractNumberedTargetNodeIds(
  userPrompt: string,
  snapshot: WorkspaceGraphSnapshot,
): string[] {
  const prompt = sanitizeInline(userPrompt);
  if (prompt.length === 0 || snapshot.moduleCoverage.length === 0) {
    return [];
  }

  const codeIntToNodeId = new Map<number, string>();
  for (const mod of snapshot.moduleCoverage) {
    const code = extractLeadingModuleCode(mod.title);
    if (code !== null) {
      const parsed = Number.parseInt(code, 10);
      if (Number.isFinite(parsed) && !codeIntToNodeId.has(parsed)) {
        codeIntToNodeId.set(parsed, mod.nodeId);
      }
    }
  }
  if (codeIntToNodeId.size === 0) {
    return [];
  }

  const matchedIds: string[] = [];
  const seen = new Set<string>();
  const addCode = (num: number): void => {
    const nodeId = codeIntToNodeId.get(num);
    if (nodeId && !seen.has(nodeId)) {
      seen.add(nodeId);
      matchedIds.push(nodeId);
    }
  };

  // Mask out version strings (e.g. v0.7, 2.0) and count ranges/counts (e.g. 2-3 个子节点, 80-180 字)
  const masked = prompt
    .replace(/\b[vV]\d+(?:\.\d+)+\b/g, " ")
    .replace(/\b\d+\.\d+\b/g, " ")
    .replace(
      /\d{1,3}\s*[-–—~～到至]\s*\d{1,3}\s*(?:个|条|层|步|批|项|字|次|倍|分钟|小时|天|周|月|年|%|px|ms|nodes?|edges?|steps?|chars?)/gi,
      " ",
    );

  // 1. Expand explicit numeric ranges like `01–03`, `01-03`, `04 到 06`
  const rangeRe = /(?:^|[^\d.])(\d{1,2})\s*(?:[-–—~～到至])\s*(\d{1,2})(?!\d)/g;
  let rangeMatch = rangeRe.exec(masked);
  while (rangeMatch !== null) {
    const afterRange = masked.slice(rangeMatch.index + rangeMatch[0].length);
    if (!COUNT_OR_UNIT_SUFFIX_RE.test(afterRange)) {
      const start = Number.parseInt(rangeMatch[1] ?? "", 10);
      const end = Number.parseInt(rangeMatch[2] ?? "", 10);
      if (start >= 1 && end > start && end - start <= 20) {
        let allKnown = true;
        for (let n = start; n <= end; n += 1) {
          if (!codeIntToNodeId.has(n)) {
            allKnown = false;
            break;
          }
        }
        if (allKnown) {
          for (let n = start; n <= end; n += 1) {
            addCode(n);
          }
        }
      }
    }
    rangeMatch = rangeRe.exec(masked);
  }

  // 2. Match individual numbered codes like `01、02、03` or `01, 03`
  const singleRe = /(?:^|[^\d.A-Za-z])(\d{1,2})(?!\d)/g;
  let singleMatch = singleRe.exec(masked);
  while (singleMatch !== null) {
    const afterSingle = masked.slice(singleMatch.index + singleMatch[0].length);
    if (!COUNT_OR_UNIT_SUFFIX_RE.test(afterSingle)) {
      const num = Number.parseInt(singleMatch[1] ?? "", 10);
      if (Number.isFinite(num)) {
        addCode(num);
      }
    }
    singleMatch = singleRe.exec(masked);
  }

  return matchedIds;
}

/**
 * Shared direct-child counter across `parentId` links and active `branch` edges so turn-start
 * baselines (`initialChildCountByNodeId`) and post-step completion checks (`computeUnfinishedTargetIds`)
 * always use the exact same counting definition (P2-1).
 */
export function computeDirectChildCountByNodeId(
  nodes: readonly CanvasNode[],
  edges: readonly CanvasEdge[],
): Map<string, number> {
  const activeNodesById = new Map<string, CanvasNode>();
  const childCountByParent = new Map<string, number>();
  for (const n of nodes) {
    if (n.deletedAt !== null) {
      continue;
    }
    activeNodesById.set(n.id, n);
  }
  const countedPairs = new Set<string>();
  for (const n of activeNodesById.values()) {
    if (n.parentId !== null && activeNodesById.has(n.parentId) && n.parentId !== n.id) {
      const pairKey = `${n.parentId}->${n.id}`;
      if (!countedPairs.has(pairKey)) {
        countedPairs.add(pairKey);
        childCountByParent.set(n.parentId, (childCountByParent.get(n.parentId) ?? 0) + 1);
      }
    }
  }
  for (const e of edges) {
    if (
      e.deletedAt === null &&
      e.kind === "branch" &&
      activeNodesById.has(e.sourceNodeId) &&
      activeNodesById.has(e.targetNodeId) &&
      e.sourceNodeId !== e.targetNodeId
    ) {
      const pairKey = `${e.sourceNodeId}->${e.targetNodeId}`;
      if (!countedPairs.has(pairKey)) {
        countedPairs.add(pairKey);
        childCountByParent.set(e.sourceNodeId, (childCountByParent.get(e.sourceNodeId) ?? 0) + 1);
      }
    }
  }
  return childCountByParent;
}

/**
 * Counts ONLY steps that genuinely completed (`status === "done"`) OR partially applied at least
 * one effective graph mutation (`status === "partial"` with `>= 1` mutation), excluding 0-change
 * aborted/errored/skipped steps (P1-9).
 */
export function countEffectiveCompletedSteps(
  stepSummaries: readonly BrainstormStepSummary[],
): number {
  let count = 0;
  for (const s of stepSummaries) {
    const madeMutation =
      s.createdNodes > 0 ||
      s.updatedNodes > 0 ||
      s.createdEdges > 0 ||
      (s.deletedNodes ?? 0) > 0 ||
      (s.deletedEdges ?? 0) > 0;
    if (s.status === "done" || (s.status === "partial" && madeMutation)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Computes a monotonically non-increasing character cap for `honestSupplement` given `factSummaryLength`
 * so longer fact summaries never cause the supplement budget to jump back up (P2-2).
 */
export function computeMonotonicSupplementMaxChars(
  factSummaryLength: number,
  totalBudget: number = DEFAULT_MAX_SUPPLEMENT_CHARS,
): number {
  const safeBudget = Number.isFinite(totalBudget)
    ? Math.max(0, Math.floor(totalBudget))
    : DEFAULT_MAX_SUPPLEMENT_CHARS;
  const safeFactLen = Number.isFinite(factSummaryLength)
    ? Math.max(0, Math.floor(factSummaryLength))
    : 0;
  if (safeFactLen === 0) {
    return safeBudget;
  }
  const remaining = safeBudget - safeFactLen - 1;
  return remaining >= MIN_VIABLE_SUPPLEMENT_CHARS ? remaining : 0;
}

/**
 * Formats a concise human-readable target range label such as `"01–03"`, `"04、05"`,
 * or `"任务契约、上下文装配"` suitable for step goals (`<= 24` chars) and chips.
 */
export function formatTargetRangeLabel(titles: readonly string[]): string {
  const cleaned = titles.map((t) => sanitizeInline(t)).filter((t) => t.length > 0);
  if (cleaned.length === 0) {
    return "";
  }
  const codes = cleaned.map(extractLeadingModuleCode);
  if (codes.every((c): c is string => c !== null)) {
    if (codes.length === 1) {
      const firstTitle = stripLeadingModuleCode(cleaned[0] ?? "");
      return firstTitle.length > 0 ? `${codes[0]} ${firstTitle}` : (codes[0] ?? "");
    }
    const nums = codes.map((c) => Number.parseInt(c, 10));
    let contiguous = true;
    for (let i = 1; i < nums.length; i += 1) {
      if ((nums[i] ?? 0) !== (nums[i - 1] ?? 0) + 1) {
        contiguous = false;
        break;
      }
    }
    if (contiguous && codes.length >= 2) {
      return `${codes[0]}–${codes[codes.length - 1]}`;
    }
    return codes.join("、");
  }
  if (cleaned.length === 1) {
    return cleaned[0] ?? "";
  }
  if (cleaned.length <= 2) {
    return cleaned.map((t) => clampWithEllipsis(t, 8)).join("、");
  }
  return `${clampWithEllipsis(cleaned[0] ?? "", 7)}等 ${cleaned.length} 项`;
}

/**
 * Partitions an array of items into balanced batches of 2–3 items per batch (e.g. 7 -> [3, 2, 2],
 * 6 -> [3, 3], 5 -> [3, 2], 4 -> [2, 2]) unless an explicit finite positive `batchSize` is given.
 */
export function partitionBalancedBatches<T>(
  items: readonly T[],
  explicitBatchSize?: number,
): T[][] {
  if (items.length === 0) {
    return [];
  }
  if (
    explicitBatchSize !== undefined &&
    Number.isFinite(explicitBatchSize) &&
    explicitBatchSize >= 1
  ) {
    const size = Math.max(1, Math.floor(explicitBatchSize));
    const batches: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      batches.push(items.slice(i, i + size));
    }
    return batches;
  }
  if (items.length <= 3) {
    return [[...items]];
  }
  const numBatches = Math.ceil(items.length / 3);
  const baseSize = Math.floor(items.length / numBatches);
  const remainder = items.length % numBatches;
  const batches: T[][] = [];
  let cursor = 0;
  for (let b = 0; b < numBatches; b += 1) {
    const size = baseSize + (b < remainder ? 1 : 0);
    batches.push(items.slice(cursor, cursor + size));
    cursor += size;
  }
  return batches;
}

/**
 * Classifies a Brainstorm user prompt + workspace graph snapshot into:
 * - `"fast_path"`: pure Q&A, targeted single-node edit/rename/link/delete/organize -> 1 step.
 * - `"expand_children"`: multi-module breadth/depth knowledge-graph expansion -> adaptive batching.
 * - `"enrich_content"`: bulk body-content enrichment when empty-body nodes exist -> adaptive batching.
 */
export function classifyBrainstormIntent(
  userPrompt: string,
  snapshot: WorkspaceGraphSnapshot,
  options: ClassifyBrainstormIntentOptions = {},
): BrainstormIntentKind {
  const prompt = sanitizeInline(userPrompt);
  const explicitTargets = (options.explicitTargetNodeIds ?? []).filter(
    (id) => id.trim().length > 0,
  );
  const referencedIds = (options.referencedNodeIds ?? []).filter((id) => id.trim().length > 0);

  const hasMultiModuleExpand = MULTI_MODULE_EXPAND_PATTERN.test(prompt);
  const hasEnrichContent = ENRICH_CONTENT_PATTERN.test(prompt);
  const hasBroadExpand = BROAD_EXPAND_PATTERN.test(prompt);
  const hasLocalOrQa = LOCAL_OR_QA_PATTERN.test(prompt);

  if (explicitTargets.length >= 1) {
    return hasEnrichContent && !hasBroadExpand ? "enrich_content" : "expand_children";
  }

  // Explicit single-node @reference without global multi-module intent -> targeted fast_path.
  if (referencedIds.length === 1 && !hasMultiModuleExpand) {
    return "fast_path";
  }

  // P1-4: Prioritize batch enrich_content before expand_children so prompts like
  // "把每个模块补全正文" accurately classify as enrich_content!
  if (
    hasEnrichContent &&
    !hasBroadExpand &&
    (snapshot.emptyBodyNodeIds.length > 0 || explicitTargets.length > 0)
  ) {
    return "enrich_content";
  }

  if (hasMultiModuleExpand) {
    return "expand_children";
  }

  // P2-5: Explicit numbered targets (e.g. "展开 01、02、03" or "给 01、03 补全正文")
  const numberedTargets = extractNumberedTargetNodeIds(prompt, snapshot);
  if (numberedTargets.length >= 2) {
    if (hasEnrichContent && !hasBroadExpand) {
      return "enrich_content";
    }
    if (hasBroadExpand) {
      return "expand_children";
    }
  }

  if (hasLocalOrQa && !hasBroadExpand) {
    return "fast_path";
  }

  const unexpandedLeafModules = snapshot.moduleCoverage.filter((m) => m.isLeaf);
  if (hasBroadExpand && unexpandedLeafModules.length >= 4 && referencedIds.length !== 1) {
    return "expand_children";
  }

  return "fast_path";
}

/**
 * Builds an ordered multi-step plan covering ALL target modules in balanced batches of 2–3
 * targets per step with ZERO artificial default step cap (`maxSteps` defaults to `Infinity`).
 */
export function planBrainstormSteps(
  intent: BrainstormIntentKind,
  snapshot: WorkspaceGraphSnapshot,
  options: PlanBrainstormStepsOptions = {},
): PlannedBrainstormStep[] {
  const rawPrompt = sanitizeInline(options.userPrompt ?? "");
  const maxSteps =
    options.maxSteps !== undefined && Number.isFinite(options.maxSteps) && options.maxSteps >= 1
      ? Math.floor(options.maxSteps)
      : Number.POSITIVE_INFINITY;

  const makeFastPathStep = (): PlannedBrainstormStep[] => [
    {
      step: 1,
      id: "step-1",
      goal: clampWithEllipsis(
        rawPrompt.length > 0 ? rawPrompt : "处理当前指令",
        MAX_STEP_GOAL_CHARS,
      ),
      targetNodeIds: [],
      targetTitles: [],
      status: "pending",
    },
  ];

  if (intent === "fast_path") {
    return makeFastPathStep();
  }

  let targets: Array<{ readonly nodeId: string; readonly title: string }> = [];

  if (options.explicitTargetNodeIds && options.explicitTargetNodeIds.length > 0) {
    const seen = new Set<string>();
    for (const id of options.explicitTargetNodeIds) {
      if (!seen.has(id) && Object.hasOwn(snapshot.realIdToAlias, id)) {
        seen.add(id);
        targets.push({
          nodeId: id,
          title: lookupTitle(id, snapshot, options.nodeTitleById),
        });
      }
    }
  } else {
    const numberedTargets = extractNumberedTargetNodeIds(rawPrompt, snapshot);
    if (numberedTargets.length > 0) {
      targets = numberedTargets.map((id) => ({
        nodeId: id,
        title: lookupTitle(id, snapshot, options.nodeTitleById),
      }));
    } else if (intent === "expand_children") {
      const wantsAllLeaves = /(?:叶子|leaf)/i.test(rawPrompt);
      const unexpandedModules = snapshot.moduleCoverage.filter((m) => m.isLeaf);
      if (unexpandedModules.length > 0) {
        targets = unexpandedModules.map((m) => ({ nodeId: m.nodeId, title: m.title }));
      } else if (wantsAllLeaves && snapshot.leafNodeIds.length > 0) {
        targets = snapshot.leafNodeIds.map((id) => ({
          nodeId: id,
          title: lookupTitle(id, snapshot, options.nodeTitleById),
        }));
      } else if (snapshot.moduleCoverage.length >= 2) {
        targets = [...snapshot.moduleCoverage]
          .sort(
            (a, b) =>
              a.maxSubtreeDepth - b.maxSubtreeDepth || a.directChildCount - b.directChildCount,
          )
          .map((m) => ({ nodeId: m.nodeId, title: m.title }));
      } else if (snapshot.leafNodeIds.length >= 2) {
        targets = snapshot.leafNodeIds.map((id) => ({
          nodeId: id,
          title: lookupTitle(id, snapshot, options.nodeTitleById),
        }));
      }
    } else if (intent === "enrich_content") {
      targets = snapshot.emptyBodyNodeIds.map((id) => ({
        nodeId: id,
        title: lookupTitle(id, snapshot, options.nodeTitleById),
      }));
    }
  }

  if (targets.length === 0) {
    return makeFastPathStep();
  }

  const batches = partitionBalancedBatches(targets, options.batchSize);
  const limitedBatches = Number.isFinite(maxSteps) ? batches.slice(0, maxSteps) : batches;
  const verb = intent === "enrich_content" ? "补正文" : "展开";

  return limitedBatches.map((batch, index) => {
    const titles = batch.map((t) => t.title);
    const rangeLabel = formatTargetRangeLabel(titles);
    const goal = clampWithEllipsis(
      rangeLabel.length > 0 ? `${verb} ${rangeLabel}` : `${verb}第 ${index + 1} 批`,
      MAX_STEP_GOAL_CHARS,
    );
    return {
      step: index + 1,
      id: `step-${index + 1}`,
      goal,
      targetNodeIds: batch.map((t) => t.nodeId),
      targetTitles: titles,
      status: "pending" as const,
    };
  });
}

/**
 * Counts non-empty Markdown list lines (`- `, `* `, `+ `, `• `, `1. `, `1) `, `1、`) in `content`
 * without mistaking decimals (e.g. `0.8`) or bold markers (`**text**`) for bullets.
 */
export function countMarkdownListItems(content: string): number {
  if (content.trim().length === 0) {
    return 0;
  }
  let count = 0;
  for (const line of content.split(/\r?\n/)) {
    if (MARKDOWN_LIST_LINE_PATTERN.test(line)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Inspects a step's applied `create_node` / `update_node` mutations against post-step topology
 * to surface `BULLET_HOARDING_DRIFT` candidates:
 * 1. `update_node` stuffing `>= 3` `keyPoints` or `>= 3` Markdown list items into an existing
 *    `[HUB]` (or planned expansion target) without producing child nodes under it; OR
 * 2. `create_node` creating `[HUB]` / root nodes with `>= 3` `keyPoints` or `>= 3` Markdown list
 *    items, or batch-creating (`>= 2`, or lone `1/1`) thick cards with hoarded bullets instead of
 *    splitting them into `create_node(parentId)` child nodes.
 */
export function analyzeBulletHoardingInStep(
  input: AnalyzeBulletHoardingInput,
): BulletHoardingNodeSignal[] {
  if (input.mutations.length === 0) {
    return [];
  }

  const activeNodeById = new Map<string, CanvasNode>();
  for (const node of input.postStepNodes) {
    if (node.deletedAt === null) {
      activeNodeById.set(node.id, node);
    }
  }
  const postChildCountByParent = computeDirectChildCountByNodeId(
    input.postStepNodes,
    input.postStepEdges,
  );
  const expansionTargetSet = new Set(input.expansionTargetNodeIds ?? []);

  const createdChildrenByParent = new Map<string, number>();
  let totalCreatedNoteNodesInStep = 0;

  interface AggregatedMutation {
    op: "create_node" | "update_node";
    keyPointsCount: number;
    markdownListItemCount: number;
    contentChars: number;
  }
  const aggregatedByNodeId = new Map<string, AggregatedMutation>();

  for (const mut of input.mutations) {
    const node = activeNodeById.get(mut.nodeId);
    if (!node) {
      continue;
    }

    if (mut.op === "create_node") {
      if (isNoteLikeKind(node.kind)) {
        totalCreatedNoteNodesInStep += 1;
      }
      const resolvedParentId = mut.parentId !== undefined ? mut.parentId : node.parentId;
      if (resolvedParentId !== null && resolvedParentId !== mut.nodeId) {
        createdChildrenByParent.set(
          resolvedParentId,
          (createdChildrenByParent.get(resolvedParentId) ?? 0) + 1,
        );
      }
    }

    if (!isNoteLikeKind(node.kind)) {
      continue;
    }

    const opKeyPointsCount =
      mut.keyPoints !== undefined
        ? Math.max(
            mut.keyPoints.filter((kp) => kp.trim().length > 0).length,
            node.aiMeta?.keyPoints?.filter((kp) => kp.trim().length > 0).length ?? 0,
          )
        : 0;
    const opListItemsCount =
      mut.content !== undefined
        ? Math.max(countMarkdownListItems(mut.content), countMarkdownListItems(node.content))
        : 0;
    const opContentChars =
      mut.content !== undefined
        ? Math.max(mut.content.trim().length, node.content.trim().length)
        : 0;

    const existing = aggregatedByNodeId.get(mut.nodeId);
    if (!existing) {
      aggregatedByNodeId.set(mut.nodeId, {
        op: mut.op,
        keyPointsCount: opKeyPointsCount,
        markdownListItemCount: opListItemsCount,
        contentChars: opContentChars,
      });
    } else {
      if (mut.op === "create_node") {
        existing.op = "create_node";
      }
      existing.keyPointsCount = Math.max(existing.keyPointsCount, opKeyPointsCount);
      existing.markdownListItemCount = Math.max(existing.markdownListItemCount, opListItemsCount);
      existing.contentChars = Math.max(existing.contentChars, opContentChars);
    }
  }

  const updateOffenders: BulletHoardingNodeSignal[] = [];
  const createdHubOffenders: BulletHoardingNodeSignal[] = [];
  const createdThickCards: BulletHoardingNodeSignal[] = [];

  for (const [nodeId, agg] of aggregatedByNodeId.entries()) {
    const node = activeNodeById.get(nodeId);
    if (!node) {
      continue;
    }
    const isHoardingPayload =
      agg.keyPointsCount >= BULLET_HOARDING_MIN_KEY_POINTS ||
      agg.markdownListItemCount >= BULLET_HOARDING_MIN_LIST_ITEMS;
    if (!isHoardingPayload) {
      continue;
    }

    const isHub =
      node.isRoot ||
      (postChildCountByParent.get(nodeId) ?? 0) > 0 ||
      (input.preStepHubNodeIds?.has(nodeId) ?? false);
    const childNodesCreatedInStep = createdChildrenByParent.get(nodeId) ?? 0;
    const alias = input.realIdToAlias?.[nodeId];
    const signal: BulletHoardingNodeSignal = {
      nodeId,
      ...(alias !== undefined ? { alias } : {}),
      title: node.title,
      op: agg.op,
      isHub,
      keyPointsCount: agg.keyPointsCount,
      markdownListItemCount: agg.markdownListItemCount,
      contentChars: agg.contentChars,
      childNodesCreatedInStep,
    };

    if (agg.op === "update_node") {
      if (childNodesCreatedInStep === 0 && (isHub || expansionTargetSet.has(nodeId))) {
        updateOffenders.push(signal);
      }
    } else if (isHub) {
      createdHubOffenders.push(signal);
    } else if (childNodesCreatedInStep === 0) {
      createdThickCards.push(signal);
    }
  }

  const includeThickCards =
    createdThickCards.length >= 2 ||
    (createdThickCards.length === 1 && totalCreatedNoteNodesInStep === 1);

  return [
    ...updateOffenders,
    ...createdHubOffenders,
    ...(includeThickCards ? createdThickCards : []),
  ];
}

function isExplicitEnrichOnlyPrompt(prompt?: string): boolean {
  if (!prompt) {
    return false;
  }
  const clean = sanitizeInline(prompt);
  if (clean.length === 0) {
    return false;
  }
  return (
    ENRICH_CONTENT_PATTERN.test(clean) &&
    !BROAD_EXPAND_PATTERN.test(clean) &&
    !EXPLICIT_SUBNODE_EXPANSION_PATTERN.test(clean)
  );
}

function isSubnodeExpansionPrompt(prompt?: string): boolean {
  if (!prompt) {
    return false;
  }
  const clean = sanitizeInline(prompt);
  if (clean.length === 0) {
    return false;
  }
  return EXPLICIT_SUBNODE_EXPANSION_PATTERN.test(clean) && !isExplicitEnrichOnlyPrompt(clean);
}

/**
 * Detects intent drift during tree-expansion turns:
 * 1. `BULLET_HOARDING_DRIFT`: stuffing `>= 3` `keyPoints` or `>= 3` Markdown list items into
 *    `[HUB]` / parent nodes or batch-created thick cards instead of splitting them into
 *    `create_node(parentId)` child nodes. NEVER triggers under `enrich_content` or explicit
 *    polish/detailed-note prompts.
 * 2. Classic `update_only_no_create` drift: `expand_children` with `createdNodes === 0` and
 *    `updatedNodes >= 1`.
 */
export function detectIntentDrift(
  intent: BrainstormIntentKind,
  stepOutcome: HarnessStepOutcome,
  options: DetectIntentDriftOptions = {},
): IntentDriftResult {
  if (intent === "enrich_content") {
    return { drifted: false, warning: null };
  }

  const cleanPrompt = options.userPrompt ? sanitizeInline(options.userPrompt) : "";
  const isExplicitEnrichOnly = isExplicitEnrichOnlyPrompt(cleanPrompt);
  const isSubnodeExpand = isSubnodeExpansionPrompt(cleanPrompt);
  const hasBroadExpandPrompt = cleanPrompt.length > 0 && BROAD_EXPAND_PATTERN.test(cleanPrompt);
  const hasCreatedHoardingNode =
    stepOutcome.bulletHoardingNodes?.some((n) => n.op === "create_node") ?? false;

  const shouldCheckBulletHoarding =
    !isExplicitEnrichOnly &&
    (intent === "expand_children" ||
      isSubnodeExpand ||
      hasBroadExpandPrompt ||
      hasCreatedHoardingNode);

  if (
    shouldCheckBulletHoarding &&
    stepOutcome.bulletHoardingNodes &&
    stepOutcome.bulletHoardingNodes.length > 0
  ) {
    const offendingList = stepOutcome.bulletHoardingNodes
      .slice(0, 6)
      .map((n) => {
        const cleanTitle = clampWithEllipsis(sanitizeInline(n.title), 20);
        return n.alias ? `${n.alias}(${cleanTitle})` : cleanTitle;
      })
      .join(", ");
    return {
      drifted: true,
      kind: "bullet_hoarding",
      warning: `DRIFT_WARNING [BULLET_HOARDING_DRIFT]: 检测到节点 [${offendingList}] 内囤积了多条要点或分点列表而未外化拆解；下一步请使用 create_node 并指定 parentId 将这些细节拆为独立子节点，保持父节点纯标题简洁（keyPoints 留空）！`,
      offendingNodes: stepOutcome.bulletHoardingNodes,
    };
  }

  if (
    (intent === "expand_children" || isSubnodeExpand) &&
    stepOutcome.createdNodes === 0 &&
    stepOutcome.updatedNodes >= 1
  ) {
    return {
      drifted: true,
      kind: "update_only_no_create",
      warning: `DRIFT_WARNING: 用户要求展开子节点，但本步 created=0 仅 updated=${stepOutcome.updatedNodes}；下一步必须使用 create_node 并指定 parentId 生成新的子节点！`,
    };
  }
  return { drifted: false, warning: null };
}

/**
 * Builds a deterministic, XML-safe `<step_observation>` block injected into the next step's
 * trailing user prompt so the model observes exact applied results, fresh `N*` aliases,
 * skipped reasons, drift warnings, and remaining batch targets.
 */
export function buildStepObservation(input: BuildStepObservationInput): string {
  const stepAttr =
    input.totalPlannedSteps !== undefined && input.totalPlannedSteps >= input.step
      ? `${input.step}/${input.totalPlannedSteps}`
      : `${input.step}`;
  const deletedEdgesCount = input.outcome.deletedEdges ?? 0;
  const deletedEdgesPart = deletedEdgesCount > 0 ? `, deleted_edges=${deletedEdgesCount}` : "";
  const lines: string[] = [
    `<step_observation step="${stepAttr}" finish_reason="${input.finishReason}">`,
    `applied: created=${input.outcome.createdNodes}, updated=${input.outcome.updatedNodes}, edges=${input.outcome.createdEdges}, deleted=${input.outcome.deletedNodes}${deletedEdgesPart}, skipped=${input.outcome.skippedOps}`,
  ];

  if (input.createdNodes && input.createdNodes.length > 0) {
    const formatted = input.createdNodes
      .slice(0, 16)
      .map(
        (n) =>
          `${escapePromptControlTags(n.alias)}(${escapePromptControlTags(clampWithEllipsis(sanitizeInline(n.title), 28))})`,
      )
      .join(", ");
    const suffix =
      input.createdNodes.length > 16 ? `, ...(+${input.createdNodes.length - 16})` : "";
    lines.push(`created_nodes: [${formatted}${suffix}]`);
  }

  if (input.skippedEntries && input.skippedEntries.length > 0) {
    lines.push("skipped_reasons:");
    const hintSuffix =
      input.availableAliasesHint && input.availableAliasesHint.length > 0
        ? ` -> available aliases: ${input.availableAliasesHint.slice(0, 10).map(escapePromptControlTags).join(", ")}`
        : "";
    for (const entry of input.skippedEntries.slice(0, 6)) {
      const opKind = entry.op?.op ?? "op";
      const targetPart = entry.targetId
        ? `(${escapePromptControlTags(clampWithEllipsis(sanitizeInline(entry.targetId), 64))})`
        : "";
      const detailPart = entry.detail
        ? ` (${escapePromptControlTags(clampWithEllipsis(sanitizeInline(entry.detail), 80))})`
        : "";
      const aliasHint = entry.reason === "not_found" ? hintSuffix : "";
      lines.push(`  - ${opKind}${targetPart}: ${entry.reason}${detailPart}${aliasHint}`);
    }
    if (input.skippedEntries.length > 6) {
      lines.push(`  - ... (+${input.skippedEntries.length - 6} more skipped)`);
    }
  }

  if (input.intentDrift?.drifted && input.intentDrift.warning) {
    lines.push(`intent_check: ${escapePromptControlTags(input.intentDrift.warning)}`);
  } else {
    lines.push("intent_check: PASS");
  }

  if (input.remainingTargets && input.remainingTargets.length > 0) {
    const formattedRemaining = input.remainingTargets
      .slice(0, 16)
      .map(
        (t) =>
          `${escapePromptControlTags(t.alias)}(${escapePromptControlTags(clampWithEllipsis(sanitizeInline(t.title), 28))})`,
      )
      .join(", ");
    const extra =
      input.remainingTargets.length > 16 ? `, ...(+${input.remainingTargets.length - 16})` : "";
    lines.push(`remaining_targets: [${formattedRemaining}${extra}]`);
  }

  if (input.directive && input.directive.trim().length > 0) {
    lines.push(`next_directive: ${escapePromptControlTags(sanitizeInline(input.directive))}`);
  } else if (input.intentDrift?.drifted && input.intentDrift.kind === "bullet_hoarding") {
    const hoardingDesc = (input.intentDrift.offendingNodes ?? [])
      .slice(0, 6)
      .map((n) => {
        const cleanTitle = escapePromptControlTags(clampWithEllipsis(sanitizeInline(n.title), 24));
        return n.alias ? `${escapePromptControlTags(n.alias)}(${cleanTitle})` : cleanTitle;
      })
      .join(", ");
    const targetDesc =
      hoardingDesc.length > 0
        ? hoardingDesc
        : (input.nextBatchTargets ?? [])
            .map(
              (t) =>
                `${escapePromptControlTags(t.alias)}(${escapePromptControlTags(clampWithEllipsis(sanitizeInline(t.title), 24))})`,
            )
            .join(", ");
    lines.push(
      targetDesc.length > 0
        ? `next_directive: 温和纠偏：节点 [${targetDesc}] 内囤积了多条要点或分点列表，请下一步使用 create_node 并指定 parentId 将其外化拆成独立子节点，保持父节点纯标题简洁（keyPoints 留空，branch 边不填 label）。`
        : "next_directive: 温和纠偏：部分节点内囤积了多条要点或分点列表，请下一步使用 create_node 并指定 parentId 将其外化拆成独立子节点，保持父节点纯标题简洁（keyPoints 留空，branch 边不填 label）。",
    );
  } else if (input.nextBatchTargets && input.nextBatchTargets.length > 0) {
    const batchDesc = input.nextBatchTargets
      .map(
        (t) =>
          `${escapePromptControlTags(t.alias)}(${escapePromptControlTags(clampWithEllipsis(sanitizeInline(t.title), 24))})`,
      )
      .join(", ");
    if (input.intent === "enrich_content") {
      lines.push(
        `next_directive: 请优先为本批叶子目标 [${batchDesc}] 使用 update_node 按需补充精炼、有信息增量的说明正文（定义、机制、示例或边界条件）。`,
      );
    } else {
      lines.push(
        `next_directive: 请专注展开本批目标 [${batchDesc}]，将可拆解细节直接用 create_node(parentId) 外化为 2-4 个简洁子节点（父节点保持纯标题不堆 keyPoints/长正文，branch 边不填 label，仅关键叶子按需写精炼说明，并按需补充 2-4 字短标签 cross_link）。`,
      );
    }
  }

  lines.push("</step_observation>");
  return lines.join("\n");
}

function dedupeIds(ids: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (id.length > 0 && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

function pickNextBatchTargetIds(
  candidateIds: readonly string[],
  explicitBatchSize?: number,
): string[] {
  if (candidateIds.length === 0) {
    return [];
  }
  const batches = partitionBalancedBatches(candidateIds, explicitBatchSize);
  return batches[0] ?? [];
}

/**
 * Pure multi-step Harness convergence & transition decision function.
 *
 * Owner Top Principle:
 * - Default `maxSteps` is `Number.POSITIVE_INFINITY` (NO artificial step cap on healthy progress!).
 * - Stops early ONLY on user abort, fatal error, explicit caller `maxSteps`, or consecutive
 *   zero-progress stall guard (`stallGuardLimit`, default 2).
 */
export function decideNextHarnessAction(input: DecideNextHarnessActionInput): HarnessNextAction {
  if (input.aborted) {
    return {
      action: "converge",
      stopReason: "aborted",
      nextZeroProgressCount: input.consecutiveZeroProgressSteps,
    };
  }
  if (input.fatalError) {
    return {
      action: "converge",
      stopReason: "error",
      nextZeroProgressCount: input.consecutiveZeroProgressSteps,
    };
  }

  const deletedEdges = input.outcome.deletedEdges ?? 0;
  const rawGraphProgress =
    input.outcome.createdNodes > 0 ||
    input.outcome.updatedNodes > 0 ||
    input.outcome.createdEdges > 0 ||
    input.outcome.deletedNodes > 0 ||
    deletedEdges > 0;

  const unresolvedUnion = dedupeIds([
    ...input.unresolvedCurrentBatchTargetIds,
    ...input.remainingTargetIds,
  ]);
  const isUnboundedContinuation =
    unresolvedUnion.length === 0 &&
    (input.stepStatus === "continue" || input.outcome.finishReason === "length");

  // P0-1: When `remainingTargetIds` is empty and continuation is driven ONLY by `<!--STEP_STATUS: continue-->`
  // or a truncation relay, enforce strict monotonic net progress so oscillating create/delete,
  // connect/disconnect, or repeated update_node calls can NEVER loop indefinitely!
  let madeProgress: boolean;
  if (input.intentDrift.drifted) {
    madeProgress = false;
  } else if (isUnboundedContinuation) {
    if (input.intent === "enrich_content") {
      madeProgress =
        input.newlyEnrichedNodeCount !== undefined
          ? input.newlyEnrichedNodeCount > 0
          : input.outcome.updatedNodes > 0;
    } else {
      const netNodeGrowth = input.outcome.createdNodes - input.outcome.deletedNodes;
      const exceedsHighWater =
        input.cumulativeNetNodeGrowth !== undefined && input.highWaterNetNodeGrowth !== undefined
          ? input.cumulativeNetNodeGrowth > input.highWaterNetNodeGrowth
          : true;
      madeProgress = netNodeGrowth > 0 && exceedsHighWater;
    }
  } else {
    madeProgress = rawGraphProgress;
  }

  const nextZeroProgressCount = madeProgress ? 0 : input.consecutiveZeroProgressSteps + 1;

  const stallLimit =
    input.stallGuardLimit !== undefined && Number.isFinite(input.stallGuardLimit)
      ? Math.max(1, Math.floor(input.stallGuardLimit))
      : DEFAULT_STALL_GUARD_LIMIT;

  const effectiveMaxSteps =
    input.maxSteps !== undefined && Number.isFinite(input.maxSteps) && input.maxSteps >= 1
      ? Math.floor(input.maxSteps)
      : Number.POSITIVE_INFINITY;

  // Pathological stall guard (e.g. 2 consecutive steps with 0 effective/monotonic progress)
  if (nextZeroProgressCount >= stallLimit) {
    const stopReason: HarnessStopReason =
      input.intentDrift.drifted || input.driftRepairCountOnBatch > 0
        ? "intent_drift"
        : input.outcome.finishReason === "length"
          ? "truncated"
          : input.outcome.skippedOps > 0 && !rawGraphProgress
            ? "all_skipped"
            : "stalled";
    return {
      action: "converge",
      stopReason,
      nextZeroProgressCount,
    };
  }

  // Caller-supplied explicit maxSteps boundary (default is Infinity!)
  if (input.step >= effectiveMaxSteps) {
    return {
      action: "converge",
      stopReason: unresolvedUnion.length > 0 ? "max_steps" : "completed",
      nextZeroProgressCount,
    };
  }

  // 1. Intent drift self-healing (at most 1 repair attempt per batch before stall guard settles it)
  if (input.intentDrift.drifted && input.driftRepairCountOnBatch < 1) {
    const hoardingTargetIds =
      input.intentDrift.kind === "bullet_hoarding" && input.intentDrift.offendingNodes
        ? dedupeIds(input.intentDrift.offendingNodes.map((n) => n.nodeId))
        : [];
    const repairTargets =
      hoardingTargetIds.length > 0
        ? hoardingTargetIds
        : input.currentBatchTargetIds.length > 0
          ? [...input.currentBatchTargetIds]
          : pickNextBatchTargetIds(unresolvedUnion, input.batchSize);
    return {
      action: "repair_step",
      reason: "intent_drift",
      targetNodeIds: repairTargets,
      nextZeroProgressCount,
    };
  }

  // 2. Truncation relay (`finishReason === "length"`): relay remaining/unresolved targets or retry 0-progress truncation once
  if (input.outcome.finishReason === "length") {
    if (unresolvedUnion.length > 0 && (madeProgress || input.truncationRetryCountOnBatch < 1)) {
      return {
        action: "continue_step",
        reason: "truncated",
        targetNodeIds: pickNextBatchTargetIds(unresolvedUnion, input.batchSize),
        nextZeroProgressCount,
      };
    }
    if (!madeProgress && input.truncationRetryCountOnBatch < 1) {
      return {
        action: "continue_step",
        reason: "truncated",
        targetNodeIds: [],
        nextZeroProgressCount,
      };
    }
    if (madeProgress && input.stepStatus === "continue") {
      return {
        action: "continue_step",
        reason: "truncated",
        targetNodeIds: [],
        nextZeroProgressCount,
      };
    }
    return {
      action: "converge",
      stopReason: "truncated",
      nextZeroProgressCount,
    };
  }

  // 3. Next batch continuation for any remaining planned targets
  const remainingDeduped = dedupeIds(input.remainingTargetIds);
  if (remainingDeduped.length > 0) {
    return {
      action: "next_batch_step",
      targetNodeIds: pickNextBatchTargetIds(remainingDeduped, input.batchSize),
      nextZeroProgressCount,
    };
  }

  // 4. Autonomous model-signaled continuation (`<!--STEP_STATUS: continue-->`) ONLY on strict monotonic progress
  if (input.stepStatus === "continue") {
    if (madeProgress) {
      return {
        action: "continue_step",
        reason: "model_continue",
        targetNodeIds: [],
        nextZeroProgressCount,
      };
    }
    return {
      action: "converge",
      stopReason: "stalled",
      nextZeroProgressCount,
    };
  }

  return {
    action: "converge",
    stopReason: "completed",
    nextZeroProgressCount,
  };
}

function formatAppliedMutationsClause(
  summary: Pick<
    BrainstormAppliedSummary,
    "createdNodes" | "updatedNodes" | "deletedNodes" | "createdEdges" | "deletedEdges"
  >,
  options?: Pick<
    BuildHonestFactSummaryOptions,
    "intent" | "createdCrossLinks" | "enrichedLeafNodes"
  >,
): string {
  const clauses: string[] = [];
  const crossLinks = options?.createdCrossLinks ?? 0;
  const crossLinkSuffix = crossLinks > 0 ? `（含 ${crossLinks} 条跨分支关联）` : "";

  if (summary.createdNodes > 0 && summary.createdEdges > 0) {
    clauses.push(
      `新增 ${summary.createdNodes} 个节点、${summary.createdEdges} 条连线${crossLinkSuffix}`,
    );
  } else if (summary.createdNodes > 0) {
    clauses.push(`新增 ${summary.createdNodes} 个节点`);
  } else if (summary.createdEdges > 0) {
    clauses.push(`新增 ${summary.createdEdges} 条连线${crossLinkSuffix}`);
  }

  if (summary.updatedNodes > 0) {
    const enrichedLeaves = options?.enrichedLeafNodes ?? 0;
    if (options?.intent === "enrich_content" && enrichedLeaves > 0 && summary.createdNodes === 0) {
      if (enrichedLeaves === summary.updatedNodes) {
        clauses.push(`为 ${enrichedLeaves} 个叶子节点补充精炼说明`);
      } else if (summary.updatedNodes > enrichedLeaves) {
        const otherUpdated = summary.updatedNodes - enrichedLeaves;
        clauses.push(`为 ${enrichedLeaves} 个叶子节点补充精炼说明，另更新 ${otherUpdated} 个节点`);
      } else {
        clauses.push(`更新 ${summary.updatedNodes} 个节点`);
      }
    } else {
      clauses.push(`更新 ${summary.updatedNodes} 个节点`);
    }
  }
  if (summary.deletedNodes > 0) {
    clauses.push(`删除 ${summary.deletedNodes} 个节点`);
  }
  if (summary.deletedEdges > 0) {
    clauses.push(`移除 ${summary.deletedEdges} 条连线`);
  }
  return clauses.join("；");
}

function formatRemainingTargetsSummary(
  remainingTargets: readonly BrainstormRemainingTarget[] | undefined,
): string {
  if (!remainingTargets || remainingTargets.length === 0) {
    return "";
  }
  return formatTargetRangeLabel(remainingTargets.map((t) => t.title));
}

/**
 * Generates the deterministic fact-first Chinese summary sentence strictly from ACTUAL applied
 * graph diff counts and execution status (Designer §1 & §2.3). Never trusts LLM self-reported counts.
 */
export function buildHonestTurnFactSummary(
  summary: Pick<
    BrainstormAppliedSummary,
    | "createdNodes"
    | "updatedNodes"
    | "deletedNodes"
    | "createdEdges"
    | "deletedEdges"
    | "skippedOps"
    | "stepsCompleted"
    | "truncated"
    | "intentDriftDetected"
    | "remainingTargets"
  >,
  options: BuildHonestFactSummaryOptions,
): string {
  const hasAnyMutation =
    summary.createdNodes > 0 ||
    summary.updatedNodes > 0 ||
    summary.deletedNodes > 0 ||
    summary.createdEdges > 0 ||
    summary.deletedEdges > 0;
  const mutationText = formatAppliedMutationsClause(summary, options);
  const remainingRange = formatRemainingTargetsSummary(summary.remainingTargets);
  const stepsCompleted = summary.stepsCompleted ?? 0;

  const skippedClause = summary.skippedOps > 0 ? `；${summary.skippedOps} 项操作未生效` : "";

  if (options.status === "aborted") {
    if (hasAnyMutation) {
      const stepPrefix = stepsCompleted > 0 ? `前 ${stepsCompleted} 步已生效，` : "";
      return `已停止：${stepPrefix}${mutationText}${skippedClause}。`;
    }
    return summary.skippedOps > 0
      ? `已停止：这一轮没有改动图谱${skippedClause}。`
      : "已停止：这一轮没有改动图谱。";
  }

  if (options.status === "error") {
    if (hasAnyMutation) {
      return `部分完成：${mutationText}${skippedClause}；后续步骤执行出错。`;
    }
    const shortErr = options.errorMessage
      ? clampWithEllipsis(sanitizeInline(options.errorMessage), 48)
      : "";
    return shortErr.length > 0
      ? `这一轮没有改动图谱。执行出错：${shortErr}。`
      : "这一轮没有改动图谱。执行出错。";
  }

  // Exact Designer §2.3 & Turn-3 bug rule: user asked to expand children, but 0 created & updated > 0!
  // P1-6: ONLY use "只更新了 N 个节点的正文" when NO nodes/edges were deleted or created; otherwise
  // truthfully report `本轮实际执行：${mutationText}` so deleted nodes or edge edits are never hidden.
  if (
    (options.intent === "expand_children" || summary.intentDriftDetected === true) &&
    summary.createdNodes === 0 &&
    summary.updatedNodes > 0
  ) {
    if (summary.deletedNodes === 0 && summary.createdEdges === 0 && summary.deletedEdges === 0) {
      return `没有新增节点。只更新了 ${summary.updatedNodes} 个节点的正文${skippedClause}。`;
    }
    return `没有新增节点。本轮实际执行：${mutationText}${skippedClause}。`;
  }

  if (!hasAnyMutation) {
    const isPureQa =
      (options.intent === undefined || options.intent === "fast_path") &&
      summary.skippedOps === 0 &&
      summary.truncated !== true &&
      (options.stopReason === undefined || options.stopReason === "completed") &&
      (summary.remainingTargets?.length ?? 0) === 0;
    if (isPureQa) {
      return "";
    }
    if (options.stopReason === "truncated" || summary.truncated === true) {
      return "这一轮没有改动图谱。输出被截断，未能生成有效操作。";
    }
    if (options.stopReason === "intent_drift" || summary.intentDriftDetected === true) {
      return "这一轮没有改动图谱。模型未生成子节点。";
    }
    if (summary.skippedOps > 0) {
      return `这一轮没有改动图谱。${summary.skippedOps} 项操作未生效。`;
    }
    return "这一轮没有改动图谱。";
  }

  const isPartial =
    (summary.remainingTargets?.length ?? 0) > 0 ||
    summary.skippedOps > 0 ||
    summary.truncated === true ||
    options.stopReason === "truncated" ||
    options.stopReason === "stalled" ||
    options.stopReason === "max_steps" ||
    options.stopReason === "intent_drift";

  if (isPartial) {
    const parts: string[] = [mutationText];
    if (remainingRange.length > 0) {
      const pendingVerb = options.intent === "enrich_content" ? "还没补全正文" : "还没展开";
      parts.push(`${remainingRange} ${pendingVerb}`);
    } else if (options.bulletHoardingUnresolved === true) {
      parts.push("部分节点内要点较多，建议继续拆为子节点");
    }
    if (summary.skippedOps > 0) {
      parts.push(`${summary.skippedOps} 项操作未生效`);
    }
    return `部分完成：${parts.join("；")}。`;
  }

  return `完成：${mutationText}。`;
}

/**
 * Filters raw model chat text when graph operations were executed:
 * - Pure Q&A turns preserve the model's full answer verbatim.
 * - Graph-mutating turns keep at most 1 concise supplement sentence within the monotonic budget and
 *   discard any sentence with graph/op count claims or false expansion-victory claims while
 *   preserving legitimate domain terms (`01 任务契约`, `HTTP 400`, `OAuth 2.0`, `v0.7`).
 */
export function sanitizeModelSupplement(
  rawChatText: string,
  summary: Pick<
    BrainstormAppliedSummary,
    | "createdNodes"
    | "updatedNodes"
    | "deletedNodes"
    | "createdEdges"
    | "deletedEdges"
    | "skippedOps"
    | "truncated"
  >,
  options: SanitizeModelSupplementOptions = {},
): string {
  const trimmed = rawChatText.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (options.isPureQa === true) {
    return trimmed;
  }

  const maxChars =
    options.maxChars !== undefined && Number.isFinite(options.maxChars)
      ? Math.max(0, Math.floor(options.maxChars))
      : options.factSummaryLength !== undefined
        ? computeMonotonicSupplementMaxChars(options.factSummaryLength)
        : DEFAULT_MAX_SUPPLEMENT_CHARS;
  if (maxChars <= 0) {
    return "";
  }

  const sentenceMatches = trimmed.match(/[^。！？!?\n]+[。！？!?]?/g) ?? [trimmed];
  for (const rawSentence of sentenceMatches) {
    const sentence = sanitizeInline(rawSentence);
    if (sentence.length === 0) {
      continue;
    }
    if (containsCountClaim(sentence)) {
      continue;
    }
    if (summary.createdNodes === 0 && containsFalseExpansionVictory(sentence)) {
      continue;
    }
    return clampWithEllipsis(sentence, maxChars);
  }

  return "";
}

/**
 * Derives at most 2 actionable next-step chips (at most 1 with `primary: true`) strictly from
 * actual applied summary and post-turn workspace graph coverage (Designer §3 & §7).
 */
export function deriveSuggestedNextActions(
  summary: Pick<
    BrainstormAppliedSummary,
    | "createdNodes"
    | "skippedOps"
    | "truncated"
    | "intentDriftDetected"
    | "stepsCompleted"
    | "remainingTargets"
    | "stepSummaries"
  >,
  postSnapshot: WorkspaceGraphSnapshot,
  options: DeriveSuggestedNextActionsOptions = {},
): BrainstormSuggestedAction[] {
  if (options.isPureQa === true) {
    return [];
  }

  const actions: BrainstormSuggestedAction[] = [];
  const remainingTargets = summary.remainingTargets ?? [];
  const isStep1EmptyError =
    options.status === "error" && summary.createdNodes === 0 && (summary.stepsCompleted ?? 0) === 0;

  // On mid-turn error (some progress already applied) or normal/aborted turns with remaining targets,
  // offer the primary resume action; on Step 1 error with nothing applied yet, surface retry_failed first.
  if (remainingTargets.length > 0 && !isStep1EmptyError) {
    const rangeLabel = formatTargetRangeLabel(remainingTargets.map((t) => t.title));
    const isEnrich = options.intent === "enrich_content";
    const label = clampWithEllipsis(
      isEnrich
        ? rangeLabel.length > 0
          ? `继续补正文 ${rangeLabel}`
          : `继续补正文剩余 ${remainingTargets.length} 项`
        : rangeLabel.length > 0
          ? `继续展开 ${rangeLabel}`
          : `继续展开剩余 ${remainingTargets.length} 项`,
      28,
    );
    const titleList = remainingTargets
      .slice(0, 8)
      .map((t) => sanitizeInline(t.title))
      .join("、");
    actions.push({
      kind: "continue_expand",
      label,
      prompt: isEnrich
        ? `继续为以下叶子节点补充精炼说明（按需阐明定义、机制、示例或边界条件）：${titleList}`
        : `继续将以下未展开的分支拆解成 2-4 个清晰子节点（父节点保持纯标题不堆要点，仅叶子按需写精炼说明）：${titleList}`,
      primary: true,
      targetNodeIds: remainingTargets.map((t) => t.nodeId),
    });
  }

  const isCleanlySelfHealed =
    options.status === "completed" &&
    options.stopReason === "completed" &&
    remainingTargets.length === 0 &&
    summary.skippedOps === 0 &&
    summary.truncated !== true &&
    summary.createdNodes > 0 &&
    options.bulletHoardingUnresolved !== true;

  const failedSteps = (summary.stepSummaries ?? []).filter(
    (s) =>
      s.status === "partial" ||
      s.status === "skipped" ||
      s.reasonCode !== undefined ||
      s.finishReason === "length",
  );
  const hasFailedOrDrifted =
    !isCleanlySelfHealed &&
    (options.status === "error" ||
      options.bulletHoardingUnresolved === true ||
      options.stopReason === "intent_drift" ||
      options.stopReason === "stalled" ||
      options.stopReason === "all_skipped" ||
      summary.truncated === true ||
      summary.intentDriftDetected === true ||
      summary.skippedOps > 0 ||
      failedSteps.length > 0 ||
      (options.intent === "expand_children" && summary.createdNodes === 0));

  if (hasFailedOrDrifted && actions.length < 2) {
    const failedTargetIds = dedupeIds([
      ...failedSteps.flatMap((s) => (s.targetNodeIds ? [...s.targetNodeIds] : [])),
      ...(isStep1EmptyError ? remainingTargets.map((t) => t.nodeId) : []),
    ]);
    actions.push({
      kind: "retry_failed",
      label: "重试未完成项",
      prompt:
        options.intent === "enrich_content"
          ? "请重试上一轮未完成或失败的说明补充项，使用 update_node 为叶子节点补充精炼说明。"
          : "请重试上一轮未完成或被跳过的展开项，使用 create_node 并指定 parentId 生成清晰子节点，保持父节点纯标题不堆要点。",
      primary: actions.length === 0,
      ...(failedTargetIds.length > 0 ? { targetNodeIds: failedTargetIds } : {}),
    });
  }

  // v0.8 tree-first workflow: when no remainingTargets are pending, suggest expanding any
  // genuinely unexpanded L1 branch hubs (`展开 <未细化分支>`).
  const unexpandedBranches = postSnapshot.moduleCoverage.filter((m) => m.isLeaf);
  if (
    options.status !== "error" &&
    summary.createdNodes > 0 &&
    remainingTargets.length === 0 &&
    unexpandedBranches.length > 0 &&
    actions.length < 2
  ) {
    const branchRange = formatTargetRangeLabel(unexpandedBranches.slice(0, 3).map((m) => m.title));
    const branchTitles = unexpandedBranches
      .slice(0, 6)
      .map((m) => sanitizeInline(m.title))
      .join("、");
    actions.push({
      kind: "continue_expand",
      label: clampWithEllipsis(
        branchRange.length > 0 ? `展开 ${branchRange}` : "展开未细化分支",
        28,
      ),
      prompt: `请将以下未细化分支直接拆解成 2-4 个清晰子节点，父节点保持纯标题不堆要点：${branchTitles}`,
      primary: false,
      targetNodeIds: unexpandedBranches.slice(0, 6).map((m) => m.nodeId),
    });
  }

  const allL1ExpandedToDepth2 =
    postSnapshot.moduleCoverage.length >= 2 &&
    postSnapshot.moduleCoverage.every((m) => m.maxSubtreeDepth >= 2);
  const crossLinkThreshold = Math.max(2, Math.floor(postSnapshot.moduleCoverage.length / 2));
  const hasFewCrossLinks = (options.crossLinkCount ?? 0) < crossLinkThreshold;

  if (
    options.status !== "error" &&
    summary.createdNodes > 0 &&
    allL1ExpandedToDepth2 &&
    hasFewCrossLinks &&
    actions.length < 2
  ) {
    actions.push({
      kind: "add_cross_links",
      label: "补齐跨分支关系",
      prompt:
        "请梳理各分支与叶子节点之间的真实依赖、约束、对比或触发关系，补充 2-4 字短标签的 cross_link 跨分支连线（父子连线不填标签）。",
      primary: false,
    });
  }

  // Only suggest "给叶子补精炼说明" when this turn actually created nodes and real empty-body
  // [LEAF] note nodes exist (`emptyBodyNodeIds` never pressures [HUB] parents).
  if (
    options.status !== "error" &&
    summary.createdNodes > 0 &&
    postSnapshot.emptyBodyNodeIds.length > 0 &&
    actions.length < 2
  ) {
    actions.push({
      kind: "fill_content",
      label: "给叶子补精炼说明",
      prompt:
        "请为当前缺少说明的关键叶子节点按需补充精炼正文（定义、机制、示例或边界条件），保持父节点纯标题不堆要点。",
      primary: false,
      targetNodeIds: postSnapshot.emptyBodyNodeIds.slice(0, 12),
    });
  }

  return actions.slice(0, 2);
}

/**
 * Helper to build a single step's Designer §7 `BrainstormStepSummary` status & reason metadata.
 */
export function buildStepSummaryRecord(params: {
  readonly step: number;
  readonly id?: string;
  readonly goal: string;
  readonly targetNodeIds?: readonly string[];
  readonly outcome: HarnessStepOutcome;
  readonly intentDrift?: IntentDriftResult;
  readonly aborted?: boolean;
  readonly busySkippedOnly?: boolean;
  readonly errorText?: string;
}): BrainstormStepSummary {
  const { outcome } = params;
  const deletedEdges = outcome.deletedEdges ?? 0;
  const madeMutation =
    outcome.createdNodes > 0 ||
    outcome.updatedNodes > 0 ||
    outcome.createdEdges > 0 ||
    outcome.deletedNodes > 0 ||
    deletedEdges > 0;

  let status: BrainstormStepStatus = "done";
  let reasonCode: BrainstormStepReasonCode | undefined;
  let reasonText: string | undefined;

  if (params.errorText) {
    status = madeMutation ? "partial" : "skipped";
    reasonCode = "error";
    reasonText = clampWithEllipsis(sanitizeInline(params.errorText), 64);
  } else if (params.aborted || outcome.finishReason === "aborted") {
    status = madeMutation ? "partial" : "skipped";
    reasonCode = "aborted";
    reasonText = "用户已停止";
  } else if (params.intentDrift?.drifted) {
    status = "partial";
    reasonCode = "intent_drift";
    if (params.intentDrift.kind === "bullet_hoarding") {
      const count = params.intentDrift.offendingNodes?.length ?? 0;
      reasonText =
        count > 0
          ? `检测到 ${count} 个节点囤积要点，待外化为子节点`
          : "节点内囤积要点，待外化为子节点";
    } else {
      reasonText = `仅更新了 ${outcome.updatedNodes} 个节点，未新增子节点`;
    }
  } else if (outcome.finishReason === "length") {
    status = "partial";
    reasonCode = "truncated";
    reasonText =
      outcome.skippedOps > 0 ? `输出被截断 · ${outcome.skippedOps} 项未生效` : "输出被截断";
  } else if (params.busySkippedOnly) {
    status = "skipped";
    reasonCode = "busy";
    reasonText = "目标节点正在编辑中";
  } else if (outcome.skippedOps > 0) {
    status = madeMutation ? "partial" : "skipped";
    reasonCode = madeMutation ? "malformed" : "all_skipped";
    reasonText = `${outcome.skippedOps} 项操作未生效`;
  }

  return {
    step: params.step,
    ...(params.id !== undefined ? { id: params.id } : {}),
    goal: clampWithEllipsis(sanitizeInline(params.goal), MAX_STEP_GOAL_CHARS),
    status,
    ...(reasonCode !== undefined ? { reasonCode } : {}),
    ...(reasonText !== undefined ? { reasonText } : {}),
    ...(params.targetNodeIds && params.targetNodeIds.length > 0
      ? { targetNodeIds: [...params.targetNodeIds] }
      : {}),
    createdNodes: outcome.createdNodes,
    updatedNodes: outcome.updatedNodes,
    createdEdges: outcome.createdEdges,
    ...(outcome.deletedNodes > 0 ? { deletedNodes: outcome.deletedNodes } : {}),
    ...(deletedEdges > 0 ? { deletedEdges } : {}),
    skippedOps: outcome.skippedOps,
    finishReason: outcome.finishReason,
  };
}
