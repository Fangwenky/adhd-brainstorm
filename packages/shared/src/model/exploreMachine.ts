import type { ContextMessage } from "./adapter.js";
import type {
  AgentExecutionMode,
  ExploreClarifyQuestion,
  ExploreClarifySubmission,
  ExploreConvergenceReason,
  ExploreConvergenceSummary,
  ExplorePhase,
  ExploreProgressSourceDomain,
  ExploreProgressStatus,
  ExploreProgressStep,
  ExploreProgressStepId,
  UserSteeringMessage,
} from "./agentTools.js";
import { escapePromptControlTags } from "./promptTags.js";

/**
 * Loop-safety and critic thresholds ONLY — intentionally omits any hard step, node, or search caps
 * in accordance with the v0.7 unbounded-exploration iron law.
 */
export interface ExploreLoopFuseConfig {
  /** Consecutive tool rounds with zero effective graph/research progress before fusing (default 3). */
  readonly maxConsecutiveZeroProgressRounds: number;
  /** Identical `(toolName, canonicalArgs)` consecutive calls before fusing (default 3). */
  readonly maxRepeatedToolSignatureCount: number;
  /** Minimum newly created nodes that triggers a single lightweight critic pass (default 5). */
  readonly criticMinCreatedNodes: number;
}

export const DEFAULT_EXPLORE_LOOP_FUSE_CONFIG: Readonly<ExploreLoopFuseConfig> = {
  maxConsecutiveZeroProgressRounds: 3,
  maxRepeatedToolSignatureCount: 3,
  criticMinCreatedNodes: 5,
};

export const EXPLORE_PROGRESS_STEP_LABELS: Readonly<Record<ExploreProgressStepId, string>> = {
  orient: "思考探索框架",
  research: "联网搜索与资料阅读",
  build: "实时构建图谱节点",
  critic: "空间排布优化与自检",
};

const MAX_CLARIFY_QUESTIONS = 3;
const MAX_PROGRESS_QUERIES = 16;
const MAX_PROGRESS_DOMAINS = 16;

export interface ExploreMachineState {
  readonly mode: AgentExecutionMode;
  readonly phase: ExplorePhase;
  readonly clarificationTriggered: boolean;
  readonly pendingClarifyQuestions: readonly ExploreClarifyQuestion[];
  readonly clarifySubmission: ExploreClarifySubmission | null;
  readonly clarifySummary: string | null;
  readonly createdNodeCount: number;
  readonly updatedNodeCount: number;
  readonly searchCount: number;
  readonly fetchedSourceCount: number;
  readonly criticCompleted: boolean;
  readonly consecutiveZeroProgressRounds: number;
  readonly lastToolSignature: string | null;
  readonly repeatedToolSignatureCount: number;
  readonly pendingSteeringQueue: readonly UserSteeringMessage[];
  readonly progressSteps: readonly ExploreProgressStep[];
  readonly fuseTrippedReason: "stall_fuse" | "duplicate_tool_fuse" | null;
  readonly convergenceSummary: ExploreConvergenceSummary | null;
}

export type ExploreMachineEvent =
  | { readonly type: "start"; readonly mode: AgentExecutionMode }
  | {
      readonly type: "ask_user_requested";
      readonly questions: readonly ExploreClarifyQuestion[];
      readonly summary?: string;
    }
  | { readonly type: "user_answer_submitted"; readonly submission: ExploreClarifySubmission }
  | { readonly type: "begin_execution" }
  | {
      readonly type: "tool_round_completed";
      readonly createdNodes: number;
      readonly updatedNodes: number;
      readonly searchCount?: number;
      readonly fetchedSources?: number;
      readonly madeProgress: boolean;
      readonly queries?: readonly string[];
      readonly domains?: readonly ExploreProgressSourceDomain[];
      readonly researchDegradedDetail?: string;
    }
  | { readonly type: "steering_enqueued"; readonly message: UserSteeringMessage }
  | { readonly type: "steering_consumed"; readonly messageIds: readonly string[] }
  | { readonly type: "execution_finished" }
  | { readonly type: "critic_started" }
  | { readonly type: "critic_finished"; readonly summary?: ExploreConvergenceSummary }
  | { readonly type: "converged"; readonly summary?: ExploreConvergenceSummary }
  | { readonly type: "abort" };

function normalizePositiveThreshold(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value) || value < 1) {
    return fallback;
  }
  return Math.floor(value);
}

