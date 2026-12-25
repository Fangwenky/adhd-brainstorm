import {
  AI_META_BOUNDS,
  type AiNodeMeta,
  type CanvasEdge,
  type CanvasNode,
  type ChatMessage,
  compareLwwStamp,
  containsPlaintextSecretField,
  containsPlaintextSecretInChatMessageRecord,
  createTableData,
  deriveSummary,
  isCanvasNodeKind,
  isChatMessageRole,
  isCloudSafeProviderProfile,
  isCloudSafeProviderProfilePayload,
  isEncryptedSecretJson,
  isForbiddenSecretKey,
  isKeyPointsSource,
  isSourceSelection,
  isStreamUsageStats,
  isTableData,
  isValidChatMessageSyncPayload,
  isValidUserSettingsSyncPayload,
  type NodeSourceCitation,
  nextMonotonicTimestamp,
  type ProviderProfile,
  parseSyncedUserSettingsJson,
  type SourceSelection,
  type StreamUsageStats,
  SYNC_ENTITY_NAMES,
  type SyncChatMessageRecord,
  type SyncConflict,
  type SyncEdgeRecord,
  type SyncEntityChanges,
  type SyncEntityName,
  type SyncEntityRecord,
  type SyncEntityRecordMap,
  type SyncMetadataColumns,
  type SyncNodeRecord,
  type SyncOp,
  type SyncProviderProfileRecord,
  type SyncUserSettingsRecord,
  type SyncWorkspaceRecord,
  sanitizeNodeSourceCitations,
  summarizeTableData,
  type TableData,
  type TimelineTask,
} from "@adhd-brainstorm/shared";

export interface LocalSecretRecord {
  profileId: string;
  secret: string;
  updatedAt: number;
}

export interface VaultKeyRecord {
  readonly id: string;
  readonly vaultSalt: string;
  readonly key: CryptoKey;
  readonly updatedAt: number;
}

export interface SyncMetaState {
  clientId: string;
  cursor: number;
  lastSyncAt: number | null;
  lastPushAt: number | null;
  lastPullAt: number | null;
}

export interface OutboxEntry<E extends SyncEntityName = SyncEntityName> {
  key: `${E}:${string}`;
  opId: string;
  entity: E;
  id: string;
  record: SyncEntityRecordMap[E];
  updatedAt: number;
  clientRev: number;
  deletedAt: number | null;
  enqueuedAt: number;
}

export interface OutboxAck {
  opId: string;
  entity: SyncEntityName;
  id: string;
  updatedAt: number;
  clientRev: number;
  seq?: number;
}

export interface ListEntitiesOptions {
  includeDeleted?: boolean;
  workspaceId?: string;
}

export interface PutEntityOptions {
  /**
   * When true, writes locally without enqueuing into `local_outbox`.
   * Used for mid-stream 1000ms checkpoints so active streaming never triggers D1 pushes.
   */
  skipOutbox?: boolean;
  now?: number;
  /**
   * When true, performs an atomic insert-if-absent check within the storage write transaction.
   * If an entity row (including a tombstone) or pending outbox entry already exists for `input.id`,
   * skips writing to both the entity store and outbox and returns the existing record with
   * `outboxEntry: null` and `skipped: true`.
   */
  onlyIfAbsent?: boolean;
}

export interface DeleteEntityOptions {
  skipOutbox?: boolean;
  now?: number;
}

export interface LocalEntityPurgeTarget {
  readonly entity: SyncEntityName;
  readonly id: string;
}

export interface PurgeLocalEntitiesOptions {
  /**
   * When true (or when `expectedUpdatedAt` is specified), atomically verifies EVERY target in
   * the batch inside a single readwrite transaction before deleting any row:
   * - No target may have a pending entry in `local_outbox`.
   * - Every existing entity row must satisfy `deleted_at === null && seq === 0` and
   *   `updated_at === expectedUpdatedAt` (when `expectedUpdatedAt` is provided).
   * If ANY single target fails, the entire batch is skipped cleanly (0 rows deleted).
   */
  readonly onlyIfUntouchedSeed?: boolean;
  readonly expectedUpdatedAt?: number;
}

export interface ApplyRemoteOptions {
  nextCursor?: number;
  syncedAt?: number;
}

export interface ReplaceAllOptions {
  headSeq: number;
  syncedAt?: number;
}

export type SyncEntityWriteInput<E extends SyncEntityName> = Omit<
  SyncEntityRecordMap[E],
  keyof SyncMetadataColumns
> &
  Partial<SyncMetadataColumns>;

export interface PutEntityResult<E extends SyncEntityName> {
  record: SyncEntityRecordMap[E];
  outboxEntry: OutboxEntry<E> | null;
  skipped?: boolean;
}

export interface StorageAdapter {
  getEntity<E extends SyncEntityName>(
    entity: E,
    id: string,
  ): Promise<SyncEntityRecordMap[E] | null>;

  listEntities<E extends SyncEntityName>(
    entity: E,
    options?: ListEntitiesOptions,
  ): Promise<SyncEntityRecordMap[E][]>;

  putEntity<E extends SyncEntityName>(
    entity: E,
    input: SyncEntityWriteInput<E>,
    options?: PutEntityOptions,
  ): Promise<PutEntityResult<E>>;

  deleteEntity<E extends SyncEntityName>(
    entity: E,
    id: string,
    options?: DeleteEntityOptions,
  ): Promise<PutEntityResult<E> | null>;

  listChatMessages(
    workspaceId: string,
    options?: { includeDeleted?: boolean },
  ): Promise<SyncChatMessageRecord[]>;

