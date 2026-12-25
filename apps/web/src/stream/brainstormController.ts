import {
  type AdapterKind,
  type AdapterRuntimeContext,
  type AgentExecutionMode,
  type ApplySingleOpResult,
  analyzeBulletHoardingInStep,
  type BrainstormAppliedSummary,
  type BrainstormHistoryTurn,
  type BrainstormIntentKind,
  type BrainstormRemainingTarget,
  type BrainstormStepSummary,
  type BrainstormTurnUndoEntry,
  buildBrainstormPromptMessages,
  buildExploreSystemPrompt,
  buildHonestTurnFactSummary,
  buildSpatialLayoutSnapshot,
  buildStepObservation,
  buildStepSummaryRecord,
  buildToolCallingSystemPrompt,
  type CanvasEdge,
  type CanvasNode,
  CHAT_MESSAGE_BOUNDS,
  type ChatMessage,
  type ContextMessage,
  clampUtf16Safe,
  classifyBrainstormIntent,
  computeDirectChildCountByNodeId,
  countEffectiveCompletedSteps,
  createBrainstormStreamParser,
  createBrainstormTurnExecutor,
  createChatMessage,
  createExploreClarifyToolMessage,
  createExploreMachineState,
  decideNextHarnessAction,
  deriveSuggestedNextActions,
  deriveWorkspaceGroups,
  detectIntentDrift,
  drainExploreSteeringQueue,
  type ExploreAttachedSource,
  type ExploreClarifyQuestion,
  type ExploreClarifySubmission,
  type ExploreConvergenceSummary,
  type ExploreLoopFuseConfig,
  type ExploreMachineState,
  type ExplorePhase,
  type ExploreProgressSourceDomain,
  type ExploreProgressStep,
  escapePromptControlTags,
  estimateNodeSize,
  executeInspectBranchTool,
  executeReadNodesTool,
  executeSearchWorkspaceTool,
  type FetchUrlArgs,
  formatSpatialLayoutOverview,
  formatSpatialSummaryForPrompt,
  formatTargetRangeLabel,
  type GraphOp,
  type GraphOpSkippedEntry,
  type GraphOpsState,
  getToolsForMode,
  type HarnessStepOutcome,
  type HarnessStopReason,
  isExploreTerminalPhase,
  isInteractiveAgentTool,
  isMutatingAgentTool,
  isReadOnlyAgentTool,
  isValidChatMessageSyncPayload,
  type LayoutDensity,
  type LayoutPoint,
  layoutReparentedSubtree,
  type ModelAdapter,
  type NodeBranchSide,
  type NodeSizeInput,
  nextMonotonicTimestamp,
  organizeWorkspaceLayout,
  type PlannedBrainstormStep,
  type ProviderProfile,
  partitionBalancedBatches,
  placeNewBrainstormNode,
  planBrainstormSteps,
  type RedoBrainstormTurnResult,
  recordExploreToolSignature,
  redoBrainstormTurn,
  relaxAfterNodeResize,
  remapBrainstormTurnUndoEntry,
  type SpatialArrangeAnchor,
  type SpatialArrangePattern,
  type SpatialLayoutOpResult,
  type SpatialOrganizeMode,
  type SpatialPlacement,
  type SpatialViewportBounds,
  type SpatialZoneHighlight,
  type StepAppliedMutationRecord,
  type StepObservationCreatedNode,
  type StepObservationTarget,
  type StreamErrorCode,
  type StreamRequest,
  sanitizeModelSupplement,
  serializeWorkspaceGraphForAi,
  shouldTriggerExploreCritic,
  solveArrangeNodes,
  solveMoveSubtree,
  solveOrganizeLayout,
  solveSetBranchSide,
  type ToolCallRequest,
  transitionExploreMachine,
  type UndoBrainstormTurnResult,
  type UserSteeringMessage,
  type UserVisibleNodeKind,
  undoBrainstormTurn,
  validatePublicResearchUrl,
  type WebSearchArgs,
} from "@adhd-brainstorm/shared";
import { createDefaultWebModelAdapters } from "../adapters/model/index.js";
import {
  extractPartialStringField,
  safeParseToolArguments,
} from "../adapters/model/toolStreamParser.js";
import {
  chatMessageToSyncInput,
  generateStorageId,
  type StorageAdapter,
  syncChatMessageRecordToDomain,
} from "../adapters/storage.js";
import { canvasEdgeToSyncInput, canvasNodeToSyncInput } from "../persistence/spatialPersistence.js";
import {
  executeFetchUrl,
  executeWebSearch,
  formatFetchResultForPrompt,
  formatSearchResultsForPrompt,
  type ResearchClientContext,
  type ResearchFetchClientResult,
  type ResearchSearchResponse,
  resolveEffectiveSearchProvider,
} from "../research/researchClient.js";
import {
  type AttachedSourceItem,
  formatAttachedSourcesForPrompt,
} from "../research/sourceIngest.js";
import type { SyncEngine } from "../sync/syncEngine.js";
import {
  buildDemoFetchUrlResponse,
  buildDemoWebSearchResponse,
  convertGraphToolArgsToOp,
  extractDomainsFromSearchResults,
  isSpatialIntentPrompt,
  parseAskUserToolArgs,
  resolveActiveNodeReference,
  runWithConcurrencyLimit,
} from "./brainstormToolHelpers.js";
import {
  createDemoBrainstormAdapter,
  DEMO_BRAINSTORM_MODEL_ID,
  DEMO_BRAINSTORM_PROFILE_ID,
} from "./demoBrainstormEngine.js";

export const DEFAULT_BRAINSTORM_MAX_TOKENS = 8192;

export interface WorkspaceGraphData {
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
}

export interface BrainstormResearchRuntime {
  readonly getContext?: (workspaceId: string) => ResearchClientContext;
  readonly webSearch?: (
    args: WebSearchArgs,
    context: ResearchClientContext,
  ) => Promise<ResearchSearchResponse>;
  readonly fetchUrl?: (
    args: FetchUrlArgs,
    context: ResearchClientContext,
  ) => Promise<ResearchFetchClientResult>;
}

export interface PendingClarificationInfo {
  readonly workspaceId: string;
  readonly turnId: string;
  readonly toolCallId: string;
  readonly summary?: string;
  readonly questions: readonly ExploreClarifyQuestion[];
}

export interface BrainstormControllerOptions {
  readonly storage: StorageAdapter;
  readonly adapters?: ReadonlyMap<AdapterKind, ModelAdapter>;
  readonly demoAdapter?: ModelAdapter;
  readonly syncEngine?: Pick<SyncEngine, "flushNow">;
  readonly onRequestSyncPush?: () => Promise<void> | void;
  /** Reads the live in-memory graph for `workspaceId`. */
  readonly getWorkspaceGraph: (workspaceId: string) => WorkspaceGraphData | undefined;
  /** Commits an incremental or terminal in-memory graph snapshot exclusively to `workspaceId`. */
  readonly applyWorkspaceGraph: (workspaceId: string, next: WorkspaceGraphData) => void;
  readonly getNodeSizes?: (workspaceId: string) => ReadonlyMap<string, NodeSizeInput> | undefined;
  readonly getFontScaleFactor?: () => number;
  readonly getPinnedNodeIds?: (workspaceId: string) => ReadonlySet<string> | undefined;
  /** Optional host callback applying pinned state updates from spatial layout ops and atomic undo/redo. */
  readonly onApplyPinnedUpdates?: (
    workspaceId: string,
    updates: ReadonlyMap<string, boolean>,
  ) => void;
  /** Optional hidden node IDs (e.g. collapsed subtrees) forwarded to layout organizers. */
  readonly getHiddenNodeIds?: (workspaceId: string) => ReadonlySet<string> | undefined;
  /** Optional collapsed branch handle node IDs for spatial inspection & inspect_branch. */
  readonly getCollapsedNodeIds?: (workspaceId: string) => ReadonlySet<string> | undefined;
  /** Live busy node IDs (currently dragged or edited by user) that AI must NEVER mutate/delete. */
  readonly getBusyNodeIds?: (workspaceId: string) => ReadonlySet<string>;
  readonly getViewportAnchor?: (workspaceId: string) => LayoutPoint | null;
  /** Optional live viewport bounds for spatial context & near_viewport_center placement. */
  readonly getViewportBounds?: (workspaceId: string) => SpatialViewportBounds | null;
  /** Optional workspace title for spatial context headers. */
  readonly getWorkspaceTitle?: (workspaceId: string) => string | undefined;
  /** Optional injectable web research runtime (defaults to executeWebSearch / executeFetchUrl). */
  readonly researchRuntime?: BrainstormResearchRuntime;
  /** Optional provider toggle controlling whether web_search / fetch_url tools are offered. */
  readonly getWebSearchEnabled?: () => boolean;
  /** Optional toggle forwarding `enableProviderWebSearch: true` to model adapters. */
  readonly getEnableProviderWebSearch?: () => boolean;
  /** Optional loop-safety & critic threshold overrides (never adds hard step/node/search caps). */
  readonly exploreFuseConfig?: Partial<ExploreLoopFuseConfig>;
  readonly resolveSecret?: (profileId: string) => Promise<string | null>;
  readonly getProxyUrl?: () => string | undefined;
  readonly getAuthToken?: () => string | null;
  readonly getEnablePromptCache?: () => boolean;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly generateId?: (prefix: "node" | "edge" | "item" | "msg" | "turn") => string;
}

export interface StartBrainstormTurnInput {
  readonly workspaceId: string;
  readonly userMessage: string;
  /** Optional concise display label persisted in the user ChatMessage bubble while `userMessage` is sent to the model. */
  readonly userDisplayContent?: string;
  /** Execution mode: `"fast"` (default) or `"explore"` (Clarify -> Research & Live Map Growth -> Critic). */
  readonly mode?: AgentExecutionMode;
  /** Optional user-attached sources (long text, markdown files, URLs) fenced in `<attached_source>`. */
  readonly attachedSources?: readonly (AttachedSourceItem | ExploreAttachedSource)[];
  /** Optional per-turn override controlling whether `web_search` / `fetch_url` tools are exposed. */
  readonly webSearchEnabled?: boolean;
  /** Optional per-turn override forwarding `enableProviderWebSearch: true` to model adapters. */
  readonly enableProviderWebSearch?: boolean;
  readonly referencedNodeIds?: readonly string[];
  readonly selectedNodeId?: string | null;
  readonly profile?: ProviderProfile | null;
  readonly model?: string;
  readonly history?: readonly BrainstormHistoryTurn[];
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
  /** Optional minimum timestamp floor for created messages (prevents thread cutoff hiding on clock skew / same-ms turns). */
  readonly minCreatedAt?: number;
  /** Optional explicit target node IDs (e.g. from `continueRemainingTargets` or `retryTurn`). */
  readonly targetNodeIds?: readonly string[];
  /** Optional explicit step cap ONLY when caller/test supplies one; defaults to unlimited (`Infinity`). */
  readonly maxSteps?: number;
  /** Optional explicit batch size override for multi-step planning (default adaptive 2–3). */
  readonly batchSize?: number;
}

export interface ContinueRemainingTargetsInput
  extends Omit<StartBrainstormTurnInput, "userMessage" | "targetNodeIds"> {
  readonly remainingTargets: readonly BrainstormRemainingTarget[];
  readonly userMessage?: string;
}

export interface RetryBrainstormTurnInput extends StartBrainstormTurnInput {}

export interface BrainstormTurnResult {
  readonly turnId: string;
  readonly workspaceId: string;
  readonly status: "completed" | "aborted" | "error";
  readonly model: string;
  readonly isDemo: boolean;
  readonly mode?: AgentExecutionMode;
  readonly explorePhase?: ExplorePhase;
  readonly exploreProgressSteps?: readonly ExploreProgressStep[];
  readonly exploreConvergenceSummary?: ExploreConvergenceSummary | null;
  readonly spatialRearranged?: boolean;
  readonly pinnedUpdates?: ReadonlyMap<string, boolean>;
  readonly userMessage: ChatMessage;
  readonly assistantMessage: ChatMessage;
  readonly chatText: string;
  readonly appliedOps: readonly GraphOp[];
  readonly summary: BrainstormAppliedSummary;
  readonly finishReason?: "stop" | "length" | "aborted";
  readonly undoEntry: BrainstormTurnUndoEntry | null;
  readonly layoutMovedPositions?: ReadonlyMap<string, LayoutPoint>;
  readonly layoutPreviousPositions?: ReadonlyMap<string, LayoutPoint>;
  readonly errorCode?: StreamErrorCode;
  readonly errorMessage?: string;
}

export interface BrainstormTurnHandle {
  readonly turnId: string;
  readonly workspaceId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly done: Promise<BrainstormTurnResult>;
  stop(): boolean;
}

export type BrainstormControllerEvent =
  | {
      readonly type: "turn_started";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly userMessageId: string;
      readonly assistantMessageId: string;
      readonly model: string;
      readonly isDemo: boolean;
    }
  | {
      readonly type: "turn_plan_updated";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly stepsPlanned: number;
      readonly steps: readonly PlannedBrainstormStep[];
    }
  | {
      readonly type: "step_started";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly step: number;
      readonly totalSteps: number;
      readonly goal: string;
      readonly targetNodeIds: readonly string[];
    }
  | {
      readonly type: "step_updated";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly step: number;
      readonly createdNodes: number;
      readonly updatedNodes: number;
      readonly createdEdges: number;
      readonly skippedOps: number;
    }
  | {
      readonly type: "step_completed";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly summary: BrainstormStepSummary;
    }
  | {
      readonly type: "chat_delta";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly assistantMessageId: string;
      readonly delta: string;
      readonly chatText: string;
    }
  | {
      readonly type: "op_applied";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly op: GraphOp;
      readonly result: ApplySingleOpResult;
      readonly layoutMovedPositions: ReadonlyMap<string, LayoutPoint>;
      readonly layoutPreviousPositions: ReadonlyMap<string, LayoutPoint>;
      readonly createdNodeOrigins: ReadonlyMap<string, LayoutPoint>;
      readonly summary: BrainstormAppliedSummary;
    }
  | {
      readonly type: "op_skipped";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly skipped: GraphOpSkippedEntry;
      readonly summary: BrainstormAppliedSummary;
    }
  | {
      readonly type: "turn_completed";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly result: BrainstormTurnResult;
    }
  | {
      readonly type: "turn_aborted";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly result: BrainstormTurnResult;
    }
  | {
      readonly type: "turn_error";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly errorCode?: StreamErrorCode;
      readonly errorMessage: string;
      readonly result: BrainstormTurnResult;
    }
  | {
      readonly type: "tool_node_preview";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly toolCallId: string;
      readonly toolName: "create_node" | "update_node";
      readonly title: string;
      readonly parentId?: string | null;
      readonly tempId?: string;
      readonly nodeId?: string;
      readonly cleared?: boolean;
    }
  | {
      readonly type: "clarify_requested";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly toolCallId: string;
      readonly summary?: string;
      readonly questions: readonly ExploreClarifyQuestion[];
    }
  | {
      readonly type: "explore_progress_updated";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly mode: AgentExecutionMode;
      readonly phase: ExplorePhase;
      readonly steps: readonly ExploreProgressStep[];
      readonly searchQueries: readonly string[];
      readonly sourceDomains: readonly ExploreProgressSourceDomain[];
      readonly createdNodeCount: number;
      readonly updatedNodeCount: number;
      readonly searchCount: number;
      readonly fetchedSourceCount: number;
      readonly researchDegraded: boolean;
      readonly researchDegradedDetail?: string;
      readonly clarifySummary?: string | null;
      readonly convergenceSummary?: ExploreConvergenceSummary | null;
    }
  | {
      readonly type: "spatial_rearranged";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly toolName: "move_subtree" | "set_branch_side" | "arrange_nodes" | "organize_layout";
      readonly movedNodeIds: readonly string[];
      readonly positions: ReadonlyMap<string, LayoutPoint>;
      readonly previousPositions: ReadonlyMap<string, LayoutPoint>;
      readonly skippedPinnedIds: readonly string[];
      readonly skippedBusyIds?: readonly string[];
      readonly pinnedUpdates?: ReadonlyMap<string, boolean>;
      readonly zoneHighlights: readonly SpatialZoneHighlight[];
      readonly summary?: string;
    }
  | {
      readonly type: "turn_undone";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly chatMessageId?: string;
      readonly undoResult: UndoBrainstormTurnResult;
    }
  | {
      readonly type: "turn_redone";
      readonly workspaceId: string;
      readonly turnId: string;
      readonly chatMessageId?: string;
      readonly redoResult: RedoBrainstormTurnResult;
    };

export type BrainstormControllerListener = (event: BrainstormControllerEvent) => void;

export interface BrainstormUndoRedoOutcome {
  readonly workspaceId: string;
  readonly turnId: string;
  readonly chatMessageId?: string;
  readonly partial: boolean;
  /** True when skipExternallyModified skipped every single entity (0 actual graph changes applied). */
  readonly noChangesApplied?: boolean;
  readonly skippedModifiedNodeIds: readonly string[];
  readonly nodeIdMap: Readonly<Record<string, string>>;
  readonly edgeIdMap: Readonly<Record<string, string>>;
  readonly pinnedUpdates?: Readonly<Record<string, boolean>>;
}

type PendingClarificationResolution =
  | { readonly cancelled: false; readonly submission: ExploreClarifySubmission }
  | { readonly cancelled: true };

interface PendingClarificationRecord {
  readonly info: PendingClarificationInfo;
  readonly resolve: (resolution: PendingClarificationResolution) => void;
}

interface ActiveTurnState {
  readonly turnId: string;
  readonly targetWorkspaceId: string;
  readonly userMessageId: string;
  readonly assistantMessageId: string;
  readonly mode: AgentExecutionMode;
  readonly controller: AbortController;
  readonly protectedIds: Set<string>;
  exploreState: ExploreMachineState;
  ndjsonMode: boolean;
  isDemo: boolean;
  criticSkipped: boolean;
  criticAbortController: AbortController | null;
  discarded: boolean;
  done?: Promise<BrainstormTurnResult>;
}

const MAX_TOOL_CALLING_SUPPORT_CACHE_ENTRIES = 256;

function normalizeCapabilityBaseUrl(baseUrl: string | undefined): string {
  return (baseUrl ?? "").trim().replace(/\/+$/, "").toLowerCase();
}

function buildToolCallingCapabilityKey(
  profileId: string,
  model: string,
  adapterKind: AdapterKind,
  baseUrl: string,
): string {
  return `${profileId}::${adapterKind}::${normalizeCapabilityBaseUrl(baseUrl)}::${model}`;
}

const UTF8_ENCODER = new TextEncoder();

const REDACT_PLAINTEXT_SECRET_PATTERN =
  /(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-proj-[A-Za-z0-9_-]{10,}|sk-or-v1-[A-Za-z0-9_-]{10,}|sk_live_[A-Za-z0-9_-]{10,}|sk_test_[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})/g;

function redactPlaintextSecrets(value: string): string {
  return value.replace(REDACT_PLAINTEXT_SECRET_PATTERN, "[REDACTED]");
}

function normalizePositiveMaxTokens(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : undefined;
}

function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength;
}

function clampStringToUtf8Bytes(value: string, maxBytes: number): string {
  if (maxBytes <= 0 || value.length === 0) {
    return "";
  }
  if (value.length * 3 <= maxBytes || utf8ByteLength(value) <= maxBytes) {
    return value;
  }
  let lo = 0;
  let hi = value.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const candidate = clampUtf16Safe(value, mid);
    if (utf8ByteLength(candidate) <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return clampUtf16Safe(value, lo);
}

function clampReferencedNodeIdsToBytes(ids: readonly string[], maxBytes: number): string[] {
  const cleaned = ids.filter((id) => typeof id === "string" && id.length > 0);
  if (cleaned.length === 0) {
    return [];
  }
  if (utf8ByteLength(JSON.stringify(cleaned)) <= maxBytes) {
    return cleaned;
  }
  let lo = 0;
  let hi = cleaned.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (utf8ByteLength(JSON.stringify(cleaned.slice(0, mid))) <= maxBytes) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return cleaned.slice(0, lo);
}

function compactOpForStorage(op: unknown): unknown {
  if (typeof op !== "object" || op === null || Array.isArray(op)) {
    return op;
  }
  const rec = op as Record<string, unknown>;
  const compact: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(rec)) {
    if (key === "table") {
      continue;
    }
    if (key === "content" && typeof val === "string" && utf8ByteLength(val) > 512) {
      compact[key] = clampStringToUtf8Bytes(val, 512);
    } else if (key === "title" && typeof val === "string" && utf8ByteLength(val) > 256) {
      compact[key] = clampStringToUtf8Bytes(val, 256);
    } else {
      compact[key] = val;
    }
  }
  return compact;
}

function clampOpsJsonToBytes(opsJson: string | null, maxBytes: number): string | null {
  if (opsJson === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(opsJson);
  } catch {
    return "[]";
  }
  if (!Array.isArray(parsed)) {
    return "[]";
  }
  if (utf8ByteLength(opsJson) <= maxBytes) {
    return opsJson;
  }

  // First try compacting heavy op fields (e.g. large table payloads or long content) while preserving op history.
  const compacted = parsed.map((item) => compactOpForStorage(item));
  const compactedStr = JSON.stringify(compacted);
  if (utf8ByteLength(compactedStr) <= maxBytes) {
    return compactedStr;
  }

  // Next drop oldest ops from the front until serialized JSON fits within maxBytes.
  const kept = [...compacted];
  while (kept.length > 0) {
    kept.shift();
    const candidate = JSON.stringify(kept);
    if (utf8ByteLength(candidate) <= maxBytes) {
      return candidate;
    }
  }
  return "[]";
}

function clampAppliedSummaryJsonToBytes(
  summaryJson: string | null,
  maxBytes: number,
): string | null {
  if (summaryJson === null) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(summaryJson);
  } catch {
    return "{}";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "{}";
  }

  const base = { ...(parsed as Record<string, unknown>) };

  // P1-8: Unconditionally redact plaintext secret tokens across ALL text fields (skipped, stepSummaries,
  // factSummary, honestSupplement, remainingTargets, suggestedNextActions, entries) even when under maxBytes!
  let sanitizedChanged = false;
  const redactField = (val: unknown): unknown => {
    if (typeof val !== "string") {
      return val;
    }
    const redacted = redactPlaintextSecrets(val);
    if (redacted !== val) {
      sanitizedChanged = true;
    }
    return redacted;
  };

  if (typeof base.factSummary === "string") {
    base.factSummary = redactField(base.factSummary);
  }
  if (typeof base.honestSupplement === "string") {
    base.honestSupplement = redactField(base.honestSupplement);
  }
  if (Array.isArray(base.skipped)) {
    base.skipped = base.skipped.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const rec = entry as Record<string, unknown>;
      const nextRaw = redactField(rec.rawLine);
      const nextDetail = redactField(rec.detail);
      const nextTargetId = redactField(rec.targetId);
      if (nextRaw !== rec.rawLine || nextDetail !== rec.detail || nextTargetId !== rec.targetId) {
        return {
          ...rec,
          ...(typeof nextRaw === "string" ? { rawLine: nextRaw } : {}),
          ...(typeof nextDetail === "string" ? { detail: nextDetail } : {}),
          ...(typeof nextTargetId === "string" ? { targetId: nextTargetId } : {}),
        };
      }
      return entry;
    });
  }
  if (Array.isArray(base.stepSummaries)) {
    base.stepSummaries = base.stepSummaries.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const rec = entry as Record<string, unknown>;
      const nextGoal = redactField(rec.goal);
      const nextReasonText = redactField(rec.reasonText);
      if (nextGoal !== rec.goal || nextReasonText !== rec.reasonText) {
        return {
          ...rec,
          ...(typeof nextGoal === "string" ? { goal: nextGoal } : {}),
          ...(typeof nextReasonText === "string" ? { reasonText: nextReasonText } : {}),
        };
      }
      return entry;
    });
  }
  if (Array.isArray(base.remainingTargets)) {
    base.remainingTargets = base.remainingTargets.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const rec = entry as Record<string, unknown>;
      const nextTitle = redactField(rec.title);
      if (nextTitle !== rec.title) {
        return {
          ...rec,
          ...(typeof nextTitle === "string" ? { title: nextTitle } : {}),
        };
      }
      return entry;
    });
  }
  if (Array.isArray(base.suggestedNextActions)) {
    base.suggestedNextActions = base.suggestedNextActions.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const rec = entry as Record<string, unknown>;
      const nextLabel = redactField(rec.label);
      const nextPrompt = redactField(rec.prompt);
      if (nextLabel !== rec.label || nextPrompt !== rec.prompt) {
        return {
          ...rec,
          ...(typeof nextLabel === "string" ? { label: nextLabel } : {}),
          ...(typeof nextPrompt === "string" ? { prompt: nextPrompt } : {}),
        };
      }
      return entry;
    });
  }
  if (Array.isArray(base.entries)) {
    base.entries = base.entries.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const rec = entry as Record<string, unknown>;
      const nextDesc = redactField(rec.description);
      if (nextDesc !== rec.description) {
        return {
          ...rec,
          ...(typeof nextDesc === "string" ? { description: nextDesc } : {}),
        };
      }
      return entry;
    });
  }

  const normalizedSummaryJson = sanitizedChanged ? JSON.stringify(base) : summaryJson;
  if (utf8ByteLength(normalizedSummaryJson) <= maxBytes) {
    return normalizedSummaryJson;
  }

  // 1. Compact skipped entries (drop heavy embedded op/rawLine payloads first, then trim array).
  if (Array.isArray(base.skipped)) {
    const compactSkipped = base.skipped.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const rec = entry as Record<string, unknown>;
      return {
        reason: rec.reason,
        ...(typeof rec.targetId === "string"
          ? { targetId: clampStringToUtf8Bytes(rec.targetId, 128) }
          : {}),
        ...(typeof rec.detail === "string"
          ? { detail: clampStringToUtf8Bytes(rec.detail, 256) }
          : {}),
      };
    });
    base.skipped = compactSkipped;
    const str1 = JSON.stringify(base);
    if (utf8ByteLength(str1) <= maxBytes) {
      return str1;
    }
    let lo = 0;
    let hi = compactSkipped.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const candidate = JSON.stringify({ ...base, skipped: compactSkipped.slice(0, mid) });
      if (utf8ByteLength(candidate) <= maxBytes) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    base.skipped = compactSkipped.slice(0, lo);
    const str2 = JSON.stringify(base);
    if (utf8ByteLength(str2) <= maxBytes) {
      return str2;
    }
    base.skipped = [];
  }

  // 1b. P2-8: Compact `targetNodeIds` arrays on `stepSummaries` & `suggestedNextActions` FIRST
  // before dropping whole sections, then progressively clamp optional v0.7 fields.
  if (Array.isArray(base.stepSummaries)) {
    base.stepSummaries = base.stepSummaries.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const { targetNodeIds: _dropped, ...rest } = entry as Record<string, unknown>;
      return {
        ...rest,
        ...(typeof rest.goal === "string" ? { goal: clampStringToUtf8Bytes(rest.goal, 128) } : {}),
        ...(typeof rest.reasonText === "string"
          ? { reasonText: clampStringToUtf8Bytes(rest.reasonText, 128) }
          : {}),
      };
    });
    const strCompactSteps = JSON.stringify(base);
    if (utf8ByteLength(strCompactSteps) <= maxBytes) {
      return strCompactSteps;
    }
  }
  if (Array.isArray(base.suggestedNextActions)) {
    base.suggestedNextActions = base.suggestedNextActions.slice(0, 2).map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const { targetNodeIds: _dropped, ...rest } = entry as Record<string, unknown>;
      return {
        ...rest,
        ...(typeof rest.label === "string"
          ? { label: clampStringToUtf8Bytes(rest.label, 96) }
          : {}),
        ...(typeof rest.prompt === "string"
          ? { prompt: clampStringToUtf8Bytes(rest.prompt, 256) }
          : {}),
      };
    });
    const strCompactActions = JSON.stringify(base);
    if (utf8ByteLength(strCompactActions) <= maxBytes) {
      return strCompactActions;
    }
  }
  if (typeof base.honestSupplement === "string" && utf8ByteLength(base.honestSupplement) > 384) {
    base.honestSupplement = clampStringToUtf8Bytes(base.honestSupplement, 384);
    const strSupp = JSON.stringify(base);
    if (utf8ByteLength(strSupp) <= maxBytes) {
      return strSupp;
    }
  }
  if (Array.isArray(base.suggestedNextActions)) {
    delete base.suggestedNextActions;
    const strNoActions = JSON.stringify(base);
    if (utf8ByteLength(strNoActions) <= maxBytes) {
      return strNoActions;
    }
  }
  if (typeof base.honestSupplement === "string") {
    delete base.honestSupplement;
    const strNoSupp = JSON.stringify(base);
    if (utf8ByteLength(strNoSupp) <= maxBytes) {
      return strNoSupp;
    }
  }
  if (typeof base.factSummary === "string" && utf8ByteLength(base.factSummary) > 512) {
    base.factSummary = clampStringToUtf8Bytes(base.factSummary, 512);
    const strFact = JSON.stringify(base);
    if (utf8ByteLength(strFact) <= maxBytes) {
      return strFact;
    }
  }
  if (Array.isArray(base.stepSummaries)) {
    const compactSteps = base.stepSummaries;
    let lo = 0;
    let hi = compactSteps.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const candidate = JSON.stringify({ ...base, stepSummaries: compactSteps.slice(0, mid) });
      if (utf8ByteLength(candidate) <= maxBytes) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    base.stepSummaries = compactSteps.slice(0, lo);
    const strStepsTrim = JSON.stringify(base);
    if (utf8ByteLength(strStepsTrim) <= maxBytes) {
      return strStepsTrim;
    }
    delete base.stepSummaries;
  }
  if (Array.isArray(base.remainingTargets)) {
    const compactTargets = base.remainingTargets.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const rec = entry as Record<string, unknown>;
      return {
        ...rec,
        ...(typeof rec.title === "string" ? { title: clampStringToUtf8Bytes(rec.title, 128) } : {}),
      };
    });
    base.remainingTargets = compactTargets;
    const strTargets = JSON.stringify(base);
    if (utf8ByteLength(strTargets) <= maxBytes) {
      return strTargets;
    }
    let lo = 0;
    let hi = compactTargets.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const candidate = JSON.stringify({ ...base, remainingTargets: compactTargets.slice(0, mid) });
      if (utf8ByteLength(candidate) <= maxBytes) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    base.remainingTargets = compactTargets.slice(0, lo);
    const strTargetsTrim = JSON.stringify(base);
    if (utf8ByteLength(strTargetsTrim) <= maxBytes) {
      return strTargetsTrim;
    }
    delete base.remainingTargets;
  }
  if (typeof base.factSummary === "string") {
    delete base.factSummary;
    const strNoFact = JSON.stringify(base);
    if (utf8ByteLength(strNoFact) <= maxBytes) {
      return strNoFact;
    }
  }

  // 2. Trim diff entries progressively while preserving counts & undone status.
  if (Array.isArray(base.entries)) {
    const entries = base.entries.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        return entry;
      }
      const rec = entry as Record<string, unknown>;
      return {
        ...rec,
        ...(typeof rec.description === "string"
          ? { description: clampStringToUtf8Bytes(rec.description, 160) }
          : {}),
      };
    });
    let lo = 0;
    let hi = entries.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const candidate = JSON.stringify({ ...base, entries: entries.slice(0, mid) });
      if (utf8ByteLength(candidate) <= maxBytes) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    base.entries = entries.slice(0, lo);
    const str3 = JSON.stringify(base);
    if (utf8ByteLength(str3) <= maxBytes) {
      return str3;
    }
    base.entries = [];
  }

  // 3. Trim affectedNodeIds if still oversized.
  if (Array.isArray(base.affectedNodeIds)) {
    const ids = base.affectedNodeIds.filter((id): id is string => typeof id === "string");
    let lo = 0;
    let hi = ids.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const candidate = JSON.stringify({ ...base, affectedNodeIds: ids.slice(0, mid) });
      if (utf8ByteLength(candidate) <= maxBytes) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    base.affectedNodeIds = ids.slice(0, lo);
    const str4 = JSON.stringify(base);
    if (utf8ByteLength(str4) <= maxBytes) {
      return str4;
    }
  }

  // 4. Final guaranteed-compact scalar fallback preserving counts and undone flags.
  const minimal: Record<string, unknown> = {
    createdNodes: typeof base.createdNodes === "number" ? base.createdNodes : 0,
    updatedNodes: typeof base.updatedNodes === "number" ? base.updatedNodes : 0,
    deletedNodes: typeof base.deletedNodes === "number" ? base.deletedNodes : 0,
    createdEdges: typeof base.createdEdges === "number" ? base.createdEdges : 0,
    deletedEdges: typeof base.deletedEdges === "number" ? base.deletedEdges : 0,
    skippedOps: typeof base.skippedOps === "number" ? base.skippedOps : 0,
    entries: [],
    affectedNodeIds: [],
    skipped: [],
  };
  if (typeof base.undone === "boolean") {
    minimal.undone = base.undone;
  }
  if (typeof base.partialUndoSkippedCount === "number") {
    minimal.partialUndoSkippedCount = base.partialUndoSkippedCount;
  }
  if (typeof base.stepsCompleted === "number") {
    minimal.stepsCompleted = base.stepsCompleted;
  }
  if (typeof base.stepsPlanned === "number") {
    minimal.stepsPlanned = base.stepsPlanned;
  }
  if (typeof base.truncated === "boolean") {
    minimal.truncated = base.truncated;
  }
  if (typeof base.intentDriftDetected === "boolean") {
    minimal.intentDriftDetected = base.intentDriftDetected;
  }
  const minimalStr = JSON.stringify(minimal);
  return utf8ByteLength(minimalStr) <= maxBytes ? minimalStr : "{}";
}