function normalizeNonNegativeCount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

export function isExploreTerminalPhase(phase: ExplorePhase): boolean {
  return phase === "converged" || phase === "aborted";
}

export function createInitialExploreProgressSteps(
  mode: AgentExecutionMode = "explore",
): readonly ExploreProgressStep[] {
  const isExplore = mode === "explore";
  return [
    {
      id: "orient",
      label: EXPLORE_PROGRESS_STEP_LABELS.orient,
      status: isExplore ? "active" : "done",
    },
    {
      id: "research",
      label: EXPLORE_PROGRESS_STEP_LABELS.research,
      status: "pending",
    },
    {
      id: "build",
      label: EXPLORE_PROGRESS_STEP_LABELS.build,
      status: isExplore ? "pending" : "active",
    },
    {
      id: "critic",
      label: EXPLORE_PROGRESS_STEP_LABELS.critic,
      status: "pending",
    },
  ];
}

function ensureProgressSteps(
  steps: readonly ExploreProgressStep[],
  mode: AgentExecutionMode,
): readonly ExploreProgressStep[] {
  if (steps.length === 4) {
    return steps;
  }
  const byId = new Map<ExploreProgressStepId, ExploreProgressStep>();
  for (const step of steps) {
    byId.set(step.id, step);
  }
  return createInitialExploreProgressSteps(mode).map(
    (fallback) => byId.get(fallback.id) ?? fallback,
  );
}

function updateProgressStep(
  steps: readonly ExploreProgressStep[],
  mode: AgentExecutionMode,
  id: ExploreProgressStepId,
  updater: (step: ExploreProgressStep) => ExploreProgressStep,
): readonly ExploreProgressStep[] {
  const base = ensureProgressSteps(steps, mode);
  return base.map((step) => (step.id === id ? updater(step) : step));
}

function finalizeProgressSteps(
  steps: readonly ExploreProgressStep[],
  mode: AgentExecutionMode,
  terminalStatus: "done" | "aborted",
): readonly ExploreProgressStep[] {
  const base = ensureProgressSteps(steps, mode);
  return base.map((step) => {
    if (step.status === "active") {
      if (step.id === "critic" && step.detail === "自检整理中…") {
        const { detail: _staleDetail, ...rest } = step;
        return { ...rest, status: terminalStatus };
      }
      return { ...step, status: terminalStatus };
    }
    return step;
  });
}

function sanitizeHttpDomainEntry(
  entry: ExploreProgressSourceDomain,
): ExploreProgressSourceDomain | null {
  const rawUrl = entry.url.trim();
  if (rawUrl.length === 0) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return null;
  }
  const domain = (entry.domain.trim() || parsed.hostname).replace(/^www\./i, "");
  if (domain.length === 0) {
    return null;
  }
  const title = entry.title?.trim();
  return {
    domain,
    url: parsed.href,
    ...(title && title.length > 0 ? { title } : {}),
  };
}

function mergeUniqueQueries(
  existing: readonly string[] | undefined,
  incoming: readonly string[] | undefined,
): readonly string[] | undefined {
  if ((!existing || existing.length === 0) && (!incoming || incoming.length === 0)) {
    return undefined;
  }
  const merged: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...(existing ?? []), ...(incoming ?? [])]) {
    const clean = raw.trim();
    if (clean.length === 0) {
      continue;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    merged.push(clean);
    if (merged.length >= MAX_PROGRESS_QUERIES) {
      break;
    }
  }
  return merged.length > 0 ? merged : undefined;
}

function mergeUniqueDomains(
  existing: readonly ExploreProgressSourceDomain[] | undefined,
  incoming: readonly ExploreProgressSourceDomain[] | undefined,
): readonly ExploreProgressSourceDomain[] | undefined {
  if ((!existing || existing.length === 0) && (!incoming || incoming.length === 0)) {
    return undefined;
  }
  const merged: ExploreProgressSourceDomain[] = [];
  const seenUrls = new Set<string>();
  for (const raw of [...(existing ?? []), ...(incoming ?? [])]) {
    const clean = sanitizeHttpDomainEntry(raw);
    if (!clean || seenUrls.has(clean.url)) {
      continue;
    }
    seenUrls.add(clean.url);
    merged.push(clean);
    if (merged.length >= MAX_PROGRESS_DOMAINS) {
      break;
    }
  }
  return merged.length > 0 ? merged : undefined;
}