  saveChatMessage(
    input: SyncEntityWriteInput<"chat_messages">,
    options?: PutEntityOptions,
  ): Promise<PutEntityResult<"chat_messages">>;

  deleteChatMessage(
    id: string,
    options?: DeleteEntityOptions,
  ): Promise<PutEntityResult<"chat_messages"> | null>;

  /**
   * Physically removes local-only rows WITHOUT writing tombstones and WITHOUT enqueuing into or
   * deleting from `local_outbox`. Used exclusively for safe local-only schema migrations (e.g.,
   * pruning untouched legacy demo satellites).
   */
  purgeLocalEntities(
    targets: readonly LocalEntityPurgeTarget[],
    options?: PurgeLocalEntitiesOptions,
  ): Promise<number>;

  getLocalSecret(profileId: string): Promise<string | null>;
  setLocalSecret(profileId: string, secret: string, now?: number): Promise<void>;
  deleteLocalSecret(profileId: string): Promise<void>;
  listLocalSecretProfileIds(): Promise<string[]>;

  getVaultKey(id: string): Promise<VaultKeyRecord | null>;
  putVaultKey(record: VaultKeyRecord): Promise<void>;
  deleteVaultKey(id: string): Promise<void>;
  clearVaultKeys(): Promise<void>;

  getSyncMeta(): Promise<SyncMetaState>;
  updateSyncMeta(patch: Partial<SyncMetaState>): Promise<SyncMetaState>;

  listOutbox(limit?: number): Promise<OutboxEntry[]>;
  countOutbox(): Promise<number>;
  acknowledgeOutboxEntries(acks: readonly OutboxAck[]): Promise<number>;
  applyConflictRecord(
    conflict: SyncConflict,
    sentEntry?: Pick<OutboxEntry, "opId" | "entity" | "id" | "updatedAt" | "clientRev">,
  ): Promise<void>;

  applyRemoteChanges(
    changes: Partial<SyncEntityChanges>,
    options?: ApplyRemoteOptions,
  ): Promise<number>;

  replaceAllSyncedEntities(changes: SyncEntityChanges, options: ReplaceAllOptions): Promise<void>;

  /**
   * Atomically wipes ALL local stores (all synced entities including `local_only` provider_profiles,
   * `local_outbox`, `local_secrets`, `vault_keys`, and sync metadata) for logout-with-clear.
   */
  clearAllLocalData(): Promise<void>;

  close(): Promise<void>;
}

export class StorageSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageSecurityError";
  }
}

export function makeOutboxKey<E extends SyncEntityName>(entity: E, id: string): `${E}:${string}` {
  return `${entity}:${id}`;
}

/**
 * Atomic transaction-level precondition for `purgeLocalEntities`.
 * - Rejects any target that has a pending `local_outbox` entry (and `purgeLocalEntities` NEVER
 *   deletes entries from `local_outbox`).
 * - When `onlyIfUntouchedSeed` or `expectedUpdatedAt` is specified, every existing entity row
 *   must satisfy `deleted_at === null && seq === 0` and exact `expectedUpdatedAt` match.
 */
export function satisfiesPurgePrecondition(
  existing: SyncEntityRecord | undefined,
  existingOutbox: OutboxEntry | undefined,
  options?: PurgeLocalEntitiesOptions,
): boolean {
  if (existingOutbox !== undefined) {
    return false;
  }
  const checkUntouchedSeed =
    options?.onlyIfUntouchedSeed === true || options?.expectedUpdatedAt !== undefined;
  if (!checkUntouchedSeed) {
    return true;
  }
  if (existing === undefined) {
    return true;
  }
  if (existing.deleted_at !== null || existing.seq !== 0) {
    return false;
  }
  if (
    options?.expectedUpdatedAt !== undefined &&
    existing.updated_at !== options.expectedUpdatedAt
  ) {
    return false;
  }
  return true;
}

let fallbackCounter = 0;