export function clampChatMessageToBounds(msg: ChatMessage): ChatMessage {
  let clamped: ChatMessage = {
    ...msg,
    content: clampStringToUtf8Bytes(msg.content, CHAT_MESSAGE_BOUNDS.maxContentBytes),
    opsJson: clampOpsJsonToBytes(msg.opsJson, CHAT_MESSAGE_BOUNDS.maxOpsJsonBytes),
    referencedNodeIds: clampReferencedNodeIdsToBytes(
      msg.referencedNodeIds,
      CHAT_MESSAGE_BOUNDS.maxReferencedNodeIdsJsonBytes,
    ),
    appliedSummaryJson: clampAppliedSummaryJsonToBytes(
      msg.appliedSummaryJson,
      CHAT_MESSAGE_BOUNDS.maxAppliedSummaryJsonBytes,
    ),
    model: clampUtf16Safe(msg.model, CHAT_MESSAGE_BOUNDS.maxModelChars),
  };

  // Final defense-in-depth check against full sync payload validator (e.g., forbidden keys or
  // secret-shaped fields). Always try downgrading appliedSummaryJson FIRST (drop skipped details ->
  // minimal counts -> "{}") so a bad diagnostic/skipped entry never discards valid opsJson!
  if (!isValidChatMessageSyncPayload(chatMessageToSyncInput(clamped), clamped.deletedAt !== null)) {
    const isSyncValid = (candidate: ChatMessage): boolean =>
      isValidChatMessageSyncPayload(
        chatMessageToSyncInput(candidate),
        candidate.deletedAt !== null,
      );

    let repaired: ChatMessage | null = null;

    if (clamped.appliedSummaryJson !== null) {
      try {
        const parsedSummary: unknown = JSON.parse(clamped.appliedSummaryJson);
        if (
          typeof parsedSummary === "object" &&
          parsedSummary !== null &&
          !Array.isArray(parsedSummary)
        ) {
          const rec = parsedSummary as Record<string, unknown>;
          const withoutSkipped: ChatMessage = {
            ...clamped,
            appliedSummaryJson: JSON.stringify({ ...rec, skipped: [] }),
          };
          if (isSyncValid(withoutSkipped)) {
            repaired = withoutSkipped;
          } else {
            const minimalSummary: Record<string, unknown> = {
              createdNodes: typeof rec.createdNodes === "number" ? rec.createdNodes : 0,
              updatedNodes: typeof rec.updatedNodes === "number" ? rec.updatedNodes : 0,
              deletedNodes: typeof rec.deletedNodes === "number" ? rec.deletedNodes : 0,
              createdEdges: typeof rec.createdEdges === "number" ? rec.createdEdges : 0,
              deletedEdges: typeof rec.deletedEdges === "number" ? rec.deletedEdges : 0,
              skippedOps: typeof rec.skippedOps === "number" ? rec.skippedOps : 0,
              entries: [],
              affectedNodeIds: [],
              skipped: [],
              ...(typeof rec.undone === "boolean" ? { undone: rec.undone } : {}),
              ...(typeof rec.partialUndoSkippedCount === "number"
                ? { partialUndoSkippedCount: rec.partialUndoSkippedCount }
                : {}),
              ...(typeof rec.stepsCompleted === "number"
                ? { stepsCompleted: rec.stepsCompleted }
                : {}),
              ...(typeof rec.stepsPlanned === "number" ? { stepsPlanned: rec.stepsPlanned } : {}),
              ...(typeof rec.truncated === "boolean" ? { truncated: rec.truncated } : {}),
              ...(typeof rec.intentDriftDetected === "boolean"
                ? { intentDriftDetected: rec.intentDriftDetected }
                : {}),
            };
            const withMinimalSummary: ChatMessage = {
              ...clamped,
              appliedSummaryJson: JSON.stringify(minimalSummary),
            };
            if (isSyncValid(withMinimalSummary)) {
              repaired = withMinimalSummary;
            }
          }
        }
      } catch {
        // Fall through to empty-object summary downgrade
      }

      if (repaired === null) {
        const withEmptySummary: ChatMessage = {
          ...clamped,
          appliedSummaryJson: "{}",
        };
        if (isSyncValid(withEmptySummary)) {
          repaired = withEmptySummary;
        }
      }
    }

    if (repaired === null) {
      const withEmptyOps: ChatMessage = {
        ...clamped,
        opsJson: clamped.opsJson !== null ? "[]" : null,
      };
      if (isSyncValid(withEmptyOps)) {
        repaired = withEmptyOps;
      } else {
        repaired = {
          ...withEmptyOps,
          appliedSummaryJson: withEmptyOps.appliedSummaryJson !== null ? "{}" : null,
        };
      }
    }

    clamped = repaired;
  }

  return clamped;
}

const DEMO_FALLBACK_PROFILE: ProviderProfile = {
  id: DEMO_BRAINSTORM_PROFILE_ID,
  name: "Demo Brainstorm",
  adapterKind: "openai_compat",
  baseUrl: "",
  defaultModel: DEMO_BRAINSTORM_MODEL_ID,
  config: {},
  encryptedSecret: null,
  syncScope: "local_only",
  createdAt: 0,
  updatedAt: 0,
  deletedAt: null,
};

function cloneNode(node: CanvasNode): CanvasNode {
  return structuredClone(node);
}

export function summarizeForHistory(summaryJson: string | null): string | null {
  if (!summaryJson) {
    return null;
  }
  try {
    const parsed = JSON.parse(summaryJson) as Partial<BrainstormAppliedSummary>;
    if (parsed.undone === true) {
      return "已撤回";
    }
    const parts: string[] = [];
    if (typeof parsed.createdNodes === "number" && parsed.createdNodes > 0) {
      parts.push(`+${parsed.createdNodes}节点`);
    }
    if (typeof parsed.updatedNodes === "number" && parsed.updatedNodes > 0) {
      parts.push(`~${parsed.updatedNodes}更新`);
    }
    if (typeof parsed.deletedNodes === "number" && parsed.deletedNodes > 0) {
      parts.push(`-${parsed.deletedNodes}节点`);
    }
    if (typeof parsed.createdEdges === "number" && parsed.createdEdges > 0) {
      parts.push(`+${parsed.createdEdges}连线`);
    }
    if (typeof parsed.deletedEdges === "number" && parsed.deletedEdges > 0) {
      parts.push(`-${parsed.deletedEdges}连线`);
    }
    return parts.length > 0 ? parts.join(" ") : null;
  } catch {
    return null;
  }
}

function hasGraphMutations(entry: BrainstormTurnUndoEntry): boolean {
  return (
    entry.createdNodeIds.length > 0 ||
    entry.createdEdgeIds.length > 0 ||
    Object.keys(entry.previousNodes).length > 0 ||
    Object.keys(entry.previousEdges).length > 0 ||
    entry.deletedNodes.length > 0 ||
    entry.deletedEdges.length > 0 ||
    (entry.previousPinned !== undefined && Object.keys(entry.previousPinned).length > 0)
  );
}

function diffGraphEntities(
  before: WorkspaceGraphData,
  after: WorkspaceGraphData,
): { changedNodes: CanvasNode[]; changedEdges: CanvasEdge[] } {
  const beforeNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const changedNodes: CanvasNode[] = [];
  for (const node of after.nodes) {
    const prev = beforeNodes.get(node.id);
    if (!prev || prev.updatedAt !== node.updatedAt || prev.deletedAt !== node.deletedAt) {
      changedNodes.push(node);
    }
  }

  const beforeEdges = new Map(before.edges.map((e) => [e.id, e]));
  const changedEdges: CanvasEdge[] = [];
  for (const edge of after.edges) {
    const prev = beforeEdges.get(edge.id);
    if (!prev || prev.updatedAt !== edge.updatedAt || prev.deletedAt !== edge.deletedAt) {
      changedEdges.push(edge);
    }
  }

  return { changedNodes, changedEdges };
}

/**
 * Brainstorm Session Controller orchestrating:
 * - Single active stream per workspace + instant `AbortController` stop
 * - Immutable `targetWorkspaceId` isolation across workspace switches
 * - Streaming incremental `BrainstormStreamParser` -> `createBrainstormTurnExecutor` -> `autoLayout`
 * - Zero mid-stream D1/Outbox writes; single atomic terminal flush + at most 1 Outbox sync push
 * - Live `busyIds` protection & `getProtectedSyncIds` sync-pull guard
 * - Per-workspace atomic Undo/Redo stacks with tombstone-safe UUID remapping
 */
export class BrainstormController {
  private readonly storage: StorageAdapter;
  private readonly adapters: ReadonlyMap<AdapterKind, ModelAdapter>;
  private readonly demoAdapter: ModelAdapter;
  private readonly syncEngine?: Pick<SyncEngine, "flushNow">;
  private readonly onRequestSyncPush?: () => Promise<void> | void;
  private readonly getWorkspaceGraph: (workspaceId: string) => WorkspaceGraphData | undefined;
  private readonly applyWorkspaceGraph: (workspaceId: string, next: WorkspaceGraphData) => void;
  private readonly getNodeSizes?: (
    workspaceId: string,
  ) => ReadonlyMap<string, NodeSizeInput> | undefined;
  private readonly getFontScaleFactor?: () => number;
  private readonly getPinnedNodeIds?: (workspaceId: string) => ReadonlySet<string> | undefined;
  private readonly onApplyPinnedUpdates?: (
    workspaceId: string,
    updates: ReadonlyMap<string, boolean>,
  ) => void;
  private readonly getHiddenNodeIds?: (workspaceId: string) => ReadonlySet<string> | undefined;
  private readonly getCollapsedNodeIds?: (workspaceId: string) => ReadonlySet<string> | undefined;
  private readonly getBusyNodeIds?: (workspaceId: string) => ReadonlySet<string>;
  private readonly getViewportAnchor?: (workspaceId: string) => LayoutPoint | null;
  private readonly getViewportBounds?: (workspaceId: string) => SpatialViewportBounds | null;
  private readonly getWorkspaceTitle?: (workspaceId: string) => string | undefined;
  private readonly researchRuntime?: BrainstormResearchRuntime;
  private readonly getWebSearchEnabled?: () => boolean;
  private readonly getEnableProviderWebSearch?: () => boolean;
  private readonly exploreFuseConfig?: Partial<ExploreLoopFuseConfig>;
  private readonly resolveSecret?: (profileId: string) => Promise<string | null>;
  private readonly getProxyUrl?: () => string | undefined;
  private readonly getAuthToken?: () => string | null;
  private readonly getEnablePromptCache?: () => boolean;
  private readonly fetchImpl?: typeof fetch;
  private readonly now: () => number;
  private readonly generateId: (prefix: "node" | "edge" | "item" | "msg" | "turn") => string;

  private readonly activeTurns = new Map<string, ActiveTurnState>();
  private readonly pendingClarifications = new Map<string, PendingClarificationRecord>();
  private readonly toolCallingSupportByKey = new Map<string, "tools" | "ndjson">();
  private readonly undoStacks = new Map<string, BrainstormTurnUndoEntry[]>();
  private readonly redoStacks = new Map<string, BrainstormTurnUndoEntry[]>();
  private readonly workspaceQueues = new Map<string, Promise<void>>();
  private readonly listeners = new Set<BrainstormControllerListener>();

  constructor(options: BrainstormControllerOptions) {
    this.storage = options.storage;
    this.adapters = options.adapters ?? createDefaultWebModelAdapters();
    this.demoAdapter = options.demoAdapter ?? createDemoBrainstormAdapter();
    this.syncEngine = options.syncEngine;
    this.onRequestSyncPush = options.onRequestSyncPush;
    this.getWorkspaceGraph = options.getWorkspaceGraph;
    this.applyWorkspaceGraph = options.applyWorkspaceGraph;
    this.getNodeSizes = options.getNodeSizes;
    this.getFontScaleFactor = options.getFontScaleFactor;
    this.getPinnedNodeIds = options.getPinnedNodeIds;
    this.onApplyPinnedUpdates = options.onApplyPinnedUpdates;
    this.getHiddenNodeIds = options.getHiddenNodeIds;
    this.getCollapsedNodeIds = options.getCollapsedNodeIds;
    this.getBusyNodeIds = options.getBusyNodeIds;
    this.getViewportAnchor = options.getViewportAnchor;
    this.getViewportBounds = options.getViewportBounds;
    this.getWorkspaceTitle = options.getWorkspaceTitle;
    this.researchRuntime = options.researchRuntime;
    this.getWebSearchEnabled = options.getWebSearchEnabled;
    this.getEnableProviderWebSearch = options.getEnableProviderWebSearch;
    this.exploreFuseConfig = options.exploreFuseConfig;
    this.resolveSecret = options.resolveSecret;
    this.getProxyUrl = options.getProxyUrl;
    this.getAuthToken = options.getAuthToken;
    this.getEnablePromptCache = options.getEnablePromptCache;
    this.fetchImpl = options.fetchImpl;
    this.now = options.now ?? (() => Date.now());
    this.generateId = options.generateId ?? ((prefix) => generateStorageId(prefix));
  }

  subscribe(listener: BrainstormControllerListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: BrainstormControllerEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  isStreaming(workspaceId: string): boolean {
    return this.activeTurns.has(workspaceId);
  }

  private setToolCallingSupport(key: string, value: "tools" | "ndjson"): void {
    if (this.toolCallingSupportByKey.has(key)) {
      this.toolCallingSupportByKey.delete(key);
    }
    this.toolCallingSupportByKey.set(key, value);
    while (this.toolCallingSupportByKey.size > MAX_TOOL_CALLING_SUPPORT_CACHE_ENTRIES) {
      const oldestKey = this.toolCallingSupportByKey.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      this.toolCallingSupportByKey.delete(oldestKey);
    }
  }

  private readToolCallingSupport(key: string): "tools" | "ndjson" | undefined {
    const val = this.toolCallingSupportByKey.get(key);
    if (val !== undefined) {
      this.toolCallingSupportByKey.delete(key);
      this.toolCallingSupportByKey.set(key, val);
    }
    return val;
  }

  getToolCallingSupport(
    profileId: string,
    model: string,
    options?: { readonly adapterKind?: AdapterKind; readonly baseUrl?: string },
  ): "tools" | "ndjson" | undefined {
    if (options?.adapterKind !== undefined) {
      return this.toolCallingSupportByKey.get(
        buildToolCallingCapabilityKey(profileId, model, options.adapterKind, options.baseUrl ?? ""),
      );
    }
    const prefix = `${profileId}::`;
    const suffix = `::${model}`;
    let latestMatch: "tools" | "ndjson" | undefined;
    for (const [key, val] of this.toolCallingSupportByKey.entries()) {
      if (key.startsWith(prefix) && key.endsWith(suffix)) {
        latestMatch = val;
      }
    }
    return latestMatch;
  }

  getPendingClarification(workspaceId: string): PendingClarificationInfo | null {
    return this.pendingClarifications.get(workspaceId)?.info ?? null;
  }

  submitExploreClarification(
    workspaceId: string,
    submission: ExploreClarifySubmission,
    turnId?: string,
  ): boolean {
    const pending = this.pendingClarifications.get(workspaceId);
    if (!pending) {
      return false;
    }
    if (turnId !== undefined && pending.info.turnId !== turnId) {
      return false;
    }
    this.pendingClarifications.delete(workspaceId);
    pending.resolve({ cancelled: false, submission });
    return true;
  }

  cancelExploreClarification(workspaceId: string, turnId?: string): boolean {
    const pending = this.pendingClarifications.get(workspaceId);
    if (!pending) {
      return false;
    }
    if (turnId !== undefined && pending.info.turnId !== turnId) {
      return false;
    }
    this.pendingClarifications.delete(workspaceId);
    const active = this.activeTurns.get(workspaceId);
    if (active && active.turnId === pending.info.turnId && !active.controller.signal.aborted) {
      active.controller.abort();
    }
    pending.resolve({ cancelled: true });
    return true;
  }

  enqueueSteeringMessage(
    workspaceId: string,
    text: string,
    options?: { readonly immediate?: boolean },
  ): UserSteeringMessage | null {
    const active = this.activeTurns.get(workspaceId);
    if (
      !active ||
      active.discarded ||
      active.controller.signal.aborted ||
      active.ndjsonMode ||
      active.isDemo ||
      this.pendingClarifications.has(workspaceId)
    ) {
      return null;
    }
    const phase = active.exploreState.phase;
    if (phase === "idle" || phase === "waiting_user_answer" || isExploreTerminalPhase(phase)) {
      return null;
    }
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      return null;
    }
    const message: UserSteeringMessage = {
      id: this.generateId("msg"),
      text: trimmed,
      createdAt: this.now(),
      ...(options?.immediate ? { immediate: true } : {}),
    };
    const prevQueueLen = active.exploreState.pendingSteeringQueue.length;
    const nextExploreState = transitionExploreMachine(
      active.exploreState,
      { type: "steering_enqueued", message },
      this.exploreFuseConfig,
    );
    if (nextExploreState.pendingSteeringQueue.length <= prevQueueLen) {
      return null;
    }
    active.exploreState = nextExploreState;
    return message;
  }

  skipExploreCritic(workspaceId: string): boolean {
    const active = this.activeTurns.get(workspaceId);
    if (!active || active.discarded || active.controller.signal.aborted) {
      return false;
    }
    active.criticSkipped = true;
    if (active.criticAbortController && !active.criticAbortController.signal.aborted) {
      active.criticAbortController.abort();
    }
    return true;
  }

  stop(workspaceId: string): boolean {
    const active = this.activeTurns.get(workspaceId);
    const pending = this.pendingClarifications.get(workspaceId);
    if (pending) {
      this.pendingClarifications.delete(workspaceId);
      pending.resolve({ cancelled: true });
    }
    if (!active) {
      return pending !== undefined;
    }
    if (active.criticAbortController && !active.criticAbortController.signal.aborted) {
      active.criticAbortController.abort();
    }
    if (!active.controller.signal.aborted) {
      active.controller.abort();
    }
    return true;
  }

  stopAll(): void {
    for (const [workspaceId, pending] of Array.from(this.pendingClarifications.entries())) {
      this.pendingClarifications.delete(workspaceId);
      pending.resolve({ cancelled: true });
    }
    for (const active of this.activeTurns.values()) {
      if (active.criticAbortController && !active.criticAbortController.signal.aborted) {
        active.criticAbortController.abort();
      }
      if (!active.controller.signal.aborted) {
        active.controller.abort();
      }
    }
  }

  /**
   * Aborts any active turn for `workspaceId`, marks it discarded so zero graph/storage/stack/event
   * side effects escape, awaits its settlement, and clears its undo/redo stacks.
   */
  async abortAndDiscard(workspaceId: string): Promise<void> {
    this.undoStacks.delete(workspaceId);
    this.redoStacks.delete(workspaceId);
    const pending = this.pendingClarifications.get(workspaceId);
    if (pending) {
      this.pendingClarifications.delete(workspaceId);
      pending.resolve({ cancelled: true });
    }
    const active = this.activeTurns.get(workspaceId);
    if (active) {
      active.discarded = true;
      if (active.criticAbortController && !active.criticAbortController.signal.aborted) {
        active.criticAbortController.abort();
      }
      if (!active.controller.signal.aborted) {
        active.controller.abort();
      }
      if (active.done) {
        await active.done.catch(() => {});
      }
    }
    await this.runSerializedForWorkspace(workspaceId, async () => {
      this.undoStacks.delete(workspaceId);
      this.redoStacks.delete(workspaceId);
    });
  }

  /**
   * Aborts all active turns across all workspaces, marks them discarded, awaits settlement of
   * every active turn and serialized workspace queue, and clears ALL undo/redo stacks.
   */
  async abortAllAndClear(): Promise<void> {
    const actives = Array.from(this.activeTurns.values());
    this.undoStacks.clear();
    this.redoStacks.clear();
    for (const [workspaceId, pending] of Array.from(this.pendingClarifications.entries())) {
      this.pendingClarifications.delete(workspaceId);
      pending.resolve({ cancelled: true });
    }
    for (const active of actives) {
      active.discarded = true;
      if (active.criticAbortController && !active.criticAbortController.signal.aborted) {
        active.criticAbortController.abort();
      }
      if (!active.controller.signal.aborted) {
        active.controller.abort();
      }
    }
    await Promise.allSettled(
      actives
        .map((active) => active.done)
        .filter((p): p is Promise<BrainstormTurnResult> => p !== undefined),
    );
    await Promise.allSettled(Array.from(this.workspaceQueues.values()));
    this.undoStacks.clear();
    this.redoStacks.clear();
  }

  dispose(): void {
    for (const [workspaceId, pending] of Array.from(this.pendingClarifications.entries())) {
      this.pendingClarifications.delete(workspaceId);
      pending.resolve({ cancelled: true });
    }
    for (const active of this.activeTurns.values()) {
      active.discarded = true;
      if (active.criticAbortController && !active.criticAbortController.signal.aborted) {
        active.criticAbortController.abort();
      }
      if (!active.controller.signal.aborted) {
        active.controller.abort();
      }
    }
    this.listeners.clear();
  }

  /**
   * Returns all entity IDs protected from remote Sync Pull clobbering during an active turn
   * (touched node IDs, touched edge IDs, and streaming user/assistant `chat_message.id`s).
   * When `workspaceId` is omitted, returns the union across all currently active turns.
   */
  getProtectedSyncIds(workspaceId?: string): ReadonlySet<string> {
    if (workspaceId !== undefined) {
      const active = this.activeTurns.get(workspaceId);
      return active ? new Set(active.protectedIds) : new Set();
    }
    const union = new Set<string>();
    for (const active of this.activeTurns.values()) {
      for (const id of active.protectedIds) {
        union.add(id);
      }
    }
    return union;
  }

  canUndo(workspaceId: string): boolean {
    return (this.undoStacks.get(workspaceId)?.length ?? 0) > 0;
  }

  hasUndoTurn(workspaceId: string, turnId: string): boolean {
    return (this.undoStacks.get(workspaceId) ?? []).some((entry) => entry.turnId === turnId);
  }

  canRedo(workspaceId: string): boolean {
    return (this.redoStacks.get(workspaceId)?.length ?? 0) > 0;
  }

  getUndoStack(workspaceId: string): readonly BrainstormTurnUndoEntry[] {
    return [...(this.undoStacks.get(workspaceId) ?? [])];
  }

  getRedoStack(workspaceId: string): readonly BrainstormTurnUndoEntry[] {
    return [...(this.redoStacks.get(workspaceId) ?? [])];
  }

  clearWorkspaceHistory(workspaceId: string): void {
    this.undoStacks.delete(workspaceId);
    this.redoStacks.delete(workspaceId);
  }

  /**
   * Publicly remaps Brainstorm undo/redo stack entries for `workspaceId` when external manual
   * undo operations (e.g. card/edge delete undo in `SpatialApp`) allocate fresh tombstone-safe UUIDs.
   */
  remapWorkspaceUndoRedoStacks(
    workspaceId: string,
    nodeIdMap: Readonly<Record<string, string>>,
    edgeIdMap: Readonly<Record<string, string>>,
    postState?: GraphOpsState,
  ): void {
    if (
      Object.keys(nodeIdMap).length === 0 &&
      Object.keys(edgeIdMap).length === 0 &&
      postState === undefined
    ) {
      return;
    }
    const opts = postState ? { postState } : undefined;
    const undoStack = this.undoStacks.get(workspaceId);
    if (undoStack && undoStack.length > 0) {
      this.undoStacks.set(
        workspaceId,
        undoStack.map((entry) => remapBrainstormTurnUndoEntry(entry, nodeIdMap, edgeIdMap, opts)),
      );
    }
    const redoStack = this.redoStacks.get(workspaceId);
    if (redoStack && redoStack.length > 0) {
      this.redoStacks.set(
        workspaceId,
        redoStack.map((entry) => remapBrainstormTurnUndoEntry(entry, nodeIdMap, edgeIdMap, opts)),
      );
    }
  }

  private runSerializedForWorkspace<T>(workspaceId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.workspaceQueues.get(workspaceId) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const nextChain = prev.catch(() => {}).then(() => gate);
    this.workspaceQueues.set(workspaceId, nextChain);
    return prev
      .catch(() => {})
      .then(() => task())
      .finally(() => {
        release();
        if (this.workspaceQueues.get(workspaceId) === nextChain) {
          this.workspaceQueues.delete(workspaceId);
        }
      });
  }

  private async waitForWorkspaceQueue(workspaceId: string): Promise<void> {
    const pending = this.workspaceQueues.get(workspaceId);
    if (pending) {
      await pending.catch(() => {});
    }
  }

  /**
   * Starts a streaming Brainstorm turn scoped strictly to `input.workspaceId`.
   * Rejects synchronously (throws) if a turn is already active for `input.workspaceId`.
   */
  startTurn(input: StartBrainstormTurnInput): BrainstormTurnHandle {
    const targetWorkspaceId = input.workspaceId;
    if (this.activeTurns.has(targetWorkspaceId)) {
      throw new Error(
        `A Brainstorm turn is already active for workspace '${targetWorkspaceId}'. Stop it before starting a new turn.`,
      );
    }

    const turnId = this.generateId("turn");
    const userMessageId = this.generateId("msg");
    const assistantMessageId = this.generateId("msg");
    const abortController = new AbortController();

    let unlinkExternalSignal: (() => void) | undefined;
    if (input.signal) {
      if (input.signal.aborted) {
        abortController.abort();
      } else {
        const onExternalAbort = () => {
          abortController.abort();
        };
        input.signal.addEventListener("abort", onExternalAbort, { once: true });
        unlinkExternalSignal = () => {
          input.signal?.removeEventListener("abort", onExternalAbort);
        };
      }
    }

    const mode: AgentExecutionMode = input.mode ?? "fast";
    const activeState: ActiveTurnState = {
      turnId,
      targetWorkspaceId,
      userMessageId,
      assistantMessageId,
      mode,
      controller: abortController,
      protectedIds: new Set<string>([userMessageId, assistantMessageId]),
      exploreState: createExploreMachineState(mode),
      ndjsonMode: false,
      isDemo: !(input.profile && input.profile.deletedAt === null),
      criticSkipped: false,
      criticAbortController: null,
      discarded: false,
    };
    this.activeTurns.set(targetWorkspaceId, activeState);

    const done = this.executeTurn(input, activeState).finally(() => {
      unlinkExternalSignal?.();
    });
    activeState.done = done;

    return {
      turnId,
      workspaceId: targetWorkspaceId,
      userMessageId,
      assistantMessageId,
      done,
      stop: () => this.stop(targetWorkspaceId),
    };
  }

  /**
   * Starts a focused follow-up turn targeting persisted `remainingTargets` (works seamlessly even
   * after page reload or cross-device sync since `remainingTargets` lives in `applied_summary_json`).
   * Filters targets against active non-deleted nodes first and returns cleanly if all targets were deleted (P2-3).
   */
  continueRemainingTargets(input: ContinueRemainingTargetsInput): BrainstormTurnHandle {
    const liveGraph = this.getWorkspaceGraph(input.workspaceId);
    const activeNodeIds =
      liveGraph !== undefined
        ? new Set(liveGraph.nodes.filter((n) => n.deletedAt === null).map((n) => n.id))
        : null;
    const targets = input.remainingTargets.filter(
      (t) => t.nodeId.trim().length > 0 && (activeNodeIds === null || activeNodeIds.has(t.nodeId)),
    );
    if (targets.length === 0) {
      const turnId = this.generateId("turn");
      const userMessageId = this.generateId("msg");
      const assistantMessageId = this.generateId("msg");
      const ts = this.now();
      const model =
        input.model?.trim() || input.profile?.defaultModel?.trim() || DEMO_BRAINSTORM_MODEL_ID;
      const isDemo = !(input.profile && input.profile.deletedAt === null);
      const factSummary = "待继续的目标节点已不存在，无需执行。";
      const emptySummary: BrainstormAppliedSummary = {
        createdNodes: 0,
        updatedNodes: 0,
        deletedNodes: 0,
        createdEdges: 0,
        deletedEdges: 0,
        skippedOps: 0,
        entries: [],
        affectedNodeIds: [],
        skipped: [],
        stepsCompleted: 0,
        stepsPlanned: 0,
        truncated: false,
        factSummary,
      };
      const userMsg = createChatMessage({
        id: userMessageId,
        workspaceId: input.workspaceId,
        role: "user",
        content:
          input.userDisplayContent?.trim() ||
          input.userMessage?.trim() ||
          "继续展开剩余未展开的模块。",
        referencedNodeIds: [...(input.referencedNodeIds ?? [])],
        createdAt: ts,
        updatedAt: ts,
      });
      const assistantMsg = createChatMessage({
        id: assistantMessageId,
        workspaceId: input.workspaceId,
        role: "assistant",
        content: factSummary,
        opsJson: null,
        referencedNodeIds: [...(input.referencedNodeIds ?? [])],
        appliedSummaryJson: JSON.stringify(emptySummary),
        model,
        createdAt: ts + 1,
        updatedAt: ts + 1,
      });
      return {
        turnId,
        workspaceId: input.workspaceId,
        userMessageId,
        assistantMessageId,
        done: Promise.resolve({
          turnId,
          workspaceId: input.workspaceId,
          status: "completed",
          model,
          isDemo,
          userMessage: userMsg,
          assistantMessage: assistantMsg,
          chatText: factSummary,
          appliedOps: [],
          summary: emptySummary,
          finishReason: "stop",
          undoEntry: null,
        }),
        stop: () => false,
      };
    }

    const rangeLabel = formatTargetRangeLabel(targets.map((t) => t.title));
    const titleList = targets
      .slice(0, 12)
      .map((t) => t.title.trim())
      .filter((t) => t.length > 0)
      .join("、");
    const defaultPrompt = `继续展开 ${rangeLabel || `剩余 ${targets.length} 个模块`}：请将以下分支使用 create_node 并指定 parentId 拆解成 2-4 个清晰子节点，父节点保持纯标题不堆要点，仅关键叶子按需补充精炼说明（${titleList}）。`;
    const displayContent = input.userDisplayContent?.trim();
    return this.startTurn({
      ...input,
      userMessage: input.userMessage?.trim() || defaultPrompt,
      ...(displayContent ? { userDisplayContent: displayContent } : {}),
      targetNodeIds: targets.map((t) => t.nodeId),
    });
  }

  /**
   * Retries a failed, partial, or drifted turn cleanly with optional explicit target node IDs.
   */
  retryTurn(input: RetryBrainstormTurnInput): BrainstormTurnHandle {
    const displayContent = input.userDisplayContent?.trim();
    return this.startTurn({
      ...input,
      userMessage: input.userMessage.trim(),
      ...(displayContent ? { userDisplayContent: displayContent } : {}),
    });
  }

  /**
   * Loads persisted `remainingTargets` from the latest assistant `chat_messages` row in storage
   * so "Continue expanding remaining N modules" works seamlessly after page refresh or device switch.
   */
  async loadLatestRemainingTargets(
    workspaceId: string,
  ): Promise<readonly BrainstormRemainingTarget[]> {
    const records = await this.storage.listChatMessages(workspaceId);
    const sorted = [...records].sort((a, b) =>
      a.created_at !== b.created_at
        ? b.created_at - a.created_at
        : a.id > b.id
          ? -1
          : a.id < b.id
            ? 1
            : 0,
    );
    for (const rec of sorted) {
      if (rec.deleted_at !== null || rec.role !== "assistant" || !rec.applied_summary_json) {
        continue;
      }
      try {
        const parsed = JSON.parse(rec.applied_summary_json) as Partial<BrainstormAppliedSummary>;
        if (parsed.undone === true) {
          continue;
        }
        if (Array.isArray(parsed.remainingTargets)) {
          return parsed.remainingTargets.filter(
            (t): t is BrainstormRemainingTarget =>
              typeof t === "object" &&
              t !== null &&
              typeof t.nodeId === "string" &&
              t.nodeId.trim().length > 0 &&
              typeof t.title === "string",
          );
        }
        return [];
      } catch {
        return [];
      }
    }
    return [];
  }

  private async triggerSingleSyncPush(): Promise<void> {
    if (this.syncEngine) {
      await this.syncEngine.flushNow();
    } else if (this.onRequestSyncPush) {
      await this.onRequestSyncPush();
    }
  }