function formatResearchMetric(searchCount: number, fetchedSourceCount: number): string | undefined {
  if (searchCount > 0 && fetchedSourceCount > 0) {
    return `${searchCount} 词 · ${fetchedSourceCount} 篇`;
  }
  if (searchCount > 0) {
    return `${searchCount} 词`;
  }
  if (fetchedSourceCount > 0) {
    return `${fetchedSourceCount} 篇`;
  }
  return undefined;
}

function formatBuildMetric(createdNodeCount: number, updatedNodeCount: number): string | undefined {
  if (createdNodeCount > 0 && updatedNodeCount > 0) {
    return `+${createdNodeCount} 节点 · 更新 ${updatedNodeCount}`;
  }
  if (createdNodeCount > 0) {
    return `+${createdNodeCount} 节点`;
  }
  if (updatedNodeCount > 0) {
    return `更新 ${updatedNodeCount} 节点`;
  }
  return undefined;
}

function sanitizeClarifyQuestions(
  questions: readonly ExploreClarifyQuestion[],
): readonly ExploreClarifyQuestion[] {
  const valid: ExploreClarifyQuestion[] = [];
  const seenIds = new Set<string>();
  for (const q of questions) {
    if (valid.length >= MAX_CLARIFY_QUESTIONS) {
      break;
    }
    const id = q.id.trim();
    const prompt = q.question.trim();
    if (id.length === 0 || prompt.length === 0 || seenIds.has(id)) {
      continue;
    }
    const cleanOptions = q.options
      .map((opt) => ({
        label: opt.label.trim(),
        value: opt.value.trim(),
        ...(opt.recommended ? { recommended: true } : {}),
      }))
      .filter((opt) => opt.label.length > 0 && opt.value.length > 0);
    if (cleanOptions.length === 0) {
      continue;
    }
    seenIds.add(id);
    valid.push({
      id,
      question: prompt,
      options: cleanOptions,
      ...(q.allowCustom !== undefined ? { allowCustom: q.allowCustom } : {}),
      ...(q.multiSelect !== undefined ? { multiSelect: q.multiSelect } : {}),
    });
  }
  return valid;
}

