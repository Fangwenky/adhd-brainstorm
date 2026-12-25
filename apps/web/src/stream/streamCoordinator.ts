import {
  type AdapterKind,
  type AdapterRuntimeContext,
  buildPromptMessages,
  composeMarkdownDoc,
  createStructuredOutputParser,
  deriveSummary,
  type IncludedCrossLinkNode,
  isNoteLikeKind,
  isValidTableJson,
  type KeyPointsSource,
  type ModelAdapter,
  STRUCTURED_DETAIL_MARKER,
  STRUCTURED_OUTPUT_SYSTEM_PROMPT,
  STRUCTURED_POINTS_MARKER,
  type StreamErrorCode,
  type StreamRequest,
  type StreamUsageStats,
  type StructuredOutputParser,
  type StructuredParserPhase,
  type SyncNodeRecord,
  type SyncProviderProfileRecord,
  serializeTableToMarkdown,
  summarizeTableData,
  type TableData,
} from "@adhd-brainstorm/shared";
import { asNonNegativeInt, sanitizeErrorMessage } from "../adapters/model/common.js";
import { createDefaultWebModelAdapters } from "../adapters/model/index.js";
import {
  formatClockLabel,
  generateStorageId,
  parseStoredAiNodeMeta,
  type StorageAdapter,
  type StoredAiNodeMeta,
  syncEdgeRecordToCanvasEdge,
  syncNodeRecordToCanvasNode,
  syncProviderProfileToDomain,
} from "../adapters/storage.js";
import type { SyncEngine } from "../sync/syncEngine.js";
import { parseAiTableMarkdown } from "./tableSanitizer.js";

export const DEFAULT_MAX_CONCURRENT_STREAMS = 6;
export const DEFAULT_MAX_LOCAL_CLI_STREAMS = 3;
export const DEFAULT_CHECKPOINT_INTERVAL_MS = 1_000;

export const TABLE_GENERATION_SYSTEM_PROMPT = [
  "Output ONLY a clean GitHub Flavored Markdown (GFM) pipe table with a header row, a delimiter row (`| --- | --- |`), and concise data rows.",
  "Do not wrap the table in code fences and do not add explanatory prose before or after the table.",
].join(" ");

export interface StartBranchStreamInput {
  readonly nodeId: string;
  readonly profileId: string;
  readonly requestId?: string;
  readonly model?: string;
  readonly prompt?: string;
  readonly systemPrompt?: string;
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly maxContextChars?: number;
  readonly maxAncestorDepth?: number;
  readonly includeCrossLinks?: boolean;
  readonly maxCrossLinkNodes?: number;
  readonly proxyUrl?: string;
  /** Enables Plan-A single-pass structured key points + Markdown output (defaults to `true`). */
  readonly enableStructuredSummary?: boolean;
  /** Enables provider prompt caching pass-through (defaults to `true`). */
  readonly enablePromptCache?: boolean;
}

export interface StreamUsageSummary extends StreamUsageStats {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cacheReadInputTokens?: number;
  readonly cacheCreationInputTokens?: number;
}

export type StreamMode = "table" | "note" | "ai_branch";

function resolveStreamMode(kind: SyncNodeRecord["kind"] | undefined): StreamMode {
  if (kind === "table") {
    return "table";
  }
  if (kind === "note") {
    return "note";
  }
  return "ai_branch";
}

export interface StreamJobResult {
  readonly requestId: string;
  readonly nodeId: string;
  readonly streamMode: StreamMode;
  readonly status: "completed" | "aborted" | "error";
  readonly content: string;
  readonly thinking: string;
  readonly keyPoints?: readonly string[];
  readonly keyPointsSource?: KeyPointsSource;
  readonly table?: TableData;
  readonly includedCrossLinkNodes?: readonly IncludedCrossLinkNode[];
  readonly timestampLabel?: string;
  readonly completedAt?: number;
  readonly errorCode?: StreamErrorCode;
  readonly errorMessage?: string;
  readonly retryable?: boolean;
  readonly usage?: StreamUsageSummary;
  /** True when aborted specifically because a newer resend superseded this run (skips D1 outbox). */
  readonly superseded?: boolean;
}

export interface AbortStreamOptions {
  readonly skipOutbox?: boolean;
}

export interface StreamJobHandle {
  readonly requestId: string;
  readonly nodeId: string;
  readonly done: Promise<StreamJobResult>;
  abort(): boolean;
}

export type StreamCoordinatorEvent =
  | {
      readonly type: "queued";
      readonly nodeId: string;
      readonly requestId: string;
      readonly streamMode: StreamMode;
    }
  | {
      readonly type: "start";
      readonly nodeId: string;
      readonly requestId: string;
      readonly streamMode: StreamMode;
      readonly model: string;
      readonly startedAt: number;
    }
  | {
      readonly type: "delta";
      readonly nodeId: string;
      readonly requestId: string;
      readonly streamMode: StreamMode;
      readonly delta: string;
      readonly content: string;
      readonly keyPoints?: readonly string[];
      readonly keyPointsSource?: KeyPointsSource;
      readonly structuredPhase?: StructuredParserPhase;
      readonly table?: TableData;
    }
  | {
      readonly type: "thinking";
      readonly nodeId: string;
      readonly requestId: string;
      readonly streamMode: StreamMode;
      readonly delta: string;
      readonly thinking: string;
    }
  | {
      readonly type: "usage";
      readonly nodeId: string;
      readonly requestId: string;
      readonly streamMode: StreamMode;
      readonly inputTokens?: number;
      readonly outputTokens?: number;
      readonly cacheReadInputTokens?: number;
      readonly cacheCreationInputTokens?: number;
    }
  | {
      readonly type: "terminal";
      readonly streamMode: StreamMode;
      readonly result: StreamJobResult;
    };

export type StreamCoordinatorListener = (event: StreamCoordinatorEvent) => void;

export interface StreamCoordinatorOptions {
  readonly storage: StorageAdapter;
  readonly adapters?: ReadonlyMap<AdapterKind, ModelAdapter>;
  readonly syncEngine?: Pick<SyncEngine, "flushNow">;
  readonly onRequestSyncPush?: () => Promise<void> | void;
  readonly maxConcurrent?: number;
  readonly maxLocalCliConcurrent?: number;
  readonly checkpointIntervalMs?: number;
  readonly resolveSecret?: (profileId: string) => Promise<string | null>;
  readonly proxyUrl?: string;
  readonly getProxyUrl?: () => string | undefined;
  readonly authToken?: string;
  readonly getAuthToken?: () => string | null;
  readonly getEnablePromptCache?: () => boolean;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly generateRequestId?: () => string;
}