  private async persistGraphDeltaAndChat(
    nodesToPersist: readonly CanvasNode[],
    edgesToPersist: readonly CanvasEdge[],
    chatMessagesToPersist: readonly ChatMessage[],
  ): Promise<void> {
    for (const node of nodesToPersist) {
      if (node.deletedAt !== null) {
        await this.storage.deleteEntity("nodes", node.id, { now: node.deletedAt });
      } else {
        await this.storage.putEntity("nodes", canvasNodeToSyncInput(node), {
          now: node.updatedAt,
        });
      }
    }

    for (const edge of edgesToPersist) {
      if (edge.deletedAt !== null) {
        await this.storage.deleteEntity("edges", edge.id, { now: edge.deletedAt });
      } else {
        await this.storage.putEntity("edges", canvasEdgeToSyncInput(edge), {
          now: edge.updatedAt,
        });
      }
    }

    for (const msg of chatMessagesToPersist) {
      const safeMsg = clampChatMessageToBounds(msg);
      await this.storage.saveChatMessage(chatMessageToSyncInput(safeMsg), {
        now: safeMsg.updatedAt,
      });
    }

    await this.triggerSingleSyncPush();
  }

  private async loadWorkspaceHistory(workspaceId: string): Promise<BrainstormHistoryTurn[]> {
    const records = await this.storage.listChatMessages(workspaceId);
    const sorted = [...records].sort((a, b) =>
      a.created_at !== b.created_at
        ? a.created_at - b.created_at
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
    );
    return sorted.map((rec) => {
      const domain = syncChatMessageRecordToDomain(rec);
      return {
        role: domain.role,
        content: domain.content,
        changeSummaryText:
          domain.role === "assistant" ? summarizeForHistory(domain.appliedSummaryJson) : null,
      };
    });
  }

  private async resolveAdapterAndProfile(
    input: StartBrainstormTurnInput,
  ): Promise<{ adapter: ModelAdapter; profile: ProviderProfile; model: string; isDemo: boolean }> {
    const profile = input.profile ?? null;
    if (profile && profile.deletedAt === null) {
      const adapter = this.adapters.get(profile.adapterKind);
      if (adapter) {
        const model = input.model?.trim() || profile.defaultModel.trim();
        if (model.length > 0) {
          return { adapter, profile, model, isDemo: false };
        }
      }
    }
    return {
      adapter: this.demoAdapter,
      profile: DEMO_FALLBACK_PROFILE,
      model: input.model?.trim() || DEMO_BRAINSTORM_MODEL_ID,
      isDemo: true,
    };
  }

  private async executeTurn(
    input: StartBrainstormTurnInput,
    active: ActiveTurnState,
  ): Promise<BrainstormTurnResult> {
    const targetWorkspaceId = active.targetWorkspaceId;
    const { turnId, userMessageId, assistantMessageId, controller } = active;

    const emitIfNotDiscarded = (event: BrainstormControllerEvent): void => {
      if (!active.discarded) {
        this.emit(event);
      }
    };

    const releaseActiveTurn = (): void => {
      active.protectedIds.clear();
      active.criticAbortController = null;
      const pendingClarify = this.pendingClarifications.get(targetWorkspaceId);
      if (pendingClarify?.info.turnId === turnId) {
        this.pendingClarifications.delete(targetWorkspaceId);
        pendingClarify.resolve({ cancelled: true });
      }
      const currentActive = this.activeTurns.get(targetWorkspaceId);
      if (currentActive?.turnId === turnId) {
        this.activeTurns.delete(targetWorkspaceId);
      }
    };

    const emitExploreProgress = (): void => {
      const es = active.exploreState;
      const researchStep = es.progressSteps.find((s) => s.id === "research");
      emitIfNotDiscarded({
        type: "explore_progress_updated",
        workspaceId: targetWorkspaceId,
        turnId,
        mode: es.mode,
        phase: es.phase,
        steps: es.progressSteps.map((s) => ({ ...s })),
        searchQueries: researchStep?.queries ? [...researchStep.queries] : [],
        sourceDomains: researchStep?.domains ? [...researchStep.domains] : [],
        createdNodeCount: es.createdNodeCount,
        updatedNodeCount: es.updatedNodeCount,
        searchCount: es.searchCount,
        fetchedSourceCount: es.fetchedSourceCount,
        researchDegraded: researchStep?.status === "degraded",
        ...(researchStep?.status === "degraded" && researchStep.detail
          ? { researchDegradedDetail: researchStep.detail }
          : {}),
        clarifySummary: es.clarifySummary,
        convergenceSummary: es.convergenceSummary,
      });
    };

    try {
      const startedAt =
        input.minCreatedAt !== undefined ? Math.max(this.now(), input.minCreatedAt) : this.now();
      const trimmedUserMessage = input.userMessage.trim();
      const trimmedDisplayContent = input.userDisplayContent?.trim() || trimmedUserMessage;
      const referencedNodeIds = [...(input.referencedNodeIds ?? [])];

      const userChatMessage = clampChatMessageToBounds(
        createChatMessage({
          id: userMessageId,
          workspaceId: targetWorkspaceId,
          role: "user",
          content: trimmedDisplayContent,
          referencedNodeIds,
          createdAt: startedAt,
          updatedAt: startedAt,
        }),
      );

      const { adapter, profile, model, isDemo } = await this.resolveAdapterAndProfile(input);
      active.isDemo = isDemo;

      // P2-8: Short-circuit immediately if already aborted/discarded before loading history or streaming.
      if (controller.signal.aborted || active.discarded) {
        const finishedAt = Math.max(startedAt + 1, this.now());
        const emptySummary: BrainstormAppliedSummary = {
          createdNodes: 0,
          updatedNodes: 0,
          deletedNodes: 0,
          createdEdges: 0,
          deletedEdges: 0,
          skippedOps: 0,
          entries: [],
          affectedNodeIds: [],
          skipped: [],
          stepsCompleted: 0,
          stepsPlanned: 1,
          truncated: false,
        };
        const abortedAssistant = clampChatMessageToBounds(
          createChatMessage({
            id: assistantMessageId,
            workspaceId: targetWorkspaceId,
            role: "assistant",
            content: "",
            opsJson: null,
            referencedNodeIds,
            appliedSummaryJson: JSON.stringify(emptySummary),
            model,
            createdAt: finishedAt,
            updatedAt: finishedAt,
          }),
        );
        const abortedResult: BrainstormTurnResult = {
          turnId,
          workspaceId: targetWorkspaceId,
          status: "aborted",
          model,
          isDemo,
          userMessage: userChatMessage,
          assistantMessage: abortedAssistant,
          chatText: "",
          appliedOps: [],
          summary: emptySummary,
          finishReason: "aborted",
          undoEntry: null,
        };
        if (!active.discarded) {
          await this.runSerializedForWorkspace(targetWorkspaceId, async () => {
            if (active.discarded) {
              return;
            }
            await this.persistGraphDeltaAndChat([], [], [userChatMessage, abortedAssistant]);
          });
          releaseActiveTurn();
          emitIfNotDiscarded({
            type: "turn_aborted",
            workspaceId: targetWorkspaceId,
            turnId,
            result: abortedResult,
          });
        } else {
          releaseActiveTurn();
        }
        return abortedResult;
      }

      // Wait for any prior serialized undo/redo on this workspace to finish before snapshotting graph/history.
      await this.waitForWorkspaceQueue(targetWorkspaceId);

      if (controller.signal.aborted || active.discarded) {
        const finishedAt = Math.max(startedAt + 1, this.now());
        const emptySummary: BrainstormAppliedSummary = {
          createdNodes: 0,
          updatedNodes: 0,
          deletedNodes: 0,
          createdEdges: 0,
          deletedEdges: 0,
          skippedOps: 0,
          entries: [],
          affectedNodeIds: [],
          skipped: [],
          stepsCompleted: 0,
          stepsPlanned: 1,
          truncated: false,
        };
        const abortedAssistant = clampChatMessageToBounds(
          createChatMessage({
            id: assistantMessageId,
            workspaceId: targetWorkspaceId,
            role: "assistant",
            content: "",
            opsJson: null,
            referencedNodeIds,
            appliedSummaryJson: JSON.stringify(emptySummary),
            model,
            createdAt: finishedAt,
            updatedAt: finishedAt,
          }),
        );
        const abortedResult: BrainstormTurnResult = {
          turnId,
          workspaceId: targetWorkspaceId,
          status: "aborted",
          model,
          isDemo,
          userMessage: userChatMessage,
          assistantMessage: abortedAssistant,
          chatText: "",
          appliedOps: [],
          summary: emptySummary,
          finishReason: "aborted",
          undoEntry: null,
        };
        if (!active.discarded) {
          await this.runSerializedForWorkspace(targetWorkspaceId, async () => {
            if (active.discarded) {
              return;
            }
            await this.persistGraphDeltaAndChat([], [], [userChatMessage, abortedAssistant]);
          });
          releaseActiveTurn();
          emitIfNotDiscarded({
            type: "turn_aborted",
            workspaceId: targetWorkspaceId,
            turnId,
            result: abortedResult,
          });
        } else {
          releaseActiveTurn();
        }
        return abortedResult;
      }

      emitIfNotDiscarded({
        type: "turn_started",
        workspaceId: targetWorkspaceId,
        turnId,
        userMessageId,
        assistantMessageId,
        model,
        isDemo,
      });

      const initialGraph = this.getWorkspaceGraph(targetWorkspaceId) ?? { nodes: [], edges: [] };
      let currentState: GraphOpsState = {
        workspaceId: targetWorkspaceId,
        nodes: initialGraph.nodes.map(cloneNode),
        edges: initialGraph.edges.map((e) => ({ ...e })),
      };

      const buildActiveTitleMap = (nodes: readonly CanvasNode[]): Map<string, string> => {
        const map = new Map<string, string>();
        for (const n of nodes) {
          if (n.deletedAt === null) {
            map.set(n.id, n.title);
          }
        }
        return map;
      };

      const initialNodeTitleById = buildActiveTitleMap(currentState.nodes);
      const initialSnapshot = serializeWorkspaceGraphForAi(currentState.nodes, currentState.edges, {
        referencedNodeIds,
        ...(input.targetNodeIds && input.targetNodeIds.length > 0
          ? { focusTargetNodeIds: input.targetNodeIds }
          : {}),
        selectedNodeId: input.selectedNodeId ?? null,
      });

      const intent: BrainstormIntentKind = classifyBrainstormIntent(
        trimmedUserMessage,
        initialSnapshot,
        {
          referencedNodeIds,
          ...(input.targetNodeIds && input.targetNodeIds.length > 0
            ? { explicitTargetNodeIds: input.targetNodeIds }
            : {}),
        },
      );

      const initialPlanSteps = planBrainstormSteps(intent, initialSnapshot, {
        userPrompt: trimmedUserMessage,
        ...(input.targetNodeIds && input.targetNodeIds.length > 0
          ? { explicitTargetNodeIds: input.targetNodeIds }
          : {}),
        nodeTitleById: initialNodeTitleById,
        ...(input.batchSize !== undefined ? { batchSize: input.batchSize } : {}),
        ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
      });
      const planSteps: PlannedBrainstormStep[] = initialPlanSteps.map((s) => ({ ...s }));

      // Track planned target queue & pre-turn baselines so completion is measured accurately per step.
      const plannedTargetIds: string[] = [];
      const plannedTargetTitleById = new Map<string, string>();
      for (const s of planSteps) {
        for (let idx = 0; idx < s.targetNodeIds.length; idx += 1) {
          const tid = s.targetNodeIds[idx];
          if (tid && !plannedTargetTitleById.has(tid)) {
            plannedTargetIds.push(tid);
            plannedTargetTitleById.set(
              tid,
              s.targetTitles[idx] ?? initialNodeTitleById.get(tid) ?? tid,
            );
          }
        }
      }
      // P0-2: Snapshot turn-start updatedAt for every active node so user edits/drags that blur
      // between steps (leaving getBusyNodeIds()) are permanently detected and protected!
      const initialNodeUpdatedAt = new Map<string, number>();
      const externallyModifiedNodeIds = new Set<string>();
      for (const n of currentState.nodes) {
        if (n.deletedAt === null) {
          initialNodeUpdatedAt.set(n.id, n.updatedAt);
        }
      }

      const initialChildCountByNodeId = computeDirectChildCountByNodeId(
        currentState.nodes,
        currentState.edges,
      );
      const initialBodyCharsByNodeId = new Map<string, number>();
      const initialBodyContentByNodeId = new Map<string, string>();
      for (const n of currentState.nodes) {
        if (n.deletedAt !== null) {
          continue;
        }
        const trimmedBody = n.content.trim();
        initialBodyCharsByNodeId.set(n.id, trimmedBody.length);
        initialBodyContentByNodeId.set(n.id, trimmedBody);
      }

      emitIfNotDiscarded({
        type: "turn_plan_updated",
        workspaceId: targetWorkspaceId,
        turnId,
        stepsPlanned: planSteps.length,
        steps: planSteps.map((s) => ({ ...s })),
      });

      // Live busy set refreshed right before every single op and step so concurrent user edits/drags
      // AND externally modified (edited & blurred) nodes are NEVER overwritten or moved!
      const liveBusyIds = new Set<string>();
      const refreshLiveBusyIds = (): void => {
        liveBusyIds.clear();
        const currentBusy = this.getBusyNodeIds?.(targetWorkspaceId);
        if (currentBusy) {
          for (const id of currentBusy) {
            liveBusyIds.add(id);
          }
        }
        for (const id of externallyModifiedNodeIds) {
          liveBusyIds.add(id);
        }
      };

      // P1-1: Monotonic turn-scoped alias table shared by executor, read-only tools, spatial tools,
      // and spatial snapshot builder so N1..Nk NEVER renumber mid-turn after creates/deletes/organizes.
      const turnAliasToRealId: Record<string, string> = {};
      const turnRealIdToAlias: Record<string, string> = {};
      let nextTurnAliasNum = 1;

      const seedTurnAliasesFromSnapshot = (aliasMap: Readonly<Record<string, string>>): void => {
        for (const key of Object.keys(turnAliasToRealId)) {
          delete turnAliasToRealId[key];
        }
        for (const key of Object.keys(turnRealIdToAlias)) {
          delete turnRealIdToAlias[key];
        }
        nextTurnAliasNum = 1;
        for (const [alias, realId] of Object.entries(aliasMap)) {
          turnAliasToRealId[alias] = realId;
          turnRealIdToAlias[realId] = alias;
          const match = /^N(\d+)$/.exec(alias);
          if (match?.[1]) {
            const parsedNum = Number.parseInt(match[1], 10);
            if (Number.isFinite(parsedNum) && parsedNum >= nextTurnAliasNum) {
              nextTurnAliasNum = parsedNum + 1;
            }
          }
        }
      };

      const ensureTurnAliasesForNodes = (nodes: readonly CanvasNode[]): void => {
        const unaliased: CanvasNode[] = [];
        for (const node of nodes) {
          if (node.deletedAt === null && !Object.hasOwn(turnRealIdToAlias, node.id)) {
            unaliased.push(node);
          }
        }
        if (unaliased.length === 0) {
          return;
        }
        unaliased.sort((a, b) => {
          const aCreated = Number.isFinite(a.createdAt) ? a.createdAt : Number.MAX_SAFE_INTEGER;
          const bCreated = Number.isFinite(b.createdAt) ? b.createdAt : Number.MAX_SAFE_INTEGER;
          if (aCreated !== bCreated) {
            return aCreated - bCreated;
          }
          return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        });
        for (const node of unaliased) {
          const alias = `N${nextTurnAliasNum}`;
          nextTurnAliasNum += 1;
          turnAliasToRealId[alias] = node.id;
          turnRealIdToAlias[node.id] = alias;
        }
      };

      seedTurnAliasesFromSnapshot(initialSnapshot.aliasToRealId);

      const executor = createBrainstormTurnExecutor(targetWorkspaceId, {
        turnId,
        chatMessageId: assistantMessageId,
        aliasToRealId: turnAliasToRealId,
        busyIds: liveBusyIds,
        now: this.now,
        generateId: (prefix) => this.generateId(prefix),
        defaultModel: model,
        defaultProviderId: profile.id,
      });

      // Track pre-move snapshots for nodes shifted purely by autoLayout (update_node reflow / reparent descendants / organize_layout)
      const layoutPreMoveNodes = new Map<string, CanvasNode>();
      const layoutTouchedNodeIds = new Set<string>();
      const createdInThisTurn = new Set<string>();
      const updatedInThisTurn = new Set<string>();
      let customSpatialLayoutAppliedInTurn = false;
      const spatialMovedNodeIdsInTurn = new Set<string>();
      const turnPinnedPrevious = new Map<string, boolean>();
      const turnPinnedAfter = new Map<string, boolean>();
      // Preserve tombstones produced during this turn even if caller's getWorkspaceGraph only keeps active items
      const deletedNodesInTurn = new Map<string, CanvasNode>();
      const deletedEdgesInTurn = new Map<string, CanvasEdge>();
      // P0-1: Track exact AI-written timestamps & snapshots so concurrent user edits are never overwritten
      // and skipExternallyModified baselines never absorb a user's newer live.updatedAt!
      const aiWrittenNodeUpdatedAt = new Map<string, number>();
      const aiWrittenEdgeUpdatedAt = new Map<string, number>();
      const aiWrittenNodeSnapshots = new Map<string, CanvasNode>();
      const aiWrittenEdgeSnapshots = new Map<string, CanvasEdge>();
      const appliedOps: GraphOp[] = [];
      const allParserSkippedEntries: GraphOpSkippedEntry[] = [];

      const syncCurrentStateFromLiveGraph = (): void => {
        const latestGraph = this.getWorkspaceGraph(targetWorkspaceId);
        if (!latestGraph) {
          return;
        }
        // P0-2 & P2-7: Record initial updatedAt for nodes manually created mid-turn and permanently
        // track any active live node whose updatedAt moved ahead of AI's last written timestamp
        // (or baseline), even if the user has already blurred it!
        for (const liveNode of latestGraph.nodes) {
          if (liveNode.deletedAt !== null) {
            continue;
          }
          if (!aiWrittenNodeUpdatedAt.has(liveNode.id) && !initialNodeUpdatedAt.has(liveNode.id)) {
            initialNodeUpdatedAt.set(liveNode.id, liveNode.updatedAt);
          }
          const baselineUpdatedAt =
            aiWrittenNodeUpdatedAt.get(liveNode.id) ??
            initialNodeUpdatedAt.get(liveNode.id) ??
            Number.POSITIVE_INFINITY;
          if (liveNode.updatedAt > baselineUpdatedAt) {
            externallyModifiedNodeIds.add(liveNode.id);
          }
        }
        const mergedNodes = latestGraph.nodes.map(cloneNode);
        const presentNodeIds = new Set(mergedNodes.map((n) => n.id));
        for (const [delId, delNode] of deletedNodesInTurn.entries()) {
          if (!presentNodeIds.has(delId)) {
            mergedNodes.push(cloneNode(delNode));
          }
        }
        const mergedEdges = latestGraph.edges.map((e) => ({ ...e }));
        const presentEdgeIds = new Set(mergedEdges.map((e) => e.id));
        for (const [delId, delEdge] of deletedEdgesInTurn.entries()) {
          if (!presentEdgeIds.has(delId)) {
            mergedEdges.push({ ...delEdge });
          }
        }
        currentState = {
          workspaceId: targetWorkspaceId,
          nodes: mergedNodes,
          edges: mergedEdges,
        };
        ensureTurnAliasesForNodes(currentState.nodes);
      };

      // Per-step counters updated by applyParsedOp
      let activeStepNumber = 1;
      let activeStepCreatedNodes = 0;
      let activeStepUpdatedNodes = 0;
      let activeStepCreatedEdges = 0;
      let activeStepDeletedNodes = 0;
      let activeStepDeletedEdges = 0;
      let activeStepCreatedNodeIds: string[] = [];
      let activeStepSkippedEntries: GraphOpSkippedEntry[] = [];
      let activeStepMutations: StepAppliedMutationRecord[] = [];
      let createdCrossLinksInTurn = 0;

      const getEffectiveLivePinnedSet = (): Set<string> => {
        const set = new Set<string>(this.getPinnedNodeIds?.(targetWorkspaceId) ?? []);
        for (const [nodeId, pinned] of turnPinnedAfter.entries()) {
          if (pinned) {
            set.add(nodeId);
          } else {
            set.delete(nodeId);
          }
        }
        return set;
      };

      const buildEffectiveNodeSizes = (
        nodes: readonly CanvasNode[],
        edges: readonly CanvasEdge[],
      ): ReadonlyMap<string, NodeSizeInput> | undefined => {
        const activeParentIds = new Set<string>();
        const activeChildIds = new Set<string>();
        for (const node of nodes) {
          if (node.deletedAt !== null) {
            continue;
          }
          if (node.parentId !== null && node.parentId !== node.id) {
            activeParentIds.add(node.parentId);
            activeChildIds.add(node.id);
          }
        }
        for (const edge of edges) {
          if (
            edge.deletedAt === null &&
            edge.kind === "branch" &&
            edge.sourceNodeId !== edge.targetNodeId
          ) {
            activeParentIds.add(edge.sourceNodeId);
            activeChildIds.add(edge.targetNodeId);
          }
        }
        const isRootLike = (node: CanvasNode): boolean =>
          node.isRoot ||
          (node.parentId === null && activeParentIds.has(node.id) && !activeChildIds.has(node.id));
        const fontScaleFactor = this.getFontScaleFactor?.();
        const estimateOpts = fontScaleFactor !== undefined ? { fontScaleFactor } : undefined;
        const rawNodeSizes = this.getNodeSizes?.(targetWorkspaceId);
        const mergedSizes = new Map<string, NodeSizeInput>(rawNodeSizes ?? []);
        for (const node of nodes) {
          if (node.deletedAt !== null) {
            continue;
          }
          const promotedRoot = isRootLike(node);
          if (updatedInThisTurn.has(node.id) || createdInThisTurn.has(node.id) || promotedRoot) {
            const existingSize = mergedSizes.get(node.id);
            const baseHeight =
              existingSize?.height ??
              (node.height !== null && Number.isFinite(node.height) && node.height > 0
                ? node.height
                : 0);
            const estimated = estimateNodeSize(node, {
              ...estimateOpts,
              ...(promotedRoot ? { isRoot: true } : {}),
            });
            mergedSizes.set(node.id, {
              width: existingSize ? Math.max(existingSize.width, estimated.width) : estimated.width,
              height: Math.max(baseHeight, estimated.height),
            });
          }
        }
        return mergedSizes;
      };

      const recordAndApplyPinnedUpdates = (
        updates: ReadonlyMap<string, boolean> | undefined,
      ): void => {
        if (!updates || updates.size === 0) {
          return;
        }
        const hostPinned = this.getPinnedNodeIds?.(targetWorkspaceId) ?? new Set<string>();
        for (const [nodeId, nextPinned] of updates.entries()) {
          if (!turnPinnedPrevious.has(nodeId)) {
            turnPinnedPrevious.set(nodeId, hostPinned.has(nodeId));
          }
          turnPinnedAfter.set(nodeId, nextPinned);
        }
        if (!active.discarded) {
          this.onApplyPinnedUpdates?.(targetWorkspaceId, updates);
        }
      };

      const applySpatialLayoutResult = (
        toolName: "move_subtree" | "set_branch_side" | "arrange_nodes" | "organize_layout",
        spatialResult: SpatialLayoutOpResult,
        options?: { readonly hasValidTargets?: boolean },
      ): void => {
        if (active.discarded) {
          return;
        }
        const hasMoves = spatialResult.positions.size > 0;
        const hasPinUpdates =
          spatialResult.pinnedUpdates !== undefined && spatialResult.pinnedUpdates.size > 0;
        const blockedWithoutEffect =
          !hasMoves &&
          !hasPinUpdates &&
          (spatialResult.skippedPinnedIds.length > 0 ||
            (spatialResult.skippedBusyIds?.length ?? 0) > 0);

        if (
          hasMoves ||
          hasPinUpdates ||
          ((options?.hasValidTargets ?? true) && !blockedWithoutEffect)
        ) {
          customSpatialLayoutAppliedInTurn = true;
        }

        if (hasMoves) {
          const moveTs = this.now();
          const nextNodes = currentState.nodes.map((node) => {
            const targetPos = spatialResult.positions.get(node.id);
            if (!targetPos) {
              return node;
            }
            if (!createdInThisTurn.has(node.id) && !layoutPreMoveNodes.has(node.id)) {
              layoutPreMoveNodes.set(node.id, cloneNode(node));
            }
            layoutTouchedNodeIds.add(node.id);
            spatialMovedNodeIdsInTurn.add(node.id);
            active.protectedIds.add(node.id);
            const movedNode: CanvasNode = {
              ...node,
              x: targetPos.x,
              y: targetPos.y,
              updatedAt: nextMonotonicTimestamp(moveTs, node.updatedAt),
            };
            aiWrittenNodeUpdatedAt.set(node.id, movedNode.updatedAt);
            aiWrittenNodeSnapshots.set(node.id, cloneNode(movedNode));
            return movedNode;
          });
          currentState = {
            workspaceId: targetWorkspaceId,
            nodes: nextNodes,
            edges: currentState.edges,
          };
          if (!active.discarded) {
            this.applyWorkspaceGraph(targetWorkspaceId, {
              nodes: currentState.nodes,
              edges: currentState.edges,
            });
          }
        }

        if (hasPinUpdates) {
          recordAndApplyPinnedUpdates(spatialResult.pinnedUpdates);
        }

        if (hasMoves || hasPinUpdates) {
          emitIfNotDiscarded({
            type: "spatial_rearranged",
            workspaceId: targetWorkspaceId,
            turnId,
            toolName,
            movedNodeIds: [...spatialResult.movedNodeIds],
            positions: new Map(spatialResult.positions),
            previousPositions: new Map(spatialResult.previousPositions),
            skippedPinnedIds: [...spatialResult.skippedPinnedIds],
            ...(spatialResult.skippedBusyIds !== undefined
              ? { skippedBusyIds: [...spatialResult.skippedBusyIds] }
              : {}),
            ...(spatialResult.pinnedUpdates !== undefined
              ? { pinnedUpdates: new Map(spatialResult.pinnedUpdates) }
              : {}),
            zoneHighlights: spatialResult.zoneHighlights ? [...spatialResult.zoneHighlights] : [],
            ...(spatialResult.summary !== undefined ? { summary: spatialResult.summary } : {}),
          });
        }
      };

      const applyParsedOp = (op: GraphOp): ApplySingleOpResult | null => {
        if (active.discarded) {
          return null;
        }
        // Refresh latest graph in case user performed a non-conflicting manual edit/delete between chunks
        syncCurrentStateFromLiveGraph();

        refreshLiveBusyIds();
        const preOpNodes = currentState.nodes;
        const preOpEdges = currentState.edges;
        const preOpNodeById = new Map(preOpNodes.map((n) => [n.id, n]));
        const preOpEdgeById = new Map(preOpEdges.map((e) => [e.id, e]));
        const step = executor.apply(currentState, op);

        if (!step.applied) {
          if (step.skipped) {
            activeStepSkippedEntries.push(step.skipped);
            emitIfNotDiscarded({
              type: "op_skipped",
              workspaceId: targetWorkspaceId,
              turnId,
              skipped: step.skipped,
              summary: executor.getSummary(),
            });
            emitIfNotDiscarded({
              type: "step_updated",
              workspaceId: targetWorkspaceId,
              turnId,
              step: activeStepNumber,
              createdNodes: activeStepCreatedNodes,
              updatedNodes: activeStepUpdatedNodes,
              createdEdges: activeStepCreatedEdges,
              skippedOps: activeStepSkippedEntries.length,
            });
          }
          return step;
        }

        // P1-5: Zero-delta idempotent no-op returned the exact untouched input state reference.
        if (step.state === currentState && op.op !== "organize_layout") {
          return step;
        }

        appliedOps.push(op);
        activeStepCreatedNodes += step.createdNodeIds.length;
        activeStepUpdatedNodes += step.updatedNodeIds.length;
        activeStepCreatedEdges += step.createdEdgeIds.length;
        activeStepDeletedNodes += step.deletedNodeIds.length;
        activeStepDeletedEdges += step.deletedEdgeIds.length;
        if (op.op === "create_node") {
          for (const nid of step.createdNodeIds) {
            const createdNode = step.state.nodes.find((n) => n.id === nid);
            activeStepMutations.push({
              op: "create_node",
              nodeId: nid,
              parentId: createdNode?.parentId ?? null,
              ...(op.keyPoints !== undefined ? { keyPoints: op.keyPoints } : {}),
              ...(op.content !== undefined ? { content: op.content } : {}),
            });
          }
          // Deduplicated create_node merges into an existing node (counts as update_node mutation)
          if (step.createdNodeIds.length === 0) {
            for (const nid of step.updatedNodeIds) {
              activeStepMutations.push({
                op: "update_node",
                nodeId: nid,
                ...(op.keyPoints !== undefined ? { keyPoints: op.keyPoints } : {}),
                ...(op.content !== undefined ? { content: op.content } : {}),
              });
            }
          }
        } else if (op.op === "update_node") {
          for (const nid of step.updatedNodeIds) {
            activeStepMutations.push({
              op: "update_node",
              nodeId: nid,
              ...(op.keyPoints !== undefined ? { keyPoints: op.keyPoints } : {}),
              ...(op.content !== undefined ? { content: op.content } : {}),
            });
          }
        }
        for (const nid of step.createdNodeIds) {
          activeStepCreatedNodeIds.push(nid);
          createdInThisTurn.add(nid);
          active.protectedIds.add(nid);
        }
        for (const nid of step.updatedNodeIds) {
          updatedInThisTurn.add(nid);
          active.protectedIds.add(nid);
        }
        for (const nid of step.deletedNodeIds) {
          active.protectedIds.add(nid);
          const delNode = step.state.nodes.find((n) => n.id === nid);
          if (delNode) {
            deletedNodesInTurn.set(nid, cloneNode(delNode));
          }
        }
        for (const eid of step.createdEdgeIds) {
          active.protectedIds.add(eid);
          const createdEdge = step.state.edges.find((e) => e.id === eid);
          if (createdEdge?.kind === "cross_link") {
            createdCrossLinksInTurn += 1;
          }
        }
        for (const eid of step.deletedEdgeIds) {
          active.protectedIds.add(eid);
          const delEdge = step.state.edges.find((e) => e.id === eid);
          if (delEdge) {
            deletedEdgesInTurn.set(eid, { ...delEdge });
          }
        }

        let nextNodes = step.state.nodes.map(cloneNode);
        const nextEdges = step.state.edges.map((e) => ({ ...e }));

        const activeParentIds = new Set<string>();
        const activeChildIds = new Set<string>();
        for (const node of nextNodes) {
          if (node.deletedAt !== null) {
            continue;
          }
          if (node.parentId !== null && node.parentId !== node.id) {
            activeParentIds.add(node.parentId);
            activeChildIds.add(node.id);
          }
        }
        for (const edge of nextEdges) {
          if (
            edge.deletedAt === null &&
            edge.kind === "branch" &&
            edge.sourceNodeId !== edge.targetNodeId
          ) {
            activeParentIds.add(edge.sourceNodeId);
            activeChildIds.add(edge.targetNodeId);
          }
        }
        const isImplicitOrExplicitRoot = (node: CanvasNode): boolean =>
          node.isRoot ||
          (node.parentId === null && activeParentIds.has(node.id) && !activeChildIds.has(node.id));

        const fontScaleFactor = this.getFontScaleFactor?.();
        const estimateOpts = fontScaleFactor !== undefined ? { fontScaleFactor } : undefined;
        const rawNodeSizes = this.getNodeSizes?.(targetWorkspaceId);
        let nodeSizes: ReadonlyMap<string, NodeSizeInput> | undefined = rawNodeSizes;
        if (updatedInThisTurn.size > 0 || createdInThisTurn.size > 0 || activeParentIds.size > 0) {
          const mergedSizes = new Map<string, NodeSizeInput>(rawNodeSizes ?? []);
          for (const node of nextNodes) {
            if (node.deletedAt !== null) {
              continue;
            }
            const promotedRoot = isImplicitOrExplicitRoot(node);
            if (updatedInThisTurn.has(node.id) || createdInThisTurn.has(node.id) || promotedRoot) {
              const existingSize = mergedSizes.get(node.id);
              const baseHeight =
                existingSize?.height ??
                (node.height !== null && Number.isFinite(node.height) && node.height > 0
                  ? node.height
                  : 0);
              const estimated = estimateNodeSize(node, {
                ...estimateOpts,
                ...(promotedRoot ? { isRoot: true } : {}),
              });
              mergedSizes.set(node.id, {
                width: existingSize
                  ? Math.max(existingSize.width, estimated.width)
                  : estimated.width,
                height: Math.max(baseHeight, estimated.height),
              });
            }
          }
          nodeSizes = mergedSizes;
        }
        const basePinned = this.getPinnedNodeIds?.(targetWorkspaceId);
        const effectivePinned = new Set<string>(basePinned ?? []);
        for (const busyId of liveBusyIds) {
          effectivePinned.add(busyId);
        }
        for (const extId of externallyModifiedNodeIds) {
          effectivePinned.add(extId);
        }

        const layoutMovedPositions = new Map<string, LayoutPoint>();
        const layoutPreviousPositions = new Map<string, LayoutPoint>();
        const createdNodeOrigins = new Map<string, LayoutPoint>();

        // Incremental auto-layout integration
        if (op.op === "create_node" && step.createdNodeIds.length > 0) {
          const createdId = step.createdNodeIds[0];
          const createdIdx = nextNodes.findIndex((n) => n.id === createdId);
          const createdNode = createdIdx >= 0 ? nextNodes[createdIdx] : undefined;
          if (createdNode) {
            const createdEstimate = estimateNodeSize(createdNode, {
              ...estimateOpts,
              expanded: false,
            });
            const placed = placeNewBrainstormNode({
              parentId: createdNode.parentId,
              newNodeKind: createdNode.kind,
              newNodeSize: {
                width: createdEstimate.width,
                height: createdNode.height !== null ? createdNode.height : createdEstimate.height,
              },
              nodes: preOpNodes,
              edges: preOpEdges,
              nodeSizes,
              pinnedNodeIds: effectivePinned,
              viewportAnchor: this.getViewportAnchor?.(targetWorkspaceId) ?? null,
              ...(fontScaleFactor !== undefined ? { fontScaleFactor } : {}),
            });
            nextNodes[createdIdx] = {
              ...createdNode,
              x: placed.x,
              y: placed.y,
            };
            if (createdNode.parentId !== null) {
              const parentNode = preOpNodes.find(
                (n) => n.id === createdNode.parentId && n.deletedAt === null,
              );
              if (parentNode) {
                createdNodeOrigins.set(createdNode.id, { x: parentNode.x, y: parentNode.y });
              }
            }
          }
        } else if (
          (op.op === "update_node" || op.op === "create_node") &&
          step.updatedNodeIds.length > 0
        ) {
          const delta = relaxAfterNodeResize({
            updatedNodeIds: step.updatedNodeIds,
            nodes: nextNodes,
            edges: nextEdges,
            nodeSizes,
            pinnedNodeIds: effectivePinned,
            busyNodeIds: liveBusyIds,
            ...(fontScaleFactor !== undefined ? { fontScaleFactor } : {}),
          });
          if (delta.movedNodeIds.length > 0) {
            const moveTs = this.now();
            nextNodes = nextNodes.map((node) => {
              const targetPos = delta.positions.get(node.id);
              if (!targetPos) {
                return node;
              }
              if (!createdInThisTurn.has(node.id) && !layoutPreMoveNodes.has(node.id)) {
                layoutPreMoveNodes.set(node.id, cloneNode(node));
              }
              layoutTouchedNodeIds.add(node.id);
              active.protectedIds.add(node.id);
              layoutMovedPositions.set(node.id, targetPos);
              const prevPos = delta.previousPositions.get(node.id);
              if (prevPos) {
                layoutPreviousPositions.set(node.id, prevPos);
              }
              return {
                ...node,
                x: targetPos.x,
                y: targetPos.y,
                updatedAt: nextMonotonicTimestamp(moveTs, node.updatedAt),
              };
            });
          }
        } else if (op.op === "reparent_node" && step.updatedNodeIds.length > 0) {
          const targetId = step.updatedNodeIds[0];
          const targetNode = nextNodes.find((n) => n.id === targetId && n.deletedAt === null);
          if (targetNode) {
            const delta = layoutReparentedSubtree({
              nodeId: targetNode.id,
              newParentId: targetNode.parentId,
              nodes: nextNodes,
              edges: nextEdges,
              nodeSizes,
              pinnedNodeIds: effectivePinned,
              ...(fontScaleFactor !== undefined ? { fontScaleFactor } : {}),
            });
            if (delta.movedNodeIds.length > 0) {
              const moveTs = this.now();
              nextNodes = nextNodes.map((node) => {
                const targetPos = delta.positions.get(node.id);
                if (!targetPos) {
                  return node;
                }
                if (!createdInThisTurn.has(node.id) && !layoutPreMoveNodes.has(node.id)) {
                  layoutPreMoveNodes.set(node.id, cloneNode(node));
                }
                layoutTouchedNodeIds.add(node.id);
                active.protectedIds.add(node.id);
                layoutMovedPositions.set(node.id, targetPos);
                const prevPos = delta.previousPositions.get(node.id);
                if (prevPos) {
                  layoutPreviousPositions.set(node.id, prevPos);
                }
                return {
                  ...node,
                  x: targetPos.x,
                  y: targetPos.y,
                  updatedAt: nextMonotonicTimestamp(moveTs, node.updatedAt),
                };
              });
            }
          }
        } else if (op.op === "organize_layout") {
          const req = executor.getSummary().layoutRequest;
          const hiddenNodeIds = this.getHiddenNodeIds?.(targetWorkspaceId);
          const spatialRes = solveOrganizeLayout({
            nodes: nextNodes,
            edges: nextEdges,
            ...(nodeSizes !== undefined ? { nodeSizes } : {}),
            pinnedNodeIds: effectivePinned,
            busyNodeIds: liveBusyIds,
            respectPinned: true,
            mode: "balanced",
            density: "balanced",
            ...(hiddenNodeIds && hiddenNodeIds.size > 0 ? { hiddenNodeIds } : {}),
            scope: req?.scope ?? op.scope ?? "workspace",
            ...(req?.rootNodeId !== undefined ? { rootNodeId: req.rootNodeId } : {}),
            ...(fontScaleFactor !== undefined ? { fontScaleFactor } : {}),
          });
          customSpatialLayoutAppliedInTurn = true;
          if (spatialRes.movedNodeIds.length > 0) {
            const moveTs = this.now();
            nextNodes = nextNodes.map((node) => {
              const targetPos = spatialRes.positions.get(node.id);
              if (!targetPos) {
                return node;
              }
              if (!createdInThisTurn.has(node.id) && !layoutPreMoveNodes.has(node.id)) {
                layoutPreMoveNodes.set(node.id, cloneNode(node));
              }
              layoutTouchedNodeIds.add(node.id);
              spatialMovedNodeIdsInTurn.add(node.id);
              active.protectedIds.add(node.id);
              layoutMovedPositions.set(node.id, targetPos);
              const prevPos = spatialRes.previousPositions.get(node.id);
              if (prevPos) {
                layoutPreviousPositions.set(node.id, prevPos);
              }
              return {
                ...node,
                x: targetPos.x,
                y: targetPos.y,
                updatedAt: nextMonotonicTimestamp(moveTs, node.updatedAt),
              };
            });
            emitIfNotDiscarded({
              type: "spatial_rearranged",
              workspaceId: targetWorkspaceId,
              turnId,
              toolName: "organize_layout",
              movedNodeIds: [...spatialRes.movedNodeIds],
              positions: new Map(spatialRes.positions),
              previousPositions: new Map(spatialRes.previousPositions),
              skippedPinnedIds: [...spatialRes.skippedPinnedIds],
              ...(spatialRes.skippedBusyIds !== undefined
                ? { skippedBusyIds: [...spatialRes.skippedBusyIds] }
                : {}),
              zoneHighlights: spatialRes.zoneHighlights ? [...spatialRes.zoneHighlights] : [],
              ...(spatialRes.summary !== undefined ? { summary: spatialRes.summary } : {}),
            });
          }
        }

        // P0-1: Record exact AI-written timestamps & snapshots for every node/edge mutated by this op.
        const opMutatedNodeIds = new Set<string>([
          ...step.createdNodeIds,
          ...step.updatedNodeIds,
          ...step.deletedNodeIds,
          ...layoutMovedPositions.keys(),
        ]);
        for (const node of nextNodes) {
          const pre = preOpNodeById.get(node.id);
          if (
            opMutatedNodeIds.has(node.id) ||
            !pre ||
            pre.updatedAt !== node.updatedAt ||
            pre.deletedAt !== node.deletedAt
          ) {
            aiWrittenNodeUpdatedAt.set(node.id, node.updatedAt);
            aiWrittenNodeSnapshots.set(node.id, cloneNode(node));
            active.protectedIds.add(node.id);
          }
        }
        const opMutatedEdgeIds = new Set<string>([...step.createdEdgeIds, ...step.deletedEdgeIds]);
        for (const edge of nextEdges) {
          const pre = preOpEdgeById.get(edge.id);
          if (
            opMutatedEdgeIds.has(edge.id) ||
            !pre ||
            pre.updatedAt !== edge.updatedAt ||
            pre.deletedAt !== edge.deletedAt
          ) {
            aiWrittenEdgeUpdatedAt.set(edge.id, edge.updatedAt);
            aiWrittenEdgeSnapshots.set(edge.id, { ...edge });
            active.protectedIds.add(edge.id);
          }
        }

        currentState = {
          workspaceId: targetWorkspaceId,
          nodes: nextNodes,
          edges: nextEdges,
        };
        if (step.createdNodeIds.length > 0) {
          ensureTurnAliasesForNodes(currentState.nodes);
        }

        if (active.discarded) {
          return { ...step, state: currentState };
        }

        // Update in-memory workspace state ONLY (zero mid-stream D1/Outbox writes!)
        this.applyWorkspaceGraph(targetWorkspaceId, {
          nodes: currentState.nodes,
          edges: currentState.edges,
        });

        emitIfNotDiscarded({
          type: "op_applied",
          workspaceId: targetWorkspaceId,
          turnId,
          op,
          result: { ...step, state: currentState },
          layoutMovedPositions,
          layoutPreviousPositions,
          createdNodeOrigins,
          summary: executor.getSummary(),
        });

        emitIfNotDiscarded({
          type: "step_updated",
          workspaceId: targetWorkspaceId,
          turnId,
          step: activeStepNumber,
          createdNodes: activeStepCreatedNodes,
          updatedNodes: activeStepUpdatedNodes,
          createdEdges: activeStepCreatedEdges,
          skippedOps: activeStepSkippedEntries.length,
        });

        return { ...step, state: currentState };
      };

      const computeUnfinishedTargetIds = (state: GraphOpsState): string[] => {
        if (plannedTargetIds.length === 0) {
          return [];
        }
        const activeNodesById = new Map<string, CanvasNode>();
        for (const n of state.nodes) {
          if (n.deletedAt === null) {
            activeNodesById.set(n.id, n);
          }
        }
        const childCountByParent = computeDirectChildCountByNodeId(state.nodes, state.edges);

        const unfinished: string[] = [];
        for (const tid of plannedTargetIds) {
          const node = activeNodesById.get(tid);
          if (!node) {
            continue;
          }
          if (intent === "enrich_content") {
            const prevChars = initialBodyCharsByNodeId.get(tid) ?? 0;
            if (node.content.trim().length <= prevChars) {
              unfinished.push(tid);
            }
          } else {
            const prevChildren = initialChildCountByNodeId.get(tid) ?? 0;
            const nowChildren = childCountByParent.get(tid) ?? 0;
            if (nowChildren <= prevChildren) {
              unfinished.push(tid);
            }
          }
        }
        return unfinished;
      };

      let terminalStatus: "completed" | "aborted" | "error" = "completed";
      let finishReason: "stop" | "length" | "aborted" | undefined;
      let finalStopReason: HarnessStopReason = "completed";
      let errorCode: StreamErrorCode | undefined;
      let errorMessage: string | undefined;
      let anyTruncated = false;
      let anyIntentDriftDetected = false;
      let lastStepBulletHoardingUnresolved = false;
      let latestNonEmptyRawChatText = "";
      const completedStepSummaries: BrainstormStepSummary[] = [];

      // P2-8: If a turn_started listener or concurrent stop() aborted before history/stream, skip both!
      if (controller.signal.aborted || active.discarded) {
        terminalStatus = "aborted";
        finishReason = "aborted";
        finalStopReason = "aborted";
      } else {
        const history = input.history ?? (await this.loadWorkspaceHistory(targetWorkspaceId));
        if (controller.signal.aborted || active.discarded) {
          terminalStatus = "aborted";
          finishReason = "aborted";
          finalStopReason = "aborted";
        } else {
          const inputMaxTokens = normalizePositiveMaxTokens(input.maxTokens);
          const profileMaxTokens = normalizePositiveMaxTokens(profile.config.maxTokens);
          const resolvedMaxTokens =
            inputMaxTokens ??
            profileMaxTokens ??
            (profile.adapterKind === "anthropic" ? DEFAULT_BRAINSTORM_MAX_TOKENS : undefined);

          const rawProxyUrl = this.getProxyUrl?.()?.trim();
          const resolvedProxyUrl = rawProxyUrl && rawProxyUrl.length > 0 ? rawProxyUrl : undefined;
          const proxyUrl = profile.config.useProxy === true ? resolvedProxyUrl : undefined;
          const fallbackProxyUrl = profile.config.useProxy !== true ? resolvedProxyUrl : undefined;
          const rawAuthToken = this.getAuthToken?.()?.trim();
          const authToken = rawAuthToken && rawAuthToken.length > 0 ? rawAuthToken : undefined;

          const runtime: AdapterRuntimeContext = {
            profile,
            ...(this.resolveSecret ? { resolveSecret: this.resolveSecret } : {}),
            ...(proxyUrl !== undefined ? { proxyUrl } : {}),
            ...(fallbackProxyUrl !== undefined ? { fallbackProxyUrl } : {}),
            ...(authToken !== undefined ? { authToken } : {}),
            ...(this.fetchImpl ? { fetchImpl: this.fetchImpl } : {}),
          };

          const mode: AgentExecutionMode = active.mode;
          const capabilityKey = buildToolCallingCapabilityKey(
            profile.id,
            model,
            profile.adapterKind,
            profile.baseUrl,
          );
          const researchContextBase = this.researchRuntime?.getContext?.(targetWorkspaceId);
          const webSearchEnabled =
            input.webSearchEnabled ??
            this.getWebSearchEnabled?.() ??
            researchContextBase?.provider !== "off";
          const enableProviderWebSearch =
            input.enableProviderWebSearch ??
            this.getEnableProviderWebSearch?.() ??
            researchContextBase?.provider === "provider_native";

          active.exploreState = transitionExploreMachine(
            createExploreMachineState(mode),
            { type: "start", mode },
            this.exploreFuseConfig,
          );
          if (mode === "explore") {
            emitExploreProgress();
          }

          const buildSpatialSnapshotForCurrentState = (opts?: {
            readonly scope?: "workspace" | "viewport" | "group" | "subtree" | "nodes";
            readonly groupKey?: string;
            readonly targetIds?: readonly string[];
            readonly includeViewport?: boolean;
            readonly realIdToAlias?: Readonly<Record<string, string>>;
          }) => {
            ensureTurnAliasesForNodes(currentState.nodes);
            const fontScaleFactor = this.getFontScaleFactor?.();
            const nodeSizes = buildEffectiveNodeSizes(currentState.nodes, currentState.edges);
            const workspaceTitle = this.getWorkspaceTitle?.(targetWorkspaceId);
            const hiddenNodeIds = this.getHiddenNodeIds?.(targetWorkspaceId);
            const collapsedNodeIds = this.getCollapsedNodeIds?.(targetWorkspaceId);
            const viewport = this.getViewportBounds?.(targetWorkspaceId) ?? null;
            return buildSpatialLayoutSnapshot({
              ...(workspaceTitle !== undefined ? { workspaceTitle } : {}),
              nodes: currentState.nodes,
              edges: currentState.edges,
              ...(nodeSizes !== undefined ? { nodeSizes } : {}),
              pinnedNodeIds: getEffectiveLivePinnedSet(),
              ...(hiddenNodeIds !== undefined ? { hiddenNodeIds } : {}),
              ...(collapsedNodeIds !== undefined ? { collapsedNodeIds } : {}),
              selectedNodeId: input.selectedNodeId ?? null,
              viewport,
              realIdToAlias: opts?.realIdToAlias ?? turnRealIdToAlias,
              ...(opts?.scope !== undefined ? { scope: opts.scope } : {}),
              ...(opts?.groupKey !== undefined ? { groupKey: opts.groupKey } : {}),
              ...(opts?.targetIds !== undefined ? { targetIds: opts.targetIds } : {}),
              ...(opts?.includeViewport !== undefined
                ? { includeViewport: opts.includeViewport }
                : {}),
              ...(fontScaleFactor !== undefined ? { fontScaleFactor } : {}),
            });
          };

          const executeSpatialToolCall = (
            toolName: "move_subtree" | "set_branch_side" | "arrange_nodes" | "organize_layout",
            args: Readonly<Record<string, unknown>>,
          ): {
            readonly content: string;
            readonly isError: boolean;
            readonly madeProgress: boolean;
          } => {
            syncCurrentStateFromLiveGraph();
            refreshLiveBusyIds();
            ensureTurnAliasesForNodes(currentState.nodes);
            const tempIdMap = executor.getTempIdMap();
            const activeNodeById = new Map<string, CanvasNode>();
            for (const n of currentState.nodes) {
              if (n.deletedAt === null) {
                activeNodeById.set(n.id, n);
              }
            }
            const fontScaleFactor = this.getFontScaleFactor?.();
            const nodeSizes = buildEffectiveNodeSizes(currentState.nodes, currentState.edges);
            const pinnedNodeIds = getEffectiveLivePinnedSet();
            const hiddenNodeIds = this.getHiddenNodeIds?.(targetWorkspaceId);
            const viewport = this.getViewportBounds?.(targetWorkspaceId) ?? null;
            const respectPinned =
              typeof args.respectPinned === "boolean" ? args.respectPinned : true;
            const forcePinned = typeof args.forcePinned === "boolean" ? args.forcePinned : false;

            const baseInput = {
              nodes: currentState.nodes,
              edges: currentState.edges,
              ...(nodeSizes !== undefined ? { nodeSizes } : {}),
              pinnedNodeIds,
              busyNodeIds: liveBusyIds,
              ...(hiddenNodeIds !== undefined ? { hiddenNodeIds } : {}),
              viewport,
              respectPinned,
              forcePinned,
              ...(fontScaleFactor !== undefined ? { fontScaleFactor } : {}),
            };

            let spatialRes: SpatialLayoutOpResult;
            let hasValidTargets = true;
            if (toolName === "move_subtree") {
              const rawNodeId = typeof args.nodeId === "string" ? args.nodeId : "";
              const resolvedNodeId = resolveActiveNodeReference(
                rawNodeId,
                turnAliasToRealId,
                tempIdMap,
                activeNodeById,
              );
              if (!resolvedNodeId) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: `Node '${rawNodeId}' not found`,
                  }),
                  isError: true,
                  madeProgress: false,
                };
              }
              const placement = (
                typeof args.placement === "string" ? args.placement : "right_of"
              ) as SpatialPlacement;
              const rawRef =
                typeof args.referenceNodeId === "string" ? args.referenceNodeId : undefined;
              const resolvedRef =
                rawRef !== undefined
                  ? (resolveActiveNodeReference(
                      rawRef,
                      turnAliasToRealId,
                      tempIdMap,
                      activeNodeById,
                    ) ?? undefined)
                  : undefined;
              spatialRes = solveMoveSubtree({
                ...baseInput,
                nodeId: resolvedNodeId,
                placement,
                ...(resolvedRef !== undefined ? { referenceNodeId: resolvedRef } : {}),
                ...(typeof args.pin === "boolean" ? { pin: args.pin } : {}),
              });
            } else if (toolName === "set_branch_side") {
              const rawNodeId = typeof args.nodeId === "string" ? args.nodeId : "";
              const resolvedNodeId = resolveActiveNodeReference(
                rawNodeId,
                turnAliasToRealId,
                tempIdMap,
                activeNodeById,
              );
              if (!resolvedNodeId) {
                return {
                  content: JSON.stringify({
                    ok: false,
                    error: `Branch node '${rawNodeId}' not found`,
                  }),
                  isError: true,
                  madeProgress: false,
                };
              }
              const side: NodeBranchSide = args.side === "left" ? "left" : "right";
              spatialRes = solveSetBranchSide({
                ...baseInput,
                nodeId: resolvedNodeId,
                side,
              });
            } else if (toolName === "arrange_nodes") {
              const rawIds = Array.isArray(args.nodeIds)
                ? args.nodeIds.filter((x): x is string => typeof x === "string")
                : [];
              const resolvedIds: string[] = [];
              for (const rawId of rawIds) {
                const resolved = resolveActiveNodeReference(
                  rawId,
                  turnAliasToRealId,
                  tempIdMap,
                  activeNodeById,
                );
                if (resolved) {
                  resolvedIds.push(resolved);
                }
              }
              hasValidTargets = resolvedIds.length > 0;
              const pattern = (
                typeof args.pattern === "string" ? args.pattern : "row"
              ) as SpatialArrangePattern;
              const anchor =
                typeof args.anchor === "string" ? (args.anchor as SpatialArrangeAnchor) : undefined;
              const rawRef =
                typeof args.referenceNodeId === "string" ? args.referenceNodeId : undefined;
              const resolvedRef =
                rawRef !== undefined
                  ? (resolveActiveNodeReference(
                      rawRef,
                      turnAliasToRealId,
                      tempIdMap,
                      activeNodeById,
                    ) ?? undefined)
                  : undefined;
              const gap =
                args.gap === "compact" || args.gap === "balanced" || args.gap === "spacious"
                  ? (args.gap as LayoutDensity)
                  : undefined;
              const columns =
                typeof args.columns === "number" && Number.isFinite(args.columns)
                  ? Math.floor(args.columns)
                  : undefined;
              spatialRes = solveArrangeNodes({
                ...baseInput,
                nodeIds: resolvedIds,
                pattern,
                ...(anchor !== undefined ? { anchor } : {}),
                ...(resolvedRef !== undefined ? { referenceNodeId: resolvedRef } : {}),
                ...(gap !== undefined ? { gap } : {}),
                ...(columns !== undefined ? { columns } : {}),
              });
            } else {
              // organize_layout
              const scope: "workspace" | "group" = args.scope === "group" ? "group" : "workspace";
              const rawRootId = typeof args.rootNodeId === "string" ? args.rootNodeId : undefined;
              const resolvedRootId =
                rawRootId !== undefined
                  ? (resolveActiveNodeReference(
                      rawRootId,
                      turnAliasToRealId,
                      tempIdMap,
                      activeNodeById,
                    ) ?? undefined)
                  : undefined;
              const organizeMode: SpatialOrganizeMode =
                args.mode === "right" || args.mode === "by_group" ? args.mode : "balanced";
              const density: LayoutDensity =
                args.density === "compact" || args.density === "spacious"
                  ? args.density
                  : "balanced";
              const forceRebalance =
                typeof args.forceRebalance === "boolean" ? args.forceRebalance : undefined;

              // Record layoutRequest on executor without overwriting the turn-monotonic alias map!
              const orgOp: GraphOp = {
                op: "organize_layout",
                scope,
                ...(resolvedRootId !== undefined ? { rootNodeId: resolvedRootId } : {}),
              };
              const orgStep = executor.apply(currentState, orgOp);
              if (orgStep.applied) {
                appliedOps.push(orgOp);
              }
              hasValidTargets = activeNodeById.size > 0;

              spatialRes = solveOrganizeLayout({
                ...baseInput,
                scope,
                ...(resolvedRootId !== undefined ? { rootNodeId: resolvedRootId } : {}),
                mode: organizeMode,
                density,
                ...(forceRebalance !== undefined ? { forceRebalance } : {}),
              });
            }

            applySpatialLayoutResult(toolName, spatialRes, { hasValidTargets });
            const movedCount = spatialRes.movedNodeIds.length;
            const pinUpdatesObj =
              spatialRes.pinnedUpdates && spatialRes.pinnedUpdates.size > 0
                ? Object.fromEntries(spatialRes.pinnedUpdates)
                : undefined;
            const madeProgress = movedCount > 0 || (spatialRes.pinnedUpdates?.size ?? 0) > 0;
            return {
              content: JSON.stringify({
                ok: true,
                tool: toolName,
                movedCount,
                movedNodeIds: spatialRes.movedNodeIds,
                skippedPinnedIds: spatialRes.skippedPinnedIds,
                ...(spatialRes.skippedBusyIds !== undefined
                  ? { skippedBusyIds: spatialRes.skippedBusyIds }
                  : {}),
                ...(pinUpdatesObj !== undefined ? { pinnedUpdates: pinUpdatesObj } : {}),
                ...(spatialRes.resolvedOverlaps !== undefined
                  ? { resolvedOverlaps: spatialRes.resolvedOverlaps }
                  : {}),
                ...(spatialRes.summary !== undefined ? { summary: spatialRes.summary } : {}),
              }),
              isError: false,
              madeProgress,
            };
          };