function normalizeSingleLineText(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Formats a compact single-line summary for the collapsed 28px clarification bar.
 */
export function buildExploreClarifySummary(
  questions: readonly ExploreClarifyQuestion[],
  submission: ExploreClarifySubmission,
): string {
  if (submission.skipped) {
    return "已跳过澄清 · 按全维度默认探索";
  }

  const questionById = new Map<string, ExploreClarifyQuestion>();
  for (const question of questions) {
    questionById.set(question.id, question);
  }

  const segments: string[] = [];
  for (const answer of submission.answers) {
    const question = questionById.get(answer.questionId);
    const labelByValue = new Map<string, string>();
    if (question) {
      for (const opt of question.options) {
        labelByValue.set(opt.value, opt.label);
      }
    }
    const chosenLabels = answer.selectedValues
      .map((value) => normalizeSingleLineText(labelByValue.get(value) ?? value))
      .filter((label) => label.length > 0);
    const customText = normalizeSingleLineText(answer.customText ?? "");
    const parts = customText.length > 0 ? [...chosenLabels, customText] : chosenLabels;
    if (parts.length > 0) {
      segments.push(parts.join(" / "));
    }
  }

  const customNote = normalizeSingleLineText(submission.customNote ?? "");
  if (customNote.length > 0) {
    segments.push(customNote);
  }

  if (segments.length === 0) {
    return "已确认 · 按默认方向开始探索";
  }
  return `已确认：${segments.join(" · ")}`;
}

/**
 * Builds the canonical JSON payload fed back as a `role: "tool"` message to resume an
 * `ask_user` pause while preserving the upstream Prompt Cache prefix.
 */
export function buildExploreClarifyToolResultPayload(
  questions: readonly ExploreClarifyQuestion[],
  submission: ExploreClarifySubmission,
): string {
  const questionById = new Map<string, ExploreClarifyQuestion>();
  for (const question of questions) {
    questionById.set(question.id, question);
  }

  const summaryLine = escapePromptControlTags(buildExploreClarifySummary(questions, submission));
  const resolvedAnswers = submission.answers.map((answer) => {
    const question = questionById.get(answer.questionId);
    const labelByValue = new Map<string, string>();
    if (question) {
      for (const opt of question.options) {
        labelByValue.set(opt.value, opt.label);
      }
    }
    const safeCustomText =
      answer.customText && answer.customText.trim().length > 0
        ? escapePromptControlTags(answer.customText.trim())
        : undefined;
    return {
      questionId: escapePromptControlTags(answer.questionId),
      ...(question ? { question: escapePromptControlTags(question.question) } : {}),
      selectedValues: answer.selectedValues.map((value) => escapePromptControlTags(value)),
      selectedLabels: answer.selectedValues.map((value) =>
        escapePromptControlTags(labelByValue.get(value) ?? value),
      ),
      ...(safeCustomText !== undefined ? { customText: safeCustomText } : {}),
    };
  });

  const safeCustomNote =
    submission.customNote && submission.customNote.trim().length > 0
      ? escapePromptControlTags(submission.customNote.trim())
      : undefined;

  const payload = {
    status: submission.skipped ? "skipped" : "answered",
    skipped: submission.skipped,
    summaryLine,
    answers: resolvedAnswers,
    ...(safeCustomNote !== undefined ? { customNote: safeCustomNote } : {}),
    submittedAt: submission.submittedAt,
    instruction: submission.skipped
      ? "User skipped clarification. Proceed directly with sensible default assumptions and begin researching and building the map."
      : "User answered your clarifying questions. Honor these choices and immediately begin researching and building the map. Do NOT call ask_user again in this run.",
  };

  return JSON.stringify(payload);
}

/**
 * Constructs a standard `role: "tool"` `ContextMessage` for resuming an `ask_user` tool call.
 */
export function createExploreClarifyToolMessage(
  toolCallId: string,
  questions: readonly ExploreClarifyQuestion[],
  submission: ExploreClarifySubmission,
): ContextMessage {
  return {
    role: "tool",
    toolCallId,
    toolName: "ask_user",
    content: buildExploreClarifyToolResultPayload(questions, submission),
  };
}

/**
 * Formats queued mid-run user steering messages into a safely escaped `<user_steering>` block.
 */
export function formatSteeringMessagesBlock(
  messages: readonly UserSteeringMessage[],
): string | null {
  const lines: string[] = [];
  for (const msg of messages) {
    const trimmed = msg.text.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const prefix = msg.immediate ? "[IMMEDIATE] " : "";
    lines.push(`- ${prefix}${escapePromptControlTags(trimmed)}`);
  }
  if (lines.length === 0) {
    return null;
  }
  return `<user_steering priority="highest">\n${lines.join("\n")}\n</user_steering>`;
}

/**
 * Atomically drains all pending steering messages for injection at the next tool boundary.
 */
export function drainExploreSteeringQueue(state: ExploreMachineState): {
  readonly nextState: ExploreMachineState;
  readonly drained: readonly UserSteeringMessage[];
  readonly formattedPromptBlock: string | null;
} {
  if (state.pendingSteeringQueue.length === 0) {
    return {
      nextState: state,
      drained: [],
      formattedPromptBlock: null,
    };
  }
  const drained = [...state.pendingSteeringQueue];
  const nextState = transitionExploreMachine(state, {
    type: "steering_consumed",
    messageIds: drained.map((msg) => msg.id),
  });
  return {
    nextState,
    drained,
    formattedPromptBlock: formatSteeringMessagesBlock(drained),
  };
}

function stableJsonNormalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stableJsonNormalize(item));
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const [key, val] of entries) {
      sorted[key] = stableJsonNormalize(val);
    }
    return sorted;
  }
  return value;
}

/**
 * Computes a deterministic `(toolName, canonicalArgs)` signature so semantically identical
 * JSON argument objects with different key ordering produce the exact same signature.
 */
export function canonicalizeExploreToolSignature(toolName: string, canonicalArgs: string): string {
  const cleanTool = toolName.trim();
  const trimmedArgs = canonicalArgs.trim();
  if (trimmedArgs.length === 0) {
    return `${cleanTool}::`;
  }
  try {
    const parsed: unknown = JSON.parse(trimmedArgs);
    return `${cleanTool}::${JSON.stringify(stableJsonNormalize(parsed))}`;
  } catch {
    return `${cleanTool}::${trimmedArgs}`;
  }
}