interface InternalJob {
  readonly requestId: string;
  readonly input: StartBranchStreamInput;
  readonly profile: SyncProviderProfileRecord;
  readonly adapter: ModelAdapter;
  readonly model: string;
  readonly prompt: string;
  readonly controller: AbortController;
  readonly resolveDone: (result: StreamJobResult) => void;
  readonly donePromise: Promise<StreamJobResult>;
  readonly structuredParser: StructuredOutputParser | null;
  readonly manualKeyPoints: string[] | null;
  readonly isTableNode: boolean;
  readonly streamMode: StreamMode;
  readonly initialContent: string;
  status: "queued" | "streaming" | "completed" | "aborted" | "error";
  content: string;
  thinking: string;
  keyPoints: string[];
  keyPointsSource: KeyPointsSource | undefined;
  parsedTable: TableData | undefined;
  parsedTableLineCount: number;
  includedCrossLinkNodes: readonly IncludedCrossLinkNode[];
  usage: StreamUsageSummary | undefined;
  checkpointTimer: ReturnType<typeof setTimeout> | null;
  checkpointDirty: boolean;
  checkpointInFlight: Promise<void> | null;
  abortedBeforeStart: boolean;
  skipOutboxOnAbort: boolean;
}

function buildEffectiveSystemPrompt(
  userSystemPrompt: string | undefined,
  enableStructuredSummary: boolean,
): string | undefined {
  const trimmedUser = userSystemPrompt?.trim() ?? "";
  if (!enableStructuredSummary) {
    return trimmedUser.length > 0 ? trimmedUser : undefined;
  }
  if (trimmedUser.length === 0) {
    return STRUCTURED_OUTPUT_SYSTEM_PROMPT;
  }
  if (
    trimmedUser.includes(STRUCTURED_POINTS_MARKER) &&
    trimmedUser.includes(STRUCTURED_DETAIL_MARKER)
  ) {
    return trimmedUser;
  }
  return `${STRUCTURED_OUTPUT_SYSTEM_PROMPT}\n\n${trimmedUser}`;
}

function stringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Concurrent Multi-Model Streaming Coordinator (Planner §3.3).
 *
 * - Enforces configurable `maxConcurrent` slot pool (default 6, `local_cli` soft limit 3)
 *   with FIFO queuing and immediate dequeue on terminal state.
 * - Isolates per-node `AbortController` so aborting or failing one branch never disturbs siblings.
 * - Assembles prompt context via `@adhd-brainstorm/shared`'s `buildPromptMessages`.
 * - Throttles mid-stream local checkpoints every 1000ms with `skipOutbox: true` (0 D1 pushes).
 * - Triggers exactly 1 Sync Push on `completed` or `aborted` terminal state; preserves partial
 *   content + `StreamErrorCode` + original prompt on `error` for clean retry.
 */
export class StreamCoordinator {
  readonly #storage: StorageAdapter;
  readonly #adapters: ReadonlyMap<AdapterKind, ModelAdapter>;
  readonly #syncEngine?: Pick<SyncEngine, "flushNow">;
  readonly #onRequestSyncPush?: () => Promise<void> | void;
  readonly #maxConcurrent: number;
  readonly #maxLocalCliConcurrent: number;
  readonly #checkpointIntervalMs: number;
  readonly #resolveSecret: (profileId: string) => Promise<string | null>;
  readonly #defaultProxyUrl?: string;
  readonly #getProxyUrl?: () => string | undefined;
  readonly #authToken?: string;
  readonly #getAuthToken?: () => string | null;
  readonly #getEnablePromptCache?: () => boolean;
  readonly #fetchImpl?: typeof fetch;
  readonly #now: () => number;
  readonly #generateRequestId: () => string;

  readonly #activeJobs = new Map<string, InternalJob>();
  readonly #startingNodeIds = new Set<string>();
  readonly #abortedStartingNodeIds = new Set<string>();
  readonly #skipOutboxStartingNodeIds = new Set<string>();
  readonly #startingPromises = new Map<string, Promise<unknown>>();
  readonly #finalizingNodeIds = new Set<string>();
  readonly #finalizingPromiseByNodeId = new Map<string, Promise<void>>();
  readonly #inFlightRunPromises = new Set<Promise<void>>();
  readonly #finalizingPromises = new Set<Promise<void>>();
  readonly #queue: InternalJob[] = [];
  readonly #listeners = new Set<StreamCoordinatorListener>();
  #disposed = false;

