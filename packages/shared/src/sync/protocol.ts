import {
  type AdapterKind,
  containsPlaintextSecretField,
  isAdapterKind,
  isEncryptedSecretJson,
  type ProviderSyncScope,
} from "../model/adapter.js";
import {
  AI_META_BOUNDS,
  type CanvasEdgeKind,
  type CanvasNodeKind,
  CHAT_MESSAGE_BOUNDS,
  type ChatMessageRole,
  isCanvasNodeKind,
  isChatMessageRole,
  isKeyPointsSource,
  isNodeSourceCitation,
  isStreamUsageStats,
  isTableData,
  isValidSyncedUserSettings,
  MAX_NODE_SOURCE_CITATIONS,
  parseSyncedUserSettingsJson,
  TABLE_BOUNDS,
  USER_SETTINGS_BOUNDS,
} from "../schema/domain.js";

export const SYNC_ENTITY_NAMES = [
  "workspaces",
  "workspace_links",
  "nodes",
  "edges",
  "provider_profiles",
  "user_settings",
  "chat_messages",
] as const;

export type SyncEntityName = (typeof SYNC_ENTITY_NAMES)[number];

export const MAX_SYNC_PUSH_BATCH_SIZE = 100;
export const DEFAULT_SYNC_PULL_LIMIT = 200;
export const MAX_SYNC_PULL_LIMIT = 500;

export interface LwwStamp {
  updatedAt: number;
  clientRev: number;
  clientId: string;
}

export interface SyncMetadataColumns {
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  client_rev: number;
  client_id: string;
  seq: number;
}

export interface SyncWorkspaceRecord extends SyncMetadataColumns {
  id: string;
  title: string;
  summary: string;
  x: number;
  y: number;
  theme_token: string;
  pinned: number;
  default_card_kind?: CanvasNodeKind;
  viewport_json: string;
}

export interface SyncWorkspaceLinkRecord extends SyncMetadataColumns {
  id: string;
  source_workspace_id: string;
  target_workspace_id: string;
  label: string;
  weight: number;
}

export interface SyncNodeRecord extends SyncMetadataColumns {
  id: string;
  workspace_id: string;
  kind: CanvasNodeKind;
  parent_id: string | null;
  x: number;
  y: number;
  width: number;
  height: number | null;
  title: string;
  prompt: string;
  content: string;
  summary: string;
  source_selection_json: string | null;
  timeline_json: string | null;
  ai_meta_json: string | null;
  table_json?: string | null;
  is_root?: number;
  collapsed: number;
}

export interface SyncEdgeRecord extends SyncMetadataColumns {
  id: string;
  workspace_id: string;
  source_node_id: string;
  target_node_id: string;
  kind: CanvasEdgeKind;
  label: string;
}

export interface SyncProviderProfileRecord extends SyncMetadataColumns {
  id: string;
  name: string;
  adapter_kind: AdapterKind;
  base_url: string;
  default_model: string;
  config_json: string;
  encrypted_secret: string | null;
  sync_scope: ProviderSyncScope;
}

export interface SyncUserSettingsRecord extends SyncMetadataColumns {
  id: string;
  settings_json: string;
}

export interface SyncChatMessageRecord extends SyncMetadataColumns {
  id: string;
  workspace_id: string;
  role: ChatMessageRole;
  content: string;
  ops_json: string | null;
  referenced_node_ids_json: string | null;
  applied_summary_json: string | null;
  model: string;
}

export type UserSettingsRow = SyncUserSettingsRecord;

export type UserSettingsSyncInput = Omit<SyncUserSettingsRecord, keyof SyncMetadataColumns> &
  Partial<SyncMetadataColumns>;

export type SyncEntityRecord =
  | SyncWorkspaceRecord
  | SyncWorkspaceLinkRecord
  | SyncNodeRecord
  | SyncEdgeRecord
  | SyncProviderProfileRecord
  | SyncUserSettingsRecord
  | SyncChatMessageRecord;