function buildDefaultConvergenceSummary(
  state: ExploreMachineState,
  reason: ExploreConvergenceReason,
  override?: ExploreConvergenceSummary,
): ExploreConvergenceSummary {
  if (override) {
    return {
      ...override,
      createdNodeCount: override.createdNodeCount ?? state.createdNodeCount,
      sourceCount: override.sourceCount ?? state.fetchedSourceCount,
      reason: override.reason ?? reason,
    };
  }

  let summary: string;
  switch (reason) {
    case "stall_fuse":
      summary = `连续多轮未产生新的图谱或调研进展，已自动收敛并保留已生成的 ${state.createdNodeCount} 个节点。`;
      break;
    case "duplicate_tool_fuse":
      summary = `检测到重复工具调用循环，已自动安全熔断并保留已生成的 ${state.createdNodeCount} 个节点。`;
      break;
    case "aborted":
      summary = `已停止探索，并保留已生成的 ${state.createdNodeCount} 个节点。`;
      break;
    case "critic_completed":
      summary = `探索与自检完成，共新增 ${state.createdNodeCount} 个节点。`;
      break;
    default:
      summary = `探索完成，共新增 ${state.createdNodeCount} 个节点。`;
      break;
  }

  return {
    summary,
    createdNodeCount: state.createdNodeCount,
    sourceCount: state.fetchedSourceCount,
    reason,
  };
}

/**
 * Creates a fresh immutable Explore Mode machine state in `idle` phase.
 */
export function createExploreMachineState(
  mode: AgentExecutionMode = "explore",
): ExploreMachineState {
  return {
    mode,
    phase: "idle",
    clarificationTriggered: false,
    pendingClarifyQuestions: [],
    clarifySubmission: null,
    clarifySummary: null,
    createdNodeCount: 0,
    updatedNodeCount: 0,
    searchCount: 0,
    fetchedSourceCount: 0,
    criticCompleted: false,
    consecutiveZeroProgressRounds: 0,
    lastToolSignature: null,
    repeatedToolSignatureCount: 0,
    pendingSteeringQueue: [],
    progressSteps: [],
    fuseTrippedReason: null,
    convergenceSummary: null,
  };
}

/**
 * Pure deterministic reducer for the Explore Mode lifecycle:
 * `idle` -> `clarifying` -> (`waiting_user_answer`) -> `planning_and_executing` -> (`critic_self_check`) -> `converged` | `aborted`.
 *
 * Strictly omits any hard step, node, or search count caps; only trips loop-safety fuses
 * (`stall_fuse`, `duplicate_tool_fuse`) when consecutive rounds make zero progress or repeat identical tool calls.
 */
