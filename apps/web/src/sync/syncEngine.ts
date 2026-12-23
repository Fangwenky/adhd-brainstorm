import {
  containsPlaintextSecretField,
  containsPlaintextSecretInChatMessageRecord,
  DEFAULT_SYNC_PULL_LIMIT,
  isCloudSafeProviderProfilePayload,
  isSyncPullResponse,
  isSyncPushResponse,
  isSyncSnapshotResponse,
  isValidChatMessageSyncPayload,
  MAX_SYNC_PULL_LIMIT,
  MAX_SYNC_PUSH_BATCH_SIZE,
  SYNC_ENTITY_NAMES,
  type SyncEntityName,
  type SyncOp,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@adhd-brainstorm/shared";
import {
  type DeleteEntityOptions,
  type OutboxAck,
  type OutboxEntry,
  outboxEntryToSyncOp,
  type PutEntityOptions,
  type PutEntityResult,
  type StorageAdapter,
  type SyncEntityWriteInput,
} from "../adapters/storage.js";
import { type TabSyncAuthReason, TabSyncChannel, type TabSyncMessage } from "./tabSyncChannel.js";

export type SyncEngineState =
  | "idle"
  | "pushing"
  | "pulling"
  | "full_resync"
  | "backoff"
  | "offline"
  | "auth_required";

export interface SyncEngineSnapshot {
  readonly state: SyncEngineState;
  readonly cursor: number;
  readonly pendingOutboxCount: number;
  readonly backoffAttempt: number;
  readonly nextRetryAt: number | null;
  readonly lastSyncAt: number | null;
  readonly lastError: string | null;
}

export type SyncEngineEvent =
  | {
      readonly type: "state_changed";
      readonly prevState: SyncEngineState;
      readonly nextState: SyncEngineState;
      readonly snapshot: SyncEngineSnapshot;
    }
  | {
      readonly type: "push_completed";
      readonly acceptedCount: number;
      readonly conflictCount: number;
      readonly serverSeq: number;
      readonly snapshot: SyncEngineSnapshot;
    }
  | {
      readonly type: "pull_completed";
      readonly cursor: number;
      readonly pages: number;
      readonly appliedCount: number;
      readonly snapshot: SyncEngineSnapshot;
    }
  | {
      readonly type: "full_resync_completed";
      readonly headSeq: number;
      readonly appliedCount: number;
      readonly snapshot: SyncEngineSnapshot;
    }
  | {
      readonly type: "error";
      readonly message: string;
      readonly snapshot: SyncEngineSnapshot;
    }
  | {
      readonly type: "cross_tab_data_changed";
      readonly source: "local_mutation" | "remote_applied";
      readonly cursor?: number;
      readonly snapshot: SyncEngineSnapshot;
    }
  | {
      readonly type: "cross_tab_auth_changed";
      readonly reason: TabSyncAuthReason;
      readonly snapshot: SyncEngineSnapshot;
    };

export type SyncEngineListener = (event: SyncEngineEvent) => void;

export interface SyncEventTargetLike {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export interface SyncVisibilityDocumentLike extends SyncEventTargetLike {
  readonly visibilityState?: string;
  readonly hidden?: boolean;
}

export interface SyncTimerScheduler {
  setTimeout(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
  setInterval(callback: () => void, ms: number): ReturnType<typeof setInterval>;
  clearInterval(handle: ReturnType<typeof setInterval>): void;
}

export interface SyncEngineOptions {
  storage: StorageAdapter;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  getAuthHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  credentials?: RequestCredentials;
  debounceMs?: number;
  pollIntervalMs?: number;
  pullLimit?: number;
  pushBatchSize?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  backoffJitterRatio?: number;
  random?: () => number;
  now?: () => number;
  isOnline?: () => boolean;
  windowTarget?: SyncEventTargetLike | null;
  documentTarget?: SyncVisibilityDocumentLike | null;
  timers?: SyncTimerScheduler;
  tabSyncChannel?: TabSyncChannel | null;
  onCrossTabDataChanged?: (source: "local_mutation" | "remote_applied") => void | Promise<void>;
  onCrossTabAuthChanged?: (reason: TabSyncAuthReason) => void | Promise<void>;
}

export const DEFAULT_DEBOUNCE_MS = 280;
export const DEFAULT_POLL_INTERVAL_MS = 4_000;
const DEFAULT_BACKOFF_BASE_MS = 1_000;
const DEFAULT_BACKOFF_MAX_MS = 30_000;

type CycleIntent = "push" | "pull" | "pull_then_push" | "full_resync";

class SyncHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "SyncHttpError";
    this.status = status;
  }
}

class IntentionalAbortError extends Error {
  readonly reason: "offline" | "stop" | "auth_required";

  constructor(reason: "offline" | "stop" | "auth_required") {
    super(`Sync request aborted (${reason}).`);
    this.name = "IntentionalAbortError";
    this.reason = reason;
  }
}

interface ActiveFetchControl {
  readonly controller: AbortController;
  reason: "offline" | "stop" | "auth_required" | null;
}

function isQuarantinablePayloadErrorStatus(status: number): boolean {
  return status === 400 || status === 413 || status === 422;
}

function isConflictPushStatus(status: number): boolean {
  return status === 409;
}

function defaultTimers(): SyncTimerScheduler {
  return {
    setTimeout: (cb, ms) => globalThis.setTimeout(cb, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
    setInterval: (cb, ms) => globalThis.setInterval(cb, ms),
    clearInterval: (handle) => globalThis.clearInterval(handle),
  };
}

function defaultIsOnline(): boolean {
  if (typeof navigator !== "undefined" && typeof navigator.onLine === "boolean") {
    return navigator.onLine;
  }
  return true;
}

function normalizeApiBaseUrl(baseUrl: string | undefined): string {
  if (!baseUrl) {
    return "";
  }
  return baseUrl.replace(/\/+$/, "");
}

/**
 * Local-First Incremental Sync State Machine (Planner §2.3).
 *
 * States: `idle | pushing | pulling | full_resync | backoff | offline | auth_required`.
 * Decoupled from React via explicit state snapshot + event subscriptions.
 */
export class SyncEngine {
  readonly #storage: StorageAdapter;
  readonly #apiBaseUrl: string;
  readonly #fetchImpl: typeof fetch;
  readonly #getAuthHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  readonly #credentials: RequestCredentials;
  readonly #debounceMs: number;
  readonly #pollIntervalMs: number;
  readonly #pullLimit: number;
  readonly #pushBatchSize: number;
  readonly #backoffBaseMs: number;
  readonly #backoffMaxMs: number;
  readonly #backoffJitterRatio: number;
  readonly #random: () => number;
  readonly #now: () => number;
  readonly #isOnline: () => boolean;
  readonly #windowTarget: SyncEventTargetLike | null;
  readonly #documentTarget: SyncVisibilityDocumentLike | null;
  readonly #timers: SyncTimerScheduler;
  readonly #providedTabSyncChannel?: TabSyncChannel | null;
  readonly #onCrossTabDataChanged?: (
    source: "local_mutation" | "remote_applied",
  ) => void | Promise<void>;
  readonly #onCrossTabAuthChanged?: (reason: TabSyncAuthReason) => void | Promise<void>;

  readonly #listeners = new Set<SyncEngineListener>();

  #tabSyncChannel: TabSyncChannel | null = null;
  #ownsTabSyncChannel = false;
  #tabSyncUnsub: (() => void) | null = null;

  #state: SyncEngineState = "idle";
  #cursor = 0;
  #pendingOutboxCount = 0;
  #backoffAttempt = 0;
  #nextRetryAt: number | null = null;
  #lastSyncAt: number | null = null;
  #lastError: string | null = null;

  #started = false;
  #stopped = false;
  #startEpoch = 0;
  #cycleEpoch = 0;
  #pullFirstPending = false;

  #debounceTimer: ReturnType<typeof setTimeout> | null = null;
  #backoffTimer: ReturnType<typeof setTimeout> | null = null;
  #pollTimer: ReturnType<typeof setInterval> | null = null;
  #activeFetch: ActiveFetchControl | null = null;

  #activeCyclePromise: Promise<void> | null = null;
  #queuedIntent: CycleIntent | null = null;

  readonly #onOnlineBound: () => void;
  readonly #onOfflineBound: () => void;
  readonly #onFocusBound: () => void;
  readonly #onVisibilityChangeBound: () => void;

  constructor(options: SyncEngineOptions) {
    this.#storage = options.storage;
    this.#apiBaseUrl = normalizeApiBaseUrl(options.apiBaseUrl);
    this.#fetchImpl =
      options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
    this.#getAuthHeaders = options.getAuthHeaders;
    this.#credentials = options.credentials ?? "include";
    this.#debounceMs = Math.max(0, Math.floor(options.debounceMs ?? DEFAULT_DEBOUNCE_MS));
    this.#pollIntervalMs = Math.max(
      0,
      Math.floor(options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS),
    );
    this.#pullLimit = Math.max(
      1,
      Math.min(MAX_SYNC_PULL_LIMIT, Math.floor(options.pullLimit ?? DEFAULT_SYNC_PULL_LIMIT)),
    );
    this.#pushBatchSize = Math.max(
      1,
      Math.min(
        MAX_SYNC_PUSH_BATCH_SIZE,
        Math.floor(options.pushBatchSize ?? MAX_SYNC_PUSH_BATCH_SIZE),
      ),
    );
    this.#backoffBaseMs = Math.max(1, Math.floor(options.backoffBaseMs ?? DEFAULT_BACKOFF_BASE_MS));
    this.#backoffMaxMs = Math.max(
      this.#backoffBaseMs,
      Math.floor(options.backoffMaxMs ?? DEFAULT_BACKOFF_MAX_MS),
    );
    this.#backoffJitterRatio = Math.max(0, Math.min(0.5, options.backoffJitterRatio ?? 0));
    this.#random = options.random ?? Math.random;
    this.#now = options.now ?? (() => Date.now());
    this.#isOnline = options.isOnline ?? defaultIsOnline;

    this.#windowTarget =
      options.windowTarget !== undefined
        ? options.windowTarget
        : typeof globalThis.window !== "undefined"
          ? globalThis.window
          : null;
    this.#documentTarget =
      options.documentTarget !== undefined
        ? options.documentTarget
        : typeof globalThis.document !== "undefined"
          ? globalThis.document
          : null;
    this.#timers = options.timers ?? defaultTimers();
    this.#providedTabSyncChannel = options.tabSyncChannel;
    this.#onCrossTabDataChanged = options.onCrossTabDataChanged;
    this.#onCrossTabAuthChanged = options.onCrossTabAuthChanged;

    this.#onOnlineBound = () => {
      void this.handleOnline();
    };
    this.#onOfflineBound = () => {
      this.handleOffline();
    };
    this.#onFocusBound = () => {
      if (
        this.#started &&
        this.#state === "idle" &&
        this.#activeCyclePromise === null &&
        this.#isOnline()
      ) {
        void this.#requestCycle("pull");
      }
    };
    this.#onVisibilityChangeBound = () => {
      if (!this.#started || this.#stopped) {
        return;
      }
      if (!this.#isDocumentVisible()) {
        this.#clearPollTimer();
        return;
      }
      this.#syncPollTimer(this.#startEpoch);
      if (this.#state === "idle" && this.#activeCyclePromise === null && this.#isOnline()) {
        void this.#requestCycle("pull");
      }
    };
  }

  getState(): SyncEngineState {
    return this.#state;
  }

  getSnapshot(): SyncEngineSnapshot {
    return {
      state: this.#state,
      cursor: this.#cursor,
      pendingOutboxCount: this.#pendingOutboxCount,
      backoffAttempt: this.#backoffAttempt,
      nextRetryAt: this.#nextRetryAt,
      lastSyncAt: this.#lastSyncAt,
      lastError: this.#lastError,
    };
  }

  subscribe(listener: SyncEngineListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  async start(): Promise<void> {
    if (this.#started) {
      return;
    }
    this.#started = true;
    this.#stopped = false;
    const epoch = ++this.#startEpoch;

    await this.#refreshMetaFromStorage(epoch);
    if (this.#stopped || !this.#started || this.#startEpoch !== epoch) {
      return;
    }

    if (this.#windowTarget) {
      this.#windowTarget.addEventListener("online", this.#onOnlineBound);
      this.#windowTarget.addEventListener("offline", this.#onOfflineBound);
      this.#windowTarget.addEventListener("focus", this.#onFocusBound);
    }
    if (this.#documentTarget) {
      this.#documentTarget.addEventListener("visibilitychange", this.#onVisibilityChangeBound);
    }

    this.#attachTabSyncChannel(epoch);

    if (!this.#isOnline()) {
      this.#transition("offline");
      this.#clearPollTimer();
      return;
    }

    this.#transition("idle");
    this.#syncPollTimer(epoch);
    if (this.#pendingOutboxCount > 0) {
      this.#scheduleDebouncedPush();
    }
  }

  stop(): void {
    this.#started = false;
    this.#stopped = true;
    this.#startEpoch += 1;
    this.#cycleEpoch += 1;
    this.#queuedIntent = null;
    this.#activeCyclePromise = null;

    this.#clearDebounceTimer();
    this.#clearBackoffTimer();
    this.#clearPollTimer();
    this.#detachTabSyncChannel();

    if (this.#activeFetch) {
      this.#activeFetch.reason = "stop";
      this.#activeFetch.controller.abort();
      this.#activeFetch = null;
    }

    if (this.#windowTarget) {
      this.#windowTarget.removeEventListener("online", this.#onOnlineBound);
      this.#windowTarget.removeEventListener("offline", this.#onOfflineBound);
      this.#windowTarget.removeEventListener("focus", this.#onFocusBound);
    }
    if (this.#documentTarget) {
      this.#documentTarget.removeEventListener("visibilitychange", this.#onVisibilityChangeBound);
    }
  }

  /**
   * Convenience helper: writes a local entity immediately to `StorageAdapter` (0ms UI wait)
   * and schedules a debounced Push unless `skipOutbox` is enabled or entity is local-only.
   */
  async putEntity<E extends SyncEntityName>(
    entity: E,
    input: SyncEntityWriteInput<E>,
    options?: PutEntityOptions,
  ): Promise<PutEntityResult<E>> {
    const result = await this.#storage.putEntity(entity, input, options);
    if (result.outboxEntry !== null) {
      await this.notifyLocalMutation();
    }
    return result;
  }

  /**
   * Convenience helper: soft-deletes a local entity immediately in `StorageAdapter`
   * and schedules a debounced Push unless `skipOutbox` is enabled.
   */
  async deleteEntity<E extends SyncEntityName>(
    entity: E,
    id: string,
    options?: DeleteEntityOptions,
  ): Promise<PutEntityResult<E> | null> {
    const result = await this.#storage.deleteEntity(entity, id, options);
    if (result?.outboxEntry !== null && result !== null) {
      await this.notifyLocalMutation();
    }
    return result;
  }

  /**
   * Refreshes `pendingOutboxCount` from storage without scheduling a network sync.
   * Useful after out-of-band storage resets such as `resetDemoDatasetInStorage`.
   */
  async refreshPendingOutboxCount(): Promise<number> {
    const epoch = this.#startEpoch;
    const pending = await this.#storage.countOutbox();
    if (this.#isStaleEpoch(epoch)) {
      return this.#pendingOutboxCount;
    }
    this.#pendingOutboxCount = pending;
    if (pending === 0) {
      this.#clearDebounceTimer();
    }
    return pending;
  }

  /**
   * Notifies the sync engine that local outbox mutations were persisted to `StorageAdapter`.
   * Schedules a 280ms debounced Push when online and authenticated and broadcasts to sibling tabs.
   */
  async notifyLocalMutation(): Promise<void> {
    const epoch = this.#startEpoch;
    const pending = await this.#storage.countOutbox();
    if (this.#isStaleEpoch(epoch)) {
      return;
    }
    this.#pendingOutboxCount = pending;
    this.#tabSyncChannel?.broadcast("local_mutation", this.#cursor);
    if (this.#state === "offline" || this.#state === "auth_required") {
      return;
    }
    if (!this.#isOnline()) {
      this.handleOffline();
      return;
    }
    if (this.#state === "backoff") {
      return;
    }
    this.#scheduleDebouncedPush();
  }

  /**
   * Broadcasts an authentication state change (`logged_out` or `vault_rotated`) to sibling tabs.
   */
  broadcastAuthChanged(reason: TabSyncAuthReason = "logged_out"): void {
    this.#tabSyncChannel?.broadcast(reason === "vault_rotated" ? "vault_rotated" : "auth_changed");
  }

  /**
   * Broadcasts a vault salt / master key rotation to sibling same-origin tabs so they
   * re-probe and reload the rotated key without being blindly logged out.
   */
  broadcastVaultRotated(): void {
    this.#tabSyncChannel?.broadcast("vault_rotated");
  }

  /**
   * Immediately flushes pending outbox mutations without waiting for the 500ms debounce.
   * Used when an AI stream reaches `completed` or `aborted` terminal state.
   */
  async flushNow(): Promise<void> {
    if (this.#stopped) {
      return;
    }
    const epoch = this.#startEpoch;
    this.#clearDebounceTimer();
    const wasOffline = this.#state === "offline";
    const pending = await this.#storage.countOutbox();
    if (this.#isStaleEpoch(epoch)) {
      return;
    }
    this.#pendingOutboxCount = pending;
    if (!this.#isOnline()) {
      this.handleOffline();
      return;
    }
    if (this.#state === "auth_required") {
      return;
    }
    this.#clearBackoffTimer();
    if (wasOffline || this.#state === "offline") {
      this.#pullFirstPending = true;
      this.#transition("idle");
      this.#syncPollTimer(epoch);
    } else if (this.#state === "backoff") {
      this.#transition("idle");
      this.#syncPollTimer(epoch);
    }
    if (this.#pullFirstPending) {
      await this.#requestCycle("pull_then_push");
      return;
    }
    await this.#requestCycle("push");
  }

  /**
   * Triggers an immediate sync cycle (Pull, followed by Push if outbox is non-empty).
   * Also resumes cleanly from `auth_required`, `offline`, or `backoff`.
   */
  async syncNow(): Promise<void> {
    if (this.#stopped) {
      return;
    }
    this.#clearDebounceTimer();
    this.#clearBackoffTimer();
    if (!this.#isOnline()) {
      this.handleOffline();
      return;
    }
    if (this.#state === "auth_required" || this.#state === "offline" || this.#state === "backoff") {
      this.#backoffAttempt = 0;
      this.#lastError = null;
      this.#transition("idle");
      this.#syncPollTimer(this.#startEpoch);
    }
    await this.#requestCycle("pull_then_push");
  }

  /**
   * Explicitly resumes sync after the owner unlocks / re-authenticates from `auth_required`.
   * Follows Planner §2.3: `AuthRequired --> Pulling` (then pushes any pending outbox).
   */
  async resumeAfterAuth(): Promise<void> {
    if (this.#stopped) {
      return;
    }
    this.#clearDebounceTimer();
    this.#clearBackoffTimer();
    this.#backoffAttempt = 0;
    this.#lastError = null;
    if (!this.#isOnline()) {
      this.#transition("offline");
      this.#clearPollTimer();
      return;
    }
    if (this.#state === "auth_required" || this.#state === "offline" || this.#state === "backoff") {
      this.#transition("idle");
    }
    this.#syncPollTimer(this.#startEpoch);
    await this.#requestCycle("pull_then_push");
  }

  /**
   * Transitions to `offline`, cancelling pending retry/debounce timers and aborting in-flight I/O.
   */
  handleOffline(): void {
    if (this.#stopped) {
      return;
    }
    this.#cycleEpoch += 1;
    this.#clearDebounceTimer();
    this.#clearBackoffTimer();
    this.#clearPollTimer();
    this.#queuedIntent = null;
    this.#nextRetryAt = null;
    if (this.#activeFetch) {
      this.#activeFetch.reason = "offline";
      this.#activeFetch.controller.abort();
      this.#activeFetch = null;
    }
    if (this.#state !== "offline" && this.#state !== "auth_required") {
      this.#transition("offline");
    }
  }

  /**
   * Recovers from `offline` -> `online`, strictly executing Pull first and then Push
   * to avoid clobbering newer remote edits.
   */
  async handleOnline(): Promise<void> {
    if (this.#stopped) {
      return;
    }
    if (!this.#isOnline()) {
      return;
    }
    if (this.#state === "auth_required") {
      return;
    }
    this.#clearDebounceTimer();
    this.#clearBackoffTimer();
    this.#pullFirstPending = true;
    if (this.#state === "offline" || this.#state === "backoff") {
      this.#transition("idle");
    }
    this.#syncPollTimer(this.#startEpoch);
    await this.#requestCycle("pull_then_push");
  }

  #isDocumentVisible(): boolean {
    if (!this.#documentTarget) {
      return true;
    }
    if (this.#documentTarget.hidden === true) {
      return false;
    }
    return this.#documentTarget.visibilityState !== "hidden";
  }

  #syncPollTimer(epoch: number): void {
    const shouldPoll =
      this.#started &&
      !this.#stopped &&
      this.#startEpoch === epoch &&
      this.#pollIntervalMs > 0 &&
      this.#isDocumentVisible() &&
      this.#isOnline() &&
      this.#state !== "auth_required" &&
      this.#state !== "offline";

    if (!shouldPoll) {
      this.#clearPollTimer();
      return;
    }
    if (this.#pollTimer !== null) {
      return;
    }
    this.#pollTimer = this.#timers.setInterval(() => {
      if (
        this.#started &&
        !this.#stopped &&
        this.#startEpoch === epoch &&
        this.#state === "idle" &&
        this.#isDocumentVisible() &&
        this.#isOnline()
      ) {
        void this.#requestCycle("pull");
      }
    }, this.#pollIntervalMs);
  }

  #attachTabSyncChannel(epoch: number): void {
    this.#detachTabSyncChannel();
    if (this.#providedTabSyncChannel === null) {
      return;
    }
    if (this.#providedTabSyncChannel !== undefined) {
      this.#tabSyncChannel = this.#providedTabSyncChannel;
      this.#ownsTabSyncChannel = false;
    } else if (this.#windowTarget !== null) {
      this.#tabSyncChannel = new TabSyncChannel({ now: this.#now });
      this.#ownsTabSyncChannel = true;
    } else {
      return;
    }

    this.#tabSyncUnsub = this.#tabSyncChannel.subscribe((message: TabSyncMessage) => {
      if (this.#isStaleEpoch(epoch)) {
        return;
      }
      if (message.type === "auth_changed") {
        // Never re-broadcast when handling a cross-tab auth_changed notification (zero echo loop).
        this.#enterAuthRequired(false);
        this.#emit({
          type: "cross_tab_auth_changed",
          reason: "logged_out",
          snapshot: this.getSnapshot(),
        });
        if (this.#onCrossTabAuthChanged) {
          void Promise.resolve(this.#onCrossTabAuthChanged("logged_out")).catch((err: unknown) => {
            console.error("[SyncEngine] Cross-tab auth change handler error:", err);
          });
        }
        return;
      }

      if (message.type === "vault_rotated") {
        // Sibling tab rotated the vault salt / master key; notify runtime to re-probe & reload key
        // without forcing this tab into auth_required.
        this.#emit({
          type: "cross_tab_auth_changed",
          reason: "vault_rotated",
          snapshot: this.getSnapshot(),
        });
        if (this.#onCrossTabAuthChanged) {
          void Promise.resolve(this.#onCrossTabAuthChanged("vault_rotated")).catch(
            (err: unknown) => {
              console.error("[SyncEngine] Cross-tab vault rotation handler error:", err);
            },
          );
        }
        return;
      }

      const source = message.type;
      void (async () => {
        await this.#refreshMetaFromStorage(epoch);
        if (this.#isStaleEpoch(epoch)) {
          return;
        }
        this.#emit({
          type: "cross_tab_data_changed",
          source,
          ...(message.cursor !== undefined ? { cursor: message.cursor } : {}),
          snapshot: this.getSnapshot(),
        });
        if (this.#onCrossTabDataChanged) {
          try {
            await this.#onCrossTabDataChanged(source);
          } catch (err) {
            console.error("[SyncEngine] Cross-tab data handler error:", err);
          }
        }
      })();
    });
  }

  #detachTabSyncChannel(): void {
    if (this.#tabSyncUnsub) {
      this.#tabSyncUnsub();
      this.#tabSyncUnsub = null;
    }
    if (this.#tabSyncChannel && this.#ownsTabSyncChannel) {
      this.#tabSyncChannel.close();
    }
    this.#tabSyncChannel = null;
    this.#ownsTabSyncChannel = false;
  }

  #emit(event: SyncEngineEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }

  #transition(nextState: SyncEngineState): void {
    const prevState = this.#state;
    if (prevState === nextState) {
      return;
    }
    this.#state = nextState;
    this.#emit({
      type: "state_changed",
      prevState,
      nextState,
      snapshot: this.getSnapshot(),
    });
  }

  #isStaleEpoch(epoch: number): boolean {
    return this.#stopped || epoch !== this.#startEpoch;
  }

  #isCycleAborted(epoch: number, cycleEpoch: number): boolean {
    return (
      this.#stopped ||
      epoch !== this.#startEpoch ||
      cycleEpoch !== this.#cycleEpoch ||
      this.#state === "offline" ||
      this.#state === "auth_required"
    );
  }

  async #refreshMetaFromStorage(epoch?: number): Promise<void> {
    const [meta, pending] = await Promise.all([
      this.#storage.getSyncMeta(),
      this.#storage.countOutbox(),
    ]);
    if (epoch !== undefined && this.#isStaleEpoch(epoch)) {
      return;
    }
    this.#cursor = meta.cursor;
    this.#lastSyncAt = meta.lastSyncAt;
    this.#pendingOutboxCount = pending;
  }

  #clearDebounceTimer(): void {
    if (this.#debounceTimer !== null) {
      this.#timers.clearTimeout(this.#debounceTimer);
      this.#debounceTimer = null;
    }
  }

  #clearBackoffTimer(): void {
    if (this.#backoffTimer !== null) {
      this.#timers.clearTimeout(this.#backoffTimer);
      this.#backoffTimer = null;
    }
    this.#nextRetryAt = null;
  }

  #clearPollTimer(): void {
    if (this.#pollTimer !== null) {
      this.#timers.clearInterval(this.#pollTimer);
      this.#pollTimer = null;
    }
  }

  #scheduleDebouncedPush(): void {
    if (this.#stopped) {
      return;
    }
    const epoch = this.#startEpoch;
    const cycleEpoch = this.#cycleEpoch;
    this.#clearDebounceTimer();
    this.#debounceTimer = this.#timers.setTimeout(() => {
      this.#debounceTimer = null;
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }
      if (!this.#isOnline()) {
        this.handleOffline();
        return;
      }
      void this.#requestCycle(this.#pullFirstPending ? "pull_then_push" : "push");
    }, this.#debounceMs);
  }

  #mergeIntent(existing: CycleIntent | null, incoming: CycleIntent): CycleIntent {
    if (!existing) {
      return incoming;
    }
    if (existing === "full_resync" || incoming === "full_resync") {
      return "full_resync";
    }
    if (existing === "pull_then_push" || incoming === "pull_then_push") {
      return "pull_then_push";
    }
    if (
      (existing === "pull" && incoming === "push") ||
      (existing === "push" && incoming === "pull")
    ) {
      return "pull_then_push";
    }
    return incoming;
  }

  async #requestCycle(intent: CycleIntent): Promise<void> {
    if (this.#stopped) {
      return;
    }
    const epoch = this.#startEpoch;
    const cycleEpoch = this.#cycleEpoch;
    if (this.#activeCyclePromise) {
      this.#queuedIntent = this.#mergeIntent(this.#queuedIntent, intent);
      await this.#activeCyclePromise;
      if (
        !this.#isCycleAborted(epoch, cycleEpoch) &&
        this.#queuedIntent !== null &&
        !this.#activeCyclePromise &&
        this.#state !== "backoff"
      ) {
        const nextIntent = this.#queuedIntent;
        this.#queuedIntent = null;
        await this.#requestCycle(nextIntent);
      }
      return;
    }

    let run: Promise<void> | null = null;
    run = (async () => {
      try {
        let currentIntent: CycleIntent | null = intent;
        while (currentIntent !== null && !this.#isCycleAborted(epoch, cycleEpoch)) {
          await this.#executeCycle(currentIntent, epoch, cycleEpoch);
          if (this.#isCycleAborted(epoch, cycleEpoch) || this.#state === "backoff") {
            if (!this.#isStaleEpoch(epoch) && cycleEpoch === this.#cycleEpoch) {
              this.#queuedIntent = null;
            }
            break;
          }
          currentIntent = this.#queuedIntent;
          this.#queuedIntent = null;
        }
      } finally {
        if (this.#activeCyclePromise === run) {
          this.#activeCyclePromise = null;
        }
      }
    })();

    this.#activeCyclePromise = run;
    await run;
  }

  async #executeCycle(intent: CycleIntent, epoch: number, cycleEpoch: number): Promise<void> {
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return;
    }
    if (!this.#isOnline()) {
      this.handleOffline();
      return;
    }

    await this.#refreshMetaFromStorage(epoch);
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return;
    }

    if (intent === "full_resync") {
      const ok = await this.#runFullResync(epoch, cycleEpoch);
      if (!ok || this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }
      this.#pullFirstPending = false;
      const count = await this.#storage.countOutbox();
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }
      this.#pendingOutboxCount = count;
      if (count > 0) {
        await this.#runPush(epoch, cycleEpoch);
        return;
      }
      this.#transition("idle");
      return;
    }

    if (intent === "pull" || intent === "pull_then_push" || this.#pullFirstPending) {
      const shouldPushImmediately = intent === "pull_then_push" || this.#pullFirstPending;
      const pullOutcome = await this.#runPull(epoch, cycleEpoch);
      if (pullOutcome !== "ok" || this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }
      this.#pullFirstPending = false;

      const count = await this.#storage.countOutbox();
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }
      this.#pendingOutboxCount = count;

      if (shouldPushImmediately && count > 0) {
        await this.#runPush(epoch, cycleEpoch);
        return;
      }

      if (!this.#isCycleAborted(epoch, cycleEpoch)) {
        this.#transition("idle");
        // Periodic pull respects the push debounce rather than bypassing it.
        if (count > 0 && this.#debounceTimer === null) {
          this.#scheduleDebouncedPush();
        }
      }
      return;
    }

    // intent === "push"
    await this.#runPush(epoch, cycleEpoch);
  }

  async #buildHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
    const authHeaders = this.#getAuthHeaders ? await this.#getAuthHeaders() : {};
    return {
      ...authHeaders,
      ...extra,
    };
  }

  async #fetchWithAbort(url: string, init: RequestInit): Promise<Response> {
    const activeFetch: ActiveFetchControl = {
      controller: new AbortController(),
      reason: null,
    };
    this.#activeFetch = activeFetch;
    try {
      return await this.#fetchImpl(url, {
        ...init,
        credentials: this.#credentials,
        signal: activeFetch.controller.signal,
      });
    } catch (err) {
      if (activeFetch.reason !== null) {
        throw new IntentionalAbortError(activeFetch.reason);
      }
      throw err;
    } finally {
      if (this.#activeFetch === activeFetch) {
        this.#activeFetch = null;
      }
    }
  }

  async #applyPushResponse(
    json: SyncPushResponse,
    sentByOpId: ReadonlyMap<string, OutboxEntry>,
    epoch: number,
  ): Promise<{ acceptedCount: number; conflictCount: number; serverSeq: number }> {
    if (!this.#isStaleEpoch(epoch)) {
      this.#backoffAttempt = 0;
      this.#lastError = null;
      this.#nextRetryAt = null;
    }

    const acks: OutboxAck[] = [];
    for (const acc of json.accepted) {
      const sent = sentByOpId.get(acc.opId);
      if (sent) {
        acks.push({
          opId: sent.opId,
          entity: sent.entity,
          id: sent.id,
          updatedAt: sent.updatedAt,
          clientRev: sent.clientRev,
          seq: acc.seq,
        });
      }
    }

    if (acks.length > 0) {
      await this.#storage.acknowledgeOutboxEntries(acks);
    }

    for (const conflict of json.conflicts) {
      const sent = sentByOpId.get(conflict.opId);
      await this.#storage.applyConflictRecord(conflict, sent);
    }

    return {
      acceptedCount: acks.length,
      conflictCount: json.conflicts.length,
      serverSeq: json.serverSeq,
    };
  }

  async #quarantineOutboxEntry(
    entry: OutboxEntry,
    status: number,
    epoch: number,
    cycleEpoch: number,
  ): Promise<void> {
    await this.#storage.acknowledgeOutboxEntries([
      {
        opId: entry.opId,
        entity: entry.entity,
        id: entry.id,
        updatedAt: entry.updatedAt,
        clientRev: entry.clientRev,
      },
    ]);
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return;
    }
    const pending = await this.#storage.countOutbox();
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return;
    }
    this.#pendingOutboxCount = pending;
    const message = `Quarantined non-retryable sync op ${entry.opId} (${entry.entity}:${entry.id}) after HTTP ${status}.`;
    this.#lastError = message;
    this.#emit({
      type: "error",
      message,
      snapshot: this.getSnapshot(),
    });
  }

  async #isolateAndQuarantineBatch(
    clientId: string,
    safeBatch: readonly OutboxEntry[],
    batchStatus: number,
    epoch: number,
    cycleEpoch: number,
  ): Promise<{
    authRequired: boolean;
    acceptedCount: number;
    conflictCount: number;
    serverSeq: number;
  }> {
    if (safeBatch.length === 1 && safeBatch[0]) {
      await this.#quarantineOutboxEntry(safeBatch[0], batchStatus, epoch, cycleEpoch);
      return { authRequired: false, acceptedCount: 0, conflictCount: 0, serverSeq: this.#cursor };
    }

    let acceptedCount = 0;
    let conflictCount = 0;
    let latestSeq = this.#cursor;
    let lastQuarantinedError: string | null = null;

    for (const entry of safeBatch) {
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        break;
      }
      const headers = await this.#buildHeaders({ "Content-Type": "application/json" });
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        break;
      }
      const singlePayload: SyncPushRequest = {
        clientId,
        ops: [outboxEntryToSyncOp(entry)],
      };
      const response = await this.#fetchWithAbort(`${this.#apiBaseUrl}/api/sync/push`, {
        method: "POST",
        headers,
        body: JSON.stringify(singlePayload),
      });
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        break;
      }
      if (response.status === 401) {
        this.#enterAuthRequired();
        return { authRequired: true, acceptedCount, conflictCount, serverSeq: latestSeq };
      }
      if (
        isQuarantinablePayloadErrorStatus(response.status) ||
        isConflictPushStatus(response.status)
      ) {
        await this.#quarantineOutboxEntry(entry, response.status, epoch, cycleEpoch);
        lastQuarantinedError = this.#lastError;
        continue;
      }
      if (!response.ok) {
        throw new SyncHttpError(response.status, `Sync push failed with HTTP ${response.status}`);
      }
      const json: unknown = await response.json();
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        break;
      }
      if (!isSyncPushResponse(json)) {
        throw new Error("Invalid response schema from /api/sync/push");
      }
      const applied = await this.#applyPushResponse(json, new Map([[entry.opId, entry]]), epoch);
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        break;
      }
      acceptedCount += applied.acceptedCount;
      conflictCount += applied.conflictCount;
      latestSeq = Math.max(latestSeq, applied.serverSeq);
    }

    if (lastQuarantinedError !== null && !this.#isCycleAborted(epoch, cycleEpoch)) {
      this.#lastError = lastQuarantinedError;
    }

    return { authRequired: false, acceptedCount, conflictCount, serverSeq: latestSeq };
  }

  async #runPush(epoch: number, cycleEpoch: number): Promise<void> {
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return;
    }
    const initialCount = await this.#storage.countOutbox();
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return;
    }
    this.#pendingOutboxCount = initialCount;
    if (initialCount === 0) {
      this.#transition("idle");
      return;
    }

    this.#transition("pushing");
    const meta = await this.#storage.getSyncMeta();
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return;
    }
    const attemptedOpIds = new Set<string>();
    const conflictPullRetriedOpIds = new Set<string>();
    let latestServerSeq = this.#cursor;
    let totalAccepted = 0;
    let totalConflicts = 0;

    try {
      while (!this.#isCycleAborted(epoch, cycleEpoch)) {
        const batch = await this.#storage.listOutbox(this.#pushBatchSize);
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return;
        }
        if (batch.length === 0) {
          break;
        }

        // Defense-in-depth gate: never transmit unsafe/local-only provider_profiles.
        const safeBatch: OutboxEntry[] = [];
        const ops: SyncOp[] = [];
        for (const entry of batch) {
          if (attemptedOpIds.has(entry.opId)) {
            continue;
          }
          if (entry.entity === "provider_profiles") {
            if (
              containsPlaintextSecretField(entry.record) ||
              !isCloudSafeProviderProfilePayload(entry.record)
            ) {
              continue;
            }
          }
          if (entry.entity === "user_settings" && containsPlaintextSecretField(entry.record)) {
            continue;
          }
          if (
            entry.entity === "chat_messages" &&
            (containsPlaintextSecretInChatMessageRecord(entry.record) ||
              !isValidChatMessageSyncPayload(entry.record, entry.deletedAt !== null))
          ) {
            continue;
          }
          attemptedOpIds.add(entry.opId);
          safeBatch.push(entry);
          ops.push(outboxEntryToSyncOp(entry));
        }

        if (ops.length === 0) {
          break;
        }

        const payload: SyncPushRequest = {
          clientId: meta.clientId,
          ops,
        };

        const headers = await this.#buildHeaders({ "Content-Type": "application/json" });
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return;
        }
        const response = await this.#fetchWithAbort(`${this.#apiBaseUrl}/api/sync/push`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return;
        }

        if (response.status === 401) {
          this.#enterAuthRequired();
          return;
        }

        if (isConflictPushStatus(response.status)) {
          const alreadyConvergedBatch = safeBatch.every((entry) =>
            conflictPullRetriedOpIds.has(entry.opId),
          );
          if (!alreadyConvergedBatch) {
            for (const entry of safeBatch) {
              conflictPullRetriedOpIds.add(entry.opId);
              attemptedOpIds.delete(entry.opId);
            }
            this.#pullFirstPending = true;
            const pullOutcome = await this.#runPull(epoch, cycleEpoch);
            if (pullOutcome !== "ok" || this.#isCycleAborted(epoch, cycleEpoch)) {
              return;
            }
            this.#pullFirstPending = false;
            latestServerSeq = Math.max(latestServerSeq, this.#cursor);
            const remainingAfterPull = await this.#storage.countOutbox();
            if (this.#isCycleAborted(epoch, cycleEpoch)) {
              return;
            }
            this.#pendingOutboxCount = remainingAfterPull;
            if (remainingAfterPull === 0) {
              break;
            }
            this.#transition("pushing");
            continue;
          }

          const isolated = await this.#isolateAndQuarantineBatch(
            meta.clientId,
            safeBatch,
            response.status,
            epoch,
            cycleEpoch,
          );
          if (isolated.authRequired || this.#isCycleAborted(epoch, cycleEpoch)) {
            return;
          }
          totalAccepted += isolated.acceptedCount;
          totalConflicts += isolated.conflictCount;
          latestServerSeq = Math.max(latestServerSeq, isolated.serverSeq);
          const remainingAfterQuarantine = await this.#storage.countOutbox();
          if (this.#isCycleAborted(epoch, cycleEpoch)) {
            return;
          }
          this.#pendingOutboxCount = remainingAfterQuarantine;
          if (remainingAfterQuarantine === 0) {
            break;
          }
          continue;
        }

        if (isQuarantinablePayloadErrorStatus(response.status)) {
          const isolated = await this.#isolateAndQuarantineBatch(
            meta.clientId,
            safeBatch,
            response.status,
            epoch,
            cycleEpoch,
          );
          if (isolated.authRequired || this.#isCycleAborted(epoch, cycleEpoch)) {
            return;
          }
          totalAccepted += isolated.acceptedCount;
          totalConflicts += isolated.conflictCount;
          latestServerSeq = Math.max(latestServerSeq, isolated.serverSeq);
          const remainingAfterQuarantine = await this.#storage.countOutbox();
          if (this.#isCycleAborted(epoch, cycleEpoch)) {
            return;
          }
          this.#pendingOutboxCount = remainingAfterQuarantine;
          if (remainingAfterQuarantine === 0) {
            break;
          }
          continue;
        }

        if (!response.ok) {
          throw new SyncHttpError(response.status, `Sync push failed with HTTP ${response.status}`);
        }

        const json: unknown = await response.json();
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return;
        }
        if (!isSyncPushResponse(json)) {
          throw new Error("Invalid response schema from /api/sync/push");
        }

        const sentByOpId = new Map<string, OutboxEntry>();
        for (const entry of safeBatch) {
          sentByOpId.set(entry.opId, entry);
        }

        const applied = await this.#applyPushResponse(json, sentByOpId, epoch);
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return;
        }
        totalAccepted += applied.acceptedCount;
        totalConflicts += applied.conflictCount;
        latestServerSeq = Math.max(latestServerSeq, applied.serverSeq);

        const pushedAt = this.#now();
        await this.#storage.updateSyncMeta({ lastPushAt: pushedAt, lastSyncAt: pushedAt });
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return;
        }
        this.#lastSyncAt = pushedAt;
        const remainingCount = await this.#storage.countOutbox();
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return;
        }
        this.#pendingOutboxCount = remainingCount;

        if (this.#pendingOutboxCount === 0) {
          break;
        }
      }

      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }

      const currentMeta = await this.#storage.getSyncMeta();
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }
      this.#cursor = currentMeta.cursor;
      const finalOutboxCount = await this.#storage.countOutbox();
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }
      this.#pendingOutboxCount = finalOutboxCount;

      this.#emit({
        type: "push_completed",
        acceptedCount: totalAccepted,
        conflictCount: totalConflicts,
        serverSeq: latestServerSeq,
        snapshot: this.getSnapshot(),
      });

      if (totalAccepted > 0 || totalConflicts > 0) {
        this.#tabSyncChannel?.broadcast(
          totalConflicts > 0 ? "remote_applied" : "local_mutation",
          Math.max(this.#cursor, latestServerSeq),
        );
      }

      // Planner §2.3: Pushing --> Pulling if serverSeq > localCursor.
      if (latestServerSeq > this.#cursor) {
        const pullOutcome = await this.#runPull(epoch, cycleEpoch);
        if (pullOutcome === "ok" && !this.#isCycleAborted(epoch, cycleEpoch)) {
          const remaining = await this.#storage.countOutbox();
          if (this.#isCycleAborted(epoch, cycleEpoch)) {
            return;
          }
          this.#pendingOutboxCount = remaining;
          // Only re-queue another push immediately when this batch made forward progress
          // (prevents infinite push-pull loops if server rejects/ignores an op without ack/conflict).
          if (remaining > 0 && (totalAccepted > 0 || totalConflicts > 0)) {
            this.#queuedIntent = this.#mergeIntent(this.#queuedIntent, "push");
          }
          this.#transition("idle");
        }
        return;
      }

      this.#transition("idle");
    } catch (err) {
      this.#handleSyncFailure(err, "push", epoch, cycleEpoch);
    }
  }

  async #runPull(epoch: number, cycleEpoch: number): Promise<"ok" | "stopped" | "failed"> {
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return "stopped";
    }
    this.#transition("pulling");

    let pages = 0;
    let appliedCount = 0;

    try {
      while (!this.#isCycleAborted(epoch, cycleEpoch)) {
        const meta = await this.#storage.getSyncMeta();
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return "stopped";
        }
        const cursor = meta.cursor;
        this.#cursor = cursor;

        const headers = await this.#buildHeaders();
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return "stopped";
        }
        const url = `${this.#apiBaseUrl}/api/sync/pull?cursor=${cursor}&limit=${this.#pullLimit}`;
        const response = await this.#fetchWithAbort(url, {
          method: "GET",
          headers,
        });
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return "stopped";
        }

        if (response.status === 401) {
          this.#enterAuthRequired();
          return "failed";
        }

        if (response.status === 410) {
          const resyncOk = await this.#runFullResync(epoch, cycleEpoch);
          return this.#isCycleAborted(epoch, cycleEpoch) ? "stopped" : resyncOk ? "ok" : "failed";
        }

        if (!response.ok) {
          throw new SyncHttpError(response.status, `Sync pull failed with HTTP ${response.status}`);
        }

        const json: unknown = await response.json();
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return "stopped";
        }
        if (!isSyncPullResponse(json)) {
          throw new Error("Invalid response schema from /api/sync/pull");
        }

        this.#backoffAttempt = 0;
        this.#lastError = null;
        this.#nextRetryAt = null;

        const pulledAt = this.#now();
        const pageApplied = await this.#storage.applyRemoteChanges(json.changes, {
          nextCursor: json.nextCursor,
          syncedAt: pulledAt,
        });
        if (typeof pageApplied === "number" && Number.isFinite(pageApplied)) {
          appliedCount += pageApplied;
        } else {
          for (const entity of SYNC_ENTITY_NAMES) {
            appliedCount += json.changes[entity]?.length ?? 0;
          }
        }
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return "stopped";
        }
        this.#cursor = json.nextCursor;
        this.#lastSyncAt = pulledAt;
        const pendingAfterPull = await this.#storage.countOutbox();
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return "stopped";
        }
        this.#pendingOutboxCount = pendingAfterPull;
        pages += 1;

        if (!json.hasMore || json.nextCursor <= cursor) {
          break;
        }
      }

      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return "stopped";
      }

      this.#emit({
        type: "pull_completed",
        cursor: this.#cursor,
        pages,
        appliedCount,
        snapshot: this.getSnapshot(),
      });

      if (appliedCount > 0) {
        this.#tabSyncChannel?.broadcast("remote_applied", this.#cursor);
      }

      return "ok";
    } catch (err) {
      this.#handleSyncFailure(err, "pull", epoch, cycleEpoch);
      return "failed";
    }
  }

  async #runFullResync(epoch: number, cycleEpoch: number): Promise<boolean> {
    if (this.#isCycleAborted(epoch, cycleEpoch)) {
      return false;
    }
    this.#transition("full_resync");

    try {
      const headers = await this.#buildHeaders();
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return false;
      }
      const response = await this.#fetchWithAbort(`${this.#apiBaseUrl}/api/sync/snapshot`, {
        method: "GET",
        headers,
      });
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return false;
      }

      if (response.status === 401) {
        this.#enterAuthRequired();
        return false;
      }
      if (!response.ok) {
        throw new SyncHttpError(
          response.status,
          `Sync snapshot failed with HTTP ${response.status}`,
        );
      }

      const json: unknown = await response.json();
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return false;
      }
      if (!isSyncSnapshotResponse(json)) {
        throw new Error("Invalid response schema from /api/sync/snapshot");
      }

      this.#backoffAttempt = 0;
      this.#lastError = null;
      this.#nextRetryAt = null;

      const syncedAt = this.#now();
      await this.#storage.replaceAllSyncedEntities(json.changes, {
        headSeq: json.headSeq,
        syncedAt,
      });
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return false;
      }
      this.#cursor = json.headSeq;
      this.#lastSyncAt = syncedAt;
      const pendingAfterResync = await this.#storage.countOutbox();
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return false;
      }
      this.#pendingOutboxCount = pendingAfterResync;

      let snapshotRecordCount = 0;
      for (const entity of SYNC_ENTITY_NAMES) {
        snapshotRecordCount += json.changes[entity]?.length ?? 0;
      }

      this.#emit({
        type: "full_resync_completed",
        headSeq: json.headSeq,
        appliedCount: snapshotRecordCount,
        snapshot: this.getSnapshot(),
      });

      this.#tabSyncChannel?.broadcast("remote_applied", json.headSeq);

      return true;
    } catch (err) {
      this.#handleSyncFailure(err, "full_resync", epoch, cycleEpoch);
      return false;
    }
  }

  #enterAuthRequired(broadcast = true): void {
    this.#cycleEpoch += 1;
    this.#clearDebounceTimer();
    this.#clearBackoffTimer();
    this.#clearPollTimer();
    this.#queuedIntent = null;
    if (this.#activeFetch) {
      this.#activeFetch.reason = "auth_required";
      this.#activeFetch.controller.abort();
      this.#activeFetch = null;
    }
    this.#lastError = "Authentication required (HTTP 401).";
    this.#transition("auth_required");
    if (broadcast && this.#credentials !== "omit") {
      this.#tabSyncChannel?.broadcast("auth_changed");
    }
  }

  #computeBackoffDelayMs(attempt: number): number {
    const expDelay = Math.min(
      this.#backoffMaxMs,
      this.#backoffBaseMs * 2 ** Math.max(0, attempt - 1),
    );
    if (this.#backoffJitterRatio <= 0) {
      return expDelay;
    }
    const jitter = (this.#random() * 2 - 1) * this.#backoffJitterRatio * expDelay;
    return Math.max(1, Math.min(this.#backoffMaxMs, Math.round(expDelay + jitter)));
  }

  #handleSyncFailure(
    err: unknown,
    failedOperation: "push" | "pull" | "full_resync",
    epoch: number,
    cycleEpoch: number,
  ): void {
    if (this.#isCycleAborted(epoch, cycleEpoch) || err instanceof IntentionalAbortError) {
      return;
    }
    if (!this.#isOnline()) {
      this.handleOffline();
      return;
    }

    const message = err instanceof Error ? err.message : "Sync request failed.";
    this.#lastError = message;
    this.#backoffAttempt += 1;

    const delayMs = this.#computeBackoffDelayMs(this.#backoffAttempt);
    // Clear any prior timer BEFORE assigning #nextRetryAt so #nextRetryAt is preserved in snapshot.
    this.#clearBackoffTimer();
    this.#nextRetryAt = this.#now() + delayMs;
    this.#transition("backoff");
    this.#emit({
      type: "error",
      message,
      snapshot: this.getSnapshot(),
    });

    this.#backoffTimer = this.#timers.setTimeout(() => {
      this.#backoffTimer = null;
      this.#nextRetryAt = null;
      if (this.#isCycleAborted(epoch, cycleEpoch)) {
        return;
      }
      if (!this.#isOnline()) {
        this.handleOffline();
        return;
      }
      void (async () => {
        if (this.#pullFirstPending) {
          await this.#requestCycle("pull_then_push");
          return;
        }
        if (failedOperation === "full_resync") {
          await this.#requestCycle("full_resync");
          return;
        }
        const pendingCount = await this.#storage.countOutbox();
        if (this.#isCycleAborted(epoch, cycleEpoch)) {
          return;
        }
        this.#pendingOutboxCount = pendingCount;
        await this.#requestCycle(pendingCount > 0 ? "push" : "pull");
      })();
    }, delayMs);
  }
}