export interface SyncEntityRecordMap {
  workspaces: SyncWorkspaceRecord;
  workspace_links: SyncWorkspaceLinkRecord;
  nodes: SyncNodeRecord;
  edges: SyncEdgeRecord;
  provider_profiles: SyncProviderProfileRecord;
  user_settings: SyncUserSettingsRecord;
  chat_messages: SyncChatMessageRecord;
}

export interface SyncEntityChanges {
  workspaces: SyncWorkspaceRecord[];
  workspace_links: SyncWorkspaceLinkRecord[];
  nodes: SyncNodeRecord[];
  edges: SyncEdgeRecord[];
  provider_profiles: SyncProviderProfileRecord[];
  user_settings?: SyncUserSettingsRecord[];
  chat_messages?: SyncChatMessageRecord[];
}

export interface SyncOp<E extends SyncEntityName = SyncEntityName> {
  opId: string;
  entity: E;
  id: string;
  record: Record<string, unknown>;
  updatedAt: number;
  clientRev: number;
  deletedAt: number | null;
}

export interface SyncPushRequest {
  clientId: string;
  ops: SyncOp[];
}

export interface SyncAcceptedOp {
  opId: string;
  seq: number;
}

export interface SyncConflict {
  opId: string;
  entity: SyncEntityName;
  serverRecord: SyncEntityRecord;
}

export interface SyncPushResponse {
  serverSeq: number;
  accepted: SyncAcceptedOp[];
  conflicts: SyncConflict[];
}

export interface SyncPullResponse {
  headSeq: number;
  nextCursor: number;
  hasMore: boolean;
  changes: SyncEntityChanges;
}

export interface SyncPullResetResponse {
  resetRequired: true;
  headSeq: number;
}

export interface SyncSnapshotResponse {
  headSeq: number;
  changes: SyncEntityChanges;
}

const VALID_SYNC_ENTITIES: ReadonlySet<string> = new Set<string>(SYNC_ENTITY_NAMES);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 1;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Deterministic total ordering over LWW stamps:
 * 1. `updatedAt` (higher wins)
 * 2. `clientRev` (higher wins)
 * 3. `clientId` (lexicographically greater code-unit order wins)
 */
export function compareLwwStamp(a: LwwStamp, b: LwwStamp): -1 | 0 | 1 {
  if (a.updatedAt !== b.updatedAt) {
    return a.updatedAt > b.updatedAt ? 1 : -1;
  }
  if (a.clientRev !== b.clientRev) {
    return a.clientRev > b.clientRev ? 1 : -1;
  }
  if (a.clientId !== b.clientId) {
    return a.clientId > b.clientId ? 1 : -1;
  }
  return 0;
}

/**
 * Returns true strictly when `incoming` beats `current` under deterministic LWW arbitration.
 */
export function isIncomingLwwWinner(incoming: LwwStamp, current: LwwStamp): boolean {
  return compareLwwStamp(incoming, current) > 0;
}

/**
 * Computes a strictly monotonic timestamp `Math.max(now, prevUpdatedAt + 1)` with safe
 * finite-number handling to defend against minor client clock skew.
 */
export function nextMonotonicTimestamp(now: number, prevUpdatedAt?: number | null): number {
  const hasValidNow = isFiniteNumber(now);
  const hasValidPrev =
    prevUpdatedAt !== undefined && prevUpdatedAt !== null && isFiniteNumber(prevUpdatedAt);

  if (hasValidNow && hasValidPrev) {
    return Math.max(now, prevUpdatedAt + 1);
  }
  if (hasValidNow) {
    return now;
  }
  if (hasValidPrev) {
    return prevUpdatedAt + 1;
  }
  return Date.now();
}

export function isSyncEntityName(value: unknown): value is SyncEntityName {
  return typeof value === "string" && VALID_SYNC_ENTITIES.has(value);
}

export function isLwwStamp(value: unknown): value is LwwStamp {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isNonNegativeFinite(value.updatedAt) &&
    isPositiveInteger(value.clientRev) &&
    typeof value.clientId === "string"
  );
}