export function transitionExploreMachine(
  state: ExploreMachineState,
  event: ExploreMachineEvent,
  config?: Partial<ExploreLoopFuseConfig>,
): ExploreMachineState {
  switch (event.type) {
    case "start": {
      const nextPhase: ExplorePhase =
        event.mode === "explore" ? "clarifying" : "planning_and_executing";
      return {
        ...createExploreMachineState(event.mode),
        phase: nextPhase,
        progressSteps: createInitialExploreProgressSteps(event.mode),
      };
    }

    case "ask_user_requested": {
      if (
        state.mode !== "explore" ||
        state.phase !== "clarifying" ||
        state.clarificationTriggered
      ) {
        return state;
      }
      const validQuestions = sanitizeClarifyQuestions(event.questions);
      if (validQuestions.length === 0) {
        return state;
      }
      const summaryText = event.summary?.trim();
      const nextSteps = updateProgressStep(state.progressSteps, state.mode, "orient", (step) => ({
        ...step,
        status: "active",
        metric: `待确认 ${validQuestions.length} 题`,
        ...(summaryText && summaryText.length > 0 ? { detail: summaryText } : {}),
      }));
      return {
        ...state,
        phase: "waiting_user_answer",
        clarificationTriggered: true,
        pendingClarifyQuestions: validQuestions,
        progressSteps: nextSteps,
      };
    }

    case "user_answer_submitted": {
      if (state.phase !== "waiting_user_answer") {
        return state;
      }
      const clarifySummary = buildExploreClarifySummary(
        state.pendingClarifyQuestions,
        event.submission,
      );
      let nextSteps = updateProgressStep(state.progressSteps, state.mode, "orient", (step) => ({
        ...step,
        status: "done",
        metric: event.submission.skipped ? "已跳过澄清" : "已确认方向",
        detail: clarifySummary,
      }));
      nextSteps = updateProgressStep(nextSteps, state.mode, "build", (step) => ({
        ...step,
        status: step.status === "pending" ? "active" : step.status,
      }));
      return {
        ...state,
        phase: "planning_and_executing",
        pendingClarifyQuestions: [],
        clarifySubmission: event.submission,
        clarifySummary,
        consecutiveZeroProgressRounds: 0,
        lastToolSignature: null,
        repeatedToolSignatureCount: 0,
        progressSteps: nextSteps,
      };
    }

    case "begin_execution": {
      if (state.phase !== "clarifying" && state.phase !== "waiting_user_answer") {
        return state;
      }
      const orientMetric = state.phase === "waiting_user_answer" ? "已跳过澄清" : "需求清晰";
      let nextSteps = updateProgressStep(state.progressSteps, state.mode, "orient", (step) => ({
        ...step,
        status: "done",
        metric: !step.metric || step.metric.startsWith("待确认") ? orientMetric : step.metric,
      }));
      nextSteps = updateProgressStep(nextSteps, state.mode, "build", (step) => ({
        ...step,
        status: step.status === "pending" ? "active" : step.status,
      }));
      return {
        ...state,
        phase: "planning_and_executing",
        pendingClarifyQuestions: [],
        progressSteps: nextSteps,
      };
    }

    case "tool_round_completed": {
      if (
        state.phase !== "clarifying" &&
        state.phase !== "planning_and_executing" &&
        state.phase !== "critic_self_check"
      ) {
        return state;
      }

      const deltaCreated = normalizeNonNegativeCount(event.createdNodes);
      const deltaUpdated = normalizeNonNegativeCount(event.updatedNodes);
      const deltaSearches = normalizeNonNegativeCount(event.searchCount);
      const deltaFetched = normalizeNonNegativeCount(event.fetchedSources);

      const nextCreated = state.createdNodeCount + deltaCreated;
      const nextUpdated = state.updatedNodeCount + deltaUpdated;
      const nextSearches = state.searchCount + deltaSearches;
      const nextFetched = state.fetchedSourceCount + deltaFetched;

      const madeEffectiveProgress =
        event.madeProgress ||
        deltaCreated > 0 ||
        deltaUpdated > 0 ||
        deltaSearches > 0 ||
        deltaFetched > 0;

      const nextZeroRounds = madeEffectiveProgress ? 0 : state.consecutiveZeroProgressRounds + 1;
      const maxZeroRounds = normalizePositiveThreshold(
        config?.maxConsecutiveZeroProgressRounds,
        DEFAULT_EXPLORE_LOOP_FUSE_CONFIG.maxConsecutiveZeroProgressRounds,
      );

      const nextPhaseBase: ExplorePhase =
        state.phase === "clarifying" ? "planning_and_executing" : state.phase;

      let nextSteps = updateProgressStep(state.progressSteps, state.mode, "orient", (step) => ({
        ...step,
        status: "done",
      }));

      const researchTouchedThisRound =
        deltaSearches > 0 ||
        deltaFetched > 0 ||
        (event.queries !== undefined && event.queries.length > 0) ||
        (event.domains !== undefined && event.domains.length > 0) ||
        (event.researchDegradedDetail !== undefined &&
          event.researchDegradedDetail.trim().length > 0);

      if (researchTouchedThisRound || nextSearches > 0 || nextFetched > 0) {
        nextSteps = updateProgressStep(nextSteps, state.mode, "research", (step) => {
          const queries = mergeUniqueQueries(step.queries, event.queries);
          const domains = mergeUniqueDomains(step.domains, event.domains);
          const metric = formatResearchMetric(nextSearches, nextFetched);
          const degradedText = event.researchDegradedDetail?.trim();
          const recoveredFromDegraded =
            !degradedText && researchTouchedThisRound && step.status === "degraded";
          const nextStatus: ExploreProgressStatus = degradedText
            ? "degraded"
            : researchTouchedThisRound
              ? nextPhaseBase === "critic_self_check"
                ? "done"
                : "active"
              : step.status === "degraded"
                ? "degraded"
                : "done";
          const { detail: existingDetail, ...stepWithoutDetail } = step;
          const nextDetail = degradedText
            ? degradedText
            : recoveredFromDegraded
              ? undefined
              : existingDetail;
          return {
            ...stepWithoutDetail,
            status: nextStatus,
            ...(metric !== undefined ? { metric } : {}),
            ...(nextDetail !== undefined ? { detail: nextDetail } : {}),
            ...(queries !== undefined ? { queries } : {}),
            ...(domains !== undefined ? { domains } : {}),
          };
        });
      }

      const buildMetric = formatBuildMetric(nextCreated, nextUpdated);
      nextSteps = updateProgressStep(nextSteps, state.mode, "build", (step) => ({
        ...step,
        status:
          nextPhaseBase === "critic_self_check"
            ? "done"
            : deltaCreated > 0 || deltaUpdated > 0 || step.status === "pending"
              ? "active"
              : step.status,
        ...(buildMetric !== undefined ? { metric: buildMetric } : {}),
      }));

      const nextState: ExploreMachineState = {
        ...state,
        phase: nextPhaseBase,
        createdNodeCount: nextCreated,
        updatedNodeCount: nextUpdated,
        searchCount: nextSearches,
        fetchedSourceCount: nextFetched,
        consecutiveZeroProgressRounds: nextZeroRounds,
        progressSteps: nextSteps,
      };

      if (nextZeroRounds >= maxZeroRounds) {
        return {
          ...nextState,
          phase: "converged",
          pendingSteeringQueue: [],
          fuseTrippedReason: "stall_fuse",
          progressSteps: finalizeProgressSteps(nextSteps, state.mode, "done"),
          convergenceSummary: buildDefaultConvergenceSummary(nextState, "stall_fuse"),
        };
      }

      return nextState;
    }

    case "steering_enqueued": {
      if (state.phase === "idle" || isExploreTerminalPhase(state.phase)) {
        return state;
      }
      const trimmedText = event.message.text.trim();
      const trimmedId = event.message.id.trim();
      if (trimmedText.length === 0 || trimmedId.length === 0) {
        return state;
      }
      if (state.pendingSteeringQueue.some((item) => item.id === trimmedId)) {
        return state;
      }
      return {
        ...state,
        consecutiveZeroProgressRounds: 0,
        lastToolSignature: null,
        repeatedToolSignatureCount: 0,
        pendingSteeringQueue: [
          ...state.pendingSteeringQueue,
          {
            ...event.message,
            id: trimmedId,
            text: trimmedText,
          },
        ],
      };
    }

    case "steering_consumed": {
      if (state.pendingSteeringQueue.length === 0 || event.messageIds.length === 0) {
        return state;
      }
      const consumedSet = new Set(event.messageIds);
      const remaining = state.pendingSteeringQueue.filter((item) => !consumedSet.has(item.id));
      if (remaining.length === state.pendingSteeringQueue.length) {
        return state;
      }
      return {
        ...state,
        pendingSteeringQueue: remaining,
      };
    }

    case "execution_finished": {
      if (state.phase !== "clarifying" && state.phase !== "planning_and_executing") {
        return state;
      }
      const executionState: ExploreMachineState =
        state.phase === "clarifying" ? { ...state, phase: "planning_and_executing" } : state;

      if (shouldTriggerExploreCritic(executionState, config)) {
        let nextSteps = finalizeProgressSteps(executionState.progressSteps, state.mode, "done");
        nextSteps = updateProgressStep(nextSteps, state.mode, "critic", (step) => ({
          ...step,
          status: "active",
          detail: "自检整理中…",
        }));
        return {
          ...executionState,
          phase: "critic_self_check",
          consecutiveZeroProgressRounds: 0,
          lastToolSignature: null,
          repeatedToolSignatureCount: 0,
          progressSteps: nextSteps,
        };
      }

      const nextSteps = finalizeProgressSteps(executionState.progressSteps, state.mode, "done");
      return {
        ...executionState,
        phase: "converged",
        pendingSteeringQueue: [],
        progressSteps: nextSteps,
        convergenceSummary: buildDefaultConvergenceSummary(executionState, "completed"),
      };
    }

    case "critic_started": {
      if (
        state.mode !== "explore" ||
        (state.phase !== "planning_and_executing" && state.phase !== "critic_self_check")
      ) {
        return state;
      }
      let nextSteps = finalizeProgressSteps(state.progressSteps, state.mode, "done");
      nextSteps = updateProgressStep(nextSteps, state.mode, "critic", (step) => ({
        ...step,
        status: "active",
        detail: "自检整理中…",
      }));
      return {
        ...state,
        phase: "critic_self_check",
        consecutiveZeroProgressRounds: 0,
        lastToolSignature: null,
        repeatedToolSignatureCount: 0,
        progressSteps: nextSteps,
      };
    }

    case "critic_finished": {
      if (state.phase !== "critic_self_check") {
        return state;
      }
      let nextSteps = finalizeProgressSteps(state.progressSteps, state.mode, "done");
      nextSteps = updateProgressStep(nextSteps, state.mode, "critic", (step) => ({
        ...step,
        status: "done",
        metric: "已完成自检",
        detail: "已完成结构与空间自检",
      }));
      return {
        ...state,
        phase: "converged",
        criticCompleted: true,
        pendingSteeringQueue: [],
        progressSteps: nextSteps,
        convergenceSummary: buildDefaultConvergenceSummary(
          state,
          "critic_completed",
          event.summary,
        ),
      };
    }

    case "converged": {
      if (state.phase === "idle" || isExploreTerminalPhase(state.phase)) {
        return state;
      }
      const nextSteps = finalizeProgressSteps(state.progressSteps, state.mode, "done");
      return {
        ...state,
        phase: "converged",
        pendingClarifyQuestions: [],
        pendingSteeringQueue: [],
        progressSteps: nextSteps,
        convergenceSummary: buildDefaultConvergenceSummary(state, "completed", event.summary),
      };
    }

    case "abort": {
      if (state.phase === "idle" || isExploreTerminalPhase(state.phase)) {
        return state;
      }
      const nextSteps = finalizeProgressSteps(state.progressSteps, state.mode, "aborted");
      return {
        ...state,
        phase: "aborted",
        pendingClarifyQuestions: [],
        pendingSteeringQueue: [],
        progressSteps: nextSteps,
        convergenceSummary: buildDefaultConvergenceSummary(state, "aborted"),
      };
    }

    default:
      return state;
  }
}

