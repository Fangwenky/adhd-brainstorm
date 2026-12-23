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

export interface HarnessStepOutcome {
  readonly createdNodes: number;
  readonly updatedNodes: number;
  readonly createdEdges: number;
  readonly deletedNodes: number;
  readonly skippedOps: number;
  readonly finishReason: "stop" | "length" | "aborted";
}

export interface IntentDriftResult {
  readonly drifted: boolean;
  readonly warning: string | null;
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
}

export interface SanitizeModelSupplementOptions {
  readonly isPureQa?: boolean;
  readonly maxChars?: number;
}

export interface DeriveSuggestedNextActionsOptions {
  readonly crossLinkCount?: number;
  readonly intent?: BrainstormIntentKind;
}

const MAX_STEP_GOAL_CHARS = 24;
const DEFAULT_STALL_GUARD_LIMIT = 2;
const DEFAULT_MAX_SUPPLEMENT_CHARS = 80;

const MULTI_MODULE_EXPAND_PATTERN =
  /(?:每个模块|全部模块|所有模块|各模块|各个模块|全面展开|不断展开|逐层展开|逐层拆解|持续展开|深入展开所有|知识图谱|完整图谱|各扩|分别展开|全部展开|所有分支|每个分支|继续展开|\b(?:expand\s+all|each\s+module|every\s+module|all\s+modules|knowledge\s+graph|expand\s+remaining|all\s+branches)\b)/i;

const BROAD_EXPAND_PATTERN =
  /(?:展开|拆解|细化|延伸|深化|扩充|扩展|\b(?:expand|elaborate|break\s+down|deepen)\b)/i;

const ENRICH_CONTENT_PATTERN =
  /(?:补全正文|补充详细内容|补齐正文|补正文|补充正文|写详细|充实正文|补齐内容|补全内容|\b(?:fill(?:\s+in)?\s+(?:the\s+)?(?:body|content|details)|enrich\s+(?:content|body|nodes))\b)/i;

const LOCAL_OR_QA_PATTERN =
  /(?:重命名|改名|改一下标题|删掉|删除|移除|断开|连接|连线|整理布局|重排|一键整理|什么是|为什么|怎么理解|解释一下|\b(?:rename|delete|remove|disconnect|connect|organize|tidy|layout|what\s+is|why\s+is|explain)\b)/i;

const NUMERIC_OR_COUNT_CLAIM_PATTERN =
  /(?:\d|[零〇一二两三四五六七八九十百千万几若干]\s*[余多来]?\s*[个条层步批项处种张组份类分支模块节点连线关系卡片维度])/i;