/**
 * Validates that a cloud-bound `provider_profiles` sync record never leaks plaintext secrets
 * and never attempts to sync a `local_only` profile.
 */
export function isCloudSafeProviderProfilePayload(record: unknown): boolean {
  if (!isPlainRecord(record)) {
    return false;
  }
  if (containsPlaintextSecretField(record)) {
    return false;
  }

  for (const rawAdapterKind of [record.adapter_kind, record.adapterKind]) {
    if (rawAdapterKind !== undefined && !isAdapterKind(rawAdapterKind)) {
      return false;
    }
  }
  if (
    record.adapter_kind !== undefined &&
    record.adapterKind !== undefined &&
    record.adapter_kind !== record.adapterKind
  ) {
    return false;
  }
  const adapterKind = record.adapter_kind ?? record.adapterKind;

  for (const rawScope of [record.sync_scope, record.syncScope]) {
    if (rawScope === "local_only") {
      return false;
    }
    if (rawScope !== undefined && rawScope !== "cloud") {
      return false;
    }
  }
  if (
    record.sync_scope !== undefined &&
    record.syncScope !== undefined &&
    record.sync_scope !== record.syncScope
  ) {
    return false;
  }

  // `local_cli` defaults to `local_only` when sync_scope is omitted and is never allowed in cloud sync.
  const rawScope = record.sync_scope ?? record.syncScope;
  const effectiveScope = rawScope ?? (adapterKind === "local_cli" ? "local_only" : "cloud");
  if (adapterKind === "local_cli" || effectiveScope !== "cloud") {
    return false;
  }

  for (const rawEncrypted of [record.encrypted_secret, record.encryptedSecret]) {
    if (
      rawEncrypted !== null &&
      rawEncrypted !== undefined &&
      !isEncryptedSecretJson(rawEncrypted)
    ) {
      return false;
    }
  }

  if (record.config_json !== undefined) {
    if (typeof record.config_json !== "string") {
      return false;
    }
    try {
      const parsed: unknown = JSON.parse(record.config_json);
      if (!isPlainRecord(parsed) || containsPlaintextSecretField(parsed)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  if (record.config !== undefined) {
    if (!isPlainRecord(record.config) || containsPlaintextSecretField(record.config)) {
      return false;
    }
  }

  return true;
}

const utf8Encoder = new TextEncoder();

function exceedsTableJsonByteCap(serialized: string): boolean {
  // Every UTF-16 code unit encodes to at least 1 UTF-8 byte, so `.length` is a safe O(1) lower bound.
  if (serialized.length > TABLE_BOUNDS.maxJsonBytes) {
    return true;
  }
  return utf8Encoder.encode(serialized).byteLength > TABLE_BOUNDS.maxJsonBytes;
}

export function isValidTableJson(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  if (exceedsTableJsonByteCap(value)) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isTableData(parsed);
  } catch {
    return false;
  }
}

/**
 * Validates optional v0.2 fields (`keyPoints`, `keyPointsSource`, `usage`) inside an `ai_meta_json`
 * object while staying backward-compatible with v0.1 partial payloads.
 */
export function isValidAiMetaV02Fields(parsed: Record<string, unknown>): boolean {
  if ("keyPoints" in parsed && parsed.keyPoints !== undefined) {
    if (
      !Array.isArray(parsed.keyPoints) ||
      parsed.keyPoints.length > AI_META_BOUNDS.maxKeyPoints ||
      !parsed.keyPoints.every(
        (point) => typeof point === "string" && point.length <= AI_META_BOUNDS.maxKeyPointChars,
      )
    ) {
      return false;
    }
  }
  if (
    "keyPointsSource" in parsed &&
    parsed.keyPointsSource !== undefined &&
    !isKeyPointsSource(parsed.keyPointsSource)
  ) {
    return false;
  }
  if ("usage" in parsed && parsed.usage !== undefined && !isStreamUsageStats(parsed.usage)) {
    return false;
  }
  if (
    "editedByUser" in parsed &&
    parsed.editedByUser !== undefined &&
    typeof parsed.editedByUser !== "boolean"
  ) {
    return false;
  }
  if ("sources" in parsed && parsed.sources !== undefined) {
    if (
      !Array.isArray(parsed.sources) ||
      parsed.sources.length > MAX_NODE_SOURCE_CITATIONS ||
      !parsed.sources.every((source) => isNodeSourceCitation(source))
    ) {
      return false;
    }
  }
  return true;
}

export function isValidWorkspaceSyncPayload(record: unknown): boolean {
  if (!isPlainRecord(record)) {
    return false;
  }
  const rawDefaultKind =
    "default_card_kind" in record ? record.default_card_kind : record.defaultCardKind;
  if (rawDefaultKind !== undefined && !isCanvasNodeKind(rawDefaultKind)) {
    return false;
  }
  return true;
}

export function isValidNodeSyncPayload(record: unknown): boolean {
  if (!isPlainRecord(record)) {
    return false;
  }
  if (record.kind !== undefined && !isCanvasNodeKind(record.kind)) {
    return false;
  }
  const rawIsRoot = "is_root" in record ? record.is_root : record.isRoot;
  if (
    rawIsRoot !== undefined &&
    typeof rawIsRoot !== "boolean" &&
    rawIsRoot !== 0 &&
    rawIsRoot !== 1
  ) {
    return false;
  }
  const rawTable = "table_json" in record ? record.table_json : record.table;
  if (rawTable !== undefined && rawTable !== null) {
    if (typeof rawTable === "string") {
      if (!isValidTableJson(rawTable)) {
        return false;
      }
    } else {
      if (!isTableData(rawTable)) {
        return false;
      }
      try {
        const serialized = JSON.stringify(rawTable);
        if (typeof serialized !== "string" || exceedsTableJsonByteCap(serialized)) {
          return false;
        }
      } catch {
        return false;
      }
    }
  }
  const rawAiMeta = "ai_meta_json" in record ? record.ai_meta_json : record.aiMeta;
  if (rawAiMeta !== undefined && rawAiMeta !== null) {
    if (typeof rawAiMeta === "string") {
      try {
        const parsed: unknown = JSON.parse(rawAiMeta);
        if (!isPlainRecord(parsed) || !isValidAiMetaV02Fields(parsed)) {
          return false;
        }
      } catch {
        return false;
      }
    } else if (isPlainRecord(rawAiMeta)) {
      if (!isValidAiMetaV02Fields(rawAiMeta)) {
        return false;
      }
    } else {
      return false;
    }
  }
  return true;
}

const FORBIDDEN_OBJECT_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function exceedsUtf8ByteCap(serialized: string, maxBytes: number): boolean {
  // Every UTF-16 code unit encodes to at least 1 UTF-8 byte, so `.length` is a safe O(1) lower bound.
  if (serialized.length > maxBytes) {
    return true;
  }
  return utf8Encoder.encode(serialized).byteLength > maxBytes;
}

function exceedsUserSettingsJsonByteCap(serialized: string): boolean {
  return exceedsUtf8ByteCap(serialized, USER_SETTINGS_BOUNDS.maxJsonBytes);
}

function hasForbiddenObjectKeysDeep(value: unknown, depth = 0, maxDepth = 8): boolean {
  if (value === null || value === undefined || typeof value !== "object") {
    return false;
  }
  // Fail-closed: reject overly deeply nested unauditable payloads.
  if (depth > maxDepth) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenObjectKeysDeep(item, depth + 1, maxDepth));
  }
  for (const [key, fieldValue] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return true;
    }
    if (hasForbiddenObjectKeysDeep(fieldValue, depth + 1, maxDepth)) {
      return true;
    }
  }
  return false;
}