export function generateStorageId(prefix: string): string {
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.randomUUID === "function") {
    return `${prefix}_${webCrypto.randomUUID()}`;
  }
  fallbackCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${fallbackCounter.toString(36)}`;
}

export function createInitialSyncMeta(clientId?: string): SyncMetaState {
  return {
    clientId: clientId && clientId.trim().length > 0 ? clientId : generateStorageId("client"),
    cursor: 0,
    lastSyncAt: null,
    lastPushAt: null,
    lastPullAt: null,
  };
}

export function outboxEntryToSyncOp(entry: OutboxEntry): SyncOp {
  return {
    opId: entry.opId,
    entity: entry.entity,
    id: entry.id,
    record: { ...entry.record },
    updatedAt: entry.updatedAt,
    clientRev: entry.clientRev,
    deletedAt: entry.deletedAt,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripForbiddenKeysDeep(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripForbiddenKeysDeep(item, depth + 1));
  }
  const clean: Record<string, unknown> = {};
  for (const [key, fieldValue] of Object.entries(value as Record<string, unknown>)) {
    if (isForbiddenSecretKey(key)) {
      continue;
    }
    clean[key] = stripForbiddenKeysDeep(fieldValue, depth + 1);
  }
  return clean;
}

/**
 * Strips any plaintext secret fields from a `provider_profiles` record (both top-level and inside
 * `config_json`) and fail-closed validates `encrypted_secret`.
 */
export function sanitizeProviderProfileRecord(
  raw: SyncProviderProfileRecord,
): SyncProviderProfileRecord {
  const strippedTop = stripForbiddenKeysDeep(raw) as Record<string, unknown>;

  let cleanConfigJson = "{}";
  if (typeof strippedTop.config_json === "string") {
    let parsedConfig: unknown;
    try {
      parsedConfig = JSON.parse(strippedTop.config_json);
    } catch {
      throw new StorageSecurityError("Provider profile config_json must be valid JSON.");
    }
    if (!isPlainRecord(parsedConfig)) {
      throw new StorageSecurityError("Provider profile config_json must be a JSON object.");
    }
    const strippedConfig = stripForbiddenKeysDeep(parsedConfig);
    if (containsPlaintextSecretField(strippedConfig)) {
      throw new StorageSecurityError(
        "Provider profile config_json failed fail-closed plaintext secret check.",
      );
    }
    cleanConfigJson = JSON.stringify(strippedConfig);
  }

  const encryptedSecret =
    strippedTop.encrypted_secret === null || strippedTop.encrypted_secret === undefined
      ? null
      : strippedTop.encrypted_secret;
  if (encryptedSecret !== null && !isEncryptedSecretJson(encryptedSecret)) {
    throw new StorageSecurityError(
      "Provider profile encrypted_secret must be null or a valid v1/v2 encrypted envelope.",
    );
  }

  const sanitized: SyncProviderProfileRecord = {
    id: String(strippedTop.id),
    name: String(strippedTop.name),
    adapter_kind: strippedTop.adapter_kind as SyncProviderProfileRecord["adapter_kind"],
    base_url: String(strippedTop.base_url ?? ""),
    default_model: String(strippedTop.default_model ?? ""),
    config_json: cleanConfigJson,
    encrypted_secret: encryptedSecret,
    sync_scope: strippedTop.sync_scope as SyncProviderProfileRecord["sync_scope"],
    created_at: Number(strippedTop.created_at),
    updated_at: Number(strippedTop.updated_at),
    deleted_at:
      strippedTop.deleted_at === null || strippedTop.deleted_at === undefined
        ? null
        : Number(strippedTop.deleted_at),
    client_rev: Number(strippedTop.client_rev),
    client_id: String(strippedTop.client_id),
    seq: Number(strippedTop.seq),
  };

  if (containsPlaintextSecretField(sanitized)) {
    throw new StorageSecurityError(
      "Provider profile failed fail-closed plaintext secret verification.",
    );
  }

  return sanitized;
}

/**
 * Validates and canonicalizes a `user_settings` sync record, failing closed on any
 * plaintext secret fields, prototype pollution keys, or invalid setting values.
 */
export function sanitizeUserSettingsRecord(raw: SyncUserSettingsRecord): SyncUserSettingsRecord {
  if (containsPlaintextSecretField(raw)) {
    throw new StorageSecurityError(
      "User settings rejected: plaintext secret fields are forbidden.",
    );
  }

  const deletedAt =
    raw.deleted_at === null || raw.deleted_at === undefined ? null : Number(raw.deleted_at);

  let cleanSettingsJson: string;
  if (deletedAt !== null && (raw.settings_json === "{}" || raw.settings_json === "")) {
    cleanSettingsJson = "{}";
  } else {
    const parsed = parseSyncedUserSettingsJson(raw.settings_json);
    if (!parsed) {
      throw new StorageSecurityError(
        "User settings rejected: settings_json failed strict schema and safety validation.",
      );
    }
    cleanSettingsJson = JSON.stringify(parsed);
  }

  return {
    id: String(raw.id),
    settings_json: cleanSettingsJson,
    created_at: Number(raw.created_at),
    updated_at: Number(raw.updated_at),
    deleted_at: deletedAt,
    client_rev: Number(raw.client_rev),
    client_id: String(raw.client_id),
    seq: Number(raw.seq),
  };
}

/**
 * Validates and canonicalizes a `chat_messages` sync record, failing closed on invalid roles,
 * missing workspace_id, oversized/malformed JSON fields, or plaintext secret keys.
 */
export function sanitizeChatMessageRecord(raw: SyncChatMessageRecord): SyncChatMessageRecord {
  const deletedAt =
    raw.deleted_at === null || raw.deleted_at === undefined ? null : Number(raw.deleted_at);
  if (
    containsPlaintextSecretInChatMessageRecord(raw) ||
    !isValidChatMessageSyncPayload(raw, deletedAt !== null)
  ) {
    throw new StorageSecurityError(
      "Chat message rejected: failed schema, size-limit, or plaintext-secret verification.",
    );
  }
  if (typeof raw.workspace_id !== "string" || raw.workspace_id.trim().length === 0) {
    throw new StorageSecurityError(
      "Chat message rejected: workspace_id must be a non-empty string.",
    );
  }
  const role = raw.role;
  if (!isChatMessageRole(role)) {
    throw new StorageSecurityError("Chat message rejected: role must be 'user' or 'assistant'.");
  }
  return {
    id: String(raw.id),
    workspace_id: raw.workspace_id,
    role,
    content: typeof raw.content === "string" ? raw.content : "",
    ops_json: typeof raw.ops_json === "string" ? raw.ops_json : null,
    referenced_node_ids_json:
      typeof raw.referenced_node_ids_json === "string" ? raw.referenced_node_ids_json : null,
    applied_summary_json:
      typeof raw.applied_summary_json === "string" ? raw.applied_summary_json : null,
    model: typeof raw.model === "string" ? raw.model : "",
    created_at: Number(raw.created_at),
    updated_at: Number(raw.updated_at),
    deleted_at: deletedAt,
    client_rev: Number(raw.client_rev),
    client_id: String(raw.client_id),
    seq: Number(raw.seq),
  };
}

export function syncProviderProfileToDomain(record: SyncProviderProfileRecord): ProviderProfile {
  let config: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(record.config_json);
    if (isPlainRecord(parsed)) {
      config = parsed;
    }
  } catch {
    config = {};
  }

  return {
    id: record.id,
    name: record.name,
    adapterKind: record.adapter_kind,
    baseUrl: record.base_url,
    defaultModel: record.default_model,
    config,
    encryptedSecret: record.encrypted_secret,
    syncScope: record.sync_scope,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at,
  };
}

export function providerProfileToSyncRecord(
  profile: ProviderProfile,
  meta: Partial<SyncMetadataColumns> = {},
): SyncProviderProfileRecord {
  return {
    id: profile.id,
    name: profile.name,
    adapter_kind: profile.adapterKind,
    base_url: profile.baseUrl,
    default_model: profile.defaultModel,
    config_json: JSON.stringify(profile.config ?? {}),
    encrypted_secret: profile.encryptedSecret,
    sync_scope: profile.syncScope,
    created_at: meta.created_at ?? profile.createdAt,
    updated_at: meta.updated_at ?? profile.updatedAt,
    deleted_at: meta.deleted_at !== undefined ? meta.deleted_at : profile.deletedAt,
    client_rev: meta.client_rev ?? 1,
    client_id: meta.client_id ?? "",
    seq: meta.seq ?? 0,
  };
}

export function isLocalOnlyProviderProfile(record: SyncProviderProfileRecord): boolean {
  return record.sync_scope === "local_only" || record.adapter_kind === "local_cli";
}

/**
 * Determines whether a local entity write is eligible for cloud outbox sync.
 * Enforces fail-closed checks on `provider_profiles`:
 * - Never enqueues `sync_scope === "local_only"` or `adapter_kind === "local_cli"`.
 * - Verifies cloud safety with shared `containsPlaintextSecretField`,
 *   `isCloudSafeProviderProfilePayload`, and `isCloudSafeProviderProfile`.
 */
export function isEligibleForCloudOutbox<E extends SyncEntityName>(
  entity: E,
  record: SyncEntityRecordMap[E],
): boolean {
  if (entity === "user_settings") {
    const settingsRec = record as SyncUserSettingsRecord;
    if (
      containsPlaintextSecretField(settingsRec) ||
      !isValidUserSettingsSyncPayload(settingsRec, settingsRec.deleted_at !== null)
    ) {
      throw new StorageSecurityError(
        "User settings rejected from cloud outbox: failed schema or plaintext-secret verification.",
      );
    }
    return true;
  }

  if (entity === "chat_messages") {
    const chatRec = record as SyncChatMessageRecord;
    if (
      containsPlaintextSecretInChatMessageRecord(chatRec) ||
      !isValidChatMessageSyncPayload(chatRec, chatRec.deleted_at !== null)
    ) {
      throw new StorageSecurityError(
        "Chat message rejected from cloud outbox: failed schema or plaintext-secret verification.",
      );
    }
    return true;
  }

  if (entity !== "provider_profiles") {
    return true;
  }

  const profile = record as SyncProviderProfileRecord;
  if (isLocalOnlyProviderProfile(profile)) {
    return false;
  }

  if (
    containsPlaintextSecretField(profile) ||
    !isCloudSafeProviderProfilePayload(profile) ||
    !isCloudSafeProviderProfile(syncProviderProfileToDomain(profile))
  ) {
    throw new StorageSecurityError(
      "Provider profile rejected from cloud outbox: failed cloud-safety verification.",
    );
  }

  return true;
}

export function normalizeSyncEntityRecord<E extends SyncEntityName>(
  entity: E,
  record: SyncEntityRecordMap[E],
): SyncEntityRecordMap[E] {
  if (entity === "workspaces") {
    const ws = record as SyncWorkspaceRecord;
    return {
      ...ws,
      default_card_kind: isCanvasNodeKind(ws.default_card_kind) ? ws.default_card_kind : "note",
    } as SyncEntityRecordMap[E];
  }
  if (entity === "nodes") {
    const node = record as SyncNodeRecord;
    return {
      ...node,
      is_root: node.is_root === 1 ? 1 : 0,
      table_json: typeof node.table_json === "string" ? node.table_json : null,
    } as SyncEntityRecordMap[E];
  }
  if (entity === "chat_messages") {
    const msg = record as SyncChatMessageRecord;
    return {
      ...msg,
      content: typeof msg.content === "string" ? msg.content : "",
      ops_json: typeof msg.ops_json === "string" ? msg.ops_json : null,
      referenced_node_ids_json:
        typeof msg.referenced_node_ids_json === "string" ? msg.referenced_node_ids_json : null,
      applied_summary_json:
        typeof msg.applied_summary_json === "string" ? msg.applied_summary_json : null,
      model: typeof msg.model === "string" ? msg.model : "",
    } as SyncEntityRecordMap[E];
  }
  return { ...record };
}

function isPositiveFiniteTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function prepareLocalEntityWrite<E extends SyncEntityName>(
  entity: E,
  input: SyncEntityWriteInput<E>,
  existing: SyncEntityRecordMap[E] | undefined,
  existingOutbox: OutboxEntry<E> | undefined,
  clientId: string,
  now: number,
  skipOutbox: boolean,
  hasExplicitNow = false,
): {
  record: SyncEntityRecordMap[E];
  outboxEntry: OutboxEntry<E> | null;
  removeExistingOutbox: boolean;
} {
  const requestedDeletedAt = input.deleted_at !== undefined ? input.deleted_at : null;
  const existingDeletedAt =
    existing !== undefined && existing.deleted_at !== null
      ? existing.deleted_at
      : existingOutbox !== undefined && existingOutbox.deletedAt !== null
        ? existingOutbox.deletedAt
        : null;

  // Hard tombstone non-resurrection invariant: a lagging non-deleted local write must NEVER
  // overwrite or resurrect a locally deleted entity or clobber its pending delete outbox entry.
  if (existingDeletedAt !== null && requestedDeletedAt === null) {
    const preservedTombstone = normalizeSyncEntityRecord(
      entity,
      (existing !== undefined && existing.deleted_at !== null
        ? { ...existing }
        : {
            ...(existingOutbox?.record ?? existing),
            deleted_at: existingDeletedAt,
          }) as SyncEntityRecordMap[E],
    );
    return {
      record: preservedTombstone,
      outboxEntry: null,
      removeExistingOutbox: false,
    };
  }

  const prevUpdatedAt =
    existing !== undefined || existingOutbox !== undefined
      ? Math.max(existing?.updated_at ?? 0, existingOutbox?.updatedAt ?? 0)
      : undefined;

  let updatedAt: number;
  if (skipOutbox && existing === undefined && existingOutbox === undefined) {
    if (hasExplicitNow && isPositiveFiniteTimestamp(now)) {
      updatedAt = now;
    } else if (isPositiveFiniteTimestamp(input.updated_at)) {
      updatedAt = input.updated_at;
    } else {
      updatedAt = nextMonotonicTimestamp(now, prevUpdatedAt);
    }
  } else {
    updatedAt = nextMonotonicTimestamp(now, prevUpdatedAt);
  }
  const prevClientRev = Math.max(existing?.client_rev ?? 0, existingOutbox?.clientRev ?? 0);
  const clientRev = prevClientRev + 1;
  const createdAt = input.created_at ?? existing?.created_at ?? updatedAt;
  const deletedAt = existingDeletedAt ?? requestedDeletedAt;
  const seq = input.seq ?? existing?.seq ?? 0;

  let record = {
    ...input,
    ...(entity === "workspaces"
      ? {
          default_card_kind:
            "default_card_kind" in input && isCanvasNodeKind(input.default_card_kind)
              ? input.default_card_kind
              : isCanvasNodeKind((existing as SyncWorkspaceRecord | undefined)?.default_card_kind)
                ? ((existing as SyncWorkspaceRecord).default_card_kind ?? "note")
                : "note",
        }
      : {}),
    ...(entity === "nodes"
      ? {
          is_root:
            "is_root" in input && input.is_root !== undefined
              ? input.is_root === 1
                ? 1
                : 0
              : (existing as SyncNodeRecord | undefined)?.is_root === 1
                ? 1
                : 0,
          table_json:
            "table_json" in input
              ? (input.table_json ?? null)
              : ((existing as SyncNodeRecord | undefined)?.table_json ?? null),
        }
      : {}),
    created_at: createdAt,
    updated_at: updatedAt,
    deleted_at: deletedAt,
    client_rev: clientRev,
    client_id: clientId,
    seq,
  } as SyncEntityRecordMap[E];

  if (entity === "provider_profiles") {
    record = sanitizeProviderProfileRecord(
      record as SyncProviderProfileRecord,
    ) as SyncEntityRecordMap[E];
  } else if (entity === "user_settings") {
    record = sanitizeUserSettingsRecord(record as SyncUserSettingsRecord) as SyncEntityRecordMap[E];
  } else if (entity === "chat_messages") {
    record = sanitizeChatMessageRecord(record as SyncChatMessageRecord) as SyncEntityRecordMap[E];
  }

  if (skipOutbox) {
    return { record, outboxEntry: null, removeExistingOutbox: false };
  }

  const eligible = isEligibleForCloudOutbox(entity, record);
  if (!eligible) {
    // If a profile transitioned from cloud -> local_only, drop any stale outbox entry.
    return { record, outboxEntry: null, removeExistingOutbox: existingOutbox !== undefined };
  }

  const outboxEntry: OutboxEntry<E> = {
    key: makeOutboxKey(entity, record.id),
    opId: generateStorageId("op"),
    entity,
    id: record.id,
    record: { ...record },
    updatedAt,
    clientRev,
    deletedAt,
    enqueuedAt: updatedAt,
  };

  return { record, outboxEntry, removeExistingOutbox: false };
}

export function shouldApplyRemoteRecord(
  existing: SyncEntityRecord | undefined,
  incoming: SyncEntityRecord,
): boolean {
  if (!existing) {
    return true;
  }

  // Hard tombstone non-resurrection invariant: a deleted row can NEVER be resurrected.
  if (existing.deleted_at !== null && incoming.deleted_at === null) {
    return false;
  }
  if (existing.deleted_at === null && incoming.deleted_at !== null) {
    return true;
  }

  const cmp = compareLwwStamp(
    {
      updatedAt: incoming.updated_at,
      clientRev: incoming.client_rev,
      clientId: incoming.client_id,
    },
    {
      updatedAt: existing.updated_at,
      clientRev: existing.client_rev,
      clientId: existing.client_id,
    },
  );
  // Apply when incoming is newer OR equal (equal updates server `seq` metadata).
  return cmp >= 0;
}

export function shouldClearOutboxOnRemoteRecord(
  outboxEntry: OutboxEntry | undefined,
  incoming: SyncEntityRecord,
  clientId: string,
): boolean {
  if (!outboxEntry) {
    return false;
  }
  // A server tombstone always supersedes a non-deleted pending local mutation.
  if (incoming.deleted_at !== null && outboxEntry.deletedAt === null) {
    return true;
  }
  if (incoming.deleted_at === null && outboxEntry.deletedAt !== null) {
    return false;
  }
  const cmp = compareLwwStamp(
    {
      updatedAt: incoming.updated_at,
      clientRev: incoming.client_rev,
      clientId: incoming.client_id,
    },
    {
      updatedAt: outboxEntry.updatedAt,
      clientRev: outboxEntry.clientRev,
      clientId,
    },
  );
  return cmp >= 0;
}

/**
 * Determines whether a server conflict record should overwrite the local row in
 * `applyConflictRecord`.
 *
 * Preserves strict tombstone non-resurrection for tombstones that already won on the server
 * or newer in-flight local writes, while adopting an authoritative active `serverRecord` with
 * a strictly higher LWW stamp when an unpushed local delete was rejected by the server
 * (preventing permanent split-brain).
 */
export function shouldApplyConflictServerRecord(
  existing: SyncEntityRecord | undefined,
  serverRecord: SyncEntityRecord,
  currentOutbox: OutboxEntry | undefined,
  conflictOpId: string,
  hasNewerInFlightLocalWrite: boolean,
): boolean {
  if (!existing) {
    return true;
  }
  if (hasNewerInFlightLocalWrite) {
    return shouldApplyRemoteRecord(existing, serverRecord);
  }
  if (
    existing.deleted_at !== null &&
    serverRecord.deleted_at === null &&
    currentOutbox !== undefined &&
    currentOutbox.opId === conflictOpId &&
    currentOutbox.deletedAt !== null
  ) {
    const cmp = compareLwwStamp(
      {
        updatedAt: serverRecord.updated_at,
        clientRev: serverRecord.client_rev,
        clientId: serverRecord.client_id,
      },
      {
        updatedAt: existing.updated_at,
        clientRev: existing.client_rev,
        clientId: existing.client_id,
      },
    );
    return cmp > 0;
  }
  return shouldApplyRemoteRecord(existing, serverRecord);
}

/**
 * Determines whether a pending `local_outbox` entry beats (and must overlay onto) a cloud
 * snapshot row during `410 Gone` full resync.
 *
 * - Absent from snapshot: outbox entry wins (offline create/edit/delete preserved).
 * - Snapshot tombstone vs non-deleted outbox: snapshot wins (tombstone non-resurrection).
 * - Otherwise deterministic LWW (`compareLwwStamp`): outbox wins strictly when newer than snapshot.
 */
export function shouldOverlayOutboxOnSnapshot(
  outboxEntry: OutboxEntry,
  snapshotRecord: SyncEntityRecord | undefined,
  clientId: string,
): boolean {
  if (!snapshotRecord) {
    return true;
  }
  if (snapshotRecord.deleted_at !== null && outboxEntry.deletedAt === null) {
    return false;
  }
  const cmp = compareLwwStamp(
    {
      updatedAt: outboxEntry.updatedAt,
      clientRev: outboxEntry.clientRev,
      clientId: outboxEntry.record.client_id || clientId,
    },
    {
      updatedAt: snapshotRecord.updated_at,
      clientRev: snapshotRecord.client_rev,
      clientId: snapshotRecord.client_id,
    },
  );
  return cmp > 0;
}

export function filterEntityMatchesOptions<E extends SyncEntityName>(
  entity: E,
  record: SyncEntityRecordMap[E],
  options?: ListEntitiesOptions,
): boolean {
  if (!options?.includeDeleted && record.deleted_at !== null) {
    return false;
  }
  if (
    options?.workspaceId !== undefined &&
    (entity === "nodes" || entity === "edges" || entity === "chat_messages")
  ) {
    const wsRecord = record as SyncNodeRecord | SyncEdgeRecord | SyncChatMessageRecord;
    if (wsRecord.workspace_id !== options.workspaceId) {
      return false;
    }
  }
  return true;
}

export interface StoredAiNodeMeta extends AiNodeMeta {
  errorCode?: string;
  retryable?: boolean;
  thinking?: string;
  usage?: StreamUsageStats;
  sources?: readonly NodeSourceCitation[];
}

export function parseStoredAiNodeMeta(aiMetaJson: string | null): StoredAiNodeMeta {
  const defaults: StoredAiNodeMeta = {
    providerId: "",
    model: "",
    status: "draft",
    timestampLabel: "",
  };
  if (!aiMetaJson) {
    return defaults;
  }
  try {
    const parsed: unknown = JSON.parse(aiMetaJson);
    if (!isPlainRecord(parsed)) {
      return defaults;
    }
    const statusRaw = parsed.status;
    const status: AiNodeMeta["status"] =
      statusRaw === "draft" ||
      statusRaw === "queued" ||
      statusRaw === "streaming" ||
      statusRaw === "completed" ||
      statusRaw === "aborted" ||
      statusRaw === "error"
        ? statusRaw
        : "draft";

    const usageObj = isPlainRecord(parsed.usage) ? parsed.usage : undefined;
    const candidateUsage: StreamUsageStats | undefined = usageObj
      ? {
          ...(typeof usageObj.inputTokens === "number" && Number.isFinite(usageObj.inputTokens)
            ? { inputTokens: usageObj.inputTokens }
            : {}),
          ...(typeof usageObj.outputTokens === "number" && Number.isFinite(usageObj.outputTokens)
            ? { outputTokens: usageObj.outputTokens }
            : {}),
          ...(typeof usageObj.cacheReadInputTokens === "number" &&
          Number.isFinite(usageObj.cacheReadInputTokens)
            ? { cacheReadInputTokens: usageObj.cacheReadInputTokens }
            : {}),
          ...(typeof usageObj.cacheCreationInputTokens === "number" &&
          Number.isFinite(usageObj.cacheCreationInputTokens)
            ? { cacheCreationInputTokens: usageObj.cacheCreationInputTokens }
            : {}),
        }
      : undefined;
    const usage =
      candidateUsage && Object.keys(candidateUsage).length > 0 && isStreamUsageStats(candidateUsage)
        ? candidateUsage
        : undefined;

    const keyPoints =
      Array.isArray(parsed.keyPoints) &&
      parsed.keyPoints.length <= AI_META_BOUNDS.maxKeyPoints &&
      parsed.keyPoints.every(
        (point): point is string =>
          typeof point === "string" && point.length <= AI_META_BOUNDS.maxKeyPointChars,
      )
        ? [...parsed.keyPoints]
        : undefined;

    const keyPointsSource = isKeyPointsSource(parsed.keyPointsSource)
      ? parsed.keyPointsSource
      : undefined;

    const sanitizedSources = Array.isArray(parsed.sources)
      ? sanitizeNodeSourceCitations(parsed.sources)
      : undefined;
    const sources =
      sanitizedSources !== undefined && sanitizedSources.length > 0 ? sanitizedSources : undefined;

    return {
      providerId: typeof parsed.providerId === "string" ? parsed.providerId : "",
      model: typeof parsed.model === "string" ? parsed.model : "",
      status,
      timestampLabel: typeof parsed.timestampLabel === "string" ? parsed.timestampLabel : "",
      ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
      ...(typeof parsed.errorCode === "string" ? { errorCode: parsed.errorCode } : {}),
      ...(typeof parsed.retryable === "boolean" ? { retryable: parsed.retryable } : {}),
      ...(typeof parsed.thinking === "string" ? { thinking: parsed.thinking } : {}),
      ...(typeof parsed.completedAt === "number" ? { completedAt: parsed.completedAt } : {}),
      ...(keyPoints !== undefined ? { keyPoints } : {}),
      ...(keyPointsSource !== undefined ? { keyPointsSource } : {}),
      ...(usage ? { usage } : {}),
      ...(typeof parsed.editedByUser === "boolean" ? { editedByUser: parsed.editedByUser } : {}),
      ...(sources !== undefined ? { sources } : {}),
    };
  } catch {
    return defaults;
  }
}

function parseOptionalTableJson(raw: string | null | undefined): TableData | undefined {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isTableData(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function parseSourceSelectionJson(raw: string | null): SourceSelection | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isSourceSelection(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseTimelineJson(raw: string | null, fallbackTitle: string, now: number): TimelineTask {
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (isPlainRecord(parsed)) {
        return {
          lane: typeof parsed.lane === "string" ? parsed.lane : fallbackTitle,
          startAt: typeof parsed.startAt === "number" ? parsed.startAt : now,
          endAt: typeof parsed.endAt === "number" ? parsed.endAt : now + 7 * 24 * 60 * 60 * 1000,
          status:
            parsed.status === "todo" || parsed.status === "doing" || parsed.status === "done"
              ? parsed.status
              : "todo",
          priority:
            parsed.priority === "low" || parsed.priority === "medium" || parsed.priority === "high"
              ? parsed.priority
              : "medium",
          nowRatio: typeof parsed.nowRatio === "number" ? parsed.nowRatio : 0.43,
          axisLabels: Array.isArray(parsed.axisLabels)
            ? parsed.axisLabels.filter((x): x is string => typeof x === "string")
            : ["一", "二", "三", "四", "五", "六", "日"],
          items: Array.isArray(parsed.items) ? (parsed.items as TimelineTask["items"]) : [],
          ...(typeof parsed.description === "string" && parsed.description.length > 0
            ? { description: parsed.description }
            : {}),
        };
      }
    } catch {
      // Fall through to default timeline task.
    }
  }
  return {
    lane: fallbackTitle,
    startAt: now,
    endAt: now + 7 * 24 * 60 * 60 * 1000,
    status: "todo",
    priority: "medium",
    nowRatio: 0.43,
    axisLabels: ["一", "二", "三", "四", "五", "六", "日"],
    items: [],
  };
}

const STALE_STREAMING_TIMESTAMP_LABELS = new Set(["", "排队中", "生成中", "等待中"]);

export function formatClockLabel(timestampMs: number): string {
  const safeMs = isPositiveFiniteTimestamp(timestampMs) ? timestampMs : Date.now();
  const date = new Date(safeMs);
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function resolveHydratedTimestampLabel(
  status: AiNodeMeta["status"],
  timestampLabel: string,
  completedAt: number | undefined,
  updatedAt: number,
): string {
  if (status === "completed" || status === "aborted") {
    const trimmed = timestampLabel.trim();
    if (STALE_STREAMING_TIMESTAMP_LABELS.has(trimmed)) {
      const sourceTs = isPositiveFiniteTimestamp(completedAt) ? completedAt : updatedAt;
      return formatClockLabel(sourceTs);
    }
  }
  return timestampLabel;
}

export function syncNodeRecordToCanvasNode(record: SyncNodeRecord): CanvasNode {
  const parsedSelection = parseSourceSelectionJson(record.source_selection_json);
  const validSelection =
    parsedSelection !== null && parsedSelection.sourceNodeId === record.parent_id
      ? parsedSelection
      : null;
  const parsedTable = parseOptionalTableJson(record.table_json);
  const parsedTimeline =
    record.timeline_json !== null
      ? parseTimelineJson(record.timeline_json, record.title, record.created_at)
      : undefined;
  const parsedAiMeta =
    record.ai_meta_json !== null ? parseStoredAiNodeMeta(record.ai_meta_json) : undefined;

  const toDomainAiMeta = (meta: StoredAiNodeMeta): AiNodeMeta => {
    const timestampLabel = resolveHydratedTimestampLabel(
      meta.status,
      meta.timestampLabel,
      meta.completedAt,
      record.updated_at,
    );
    return {
      providerId: meta.providerId,
      model: meta.model,
      status: meta.status,
      timestampLabel,
      ...(meta.error !== undefined ? { error: meta.error } : {}),
      ...(meta.errorCode !== undefined ? { errorCode: meta.errorCode } : {}),
      ...(meta.retryable !== undefined ? { retryable: meta.retryable } : {}),
      ...(meta.thinking !== undefined ? { thinking: meta.thinking } : {}),
      ...(meta.completedAt !== undefined ? { completedAt: meta.completedAt } : {}),
      ...(meta.keyPoints !== undefined ? { keyPoints: meta.keyPoints } : {}),
      ...(meta.keyPointsSource !== undefined ? { keyPointsSource: meta.keyPointsSource } : {}),
      ...(meta.usage !== undefined ? { usage: meta.usage } : {}),
      ...(meta.editedByUser !== undefined ? { editedByUser: meta.editedByUser } : {}),
      ...(meta.sources !== undefined && meta.sources.length > 0
        ? { sources: [...meta.sources] }
        : {}),
    };
  };

  const sidecars = {
    ...(record.prompt.length > 0 ? { prompt: record.prompt } : {}),
    ...(validSelection !== null ? { sourceSelection: validSelection } : {}),
    ...(parsedAiMeta !== undefined ? { aiMeta: toDomainAiMeta(parsedAiMeta) } : {}),
    ...(parsedTable !== undefined ? { table: parsedTable } : {}),
    ...(parsedTimeline !== undefined ? { timeline: parsedTimeline } : {}),
  };

  const base = {
    id: record.id,
    workspaceId: record.workspace_id,
    parentId: record.parent_id,
    x: record.x,
    y: record.y,
    width: record.width,
    height: record.height,
    title: record.title,
    content: record.content,
    summary: record.summary || deriveSummary(record.content || record.prompt || record.title),
    isRoot: record.is_root === 1,
    collapsed: record.collapsed !== 0,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at,
  };

  if (record.kind === "ai_branch") {
    const meta = parsedAiMeta ?? parseStoredAiNodeMeta(record.ai_meta_json);
    return {
      ...base,
      ...sidecars,
      kind: "ai_branch",
      prompt: record.prompt,
      sourceSelection: validSelection,
      aiMeta: toDomainAiMeta(meta),
    };
  }

  if (record.kind === "table") {
    const table = parsedTable ?? createTableData();
    return {
      ...base,
      ...sidecars,
      kind: "table",
      summary: record.summary || summarizeTableData(table),
      table,
    };
  }

  if (record.kind === "timeline_task") {
    return {
      ...base,
      ...sidecars,
      kind: "timeline_task",
      timeline:
        parsedTimeline ?? parseTimelineJson(record.timeline_json, record.title, record.created_at),
    };
  }

  return {
    ...base,
    ...sidecars,
    kind: "note",
  };
}

export function syncEdgeRecordToCanvasEdge(record: SyncEdgeRecord): CanvasEdge {
  return {
    id: record.id,
    workspaceId: record.workspace_id,
    sourceNodeId: record.source_node_id,
    targetNodeId: record.target_node_id,
    kind: record.kind,
    label: record.label,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at,
  };
}

export function syncChatMessageRecordToDomain(record: SyncChatMessageRecord): ChatMessage {
  let referencedNodeIds: string[] = [];
  if (typeof record.referenced_node_ids_json === "string") {
    try {
      const parsed: unknown = JSON.parse(record.referenced_node_ids_json);
      if (Array.isArray(parsed)) {
        referencedNodeIds = parsed.filter((id): id is string => typeof id === "string");
      }
    } catch {
      referencedNodeIds = [];
    }
  }
  return {
    id: record.id,
    workspaceId: record.workspace_id,
    role: record.role,
    content: record.content,
    opsJson: record.ops_json,
    referencedNodeIds,
    appliedSummaryJson: record.applied_summary_json,
    model: record.model,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
    deletedAt: record.deleted_at,
  };
}

export function chatMessageToSyncInput(
  message: ChatMessage,
): SyncEntityWriteInput<"chat_messages"> {
  return {
    id: message.id,
    workspace_id: message.workspaceId,
    role: message.role,
    content: message.content,
    ops_json: message.opsJson,
    referenced_node_ids_json:
      message.referencedNodeIds.length > 0 ? JSON.stringify(message.referencedNodeIds) : null,
    applied_summary_json: message.appliedSummaryJson,
    model: message.model,
    created_at: message.createdAt,
    updated_at: message.updatedAt,
    deleted_at: message.deletedAt,
  };
}

export { SYNC_ENTITY_NAMES };