          const executeMutatingToolCall = (
            call: ToolCallRequest,
            parsedArgs: Readonly<Record<string, unknown>>,
          ): {
            readonly message: ContextMessage;
            readonly createdNodes: number;
            readonly updatedNodes: number;
            readonly madeProgress: boolean;
          } => {
            if (
              call.name === "move_subtree" ||
              call.name === "set_branch_side" ||
              call.name === "arrange_nodes" ||
              call.name === "organize_layout"
            ) {
              const res = executeSpatialToolCall(call.name, parsedArgs);
              return {
                message: {
                  role: "tool",
                  toolCallId: call.id,
                  toolName: call.name,
                  content: res.content,
                  ...(res.isError ? { isError: true } : {}),
                },
                createdNodes: 0,
                updatedNodes: 0,
                madeProgress: res.madeProgress,
              };
            }

            const converted = convertGraphToolArgsToOp(call.name, parsedArgs);
            if (!converted.ok) {
              return {
                message: {
                  role: "tool",
                  toolCallId: call.id,
                  toolName: call.name,
                  content: JSON.stringify({ ok: false, error: converted.error }),
                  isError: true,
                },
                createdNodes: 0,
                updatedNodes: 0,
                madeProgress: false,
              };
            }

            const stepRes = applyParsedOp(converted.op);
            if (!stepRes) {
              return {
                message: {
                  role: "tool",
                  toolCallId: call.id,
                  toolName: call.name,
                  content: JSON.stringify({ ok: false, error: "Turn discarded" }),
                  isError: true,
                },
                createdNodes: 0,
                updatedNodes: 0,
                madeProgress: false,
              };
            }
            if (!stepRes.applied) {
              return {
                message: {
                  role: "tool",
                  toolCallId: call.id,
                  toolName: call.name,
                  content: JSON.stringify({
                    ok: false,
                    skippedReason: stepRes.skipped?.reason ?? "invalid_op",
                    ...(stepRes.skipped?.targetId ? { targetId: stepRes.skipped.targetId } : {}),
                    ...(stepRes.skipped?.detail ? { detail: stepRes.skipped.detail } : {}),
                  }),
                  isError: true,
                },
                createdNodes: 0,
                updatedNodes: 0,
                madeProgress: false,
              };
            }

            const madeProgress =
              stepRes.createdNodeIds.length > 0 ||
              stepRes.updatedNodeIds.length > 0 ||
              stepRes.deletedNodeIds.length > 0 ||
              stepRes.createdEdgeIds.length > 0 ||
              stepRes.deletedEdgeIds.length > 0;
            return {
              message: {
                role: "tool",
                toolCallId: call.id,
                toolName: call.name,
                content: JSON.stringify({
                  ok: true,
                  op: converted.op.op,
                  createdNodeIds: stepRes.createdNodeIds,
                  updatedNodeIds: stepRes.updatedNodeIds,
                  deletedNodeIds: stepRes.deletedNodeIds,
                  createdEdgeIds: stepRes.createdEdgeIds,
                  deletedEdgeIds: stepRes.deletedEdgeIds,
                  ...(converted.op.op === "create_node" && converted.op.tempId
                    ? { tempId: converted.op.tempId }
                    : {}),
                }),
              },
              createdNodes: stepRes.createdNodeIds.length,
              updatedNodes: stepRes.updatedNodeIds.length,
              madeProgress,
            };
          };

          interface ReadOnlyToolOutcome {
            readonly message: ContextMessage;
            readonly madeProgress: boolean;
            readonly searchCount: number;
            readonly fetchedSources: number;
            readonly queries: readonly string[];
            readonly domains: readonly ExploreProgressSourceDomain[];
            readonly researchDegradedDetail?: string;
          }