/**
 * Audits a `chat_messages` sync record for plaintext secrets, enabling `allowTableCellKeys: true`
 * STRICTLY for `ops_json` and `applied_summary_json` while keeping default strict secret checks
 * (`allowTableCellKeys: false`) on every other field (including any top-level `table`, `config_json`, etc.).
 */
export function containsPlaintextSecretInChatMessageRecord(record: unknown): boolean {
  if (!isPlainRecord(record)) {
    return containsPlaintextSecretField(record);
  }

  const opsKey = "ops_json" in record ? "ops_json" : "opsJson" in record ? "opsJson" : null;
  const summaryKey =
    "applied_summary_json" in record
      ? "applied_summary_json"
      : "appliedSummaryJson" in record
        ? "appliedSummaryJson"
        : null;

  const rest: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(record)) {
    if (key === opsKey || key === summaryKey) {
      continue;
    }
    rest[key] = val;
  }

  if (containsPlaintextSecretField(rest)) {
    return true;
  }

  if (opsKey !== null) {
    const rawOps = record[opsKey];
    if (rawOps !== undefined && rawOps !== null) {
      if (
        typeof rawOps !== "string" ||
        exceedsUtf8ByteCap(rawOps, CHAT_MESSAGE_BOUNDS.maxOpsJsonBytes)
      ) {
        return true;
      }
      try {
        const parsedOps: unknown = JSON.parse(rawOps);
        if (containsPlaintextSecretField(parsedOps, { allowTableCellKeys: true })) {
          return true;
        }
      } catch {
        return true;
      }
    }
  }

  if (summaryKey !== null) {
    const rawSummary = record[summaryKey];
    if (rawSummary !== undefined && rawSummary !== null) {
      if (
        typeof rawSummary !== "string" ||
        exceedsUtf8ByteCap(rawSummary, CHAT_MESSAGE_BOUNDS.maxAppliedSummaryJsonBytes)
      ) {
        return true;
      }
      try {
        const parsedSummary: unknown = JSON.parse(rawSummary);
        if (containsPlaintextSecretField(parsedSummary, { allowTableCellKeys: true })) {
          return true;
        }
      } catch {
        return true;
      }
    }
  }

  return false;
}