/**
 * Determines whether a single lightweight on-demand Critic self-check pass should trigger:
 * - Only in `explore` mode
 * - Only when Critic has not yet completed and no loop fuse has tripped
 * - Only when active (`planning_and_executing` or `critic_self_check`)
 * - Triggered when newly created nodes `>= criticMinCreatedNodes` (default 5) OR clarification ran
 */
export function shouldTriggerExploreCritic(
  state: ExploreMachineState,
  config?: Partial<ExploreLoopFuseConfig>,
): boolean {
  if (
    state.mode !== "explore" ||
    state.criticCompleted ||
    state.fuseTrippedReason !== null ||
    (state.phase !== "planning_and_executing" && state.phase !== "critic_self_check")
  ) {
    return false;
  }
  const minCreatedNodes = normalizePositiveThreshold(
    config?.criticMinCreatedNodes,
    DEFAULT_EXPLORE_LOOP_FUSE_CONFIG.criticMinCreatedNodes,
  );
  return state.createdNodeCount >= minCreatedNodes || state.clarificationTriggered;
}

/**
 * Records a canonicalized `(toolName, canonicalArgs)` signature and trips `duplicate_tool_fuse`
 * when the exact same tool call repeats consecutively `>= maxRepeatedToolSignatureCount` (default 3) times.
 * Returns `state` unchanged when idle, waiting for user clarification, or already terminal.
 */