const FALSE_EXPANSION_VICTORY_PATTERN =
  /(?:已(?:经)?(?:为|把|将)?.*(?:全部|所有|各个|每个|全面)?.*(?:展开|扩展|拆解|新增|创建|生成))/i;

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

  if (explicitTargets.length >= 2) {
    return ENRICH_CONTENT_PATTERN.test(prompt) && !MULTI_MODULE_EXPAND_PATTERN.test(prompt)
      ? "enrich_content"
      : "expand_children";
  }

  const hasMultiModuleExpand = MULTI_MODULE_EXPAND_PATTERN.test(prompt);
  const hasEnrichContent = ENRICH_CONTENT_PATTERN.test(prompt);
  const hasBroadExpand = BROAD_EXPAND_PATTERN.test(prompt);
  const hasLocalOrQa = LOCAL_OR_QA_PATTERN.test(prompt);

  // Explicit single-node @reference without global multi-module intent -> targeted fast_path.
  if (referencedIds.length === 1 && !hasMultiModuleExpand) {
    return "fast_path";
  }

  if (hasMultiModuleExpand) {
    return "expand_children";
  }

  if (hasEnrichContent && (snapshot.emptyBodyNodeIds.length > 0 || explicitTargets.length > 0)) {
    return "enrich_content";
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
  } else if (intent === "expand_children") {
    const unexpandedModules = snapshot.moduleCoverage.filter((m) => m.isLeaf);
    if (unexpandedModules.length > 0) {
      targets = unexpandedModules.map((m) => ({ nodeId: m.nodeId, title: m.title }));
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
 * Detects intent drift when the user asked to expand child branches (`expand_children`)
 * but the step created 0 nodes and only updated `>= 2` existing nodes.
 */
export function detectIntentDrift(
  intent: BrainstormIntentKind,
  stepOutcome: HarnessStepOutcome,
): IntentDriftResult {
  if (
    intent === "expand_children" &&
    stepOutcome.createdNodes === 0 &&
    stepOutcome.updatedNodes >= 2
  ) {
    return {
      drifted: true,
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
  const lines: string[] = [
    `<step_observation step="${stepAttr}" finish_reason="${input.finishReason}">`,
    `applied: created=${input.outcome.createdNodes}, updated=${input.outcome.updatedNodes}, edges=${input.outcome.createdEdges}, deleted=${input.outcome.deletedNodes}, skipped=${input.outcome.skippedOps}`,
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
      const targetPart = entry.targetId ? `(${escapePromptControlTags(entry.targetId)})` : "";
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
  } else if (input.nextBatchTargets && input.nextBatchTargets.length > 0) {
    const batchDesc = input.nextBatchTargets
      .map(
        (t) =>
          `${escapePromptControlTags(t.alias)}(${escapePromptControlTags(clampWithEllipsis(sanitizeInline(t.title), 24))})`,
      )
      .join(", ");
    if (input.intent === "enrich_content") {
      lines.push(
        `next_directive: 请优先为本批目标 [${batchDesc}] 使用 update_node 补全 80-180 字结构化正文与要点。`,
      );
    } else {
      lines.push(
        `next_directive: 请专注展开本批目标 [${batchDesc}]，为每个目标使用 create_node 并指定 parentId 创建 2-3 个包含 keyPoints 与 80-180 字 content 的子节点，并补充必要的 cross_link。`,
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

  const rawGraphProgress =
    input.outcome.createdNodes > 0 ||
    input.outcome.updatedNodes > 0 ||
    input.outcome.createdEdges > 0 ||
    input.outcome.deletedNodes > 0;
  // Intent drift on expand_children (0 created, only updated) counts as zero expansion progress
  // so repeated drift cleanly trips the pathological stall guard instead of looping forever.
  const madeProgress = input.intentDrift.drifted ? false : rawGraphProgress;
  const nextZeroProgressCount = madeProgress ? 0 : input.consecutiveZeroProgressSteps + 1;

  const stallLimit =
    input.stallGuardLimit !== undefined && Number.isFinite(input.stallGuardLimit)
      ? Math.max(1, Math.floor(input.stallGuardLimit))
      : DEFAULT_STALL_GUARD_LIMIT;

  const effectiveMaxSteps =
    input.maxSteps !== undefined && Number.isFinite(input.maxSteps) && input.maxSteps >= 1
      ? Math.floor(input.maxSteps)
      : Number.POSITIVE_INFINITY;

  // Pathological stall guard (e.g. 2 consecutive steps with 0 effective progress)
  if (nextZeroProgressCount >= stallLimit) {
    const stopReason: HarnessStopReason =
      input.intentDrift.drifted || input.driftRepairCountOnBatch > 0
        ? "intent_drift"
        : input.outcome.finishReason === "length"
          ? "truncated"
          : input.outcome.skippedOps > 0
            ? "all_skipped"
            : "stalled";
    return {
      action: "converge",
      stopReason,
      nextZeroProgressCount,
    };
  }

  const unresolvedUnion = dedupeIds([
    ...input.unresolvedCurrentBatchTargetIds,
    ...input.remainingTargetIds,
  ]);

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
    const repairTargets =
      input.currentBatchTargetIds.length > 0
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

  // 4. Autonomous model-signaled continuation (`<!--STEP_STATUS: continue-->`) when making real progress
  if (input.stepStatus === "continue" && madeProgress) {
    return {
      action: "continue_step",
      reason: "model_continue",
      targetNodeIds: [],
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
): string {
  const clauses: string[] = [];
  if (summary.createdNodes > 0 && summary.createdEdges > 0) {
    clauses.push(`新增 ${summary.createdNodes} 个节点、${summary.createdEdges} 条连线`);
  } else if (summary.createdNodes > 0) {
    clauses.push(`新增 ${summary.createdNodes} 个节点`);
  } else if (summary.createdEdges > 0) {
    clauses.push(`新增 ${summary.createdEdges} 条连线`);
  }

  if (summary.updatedNodes > 0) {
    clauses.push(`更新 ${summary.updatedNodes} 个节点`);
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
  const mutationText = formatAppliedMutationsClause(summary);
  const remainingRange = formatRemainingTargetsSummary(summary.remainingTargets);
  const stepsCompleted = summary.stepsCompleted ?? 0;

  if (options.status === "aborted") {
    if (hasAnyMutation) {
      const stepPrefix = stepsCompleted > 0 ? `前 ${stepsCompleted} 步已生效，` : "";
      return `已停止：${stepPrefix}${mutationText}。`;
    }
    return "已停止：这一轮没有改动图谱。";
  }

  if (options.status === "error") {
    if (hasAnyMutation) {
      return `部分完成：${mutationText}；后续步骤执行出错。`;
    }
    const shortErr = options.errorMessage
      ? clampWithEllipsis(sanitizeInline(options.errorMessage), 48)
      : "";
    return shortErr.length > 0
      ? `这一轮没有改动图谱。执行出错：${shortErr}。`
      : "这一轮没有改动图谱。执行出错。";
  }

  // Exact Designer §2.3 & Turn-3 bug rule: user asked to expand children, but 0 created & only updated!
  if (
    (options.intent === "expand_children" || summary.intentDriftDetected === true) &&
    summary.createdNodes === 0 &&
    summary.updatedNodes > 0
  ) {
    return `没有新增节点。只更新了 ${summary.updatedNodes} 个节点的正文。`;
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
    summary.truncated === true ||
    options.stopReason === "truncated" ||
    options.stopReason === "stalled" ||
    options.stopReason === "max_steps" ||
    options.stopReason === "intent_drift";

  if (isPartial) {
    if (remainingRange.length > 0) {
      return `部分完成：${mutationText}；${remainingRange} 还没展开。`;
    }
    return `部分完成：${mutationText}。`;
  }

  return `完成：${mutationText}。`;
}

/**
 * Filters raw model chat text when graph operations were executed:
 * - Pure Q&A turns preserve the model's full answer verbatim.
 * - Graph-mutating turns keep at most 1 concise non-numeric sentence (`<= 80` chars) and discard
 *   any sentence containing digits or Chinese numeral count claims so the model can NEVER contradict
 *   the real applied diff receipt.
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
    options.maxChars !== undefined && Number.isFinite(options.maxChars) && options.maxChars >= 1
      ? Math.floor(options.maxChars)
      : DEFAULT_MAX_SUPPLEMENT_CHARS;

  const sentenceMatches = trimmed.match(/[^。！？!?\n]+[。！？!?]?/g) ?? [trimmed];
  for (const rawSentence of sentenceMatches) {
    const sentence = sanitizeInline(rawSentence);
    if (sentence.length === 0) {
      continue;
    }
    if (NUMERIC_OR_COUNT_CLAIM_PATTERN.test(sentence)) {
      continue;
    }
    if (summary.createdNodes === 0 && FALSE_EXPANSION_VICTORY_PATTERN.test(sentence)) {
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
    | "remainingTargets"
    | "stepSummaries"
  >,
  postSnapshot: WorkspaceGraphSnapshot,
  options: DeriveSuggestedNextActionsOptions = {},
): BrainstormSuggestedAction[] {
  const actions: BrainstormSuggestedAction[] = [];

  const remainingTargets = summary.remainingTargets ?? [];
  if (remainingTargets.length > 0) {
    const rangeLabel = formatTargetRangeLabel(remainingTargets.map((t) => t.title));
    const label = clampWithEllipsis(
      rangeLabel.length > 0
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
      prompt: `继续展开以下未展开的模块，每个模块新增 2-3 个包含要点与正文的子节点：${titleList}`,
      primary: true,
      targetNodeIds: remainingTargets.map((t) => t.nodeId),
    });
  }

  const failedSteps = (summary.stepSummaries ?? []).filter(
    (s) =>
      s.status === "partial" ||
      s.status === "skipped" ||
      s.reasonCode !== undefined ||
      s.finishReason === "length",
  );
  const hasFailedOrDrifted =
    summary.truncated === true ||
    summary.intentDriftDetected === true ||
    summary.skippedOps > 0 ||
    failedSteps.length > 0 ||
    (options.intent === "expand_children" && summary.createdNodes === 0);

  if (hasFailedOrDrifted && actions.length < 2) {
    const failedTargetIds = dedupeIds(
      failedSteps.flatMap((s) => (s.targetNodeIds ? [...s.targetNodeIds] : [])),
    );
    actions.push({
      kind: "retry_failed",
      label: "重试未完成项",
      prompt:
        "请重试上一轮未完成或被跳过的展开项，使用 create_node 并指定 parentId 生成新的子节点与结构化正文。",
      primary: actions.length === 0,
      ...(failedTargetIds.length > 0 ? { targetNodeIds: failedTargetIds } : {}),
    });
  }

  if (postSnapshot.emptyBodyNodeIds.length > 0 && actions.length < 2) {
    actions.push({
      kind: "fill_content",
      label: "给已展开节点补正文",
      prompt:
        "请为当前缺少正文的节点补充 80-180 字的结构化 Markdown 正文，阐明核心机制、关键权衡与例子。",
      primary: false,
      targetNodeIds: postSnapshot.emptyBodyNodeIds.slice(0, 12),
    });
  }

  const allL1ExpandedToDepth2 =
    postSnapshot.moduleCoverage.length >= 2 &&
    postSnapshot.moduleCoverage.every((m) => m.maxSubtreeDepth >= 2);
  const crossLinkThreshold = Math.max(2, Math.floor(postSnapshot.moduleCoverage.length / 2));
  const hasFewCrossLinks = (options.crossLinkCount ?? 0) < crossLinkThreshold;

  if (allL1ExpandedToDepth2 && hasFewCrossLinks && actions.length < 2) {
    actions.push({
      kind: "add_cross_links",
      label: "补齐跨分支关系",
      prompt:
        "请梳理各一级模块与子节点之间的逻辑依赖、对比与制约关系，补充简洁（2-4字）的 cross_link 跨分支连线。",
      primary: false,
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
  const madeMutation =
    outcome.createdNodes > 0 ||
    outcome.updatedNodes > 0 ||
    outcome.createdEdges > 0 ||
    outcome.deletedNodes > 0;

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
    reasonText = `仅更新了 ${outcome.updatedNodes} 个节点，未新增子节点`;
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
    skippedOps: outcome.skippedOps,
    finishReason: outcome.finishReason,
  };
}