export function isValidChatMessageSyncPayload(record: unknown, isTombstone = false): boolean {
  if (!isPlainRecord(record)) {
    return false;
  }
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return false;
    }
  }

  const hasWorkspaceId =
    ("workspace_id" in record && record.workspace_id !== undefined) ||
    ("workspaceId" in record && record.workspaceId !== undefined);
  const rawWorkspaceId = "workspace_id" in record ? record.workspace_id : record.workspaceId;
  if (hasWorkspaceId) {
    if (!isNonEmptyString(rawWorkspaceId)) {
      return false;
    }
  } else if (!isTombstone) {
    return false;
  }

  const hasRole = "role" in record && record.role !== undefined;
  if (hasRole) {
    if (!isChatMessageRole(record.role)) {
      return false;
    }
  } else if (!isTombstone) {
    return false;
  }

  if ("content" in record && record.content !== undefined) {
    if (
      typeof record.content !== "string" ||
      exceedsUtf8ByteCap(record.content, CHAT_MESSAGE_BOUNDS.maxContentBytes)
    ) {
      return false;
    }
  }

  if ("model" in record && record.model !== undefined) {
    if (
      typeof record.model !== "string" ||
      record.model.length > CHAT_MESSAGE_BOUNDS.maxModelChars
    ) {
      return false;
    }
  }

  // Enforce UTF-8 byte caps BEFORE JSON.parse / containsPlaintextSecretField to prevent CPU DoS.
  const opsKey = "ops_json" in record ? "ops_json" : "opsJson" in record ? "opsJson" : null;
  const rawOps = opsKey !== null ? record[opsKey] : undefined;
  let parsedOps: unknown;
  if (rawOps !== undefined && rawOps !== null) {
    if (typeof rawOps !== "string") {
      return false;
    }
    if (exceedsUtf8ByteCap(rawOps, CHAT_MESSAGE_BOUNDS.maxOpsJsonBytes)) {
      return false;
    }
    try {
      parsedOps = JSON.parse(rawOps);
    } catch {
      return false;
    }
    if (!Array.isArray(parsedOps)) {
      return false;
    }
    if (hasForbiddenObjectKeysDeep(parsedOps)) {
      return false;
    }
  }

  const rawRefIds =
    "referenced_node_ids_json" in record
      ? record.referenced_node_ids_json
      : record.referencedNodeIds;
  if (rawRefIds !== undefined && rawRefIds !== null) {
    if (typeof rawRefIds === "string") {
      if (exceedsUtf8ByteCap(rawRefIds, CHAT_MESSAGE_BOUNDS.maxReferencedNodeIdsJsonBytes)) {
        return false;
      }
      try {
        const parsed: unknown = JSON.parse(rawRefIds);
        if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === "string")) {
          return false;
        }
      } catch {
        return false;
      }
    } else if (Array.isArray(rawRefIds)) {
      if (!rawRefIds.every((id) => typeof id === "string")) {
        return false;
      }
      try {
        const serialized = JSON.stringify(rawRefIds);
        if (
          typeof serialized !== "string" ||
          exceedsUtf8ByteCap(serialized, CHAT_MESSAGE_BOUNDS.maxReferencedNodeIdsJsonBytes)
        ) {
          return false;
        }
      } catch {
        return false;
      }
    } else {
      return false;
    }
  }

  const summaryKey =
    "applied_summary_json" in record
      ? "applied_summary_json"
      : "appliedSummaryJson" in record
        ? "appliedSummaryJson"
        : null;
  const rawAppliedSummary = summaryKey !== null ? record[summaryKey] : undefined;
  let parsedSummary: unknown;
  if (rawAppliedSummary !== undefined && rawAppliedSummary !== null) {
    if (typeof rawAppliedSummary !== "string") {
      return false;
    }
    if (exceedsUtf8ByteCap(rawAppliedSummary, CHAT_MESSAGE_BOUNDS.maxAppliedSummaryJsonBytes)) {
      return false;
    }
    try {
      parsedSummary = JSON.parse(rawAppliedSummary);
    } catch {
      return false;
    }
    if (!isPlainRecord(parsedSummary)) {
      return false;
    }
    if (hasForbiddenObjectKeysDeep(parsedSummary)) {
      return false;
    }
  }

  const recordWithoutOpsAndSummary: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(record)) {
    if (key === opsKey || key === summaryKey) {
      continue;
    }
    recordWithoutOpsAndSummary[key] = val;
  }

  if (
    containsPlaintextSecretField(recordWithoutOpsAndSummary) ||
    (parsedOps !== undefined &&
      containsPlaintextSecretField(parsedOps, { allowTableCellKeys: true })) ||
    (parsedSummary !== undefined &&
      containsPlaintextSecretField(parsedSummary, { allowTableCellKeys: true }))
  ) {
    return false;
  }

  return true;
}