          const executeReadOnlyToolCall = async (
            call: ToolCallRequest,
            parsedArgs: Readonly<Record<string, unknown>>,
            roundSignal: AbortSignal,
            inCriticPass: boolean,
          ): Promise<ReadOnlyToolOutcome> => {
            try {
              syncCurrentStateFromLiveGraph();
              ensureTurnAliasesForNodes(currentState.nodes);
              const tempIdMap = executor.getTempIdMap();
              const mergedAliasToReal: Record<string, string> = {
                ...turnAliasToRealId,
                ...tempIdMap,
              };
              const activeNodeById = new Map<string, CanvasNode>();
              for (const n of currentState.nodes) {
                if (n.deletedAt === null) {
                  activeNodeById.set(n.id, n);
                }
              }

              if (call.name === "read_nodes") {
                const nodeIds = Array.isArray(parsedArgs.nodeIds)
                  ? parsedArgs.nodeIds.filter((x): x is string => typeof x === "string")
                  : [];
                const result = executeReadNodesTool({
                  nodes: currentState.nodes,
                  edges: currentState.edges,
                  nodeIds,
                  aliasToRealId: mergedAliasToReal,
                  realIdToAlias: turnRealIdToAlias,
                  ...(typeof parsedArgs.includeContent === "boolean"
                    ? { includeContent: parsedArgs.includeContent }
                    : {}),
                  ...(typeof parsedArgs.maxCharsPerNode === "number"
                    ? { maxCharsPerNode: parsedArgs.maxCharsPerNode }
                    : {}),
                });
                return {
                  message: {
                    role: "tool",
                    toolCallId: call.id,
                    toolName: call.name,
                    content: JSON.stringify(result),
                  },
                  madeProgress: result.nodes.length > 0,
                  searchCount: 0,
                  fetchedSources: 0,
                  queries: [],
                  domains: [],
                };
              }

              if (call.name === "search_workspace") {
                const query = typeof parsedArgs.query === "string" ? parsedArgs.query : "";
                const kinds = Array.isArray(parsedArgs.kinds)
                  ? parsedArgs.kinds.filter(
                      (k): k is UserVisibleNodeKind =>
                        k === "note" || k === "table" || k === "timeline_task",
                    )
                  : undefined;
                const result = executeSearchWorkspaceTool({
                  nodes: currentState.nodes,
                  query,
                  ...(kinds && kinds.length > 0 ? { kinds } : {}),
                  ...(typeof parsedArgs.limit === "number" ? { limit: parsedArgs.limit } : {}),
                  realIdToAlias: turnRealIdToAlias,
                });
                return {
                  message: {
                    role: "tool",
                    toolCallId: call.id,
                    toolName: call.name,
                    content: JSON.stringify(result),
                  },
                  madeProgress: query.trim().length > 0,
                  searchCount: 0,
                  fetchedSources: 0,
                  queries: [],
                  domains: [],
                };
              }

              if (call.name === "inspect_branch") {
                const rootNodeId =
                  typeof parsedArgs.rootNodeId === "string" ? parsedArgs.rootNodeId : "";
                const collapsedIds = this.getCollapsedNodeIds?.(targetWorkspaceId);
                const result = executeInspectBranchTool({
                  nodes: currentState.nodes,
                  edges: currentState.edges,
                  rootNodeId,
                  ...(typeof parsedArgs.maxDepth === "number"
                    ? { maxDepth: parsedArgs.maxDepth }
                    : {}),
                  aliasToRealId: mergedAliasToReal,
                  realIdToAlias: turnRealIdToAlias,
                  pinnedNodeIds: getEffectiveLivePinnedSet(),
                  ...(collapsedIds !== undefined ? { collapsedNodeIds: collapsedIds } : {}),
                });
                return {
                  message: {
                    role: "tool",
                    toolCallId: call.id,
                    toolName: call.name,
                    content: JSON.stringify(result),
                  },
                  madeProgress: result.found,
                  searchCount: 0,
                  fetchedSources: 0,
                  queries: [],
                  domains: [],
                };
              }

              if (call.name === "inspect_spatial_layout") {
                const scope =
                  parsedArgs.scope === "workspace" ||
                  parsedArgs.scope === "viewport" ||
                  parsedArgs.scope === "group" ||
                  parsedArgs.scope === "subtree" ||
                  parsedArgs.scope === "nodes"
                    ? parsedArgs.scope
                    : undefined;
                const groupKey =
                  typeof parsedArgs.groupKey === "string" ? parsedArgs.groupKey : undefined;
                const rawTargetIds = Array.isArray(parsedArgs.targetIds)
                  ? parsedArgs.targetIds.filter((x): x is string => typeof x === "string")
                  : undefined;
                const resolvedTargetIds = rawTargetIds
                  ?.map((id) =>
                    resolveActiveNodeReference(id, turnAliasToRealId, tempIdMap, activeNodeById),
                  )
                  .filter((id): id is string => id !== null);
                const includeViewport =
                  typeof parsedArgs.includeViewport === "boolean"
                    ? parsedArgs.includeViewport
                    : undefined;
                const spatialSnap = buildSpatialSnapshotForCurrentState({
                  ...(scope !== undefined ? { scope } : {}),
                  ...(groupKey !== undefined ? { groupKey } : {}),
                  ...(resolvedTargetIds !== undefined ? { targetIds: resolvedTargetIds } : {}),
                  ...(includeViewport !== undefined ? { includeViewport } : {}),
                  realIdToAlias: turnRealIdToAlias,
                });
                const overview = formatSpatialLayoutOverview(spatialSnap);
                return {
                  message: {
                    role: "tool",
                    toolCallId: call.id,
                    toolName: call.name,
                    content: overview || '<spatial_layout nodes="0" />',
                  },
                  madeProgress: true,
                  searchCount: 0,
                  fetchedSources: 0,
                  queries: [],
                  domains: [],
                };
              }

              if (call.name === "web_search") {
                const query = typeof parsedArgs.query === "string" ? parsedArgs.query.trim() : "";
                const searchArgs: WebSearchArgs = {
                  query,
                  ...(typeof parsedArgs.maxResults === "number"
                    ? { maxResults: parsedArgs.maxResults }
                    : {}),
                  ...(parsedArgs.recency === "day" ||
                  parsedArgs.recency === "week" ||
                  parsedArgs.recency === "month" ||
                  parsedArgs.recency === "year" ||
                  parsedArgs.recency === "any"
                    ? { recency: parsedArgs.recency }
                    : {}),
                };
                const liveResearchContext =
                  this.researchRuntime?.getContext?.(targetWorkspaceId) ?? researchContextBase;
                const ctx: ResearchClientContext = {
                  ...(liveResearchContext ?? {}),
                  ...(this.fetchImpl ? { httpFetch: this.fetchImpl } : {}),
                  now: this.now,
                  signal: roundSignal,
                };
                const demoStrategy = isDemo ? resolveEffectiveSearchProvider(ctx) : null;
                const useDemoSearchFallback =
                  isDemo &&
                  demoStrategy !== null &&
                  demoStrategy.provider !== "off" &&
                  !(
                    typeof demoStrategy.apiKey === "string" && demoStrategy.apiKey.trim().length > 0
                  );
                const searchResp = useDemoSearchFallback
                  ? buildDemoWebSearchResponse(searchArgs, this.now())
                  : this.researchRuntime?.webSearch
                    ? await this.researchRuntime.webSearch(searchArgs, ctx)
                    : await executeWebSearch(searchArgs, ctx);

                if (!searchResp.ok) {
                  const safeError =
                    typeof searchResp.error === "string"
                      ? escapePromptControlTags(redactPlaintextSecrets(searchResp.error))
                      : undefined;
                  const safeHint =
                    typeof searchResp.hint === "string"
                      ? escapePromptControlTags(redactPlaintextSecrets(searchResp.hint))
                      : undefined;
                  const detail = safeError ?? safeHint ?? "联网受限，已切换模型内置知识继续探索";
                  return {
                    message: {
                      role: "tool",
                      toolCallId: call.id,
                      toolName: call.name,
                      content: JSON.stringify({
                        ok: false,
                        ...(searchResp.code !== undefined ? { code: searchResp.code } : {}),
                        ...(safeError !== undefined ? { error: safeError } : {}),
                        ...(safeHint !== undefined ? { hint: safeHint } : {}),
                        degraded: true,
                      }),
                      isError: true,
                    },
                    madeProgress: false,
                    searchCount: 0,
                    fetchedSources: 0,
                    queries: query ? [query] : [],
                    domains: [],
                    researchDegradedDetail: detail,
                  };
                }

                const formatted = formatSearchResultsForPrompt(
                  searchArgs.query,
                  searchResp.results,
                );
                const domains = extractDomainsFromSearchResults(searchResp.results);
                return {
                  message: {
                    role: "tool",
                    toolCallId: call.id,
                    toolName: call.name,
                    content: formatted,
                  },
                  madeProgress:
                    searchResp.results.length > 0 || searchResp.useProviderNativeWebSearch === true,
                  searchCount: 1,
                  fetchedSources: 0,
                  queries: query ? [query] : [],
                  domains,
                };
              }

              if (call.name === "fetch_url") {
                const url = typeof parsedArgs.url === "string" ? parsedArgs.url.trim() : "";
                const fetchArgs: FetchUrlArgs = {
                  url,
                  ...(typeof parsedArgs.maxChars === "number"
                    ? { maxChars: parsedArgs.maxChars }
                    : {}),
                };
                const liveResearchContext =
                  this.researchRuntime?.getContext?.(targetWorkspaceId) ?? researchContextBase;
                const ctx: ResearchClientContext = {
                  ...(liveResearchContext ?? {}),
                  ...(this.fetchImpl ? { httpFetch: this.fetchImpl } : {}),
                  now: this.now,
                  signal: roundSignal,
                };
                const demoStrategy = isDemo ? resolveEffectiveSearchProvider(ctx) : null;
                const useDemoFetchFallback =
                  isDemo &&
                  demoStrategy !== null &&
                  demoStrategy.provider !== "off" &&
                  !(
                    typeof demoStrategy.apiKey === "string" && demoStrategy.apiKey.trim().length > 0
                  );
                const fetchResp = useDemoFetchFallback
                  ? buildDemoFetchUrlResponse(fetchArgs, this.now())
                  : this.researchRuntime?.fetchUrl
                    ? await this.researchRuntime.fetchUrl(fetchArgs, ctx)
                    : await executeFetchUrl(fetchArgs, ctx);

                if (!fetchResp.ok) {
                  const safeError =
                    typeof fetchResp.error === "string"
                      ? escapePromptControlTags(redactPlaintextSecrets(fetchResp.error))
                      : undefined;
                  const safeHint =
                    typeof fetchResp.hint === "string"
                      ? escapePromptControlTags(redactPlaintextSecrets(fetchResp.hint))
                      : undefined;
                  const detail =
                    safeError ?? safeHint ?? "部分网页读取受限，已基于已有资料继续探索";
                  const formattedError = formatFetchResultForPrompt({
                    ...fetchResp,
                    ...(safeError !== undefined ? { error: safeError } : {}),
                    ...(safeHint !== undefined ? { hint: safeHint } : {}),
                  });
                  return {
                    message: {
                      role: "tool",
                      toolCallId: call.id,
                      toolName: call.name,
                      content: formattedError,
                      isError: true,
                    },
                    madeProgress: false,
                    searchCount: 0,
                    fetchedSources: 0,
                    queries: [],
                    domains: [],
                    researchDegradedDetail: detail,
                  };
                }

                const formatted = formatFetchResultForPrompt(fetchResp);
                const candidateUrl = fetchResp.finalUrl || fetchResp.url;
                const urlCheck = validatePublicResearchUrl(candidateUrl);
                const domainEntry: ExploreProgressSourceDomain[] = [];
                if (urlCheck.ok) {
                  const domain = (fetchResp.siteName.trim() || urlCheck.hostname).replace(
                    /^www\./i,
                    "",
                  );
                  if (domain.length > 0) {
                    domainEntry.push({
                      domain,
                      url: urlCheck.url,
                      ...(fetchResp.title.trim().length > 0
                        ? { title: fetchResp.title.trim() }
                        : {}),
                    });
                  }
                }
                return {
                  message: {
                    role: "tool",
                    toolCallId: call.id,
                    toolName: call.name,
                    content: formatted,
                  },
                  madeProgress: true,
                  searchCount: 0,
                  fetchedSources: 1,
                  queries: [],
                  domains: domainEntry,
                };
              }

              return {
                message: {
                  role: "tool",
                  toolCallId: call.id,
                  toolName: call.name,
                  content: JSON.stringify({
                    ok: false,
                    error: `Unknown read-only tool: ${call.name}`,
                  }),
                  isError: true,
                },
                madeProgress: false,
                searchCount: 0,
                fetchedSources: 0,
                queries: [],
                domains: [],
              };
            } catch (err) {
              if (
                controller.signal.aborted ||
                active.discarded ||
                (inCriticPass && active.criticSkipped)
              ) {
                return {
                  message: {
                    role: "tool",
                    toolCallId: call.id,
                    toolName: call.name,
                    content: JSON.stringify({
                      ok: false,
                      aborted: true,
                      error: "Read-only tool execution aborted",
                    }),
                    isError: true,
                  },
                  madeProgress: false,
                  searchCount: 0,
                  fetchedSources: 0,
                  queries: [],
                  domains: [],
                };
              }
              const rawMsg = err instanceof Error ? err.message : String(err);
              const safeMsg =
                clampUtf16Safe(escapePromptControlTags(redactPlaintextSecrets(rawMsg)), 300) ||
                "Read-only tool execution failed";
              const query =
                call.name === "web_search" && typeof parsedArgs.query === "string"
                  ? parsedArgs.query.trim()
                  : "";
              return {
                message: {
                  role: "tool",
                  toolCallId: call.id,
                  toolName: call.name,
                  content: JSON.stringify({
                    ok: false,
                    error: safeMsg,
                    degraded: true,
                  }),
                  isError: true,
                },
                madeProgress: false,
                searchCount: 0,
                fetchedSources: 0,
                queries: query ? [query] : [],
                domains: [],
                researchDegradedDetail: safeMsg,
              };
            }
          };

          const waitForUserClarification = (
            toolCallId: string,
            questions: readonly ExploreClarifyQuestion[],
            summary?: string,
          ): Promise<PendingClarificationResolution> => {
            if (controller.signal.aborted || active.discarded) {
              return Promise.resolve({ cancelled: true });
            }
            return new Promise<PendingClarificationResolution>((resolve) => {
              let settled = false;
              const finish = (resolution: PendingClarificationResolution): void => {
                if (settled) {
                  return;
                }
                settled = true;
                controller.signal.removeEventListener("abort", onAbort);
                const cur = this.pendingClarifications.get(targetWorkspaceId);
                if (cur?.info.turnId === turnId) {
                  this.pendingClarifications.delete(targetWorkspaceId);
                }
                resolve(resolution);
              };
              const onAbort = (): void => {
                finish({ cancelled: true });
              };
              controller.signal.addEventListener("abort", onAbort, { once: true });

              const info: PendingClarificationInfo = {
                workspaceId: targetWorkspaceId,
                turnId,
                toolCallId,
                ...(summary !== undefined ? { summary } : {}),
                questions,
              };
              this.pendingClarifications.set(targetWorkspaceId, {
                info,
                resolve: finish,
              });
              emitIfNotDiscarded({
                type: "clarify_requested",
                workspaceId: targetWorkspaceId,
                turnId,
                toolCallId,
                ...(summary !== undefined ? { summary } : {}),
                questions,
              });
            });
          };

          const targetAttemptCounts = new Map<string, number>();
          const busySkippedTargetIds = new Set<string>();
          // P0-1: Track substantively enriched previously-empty nodes & cumulative net node growth
          // across steps for strict monotonic progress checks on unbounded continuation.
          const enrichedNodeIds = new Set<string>();
          let cumulativeNetNodeGrowth = 0;
          let highWaterNetNodeGrowth = 0;
          let consecutiveZeroProgressSteps = 0;
          let driftRepairCountOnBatch = 0;
          let truncationRetryCountOnBatch = 0;
          let nextBatchTargetIds: string[] = [...(planSteps[0]?.targetNodeIds ?? [])];
          let stepObservation: string | null = null;

          const formatDynamicStepGoal = (
            batchTitles: readonly string[],
            stepNum: number,
            fallbackGoal?: string,
          ): string => {
            if (batchTitles.length > 0) {
              const rangeLabel = formatTargetRangeLabel(batchTitles);
              const verb = intent === "enrich_content" ? "补正文" : "展开";
              const raw =
                rangeLabel.length > 0 ? `${verb} ${rangeLabel}` : `${verb}第 ${stepNum} 批`;
              return raw.length <= 24 ? raw : `${clampUtf16Safe(raw, 23).trimEnd()}…`;
            }
            const fallback =
              fallbackGoal && fallbackGoal.trim().length > 0
                ? fallbackGoal.trim()
                : trimmedDisplayContent.length > 0
                  ? trimmedDisplayContent
                  : "处理当前指令";
            return fallback.length <= 24 ? fallback : `${clampUtf16Safe(fallback, 23).trimEnd()}…`;
          };

          // Try Native Tool Calling Loop first unless cached as `"ndjson"` for this capability key.
          // If an adapter returns `TOOLS_UNSUPPORTED` before any mutation, caches `"ndjson"` and
          // seamlessly retries once via the existing NDJSON channel with zero user error!
          // If a fast-mode adapter ignores `tools` and emits pure NDJSON text (zero `tool_call_*` chunks),
          // Round 1 seamlessly hands off to the existing multi-step NDJSON harness with 0 regression!
          let shouldRunNdjsonLoop = this.readToolCallingSupport(capabilityKey) === "ndjson";
          if (shouldRunNdjsonLoop) {
            active.ndjsonMode = true;
          }
          let step1StartedEmitted = false;
          let preCompletedNdjsonStep1: {
            readonly stepParserSnap: ReturnType<
              ReturnType<typeof createBrainstormStreamParser>["getSnapshot"]
            >;
            readonly stepFinishReason: "stop" | "length" | "aborted";
            readonly stepStatus: "completed" | "aborted" | "error";
            readonly stepStreamStarted: boolean;
            readonly stepPlanEntry: PlannedBrainstormStep;
            readonly currentBatchTargetIds: string[];
            readonly preStepHubNodeIds: Set<string>;
          } | null = null;

          if (!shouldRunNdjsonLoop) {
            syncCurrentStateFromLiveGraph();
            refreshLiveBusyIds();

            const preStepChildCountByParent = computeDirectChildCountByNodeId(
              currentState.nodes,
              currentState.edges,
            );
            const preStepHubNodeIds = new Set<string>();
            for (const node of currentState.nodes) {
              if (
                node.deletedAt === null &&
                (node.isRoot || (preStepChildCountByParent.get(node.id) ?? 0) > 0)
              ) {
                preStepHubNodeIds.add(node.id);
              }
            }
            const activeNodeByIdBeforeStep = new Map(
              currentState.nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
            );
            const currentBatchTargetIds = nextBatchTargetIds.filter((id) =>
              activeNodeByIdBeforeStep.has(id),
            );
            const firstSnapshot = serializeWorkspaceGraphForAi(
              currentState.nodes,
              currentState.edges,
              {
                referencedNodeIds,
                ...(currentBatchTargetIds.length > 0
                  ? { focusTargetNodeIds: currentBatchTargetIds }
                  : {}),
                selectedNodeId: input.selectedNodeId ?? null,
              },
            );
            seedTurnAliasesFromSnapshot(firstSnapshot.aliasToRealId);
            executor.updateAliasMap(turnAliasToRealId, { resetTempIds: false });

            const currentBatchTitles = currentBatchTargetIds.map(
              (id) =>
                activeNodeByIdBeforeStep.get(id)?.title ??
                plannedTargetTitleById.get(id) ??
                firstSnapshot.realIdToAlias[id] ??
                id,
            );
            const firstPlanEntry: PlannedBrainstormStep = {
              step: 1,
              id: "step-1",
              goal: formatDynamicStepGoal(currentBatchTitles, 1, planSteps[0]?.goal),
              targetNodeIds: currentBatchTargetIds,
              targetTitles: currentBatchTitles,
              status: "running",
            };
            planSteps[0] = firstPlanEntry;
            emitIfNotDiscarded({
              type: "turn_plan_updated",
              workspaceId: targetWorkspaceId,
              turnId,
              stepsPlanned: planSteps.length,
              steps: planSteps.map((s) => ({ ...s })),
            });
            emitIfNotDiscarded({
              type: "step_started",
              workspaceId: targetWorkspaceId,
              turnId,
              step: 1,
              totalSteps: planSteps.length,
              goal: firstPlanEntry.goal,
              targetNodeIds: currentBatchTargetIds,
            });
            step1StartedEmitted = true;

            let initialStepObservation: string | null = null;
            if (
              mode === "fast" &&
              currentBatchTargetIds.length > 0 &&
              (planSteps.length > 1 || (input.targetNodeIds?.length ?? 0) > 0)
            ) {
              const nextBatchTargets: StepObservationTarget[] = currentBatchTargetIds.map((id) => ({
                nodeId: id,
                alias: firstSnapshot.realIdToAlias[id] ?? id,
                title:
                  activeNodeByIdBeforeStep.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
              }));
              const remainingAfterFirst: StepObservationTarget[] = plannedTargetIds
                .filter(
                  (id) => !currentBatchTargetIds.includes(id) && activeNodeByIdBeforeStep.has(id),
                )
                .map((id) => ({
                  nodeId: id,
                  alias: firstSnapshot.realIdToAlias[id] ?? id,
                  title:
                    activeNodeByIdBeforeStep.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
                }));
              initialStepObservation = buildStepObservation({
                step: 0,
                totalPlannedSteps: planSteps.length,
                finishReason: "stop",
                outcome: {
                  createdNodes: 0,
                  updatedNodes: 0,
                  createdEdges: 0,
                  deletedNodes: 0,
                  skippedOps: 0,
                  finishReason: "stop",
                },
                remainingTargets: remainingAfterFirst,
                nextBatchTargets,
                intent,
              });
            }

            const staticSystemPrompt =
              mode === "explore"
                ? buildExploreSystemPrompt({ mode: "explore", webSearchEnabled })
                : buildToolCallingSystemPrompt({ mode: "fast", webSearchEnabled });

            const conversationMessages: ContextMessage[] = buildBrainstormPromptMessages({
              history,
              canvasStatePrompt: firstSnapshot.promptText,
              userMessage: trimmedUserMessage,
              systemPrompt: staticSystemPrompt,
              ...(initialStepObservation !== null
                ? { stepObservation: initialStepObservation }
                : {}),
            });

            // Attach compact spatial summary (explore mode or spatial intent) & user attached sources
            // strictly to the trailing user message so the system prompt prefix stays 100% cache-stable!
            const trailingUserMsg = conversationMessages[conversationMessages.length - 1];
            if (trailingUserMsg && trailingUserMsg.role === "user") {
              const extraSections: string[] = [];
              const hasActiveNodes = currentState.nodes.some((n) => n.deletedAt === null);
              if (
                hasActiveNodes &&
                (mode === "explore" || isSpatialIntentPrompt(trimmedUserMessage))
              ) {
                const spatialSnap = buildSpatialSnapshotForCurrentState({
                  realIdToAlias: firstSnapshot.realIdToAlias,
                });
                const compactSpatial = formatSpatialSummaryForPrompt(spatialSnap);
                if (compactSpatial.length > 0) {
                  extraSections.push(compactSpatial);
                }
              }
              if (input.attachedSources && input.attachedSources.length > 0) {
                const formattedSources = formatAttachedSourcesForPrompt(input.attachedSources);
                if (formattedSources.length > 0) {
                  extraSections.push(formattedSources);
                }
              }
              if (extraSections.length > 0) {
                trailingUserMsg.content = `${trailingUserMsg.content}\n\n${extraSections.join("\n\n")}`;
              }
            }

            const tools = getToolsForMode(mode, { webSearchEnabled });
            let toolRound = 0;
            let criticToolRoundsUsed = 0;
            let nativeToolSessionActive = false;

            while (true) {
              toolRound += 1;
              if (controller.signal.aborted || active.discarded) {
                terminalStatus = "aborted";
                finishReason = "aborted";
                finalStopReason = "aborted";
                if (mode === "explore") {
                  active.exploreState = transitionExploreMachine(
                    active.exploreState,
                    { type: "abort" },
                    this.exploreFuseConfig,
                  );
                  emitExploreProgress();
                }
                break;
              }

              const inCriticPass = active.exploreState.phase === "critic_self_check";
              let roundSignal: AbortSignal = controller.signal;
              let cleanupCriticSignal: (() => void) | undefined;
              if (inCriticPass) {
                const criticAc = new AbortController();
                active.criticAbortController = criticAc;
                const onMainAbort = () => criticAc.abort();
                if (controller.signal.aborted || active.criticSkipped) {
                  criticAc.abort();
                } else {
                  controller.signal.addEventListener("abort", onMainAbort, { once: true });
                  cleanupCriticSignal = () => {
                    controller.signal.removeEventListener("abort", onMainAbort);
                  };
                }
                roundSignal = criticAc.signal;
              } else {
                active.criticAbortController = null;
              }

              // P1-3: Keep criticAbortController & its signal cleanup active across the ENTIRE round
              // (both streaming AND concurrent pendingReadOnlyCalls) so skipExploreCritic cancels in-flight research!
              try {
                const roundRequest: StreamRequest = {
                  requestId: toolRound === 1 ? turnId : `${turnId}-t${toolRound}`,
                  nodeId: assistantMessageId,
                  profileId: profile.id,
                  model,
                  messages: conversationMessages.map((m) => ({ ...m })),
                  tools,
                  toolChoice: "auto",
                  ...(enableProviderWebSearch ? { enableProviderWebSearch: true } : {}),
                  ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
                  ...(resolvedMaxTokens !== undefined ? { maxTokens: resolvedMaxTokens } : {}),
                  enablePromptCache: this.getEnablePromptCache?.() ?? true,
                  signal: roundSignal,
                };

                const roundNdjsonParser =
                  toolRound === 1 && !nativeToolSessionActive
                    ? createBrainstormStreamParser()
                    : null;
                let roundStreamStarted = false;
                let roundStatus: "completed" | "aborted" | "error" = "completed";
                let roundFinishReason: "stop" | "length" | "aborted" | "tool_calls" | undefined;
                let roundErrorCode: StreamErrorCode | undefined;
                let roundErrorMessage: string | undefined;
                let roundAssistantText = "";
                let sawToolCallThisRound = false;

                const roundToolCalls: ToolCallRequest[] = [];
                const toolResultsByCallId = new Map<string, ContextMessage>();
                const pendingReadOnlyCalls: Array<{
                  readonly call: ToolCallRequest;
                  readonly parsedArgs: Readonly<Record<string, unknown>>;
                }> = [];
                const pendingAskUserCalls: Array<{
                  readonly call: ToolCallRequest;
                  readonly parsedArgs: Readonly<Record<string, unknown>>;
                }> = [];

                let roundCreatedNodes = 0;
                let roundUpdatedNodes = 0;
                let roundMutatingProgress = false;
                let roundHadMutatingToolCall = false;

                // Live preview state strictly for create_node / update_node tool calls
                interface StreamingPreviewSlot {
                  readonly id: string;
                  readonly name: "create_node" | "update_node";
                  argsBuffer: string;
                  lastTitle: string;
                  lastParentId: string | null | undefined;
                  lastTempId: string | undefined;
                  lastNodeId: string | undefined;
                  emittedPreview: boolean;
                  previewFrozen: boolean;
                }
                const streamingCallState = new Map<number, StreamingPreviewSlot>();
                const emitClearPreview = (slot: StreamingPreviewSlot): void => {
                  if (!slot.emittedPreview) {
                    return;
                  }
                  emitIfNotDiscarded({
                    type: "tool_node_preview",
                    workspaceId: targetWorkspaceId,
                    turnId,
                    toolCallId: slot.id,
                    toolName: slot.name,
                    title: slot.lastTitle,
                    ...(slot.lastParentId !== undefined && slot.lastParentId !== null
                      ? { parentId: slot.lastParentId }
                      : {}),
                    ...(slot.lastTempId !== undefined ? { tempId: slot.lastTempId } : {}),
                    ...(slot.lastNodeId !== undefined ? { nodeId: slot.lastNodeId } : {}),
                    cleared: true,
                  });
                };

                try {
                  for await (const chunk of adapter.stream(roundRequest, runtime)) {
                    if (controller.signal.aborted || active.discarded) {
                      roundStatus = "aborted";
                      roundFinishReason = "aborted";
                      break;
                    }
                    if (inCriticPass && active.criticSkipped) {
                      roundStatus = "completed";
                      roundFinishReason = "stop";
                      break;
                    }

                    if (
                      chunk.type === "start" ||
                      chunk.type === "delta" ||
                      chunk.type === "thinking" ||
                      chunk.type === "tool_call_start" ||
                      chunk.type === "tool_call_delta" ||
                      chunk.type === "tool_call_done" ||
                      chunk.type === "usage" ||
                      chunk.type === "done"
                    ) {
                      roundStreamStarted = true;
                    }

                    if (chunk.type === "tool_call_start") {
                      sawToolCallThisRound = true;
                      nativeToolSessionActive = true;
                      this.setToolCallingSupport(capabilityKey, "tools");
                      if (chunk.name === "create_node" || chunk.name === "update_node") {
                        streamingCallState.set(chunk.index, {
                          id: chunk.id,
                          name: chunk.name,
                          argsBuffer: "",
                          lastTitle: "",
                          lastParentId: undefined,
                          lastTempId: undefined,
                          lastNodeId: undefined,
                          emittedPreview: false,
                          previewFrozen: false,
                        });
                      }
                    } else if (chunk.type === "tool_call_delta") {
                      sawToolCallThisRound = true;
                      nativeToolSessionActive = true;
                      const slot = streamingCallState.get(chunk.index);
                      if (slot && !slot.previewFrozen) {
                        slot.argsBuffer += chunk.argumentsDelta;
                        const partialTitle = extractPartialStringField(slot.argsBuffer, "title");
                        const partialParentId =
                          slot.name === "create_node"
                            ? extractPartialStringField(slot.argsBuffer, "parentId")
                            : undefined;
                        const trimmedTitle = partialTitle?.trim() ?? "";
                        const rawPartialNodeId =
                          slot.name === "update_node"
                            ? (extractPartialStringField(slot.argsBuffer, "nodeId") ?? undefined)
                            : undefined;
                        let resolvedPartialNodeId: string | undefined;
                        if (rawPartialNodeId !== undefined) {
                          const activeNodeById = new Map(
                            currentState.nodes
                              .filter((n) => n.deletedAt === null)
                              .map((n) => [n.id, n] as const),
                          );
                          resolvedPartialNodeId =
                            resolveActiveNodeReference(
                              rawPartialNodeId,
                              turnAliasToRealId,
                              executor.getTempIdMap(),
                              activeNodeById,
                            ) ?? undefined;
                        }
                        if (
                          (trimmedTitle.length > 0 ||
                            (slot.name === "update_node" && resolvedPartialNodeId !== undefined)) &&
                          (trimmedTitle !== slot.lastTitle ||
                            partialParentId !== slot.lastParentId ||
                            resolvedPartialNodeId !== slot.lastNodeId)
                        ) {
                          slot.lastTitle = trimmedTitle;
                          slot.lastParentId = partialParentId;
                          const partialTempId =
                            slot.name === "create_node"
                              ? (extractPartialStringField(slot.argsBuffer, "tempId") ?? undefined)
                              : undefined;
                          slot.lastTempId = partialTempId;
                          slot.lastNodeId = resolvedPartialNodeId;
                          slot.emittedPreview = true;
                          emitIfNotDiscarded({
                            type: "tool_node_preview",
                            workspaceId: targetWorkspaceId,
                            turnId,
                            toolCallId: slot.id,
                            toolName: slot.name,
                            title: trimmedTitle,
                            ...(partialParentId !== undefined && partialParentId !== null
                              ? { parentId: partialParentId }
                              : {}),
                            ...(partialTempId !== undefined ? { tempId: partialTempId } : {}),
                            ...(resolvedPartialNodeId !== undefined
                              ? { nodeId: resolvedPartialNodeId }
                              : {}),
                          });
                        }
                        const reachedHeavyBodyField =
                          slot.emittedPreview &&
                          (slot.argsBuffer.includes('"content"') ||
                            slot.argsBuffer.includes('"table"') ||
                            slot.argsBuffer.includes('"sources"') ||
                            slot.argsBuffer.includes('"timelineItems"'));
                        if (reachedHeavyBodyField || slot.argsBuffer.length > 8_192) {
                          slot.previewFrozen = true;
                          slot.argsBuffer = "";
                        }
                      }
                    } else if (chunk.type === "tool_call_done") {
                      sawToolCallThisRound = true;
                      nativeToolSessionActive = true;
                      this.setToolCallingSupport(capabilityKey, "tools");
                      const call = chunk.call;
                      roundToolCalls.push(call);
                      const previewSlot = streamingCallState.get(chunk.index);
                      streamingCallState.delete(chunk.index);

                      const parsed =
                        call.arguments !== undefined
                          ? { ok: true as const, value: call.arguments }
                          : safeParseToolArguments(call.argumentsJson);

                      if (!parsed.ok) {
                        if (previewSlot) {
                          emitClearPreview(previewSlot);
                        }
                        toolResultsByCallId.set(call.id, {
                          role: "tool",
                          toolCallId: call.id,
                          toolName: call.name,
                          content: JSON.stringify({
                            ok: false,
                            error: `Invalid tool arguments: ${parsed.error}`,
                          }),
                          isError: true,
                        });
                      } else if (isMutatingAgentTool(call.name)) {
                        roundHadMutatingToolCall = true;
                        // LIVE EMERGENCE: Execute & commit mutating tool call IMMEDIATELY inside stream!
                        const mutOutcome = executeMutatingToolCall(call, parsed.value);
                        if (mutOutcome.message.isError && previewSlot) {
                          emitClearPreview(previewSlot);
                        }
                        toolResultsByCallId.set(call.id, mutOutcome.message);
                        roundCreatedNodes += mutOutcome.createdNodes;
                        roundUpdatedNodes += mutOutcome.updatedNodes;
                        if (mutOutcome.madeProgress) {
                          roundMutatingProgress = true;
                        }
                      } else if (isReadOnlyAgentTool(call.name)) {
                        pendingReadOnlyCalls.push({ call, parsedArgs: parsed.value });
                      } else if (isInteractiveAgentTool(call.name)) {
                        pendingAskUserCalls.push({ call, parsedArgs: parsed.value });
                      } else {
                        if (previewSlot) {
                          emitClearPreview(previewSlot);
                        }
                        toolResultsByCallId.set(call.id, {
                          role: "tool",
                          toolCallId: call.id,
                          toolName: call.name,
                          content: JSON.stringify({
                            ok: false,
                            error: `Unsupported tool: ${call.name}`,
                          }),
                          isError: true,
                        });
                      }
                    } else if (chunk.type === "delta" && chunk.text.length > 0) {
                      roundAssistantText += chunk.text;
                      if (roundNdjsonParser && !sawToolCallThisRound) {
                        const parsed = roundNdjsonParser.push(chunk.text);
                        if (parsed.chatDelta.length > 0) {
                          emitIfNotDiscarded({
                            type: "chat_delta",
                            workspaceId: targetWorkspaceId,
                            turnId,
                            assistantMessageId,
                            delta: parsed.chatDelta,
                            chatText: parsed.chatText,
                          });
                        }
                        for (const op of parsed.newOps) {
                          if (controller.signal.aborted || active.discarded) {
                            roundStatus = "aborted";
                            roundFinishReason = "aborted";
                            break;
                          }
                          applyParsedOp(op);
                        }
                        if (roundStatus === "aborted") {
                          break;
                        }
                      } else {
                        emitIfNotDiscarded({
                          type: "chat_delta",
                          workspaceId: targetWorkspaceId,
                          turnId,
                          assistantMessageId,
                          delta: chunk.text,
                          chatText: roundAssistantText,
                        });
                      }
                    } else if (chunk.type === "error") {
                      roundErrorCode = chunk.code;
                      roundErrorMessage = redactPlaintextSecrets(chunk.message);
                      roundStatus = chunk.code === "ABORTED" ? "aborted" : "error";
                      roundFinishReason = roundStatus === "aborted" ? "aborted" : undefined;
                      break;
                    } else if (chunk.type === "done") {
                      roundFinishReason = controller.signal.aborted
                        ? "aborted"
                        : chunk.finishReason;
                      if (roundFinishReason === "aborted") {
                        roundStatus = "aborted";
                      }
                      break;
                    }
                  }
                } catch (err) {
                  if (inCriticPass && active.criticSkipped && !controller.signal.aborted) {
                    roundStatus = "completed";
                    roundFinishReason = "stop";
                  } else if (controller.signal.aborted || active.discarded) {
                    roundStatus = "aborted";
                    roundFinishReason = "aborted";
                  } else {
                    roundStatus = "error";
                    roundFinishReason = undefined;
                    roundErrorCode = "PROVIDER_ERROR";
                    roundErrorMessage = redactPlaintextSecrets(
                      err instanceof Error ? err.message : String(err),
                    );
                  }
                }

                // Clear any dangling live node previews that never completed (abort/error/skip/EOF)
                if (streamingCallState.size > 0) {
                  for (const leftoverSlot of streamingCallState.values()) {
                    emitClearPreview(leftoverSlot);
                  }
                  streamingCallState.clear();
                }

                // Silent auto-downgrade on TOOLS_UNSUPPORTED before any mutation:
                // cache capabilityKey -> "ndjson" and retry once cleanly on NDJSON channel!
                if (
                  roundStatus === "error" &&
                  roundErrorCode === "TOOLS_UNSUPPORTED" &&
                  !nativeToolSessionActive &&
                  appliedOps.length === 0 &&
                  !customSpatialLayoutAppliedInTurn
                ) {
                  this.setToolCallingSupport(capabilityKey, "ndjson");
                  active.ndjsonMode = true;
                  shouldRunNdjsonLoop = true;
                  break;
                }

                // If Critic pass was skipped mid-stream by user, converge cleanly with status = "completed"!
                if (
                  inCriticPass &&
                  active.criticSkipped &&
                  !controller.signal.aborted &&
                  !active.discarded
                ) {
                  active.exploreState = transitionExploreMachine(
                    active.exploreState,
                    { type: "converged" },
                    this.exploreFuseConfig,
                  );
                  emitExploreProgress();
                  finishReason = "stop";
                  terminalStatus = "completed";
                  break;
                }

                // Fast-mode backward compatibility: if Round 1 emitted zero native tool calls,
                // flush NDJSON parser and hand off directly to the existing multi-step NDJSON harness!
                if (
                  toolRound === 1 &&
                  !nativeToolSessionActive &&
                  !sawToolCallThisRound &&
                  mode === "fast"
                ) {
                  if (roundStatus === "completed" && !active.discarded && roundNdjsonParser) {
                    const finalParsed = roundNdjsonParser.finish();
                    if (finalParsed.chatDelta.length > 0) {
                      emitIfNotDiscarded({
                        type: "chat_delta",
                        workspaceId: targetWorkspaceId,
                        turnId,
                        assistantMessageId,
                        delta: finalParsed.chatDelta,
                        chatText: finalParsed.chatText,
                      });
                    }
                    for (const op of finalParsed.newOps) {
                      if (controller.signal.aborted || active.discarded) {
                        roundStatus = "aborted";
                        roundFinishReason = "aborted";
                        break;
                      }
                      applyParsedOp(op);
                    }
                  }
                  if (roundStatus === "error") {
                    errorCode = roundErrorCode;
                    errorMessage = roundErrorMessage;
                  }
                  const normalizedFinish: "stop" | "length" | "aborted" =
                    roundFinishReason === "length"
                      ? "length"
                      : roundFinishReason === "aborted"
                        ? "aborted"
                        : "stop";
                  preCompletedNdjsonStep1 = {
                    stepParserSnap: roundNdjsonParser
                      ? roundNdjsonParser.getSnapshot()
                      : createBrainstormStreamParser().getSnapshot(),
                    stepFinishReason: normalizedFinish,
                    stepStatus: roundStatus,
                    stepStreamStarted: roundStreamStarted,
                    stepPlanEntry: firstPlanEntry,
                    currentBatchTargetIds,
                    preStepHubNodeIds,
                  };
                  active.ndjsonMode = true;
                  shouldRunNdjsonLoop = true;
                  break;
                }

                // Handle error / abort in native tool session (or explore mode)
                if (roundStatus === "error") {
                  terminalStatus = "error";
                  finishReason = undefined;
                  finalStopReason = "error";
                  errorCode = roundErrorCode;
                  errorMessage = roundErrorMessage;
                  if (mode === "explore" && !isExploreTerminalPhase(active.exploreState.phase)) {
                    active.exploreState = transitionExploreMachine(
                      active.exploreState,
                      { type: "abort" },
                      this.exploreFuseConfig,
                    );
                    emitExploreProgress();
                  }
                  break;
                }
                if (roundStatus === "aborted" || controller.signal.aborted || active.discarded) {
                  terminalStatus = "aborted";
                  finishReason = "aborted";
                  finalStopReason = "aborted";
                  if (mode === "explore" && !isExploreTerminalPhase(active.exploreState.phase)) {
                    active.exploreState = transitionExploreMachine(
                      active.exploreState,
                      { type: "abort" },
                      this.exploreFuseConfig,
                    );
                    emitExploreProgress();
                  }
                  break;
                }

                // Flush NDJSON parser if an explore-mode model emitted NDJSON text without tool calls
                if (!sawToolCallThisRound && roundNdjsonParser && !active.discarded) {
                  const finalParsed = roundNdjsonParser.finish();
                  for (const op of finalParsed.newOps) {
                    if (controller.signal.aborted || active.discarded) {
                      break;
                    }
                    const res = applyParsedOp(op);
                    if (res?.applied) {
                      roundCreatedNodes += res.createdNodeIds.length;
                      roundUpdatedNodes += res.updatedNodeIds.length;
                      if (res.createdNodeIds.length > 0 || res.updatedNodeIds.length > 0) {
                        roundMutatingProgress = true;
                      }
                    }
                  }
                  const snapText = roundNdjsonParser.getSnapshot().chatText.trim();
                  if (snapText.length > 0) {
                    latestNonEmptyRawChatText = snapText;
                  }
                } else if (roundAssistantText.trim().length > 0) {
                  latestNonEmptyRawChatText = roundAssistantText.trim();
                }

                if (roundFinishReason === "length") {
                  anyTruncated = true;
                }

                // No tool calls in this round -> drain steering, check Critic, or converge!
                if (roundToolCalls.length === 0) {
                  if (roundCreatedNodes > 0 || roundUpdatedNodes > 0) {
                    active.exploreState = transitionExploreMachine(
                      active.exploreState,
                      {
                        type: "tool_round_completed",
                        createdNodes: roundCreatedNodes,
                        updatedNodes: roundUpdatedNodes,
                        madeProgress: roundMutatingProgress,
                      },
                      this.exploreFuseConfig,
                    );
                  }

                  // P1-4: Consume pending live steering messages on zero-tool wrap-up round!
                  if (!controller.signal.aborted && !active.discarded) {
                    const drainedOnWrapUp = drainExploreSteeringQueue(active.exploreState);
                    if (drainedOnWrapUp.formattedPromptBlock !== null) {
                      active.exploreState = drainedOnWrapUp.nextState;
                      if (roundAssistantText.trim().length > 0) {
                        conversationMessages.push({
                          role: "assistant",
                          content: roundAssistantText,
                        });
                      }
                      conversationMessages.push({
                        role: "user",
                        content: drainedOnWrapUp.formattedPromptBlock,
                      });
                      continue;
                    }
                  }

                  if (inCriticPass) {
                    active.exploreState = transitionExploreMachine(
                      active.exploreState,
                      { type: "critic_finished" },
                      this.exploreFuseConfig,
                    );
                    emitExploreProgress();
                    finishReason = roundFinishReason === "length" ? "length" : "stop";
                    break;
                  }

                  if (
                    mode === "explore" &&
                    !active.criticSkipped &&
                    shouldTriggerExploreCritic(active.exploreState, this.exploreFuseConfig)
                  ) {
                    active.exploreState = transitionExploreMachine(
                      active.exploreState,
                      { type: "execution_finished" },
                      this.exploreFuseConfig,
                    );
                    emitExploreProgress();
                    if (roundAssistantText.trim().length > 0) {
                      conversationMessages.push({
                        role: "assistant",
                        content: roundAssistantText,
                      });
                    }
                    conversationMessages.push({
                      role: "user",
                      content:
                        "[CRITIC_SELF_CHECK] 请进行 1 轮轻量自检：核对已确认的探索方向是否遗漏维度、检查重复节点、按需补充 1-2 条高价值跨分支 cross_link 连线，并在存在空间失衡或拥挤时微调排布（尊重 pinned 节点）。若已整洁完备，直接输出简短总结收敛。",
                    });
                    continue;
                  }

                  if (mode === "explore") {
                    active.exploreState = transitionExploreMachine(
                      active.exploreState,
                      { type: active.criticSkipped ? "converged" : "execution_finished" },
                      this.exploreFuseConfig,
                    );
                    emitExploreProgress();
                  }
                  finishReason = roundFinishReason === "length" ? "length" : "stop";
                  break;
                }

                // Execute all queued read-only tool calls concurrently with strict cap <= 4!
                let roundSearchCount = 0;
                let roundFetchedSources = 0;
                let roundReadOnlyProgress = false;
                const roundQueries: string[] = [];
                const roundDomains: ExploreProgressSourceDomain[] = [];
                let roundResearchDegradedDetail: string | undefined;

                if (pendingReadOnlyCalls.length > 0) {
                  const readOnlyOutcomes = await runWithConcurrencyLimit(
                    pendingReadOnlyCalls,
                    4,
                    (item) =>
                      executeReadOnlyToolCall(
                        item.call,
                        item.parsedArgs,
                        roundSignal,
                        inCriticPass,
                      ),
                  );
                  for (let i = 0; i < pendingReadOnlyCalls.length; i += 1) {
                    const item = pendingReadOnlyCalls[i];
                    const outcome = readOnlyOutcomes[i];
                    if (!item || !outcome) {
                      continue;
                    }
                    toolResultsByCallId.set(item.call.id, outcome.message);
                    roundSearchCount += outcome.searchCount;
                    roundFetchedSources += outcome.fetchedSources;
                    if (outcome.madeProgress) {
                      roundReadOnlyProgress = true;
                    }
                    for (const q of outcome.queries) {
                      roundQueries.push(q);
                    }
                    for (const d of outcome.domains) {
                      roundDomains.push(d);
                    }
                    if (outcome.researchDegradedDetail) {
                      roundResearchDegradedDetail = outcome.researchDegradedDetail;
                    }
                  }
                }

                if (controller.signal.aborted || active.discarded) {
                  terminalStatus = "aborted";
                  finishReason = "aborted";
                  finalStopReason = "aborted";
                  if (mode === "explore" && !isExploreTerminalPhase(active.exploreState.phase)) {
                    active.exploreState = transitionExploreMachine(
                      active.exploreState,
                      { type: "abort" },
                      this.exploreFuseConfig,
                    );
                    emitExploreProgress();
                  }
                  break;
                }

                // P1-3: If Critic was skipped while read-only calls were in-flight, converge immediately!
                if (inCriticPass && active.criticSkipped) {
                  active.exploreState = transitionExploreMachine(
                    active.exploreState,
                    { type: "converged" },
                    this.exploreFuseConfig,
                  );
                  emitExploreProgress();
                  finishReason = "stop";
                  terminalStatus = "completed";
                  break;
                }

                // P0-2: Handle `ask_user` interactive suspension (Explore mode only, strictly clarifying
                // phase, forbidden in Critic, at most once per run, only suspend when state machine
                // transitions to `waiting_user_answer`!)
                let clarificationJustCompleted = false;
                for (const askItem of pendingAskUserCalls) {
                  const parsedAsk = parseAskUserToolArgs(askItem.parsedArgs);
                  let suspendedAndAnswered = false;
                  let unavailableReason = "Clarification is unavailable in this mode or phase.";

                  if (parsedAsk === null) {
                    unavailableReason =
                      "Invalid ask_user arguments (requires 1-3 valid questions with options).";
                  } else if (mode !== "explore") {
                    unavailableReason = "ask_user is only available in explore mode.";
                  } else if (inCriticPass) {
                    unavailableReason = "ask_user is forbidden during the critic self-check phase.";
                  } else if (active.exploreState.clarificationTriggered) {
                    unavailableReason = "ask_user has already been used once in this explore run.";
                  } else if (active.exploreState.phase !== "clarifying") {
                    unavailableReason = `ask_user is only allowed during clarifying phase (current phase: ${active.exploreState.phase}).`;
                  } else {
                    const nextExploreState = transitionExploreMachine(
                      active.exploreState,
                      {
                        type: "ask_user_requested",
                        questions: parsedAsk.questions,
                        ...(parsedAsk.summary !== undefined ? { summary: parsedAsk.summary } : {}),
                      },
                      this.exploreFuseConfig,
                    );
                    if (nextExploreState.phase === "waiting_user_answer") {
                      active.exploreState = nextExploreState;
                      emitExploreProgress();
                      suspendedAndAnswered = true;

                      const resolution = await waitForUserClarification(
                        askItem.call.id,
                        nextExploreState.pendingClarifyQuestions,
                        parsedAsk.summary,
                      );
                      if (resolution.cancelled || controller.signal.aborted || active.discarded) {
                        terminalStatus = "aborted";
                        finishReason = "aborted";
                        finalStopReason = "aborted";
                        active.exploreState = transitionExploreMachine(
                          active.exploreState,
                          { type: "abort" },
                          this.exploreFuseConfig,
                        );
                        emitExploreProgress();
                        break;
                      }

                      active.exploreState = transitionExploreMachine(
                        active.exploreState,
                        {
                          type: "user_answer_submitted",
                          submission: resolution.submission,
                        },
                        this.exploreFuseConfig,
                      );
                      emitExploreProgress();
                      toolResultsByCallId.set(
                        askItem.call.id,
                        createExploreClarifyToolMessage(
                          askItem.call.id,
                          parsedAsk.questions,
                          resolution.submission,
                        ),
                      );
                      clarificationJustCompleted = true;
                    } else {
                      unavailableReason =
                        "Clarification state transition rejected by explore state machine.";
                    }
                  }

                  if (!suspendedAndAnswered) {
                    toolResultsByCallId.set(askItem.call.id, {
                      role: "tool",
                      toolCallId: askItem.call.id,
                      toolName: "ask_user",
                      content: JSON.stringify({
                        status: "unavailable",
                        reason: unavailableReason,
                        instruction:
                          "Clarification is already completed or unavailable in this mode. Proceed directly with researching and building the map.",
                      }),
                    });
                  }
                }

                if (terminalStatus === "aborted" || controller.signal.aborted || active.discarded) {
                  break;
                }

                // Preserve full ToolCallRequest (including Gemini thoughtSignature!) on assistant turn
                // and emit role: "tool" results in exact original toolCallId order.
                conversationMessages.push({
                  role: "assistant",
                  content: roundAssistantText,
                  toolCalls: roundToolCalls,
                });
                for (const call of roundToolCalls) {
                  const msg = toolResultsByCallId.get(call.id) ?? {
                    role: "tool" as const,
                    toolCallId: call.id,
                    toolName: call.name,
                    content: JSON.stringify({ ok: false, error: "Missing tool result" }),
                    isError: true,
                  };
                  conversationMessages.push(msg);
                }

                // Drain pending mid-run steering messages cleanly at the tool boundary!
                const drainedSteering = drainExploreSteeringQueue(active.exploreState);
                if (drainedSteering.formattedPromptBlock !== null) {
                  active.exploreState = drainedSteering.nextState;
                  conversationMessages.push({
                    role: "user",
                    content: drainedSteering.formattedPromptBlock,
                  });
                }

                // Record canonical tool signatures for duplicate-loop safety (skip interactive ask_user)
                for (const call of roundToolCalls) {
                  if (!isInteractiveAgentTool(call.name)) {
                    active.exploreState = recordExploreToolSignature(
                      active.exploreState,
                      call.name,
                      call.argumentsJson,
                      this.exploreFuseConfig,
                    );
                    if (active.exploreState.fuseTrippedReason !== null) {
                      break;
                    }
                  }
                }

                if (active.exploreState.fuseTrippedReason !== null) {
                  finalStopReason = "stalled";
                  if (mode === "explore") {
                    emitExploreProgress();
                  }
                  break;
                }

                const roundMadeProgress =
                  roundMutatingProgress || roundReadOnlyProgress || clarificationJustCompleted;
                if (!clarificationJustCompleted || roundMutatingProgress || roundReadOnlyProgress) {
                  active.exploreState = transitionExploreMachine(
                    active.exploreState,
                    {
                      type: "tool_round_completed",
                      createdNodes: roundCreatedNodes,
                      updatedNodes: roundUpdatedNodes,
                      searchCount: roundSearchCount,
                      fetchedSources: roundFetchedSources,
                      madeProgress: roundMadeProgress,
                      ...(roundQueries.length > 0 ? { queries: roundQueries } : {}),
                      ...(roundDomains.length > 0 ? { domains: roundDomains } : {}),
                      ...(roundResearchDegradedDetail !== undefined
                        ? { researchDegradedDetail: roundResearchDegradedDetail }
                        : {}),
                    },
                    this.exploreFuseConfig,
                  );
                  if (mode === "explore") {
                    emitExploreProgress();
                  }
                }

                if (active.exploreState.fuseTrippedReason !== null) {
                  finalStopReason = "stalled";
                  break;
                }

                // P2-1: Allow at most 1 read-only inspection round + 1 fix/summary round inside Critic (hard cap 2 rounds)
                if (inCriticPass) {
                  criticToolRoundsUsed += 1;
                  if (criticToolRoundsUsed >= 2 || roundHadMutatingToolCall) {
                    active.exploreState = transitionExploreMachine(
                      active.exploreState,
                      { type: "critic_finished" },
                      this.exploreFuseConfig,
                    );
                    emitExploreProgress();
                    finishReason = "stop";
                    break;
                  }
                }
              } finally {
                cleanupCriticSignal?.();
                active.criticAbortController = null;
              }
            }

            // P2-3: Emit step_completed & record completedStepSummaries for native tool runs
            if (!shouldRunNdjsonLoop) {
              const nativeFinishReason: "stop" | "length" | "aborted" =
                terminalStatus === "aborted" || terminalStatus === "error"
                  ? "aborted"
                  : finishReason === "length"
                    ? "length"
                    : "stop";
              const nativeStepSummary = buildStepSummaryRecord({
                step: 1,
                id: firstPlanEntry.id,
                goal: firstPlanEntry.goal,
                targetNodeIds: currentBatchTargetIds,
                outcome: {
                  createdNodes: activeStepCreatedNodes,
                  updatedNodes: activeStepUpdatedNodes,
                  createdEdges: activeStepCreatedEdges,
                  deletedNodes: activeStepDeletedNodes,
                  deletedEdges: activeStepDeletedEdges,
                  skippedOps: activeStepSkippedEntries.length,
                  finishReason: nativeFinishReason,
                },
                ...(terminalStatus === "aborted" ? { aborted: true } : {}),
                ...(terminalStatus === "error" ? { errorText: errorMessage ?? "执行出错" } : {}),
              });
              completedStepSummaries.push(nativeStepSummary);
              planSteps[0] = {
                ...firstPlanEntry,
                status:
                  nativeStepSummary.status ?? (terminalStatus === "completed" ? "done" : "partial"),
              };
              emitIfNotDiscarded({
                type: "step_completed",
                workspaceId: targetWorkspaceId,
                turnId,
                summary: nativeStepSummary,
              });
            }
          }