  constructor(options: StreamCoordinatorOptions) {
    this.#storage = options.storage;
    this.#adapters = options.adapters ?? createDefaultWebModelAdapters();
    this.#syncEngine = options.syncEngine;
    this.#onRequestSyncPush = options.onRequestSyncPush;
    this.#maxConcurrent = Math.max(
      1,
      Math.floor(options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_STREAMS),
    );
    this.#maxLocalCliConcurrent = Math.max(
      1,
      Math.floor(options.maxLocalCliConcurrent ?? DEFAULT_MAX_LOCAL_CLI_STREAMS),
    );
    this.#checkpointIntervalMs = Math.max(
      1,
      Math.floor(options.checkpointIntervalMs ?? DEFAULT_CHECKPOINT_INTERVAL_MS),
    );
    this.#resolveSecret =
      options.resolveSecret ?? ((profileId: string) => this.#storage.getLocalSecret(profileId));
    this.#defaultProxyUrl = options.proxyUrl;
    this.#getProxyUrl = options.getProxyUrl;
    this.#authToken = options.authToken;
    this.#getAuthToken = options.getAuthToken;
    this.#getEnablePromptCache = options.getEnablePromptCache;
    this.#fetchImpl = options.fetchImpl;
    this.#now = options.now ?? (() => Date.now());
    this.#generateRequestId = options.generateRequestId ?? (() => generateStorageId("stream_req"));
  }

  subscribe(listener: StreamCoordinatorListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  getActiveNodeIds(): string[] {
    return Array.from(this.#activeJobs.keys());
  }

  getQueuedNodeIds(): string[] {
    return this.#queue.map((job) => job.input.nodeId);
  }

  getNodeStatus(nodeId: string): "queued" | "streaming" | null {
    if (this.#activeJobs.has(nodeId) || this.#finalizingNodeIds.has(nodeId)) {
      return "streaming";
    }
    if (
      this.#startingNodeIds.has(nodeId) ||
      this.#queue.some((job) => job.input.nodeId === nodeId)
    ) {
      return "queued";
    }
    return null;
  }

  async startBranchStream(input: StartBranchStreamInput): Promise<StreamJobHandle> {
    if (this.#disposed) {
      throw new Error("StreamCoordinator has been disposed.");
    }
    if (this.getNodeStatus(input.nodeId) !== null) {
      throw new Error(`Node "${input.nodeId}" already has an active or queued stream.`);
    }

    const requestId = input.requestId?.trim() || this.#generateRequestId();

    // Synchronously reserve nodeId across all setup awaits to prevent TOCTOU double-start races.
    this.#startingNodeIds.add(input.nodeId);
    const startupPromise = (async (): Promise<StreamJobHandle> => {
      try {
        const node = await this.#storage.getEntity("nodes", input.nodeId);
        if (this.#abortedStartingNodeIds.has(input.nodeId) || this.#disposed) {
          return await this.#finalizeStartingAbort({
            requestId,
            input,
            node,
            queuedWritten: false,
          });
        }
        if (!node || node.deleted_at !== null) {
          throw new RangeError(`Node "${input.nodeId}" was not found or is deleted.`);
        }
        if (node.kind !== "table" && !isNoteLikeKind(node.kind)) {
          throw new RangeError(
            `Node "${input.nodeId}" has kind "${node.kind}" which does not support AI streaming.`,
          );
        }

        const explicitPrompt = input.prompt?.trim() ?? "";
        const storedPrompt = node.prompt.trim();
        const prompt =
          explicitPrompt.length > 0
            ? explicitPrompt
            : storedPrompt.length > 0
              ? storedPrompt
              : isNoteLikeKind(node.kind)
                ? composeMarkdownDoc(node.title, node.content).trim()
                : "";
        if (prompt.length === 0) {
          throw new RangeError(`Node "${input.nodeId}" prompt must be non-empty.`);
        }

        const profile = await this.#storage.getEntity("provider_profiles", input.profileId);
        if (this.#abortedStartingNodeIds.has(input.nodeId) || this.#disposed) {
          return await this.#finalizeStartingAbort({
            requestId,
            input,
            node,
            prompt,
            profile,
            queuedWritten: false,
          });
        }
        if (!profile || profile.deleted_at !== null) {
          throw new RangeError(
            `Provider profile "${input.profileId}" was not found or is deleted.`,
          );
        }

        const adapter = this.#adapters.get(profile.adapter_kind);
        if (!adapter) {
          throw new RangeError(
            `No ModelAdapter registered for adapter_kind "${profile.adapter_kind}".`,
          );
        }

        const model = input.model?.trim() || profile.default_model;
        const prevMeta = parseStoredAiNodeMeta(node.ai_meta_json);
        const manualKeyPoints =
          prevMeta.keyPointsSource === "manual" && Array.isArray(prevMeta.keyPoints)
            ? [...prevMeta.keyPoints]
            : null;

        let resolveDone!: (result: StreamJobResult) => void;
        const donePromise = new Promise<StreamJobResult>((resolve) => {
          resolveDone = resolve;
        });

        // Persist queued state locally without triggering D1 push, resetting old output while preserving prompt
        // and any user-edited manual keyPoints (Planner §3.2 / §3.3).
        const queuedMeta: StoredAiNodeMeta = {
          providerId: profile.id,
          model,
          status: "queued",
          timestampLabel: "排队中",
          ...(manualKeyPoints !== null
            ? { keyPoints: [...manualKeyPoints], keyPointsSource: "manual" as const }
            : {}),
        };
        const isTableNode = node.kind === "table";
        const streamMode = resolveStreamMode(node.kind);
        await this.#storage.putEntity(
          "nodes",
          {
            ...node,
            prompt,
            ...(isTableNode ? {} : { content: "" }),
            ai_meta_json: JSON.stringify(queuedMeta),
          },
          { skipOutbox: true, now: this.#now() },
        );

        if (this.#abortedStartingNodeIds.has(input.nodeId) || this.#disposed) {
          return await this.#finalizeStartingAbort({
            requestId,
            input,
            node,
            prompt,
            profile,
            model,
            queuedWritten: true,
          });
        }

        const enableStructuredSummary = !isTableNode && input.enableStructuredSummary !== false;
        const job: InternalJob = {
          requestId,
          input,
          profile,
          adapter,
          model,
          prompt,
          controller: new AbortController(),
          resolveDone,
          donePromise,
          structuredParser: enableStructuredSummary ? createStructuredOutputParser() : null,
          manualKeyPoints,
          isTableNode,
          streamMode,
          initialContent: node.content,
          status: "queued",
          content: "",
          thinking: "",
          keyPoints: manualKeyPoints !== null ? [...manualKeyPoints] : [],
          keyPointsSource: manualKeyPoints !== null ? "manual" : undefined,
          parsedTable: undefined,
          parsedTableLineCount: 0,
          includedCrossLinkNodes: [],
          usage: undefined,
          checkpointTimer: null,
          checkpointDirty: false,
          checkpointInFlight: null,
          abortedBeforeStart: false,
          skipOutboxOnAbort: false,
        };

        // Enqueue before releasing #startingNodeIds so there is zero re-entrancy gap.
        this.#queue.push(job);
        this.#startingNodeIds.delete(input.nodeId);
        this.#abortedStartingNodeIds.delete(input.nodeId);
        this.#skipOutboxStartingNodeIds.delete(input.nodeId);
        this.#emit({
          type: "queued",
          nodeId: input.nodeId,
          requestId,
          streamMode,
        });
        this.#pumpQueue();

        return {
          requestId,
          nodeId: input.nodeId,
          done: donePromise,
          abort: () => this.abort(input.nodeId),
        };
      } finally {
        this.#startingNodeIds.delete(input.nodeId);
        this.#abortedStartingNodeIds.delete(input.nodeId);
        this.#skipOutboxStartingNodeIds.delete(input.nodeId);
      }
    })();

    this.#startingPromises.set(input.nodeId, startupPromise);
    void startupPromise.then(
      () => {
        if (this.#startingPromises.get(input.nodeId) === startupPromise) {
          this.#startingPromises.delete(input.nodeId);
        }
      },
      () => {
        if (this.#startingPromises.get(input.nodeId) === startupPromise) {
          this.#startingPromises.delete(input.nodeId);
        }
      },
    );
    return startupPromise;
  }

  /**
   * Retries a previously failed, aborted, or completed AI branch node without losing its original prompt.
   */
  async retry(
    nodeId: string,
    overrides: Partial<Omit<StartBranchStreamInput, "nodeId">> = {},
  ): Promise<StreamJobHandle> {
    const node = await this.#storage.getEntity("nodes", nodeId);
    if (!node || node.deleted_at !== null) {
      throw new RangeError(`Node "${nodeId}" was not found or is deleted.`);
    }
    const meta = parseStoredAiNodeMeta(node.ai_meta_json);
    const profileId = overrides.profileId ?? meta.providerId;
    if (!profileId || profileId.trim().length === 0) {
      throw new RangeError(`Cannot retry node "${nodeId}": no providerId recorded.`);
    }
    // When switching to a different profile without explicitly passing `model`, fall back to the
    // new profile's `default_model` instead of carrying over the old profile's model name.
    const switchedProfile =
      overrides.profileId !== undefined && overrides.profileId !== meta.providerId;
    return this.startBranchStream({
      nodeId,
      profileId,
      ...(overrides.model !== undefined
        ? { model: overrides.model }
        : !switchedProfile && meta.model
          ? { model: meta.model }
          : {}),
      ...(overrides.prompt !== undefined ? { prompt: overrides.prompt } : { prompt: node.prompt }),
      ...(overrides.systemPrompt !== undefined ? { systemPrompt: overrides.systemPrompt } : {}),
      ...(overrides.temperature !== undefined ? { temperature: overrides.temperature } : {}),
      ...(overrides.maxTokens !== undefined ? { maxTokens: overrides.maxTokens } : {}),
      ...(overrides.maxContextChars !== undefined
        ? { maxContextChars: overrides.maxContextChars }
        : {}),
      ...(overrides.maxAncestorDepth !== undefined
        ? { maxAncestorDepth: overrides.maxAncestorDepth }
        : {}),
      ...(overrides.includeCrossLinks !== undefined
        ? { includeCrossLinks: overrides.includeCrossLinks }
        : {}),
      ...(overrides.maxCrossLinkNodes !== undefined
        ? { maxCrossLinkNodes: overrides.maxCrossLinkNodes }
        : {}),
      ...(overrides.proxyUrl !== undefined ? { proxyUrl: overrides.proxyUrl } : {}),
      ...(overrides.enableStructuredSummary !== undefined
        ? { enableStructuredSummary: overrides.enableStructuredSummary }
        : {}),
      ...(overrides.enablePromptCache !== undefined
        ? { enablePromptCache: overrides.enablePromptCache }
        : {}),
    });
  }

  /**
   * Aborts a single node's stream (whether active or queued) without affecting any sibling streams.
   */
  abort(nodeId: string, options?: AbortStreamOptions): boolean {
    const skipOutbox = options?.skipOutbox === true;
    const active = this.#activeJobs.get(nodeId);
    if (active) {
      if (skipOutbox) {
        active.skipOutboxOnAbort = true;
      }
      active.controller.abort();
      return true;
    }

    const queueIndex = this.#queue.findIndex((job) => job.input.nodeId === nodeId);
    if (queueIndex !== -1) {
      const [queuedJob] = this.#queue.splice(queueIndex, 1);
      if (queuedJob) {
        if (skipOutbox) {
          queuedJob.skipOutboxOnAbort = true;
        }
        queuedJob.abortedBeforeStart = true;
        queuedJob.controller.abort();
        // Synchronously mark finalizing before async persistence so re-start is cleanly gated.
        this.#finalizingNodeIds.add(queuedJob.input.nodeId);
        const finalizePromise = this.#finalizeQueuedAbort(queuedJob);
        this.#finalizingPromises.add(finalizePromise);
        this.#finalizingPromiseByNodeId.set(queuedJob.input.nodeId, finalizePromise);
        void finalizePromise.finally(() => {
          this.#finalizingPromises.delete(finalizePromise);
          if (this.#finalizingPromiseByNodeId.get(queuedJob.input.nodeId) === finalizePromise) {
            this.#finalizingPromiseByNodeId.delete(queuedJob.input.nodeId);
          }
        });
        return true;
      }
    }

    if (this.#startingNodeIds.has(nodeId)) {
      this.#abortedStartingNodeIds.add(nodeId);
      if (skipOutbox) {
        this.#skipOutboxStartingNodeIds.add(nodeId);
      }
      return true;
    }

    return false;
  }

  /**
   * Aborts a single node's stream (if starting, queued, active, or finalizing) and awaits full
   * settlement so an immediate in-place resend can safely start a new stream on the same nodeId.
   */
  async abortAndWait(nodeId: string, options?: AbortStreamOptions): Promise<void> {
    while (true) {
      this.abort(nodeId, options);
      const pending: Promise<unknown>[] = [];
      const startP = this.#startingPromises.get(nodeId);
      if (startP) pending.push(startP);
      const activeJob = this.#activeJobs.get(nodeId);
      if (activeJob) pending.push(activeJob.donePromise);
      const finP = this.#finalizingPromiseByNodeId.get(nodeId);
      if (finP) pending.push(finP);
      if (pending.length === 0 && this.getNodeStatus(nodeId) === null) {
        return;
      }
      if (pending.length > 0) {
        await Promise.allSettled(pending);
      } else {
        await Promise.resolve();
      }
    }
  }

  abortAll(): void {
    for (const nodeId of this.#startingNodeIds) {
      this.#abortedStartingNodeIds.add(nodeId);
    }
    const queuedIds = this.#queue.map((j) => j.input.nodeId);
    for (const nodeId of queuedIds) {
      this.abort(nodeId);
    }
    for (const nodeId of Array.from(this.#activeJobs.keys())) {
      this.abort(nodeId);
    }
  }

  /**
   * Aborts all starting, queued, and active streams and awaits full settlement of every
   * in-flight startup, streaming, checkpoint, queued-abort, and terminal persistence promise
   * so no late stream write can land in storage after this method resolves.
   */
  async abortAllAndWait(): Promise<void> {
    while (true) {
      this.abortAll();
      const pending: Promise<unknown>[] = [
        ...this.#startingPromises.values(),
        ...this.#inFlightRunPromises,
        ...this.#finalizingPromises,
        ...Array.from(this.#activeJobs.values(), (job) => job.donePromise),
      ];
      if (pending.length === 0) {
        return;
      }
      await Promise.allSettled(pending);
      if (
        this.#startingNodeIds.size === 0 &&
        this.#startingPromises.size === 0 &&
        this.#queue.length === 0 &&
        this.#activeJobs.size === 0 &&
        this.#inFlightRunPromises.size === 0 &&
        this.#finalizingPromises.size === 0 &&
        this.#finalizingNodeIds.size === 0
      ) {
        return;
      }
    }
  }

  /**
   * Cleanly tears down the coordinator: aborts all queued/active streams, clears all checkpoint
   * timers, and removes all event subscribers.
   */
  dispose(): void {
    this.#disposed = true;
    this.abortAll();
    for (const job of this.#activeJobs.values()) {
      this.#clearCheckpointTimer(job);
      job.checkpointDirty = false;
    }
    for (const job of this.#queue) {
      this.#clearCheckpointTimer(job);
      job.checkpointDirty = false;
    }
    this.#listeners.clear();
  }

  #emit(event: StreamCoordinatorEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so one broken listener never skips siblings or coordinator lifecycle.
      }
    }
  }

  #activeLocalCliCount(): number {
    let count = 0;
    for (const job of this.#activeJobs.values()) {
      if (job.profile.adapter_kind === "local_cli") {
        count += 1;
      }
    }
    return count;
  }

  #canLaunchJob(job: InternalJob): boolean {
    if (this.#activeJobs.size >= this.#maxConcurrent) {
      return false;
    }
    if (
      job.profile.adapter_kind === "local_cli" &&
      this.#activeLocalCliCount() >= this.#maxLocalCliConcurrent
    ) {
      return false;
    }
    return true;
  }

  #pumpQueue(): void {
    while (this.#activeJobs.size < this.#maxConcurrent && this.#queue.length > 0) {
      const nextIndex = this.#queue.findIndex((job) => this.#canLaunchJob(job));
      if (nextIndex === -1) {
        break;
      }
      const [job] = this.#queue.splice(nextIndex, 1);
      if (!job || job.abortedBeforeStart) {
        continue;
      }
      this.#activeJobs.set(job.input.nodeId, job);
      const runPromise = this.#runJob(job);
      this.#inFlightRunPromises.add(runPromise);
      void runPromise.finally(() => {
        this.#inFlightRunPromises.delete(runPromise);
      });
    }
  }

  #resolveProxyUrl(overrideProxyUrl?: string): string | undefined {
    if (overrideProxyUrl !== undefined) {
      return overrideProxyUrl;
    }
    if (this.#getProxyUrl) {
      return this.#getProxyUrl();
    }
    return this.#defaultProxyUrl;
  }

  #resolveAuthToken(): string | undefined {
    if (this.#getAuthToken) {
      const token = this.#getAuthToken();
      if (typeof token === "string" && token.trim().length > 0) {
        return token.trim();
      }
      return undefined;
    }
    return this.#authToken;
  }

  async #sanitizeJobError(
    rawMessage: string,
    profileId: string,
    knownSecret: string | null,
    knownAuthToken?: string | null,
  ): Promise<string> {
    let secret = knownSecret;
    if (secret === null) {
      try {
        secret = await this.#resolveSecret(profileId);
      } catch {
        secret = null;
      }
    }
    return sanitizeErrorMessage(rawMessage, [
      secret,
      knownAuthToken,
      this.#resolveAuthToken(),
      this.#authToken,
    ]);
  }

  async #finalizeStartingAbort(params: {
    readonly requestId: string;
    readonly input: StartBranchStreamInput;
    readonly node: SyncNodeRecord | null;
    readonly prompt?: string;
    readonly profile?: SyncProviderProfileRecord | null;
    readonly model?: string;
    readonly queuedWritten: boolean;
  }): Promise<StreamJobHandle> {
    const { requestId, input, node, prompt, profile, model, queuedWritten } = params;
    const superseded = this.#skipOutboxStartingNodeIds.has(input.nodeId);
    const skipOutbox = this.#disposed || superseded;
    let shouldSync = false;
    let errorCode: StreamErrorCode | undefined;
    let errorMessage: string | undefined;
    let retryable: boolean | undefined;

    const nowMs = this.#now();
    const terminalTimestampLabel = formatClockLabel(nowMs);
    let preservedContent = node?.content ?? "";
    const initialMeta = node ? parseStoredAiNodeMeta(node.ai_meta_json) : null;
    let preservedManualKeyPoints: string[] | null =
      initialMeta?.keyPointsSource === "manual" && Array.isArray(initialMeta.keyPoints)
        ? [...initialMeta.keyPoints]
        : null;

    const isStreamableKind = node !== null && (node.kind === "table" || isNoteLikeKind(node.kind));
    const streamMode: StreamMode = resolveStreamMode(node?.kind);
    try {
      const latestNode = await this.#storage.getEntity("nodes", input.nodeId);
      if (
        isStreamableKind &&
        latestNode &&
        latestNode.deleted_at === null &&
        latestNode.kind === streamMode
      ) {
        const meta = parseStoredAiNodeMeta(latestNode.ai_meta_json);
        if (meta.keyPointsSource === "manual" && Array.isArray(meta.keyPoints)) {
          preservedManualKeyPoints = [...meta.keyPoints];
        }
        // Preserve pre-existing content (even if queued state temporarily cleared content to "").
        preservedContent = queuedWritten ? (node?.content ?? "") : latestNode.content;
        const resolvedProviderId = profile?.id ?? input.profileId;
        const resolvedModel =
          model ?? (input.model?.trim() || profile?.default_model || meta.model || "");
        const finalMeta: StoredAiNodeMeta = {
          providerId: resolvedProviderId,
          model: resolvedModel,
          status: "aborted",
          timestampLabel: terminalTimestampLabel,
          ...(preservedManualKeyPoints !== null
            ? { keyPoints: [...preservedManualKeyPoints], keyPointsSource: "manual" as const }
            : {}),
        };
        await this.#storage.putEntity(
          "nodes",
          {
            ...latestNode,
            prompt: prompt ?? input.prompt?.trim() ?? latestNode.prompt,
            content: preservedContent,
            ai_meta_json: JSON.stringify(finalMeta),
          },
          { skipOutbox, now: nowMs },
        );
        shouldSync = !skipOutbox;
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : "Failed to persist aborted stream.";
      errorCode = "PROVIDER_ERROR";
      errorMessage = await this.#sanitizeJobError(rawMsg, input.profileId, null);
      retryable = true;
      shouldSync = false;
    }

    const result: StreamJobResult = {
      requestId,
      nodeId: input.nodeId,
      streamMode,
      status: "aborted",
      content: preservedContent,
      thinking: "",
      ...(preservedManualKeyPoints !== null
        ? { keyPoints: [...preservedManualKeyPoints], keyPointsSource: "manual" as const }
        : {}),
      timestampLabel: terminalTimestampLabel,
      ...(superseded ? { superseded: true } : {}),
      ...(errorCode !== undefined ? { errorCode } : {}),
      ...(errorMessage !== undefined ? { errorMessage } : {}),
      ...(retryable !== undefined ? { retryable } : {}),
    };

    this.#emit({ type: "terminal", streamMode, result });
    if (shouldSync && !this.#disposed) {
      void this.#triggerSyncPush().catch(() => {});
    }

    return {
      requestId,
      nodeId: input.nodeId,
      done: Promise.resolve(result),
      abort: () => false,
    };
  }

  async #finalizeQueuedAbort(job: InternalJob): Promise<void> {
    this.#finalizingNodeIds.add(job.input.nodeId);
    job.status = "aborted";
    job.checkpointDirty = false;
    this.#clearCheckpointTimer(job);

    const superseded = job.skipOutboxOnAbort;
    const skipOutbox = this.#disposed || superseded;
    let shouldSync = false;
    let errorCode: StreamErrorCode | undefined;
    let errorMessage: string | undefined;
    let retryable: boolean | undefined;

    const nowMs = this.#now();
    const terminalTimestampLabel = formatClockLabel(nowMs);
    const streamMode: StreamMode = job.streamMode;
    let restoredContent = job.initialContent;

    try {
      const latestNode = await this.#storage.getEntity("nodes", job.input.nodeId);
      if (latestNode && latestNode.deleted_at === null && latestNode.kind === job.streamMode) {
        restoredContent = job.isTableNode ? latestNode.content : job.initialContent;
        const finalMeta: StoredAiNodeMeta = {
          providerId: job.profile.id,
          model: job.model,
          status: "aborted",
          timestampLabel: terminalTimestampLabel,
          ...(job.manualKeyPoints !== null
            ? { keyPoints: [...job.manualKeyPoints], keyPointsSource: "manual" as const }
            : {}),
        };
        await this.#storage.putEntity(
          "nodes",
          {
            ...latestNode,
            prompt: job.prompt,
            content: restoredContent,
            ai_meta_json: JSON.stringify(finalMeta),
          },
          { skipOutbox, now: nowMs },
        );
        shouldSync = !skipOutbox;
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : "Failed to persist aborted stream.";
      errorCode = "PROVIDER_ERROR";
      errorMessage = await this.#sanitizeJobError(rawMsg, job.profile.id, null);
      retryable = true;
      shouldSync = false;
    } finally {
      const result: StreamJobResult = {
        requestId: job.requestId,
        nodeId: job.input.nodeId,
        streamMode,
        status: "aborted",
        content: restoredContent,
        thinking: job.thinking,
        ...(job.manualKeyPoints !== null
          ? { keyPoints: [...job.manualKeyPoints], keyPointsSource: "manual" as const }
          : {}),
        timestampLabel: terminalTimestampLabel,
        ...(superseded ? { superseded: true } : {}),
        ...(errorCode !== undefined ? { errorCode } : {}),
        ...(errorMessage !== undefined ? { errorMessage } : {}),
        ...(retryable !== undefined ? { retryable } : {}),
      };
      try {
        this.#emit({ type: "terminal", streamMode, result });
      } finally {
        this.#finalizingNodeIds.delete(job.input.nodeId);
        if (shouldSync && !this.#disposed) {
          void this.#triggerSyncPush().catch(() => {});
        }
        job.resolveDone(result);
      }
    }
  }

  #scheduleCheckpoint(job: InternalJob): void {
    if (this.#disposed || job.status !== "streaming") {
      return;
    }
    job.checkpointDirty = true;
    if (job.checkpointTimer !== null) {
      return;
    }
    job.checkpointTimer = setTimeout(() => {
      job.checkpointTimer = null;
      if (this.#disposed || job.status !== "streaming" || !job.checkpointDirty) {
        return;
      }
      job.checkpointDirty = false;
      const writePromise = this.#persistStreamingCheckpoint(job)
        .catch(() => {})
        .finally(() => {
          if (job.checkpointInFlight === writePromise) {
            job.checkpointInFlight = null;
          }
          if (
            !this.#disposed &&
            job.status === "streaming" &&
            job.checkpointDirty &&
            job.checkpointTimer === null
          ) {
            this.#scheduleCheckpoint(job);
          }
        });
      job.checkpointInFlight = writePromise;
    }, this.#checkpointIntervalMs);
  }

  #clearCheckpointTimer(job: InternalJob): void {
    if (job.checkpointTimer !== null) {
      clearTimeout(job.checkpointTimer);
      job.checkpointTimer = null;
    }
  }

  async #persistStreamingCheckpoint(job: InternalJob): Promise<void> {
    if (this.#disposed || job.status !== "streaming") {
      return;
    }
    const latestNode = await this.#storage.getEntity("nodes", job.input.nodeId);
    if (
      this.#disposed ||
      !latestNode ||
      latestNode.deleted_at !== null ||
      job.status !== "streaming" ||
      latestNode.kind !== job.streamMode
    ) {
      return;
    }
    const streamingMeta: StoredAiNodeMeta = {
      providerId: job.profile.id,
      model: job.model,
      status: "streaming",
      timestampLabel: "生成中",
      ...(job.thinking.length > 0 ? { thinking: job.thinking } : {}),
      ...(job.keyPoints.length > 0 || job.manualKeyPoints !== null
        ? {
            keyPoints: [...job.keyPoints],
            ...(job.keyPointsSource !== undefined ? { keyPointsSource: job.keyPointsSource } : {}),
          }
        : {}),
      ...(job.usage !== undefined ? { usage: job.usage } : {}),
    };
    let tableCheckpointPatch: { table_json: string; summary: string; content: string } | null =
      null;
    if (job.isTableNode && job.parsedTable !== undefined) {
      const serializedTable = JSON.stringify(job.parsedTable);
      if (isValidTableJson(serializedTable)) {
        tableCheckpointPatch = {
          table_json: serializedTable,
          summary: summarizeTableData(job.parsedTable),
          content: serializeTableToMarkdown(job.parsedTable),
        };
      }
    }
    await this.#storage.putEntity(
      "nodes",
      {
        ...latestNode,
        prompt: job.prompt,
        ...(job.isTableNode
          ? (tableCheckpointPatch ?? {})
          : {
              content: job.content,
            }),
        ai_meta_json: JSON.stringify(streamingMeta),
      },
      { skipOutbox: true, now: this.#now() },
    );
  }

  async #triggerSyncPush(): Promise<void> {
    if (this.#syncEngine) {
      try {
        await this.#syncEngine.flushNow();
      } catch {
        // Sync failures are managed by SyncEngine backoff; never deadlock stream completion.
      }
    }
    if (this.#onRequestSyncPush) {
      try {
        await this.#onRequestSyncPush();
      } catch {
        // Callback errors must never leave dangling promises or block stream completion.
      }
    }
  }

  async #runJob(job: InternalJob): Promise<void> {
    job.status = "streaming";
    const streamMode: StreamMode = job.streamMode;
    let finishReason: "stop" | "length" | "aborted" = "stop";
    let errorCode: StreamErrorCode | undefined;
    let errorMessage: string | undefined;
    let retryable: boolean | undefined;
    let usage: StreamUsageSummary | undefined;
    let resolvedSecret: string | null = null;
    let resolvedAuthToken: string | null = null;

    const trackedResolveSecret = async (profileId: string): Promise<string | null> => {
      const value = await this.#resolveSecret(profileId);
      resolvedSecret = value;
      return value;
    };

    try {
      const targetNode = await this.#storage.getEntity("nodes", job.input.nodeId);
      if (!targetNode || targetNode.deleted_at !== null) {
        throw new RangeError(`Node "${job.input.nodeId}" no longer exists.`);
      }

      const [rawNodes, rawEdges] = await Promise.all([
        this.#storage.listEntities("nodes", { workspaceId: targetNode.workspace_id }),
        this.#storage.listEntities("edges", { workspaceId: targetNode.workspace_id }),
      ]);

      const canvasNodes = rawNodes.map((n) => syncNodeRecordToCanvasNode(n));
      const canvasEdges = rawEdges.map((e) => syncEdgeRecordToCanvasEdge(e));
      const enableStructuredSummary =
        !job.isTableNode && job.input.enableStructuredSummary !== false;
      const effectiveSystemPrompt = job.isTableNode
        ? job.input.systemPrompt?.trim() || TABLE_GENERATION_SYSTEM_PROMPT
        : buildEffectiveSystemPrompt(job.input.systemPrompt, enableStructuredSummary);
      const promptResult = buildPromptMessages(
        { nodes: canvasNodes, edges: canvasEdges },
        job.input.nodeId,
        {
          ...(job.input.maxAncestorDepth !== undefined
            ? { maxDepth: job.input.maxAncestorDepth }
            : {}),
          ...(job.input.maxContextChars !== undefined
            ? { maxContextChars: job.input.maxContextChars }
            : {}),
          ...(effectiveSystemPrompt !== undefined ? { systemPrompt: effectiveSystemPrompt } : {}),
          ...(!job.isTableNode ? { promptOverride: job.prompt } : {}),
          includeCrossLinks: job.input.includeCrossLinks ?? true,
          ...(job.input.maxCrossLinkNodes !== undefined
            ? { maxCrossLinkNodes: job.input.maxCrossLinkNodes }
            : {}),
        },
      );
      const messages = promptResult.messages;
      job.includedCrossLinkNodes = promptResult.includedCrossLinkNodes;
      if (job.isTableNode && messages.length > 0) {
        const lastIdx = messages.length - 1;
        const lastMsg = messages[lastIdx];
        if (lastMsg && lastMsg.role === "user") {
          const existingTableRef = lastMsg.content.trim();
          messages[lastIdx] = {
            role: "user",
            content:
              existingTableRef.length > 0
                ? `请根据以下要求生成或填充表格：\n${job.prompt}\n\n当前表格参考：\n${existingTableRef}`
                : `请根据以下要求生成表格：\n${job.prompt}`,
          };
        }
      }

      const profileDomain = syncProviderProfileToDomain(job.profile);
      const globalPromptCacheEnabled = this.#getEnablePromptCache
        ? this.#getEnablePromptCache()
        : true;
      const enablePromptCache =
        job.input.enablePromptCache ??
        (globalPromptCacheEnabled && profileDomain.config.enablePromptCache !== false);
      const streamReq: StreamRequest = {
        requestId: job.requestId,
        nodeId: job.input.nodeId,
        profileId: job.profile.id,
        model: job.model,
        messages,
        enablePromptCache,
        ...(job.input.temperature !== undefined ? { temperature: job.input.temperature } : {}),
        ...(job.input.maxTokens !== undefined ? { maxTokens: job.input.maxTokens } : {}),
        signal: job.controller.signal,
      };

      const resolvedProxyUrl = this.#resolveProxyUrl(job.input.proxyUrl);
      const proxyUrl = profileDomain.config.useProxy === true ? resolvedProxyUrl : undefined;
      const fallbackProxyUrl =
        profileDomain.config.useProxy !== true ? resolvedProxyUrl : undefined;
      const authToken = this.#resolveAuthToken();
      resolvedAuthToken = authToken ?? null;
      const runtime: AdapterRuntimeContext = {
        profile: profileDomain,
        resolveSecret: trackedResolveSecret,
        ...(proxyUrl !== undefined ? { proxyUrl } : {}),
        ...(fallbackProxyUrl !== undefined ? { fallbackProxyUrl } : {}),
        ...(authToken !== undefined ? { authToken } : {}),
        ...(this.#fetchImpl !== undefined ? { fetchImpl: this.#fetchImpl } : {}),
      };

      for await (const chunk of job.adapter.stream(streamReq, runtime)) {
        switch (chunk.type) {
          case "start":
            this.#emit({
              type: "start",
              nodeId: job.input.nodeId,
              requestId: job.requestId,
              streamMode,
              model: chunk.model,
              startedAt: chunk.startedAt,
            });
            break;
          case "delta": {
            if (job.structuredParser === null) {
              if (chunk.text.length > 0) {
                job.content += chunk.text;
                let incrementalTable: TableData | undefined;
                if (job.isTableNode) {
                  const lastNewline = job.content.lastIndexOf("\n");
                  if (lastNewline > 0) {
                    const completeLines = job.content.slice(0, lastNewline);
                    const lineCount = completeLines.split("\n").length;
                    if (lineCount > job.parsedTableLineCount) {
                      job.parsedTableLineCount = lineCount;
                      const parsed = parseAiTableMarkdown(completeLines);
                      if (parsed && parsed.columns.length > 0) {
                        job.parsedTable = parsed;
                        incrementalTable = parsed;
                      }
                    }
                  }
                }
                this.#emit({
                  type: "delta",
                  nodeId: job.input.nodeId,
                  requestId: job.requestId,
                  streamMode,
                  delta: chunk.text,
                  content: job.content,
                  ...(incrementalTable !== undefined ? { table: incrementalTable } : {}),
                  ...(job.manualKeyPoints !== null
                    ? {
                        keyPoints: [...job.manualKeyPoints],
                        keyPointsSource: "manual" as const,
                      }
                    : {}),
                });
                this.#scheduleCheckpoint(job);
              }
              break;
            }
            const snap = job.structuredParser.push(chunk.text);
            job.content = snap.detailMarkdown;
            const nextKeyPoints =
              job.manualKeyPoints !== null ? [...job.manualKeyPoints] : [...snap.keyPoints];
            const keyPointsChanged = !stringArraysEqual(job.keyPoints, nextKeyPoints);
            job.keyPoints = nextKeyPoints;
            job.keyPointsSource =
              job.manualKeyPoints !== null
                ? "manual"
                : nextKeyPoints.length > 0
                  ? snap.keyPointsSource
                  : undefined;

            if (snap.detailDelta.length > 0 || keyPointsChanged) {
              this.#emit({
                type: "delta",
                nodeId: job.input.nodeId,
                requestId: job.requestId,
                streamMode,
                delta: snap.detailDelta,
                content: job.content,
                ...(job.keyPoints.length > 0 || job.manualKeyPoints !== null
                  ? {
                      keyPoints: [...job.keyPoints],
                      ...(job.keyPointsSource !== undefined
                        ? { keyPointsSource: job.keyPointsSource }
                        : {}),
                    }
                  : {}),
                structuredPhase: snap.phase,
              });
              this.#scheduleCheckpoint(job);
            }
            break;
          }
          case "thinking":
            job.thinking += chunk.text;
            this.#emit({
              type: "thinking",
              nodeId: job.input.nodeId,
              requestId: job.requestId,
              streamMode,
              delta: chunk.text,
              thinking: job.thinking,
            });
            this.#scheduleCheckpoint(job);
            break;
          case "usage": {
            const inputTokens = asNonNegativeInt(chunk.inputTokens);
            const outputTokens = asNonNegativeInt(chunk.outputTokens);
            const cacheReadInputTokens = asNonNegativeInt(chunk.cacheReadInputTokens);
            const cacheCreationInputTokens = asNonNegativeInt(chunk.cacheCreationInputTokens);
            if (
              inputTokens === undefined &&
              outputTokens === undefined &&
              cacheReadInputTokens === undefined &&
              cacheCreationInputTokens === undefined
            ) {
              break;
            }
            usage = {
              ...(usage ?? {}),
              ...(inputTokens !== undefined ? { inputTokens } : {}),
              ...(outputTokens !== undefined ? { outputTokens } : {}),
              ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
              ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
            };
            job.usage = usage;
            this.#emit({
              type: "usage",
              nodeId: job.input.nodeId,
              requestId: job.requestId,
              streamMode,
              ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
              ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
              ...(usage.cacheReadInputTokens !== undefined
                ? { cacheReadInputTokens: usage.cacheReadInputTokens }
                : {}),
              ...(usage.cacheCreationInputTokens !== undefined
                ? { cacheCreationInputTokens: usage.cacheCreationInputTokens }
                : {}),
            });
            break;
          }
          case "done":
            finishReason = chunk.finishReason === "tool_calls" ? "stop" : chunk.finishReason;
            break;
          case "error":
            errorCode = chunk.code;
            errorMessage = await this.#sanitizeJobError(
              chunk.message,
              job.profile.id,
              resolvedSecret,
              resolvedAuthToken,
            );
            retryable = chunk.retryable;
            break;
        }
        if (errorCode !== undefined) {
          break;
        }
      }
    } catch (err) {
      if (job.controller.signal.aborted) {
        errorCode = "ABORTED";
        errorMessage = "Stream aborted.";
        retryable = false;
      } else {
        errorCode = "PROVIDER_ERROR";
        const rawMsg = err instanceof Error ? err.message : "Unexpected streaming error.";
        errorMessage = await this.#sanitizeJobError(
          rawMsg,
          job.profile.id,
          resolvedSecret,
          resolvedAuthToken,
        );
        retryable = true;
      }
    }

    if (job.structuredParser !== null) {
      const finalSnap = job.structuredParser.finish();
      job.content = finalSnap.detailMarkdown;
      if (job.manualKeyPoints !== null) {
        job.keyPoints = [...job.manualKeyPoints];
        job.keyPointsSource = "manual";
      } else if (finalSnap.keyPoints.length > 0) {
        job.keyPoints = [...finalSnap.keyPoints];
        job.keyPointsSource = finalSnap.keyPointsSource;
      }
    } else if (job.manualKeyPoints !== null) {
      job.keyPoints = [...job.manualKeyPoints];
      job.keyPointsSource = "manual";
    }

    const isAborted =
      job.controller.signal.aborted || finishReason === "aborted" || errorCode === "ABORTED";

    if (job.isTableNode) {
      const finalParsed = parseAiTableMarkdown(job.content);
      if (finalParsed && finalParsed.columns.length > 0) {
        job.parsedTable = finalParsed;
        job.content = serializeTableToMarkdown(finalParsed);
      } else if (job.parsedTable !== undefined && (isAborted || errorCode !== undefined)) {
        job.content = serializeTableToMarkdown(job.parsedTable);
      } else {
        job.parsedTable = undefined;
        if (!isAborted && errorCode === undefined) {
          errorCode = "PROVIDER_ERROR";
          errorMessage = "AI 输出未能解析为有效表格，已保留原表格内容";
          retryable = true;
        }
      }
    }

    let terminalStatus: "completed" | "aborted" | "error" = isAborted
      ? "aborted"
      : errorCode !== undefined
        ? "error"
        : "completed";

    // Transition out of "streaming" and clear checkpointDirty BEFORE awaiting checkpointInFlight
    // so no trailing 1000ms timer can re-arm or overwrite terminal persistence.
    job.status = terminalStatus;
    job.checkpointDirty = false;
    this.#clearCheckpointTimer(job);
    this.#finalizingNodeIds.add(job.input.nodeId);

    let shouldSync = false;
    let terminalNowMs = this.#now();
    let terminalTimestampLabel: string | undefined;

    try {
      if (job.checkpointInFlight) {
        await job.checkpointInFlight.catch(() => {});
      }
      this.#clearCheckpointTimer(job);

      const latestNode = await this.#storage.getEntity("nodes", job.input.nodeId);
      if (latestNode && latestNode.deleted_at === null && latestNode.kind === job.streamMode) {
        terminalNowMs = this.#now();
        terminalTimestampLabel =
          terminalStatus === "error" ? "出错" : formatClockLabel(terminalNowMs);

        let validTableJson: string | null = null;
        if (job.isTableNode && job.parsedTable !== undefined) {
          const candidateJson = JSON.stringify(job.parsedTable);
          if (isValidTableJson(candidateJson)) {
            validTableJson = candidateJson;
          } else {
            job.parsedTable = undefined;
          }
        }
        if (job.isTableNode && validTableJson === null) {
          job.content = latestNode.content;
        }

        const finalMeta: StoredAiNodeMeta = {
          providerId: job.profile.id,
          model: job.model,
          status: terminalStatus,
          timestampLabel: terminalTimestampLabel,
          ...(job.thinking.length > 0 ? { thinking: job.thinking } : {}),
          ...(job.keyPoints.length > 0 || job.manualKeyPoints !== null
            ? {
                keyPoints: [...job.keyPoints],
                ...(job.keyPointsSource !== undefined
                  ? { keyPointsSource: job.keyPointsSource }
                  : {}),
              }
            : {}),
          ...(usage ? { usage } : {}),
          ...(terminalStatus === "completed" ? { completedAt: terminalNowMs } : {}),
          ...(terminalStatus === "error" && errorMessage !== undefined
            ? { error: errorMessage }
            : {}),
          ...(terminalStatus === "error" && errorCode !== undefined ? { errorCode } : {}),
          ...(terminalStatus === "error" && retryable !== undefined ? { retryable } : {}),
        };

        const updatedNode: SyncNodeRecord = job.isTableNode
          ? validTableJson !== null && job.parsedTable !== undefined
            ? {
                ...latestNode,
                prompt: job.prompt,
                content: serializeTableToMarkdown(job.parsedTable),
                table_json: validTableJson,
                summary: summarizeTableData(job.parsedTable),
                ai_meta_json: JSON.stringify(finalMeta),
              }
            : {
                ...latestNode,
                prompt: job.prompt,
                ai_meta_json: JSON.stringify(finalMeta),
              }
          : {
              ...latestNode,
              prompt: job.prompt,
              content: job.content,
              summary:
                terminalStatus === "completed" || job.content.trim().length > 0
                  ? deriveSummary(job.content.trim().length > 0 ? job.content : job.prompt)
                  : latestNode.summary,
              ai_meta_json: JSON.stringify(finalMeta),
            };

        // Hard D1 invariant: ONLY `completed` and non-superseded `aborted` enqueue into outbox &
        // trigger 1 Sync Push. Superseded resend aborts and `error` persist locally (`skipOutbox: true`).
        const wantSync =
          terminalStatus === "completed" ||
          (terminalStatus === "aborted" && !job.skipOutboxOnAbort && !this.#disposed);
        await this.#storage.putEntity("nodes", updatedNode, {
          skipOutbox: !wantSync,
          now: terminalNowMs,
        });
        shouldSync = wantSync;
      }
    } catch (err) {
      const rawMsg =
        err instanceof Error ? err.message : "Failed to persist terminal stream state.";
      errorCode = "PROVIDER_ERROR";
      errorMessage = await this.#sanitizeJobError(
        rawMsg,
        job.profile.id,
        resolvedSecret,
        resolvedAuthToken,
      );
      retryable = true;
      if (terminalStatus !== "aborted") {
        terminalStatus = "error";
        job.status = "error";
      }
      shouldSync = false;
    } finally {
      // ALWAYS release the concurrency slot and wake the next queued job.
      this.#activeJobs.delete(job.input.nodeId);
      if (!this.#disposed) {
        this.#pumpQueue();
      }

      const resolvedTerminalLabel =
        terminalStatus === "error"
          ? "出错"
          : (terminalTimestampLabel ?? formatClockLabel(terminalNowMs));
      const result: StreamJobResult = {
        requestId: job.requestId,
        nodeId: job.input.nodeId,
        streamMode,
        status: terminalStatus,
        content: job.content,
        thinking: job.thinking,
        ...(job.keyPoints.length > 0 || job.manualKeyPoints !== null
          ? {
              keyPoints: [...job.keyPoints],
              ...(job.keyPointsSource !== undefined
                ? { keyPointsSource: job.keyPointsSource }
                : {}),
            }
          : {}),
        ...(job.isTableNode && job.parsedTable !== undefined ? { table: job.parsedTable } : {}),
        ...(job.includedCrossLinkNodes.length > 0
          ? { includedCrossLinkNodes: job.includedCrossLinkNodes }
          : {}),
        timestampLabel: resolvedTerminalLabel,
        ...(terminalStatus === "completed" ? { completedAt: terminalNowMs } : {}),
        ...(terminalStatus === "aborted" && job.skipOutboxOnAbort ? { superseded: true } : {}),
        ...(errorCode !== undefined &&
        (terminalStatus === "error" || errorCode === "PROVIDER_ERROR")
          ? { errorCode }
          : {}),
        ...(errorMessage !== undefined &&
        (terminalStatus === "error" || errorCode === "PROVIDER_ERROR")
          ? { errorMessage }
          : {}),
        ...(retryable !== undefined &&
        (terminalStatus === "error" || errorCode === "PROVIDER_ERROR")
          ? { retryable }
          : {}),
        ...(usage ? { usage } : {}),
      };

      try {
        this.#emit({ type: "terminal", streamMode, result });
      } finally {
        this.#finalizingNodeIds.delete(job.input.nodeId);
        // Fire Sync Push asynchronously AFTER releasing finalizing guard & emitting terminal event.
        if (shouldSync && !this.#disposed) {
          void this.#triggerSyncPush().catch(() => {});
        }
        job.resolveDone(result);
      }
    }
  }
}
