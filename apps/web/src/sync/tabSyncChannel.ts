import { generateStorageId } from "../adapters/storage.js";

export const TAB_SYNC_CHANNEL_NAME = "adhd-brainstorm-sync-v1" as const;

export type TabSyncAuthReason = "logged_out" | "vault_rotated";

export type TabSyncMessageType =
  | "local_mutation"
  | "remote_applied"
  | "auth_changed"
  | "vault_rotated";

export interface TabSyncMessage {
  readonly type: TabSyncMessageType;
  readonly senderTabId: string;
  readonly cursor?: number;
  readonly timestamp: number;
}

export interface BroadcastChannelLike {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

export type BroadcastChannelFactory = (name: string) => BroadcastChannelLike;

export interface TabSyncChannelOptions {
  readonly channelName?: string;
  readonly tabId?: string;
  readonly channelFactory?: BroadcastChannelFactory;
  readonly now?: () => number;
}

export type TabSyncListener = (message: TabSyncMessage) => void;

const VALID_MESSAGE_TYPES: ReadonlySet<string> = new Set<TabSyncMessageType>([
  "local_mutation",
  "remote_applied",
  "auth_changed",
  "vault_rotated",
]);

function isValidTabSyncMessage(value: unknown): value is TabSyncMessage {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.type === "string" &&
    VALID_MESSAGE_TYPES.has(rec.type) &&
    typeof rec.senderTabId === "string" &&
    rec.senderTabId.length > 0 &&
    typeof rec.timestamp === "number" &&
    Number.isFinite(rec.timestamp) &&
    (rec.cursor === undefined || (typeof rec.cursor === "number" && Number.isFinite(rec.cursor)))
  );
}

function defaultBroadcastChannelFactory(name: string): BroadcastChannelLike | null {
  if (typeof globalThis.BroadcastChannel !== "function") {
    return null;
  }
  try {
    return new globalThis.BroadcastChannel(name) as unknown as BroadcastChannelLike;
  } catch {
    return null;
  }
}

/**
 * Same-browser 0ms cross-tab sync notification channel built on `BroadcastChannel`.
 *
 * - Gracefully degrades to a no-op when `BroadcastChannel` is unavailable.
 * - Filters out messages originating from its own `tabId` to guarantee zero echo loops.
 */
export class TabSyncChannel {
  readonly tabId: string;
  readonly channelName: string;
  readonly #now: () => number;
  readonly #listeners = new Set<TabSyncListener>();
  #channel: BroadcastChannelLike | null;
  #closed = false;

  constructor(options: TabSyncChannelOptions = {}) {
    this.channelName = options.channelName ?? TAB_SYNC_CHANNEL_NAME;
    this.tabId = options.tabId ?? generateStorageId("tab");
    this.#now = options.now ?? (() => Date.now());
    this.#channel = options.channelFactory
      ? options.channelFactory(this.channelName)
      : defaultBroadcastChannelFactory(this.channelName);

    if (this.#channel) {
      this.#channel.onmessage = (event: MessageEvent<unknown>) => {
        if (this.#closed) {
          return;
        }
        const data = event.data;
        if (!isValidTabSyncMessage(data)) {
          return;
        }
        // Strictly ignore self-originated messages to prevent echo loops.
        if (data.senderTabId === this.tabId) {
          return;
        }
        for (const listener of this.#listeners) {
          try {
            listener(data);
          } catch (err) {
            console.error("[TabSyncChannel] Listener error:", err);
          }
        }
      };
    }
  }

  get isSupported(): boolean {
    return this.#channel !== null && !this.#closed;
  }

  subscribe(listener: TabSyncListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  broadcast(type: TabSyncMessageType, cursor?: number): void {
    if (this.#closed || !this.#channel) {
      return;
    }
    const message: TabSyncMessage = {
      type,
      senderTabId: this.tabId,
      ...(cursor !== undefined && Number.isFinite(cursor) ? { cursor } : {}),
      timestamp: this.#now(),
    };
    try {
      this.#channel.postMessage(message);
    } catch {
      // Ignore closed/unusable BroadcastChannel errors gracefully.
    }
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#listeners.clear();
    if (this.#channel) {
      this.#channel.onmessage = null;
      try {
        this.#channel.close();
      } catch {
        // Ignore close errors.
      }
      this.#channel = null;
    }
  }
}