          // Multi-step Plan -> Act -> Observe -> Verify -> Converge NDJSON loop (UNLIMITED on healthy progress!)
          let stepIndex = 0;
          while (shouldRunNdjsonLoop) {
            stepIndex += 1;
            activeStepNumber = stepIndex;

            if (stepIndex === 1 && preCompletedNdjsonStep1 !== null) {
              const pre = preCompletedNdjsonStep1;
              preCompletedNdjsonStep1 = null;
              const currentBatchTargetIds = pre.currentBatchTargetIds;
              const stepPlanEntry = pre.stepPlanEntry;
              const preStepHubNodeIds = pre.preStepHubNodeIds;
              const stepParserSnap = pre.stepParserSnap;
              const stepStatus = pre.stepStatus;
              const stepStreamStarted = pre.stepStreamStarted;
              const stepFinishReason = pre.stepFinishReason;

              if (stepParserSnap.chatText.trim().length > 0) {
                latestNonEmptyRawChatText = stepParserSnap.chatText.trim();
              }
              const stepParserSkipped: GraphOpSkippedEntry[] = stepParserSnap.skippedOps.map(
                (diag) => ({
                  reason: diag.reason,
                  ...(diag.detail !== undefined
                    ? { detail: redactPlaintextSecrets(diag.detail) }
                    : {}),
                  ...(diag.rawLine.length > 0
                    ? { rawLine: clampStringToUtf8Bytes(redactPlaintextSecrets(diag.rawLine), 256) }
                    : {}),
                }),
              );
              for (const entry of stepParserSkipped) {
                activeStepSkippedEntries.push(entry);
                allParserSkippedEntries.push(entry);
              }

              if (stepStatus === "error") {
                terminalStatus = "error";
                finishReason = undefined;
                finalStopReason = "error";
                break;
              }
              if (stepStatus === "aborted") {
                terminalStatus = "aborted";
                finishReason = "aborted";
                finalStopReason = "aborted";
                if (stepStreamStarted) {
                  const abortStepSummary = buildStepSummaryRecord({
                    step: stepIndex,
                    id: stepPlanEntry.id,
                    goal: stepPlanEntry.goal,
                    targetNodeIds: currentBatchTargetIds,
                    outcome: {
                      createdNodes: activeStepCreatedNodes,
                      updatedNodes: activeStepUpdatedNodes,
                      createdEdges: activeStepCreatedEdges,
                      deletedNodes: activeStepDeletedNodes,
                      deletedEdges: activeStepDeletedEdges,
                      skippedOps: activeStepSkippedEntries.length,
                      finishReason: "aborted",
                    },
                    aborted: true,
                  });
                  completedStepSummaries.push(abortStepSummary);
                  planSteps[stepIndex - 1] = {
                    ...stepPlanEntry,
                    status: abortStepSummary.status ?? "partial",
                  };
                  emitIfNotDiscarded({
                    type: "step_completed",
                    workspaceId: targetWorkspaceId,
                    turnId,
                    summary: abortStepSummary,
                  });
                }
                break;
              }

              const resolvedStepFinishReason: "stop" | "length" | "aborted" = stepFinishReason;
              finishReason = resolvedStepFinishReason;
              if (resolvedStepFinishReason === "length") {
                anyTruncated = true;
              }

              syncCurrentStateFromLiveGraph();
              const postStepAliasSnap = serializeWorkspaceGraphForAi(
                currentState.nodes,
                currentState.edges,
                {
                  referencedNodeIds,
                  selectedNodeId: input.selectedNodeId ?? null,
                },
              );
              const expansionTargetNodeIds =
                intent !== "enrich_content"
                  ? Array.from(new Set([...currentBatchTargetIds, ...referencedNodeIds]))
                  : currentBatchTargetIds;
              const bulletHoardingNodes = analyzeBulletHoardingInStep({
                mutations: activeStepMutations,
                postStepNodes: currentState.nodes,
                postStepEdges: currentState.edges,
                preStepHubNodeIds,
                expansionTargetNodeIds,
                realIdToAlias: postStepAliasSnap.realIdToAlias,
              });

              const stepOutcome: HarnessStepOutcome = {
                createdNodes: activeStepCreatedNodes,
                updatedNodes: activeStepUpdatedNodes,
                createdEdges: activeStepCreatedEdges,
                deletedNodes: activeStepDeletedNodes,
                deletedEdges: activeStepDeletedEdges,
                skippedOps: activeStepSkippedEntries.length,
                finishReason: resolvedStepFinishReason,
                ...(bulletHoardingNodes.length > 0 ? { bulletHoardingNodes } : {}),
              };

              const driftResult = detectIntentDrift(intent, stepOutcome, {
                userPrompt: trimmedUserMessage,
              });
              if (driftResult.drifted) {
                anyIntentDriftDetected = true;
              }
              lastStepBulletHoardingUnresolved =
                driftResult.drifted && driftResult.kind === "bullet_hoarding";

              for (const skipped of activeStepSkippedEntries) {
                if (skipped.reason === "busy" && skipped.targetId) {
                  busySkippedTargetIds.add(skipped.targetId);
                }
              }
              for (const tid of currentBatchTargetIds) {
                if (liveBusyIds.has(tid)) {
                  busySkippedTargetIds.add(tid);
                }
                targetAttemptCounts.set(tid, (targetAttemptCounts.get(tid) ?? 0) + 1);
              }

              const busySkippedOnly =
                activeStepCreatedNodes === 0 &&
                activeStepUpdatedNodes === 0 &&
                activeStepCreatedEdges === 0 &&
                activeStepDeletedNodes === 0 &&
                activeStepDeletedEdges === 0 &&
                activeStepSkippedEntries.length > 0 &&
                activeStepSkippedEntries.every((s) => s.reason === "busy");

              const stepSummary = buildStepSummaryRecord({
                step: stepIndex,
                id: stepPlanEntry.id,
                goal: stepPlanEntry.goal,
                targetNodeIds: currentBatchTargetIds,
                outcome: stepOutcome,
                intentDrift: driftResult,
                busySkippedOnly,
              });
              completedStepSummaries.push(stepSummary);
              planSteps[stepIndex - 1] = {
                ...stepPlanEntry,
                status: stepSummary.status ?? "done",
              };
              emitIfNotDiscarded({
                type: "step_completed",
                workspaceId: targetWorkspaceId,
                turnId,
                summary: stepSummary,
              });

              syncCurrentStateFromLiveGraph();
              let newlyEnrichedNodeCount = 0;
              for (const node of currentState.nodes) {
                if (node.deletedAt !== null) {
                  continue;
                }
                if (
                  initialBodyCharsByNodeId.get(node.id) === 0 &&
                  !enrichedNodeIds.has(node.id) &&
                  node.content.trim().length > 0
                ) {
                  enrichedNodeIds.add(node.id);
                  newlyEnrichedNodeCount += 1;
                }
              }
              cumulativeNetNodeGrowth += stepOutcome.createdNodes - stepOutcome.deletedNodes;

              const allUnfinishedTargetIds = computeUnfinishedTargetIds(currentState);
              const dispatchableRemainingTargetIds = allUnfinishedTargetIds.filter(
                (tid) => !busySkippedTargetIds.has(tid) && (targetAttemptCounts.get(tid) ?? 0) < 2,
              );
              const unresolvedCurrentBatchIds = currentBatchTargetIds.filter((tid) =>
                dispatchableRemainingTargetIds.includes(tid),
              );

              const decision = decideNextHarnessAction({
                step: stepIndex,
                intent,
                outcome: stepOutcome,
                stepStatus: stepParserSnap.stepStatus,
                intentDrift: driftResult,
                currentBatchTargetIds,
                unresolvedCurrentBatchTargetIds: unresolvedCurrentBatchIds,
                remainingTargetIds: dispatchableRemainingTargetIds,
                consecutiveZeroProgressSteps,
                driftRepairCountOnBatch,
                truncationRetryCountOnBatch,
                aborted: controller.signal.aborted || active.discarded,
                fatalError: false,
                newlyEnrichedNodeCount,
                cumulativeNetNodeGrowth,
                highWaterNetNodeGrowth,
                ...(input.batchSize !== undefined ? { batchSize: input.batchSize } : {}),
                ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
              });
              if (cumulativeNetNodeGrowth > highWaterNetNodeGrowth) {
                highWaterNetNodeGrowth = cumulativeNetNodeGrowth;
              }
              consecutiveZeroProgressSteps = decision.nextZeroProgressCount;

              if (decision.action === "converge") {
                if (dispatchableRemainingTargetIds.length === 0) {
                  planSteps.length = stepIndex;
                }
                finalStopReason = decision.stopReason;
                break;
              }

              const rawStepProgress =
                stepOutcome.createdNodes > 0 ||
                stepOutcome.updatedNodes > 0 ||
                stepOutcome.createdEdges > 0 ||
                stepOutcome.deletedNodes > 0 ||
                (stepOutcome.deletedEdges ?? 0) > 0;
              if (decision.action === "repair_step") {
                driftRepairCountOnBatch += 1;
              } else if (decision.action === "continue_step" && decision.reason === "truncated") {
                truncationRetryCountOnBatch = rawStepProgress ? 0 : truncationRetryCountOnBatch + 1;
              } else {
                driftRepairCountOnBatch = 0;
                truncationRetryCountOnBatch = 0;
              }

              const effectiveDecisionTargetIds =
                decision.action === "repair_step" && decision.targetNodeIds.length === 0
                  ? referencedNodeIds.filter((id) =>
                      currentState.nodes.some((n) => n.id === id && n.deletedAt === null),
                    )
                  : decision.targetNodeIds;

              const postStepSnap = serializeWorkspaceGraphForAi(
                currentState.nodes,
                currentState.edges,
                {
                  referencedNodeIds,
                  ...(effectiveDecisionTargetIds.length > 0
                    ? { focusTargetNodeIds: effectiveDecisionTargetIds }
                    : {}),
                  selectedNodeId: input.selectedNodeId ?? null,
                },
              );
              const postStepActiveById = new Map(
                currentState.nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
              );

              planSteps.length = stepIndex;
              const futureTargetBatches: string[][] = [];
              const nextStepIds = effectiveDecisionTargetIds.filter((id) =>
                postStepActiveById.has(id),
              );
              if (nextStepIds.length > 0) {
                futureTargetBatches.push(nextStepIds);
                const nextSet = new Set(nextStepIds);
                const afterNextIds = dispatchableRemainingTargetIds.filter(
                  (id) => !nextSet.has(id) && postStepActiveById.has(id),
                );
                for (const batch of partitionBalancedBatches(afterNextIds, input.batchSize)) {
                  futureTargetBatches.push(batch);
                }
              } else if (dispatchableRemainingTargetIds.length > 0) {
                const activeRemaining = dispatchableRemainingTargetIds.filter((id) =>
                  postStepActiveById.has(id),
                );
                for (const batch of partitionBalancedBatches(activeRemaining, input.batchSize)) {
                  futureTargetBatches.push(batch);
                }
              } else {
                futureTargetBatches.push([]);
              }
              for (let bIdx = 0; bIdx < futureTargetBatches.length; bIdx += 1) {
                const batchIds = futureTargetBatches[bIdx] ?? [];
                const plannedStepNum = stepIndex + 1 + bIdx;
                const batchTitles = batchIds.map(
                  (id) =>
                    postStepActiveById.get(id)?.title ??
                    plannedTargetTitleById.get(id) ??
                    postStepSnap.realIdToAlias[id] ??
                    id,
                );
                planSteps.push({
                  step: plannedStepNum,
                  id: `step-${plannedStepNum}`,
                  goal: formatDynamicStepGoal(batchTitles, plannedStepNum),
                  targetNodeIds: batchIds,
                  targetTitles: batchTitles,
                  status: "pending",
                });
              }

              const createdObsNodes: StepObservationCreatedNode[] = [];
              for (const cid of activeStepCreatedNodeIds) {
                const node = postStepActiveById.get(cid);
                if (node) {
                  createdObsNodes.push({
                    alias: postStepSnap.realIdToAlias[cid] ?? cid,
                    title: node.title,
                  });
                }
              }
              const remainingObsTargets: StepObservationTarget[] = dispatchableRemainingTargetIds
                .filter((id) => postStepActiveById.has(id))
                .map((id) => ({
                  nodeId: id,
                  alias: postStepSnap.realIdToAlias[id] ?? id,
                  title: postStepActiveById.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
                }));
              const nextBatchObsTargets: StepObservationTarget[] = effectiveDecisionTargetIds
                .filter((id) => postStepActiveById.has(id))
                .map((id) => ({
                  nodeId: id,
                  alias: postStepSnap.realIdToAlias[id] ?? id,
                  title: postStepActiveById.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
                }));
              const availableAliasesHint = postStepSnap.leafNodeIds
                .slice(0, 10)
                .map((id) => postStepSnap.realIdToAlias[id] ?? id);

              let directive: string | undefined;
              if (decision.action === "repair_step") {
                const targetsStr = nextBatchObsTargets
                  .map((t) => `${t.alias}(${t.title})`)
                  .join(", ");
                if (driftResult.kind === "bullet_hoarding") {
                  directive =
                    targetsStr.length > 0
                      ? `温和纠偏（BULLET_HOARDING_DRIFT）：检测到 [${targetsStr}] 卡片内囤积了多条要点或分点列表；请本步使用 create_node 并指定 parentId 将这些可拆解细节外化为独立子节点，保持父节点纯标题简洁（keyPoints 留空），父子 branch 边不填 label。`
                      : "温和纠偏（BULLET_HOARDING_DRIFT）：检测到部分节点卡片内囤积了多条要点或分点列表；请本步使用 create_node 并指定 parentId 将这些可拆解细节外化为独立子节点，保持父节点纯标题简洁（keyPoints 留空），父子 branch 边不填 label。";
                } else {
                  directive =
                    targetsStr.length > 0
                      ? `纠偏指令：上一步仅执行了 update_node 而未创建新子节点！本步必须使用 create_node 并指定 parentId 为 [${targetsStr}] 各创建 2-4 个简洁清晰的子节点（父节点保持纯标题不堆 keyPoints/长正文，branch 边不填 label，仅关键叶子按需写精炼说明），禁止仅用 update_node 敷衍。`
                      : "纠偏指令：上一步仅执行了 update_node 而未创建新子节点！本步必须使用 create_node 并指定 parentId 为当前目标节点创建 2-4 个简洁清晰的子节点（父节点保持纯标题不堆 keyPoints/长正文，branch 边不填 label，仅关键叶子按需写精炼说明），禁止仅用 update_node 敷衍。";
                }
              } else if (decision.action === "continue_step" && decision.reason === "truncated") {
                const targetsStr = nextBatchObsTargets
                  .map((t) => `${t.alias}(${t.title})`)
                  .join(", ");
                directive =
                  targetsStr.length > 0
                    ? `续跑指令：上一步输出被截断（finish_reason=length），请直接接力展开剩余目标 [${targetsStr}]，不要重复创建已完成节点。`
                    : "续跑指令：上一步输出被截断（finish_reason=length），请精简单步输出继续完成未写完的节点与连线。";
              }

              stepObservation = buildStepObservation({
                step: stepIndex,
                totalPlannedSteps: Math.max(planSteps.length, stepIndex + 1),
                finishReason: resolvedStepFinishReason,
                outcome: stepOutcome,
                createdNodes: createdObsNodes,
                skippedEntries: activeStepSkippedEntries,
                intentDrift: driftResult,
                remainingTargets: remainingObsTargets,
                nextBatchTargets: nextBatchObsTargets,
                availableAliasesHint,
                ...(directive !== undefined ? { directive } : {}),
                intent,
              });
              nextBatchTargetIds = [...effectiveDecisionTargetIds];
              continue;
            }

            activeStepCreatedNodes = 0;
            activeStepUpdatedNodes = 0;
            activeStepCreatedEdges = 0;
            activeStepDeletedNodes = 0;
            activeStepDeletedEdges = 0;
            activeStepCreatedNodeIds = [];
            activeStepSkippedEntries = [];
            activeStepMutations = [];

            if (controller.signal.aborted || active.discarded) {
              terminalStatus = "aborted";
              finishReason = "aborted";
              finalStopReason = "aborted";
              break;
            }

            syncCurrentStateFromLiveGraph();
            refreshLiveBusyIds();

            const preStepChildCountByParent = computeDirectChildCountByNodeId(
              currentState.nodes,
              currentState.edges,
            );
            const preStepHubNodeIds = new Set<string>();
            for (const node of currentState.nodes) {
              if (
                node.deletedAt === null &&
                (node.isRoot || (preStepChildCountByParent.get(node.id) ?? 0) > 0)
              ) {
                preStepHubNodeIds.add(node.id);
              }
            }

            const activeNodeByIdBeforeStep = new Map(
              currentState.nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
            );
            const currentBatchTargetIds = nextBatchTargetIds.filter((id) =>
              activeNodeByIdBeforeStep.has(id),
            );

            const stepSnapshot = serializeWorkspaceGraphForAi(
              currentState.nodes,
              currentState.edges,
              {
                referencedNodeIds,
                ...(currentBatchTargetIds.length > 0
                  ? { focusTargetNodeIds: currentBatchTargetIds }
                  : {}),
                selectedNodeId: input.selectedNodeId ?? null,
              },
            );

            // Refresh executor alias map (and reset step-scoped tempIds for step >= 2)
            executor.updateAliasMap(stepSnapshot.aliasToRealId, {
              resetTempIds: stepIndex > 1,
            });

            // P1-11: Whenever `currentBatchTitles.length > 0`, ALWAYS derive `stepGoal` directly from
            // `currentBatchTitles` instead of indexing into static `initialPlanSteps` which shifts
            // out of alignment once a repair or truncation-relay step is inserted!
            const currentBatchTitles = currentBatchTargetIds.map(
              (id) =>
                activeNodeByIdBeforeStep.get(id)?.title ??
                plannedTargetTitleById.get(id) ??
                stepSnapshot.realIdToAlias[id] ??
                id,
            );
            const existingPlanEntry = planSteps[stepIndex - 1];
            const stepGoal = formatDynamicStepGoal(
              currentBatchTitles,
              stepIndex,
              existingPlanEntry?.goal,
            );
            const stepPlanEntry: PlannedBrainstormStep = {
              step: stepIndex,
              id: `step-${stepIndex}`,
              goal: stepGoal,
              targetNodeIds: currentBatchTargetIds,
              targetTitles: currentBatchTitles,
              status: "running",
            };
            if (stepIndex - 1 < planSteps.length) {
              planSteps[stepIndex - 1] = stepPlanEntry;
            } else {
              planSteps.push(stepPlanEntry);
            }

            if (!(stepIndex === 1 && step1StartedEmitted)) {
              emitIfNotDiscarded({
                type: "turn_plan_updated",
                workspaceId: targetWorkspaceId,
                turnId,
                stepsPlanned: planSteps.length,
                steps: planSteps.map((s) => ({ ...s })),
              });
              emitIfNotDiscarded({
                type: "step_started",
                workspaceId: targetWorkspaceId,
                turnId,
                step: stepIndex,
                totalSteps: planSteps.length,
                goal: stepPlanEntry.goal,
                targetNodeIds: currentBatchTargetIds,
              });
            }

            // On Step 1 of a multi-step plan OR explicit target-batch turn (including 1–3 target single-batch chips),
            // provide the initial batch focus directive so the model focuses cleanly on the exact target nodes.
            let effectiveStepObservation = stepObservation;
            if (
              stepIndex === 1 &&
              currentBatchTargetIds.length > 0 &&
              (planSteps.length > 1 || (input.targetNodeIds?.length ?? 0) > 0)
            ) {
              const nextBatchTargets: StepObservationTarget[] = currentBatchTargetIds.map((id) => ({
                nodeId: id,
                alias: stepSnapshot.realIdToAlias[id] ?? id,
                title:
                  activeNodeByIdBeforeStep.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
              }));
              const remainingAfterFirst: StepObservationTarget[] = plannedTargetIds
                .filter(
                  (id) => !currentBatchTargetIds.includes(id) && activeNodeByIdBeforeStep.has(id),
                )
                .map((id) => ({
                  nodeId: id,
                  alias: stepSnapshot.realIdToAlias[id] ?? id,
                  title:
                    activeNodeByIdBeforeStep.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
                }));
              effectiveStepObservation = buildStepObservation({
                step: 0,
                totalPlannedSteps: planSteps.length,
                finishReason: "stop",
                outcome: {
                  createdNodes: 0,
                  updatedNodes: 0,
                  createdEdges: 0,
                  deletedNodes: 0,
                  skippedOps: 0,
                  finishReason: "stop",
                },
                remainingTargets: remainingAfterFirst,
                nextBatchTargets,
                intent,
              });
            }

            const messages = buildBrainstormPromptMessages({
              history,
              canvasStatePrompt: stepSnapshot.promptText,
              userMessage: trimmedUserMessage,
              ...(effectiveStepObservation !== null
                ? { stepObservation: effectiveStepObservation }
                : {}),
            });
            if (input.attachedSources && input.attachedSources.length > 0) {
              const formattedSources = formatAttachedSourcesForPrompt(input.attachedSources);
              const trailingMsg = messages[messages.length - 1];
              if (formattedSources.length > 0 && trailingMsg && trailingMsg.role === "user") {
                trailingMsg.content = `${trailingMsg.content}\n\n${formattedSources}`;
              }
            }

            const streamRequest: StreamRequest = {
              requestId: stepIndex === 1 ? turnId : `${turnId}-s${stepIndex}`,
              nodeId: assistantMessageId,
              profileId: profile.id,
              model,
              messages,
              ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
              ...(resolvedMaxTokens !== undefined ? { maxTokens: resolvedMaxTokens } : {}),
              enablePromptCache: this.getEnablePromptCache?.() ?? true,
              signal: controller.signal,
            };

            const stepParser = createBrainstormStreamParser();
            let stepStreamStarted = false;
            let stepFinishReason: "stop" | "length" | "aborted" | undefined;
            let stepStatus: "completed" | "aborted" | "error" = "completed";

            try {
              for await (const chunk of adapter.stream(streamRequest, runtime)) {
                if (controller.signal.aborted || active.discarded) {
                  stepStatus = "aborted";
                  stepFinishReason = "aborted";
                  break;
                }
                if (
                  chunk.type === "start" ||
                  chunk.type === "delta" ||
                  chunk.type === "thinking" ||
                  chunk.type === "usage" ||
                  chunk.type === "done"
                ) {
                  stepStreamStarted = true;
                }
                if (chunk.type === "delta" && chunk.text.length > 0) {
                  const parsed = stepParser.push(chunk.text);
                  if (parsed.chatDelta.length > 0) {
                    emitIfNotDiscarded({
                      type: "chat_delta",
                      workspaceId: targetWorkspaceId,
                      turnId,
                      assistantMessageId,
                      delta: parsed.chatDelta,
                      chatText: parsed.chatText,
                    });
                  }
                  for (const op of parsed.newOps) {
                    if (controller.signal.aborted || active.discarded) {
                      stepStatus = "aborted";
                      stepFinishReason = "aborted";
                      break;
                    }
                    applyParsedOp(op);
                  }
                  if (stepStatus === "aborted") {
                    break;
                  }
                } else if (chunk.type === "error") {
                  stepStatus = chunk.code === "ABORTED" ? "aborted" : "error";
                  stepFinishReason = stepStatus === "aborted" ? "aborted" : undefined;
                  errorCode = chunk.code;
                  errorMessage = redactPlaintextSecrets(chunk.message);
                  break;
                } else if (chunk.type === "done") {
                  stepFinishReason = controller.signal.aborted
                    ? "aborted"
                    : chunk.finishReason === "tool_calls"
                      ? "stop"
                      : chunk.finishReason;
                  if (stepFinishReason === "aborted") {
                    stepStatus = "aborted";
                  }
                  break;
                }
              }

              if (controller.signal.aborted || active.discarded) {
                stepStatus = "aborted";
                stepFinishReason = "aborted";
              }

              // Only flush & attempt trailing brace repair on clean step completion; on abort/error, discard partial tail ops!
              if (stepStatus === "completed" && !active.discarded) {
                if (stepFinishReason === undefined) {
                  stepFinishReason = "stop";
                }
                const finalParsed = stepParser.finish();
                if (finalParsed.chatDelta.length > 0) {
                  emitIfNotDiscarded({
                    type: "chat_delta",
                    workspaceId: targetWorkspaceId,
                    turnId,
                    assistantMessageId,
                    delta: finalParsed.chatDelta,
                    chatText: finalParsed.chatText,
                  });
                }
                for (const op of finalParsed.newOps) {
                  if (controller.signal.aborted || active.discarded) {
                    stepStatus = "aborted";
                    stepFinishReason = "aborted";
                    break;
                  }
                  applyParsedOp(op);
                }
              }
            } catch (err) {
              if (controller.signal.aborted || active.discarded) {
                stepStatus = "aborted";
                stepFinishReason = "aborted";
              } else {
                stepStatus = "error";
                stepFinishReason = undefined;
                errorCode = "PROVIDER_ERROR";
                errorMessage = redactPlaintextSecrets(
                  err instanceof Error ? err.message : String(err),
                );
              }
            }

            const stepParserSnap = stepParser.getSnapshot();
            if (stepParserSnap.chatText.trim().length > 0) {
              latestNonEmptyRawChatText = stepParserSnap.chatText.trim();
            }
            const stepParserSkipped: GraphOpSkippedEntry[] = stepParserSnap.skippedOps.map(
              (diag) => ({
                reason: diag.reason,
                ...(diag.detail !== undefined
                  ? { detail: redactPlaintextSecrets(diag.detail) }
                  : {}),
                ...(diag.rawLine.length > 0
                  ? { rawLine: clampStringToUtf8Bytes(redactPlaintextSecrets(diag.rawLine), 256) }
                  : {}),
              }),
            );
            for (const entry of stepParserSkipped) {
              activeStepSkippedEntries.push(entry);
              allParserSkippedEntries.push(entry);
            }

            if (mode === "explore" && (activeStepCreatedNodes > 0 || activeStepUpdatedNodes > 0)) {
              active.exploreState = transitionExploreMachine(
                active.exploreState,
                {
                  type: "tool_round_completed",
                  createdNodes: activeStepCreatedNodes,
                  updatedNodes: activeStepUpdatedNodes,
                  madeProgress: true,
                },
                this.exploreFuseConfig,
              );
              emitExploreProgress();
            }

            if (stepStatus === "error") {
              terminalStatus = "error";
              finishReason = undefined;
              finalStopReason = "error";
              if (stepIndex > 1) {
                const errSummary = buildStepSummaryRecord({
                  step: stepIndex,
                  id: stepPlanEntry.id,
                  goal: stepPlanEntry.goal,
                  targetNodeIds: currentBatchTargetIds,
                  outcome: {
                    createdNodes: activeStepCreatedNodes,
                    updatedNodes: activeStepUpdatedNodes,
                    createdEdges: activeStepCreatedEdges,
                    deletedNodes: activeStepDeletedNodes,
                    deletedEdges: activeStepDeletedEdges,
                    skippedOps: activeStepSkippedEntries.length,
                    finishReason: "aborted",
                  },
                  errorText: errorMessage ?? "执行出错",
                });
                completedStepSummaries.push(errSummary);
                planSteps[stepIndex - 1] = {
                  ...stepPlanEntry,
                  status: errSummary.status ?? "skipped",
                };
                emitIfNotDiscarded({
                  type: "step_completed",
                  workspaceId: targetWorkspaceId,
                  turnId,
                  summary: errSummary,
                });
              }
              break;
            }

            if (stepStatus === "aborted") {
              terminalStatus = "aborted";
              finishReason = "aborted";
              finalStopReason = "aborted";
              if (stepStreamStarted) {
                const abortStepSummary = buildStepSummaryRecord({
                  step: stepIndex,
                  id: stepPlanEntry.id,
                  goal: stepPlanEntry.goal,
                  targetNodeIds: currentBatchTargetIds,
                  outcome: {
                    createdNodes: activeStepCreatedNodes,
                    updatedNodes: activeStepUpdatedNodes,
                    createdEdges: activeStepCreatedEdges,
                    deletedNodes: activeStepDeletedNodes,
                    deletedEdges: activeStepDeletedEdges,
                    skippedOps: activeStepSkippedEntries.length,
                    finishReason: "aborted",
                  },
                  aborted: true,
                });
                completedStepSummaries.push(abortStepSummary);
                planSteps[stepIndex - 1] = {
                  ...stepPlanEntry,
                  status: abortStepSummary.status ?? "partial",
                };
                emitIfNotDiscarded({
                  type: "step_completed",
                  workspaceId: targetWorkspaceId,
                  turnId,
                  summary: abortStepSummary,
                });
              }
              break;
            }

            const resolvedStepFinishReason: "stop" | "length" | "aborted" =
              stepFinishReason ?? "stop";
            finishReason = resolvedStepFinishReason;
            if (resolvedStepFinishReason === "length") {
              anyTruncated = true;
            }

            // Sync with live graph before evaluating post-step drift & remaining targets
            syncCurrentStateFromLiveGraph();
            const postStepAliasSnap = serializeWorkspaceGraphForAi(
              currentState.nodes,
              currentState.edges,
              {
                referencedNodeIds,
                selectedNodeId: input.selectedNodeId ?? null,
              },
            );
            const expansionTargetNodeIds =
              intent !== "enrich_content"
                ? Array.from(new Set([...currentBatchTargetIds, ...referencedNodeIds]))
                : currentBatchTargetIds;
            const bulletHoardingNodes = analyzeBulletHoardingInStep({
              mutations: activeStepMutations,
              postStepNodes: currentState.nodes,
              postStepEdges: currentState.edges,
              preStepHubNodeIds,
              expansionTargetNodeIds,
              realIdToAlias: postStepAliasSnap.realIdToAlias,
            });

            const stepOutcome: HarnessStepOutcome = {
              createdNodes: activeStepCreatedNodes,
              updatedNodes: activeStepUpdatedNodes,
              createdEdges: activeStepCreatedEdges,
              deletedNodes: activeStepDeletedNodes,
              deletedEdges: activeStepDeletedEdges,
              skippedOps: activeStepSkippedEntries.length,
              finishReason: resolvedStepFinishReason,
              ...(bulletHoardingNodes.length > 0 ? { bulletHoardingNodes } : {}),
            };

            const driftResult = detectIntentDrift(intent, stepOutcome, {
              userPrompt: trimmedUserMessage,
            });
            if (driftResult.drifted) {
              anyIntentDriftDetected = true;
            }
            lastStepBulletHoardingUnresolved =
              driftResult.drifted && driftResult.kind === "bullet_hoarding";

            // Record busy-skipped targets & per-target attempt counts to avoid stuck-target loops
            for (const skipped of activeStepSkippedEntries) {
              if (skipped.reason === "busy" && skipped.targetId) {
                busySkippedTargetIds.add(skipped.targetId);
              }
            }
            for (const tid of currentBatchTargetIds) {
              if (liveBusyIds.has(tid)) {
                busySkippedTargetIds.add(tid);
              }
              targetAttemptCounts.set(tid, (targetAttemptCounts.get(tid) ?? 0) + 1);
            }

            const busySkippedOnly =
              activeStepCreatedNodes === 0 &&
              activeStepUpdatedNodes === 0 &&
              activeStepCreatedEdges === 0 &&
              activeStepDeletedNodes === 0 &&
              activeStepDeletedEdges === 0 &&
              activeStepSkippedEntries.length > 0 &&
              activeStepSkippedEntries.every((s) => s.reason === "busy");

            const stepSummary = buildStepSummaryRecord({
              step: stepIndex,
              id: stepPlanEntry.id,
              goal: stepPlanEntry.goal,
              targetNodeIds: currentBatchTargetIds,
              outcome: stepOutcome,
              intentDrift: driftResult,
              busySkippedOnly,
            });
            completedStepSummaries.push(stepSummary);
            planSteps[stepIndex - 1] = {
              ...stepPlanEntry,
              status: stepSummary.status ?? "done",
            };
            emitIfNotDiscarded({
              type: "step_completed",
              workspaceId: targetWorkspaceId,
              turnId,
              summary: stepSummary,
            });

            // Re-sync live graph AFTER step_completed listeners so concurrent user edits/deletions
            // triggered on step completion are visible to remaining-target & convergence checks.
            syncCurrentStateFromLiveGraph();
            let newlyEnrichedNodeCount = 0;
            for (const node of currentState.nodes) {
              if (node.deletedAt !== null) {
                continue;
              }
              if (
                initialBodyCharsByNodeId.get(node.id) === 0 &&
                !enrichedNodeIds.has(node.id) &&
                node.content.trim().length > 0
              ) {
                enrichedNodeIds.add(node.id);
                newlyEnrichedNodeCount += 1;
              }
            }
            cumulativeNetNodeGrowth += stepOutcome.createdNodes - stepOutcome.deletedNodes;

            const allUnfinishedTargetIds = computeUnfinishedTargetIds(currentState);
            const dispatchableRemainingTargetIds = allUnfinishedTargetIds.filter(
              (tid) => !busySkippedTargetIds.has(tid) && (targetAttemptCounts.get(tid) ?? 0) < 2,
            );
            const unresolvedCurrentBatchIds = currentBatchTargetIds.filter((tid) =>
              dispatchableRemainingTargetIds.includes(tid),
            );

            const decision = decideNextHarnessAction({
              step: stepIndex,
              intent,
              outcome: stepOutcome,
              stepStatus: stepParserSnap.stepStatus,
              intentDrift: driftResult,
              currentBatchTargetIds,
              unresolvedCurrentBatchTargetIds: unresolvedCurrentBatchIds,
              remainingTargetIds: dispatchableRemainingTargetIds,
              consecutiveZeroProgressSteps,
              driftRepairCountOnBatch,
              truncationRetryCountOnBatch,
              aborted: controller.signal.aborted || active.discarded,
              fatalError: false,
              newlyEnrichedNodeCount,
              cumulativeNetNodeGrowth,
              highWaterNetNodeGrowth,
              ...(input.batchSize !== undefined ? { batchSize: input.batchSize } : {}),
              ...(input.maxSteps !== undefined ? { maxSteps: input.maxSteps } : {}),
            });
            if (cumulativeNetNodeGrowth > highWaterNetNodeGrowth) {
              highWaterNetNodeGrowth = cumulativeNetNodeGrowth;
            }

            consecutiveZeroProgressSteps = decision.nextZeroProgressCount;

            if (decision.action === "converge") {
              if (dispatchableRemainingTargetIds.length === 0) {
                planSteps.length = stepIndex;
              }
              finalStopReason = decision.stopReason;
              break;
            }

            const rawStepProgress =
              stepOutcome.createdNodes > 0 ||
              stepOutcome.updatedNodes > 0 ||
              stepOutcome.createdEdges > 0 ||
              stepOutcome.deletedNodes > 0 ||
              (stepOutcome.deletedEdges ?? 0) > 0;

            if (decision.action === "repair_step") {
              driftRepairCountOnBatch += 1;
            } else if (decision.action === "continue_step" && decision.reason === "truncated") {
              truncationRetryCountOnBatch = rawStepProgress ? 0 : truncationRetryCountOnBatch + 1;
            } else {
              driftRepairCountOnBatch = 0;
              truncationRetryCountOnBatch = 0;
            }

            const effectiveDecisionTargetIds =
              decision.action === "repair_step" && decision.targetNodeIds.length === 0
                ? referencedNodeIds.filter((id) =>
                    currentState.nodes.some((n) => n.id === id && n.deletedAt === null),
                  )
                : decision.targetNodeIds;

            // Build fresh post-step snapshot to populate fresh N* aliases inside <step_observation>
            const postStepSnap = serializeWorkspaceGraphForAi(
              currentState.nodes,
              currentState.edges,
              {
                referencedNodeIds,
                ...(effectiveDecisionTargetIds.length > 0
                  ? { focusTargetNodeIds: effectiveDecisionTargetIds }
                  : {}),
                selectedNodeId: input.selectedNodeId ?? null,
              },
            );
            const postStepActiveById = new Map(
              currentState.nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
            );

            // P1-11: Dynamically refresh subsequent "pending" planned steps from the latest
            // `effectiveDecisionTargetIds` + remaining `dispatchableRemainingTargetIds` so
            // `turn_plan_updated` always mirrors the exact remaining modules!
            planSteps.length = stepIndex;
            const futureTargetBatches: string[][] = [];
            const nextStepIds = effectiveDecisionTargetIds.filter((id) =>
              postStepActiveById.has(id),
            );
            if (nextStepIds.length > 0) {
              futureTargetBatches.push(nextStepIds);
              const nextSet = new Set(nextStepIds);
              const afterNextIds = dispatchableRemainingTargetIds.filter(
                (id) => !nextSet.has(id) && postStepActiveById.has(id),
              );
              for (const batch of partitionBalancedBatches(afterNextIds, input.batchSize)) {
                futureTargetBatches.push(batch);
              }
            } else if (dispatchableRemainingTargetIds.length > 0) {
              const activeRemaining = dispatchableRemainingTargetIds.filter((id) =>
                postStepActiveById.has(id),
              );
              for (const batch of partitionBalancedBatches(activeRemaining, input.batchSize)) {
                futureTargetBatches.push(batch);
              }
            } else {
              futureTargetBatches.push([]);
            }
            for (let bIdx = 0; bIdx < futureTargetBatches.length; bIdx += 1) {
              const batchIds = futureTargetBatches[bIdx] ?? [];
              const plannedStepNum = stepIndex + 1 + bIdx;
              const batchTitles = batchIds.map(
                (id) =>
                  postStepActiveById.get(id)?.title ??
                  plannedTargetTitleById.get(id) ??
                  postStepSnap.realIdToAlias[id] ??
                  id,
              );
              planSteps.push({
                step: plannedStepNum,
                id: `step-${plannedStepNum}`,
                goal: formatDynamicStepGoal(batchTitles, plannedStepNum),
                targetNodeIds: batchIds,
                targetTitles: batchTitles,
                status: "pending",
              });
            }
            const createdObsNodes: StepObservationCreatedNode[] = [];
            for (const cid of activeStepCreatedNodeIds) {
              const node = postStepActiveById.get(cid);
              if (node) {
                createdObsNodes.push({
                  alias: postStepSnap.realIdToAlias[cid] ?? cid,
                  title: node.title,
                });
              }
            }
            const remainingObsTargets: StepObservationTarget[] = dispatchableRemainingTargetIds
              .filter((id) => postStepActiveById.has(id))
              .map((id) => ({
                nodeId: id,
                alias: postStepSnap.realIdToAlias[id] ?? id,
                title: postStepActiveById.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
              }));
            const nextBatchObsTargets: StepObservationTarget[] = effectiveDecisionTargetIds
              .filter((id) => postStepActiveById.has(id))
              .map((id) => ({
                nodeId: id,
                alias: postStepSnap.realIdToAlias[id] ?? id,
                title: postStepActiveById.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
              }));
            const availableAliasesHint = postStepSnap.leafNodeIds
              .slice(0, 10)
              .map((id) => postStepSnap.realIdToAlias[id] ?? id);

            let directive: string | undefined;
            if (decision.action === "repair_step") {
              const targetsStr = nextBatchObsTargets
                .map((t) => `${t.alias}(${t.title})`)
                .join(", ");
              if (driftResult.kind === "bullet_hoarding") {
                directive =
                  targetsStr.length > 0
                    ? `温和纠偏（BULLET_HOARDING_DRIFT）：检测到 [${targetsStr}] 卡片内囤积了多条要点或分点列表；请本步使用 create_node 并指定 parentId 将这些可拆解细节外化为独立子节点，保持父节点纯标题简洁（keyPoints 留空），父子 branch 边不填 label。`
                    : "温和纠偏（BULLET_HOARDING_DRIFT）：检测到部分节点卡片内囤积了多条要点或分点列表；请本步使用 create_node 并指定 parentId 将这些可拆解细节外化为独立子节点，保持父节点纯标题简洁（keyPoints 留空），父子 branch 边不填 label。";
              } else {
                directive =
                  targetsStr.length > 0
                    ? `纠偏指令：上一步仅执行了 update_node 而未创建新子节点！本步必须使用 create_node 并指定 parentId 为 [${targetsStr}] 各创建 2-4 个简洁清晰的子节点（父节点保持纯标题不堆 keyPoints/长正文，branch 边不填 label，仅关键叶子按需写精炼说明），禁止仅用 update_node 敷衍。`
                    : "纠偏指令：上一步仅执行了 update_node 而未创建新子节点！本步必须使用 create_node 并指定 parentId 为当前目标节点创建 2-4 个简洁清晰的子节点（父节点保持纯标题不堆 keyPoints/长正文，branch 边不填 label，仅关键叶子按需写精炼说明），禁止仅用 update_node 敷衍。";
              }
            } else if (decision.action === "continue_step" && decision.reason === "truncated") {
              const targetsStr = nextBatchObsTargets
                .map((t) => `${t.alias}(${t.title})`)
                .join(", ");
              directive =
                targetsStr.length > 0
                  ? `续跑指令：上一步输出被截断（finish_reason=length），请直接接力展开剩余目标 [${targetsStr}]，不要重复创建已完成节点。`
                  : "续跑指令：上一步输出被截断（finish_reason=length），请精简单步输出继续完成未写完的节点与连线。";
            }

            stepObservation = buildStepObservation({
              step: stepIndex,
              totalPlannedSteps: Math.max(planSteps.length, stepIndex + 1),
              finishReason: resolvedStepFinishReason,
              outcome: stepOutcome,
              createdNodes: createdObsNodes,
              skippedEntries: activeStepSkippedEntries,
              intentDrift: driftResult,
              remainingTargets: remainingObsTargets,
              nextBatchTargets: nextBatchObsTargets,
              availableAliasesHint,
              ...(directive !== undefined ? { directive } : {}),
              intent,
            });

            nextBatchTargetIds = [...effectiveDecisionTargetIds];
          }

