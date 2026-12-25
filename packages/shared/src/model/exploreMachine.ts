import type {
  AgentExecutionMode,
  ExploreClarifyQuestion,
  ExploreClarifySubmission,
  ExploreConvergenceSummary,
  ExplorePhase,
  ExploreProgressStep,
  UserSteeringMessage,
} from "./agentTools.js";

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
    }
  | { readonly type: "steering_enqueued"; readonly message: UserSteeringMessage }
  | { readonly type: "steering_consumed"; readonly messageIds: readonly string[] }
  | { readonly type: "execution_finished" }
  | { readonly type: "critic_started" }
  | { readonly type: "critic_finished"; readonly summary?: ExploreConvergenceSummary }
  | { readonly type: "converged"; readonly summary?: ExploreConvergenceSummary }
  | { readonly type: "abort" };

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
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
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 */
export function transitionExploreMachine(
  state: ExploreMachineState,
  _event: ExploreMachineEvent,
  _config?: Partial<ExploreLoopFuseConfig>,
): ExploreMachineState {
  return state;
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 */
export function shouldTriggerExploreCritic(
  _state: ExploreMachineState,
  _config?: Partial<ExploreLoopFuseConfig>,
): boolean {
  return false;
}

/**
 * Stage 0 contract stub (implemented by Stage 1 Lane D).
 */
export function recordExploreToolSignature(
  state: ExploreMachineState,
  _toolName: string,
  _canonicalArgs: string,
  _config?: Partial<ExploreLoopFuseConfig>,
): ExploreMachineState {
  return state;
}