export function isValidUserSettingsSyncPayload(record: unknown, isTombstone = false): boolean {
  if (!isPlainRecord(record)) {
    return false;
  }
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      return false;
    }
  }

  const hasSettingsJson = "settings_json" in record && record.settings_json !== undefined;
  const hasSettingsObj = "settings" in record && record.settings !== undefined;

  if (!hasSettingsJson && !hasSettingsObj) {
    return isTombstone && !containsPlaintextSecretField(record);
  }

  // Enforce the 8 KiB UTF-8 byte cap BEFORE `containsPlaintextSecretField` or `JSON.parse`
  // to prevent CPU amplification DoS on oversized JSON payloads.
  if (hasSettingsJson) {
    if (
      typeof record.settings_json !== "string" ||
      exceedsUserSettingsJsonByteCap(record.settings_json)
    ) {
      return false;
    }
  }

  if (containsPlaintextSecretField(record)) {
    return false;
  }

  if (hasSettingsJson) {
    const rawSettingsJson = record.settings_json as string;
    const isEmptyTombstoneJson =
      isTombstone && (rawSettingsJson === "{}" || rawSettingsJson === "");
    if (!isEmptyTombstoneJson && parseSyncedUserSettingsJson(rawSettingsJson) === null) {
      return false;
    }
  }
  if (hasSettingsObj) {
    if (!isValidSyncedUserSettings(record.settings)) {
      return false;
    }
    try {
      const serialized = JSON.stringify(record.settings);
      if (typeof serialized !== "string" || exceedsUserSettingsJsonByteCap(serialized)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

export function isSyncOp(value: unknown): value is SyncOp {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (
    !isNonEmptyString(value.opId) ||
    !isSyncEntityName(value.entity) ||
    !isNonEmptyString(value.id) ||
    !isPlainRecord(value.record) ||
    !isNonNegativeFinite(value.updatedAt) ||
    !isPositiveInteger(value.clientRev) ||
    !(value.deletedAt === null || isNonNegativeFinite(value.deletedAt))
  ) {
    return false;
  }
  if (value.entity === "workspaces" && !isValidWorkspaceSyncPayload(value.record)) {
    return false;
  }
  if (value.entity === "nodes" && !isValidNodeSyncPayload(value.record)) {
    return false;
  }
  if (value.entity === "provider_profiles" && !isCloudSafeProviderProfilePayload(value.record)) {
    return false;
  }
  if (
    value.entity === "user_settings" &&
    !isValidUserSettingsSyncPayload(value.record, value.deletedAt !== null)
  ) {
    return false;
  }
  if (
    value.entity === "chat_messages" &&
    !isValidChatMessageSyncPayload(value.record, value.deletedAt !== null)
  ) {
    return false;
  }
  return true;
}

export function isSyncPushRequest(
  value: unknown,
  maxOps: number = MAX_SYNC_PUSH_BATCH_SIZE,
): value is SyncPushRequest {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (!isNonEmptyString(value.clientId) || !Array.isArray(value.ops)) {
    return false;
  }
  if (value.ops.length > maxOps) {
    return false;
  }
  return value.ops.every((op) => isSyncOp(op));
}

function isSyncEntityChanges(value: unknown): value is SyncEntityChanges {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    Array.isArray(value.workspaces) &&
    Array.isArray(value.workspace_links) &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.edges) &&
    Array.isArray(value.provider_profiles) &&
    (value.user_settings === undefined || Array.isArray(value.user_settings)) &&
    (value.chat_messages === undefined || Array.isArray(value.chat_messages))
  );
}

export function isSyncPushResponse(value: unknown): value is SyncPushResponse {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (
    !isNonNegativeFinite(value.serverSeq) ||
    !Array.isArray(value.accepted) ||
    !Array.isArray(value.conflicts)
  ) {
    return false;
  }
  const acceptedValid = value.accepted.every(
    (item) => isPlainRecord(item) && isNonEmptyString(item.opId) && isNonNegativeFinite(item.seq),
  );
  const conflictsValid = value.conflicts.every(
    (item) =>
      isPlainRecord(item) &&
      isNonEmptyString(item.opId) &&
      isSyncEntityName(item.entity) &&
      isPlainRecord(item.serverRecord),
  );
  return acceptedValid && conflictsValid;
}

export function isSyncPullResponse(value: unknown): value is SyncPullResponse {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isNonNegativeFinite(value.headSeq) &&
    isNonNegativeFinite(value.nextCursor) &&
    typeof value.hasMore === "boolean" &&
    isSyncEntityChanges(value.changes)
  );
}

export function isSyncPullResetResponse(value: unknown): value is SyncPullResetResponse {
  if (!isPlainRecord(value)) {
    return false;
  }
  return value.resetRequired === true && isNonNegativeFinite(value.headSeq);
}

export function isSyncSnapshotResponse(value: unknown): value is SyncSnapshotResponse {
  if (!isPlainRecord(value)) {
    return false;
  }
  return isNonNegativeFinite(value.headSeq) && isSyncEntityChanges(value.changes);
}