          // P1-5: Ensure exploreState ALWAYS advances to a terminal phase & emits final progress
          // on NDJSON fallback completion / abort / error or native loop error exits!
          if (mode === "explore" && !isExploreTerminalPhase(active.exploreState.phase)) {
            active.exploreState = transitionExploreMachine(
              active.exploreState,
              { type: terminalStatus === "completed" ? "converged" : "abort" },
              this.exploreFuseConfig,
            );
            emitExploreProgress();
          }
        }
      }

      // P0-2: Sync live graph right before terminal finalize() so any post-step user edit/blur is captured!
      syncCurrentStateFromLiveGraph();

      // v1.1 Lane 3: End-of-turn lightweight balanced bidirectional contour tidy when >= 2 active nodes
      // were created in this completed, un-aborted turn. Anchors pre-existing / pinned / busy / externally-modified
      // nodes so existing branches never flip sides or drift, and folds all coordinate updates into the
      // SINGLE atomic BrainstormTurnUndoEntry for one-step ⌘Z reversal.
      let turnAutoLayoutMovedPositions: ReadonlyMap<string, LayoutPoint> | undefined;
      let turnAutoLayoutPreviousPositions: ReadonlyMap<string, LayoutPoint> | undefined;
      const activeCreatedInTurnCount = currentState.nodes.reduce(
        (count, node) =>
          node.deletedAt === null && createdInThisTurn.has(node.id) ? count + 1 : count,
        0,
      );
      if (
        terminalStatus === "completed" &&
        !active.discarded &&
        !controller.signal.aborted &&
        activeCreatedInTurnCount >= 2 &&
        !customSpatialLayoutAppliedInTurn &&
        appliedOps[appliedOps.length - 1]?.op !== "organize_layout"
      ) {
        refreshLiveBusyIds();
        const hiddenNodeIds = this.getHiddenNodeIds?.(targetWorkspaceId);
        const autoPinned = new Set<string>(this.getPinnedNodeIds?.(targetWorkspaceId) ?? []);
        for (const busyId of liveBusyIds) {
          autoPinned.add(busyId);
        }
        for (const extId of externallyModifiedNodeIds) {
          autoPinned.add(extId);
        }

        // P1-1: Anchor ONLY unaffected connected groups and pre-existing roots of affected groups
        // (preventing anchorless jump to (0,0)), while allowing unpinned existing siblings inside
        // affected groups to yield smoothly vertically without side-flipping.
        const visibleNodesForGroups =
          hiddenNodeIds && hiddenNodeIds.size > 0
            ? currentState.nodes.filter((n) => n.deletedAt === null && !hiddenNodeIds.has(n.id))
            : currentState.nodes.filter((n) => n.deletedAt === null);
        const visibleNodeIdSet = new Set(visibleNodesForGroups.map((n) => n.id));
        const visibleEdgesForGroups =
          hiddenNodeIds && hiddenNodeIds.size > 0
            ? currentState.edges.filter(
                (e) =>
                  e.deletedAt === null &&
                  visibleNodeIdSet.has(e.sourceNodeId) &&
                  visibleNodeIdSet.has(e.targetNodeId),
              )
            : currentState.edges;
        const autoDerivedGroups = deriveWorkspaceGroups({
          nodes: visibleNodesForGroups,
          edges: visibleEdgesForGroups,
        });
        for (const group of autoDerivedGroups.groups) {
          const groupHasNewNodes = group.memberIds.some((id) => createdInThisTurn.has(id));
          if (!groupHasNewNodes) {
            for (const memberId of group.memberIds) {
              autoPinned.add(memberId);
            }
          } else {
            const rootId = group.rootNodeId ?? group.anchorNodeId;
            if (initialNodeUpdatedAt.has(rootId) && !createdInThisTurn.has(rootId)) {
              autoPinned.add(rootId);
            }
          }
        }

        const autoParentIds = new Set<string>();
        const autoChildIds = new Set<string>();
        for (const node of currentState.nodes) {
          if (node.deletedAt !== null) continue;
          if (node.parentId !== null && node.parentId !== node.id) {
            autoParentIds.add(node.parentId);
            autoChildIds.add(node.id);
          }
        }
        for (const edge of currentState.edges) {
          if (
            edge.deletedAt === null &&
            edge.kind === "branch" &&
            edge.sourceNodeId !== edge.targetNodeId
          ) {
            autoParentIds.add(edge.sourceNodeId);
            autoChildIds.add(edge.targetNodeId);
          }
        }

        const autoFontScaleFactor = this.getFontScaleFactor?.();
        const autoEstimateOpts =
          autoFontScaleFactor !== undefined ? { fontScaleFactor: autoFontScaleFactor } : undefined;
        const rawAutoSizes = this.getNodeSizes?.(targetWorkspaceId);
        const mergedAutoSizes = new Map<string, NodeSizeInput>(rawAutoSizes ?? []);
        for (const node of currentState.nodes) {
          if (node.deletedAt !== null) continue;
          const promotedRoot =
            node.isRoot ||
            (node.parentId === null && autoParentIds.has(node.id) && !autoChildIds.has(node.id));
          if (createdInThisTurn.has(node.id) || updatedInThisTurn.has(node.id) || promotedRoot) {
            const existingSize = mergedAutoSizes.get(node.id);
            const baseHeight =
              existingSize?.height ??
              (node.height !== null && Number.isFinite(node.height) && node.height > 0
                ? node.height
                : 0);
            const estimated = estimateNodeSize(node, {
              ...autoEstimateOpts,
              ...(promotedRoot ? { isRoot: true } : {}),
            });
            mergedAutoSizes.set(node.id, {
              width: existingSize ? Math.max(existingSize.width, estimated.width) : estimated.width,
              height: Math.max(baseHeight, estimated.height),
            });
          }
        }

        const autoDelta = organizeWorkspaceLayout({
          nodes: currentState.nodes,
          edges: currentState.edges,
          nodeSizes: mergedAutoSizes,
          pinnedNodeIds: autoPinned,
          respectPinned: true,
          scope: "workspace",
          layoutMode: "balanced",
          preserveExistingSides: true,
          ...(hiddenNodeIds && hiddenNodeIds.size > 0 ? { hiddenNodeIds } : {}),
          ...(autoFontScaleFactor !== undefined ? { fontScaleFactor: autoFontScaleFactor } : {}),
        });

        if (autoDelta.movedNodeIds.length > 0) {
          const moveTs = this.now();
          const organizedNodes = currentState.nodes.map((node) => {
            const targetPos = autoDelta.positions.get(node.id);
            if (!targetPos) {
              return node;
            }
            if (!createdInThisTurn.has(node.id) && !layoutPreMoveNodes.has(node.id)) {
              layoutPreMoveNodes.set(node.id, cloneNode(node));
            }
            layoutTouchedNodeIds.add(node.id);
            active.protectedIds.add(node.id);
            const movedNode: CanvasNode = {
              ...node,
              x: targetPos.x,
              y: targetPos.y,
              updatedAt: nextMonotonicTimestamp(moveTs, node.updatedAt),
            };
            aiWrittenNodeUpdatedAt.set(node.id, movedNode.updatedAt);
            aiWrittenNodeSnapshots.set(node.id, cloneNode(movedNode));
            return movedNode;
          });
          currentState = {
            workspaceId: targetWorkspaceId,
            nodes: organizedNodes,
            edges: currentState.edges,
          };
          turnAutoLayoutMovedPositions = autoDelta.positions;
          turnAutoLayoutPreviousPositions = autoDelta.previousPositions;
          if (!active.discarded) {
            this.applyWorkspaceGraph(targetWorkspaceId, {
              nodes: currentState.nodes,
              edges: currentState.edges,
            });
          }
        }
      }

      // Finalize turn state & merge layout-moved pre-existing nodes into the SINGLE atomic BrainstormTurnUndoEntry.
      const finalized = executor.finalize(currentState);
      const finalNodeById = new Map(currentState.nodes.map((n) => [n.id, n]));
      const finalEdgeById = new Map(currentState.edges.map((e) => [e.id, e]));

      const deletedNodeIdSet = new Set(finalized.undoEntry.deletedNodes.map((n) => n.id));
      const createdNodeIdSet = new Set(finalized.undoEntry.createdNodeIds);

      const mergedPreviousNodes: Record<string, CanvasNode> = {};
      for (const [nodeId, prevSnap] of Object.entries(finalized.undoEntry.previousNodes)) {
        mergedPreviousNodes[nodeId] = cloneNode(prevSnap);
      }
      const mergedAfterNodes: Record<string, CanvasNode> = {};
      for (const [nodeId, afterSnap] of Object.entries(finalized.undoEntry.afterNodes)) {
        // P0-1: Always preserve AI's written baseline in afterNodes (never absorb user's newer live.updatedAt).
        const aiSnap = aiWrittenNodeSnapshots.get(nodeId);
        mergedAfterNodes[nodeId] = cloneNode(aiSnap ?? afterSnap);
      }

      // P1-3: Preserve earliest pre-layout coordinates when same turn moves a node AND updates/deletes it.
      for (const [nodeId, preMoveSnap] of layoutPreMoveNodes.entries()) {
        if (createdNodeIdSet.has(nodeId)) {
          continue;
        }
        if (deletedNodeIdSet.has(nodeId)) {
          continue;
        }
        if (Object.hasOwn(mergedPreviousNodes, nodeId)) {
          const existingPrev = mergedPreviousNodes[nodeId];
          if (existingPrev) {
            mergedPreviousNodes[nodeId] = {
              ...existingPrev,
              x: preMoveSnap.x,
              y: preMoveSnap.y,
            };
          }
        } else {
          mergedPreviousNodes[nodeId] = cloneNode(preMoveSnap);
        }
        const aiPostNode = aiWrittenNodeSnapshots.get(nodeId) ?? finalNodeById.get(nodeId);
        if (aiPostNode) {
          mergedAfterNodes[nodeId] = cloneNode(aiPostNode);
        }
      }

      const mergedDeletedNodes: CanvasNode[] = finalized.undoEntry.deletedNodes.map((delNode) => {
        const preMoveSnap = layoutPreMoveNodes.get(delNode.id);
        if (preMoveSnap) {
          return {
            ...cloneNode(delNode),
            x: preMoveSnap.x,
            y: preMoveSnap.y,
          };
        }
        return cloneNode(delNode);
      });

      const mergedCreatedNodesSnapshot: Record<string, CanvasNode> = {};
      for (const [nodeId, snap] of Object.entries(finalized.undoEntry.createdNodesSnapshot)) {
        const aiSnap = aiWrittenNodeSnapshots.get(nodeId);
        mergedCreatedNodesSnapshot[nodeId] = cloneNode(aiSnap ?? snap);
      }

      const mergedAfterEdges: Record<string, CanvasEdge> = {};
      for (const [edgeId, afterSnap] of Object.entries(finalized.undoEntry.afterEdges)) {
        const aiSnap = aiWrittenEdgeSnapshots.get(edgeId);
        mergedAfterEdges[edgeId] = { ...(aiSnap ?? afterSnap) };
      }

      const mergedCreatedEdgesSnapshot: Record<string, CanvasEdge> = {};
      for (const [edgeId, snap] of Object.entries(finalized.undoEntry.createdEdgesSnapshot)) {
        const aiSnap = aiWrittenEdgeSnapshots.get(edgeId);
        mergedCreatedEdgesSnapshot[edgeId] = { ...(aiSnap ?? snap) };
      }

      const mergedPreviousPinned: Record<string, boolean> = {};
      const mergedAfterPinned: Record<string, boolean> = {};
      for (const [nodeId, afterPinned] of turnPinnedAfter.entries()) {
        const prevPinned = turnPinnedPrevious.get(nodeId) ?? false;
        if (prevPinned !== afterPinned) {
          mergedPreviousPinned[nodeId] = prevPinned;
          mergedAfterPinned[nodeId] = afterPinned;
        }
      }
      const hasTurnPinnedChanges = Object.keys(mergedPreviousPinned).length > 0;

      const fullUndoEntry: BrainstormTurnUndoEntry = {
        ...finalized.undoEntry,
        createdNodesSnapshot: mergedCreatedNodesSnapshot,
        createdEdgesSnapshot: mergedCreatedEdgesSnapshot,
        previousNodes: mergedPreviousNodes,
        afterNodes: mergedAfterNodes,
        afterEdges: mergedAfterEdges,
        deletedNodes: mergedDeletedNodes,
        ...(hasTurnPinnedChanges
          ? {
              previousPinned: mergedPreviousPinned,
              afterPinned: mergedAfterPinned,
            }
          : {}),
      };

      const allTouchedNodeIds = new Set<string>([
        ...finalized.touchedNodeIds,
        ...layoutTouchedNodeIds,
      ]);
      const allTouchedEdgeIds = new Set<string>(finalized.touchedEdgeIds);

      if (terminalStatus === "aborted" || active.discarded) {
        finishReason = "aborted";
      } else if (terminalStatus === "error") {
        finishReason = undefined;
      } else if (finishReason === undefined) {
        finishReason = "stop";
      }

      const mergedSkipped: GraphOpSkippedEntry[] = [
        ...finalized.summary.skipped,
        ...allParserSkippedEntries,
      ];

      // Post-turn remaining targets & coverage for honest reporting & suggested next actions
      syncCurrentStateFromLiveGraph();
      const postTurnSnapshot = serializeWorkspaceGraphForAi(
        currentState.nodes,
        currentState.edges,
        {
          referencedNodeIds,
          selectedNodeId: input.selectedNodeId ?? null,
        },
      );
      const postActiveById = new Map(
        currentState.nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
      );
      const finalUnfinishedIds = computeUnfinishedTargetIds(currentState);
      const remainingTargets: BrainstormRemainingTarget[] = finalUnfinishedIds
        .filter((id) => postActiveById.has(id))
        .map((id) => ({
          nodeId: id,
          title: postActiveById.get(id)?.title ?? plannedTargetTitleById.get(id) ?? id,
        }));

      const crossLinkCount = currentState.edges.filter(
        (e) => e.deletedAt === null && e.kind === "cross_link",
      ).length;

      // P1-9: Count ONLY steps with status === "done" OR status === "partial" that applied >= 1 effective mutation
      const stepsCompletedCount = countEffectiveCompletedSteps(completedStepSummaries);
      const stepsPlannedCount = Math.max(planSteps.length, stepsCompletedCount, 1);

      const summaryBaseForHonesty: BrainstormAppliedSummary = {
        ...finalized.summary,
        skippedOps: mergedSkipped.length,
        skipped: mergedSkipped,
        stepsCompleted: stepsCompletedCount,
        stepsPlanned: stepsPlannedCount,
        truncated: anyTruncated,
        ...(anyIntentDriftDetected ? { intentDriftDetected: true } : {}),
        ...(remainingTargets.length > 0 ? { remainingTargets } : {}),
        ...(completedStepSummaries.length > 0 ? { stepSummaries: completedStepSummaries } : {}),
      };

      const postTurnLeafSet = new Set(postTurnSnapshot.leafNodeIds);
      let enrichedLeafNodesCount = 0;
      for (const nid of updatedInThisTurn) {
        const node = postActiveById.get(nid);
        if (!node || !postTurnLeafSet.has(nid)) {
          continue;
        }
        const beforeContent = initialBodyContentByNodeId.get(nid) ?? "";
        const afterContent = node.content.trim();
        if (afterContent.length > 0 && afterContent !== beforeContent) {
          enrichedLeafNodesCount += 1;
        }
      }

      const baseFactSummary = buildHonestTurnFactSummary(summaryBaseForHonesty, {
        intent,
        status: terminalStatus,
        stopReason: finalStopReason,
        ...(createdCrossLinksInTurn > 0 ? { createdCrossLinks: createdCrossLinksInTurn } : {}),
        ...(enrichedLeafNodesCount > 0 ? { enrichedLeafNodes: enrichedLeafNodesCount } : {}),
        ...(lastStepBulletHoardingUnresolved ? { bulletHoardingUnresolved: true } : {}),
        ...(errorMessage !== undefined ? { errorMessage } : {}),
      });
      const isPureSpatialTurn =
        terminalStatus === "completed" &&
        customSpatialLayoutAppliedInTurn &&
        spatialMovedNodeIdsInTurn.size > 0 &&
        summaryBaseForHonesty.createdNodes === 0 &&
        summaryBaseForHonesty.updatedNodes === 0 &&
        summaryBaseForHonesty.deletedNodes === 0 &&
        summaryBaseForHonesty.createdEdges === 0 &&
        summaryBaseForHonesty.deletedEdges === 0;
      const factSummary = isPureSpatialTurn
        ? `完成：已重新排布 ${spatialMovedNodeIdsInTurn.size} 个节点，可随时按 ⌘Z 一步撤回。`
        : baseFactSummary;

      const isPureQa =
        terminalStatus === "completed" &&
        intent === "fast_path" &&
        !customSpatialLayoutAppliedInTurn &&
        appliedOps.length === 0 &&
        mergedSkipped.length === 0 &&
        !anyTruncated &&
        !anyIntentDriftDetected &&
        remainingTargets.length === 0;

      // P2-2: Monotonic supplement character budget strictly derived from factSummary.length
      const honestSupplement = sanitizeModelSupplement(
        latestNonEmptyRawChatText,
        summaryBaseForHonesty,
        {
          isPureQa,
          factSummaryLength: factSummary.length,
        },
      );

      // P1-10: Also derive actionable suggestedNextActions on terminalStatus === "error"
      const suggestedNextActions = deriveSuggestedNextActions(
        summaryBaseForHonesty,
        postTurnSnapshot,
        {
          crossLinkCount,
          intent,
          status: terminalStatus,
          stopReason: finalStopReason,
          ...(lastStepBulletHoardingUnresolved ? { bulletHoardingUnresolved: true } : {}),
          isPureQa,
        },
      );

      const finalSummary: BrainstormAppliedSummary = {
        ...summaryBaseForHonesty,
        ...(factSummary.length > 0 ? { factSummary: redactPlaintextSecrets(factSummary) } : {}),
        ...(honestSupplement.length > 0
          ? { honestSupplement: redactPlaintextSecrets(honestSupplement) }
          : {}),
        ...(suggestedNextActions.length > 0 ? { suggestedNextActions } : {}),
      };

      // P1-8: Redact plaintext secrets from finalChatText before saving assistantChatMessage
      const rawFinalChatText = isPureQa
        ? latestNonEmptyRawChatText
        : factSummary.length > 0 && honestSupplement.length > 0
          ? `${factSummary}\n${honestSupplement}`
          : factSummary || honestSupplement;
      const finalChatText = redactPlaintextSecrets(rawFinalChatText);

      const finishedAt = Math.max(startedAt + 1, this.now());
      const assistantChatMessage = clampChatMessageToBounds(
        createChatMessage({
          id: assistantMessageId,
          workspaceId: targetWorkspaceId,
          role: "assistant",
          content: finalChatText,
          opsJson: appliedOps.length > 0 ? JSON.stringify(appliedOps) : null,
          referencedNodeIds,
          appliedSummaryJson: JSON.stringify(finalSummary),
          model,
          createdAt: finishedAt,
          updatedAt: finishedAt,
        }),
      );

      // P0-3: If discarded (workspace deleted / clear-local-data / reset-demo), skip ALL persistence,
      // stack writes, and outgoing events cleanly.
      if (active.discarded) {
        return {
          turnId,
          workspaceId: targetWorkspaceId,
          status: "aborted",
          model,
          isDemo,
          userMessage: userChatMessage,
          assistantMessage: assistantChatMessage,
          chatText: finalChatText,
          appliedOps,
          summary: finalSummary,
          ...(finishReason !== undefined ? { finishReason } : {}),
          undoEntry: null,
        };
      }

      let persistedUndoEntry: BrainstormTurnUndoEntry | null = null;
      await this.runSerializedForWorkspace(targetWorkspaceId, async () => {
        if (active.discarded) {
          return;
        }
        // P0-1 & R3 P1-1: Re-read live graph right before terminal persistence:
        // - Never revive nodes/edges (created or modified) that the user manually deleted mid-stream;
        //   keep AI-initiated soft deletes (deletedAt !== null) persisting normally.
        // - Skip persisting any node or edge whose live.updatedAt > aiWrittenUpdatedAt (user edited/dragged mid-stream).
        const liveGraph = this.getWorkspaceGraph(targetWorkspaceId);
        const liveNodeById = new Map((liveGraph?.nodes ?? []).map((n) => [n.id, n]));
        const liveEdgeById = new Map((liveGraph?.edges ?? []).map((e) => [e.id, e]));

        const manuallyDeletedNodeIds = new Set<string>();
        const nodesToPersist: CanvasNode[] = [];
        for (const nid of allTouchedNodeIds) {
          const node = aiWrittenNodeSnapshots.get(nid) ?? finalNodeById.get(nid);
          if (!node) {
            continue;
          }
          const liveNode = liveNodeById.get(nid);
          if (
            node.deletedAt === null &&
            liveGraph !== undefined &&
            (!liveNode || liveNode.deletedAt !== null)
          ) {
            manuallyDeletedNodeIds.add(nid);
            continue;
          }
          const aiUpdatedAt = aiWrittenNodeUpdatedAt.get(nid);
          if (
            externallyModifiedNodeIds.has(nid) ||
            (liveNode && aiUpdatedAt !== undefined && liveNode.updatedAt > aiUpdatedAt)
          ) {
            continue;
          }
          nodesToPersist.push(node);
        }

        const manuallyDeletedEdgeIds = new Set<string>();
        const edgesToPersist: CanvasEdge[] = [];
        for (const eid of allTouchedEdgeIds) {
          const edge = aiWrittenEdgeSnapshots.get(eid) ?? finalEdgeById.get(eid);
          if (!edge) {
            continue;
          }
          const liveEdge = liveEdgeById.get(eid);
          if (
            edge.deletedAt === null &&
            liveGraph !== undefined &&
            (!liveEdge || liveEdge.deletedAt !== null)
          ) {
            manuallyDeletedEdgeIds.add(eid);
            continue;
          }
          const aiUpdatedAt = aiWrittenEdgeUpdatedAt.get(eid);
          if (liveEdge && aiUpdatedAt !== undefined && liveEdge.updatedAt > aiUpdatedAt) {
            continue;
          }
          edgesToPersist.push(edge);
        }

        if (liveGraph !== undefined) {
          for (const createdNid of fullUndoEntry.createdNodeIds) {
            const liveNode = liveNodeById.get(createdNid);
            if (!liveNode || liveNode.deletedAt !== null) {
              manuallyDeletedNodeIds.add(createdNid);
            }
          }
          for (const createdEid of fullUndoEntry.createdEdgeIds) {
            const liveEdge = liveEdgeById.get(createdEid);
            if (!liveEdge || liveEdge.deletedAt !== null) {
              manuallyDeletedEdgeIds.add(createdEid);
            }
          }
          if (fullUndoEntry.previousPinned !== undefined) {
            for (const pinnedNid of Object.keys(fullUndoEntry.previousPinned)) {
              const liveNode = liveNodeById.get(pinnedNid);
              if (!liveNode || liveNode.deletedAt !== null) {
                manuallyDeletedNodeIds.add(pinnedNid);
              }
            }
          }
        }

        const sanitizedUndoEntry: BrainstormTurnUndoEntry =
          manuallyDeletedNodeIds.size === 0 && manuallyDeletedEdgeIds.size === 0
            ? fullUndoEntry
            : (() => {
                const nextCreatedNodeIds = fullUndoEntry.createdNodeIds.filter(
                  (id) => !manuallyDeletedNodeIds.has(id),
                );
                const nextCreatedEdgeIds = fullUndoEntry.createdEdgeIds.filter(
                  (id) => !manuallyDeletedEdgeIds.has(id),
                );
                const nextCreatedNodesSnapshot: Record<string, CanvasNode> = {};
                for (const [id, snap] of Object.entries(fullUndoEntry.createdNodesSnapshot)) {
                  if (!manuallyDeletedNodeIds.has(id)) {
                    nextCreatedNodesSnapshot[id] = snap;
                  }
                }
                const nextCreatedEdgesSnapshot: Record<string, CanvasEdge> = {};
                for (const [id, snap] of Object.entries(fullUndoEntry.createdEdgesSnapshot)) {
                  if (!manuallyDeletedEdgeIds.has(id)) {
                    nextCreatedEdgesSnapshot[id] = snap;
                  }
                }
                const nextPreviousNodes: Record<string, CanvasNode> = {};
                for (const [id, snap] of Object.entries(fullUndoEntry.previousNodes)) {
                  if (!manuallyDeletedNodeIds.has(id)) {
                    nextPreviousNodes[id] = snap;
                  }
                }
                const nextAfterNodes: Record<string, CanvasNode> = {};
                for (const [id, snap] of Object.entries(fullUndoEntry.afterNodes)) {
                  if (!manuallyDeletedNodeIds.has(id)) {
                    nextAfterNodes[id] = snap;
                  }
                }
                const nextPreviousEdges: Record<string, CanvasEdge> = {};
                for (const [id, snap] of Object.entries(fullUndoEntry.previousEdges)) {
                  if (!manuallyDeletedEdgeIds.has(id)) {
                    nextPreviousEdges[id] = snap;
                  }
                }
                const nextAfterEdges: Record<string, CanvasEdge> = {};
                for (const [id, snap] of Object.entries(fullUndoEntry.afterEdges)) {
                  if (!manuallyDeletedEdgeIds.has(id)) {
                    nextAfterEdges[id] = snap;
                  }
                }
                let nextPreviousPinned: Record<string, boolean> | undefined;
                if (fullUndoEntry.previousPinned !== undefined) {
                  const filtered: Record<string, boolean> = {};
                  for (const [id, val] of Object.entries(fullUndoEntry.previousPinned)) {
                    if (!manuallyDeletedNodeIds.has(id)) {
                      filtered[id] = val;
                    }
                  }
                  if (Object.keys(filtered).length > 0) {
                    nextPreviousPinned = filtered;
                  }
                }
                let nextAfterPinned: Record<string, boolean> | undefined;
                if (fullUndoEntry.afterPinned !== undefined) {
                  const filtered: Record<string, boolean> = {};
                  for (const [id, val] of Object.entries(fullUndoEntry.afterPinned)) {
                    if (!manuallyDeletedNodeIds.has(id)) {
                      filtered[id] = val;
                    }
                  }
                  if (Object.keys(filtered).length > 0) {
                    nextAfterPinned = filtered;
                  }
                }
                const {
                  previousPinned: _droppedPrevPinned,
                  afterPinned: _droppedAfterPinned,
                  ...restFullUndoEntry
                } = fullUndoEntry;
                return {
                  ...restFullUndoEntry,
                  createdNodeIds: nextCreatedNodeIds,
                  createdEdgeIds: nextCreatedEdgeIds,
                  createdNodesSnapshot: nextCreatedNodesSnapshot,
                  createdEdgesSnapshot: nextCreatedEdgesSnapshot,
                  previousNodes: nextPreviousNodes,
                  afterNodes: nextAfterNodes,
                  previousEdges: nextPreviousEdges,
                  afterEdges: nextAfterEdges,
                  ...(nextPreviousPinned !== undefined
                    ? { previousPinned: nextPreviousPinned }
                    : {}),
                  ...(nextAfterPinned !== undefined ? { afterPinned: nextAfterPinned } : {}),
                };
              })();

        // Single atomic terminal batch persistence + at most 1 Outbox sync push!
        await this.persistGraphDeltaAndChat(nodesToPersist, edgesToPersist, [
          userChatMessage,
          assistantChatMessage,
        ]);

        if (!active.discarded && hasGraphMutations(sanitizedUndoEntry)) {
          const stack = this.undoStacks.get(targetWorkspaceId) ?? [];
          stack.push(sanitizedUndoEntry);
          this.undoStacks.set(targetWorkspaceId, stack);
          this.redoStacks.delete(targetWorkspaceId);
          persistedUndoEntry = sanitizedUndoEntry;
        }
      });

      // Release active turn BEFORE emitting terminal event so listeners (like flushDeferredHydration)
      // immediately see empty getProtectedSyncIds() and non-streaming state!
      releaseActiveTurn();

      const result: BrainstormTurnResult = {
        turnId,
        workspaceId: targetWorkspaceId,
        status: active.discarded ? "aborted" : terminalStatus,
        model,
        isDemo,
        mode: active.mode,
        ...(active.mode === "explore"
          ? {
              explorePhase: active.exploreState.phase,
              exploreProgressSteps: active.exploreState.progressSteps.map((s) => ({ ...s })),
              exploreConvergenceSummary: active.exploreState.convergenceSummary,
            }
          : {}),
        ...(customSpatialLayoutAppliedInTurn ? { spatialRearranged: true } : {}),
        ...(turnPinnedAfter.size > 0 ? { pinnedUpdates: new Map(turnPinnedAfter) } : {}),
        userMessage: userChatMessage,
        assistantMessage: assistantChatMessage,
        chatText: finalChatText,
        appliedOps,
        summary: finalSummary,
        ...(finishReason !== undefined ? { finishReason } : {}),
        undoEntry: persistedUndoEntry,
        ...(turnAutoLayoutMovedPositions !== undefined
          ? { layoutMovedPositions: turnAutoLayoutMovedPositions }
          : {}),
        ...(turnAutoLayoutPreviousPositions !== undefined
          ? { layoutPreviousPositions: turnAutoLayoutPreviousPositions }
          : {}),
        ...(errorCode !== undefined ? { errorCode } : {}),
        ...(errorMessage !== undefined ? { errorMessage } : {}),
      };

      if (!active.discarded) {
        if (terminalStatus === "completed") {
          emitIfNotDiscarded({
            type: "turn_completed",
            workspaceId: targetWorkspaceId,
            turnId,
            result,
          });
        } else if (terminalStatus === "aborted") {
          emitIfNotDiscarded({
            type: "turn_aborted",
            workspaceId: targetWorkspaceId,
            turnId,
            result,
          });
        } else {
          emitIfNotDiscarded({
            type: "turn_error",
            workspaceId: targetWorkspaceId,
            turnId,
            ...(errorCode !== undefined ? { errorCode } : {}),
            errorMessage: errorMessage ?? "Brainstorm stream failed",
            result,
          });
        }
      }

      return result;
    } finally {
      // P0-2: Guarantee activeTurns & protectedSyncIds cleanup on EVERY exception path!
      releaseActiveTurn();
    }
  }

  private async updateChatMessageUndoneFlag(
    chatMessageId: string | undefined,
    undone: boolean,
    partialSkippedCount?: number,
  ): Promise<ChatMessage | null> {
    if (!chatMessageId) {
      return null;
    }
    const existing = await this.storage.getEntity("chat_messages", chatMessageId);
    if (!existing || existing.deleted_at !== null) {
      return null;
    }
    const domain = syncChatMessageRecordToDomain(existing);
    let summaryObj: Record<string, unknown> = {};
    if (domain.appliedSummaryJson) {
      try {
        const parsed = JSON.parse(domain.appliedSummaryJson);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          summaryObj = { ...(parsed as Record<string, unknown>) };
        }
      } catch {
        summaryObj = {};
      }
    }
    summaryObj.undone = undone;
    if (undone && partialSkippedCount !== undefined && partialSkippedCount > 0) {
      summaryObj.partialUndoSkippedCount = partialSkippedCount;
    } else if (!undone) {
      delete summaryObj.partialUndoSkippedCount;
    }
    const updatedAt = nextMonotonicTimestamp(this.now(), domain.updatedAt);
    return clampChatMessageToBounds({
      ...domain,
      appliedSummaryJson: JSON.stringify(summaryObj),
      updatedAt,
    });
  }

  private remapStacksForWorkspace(
    workspaceId: string,
    nodeIdMap: Readonly<Record<string, string>>,
    edgeIdMap: Readonly<Record<string, string>>,
    postState: GraphOpsState,
  ): void {
    this.remapWorkspaceUndoRedoStacks(workspaceId, nodeIdMap, edgeIdMap, postState);
  }

  /**
   * Atomically undoes the latest (or specified `turnId`) Brainstorm turn for `workspaceId`,
   * enforcing `skipExternallyModified: true`, tombstone-safe fresh UUID allocation, stack-wide
   * ID/timestamp remapping, `applied_summary_json.undone = true`, and 1 atomic sync push.
   */
  async undoTurn(workspaceId: string, turnId?: string): Promise<BrainstormUndoRedoOutcome | null> {
    return this.runSerializedForWorkspace(workspaceId, async () => {
      if (this.activeTurns.has(workspaceId)) {
        return null;
      }
      const stack = this.undoStacks.get(workspaceId);
      if (!stack || stack.length === 0) {
        return null;
      }

      const idx =
        turnId !== undefined ? stack.findIndex((e) => e.turnId === turnId) : stack.length - 1;
      if (idx < 0) {
        return null;
      }
      const entry = stack[idx];
      if (!entry) {
        return null;
      }

      const beforeGraph = this.getWorkspaceGraph(workspaceId) ?? { nodes: [], edges: [] };
      const beforeState: GraphOpsState = {
        workspaceId,
        nodes: beforeGraph.nodes,
        edges: beforeGraph.edges,
      };

      const undoResult = undoBrainstormTurn(beforeState, entry, {
        now: this.now,
        generateId: (prefix) => this.generateId(prefix),
        skipExternallyModified: true,
      });

      const { changedNodes, changedEdges } = diffGraphEntities(beforeGraph, {
        nodes: undoResult.state.nodes,
        edges: undoResult.state.edges,
      });
      const undoPinnedCount = undoResult.pinnedUpdates
        ? Object.keys(undoResult.pinnedUpdates).length
        : 0;

      // P1-11 & R3 P1-4: If skipExternallyModified skipped EVERY entity (0 actual changes applied),
      // keep appliedSummary.undone = false and do NOT push to redoStack, BUT remove the permanently
      // un-undoable entry from undoStack so earlier untouched turns underneath are NOT deadlocked!
      if (changedNodes.length === 0 && changedEdges.length === 0 && undoPinnedCount === 0) {
        stack.splice(idx, 1);
        return {
          workspaceId,
          turnId: entry.turnId,
          ...(entry.chatMessageId !== undefined ? { chatMessageId: entry.chatMessageId } : {}),
          partial: undoResult.partial,
          noChangesApplied: true,
          skippedModifiedNodeIds: undoResult.skippedModifiedNodeIds,
          nodeIdMap: undoResult.restoredNodeIdMap,
          edgeIdMap: undoResult.restoredEdgeIdMap,
        };
      }

      const updatedChatMsg = await this.updateChatMessageUndoneFlag(
        entry.chatMessageId,
        true,
        undoResult.skippedModifiedNodeIds.length,
      );

      // P1-2: Persist BEFORE mutating in-memory graph & stacks so storage failure leaves zero half-mutated state!
      await this.persistGraphDeltaAndChat(
        changedNodes,
        changedEdges,
        updatedChatMsg ? [updatedChatMsg] : [],
      );

      stack.splice(idx, 1);

      // Remap all remaining entries on BOTH undoStack and redoStack before pushing new redoEntry
      this.remapStacksForWorkspace(
        workspaceId,
        undoResult.restoredNodeIdMap,
        undoResult.restoredEdgeIdMap,
        undoResult.state,
      );

      const redoStack = this.redoStacks.get(workspaceId) ?? [];
      redoStack.push(undoResult.redoEntry);
      this.redoStacks.set(workspaceId, redoStack);

      this.applyWorkspaceGraph(workspaceId, {
        nodes: undoResult.state.nodes,
        edges: undoResult.state.edges,
      });

      if (undoResult.pinnedUpdates && undoPinnedCount > 0) {
        this.onApplyPinnedUpdates?.(workspaceId, new Map(Object.entries(undoResult.pinnedUpdates)));
      }

      this.emit({
        type: "turn_undone",
        workspaceId,
        turnId: entry.turnId,
        ...(entry.chatMessageId !== undefined ? { chatMessageId: entry.chatMessageId } : {}),
        undoResult,
      });

      return {
        workspaceId,
        turnId: entry.turnId,
        ...(entry.chatMessageId !== undefined ? { chatMessageId: entry.chatMessageId } : {}),
        partial: undoResult.partial,
        skippedModifiedNodeIds: undoResult.skippedModifiedNodeIds,
        nodeIdMap: undoResult.restoredNodeIdMap,
        edgeIdMap: undoResult.restoredEdgeIdMap,
        ...(undoResult.pinnedUpdates !== undefined
          ? { pinnedUpdates: undoResult.pinnedUpdates }
          : {}),
      };
    });
  }

  /**
   * Atomically redoes the latest (or specified `turnId`) undone Brainstorm turn for `workspaceId`,
   * enforcing `skipExternallyModified: true`, tombstone-safe fresh UUID allocation, stack-wide
   * ID/timestamp remapping, `applied_summary_json.undone = false`, and 1 atomic sync push.
   */
  async redoTurn(workspaceId: string, turnId?: string): Promise<BrainstormUndoRedoOutcome | null> {
    return this.runSerializedForWorkspace(workspaceId, async () => {
      if (this.activeTurns.has(workspaceId)) {
        return null;
      }
      const redoStack = this.redoStacks.get(workspaceId);
      if (!redoStack || redoStack.length === 0) {
        return null;
      }

      const idx =
        turnId !== undefined
          ? redoStack.findIndex((e) => e.turnId === turnId)
          : redoStack.length - 1;
      if (idx < 0) {
        return null;
      }
      const redoEntry = redoStack[idx];
      if (!redoEntry) {
        return null;
      }

      const beforeGraph = this.getWorkspaceGraph(workspaceId) ?? { nodes: [], edges: [] };
      const beforeState: GraphOpsState = {
        workspaceId,
        nodes: beforeGraph.nodes,
        edges: beforeGraph.edges,
      };

      const redoResult = redoBrainstormTurn(beforeState, redoEntry, {
        now: this.now,
        generateId: (prefix) => this.generateId(prefix),
        skipExternallyModified: true,
      });

      const { changedNodes, changedEdges } = diffGraphEntities(beforeGraph, {
        nodes: redoResult.state.nodes,
        edges: redoResult.state.edges,
      });
      const redoPinnedCount = redoResult.pinnedUpdates
        ? Object.keys(redoResult.pinnedUpdates).length
        : 0;

      // R3 P1-4: Mirror undoTurn's noChangesApplied guard in redoTurn so 100%-externally-modified
      // redo entries never flip appliedSummary.undone back to false or move back to undoStack!
      if (changedNodes.length === 0 && changedEdges.length === 0 && redoPinnedCount === 0) {
        return {
          workspaceId,
          turnId: redoEntry.turnId,
          ...(redoEntry.chatMessageId !== undefined
            ? { chatMessageId: redoEntry.chatMessageId }
            : {}),
          partial: redoResult.partial,
          noChangesApplied: true,
          skippedModifiedNodeIds: redoResult.skippedModifiedNodeIds,
          nodeIdMap: redoResult.redoNodeIdMap,
          edgeIdMap: redoResult.redoEdgeIdMap,
        };
      }

      const updatedChatMsg = await this.updateChatMessageUndoneFlag(redoEntry.chatMessageId, false);

      // P1-2: Persist BEFORE mutating in-memory graph & stacks so storage failure leaves zero half-mutated state!
      await this.persistGraphDeltaAndChat(
        changedNodes,
        changedEdges,
        updatedChatMsg ? [updatedChatMsg] : [],
      );

      redoStack.splice(idx, 1);

      this.remapStacksForWorkspace(
        workspaceId,
        redoResult.redoNodeIdMap,
        redoResult.redoEdgeIdMap,
        redoResult.state,
      );

      const undoStack = this.undoStacks.get(workspaceId) ?? [];
      undoStack.push(redoResult.undoEntry);
      this.undoStacks.set(workspaceId, undoStack);

      this.applyWorkspaceGraph(workspaceId, {
        nodes: redoResult.state.nodes,
        edges: redoResult.state.edges,
      });

      if (redoResult.pinnedUpdates && redoPinnedCount > 0) {
        this.onApplyPinnedUpdates?.(workspaceId, new Map(Object.entries(redoResult.pinnedUpdates)));
      }

      this.emit({
        type: "turn_redone",
        workspaceId,
        turnId: redoEntry.turnId,
        ...(redoEntry.chatMessageId !== undefined
          ? { chatMessageId: redoEntry.chatMessageId }
          : {}),
        redoResult,
      });

      return {
        workspaceId,
        turnId: redoEntry.turnId,
        ...(redoEntry.chatMessageId !== undefined
          ? { chatMessageId: redoEntry.chatMessageId }
          : {}),
        partial: redoResult.partial,
        skippedModifiedNodeIds: redoResult.skippedModifiedNodeIds,
        nodeIdMap: redoResult.redoNodeIdMap,
        edgeIdMap: redoResult.redoEdgeIdMap,
        ...(redoResult.pinnedUpdates !== undefined
          ? { pinnedUpdates: redoResult.pinnedUpdates }
          : {}),
      };
    });
  }
}