export function recordExploreToolSignature(
  state: ExploreMachineState,
  toolName: string,
  canonicalArgs: string,
  config?: Partial<ExploreLoopFuseConfig>,
): ExploreMachineState {
  if (
    state.phase === "idle" ||
    state.phase === "waiting_user_answer" ||
    isExploreTerminalPhase(state.phase)
  ) {
    return state;
  }

  const signature = canonicalizeExploreToolSignature(toolName, canonicalArgs);
  const nextCount =
    state.lastToolSignature === signature ? state.repeatedToolSignatureCount + 1 : 1;
  const maxRepeated = normalizePositiveThreshold(
    config?.maxRepeatedToolSignatureCount,
    DEFAULT_EXPLORE_LOOP_FUSE_CONFIG.maxRepeatedToolSignatureCount,
  );

  if (nextCount >= maxRepeated) {
    const fusedSteps = finalizeProgressSteps(state.progressSteps, state.mode, "done");
    const fusedState: ExploreMachineState = {
      ...state,
      phase: "converged",
      pendingSteeringQueue: [],
      lastToolSignature: signature,
      repeatedToolSignatureCount: nextCount,
      fuseTrippedReason: "duplicate_tool_fuse",
      progressSteps: fusedSteps,
    };
    return {
      ...fusedState,
      convergenceSummary: buildDefaultConvergenceSummary(fusedState, "duplicate_tool_fuse"),
    };
  }

  return {
    ...state,
    lastToolSignature: signature,
    repeatedToolSignatureCount: nextCount,
  };
}
