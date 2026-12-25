import {
  type AdapterKind,
  type BranchEdgeLike,
  type CanvasEdgeKind,
  type CanvasNodeKind,
  CHAT_MESSAGE_BOUNDS,
  type ChatMessageRole,
  containsPlaintextSecretInChatMessageRecord,
  DEFAULT_SYNC_PULL_LIMIT,
  type EncryptedSecretEnvelope,
  isAdapterKind,
  isCanvasNodeKind,
  isChatMessageRole,
  isCloudSafeProviderProfilePayload,
  isIncomingLwwWinner,
  isSyncOp,
  isValidAiMetaV02Fields,
  isValidChatMessageSyncPayload,
  isValidSyncedUserSettings,
  isValidTableJson,
  isValidUserSettingsSyncPayload,
  MAX_SYNC_PULL_LIMIT,
  MAX_SYNC_PUSH_BATCH_SIZE,
  parseSyncedUserSettingsJson,
  SYNC_ENTITY_NAMES,
  type SyncAcceptedOp,
  type SyncChatMessageRecord,
  type SyncConflict,
  type SyncEdgeRecord,
  type SyncEntityChanges,
  type SyncEntityName,
  type SyncEntityRecord,
  type SyncNodeRecord,
  type SyncOp,
  type SyncProviderProfileRecord,
  type SyncUserSettingsRecord,
  type SyncWorkspaceLinkRecord,
  type SyncWorkspaceRecord,
  wouldCreateCycle,
} from "@adhd-brainstorm/shared";
import { Hono } from "hono";
import { getMetaValue, META_KEY_VAULT_SALT, requireOwnerAuth } from "../auth.js";
import { hasJsonContentType } from "../middleware/security.js";
import type { AppEnv } from "../types.js";

const VALID_NODE_KINDS: ReadonlySet<string> = new Set<CanvasNodeKind>([
  "ai_branch",
  "note",
  "table",
  "timeline_task",
]);

const VALID_EDGE_KINDS: ReadonlySet<string> = new Set<CanvasEdgeKind>(["branch", "cross_link"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown, fallback: string | null): string | null {
  if (value === null) {
    return null;
  }
  return typeof value === "string" ? value : fallback;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asNullableFiniteNumber(value: unknown, fallback: number | null): number | null {
  if (value === null) {
    return null;
  }
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asFlagInt(value: unknown, fallback: number): number {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (value === 0 || value === 1) {
    return value;
  }
  return fallback;
}

function asJsonObjectString(value: unknown, fallback: string): string | null {
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isPlainRecord(parsed) ? value : null;
    } catch {
      return null;
    }
  }
  if (isPlainRecord(value)) {
    return JSON.stringify(value);
  }
  if (value === undefined) {
    return fallback;
  }
  return null;
}

function asNullableJsonObjectString(
  value: unknown,
  fallback: string | null,
): string | null | undefined {
  if (value === undefined) {
    return fallback;
  }
  if (value === null) {
    return null;
  }
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isPlainRecord(parsed) ? value : undefined;
    } catch {
      return undefined;
    }
  }
  if (isPlainRecord(value)) {
    return JSON.stringify(value);
  }
  return undefined;
}

type NormalizeResult<T> = { ok: true; row: T } | { ok: false; error: string };

function normalizeWorkspaceRow(
  op: SyncOp,
  clientId: string,
  existing: SyncWorkspaceRecord | undefined,
): NormalizeResult<SyncWorkspaceRecord> {
  const rec = op.record;
  const title = asString(rec.title, existing?.title ?? "");
  if (op.deletedAt === null && title.trim().length === 0) {
    return { ok: false, error: "Workspace title must be non-empty" };
  }
  const viewportRaw = "viewport_json" in rec ? rec.viewport_json : rec.viewport;
  const viewportJson = asJsonObjectString(
    viewportRaw,
    existing?.viewport_json ?? '{"x":0,"y":0,"zoom":1}',
  );
  if (viewportJson === null) {
    return { ok: false, error: "Invalid workspace viewport_json" };
  }

  const defaultCardKindRaw =
    "default_card_kind" in rec ? rec.default_card_kind : rec.defaultCardKind;
  let defaultCardKind: CanvasNodeKind;
  if (defaultCardKindRaw === undefined) {
    defaultCardKind =
      existing?.default_card_kind !== undefined && isCanvasNodeKind(existing.default_card_kind)
        ? existing.default_card_kind
        : "note";
  } else if (isCanvasNodeKind(defaultCardKindRaw)) {
    defaultCardKind = defaultCardKindRaw;
  } else {
    return { ok: false, error: "Invalid workspace default_card_kind" };
  }

  return {
    ok: true,
    row: {
      id: op.id,
      title,
      summary: asString(rec.summary, existing?.summary ?? ""),
      x: asFiniteNumber(rec.x, existing?.x ?? 0),
      y: asFiniteNumber(rec.y, existing?.y ?? 0),
      theme_token: asString(rec.theme_token ?? rec.themeToken, existing?.theme_token ?? "ink-mono"),
      pinned: asFlagInt(rec.pinned, existing?.pinned ?? 0),
      default_card_kind: defaultCardKind,
      viewport_json: viewportJson,
      created_at: asFiniteNumber(
        rec.created_at ?? rec.createdAt,
        existing?.created_at ?? op.updatedAt,
      ),
      updated_at: op.updatedAt,
      deleted_at: op.deletedAt,
      client_rev: op.clientRev,
      client_id: clientId,
      seq: existing?.seq ?? 0,
    },
  };
}

function normalizeWorkspaceLinkRow(
  op: SyncOp,
  clientId: string,
  existing: SyncWorkspaceLinkRecord | undefined,
): NormalizeResult<SyncWorkspaceLinkRecord> {
  const rec = op.record;
  const sourceWorkspaceId = asString(
    rec.source_workspace_id ?? rec.sourceWorkspaceId,
    existing?.source_workspace_id ?? "",
  );
  const targetWorkspaceId = asString(
    rec.target_workspace_id ?? rec.targetWorkspaceId,
    existing?.target_workspace_id ?? "",
  );

  if (sourceWorkspaceId.trim().length === 0 || targetWorkspaceId.trim().length === 0) {
    return { ok: false, error: "Workspace link endpoints must be non-empty" };
  }
  if (sourceWorkspaceId === targetWorkspaceId) {
    return { ok: false, error: "Workspace link cannot connect a workspace to itself" };
  }

  return {
    ok: true,
    row: {
      id: op.id,
      source_workspace_id: sourceWorkspaceId,
      target_workspace_id: targetWorkspaceId,
      label: asString(rec.label, existing?.label ?? ""),
      weight: asFiniteNumber(rec.weight, existing?.weight ?? 1.0),
      created_at: asFiniteNumber(
        rec.created_at ?? rec.createdAt,
        existing?.created_at ?? op.updatedAt,
      ),
      updated_at: op.updatedAt,
      deleted_at: op.deletedAt,
      client_rev: op.clientRev,
      client_id: clientId,
      seq: existing?.seq ?? 0,
    },
  };
}

function normalizeNodeRow(
  op: SyncOp,
  clientId: string,
  existing: SyncNodeRecord | undefined,
): NormalizeResult<SyncNodeRecord> {
  const rec = op.record;
  const workspaceId = asString(rec.workspace_id ?? rec.workspaceId, existing?.workspace_id ?? "");
  if (op.deletedAt === null && workspaceId.trim().length === 0) {
    return { ok: false, error: "Node workspace_id must be non-empty" };
  }

  const rawKind = rec.kind ?? existing?.kind ?? "note";
  if (typeof rawKind !== "string" || !VALID_NODE_KINDS.has(rawKind)) {
    return { ok: false, error: "Invalid node kind" };
  }

  const parentId = asNullableString(
    "parent_id" in rec ? rec.parent_id : rec.parentId,
    existing?.parent_id ?? null,
  );

  const sourceSelectionJson = asNullableJsonObjectString(
    "source_selection_json" in rec ? rec.source_selection_json : rec.sourceSelection,
    existing?.source_selection_json ?? null,
  );
  if (sourceSelectionJson === undefined) {
    return { ok: false, error: "Invalid node source_selection_json" };
  }
  if (sourceSelectionJson !== null) {
    let parsedSelection: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(sourceSelectionJson);
      if (!isPlainRecord(parsed)) {
        return { ok: false, error: "Invalid node source_selection_json" };
      }
      parsedSelection = parsed;
    } catch {
      return { ok: false, error: "Invalid node source_selection_json" };
    }
    const sourceNodeId = parsedSelection.sourceNodeId;
    if (typeof sourceNodeId !== "string" || sourceNodeId.trim().length === 0) {
      return {
        ok: false,
        error: "Node source_selection_json.sourceNodeId must be a non-empty string",
      };
    }
    if (parentId !== sourceNodeId) {
      return {
        ok: false,
        error: "Node source_selection_json.sourceNodeId must match parent_id",
      };
    }
  }

  const timelineJson = asNullableJsonObjectString(
    "timeline_json" in rec ? rec.timeline_json : rec.timeline,
    existing?.timeline_json ?? null,
  );
  if (timelineJson === undefined) {
    return { ok: false, error: "Invalid node timeline_json" };
  }

  const aiMetaJson = asNullableJsonObjectString(
    "ai_meta_json" in rec ? rec.ai_meta_json : rec.aiMeta,
    existing?.ai_meta_json ?? null,
  );
  if (aiMetaJson === undefined) {
    return { ok: false, error: "Invalid node ai_meta_json" };
  }
  if (aiMetaJson !== null) {
    try {
      const parsedAiMeta: unknown = JSON.parse(aiMetaJson);
      if (!isPlainRecord(parsedAiMeta) || !isValidAiMetaV02Fields(parsedAiMeta)) {
        return { ok: false, error: "Invalid node ai_meta_json v0.2 fields" };
      }
    } catch {
      return { ok: false, error: "Invalid node ai_meta_json" };
    }
  }

  const tableJson = asNullableJsonObjectString(
    "table_json" in rec ? rec.table_json : rec.table,
    existing?.table_json ?? null,
  );
  if (tableJson === undefined) {
    return { ok: false, error: "Invalid node table_json" };
  }
  if (tableJson !== null && !isValidTableJson(tableJson)) {
    return { ok: false, error: "Invalid node table_json: violates table schema or 20x200 bounds" };
  }

  const rawIsRoot = "is_root" in rec ? rec.is_root : rec.isRoot;
  let isRoot: number;
  if (rawIsRoot === undefined) {
    isRoot = existing?.is_root === 1 ? 1 : 0;
  } else if (typeof rawIsRoot === "boolean") {
    isRoot = rawIsRoot ? 1 : 0;
  } else if (rawIsRoot === 0 || rawIsRoot === 1) {
    isRoot = rawIsRoot;
  } else {
    return { ok: false, error: "Invalid node is_root" };
  }

  return {
    ok: true,
    row: {
      id: op.id,
      workspace_id: workspaceId,
      kind: rawKind as CanvasNodeKind,
      parent_id: parentId,
      x: asFiniteNumber(rec.x, existing?.x ?? 0),
      y: asFiniteNumber(rec.y, existing?.y ?? 0),
      width: asFiniteNumber(rec.width, existing?.width ?? 360),
      height: asNullableFiniteNumber(rec.height, existing?.height ?? null),
      title: asString(rec.title, existing?.title ?? ""),
      prompt: asString(rec.prompt, existing?.prompt ?? ""),
      content: asString(rec.content, existing?.content ?? ""),
      summary: asString(rec.summary, existing?.summary ?? ""),
      source_selection_json: sourceSelectionJson,
      timeline_json: timelineJson,
      ai_meta_json: aiMetaJson,
      table_json: tableJson,
      is_root: isRoot,
      collapsed: asFlagInt(rec.collapsed, existing?.collapsed ?? 0),
      created_at: asFiniteNumber(
        rec.created_at ?? rec.createdAt,
        existing?.created_at ?? op.updatedAt,
      ),
      updated_at: op.updatedAt,
      deleted_at: op.deletedAt,
      client_rev: op.clientRev,
      client_id: clientId,
      seq: existing?.seq ?? 0,
    },
  };
}

function normalizeEdgeRow(
  op: SyncOp,
  clientId: string,
  existing: SyncEdgeRecord | undefined,
): NormalizeResult<SyncEdgeRecord> {
  const rec = op.record;
  const workspaceId = asString(rec.workspace_id ?? rec.workspaceId, existing?.workspace_id ?? "");
  const sourceNodeId = asString(
    rec.source_node_id ?? rec.sourceNodeId,
    existing?.source_node_id ?? "",
  );
  const targetNodeId = asString(
    rec.target_node_id ?? rec.targetNodeId,
    existing?.target_node_id ?? "",
  );
  const rawKind = rec.kind ?? existing?.kind ?? "branch";

  if (typeof rawKind !== "string" || !VALID_EDGE_KINDS.has(rawKind)) {
    return { ok: false, error: "Invalid edge kind" };
  }
  if (
    workspaceId.trim().length === 0 ||
    sourceNodeId.trim().length === 0 ||
    targetNodeId.trim().length === 0
  ) {
    return {
      ok: false,
      error: "Edge workspace_id, source_node_id, and target_node_id are required",
    };
  }
  if (sourceNodeId === targetNodeId) {
    return { ok: false, error: "Edge cannot connect a node to itself" };
  }

  return {
    ok: true,
    row: {
      id: op.id,
      workspace_id: workspaceId,
      source_node_id: sourceNodeId,
      target_node_id: targetNodeId,
      kind: rawKind as CanvasEdgeKind,
      label: asString(rec.label, existing?.label ?? ""),
      created_at: asFiniteNumber(
        rec.created_at ?? rec.createdAt,
        existing?.created_at ?? op.updatedAt,
      ),
      updated_at: op.updatedAt,
      deleted_at: op.deletedAt,
      client_rev: op.clientRev,
      client_id: clientId,
      seq: existing?.seq ?? 0,
    },
  };
}

function normalizeProviderProfileRow(
  op: SyncOp,
  clientId: string,
  existing: SyncProviderProfileRecord | undefined,
): NormalizeResult<SyncProviderProfileRecord> {
  const rec = op.record;
  if (!isCloudSafeProviderProfilePayload(rec)) {
    return {
      ok: false,
      error:
        "Provider profile rejected: local_only profiles and plaintext secrets are forbidden in cloud sync",
    };
  }

  const name = asString(rec.name, existing?.name ?? "");
  if (op.deletedAt === null && name.trim().length === 0) {
    return { ok: false, error: "Provider profile name must be non-empty" };
  }

  const rawAdapterKind = rec.adapter_kind ?? rec.adapterKind ?? existing?.adapter_kind;
  if (!isAdapterKind(rawAdapterKind)) {
    return { ok: false, error: "Invalid provider profile adapter_kind" };
  }
  const rawSyncScope = rec.sync_scope ?? rec.syncScope;
  const effectiveSyncScope =
    rawSyncScope ??
    (rawAdapterKind === "local_cli" ? "local_only" : (existing?.sync_scope ?? "cloud"));
  if (rawAdapterKind === "local_cli" || effectiveSyncScope !== "cloud") {
    return {
      ok: false,
      error: "Provider profile rejected: local_cli and local_only profiles cannot sync to cloud D1",
    };
  }

  const configRaw = "config_json" in rec ? rec.config_json : rec.config;
  const configJson = asJsonObjectString(configRaw, existing?.config_json ?? "{}");
  if (configJson === null) {
    return { ok: false, error: "Invalid provider profile config_json" };
  }

  const encryptedSecret =
    "encrypted_secret" in rec
      ? asNullableString(rec.encrypted_secret, null)
      : "encryptedSecret" in rec
        ? asNullableString(rec.encryptedSecret, null)
        : (existing?.encrypted_secret ?? null);

  return {
    ok: true,
    row: {
      id: op.id,
      name,
      adapter_kind: rawAdapterKind as AdapterKind,
      base_url: asString(rec.base_url ?? rec.baseUrl, existing?.base_url ?? ""),
      default_model: asString(rec.default_model ?? rec.defaultModel, existing?.default_model ?? ""),
      config_json: configJson,
      encrypted_secret: encryptedSecret,
      sync_scope: "cloud",
      created_at: asFiniteNumber(
        rec.created_at ?? rec.createdAt,
        existing?.created_at ?? op.updatedAt,
      ),
      updated_at: op.updatedAt,
      deleted_at: op.deletedAt,
      client_rev: op.clientRev,
      client_id: clientId,
      seq: existing?.seq ?? 0,
    },
  };
}

function parseV2EnvelopeSalt(encryptedSecret: string | null): string | null {
  if (encryptedSecret === null) {
    return null;
  }
  try {
    const parsed = JSON.parse(encryptedSecret) as Partial<EncryptedSecretEnvelope>;
    if (parsed.v === 2 && typeof parsed.salt === "string") {
      return parsed.salt;
    }
  } catch {
    // Malformed envelopes are already rejected by isCloudSafeProviderProfilePayload.
  }
  return null;
}

function extractV2ResearchVaultSalts(settingsJson: string): string[] {
  const parsed = parseSyncedUserSettingsJson(settingsJson);
  const vault = parsed?.research?.encryptedProviderVault;
  if (!vault) {
    return [];
  }
  const salts: string[] = [];
  for (const envelope of Object.values(vault)) {
    if (envelope.v === 2 && typeof envelope.salt === "string") {
      salts.push(envelope.salt);
    }
  }
  return salts;
}

function isAtomicConstraintConflict(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /NOT NULL constraint failed|UNIQUE constraint failed|PRIMARY KEY constraint failed|SQLITE_CONSTRAINT/i.test(
    message,
  );
}

function normalizeUserSettingsRow(
  op: SyncOp,
  clientId: string,
  existing: SyncUserSettingsRecord | undefined,
): NormalizeResult<SyncUserSettingsRecord> {
  const rec = op.record;
  // `isValidUserSettingsSyncPayload` enforces the 8 KiB UTF-8 cap BEFORE `containsPlaintextSecretField` / `JSON.parse`.
  if (!isValidUserSettingsSyncPayload(rec, op.deletedAt !== null)) {
    return {
      ok: false,
      error: "User settings rejected: invalid fields, oversized payload, or forbidden secret key",
    };
  }

  let settingsJson: string | null = null;
  if ("settings_json" in rec && rec.settings_json !== undefined) {
    if (op.deletedAt !== null && (rec.settings_json === "{}" || rec.settings_json === "")) {
      settingsJson = "{}";
    } else {
      const parsed = parseSyncedUserSettingsJson(rec.settings_json);
      if (!parsed) {
        return { ok: false, error: "Invalid user_settings settings_json" };
      }
      const vault = parsed.research?.encryptedProviderVault;
      if (vault && Object.values(vault).some((env) => env.v !== 2)) {
        return {
          ok: false,
          error: "User settings research encryptedProviderVault strictly requires v2 envelopes",
        };
      }
      settingsJson = JSON.stringify(parsed);
    }
  } else if ("settings" in rec && rec.settings !== undefined) {
    if (!isValidSyncedUserSettings(rec.settings)) {
      return { ok: false, error: "Invalid user_settings settings object" };
    }
    const parsed = parseSyncedUserSettingsJson(JSON.stringify(rec.settings));
    if (parsed === null) {
      return { ok: false, error: "Invalid user_settings settings payload" };
    }
    const vault = parsed.research?.encryptedProviderVault;
    if (vault && Object.values(vault).some((env) => env.v !== 2)) {
      return {
        ok: false,
        error: "User settings research encryptedProviderVault strictly requires v2 envelopes",
      };
    }
    settingsJson = JSON.stringify(parsed);
  } else if (op.deletedAt !== null) {
    settingsJson = existing?.settings_json ?? "{}";
  }

  if (settingsJson === null) {
    return { ok: false, error: "User settings payload requires valid settings_json" };
  }

  return {
    ok: true,
    row: {
      id: op.id,
      settings_json: settingsJson,
      created_at: asFiniteNumber(
        rec.created_at ?? rec.createdAt,
        existing?.created_at ?? op.updatedAt,
      ),
      updated_at: op.updatedAt,
      deleted_at: op.deletedAt,
      client_rev: op.clientRev,
      client_id: clientId,
      seq: existing?.seq ?? 0,
    },
  };
}

const syncUtf8Encoder = new TextEncoder();

function exceedsUtf8Limit(value: string, maxBytes: number): boolean {
  if (value.length > maxBytes) {
    return true;
  }
  return syncUtf8Encoder.encode(value).byteLength > maxBytes;
}

function normalizeChatMessageRow(
  op: SyncOp,
  clientId: string,
  existing: SyncChatMessageRecord | undefined,
): NormalizeResult<SyncChatMessageRecord> {
  const rec = op.record;
  if (!isValidChatMessageSyncPayload(rec, op.deletedAt !== null)) {
    return {
      ok: false,
      error:
        "Chat message rejected: invalid role, workspace_id, JSON field, byte size limit, or forbidden secret key",
    };
  }

  const workspaceId = asString(rec.workspace_id ?? rec.workspaceId, existing?.workspace_id ?? "");
  if (workspaceId.trim().length === 0) {
    return { ok: false, error: "Chat message workspace_id must be non-empty" };
  }

  const rawRole = rec.role ?? existing?.role;
  if (!isChatMessageRole(rawRole)) {
    return { ok: false, error: "Chat message role must be 'user' or 'assistant'" };
  }

  const content = asString(rec.content, existing?.content ?? "");
  if (exceedsUtf8Limit(content, CHAT_MESSAGE_BOUNDS.maxContentBytes)) {
    return { ok: false, error: "Chat message content exceeds 64 KiB UTF-8 byte limit" };
  }

  const rawOps = "ops_json" in rec ? rec.ops_json : rec.opsJson;
  let opsJson: string | null;
  if (rawOps === undefined) {
    opsJson = existing?.ops_json ?? null;
  } else if (rawOps === null) {
    opsJson = null;
  } else if (typeof rawOps === "string") {
    if (exceedsUtf8Limit(rawOps, CHAT_MESSAGE_BOUNDS.maxOpsJsonBytes)) {
      return { ok: false, error: "Chat message ops_json exceeds 64 KiB UTF-8 byte limit" };
    }
    opsJson = rawOps;
  } else {
    return { ok: false, error: "Invalid chat message ops_json" };
  }

  const rawRefIds =
    "referenced_node_ids_json" in rec ? rec.referenced_node_ids_json : rec.referencedNodeIds;
  let referencedNodeIdsJson: string | null;
  if (rawRefIds === undefined) {
    referencedNodeIdsJson = existing?.referenced_node_ids_json ?? null;
  } else if (rawRefIds === null) {
    referencedNodeIdsJson = null;
  } else if (typeof rawRefIds === "string") {
    if (exceedsUtf8Limit(rawRefIds, CHAT_MESSAGE_BOUNDS.maxReferencedNodeIdsJsonBytes)) {
      return {
        ok: false,
        error: "Chat message referenced_node_ids_json exceeds 16 KiB UTF-8 byte limit",
      };
    }
    referencedNodeIdsJson = rawRefIds;
  } else if (Array.isArray(rawRefIds)) {
    const serialized = JSON.stringify(rawRefIds);
    if (exceedsUtf8Limit(serialized, CHAT_MESSAGE_BOUNDS.maxReferencedNodeIdsJsonBytes)) {
      return {
        ok: false,
        error: "Chat message referenced_node_ids_json exceeds 16 KiB UTF-8 byte limit",
      };
    }
    referencedNodeIdsJson = serialized;
  } else {
    return { ok: false, error: "Invalid chat message referenced_node_ids_json" };
  }

  const rawAppliedSummary =
    "applied_summary_json" in rec ? rec.applied_summary_json : rec.appliedSummaryJson;
  let appliedSummaryJson: string | null;
  if (rawAppliedSummary === undefined) {
    appliedSummaryJson = existing?.applied_summary_json ?? null;
  } else if (rawAppliedSummary === null) {
    appliedSummaryJson = null;
  } else if (typeof rawAppliedSummary === "string") {
    if (exceedsUtf8Limit(rawAppliedSummary, CHAT_MESSAGE_BOUNDS.maxAppliedSummaryJsonBytes)) {
      return {
        ok: false,
        error: "Chat message applied_summary_json exceeds 32 KiB UTF-8 byte limit",
      };
    }
    appliedSummaryJson = rawAppliedSummary;
  } else {
    return { ok: false, error: "Invalid chat message applied_summary_json" };
  }

  const model = asString(rec.model, existing?.model ?? "");
  if (model.length > CHAT_MESSAGE_BOUNDS.maxModelChars) {
    return { ok: false, error: "Chat message model exceeds maximum length" };
  }

  const row: SyncChatMessageRecord = {
    id: op.id,
    workspace_id: workspaceId,
    role: rawRole as ChatMessageRole,
    content,
    ops_json: opsJson,
    referenced_node_ids_json: referencedNodeIdsJson,
    applied_summary_json: appliedSummaryJson,
    model,
    created_at: asFiniteNumber(
      rec.created_at ?? rec.createdAt,
      existing?.created_at ?? op.updatedAt,
    ),
    updated_at: op.updatedAt,
    deleted_at: op.deletedAt,
    client_rev: op.clientRev,
    client_id: clientId,
    seq: existing?.seq ?? 0,
  };

  if (containsPlaintextSecretInChatMessageRecord(row)) {
    return {
      ok: false,
      error: "Chat message rejected: plaintext secret fields are forbidden",
    };
  }

  return { ok: true, row };
}

function lwwUpsertWhere(table: SyncEntityName): string {
  return `WHERE (${table}.deleted_at IS NULL OR excluded.deleted_at IS NOT NULL)
            AND (
              excluded.updated_at > ${table}.updated_at
              OR (excluded.updated_at = ${table}.updated_at AND excluded.client_rev > ${table}.client_rev)
              OR (excluded.updated_at = ${table}.updated_at AND excluded.client_rev = ${table}.client_rev AND excluded.client_id > ${table}.client_id)
            )`;
}

function buildUpsertStatement(
  db: D1Database,
  entity: SyncEntityName,
  row: SyncEntityRecord,
  opId: string,
): D1PreparedStatement {
  const whereClause = lwwUpsertWhere(entity);
  switch (entity) {
    case "workspaces": {
      const r = row as SyncWorkspaceRecord;
      return db
        .prepare(
          `INSERT INTO workspaces (
            id, title, summary, x, y, theme_token, pinned, default_card_kind, viewport_json,
            created_at, updated_at, deleted_at, client_rev, client_id, seq
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
          WHERE NOT EXISTS (SELECT 1 FROM sync_ops_seen WHERE op_id = ?)
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            summary = excluded.summary,
            x = excluded.x,
            y = excluded.y,
            theme_token = excluded.theme_token,
            pinned = excluded.pinned,
            default_card_kind = excluded.default_card_kind,
            viewport_json = excluded.viewport_json,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            client_rev = excluded.client_rev,
            client_id = excluded.client_id,
            seq = excluded.seq
          ${whereClause}`,
        )
        .bind(
          r.id,
          r.title,
          r.summary,
          r.x,
          r.y,
          r.theme_token,
          r.pinned,
          r.default_card_kind ?? "note",
          r.viewport_json,
          r.created_at,
          r.updated_at,
          r.deleted_at,
          r.client_rev,
          r.client_id,
          opId,
        );
    }
    case "workspace_links": {
      const r = row as SyncWorkspaceLinkRecord;
      return db
        .prepare(
          `INSERT INTO workspace_links (
            id, source_workspace_id, target_workspace_id, label, weight,
            created_at, updated_at, deleted_at, client_rev, client_id, seq
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
          WHERE NOT EXISTS (SELECT 1 FROM sync_ops_seen WHERE op_id = ?)
          ON CONFLICT(id) DO UPDATE SET
            source_workspace_id = excluded.source_workspace_id,
            target_workspace_id = excluded.target_workspace_id,
            label = excluded.label,
            weight = excluded.weight,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            client_rev = excluded.client_rev,
            client_id = excluded.client_id,
            seq = excluded.seq
          ${whereClause}`,
        )
        .bind(
          r.id,
          r.source_workspace_id,
          r.target_workspace_id,
          r.label,
          r.weight,
          r.created_at,
          r.updated_at,
          r.deleted_at,
          r.client_rev,
          r.client_id,
          opId,
        );
    }
    case "nodes": {
      const r = row as SyncNodeRecord;
      return db
        .prepare(
          `INSERT INTO nodes (
            id, workspace_id, kind, parent_id, x, y, width, height,
            title, prompt, content, summary, source_selection_json, timeline_json, ai_meta_json,
            table_json, is_root, collapsed, created_at, updated_at, deleted_at, client_rev, client_id, seq
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
          WHERE NOT EXISTS (SELECT 1 FROM sync_ops_seen WHERE op_id = ?)
          ON CONFLICT(id) DO UPDATE SET
            workspace_id = excluded.workspace_id,
            kind = excluded.kind,
            parent_id = excluded.parent_id,
            x = excluded.x,
            y = excluded.y,
            width = excluded.width,
            height = excluded.height,
            title = excluded.title,
            prompt = excluded.prompt,
            content = excluded.content,
            summary = excluded.summary,
            source_selection_json = excluded.source_selection_json,
            timeline_json = excluded.timeline_json,
            ai_meta_json = excluded.ai_meta_json,
            table_json = excluded.table_json,
            is_root = excluded.is_root,
            collapsed = excluded.collapsed,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            client_rev = excluded.client_rev,
            client_id = excluded.client_id,
            seq = excluded.seq
          ${whereClause}`,
        )
        .bind(
          r.id,
          r.workspace_id,
          r.kind,
          r.parent_id,
          r.x,
          r.y,
          r.width,
          r.height,
          r.title,
          r.prompt,
          r.content,
          r.summary,
          r.source_selection_json,
          r.timeline_json,
          r.ai_meta_json,
          r.table_json ?? null,
          r.is_root === 1 ? 1 : 0,
          r.collapsed,
          r.created_at,
          r.updated_at,
          r.deleted_at,
          r.client_rev,
          r.client_id,
          opId,
        );
    }
    case "edges": {
      const r = row as SyncEdgeRecord;
      return db
        .prepare(
          `INSERT INTO edges (
            id, workspace_id, source_node_id, target_node_id, kind, label,
            created_at, updated_at, deleted_at, client_rev, client_id, seq
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
          WHERE NOT EXISTS (SELECT 1 FROM sync_ops_seen WHERE op_id = ?)
          ON CONFLICT(id) DO UPDATE SET
            workspace_id = excluded.workspace_id,
            source_node_id = excluded.source_node_id,
            target_node_id = excluded.target_node_id,
            kind = excluded.kind,
            label = excluded.label,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            client_rev = excluded.client_rev,
            client_id = excluded.client_id,
            seq = excluded.seq
          ${whereClause}`,
        )
        .bind(
          r.id,
          r.workspace_id,
          r.source_node_id,
          r.target_node_id,
          r.kind,
          r.label,
          r.created_at,
          r.updated_at,
          r.deleted_at,
          r.client_rev,
          r.client_id,
          opId,
        );
    }
    case "provider_profiles": {
      const r = row as SyncProviderProfileRecord;
      return db
        .prepare(
          `INSERT INTO provider_profiles (
            id, name, adapter_kind, base_url, default_model, config_json,
            encrypted_secret, sync_scope, created_at, updated_at, deleted_at,
            client_rev, client_id, seq
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
          WHERE NOT EXISTS (SELECT 1 FROM sync_ops_seen WHERE op_id = ?)
          ON CONFLICT(id) DO UPDATE SET
            name = excluded.name,
            adapter_kind = excluded.adapter_kind,
            base_url = excluded.base_url,
            default_model = excluded.default_model,
            config_json = excluded.config_json,
            encrypted_secret = excluded.encrypted_secret,
            sync_scope = excluded.sync_scope,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            client_rev = excluded.client_rev,
            client_id = excluded.client_id,
            seq = excluded.seq
          ${whereClause}`,
        )
        .bind(
          r.id,
          r.name,
          r.adapter_kind,
          r.base_url,
          r.default_model,
          r.config_json,
          r.encrypted_secret,
          r.sync_scope,
          r.created_at,
          r.updated_at,
          r.deleted_at,
          r.client_rev,
          r.client_id,
          opId,
        );
    }
    case "user_settings": {
      const r = row as SyncUserSettingsRecord;
      return db
        .prepare(
          `INSERT INTO user_settings (
            id, settings_json, created_at, updated_at, deleted_at, client_rev, client_id, seq
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
          WHERE NOT EXISTS (SELECT 1 FROM sync_ops_seen WHERE op_id = ?)
          ON CONFLICT(id) DO UPDATE SET
            settings_json = excluded.settings_json,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            client_rev = excluded.client_rev,
            client_id = excluded.client_id,
            seq = excluded.seq
          ${whereClause}`,
        )
        .bind(
          r.id,
          r.settings_json,
          r.created_at,
          r.updated_at,
          r.deleted_at,
          r.client_rev,
          r.client_id,
          opId,
        );
    }
    case "chat_messages": {
      const r = row as SyncChatMessageRecord;
      return db
        .prepare(
          `INSERT INTO chat_messages (
            id, workspace_id, role, content, ops_json, referenced_node_ids_json,
            applied_summary_json, model, created_at, updated_at, deleted_at,
            client_rev, client_id, seq
          )
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
          WHERE NOT EXISTS (SELECT 1 FROM sync_ops_seen WHERE op_id = ?)
          ON CONFLICT(id) DO UPDATE SET
            workspace_id = excluded.workspace_id,
            role = excluded.role,
            content = excluded.content,
            ops_json = excluded.ops_json,
            referenced_node_ids_json = excluded.referenced_node_ids_json,
            applied_summary_json = excluded.applied_summary_json,
            model = excluded.model,
            created_at = excluded.created_at,
            updated_at = excluded.updated_at,
            deleted_at = excluded.deleted_at,
            client_rev = excluded.client_rev,
            client_id = excluded.client_id,
            seq = excluded.seq
          ${whereClause}`,
        )
        .bind(
          r.id,
          r.workspace_id,
          r.role,
          r.content,
          r.ops_json,
          r.referenced_node_ids_json,
          r.applied_summary_json,
          r.model,
          r.created_at,
          r.updated_at,
          r.deleted_at,
          r.client_rev,
          r.client_id,
          opId,
        );
    }
  }
}

async function loadExistingRow(
  db: D1Database,
  entity: SyncEntityName,
  id: string,
): Promise<SyncEntityRecord | undefined> {
  // entity is strictly validated against SYNC_ENTITY_NAMES allowlist.
  const row = await db
    .prepare(`SELECT * FROM ${entity} WHERE id = ?`)
    .bind(id)
    .first<SyncEntityRecord>();
  return row ?? undefined;
}

const V03_SYNC_ENTITY_NAMES = SYNC_ENTITY_NAMES.filter(
  (name): name is Exclude<SyncEntityName, "chat_messages"> => name !== "chat_messages",
);

const V02_SYNC_ENTITY_NAMES = V03_SYNC_ENTITY_NAMES.filter(
  (name): name is Exclude<SyncEntityName, "chat_messages" | "user_settings"> =>
    name !== "user_settings",
);

function isMissingChatMessagesTableError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /no such table:\s*chat_messages/i.test(message);
}

function isMissingUserSettingsTableError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /no such table:\s*user_settings/i.test(message);
}

function createEmptyChanges(): SyncEntityChanges {
  return {
    workspaces: [],
    workspace_links: [],
    nodes: [],
    edges: [],
    provider_profiles: [],
    user_settings: [],
    chat_messages: [],
  };
}

export function createSyncRoutes(now: () => number) {
  const sync = new Hono<AppEnv>();
  sync.use("*", requireOwnerAuth(now));

  sync.post("/push", async (c) => {
    if (!hasJsonContentType(c.req.raw)) {
      return c.json({ error: "Content-Type must be application/json" }, 415);
    }

    let parsed: unknown;
    try {
      parsed = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    if (
      !isPlainRecord(parsed) ||
      typeof parsed.clientId !== "string" ||
      parsed.clientId.trim().length === 0 ||
      !Array.isArray(parsed.ops)
    ) {
      return c.json({ error: "Push payload must include non-empty clientId and ops array" }, 400);
    }

    if (parsed.ops.length > MAX_SYNC_PUSH_BATCH_SIZE) {
      return c.json(
        { error: `Batch exceeds maximum of ${MAX_SYNC_PUSH_BATCH_SIZE} operations` },
        400,
      );
    }

    const clientId = parsed.clientId;
    const ops: SyncOp[] = [];
    for (const rawOp of parsed.ops) {
      if (!isSyncOp(rawOp)) {
        return c.json({ error: "Invalid or forbidden sync operation in batch" }, 400);
      }
      if ("id" in rawOp.record && rawOp.record.id !== undefined && rawOp.record.id !== rawOp.id) {
        return c.json({ error: "Record id must match op.id", opId: rawOp.opId }, 400);
      }
      ops.push(rawOp);
    }

    const db = c.env.DB;
    const nowMs = now();

    // Load already-seen opIds for idempotency.
    const seenOpSeq = new Map<string, number>();
    const uniqueOpIds = Array.from(new Set(ops.map((o) => o.opId)));
    if (uniqueOpIds.length > 0) {
      const placeholders = uniqueOpIds.map(() => "?").join(", ");
      const seenResult = await db
        .prepare(`SELECT op_id, applied_seq FROM sync_ops_seen WHERE op_id IN (${placeholders})`)
        .bind(...uniqueOpIds)
        .all<{ op_id: string; applied_seq: number }>();
      for (const row of seenResult.results ?? []) {
        seenOpSeq.set(row.op_id, row.applied_seq);
      }
    }

    // Track current entity state across the batch for deterministic LWW + intra-batch DAG validation.
    const currentRows = new Map<string, SyncEntityRecord | undefined>();
    const pendingWinnerOpByEntity = new Map<string, string>();
    const workspaceBranchEdges = new Map<string, Map<string, BranchEdgeLike>>();

    const loadWorkspaceBranchEdges = async (
      workspaceId: string,
    ): Promise<Map<string, BranchEdgeLike>> => {
      const cached = workspaceBranchEdges.get(workspaceId);
      if (cached) {
        return cached;
      }
      const res = await db
        .prepare(
          "SELECT id, source_node_id, target_node_id, kind, deleted_at FROM edges WHERE workspace_id = ? AND kind = 'branch' AND deleted_at IS NULL",
        )
        .bind(workspaceId)
        .all<{
          id: string;
          source_node_id: string;
          target_node_id: string;
          kind: CanvasEdgeKind;
          deleted_at: number | null;
        }>();
      const map = new Map<string, BranchEdgeLike>();
      for (const row of res.results ?? []) {
        map.set(row.id, {
          sourceNodeId: row.source_node_id,
          targetNodeId: row.target_node_id,
          kind: row.kind,
          deletedAt: row.deleted_at,
        });
      }
      workspaceBranchEdges.set(workspaceId, map);
      return map;
    };

    const accepted: SyncAcceptedOp[] = [];
    const trackedConflicts: Array<{ conflict: SyncConflict; pendingWinnerOpId?: string }> = [];
    const pendingWrites: Array<{ op: SyncOp; row: SyncEntityRecord }> = [];
    const batchSeen = new Set<string>();
    let currentAuthVaultSaltLoaded = false;
    let currentAuthVaultSalt: string | null = null;
    let hasV2VaultWrite = false;
    const loadCurrentAuthVaultSalt = async (): Promise<string | null> => {
      if (!currentAuthVaultSaltLoaded) {
        currentAuthVaultSalt = await getMetaValue(db, META_KEY_VAULT_SALT);
        currentAuthVaultSaltLoaded = true;
      }
      return currentAuthVaultSalt;
    };

    for (const op of ops) {
      // Deduplicate identical opIds within a single push batch before checking seenOpSeq.
      if (batchSeen.has(op.opId)) {
        continue;
      }
      batchSeen.add(op.opId);

      const previouslyAppliedSeq = seenOpSeq.get(op.opId);
      if (previouslyAppliedSeq !== undefined) {
        accepted.push({ opId: op.opId, seq: previouslyAppliedSeq });
        continue;
      }

      const entityKey = `${op.entity}:${op.id}`;
      let existing: SyncEntityRecord | undefined;
      if (currentRows.has(entityKey)) {
        existing = currentRows.get(entityKey);
      } else {
        existing = await loadExistingRow(db, op.entity, op.id);
        currentRows.set(entityKey, existing);
      }

      // Normalize and validate payload BEFORE checking or applying writes.
      let normalized: NormalizeResult<SyncEntityRecord>;
      switch (op.entity) {
        case "workspaces":
          normalized = normalizeWorkspaceRow(
            op,
            clientId,
            existing as SyncWorkspaceRecord | undefined,
          );
          break;
        case "workspace_links":
          normalized = normalizeWorkspaceLinkRow(
            op,
            clientId,
            existing as SyncWorkspaceLinkRecord | undefined,
          );
          break;
        case "nodes":
          normalized = normalizeNodeRow(op, clientId, existing as SyncNodeRecord | undefined);
          break;
        case "edges":
          normalized = normalizeEdgeRow(op, clientId, existing as SyncEdgeRecord | undefined);
          break;
        case "provider_profiles":
          normalized = normalizeProviderProfileRow(
            op,
            clientId,
            existing as SyncProviderProfileRecord | undefined,
          );
          break;
        case "user_settings":
          normalized = normalizeUserSettingsRow(
            op,
            clientId,
            existing as SyncUserSettingsRecord | undefined,
          );
          break;
        case "chat_messages":
          normalized = normalizeChatMessageRow(
            op,
            clientId,
            existing as SyncChatMessageRecord | undefined,
          );
          break;
      }

      if (!normalized.ok) {
        return c.json({ error: normalized.error, opId: op.opId }, 400);
      }

      // Enforce tombstone non-resurrection + deterministic LWW arbitration against current row
      // BEFORE checking VAULT_SALT_MISMATCH so an outdated stale-salt op that loses LWW (or fails
      // tombstone non-resurrection) resolves cleanly via normal `conflicts` with `serverRecord`
      // without blocking sibling ops in the same batch.
      if (existing !== undefined) {
        const isResurrectionAttempt = existing.deleted_at !== null && op.deletedAt === null;
        const incomingWins =
          !isResurrectionAttempt &&
          isIncomingLwwWinner(
            { updatedAt: op.updatedAt, clientRev: op.clientRev, clientId },
            {
              updatedAt: existing.updated_at,
              clientRev: existing.client_rev,
              clientId: existing.client_id,
            },
          );
        if (!incomingWins) {
          const winnerOpId = pendingWinnerOpByEntity.get(entityKey);
          trackedConflicts.push({
            conflict: {
              opId: op.opId,
              entity: op.entity,
              serverRecord: existing,
            },
            ...(winnerOpId !== undefined ? { pendingWinnerOpId: winnerOpId } : {}),
          });
          continue;
        }
      }

      // Fail-closed: non-tombstone v2 provider_profiles and user_settings.research.encryptedProviderVault
      // that would actually win LWW or create a new row MUST match current `meta.auth_vault_salt` so
      // stale old-salt ciphertexts can NEVER overwrite rotated-salt ciphertexts.
      let isActiveV2VaultOp = false;
      if (op.entity === "provider_profiles") {
        const profileRow = normalized.row as SyncProviderProfileRecord;
        if (profileRow.deleted_at === null) {
          const v2Salt = parseV2EnvelopeSalt(profileRow.encrypted_secret);
          if (v2Salt !== null) {
            const activeVaultSalt = await loadCurrentAuthVaultSalt();
            if (!activeVaultSalt || v2Salt !== activeVaultSalt) {
              return c.json(
                {
                  error:
                    "Provider profile v2 encrypted_secret salt does not match current auth_vault_salt; sync latest state and re-encrypt",
                  code: "VAULT_SALT_MISMATCH",
                  opId: op.opId,
                },
                409,
              );
            }
            isActiveV2VaultOp = true;
          }
        }
      } else if (op.entity === "user_settings") {
        const settingsRow = normalized.row as SyncUserSettingsRecord;
        if (settingsRow.deleted_at === null) {
          const v2Salts = extractV2ResearchVaultSalts(settingsRow.settings_json);
          if (v2Salts.length > 0) {
            const activeVaultSalt = await loadCurrentAuthVaultSalt();
            if (!activeVaultSalt || v2Salts.some((salt) => salt !== activeVaultSalt)) {
              return c.json(
                {
                  error:
                    "User settings research encryptedProviderVault v2 salt does not match current auth_vault_salt; sync latest state and re-encrypt",
                  code: "VAULT_SALT_MISMATCH",
                  opId: op.opId,
                },
                409,
              );
            }
            isActiveV2VaultOp = true;
          }
        }
      }

      // Enforce strict DAG acyclicity on active branch edges.
      if (op.entity === "edges") {
        const edgeRow = normalized.row as SyncEdgeRecord;
        const activeBranches = await loadWorkspaceBranchEdges(edgeRow.workspace_id);

        if (edgeRow.deleted_at !== null || edgeRow.kind !== "branch") {
          activeBranches.delete(edgeRow.id);
        } else {
          const otherEdges: BranchEdgeLike[] = [];
          for (const [edgeId, edge] of activeBranches) {
            if (edgeId !== edgeRow.id) {
              otherEdges.push(edge);
            }
          }
          if (wouldCreateCycle(otherEdges, edgeRow.source_node_id, edgeRow.target_node_id)) {
            return c.json(
              { error: "Branch edge would create a cycle in workspace DAG", opId: op.opId },
              400,
            );
          }
          activeBranches.set(edgeRow.id, {
            sourceNodeId: edgeRow.source_node_id,
            targetNodeId: edgeRow.target_node_id,
            kind: edgeRow.kind,
            deletedAt: null,
          });
        }
      }

      currentRows.set(entityKey, normalized.row);
      pendingWinnerOpByEntity.set(entityKey, op.opId);
      if (isActiveV2VaultOp) {
        hasV2VaultWrite = true;
      }
      pendingWrites.push({ op, row: normalized.row });
    }

    if (pendingWrites.length === 0) {
      const stateRow = await db
        .prepare("SELECT last_seq FROM sync_state WHERE id = 1")
        .first<{ last_seq: number }>();
      return c.json(
        {
          serverSeq: stateRow?.last_seq ?? 0,
          accepted,
          conflicts: trackedConflicts.map((item) => item.conflict),
        },
        200,
      );
    }

    const statements: D1PreparedStatement[] = [];
    const batchWriteMeta: Array<{
      op: SyncOp;
      upsertIdx: number;
      insertSeenIdx: number;
      seqIdx: number;
    }> = [];

    for (const write of pendingWrites) {
      const upsertIdx = statements.length;
      statements.push(buildUpsertStatement(db, write.op.entity, write.row, write.op.opId));

      const insertSeenIdx = statements.length;
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO sync_ops_seen (op_id, applied_seq, created_at)
             SELECT ?, (SELECT last_seq + 1 FROM sync_state WHERE id = 1), ?
             WHERE NOT EXISTS (SELECT 1 FROM sync_ops_seen WHERE op_id = ?)
               AND EXISTS (
                 SELECT 1 FROM ${write.op.entity}
                 WHERE id = ? AND seq = (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
               )`,
          )
          .bind(write.op.opId, nowMs, write.op.opId, write.op.id),
      );

      statements.push(
        db
          .prepare(
            `UPDATE sync_state
             SET last_seq = last_seq + 1
             WHERE id = 1
               AND EXISTS (
                 SELECT 1 FROM ${write.op.entity}
                 WHERE id = ? AND seq = last_seq + 1
               )`,
          )
          .bind(write.op.id),
      );

      const seqIdx = statements.length;
      statements.push(
        db.prepare("SELECT applied_seq FROM sync_ops_seen WHERE op_id = ?").bind(write.op.opId),
      );

      batchWriteMeta.push({ op: write.op, upsertIdx, insertSeenIdx, seqIdx });
    }

    if (hasV2VaultWrite && currentAuthVaultSalt !== null) {
      // Atomic TOCTOU guard: if auth_vault_salt rotated concurrently before this batch committed,
      // setting meta.value = NULL violates TEXT NOT NULL and rolls back the entire push batch.
      statements.push(
        db
          .prepare(
            `UPDATE meta
             SET value = CASE WHEN value = ? THEN value ELSE NULL END
             WHERE key = ?`,
          )
          .bind(currentAuthVaultSalt, META_KEY_VAULT_SALT),
      );
    }

    const headSeqIdx = statements.length;
    statements.push(db.prepare("SELECT last_seq FROM sync_state WHERE id = 1"));

    let batchResults: D1Result<unknown>[];
    try {
      batchResults = await db.batch(statements);
    } catch (err) {
      if (hasV2VaultWrite && isAtomicConstraintConflict(err)) {
        return c.json(
          {
            error:
              "Vault salt rotated concurrently during sync push; pull latest state and re-encrypt",
            code: "VAULT_SALT_MISMATCH",
          },
          409,
        );
      }
      throw err;
    }
    const assignedSeqByOpId = new Map<string, number>();

    for (const entry of batchWriteMeta) {
      const upsertResult = batchResults[entry.upsertIdx];
      const upsertChanges = upsertResult?.meta?.changes ?? 0;
      const insertSeenResult = batchResults[entry.insertSeenIdx];
      const insertSeenChanges = insertSeenResult?.meta?.changes ?? 0;
      const queryResult = batchResults[entry.seqIdx] as
        | D1Result<{ applied_seq: number }>
        | undefined;
      const appliedSeq = queryResult?.results?.[0]?.applied_seq;

      if (upsertChanges > 0 && appliedSeq !== undefined) {
        accepted.push({ opId: entry.op.opId, seq: appliedSeq });
        assignedSeqByOpId.set(entry.op.opId, appliedSeq);
        continue;
      }

      // Concurrent idempotent replay: opId was already recorded in sync_ops_seen before this batch.
      if (upsertChanges === 0 && insertSeenChanges === 0 && appliedSeq !== undefined) {
        accepted.push({ opId: entry.op.opId, seq: appliedSeq });
        assignedSeqByOpId.set(entry.op.opId, appliedSeq);
        continue;
      }

      // Concurrent LWW loss or tombstone non-resurrection guard blocked the write:
      // re-query the authoritative row and report as a conflict without accepting.
      const authoritativeRow = await loadExistingRow(db, entry.op.entity, entry.op.id);
      if (authoritativeRow) {
        trackedConflicts.push({
          conflict: {
            opId: entry.op.opId,
            entity: entry.op.entity,
            serverRecord: authoritativeRow,
          },
        });
      }
    }

    // Backfill real assigned seq onto intra-batch conflicts (or authoritative row if winner lost concurrently).
    const conflicts: SyncConflict[] = [];
    for (const item of trackedConflicts) {
      if (item.pendingWinnerOpId !== undefined) {
        const assignedSeq = assignedSeqByOpId.get(item.pendingWinnerOpId);
        if (assignedSeq !== undefined) {
          conflicts.push({
            ...item.conflict,
            serverRecord: { ...item.conflict.serverRecord, seq: assignedSeq },
          });
          continue;
        }
        const authoritativeRow = await loadExistingRow(
          db,
          item.conflict.entity,
          item.conflict.serverRecord.id,
        );
        if (authoritativeRow) {
          conflicts.push({
            ...item.conflict,
            serverRecord: authoritativeRow,
          });
          continue;
        }
      }
      conflicts.push(item.conflict);
    }

    const headSeqResult = batchResults[headSeqIdx] as D1Result<{ last_seq: number }> | undefined;
    const serverSeq = headSeqResult?.results?.[0]?.last_seq ?? 0;

    return c.json(
      {
        serverSeq,
        accepted,
        conflicts,
      },
      200,
    );
  });

  sync.get("/pull", async (c) => {
    const rawCursor = c.req.query("cursor") ?? "0";
    const rawLimit = c.req.query("limit") ?? String(DEFAULT_SYNC_PULL_LIMIT);

    if (!/^\d+$/.test(rawCursor)) {
      return c.json({ error: "cursor must be a non-negative integer" }, 400);
    }
    if (!/^\d+$/.test(rawLimit)) {
      return c.json({ error: "limit must be a positive integer" }, 400);
    }

    const cursor = Number.parseInt(rawCursor, 10);
    const limit = Number.parseInt(rawLimit, 10);
    if (!Number.isSafeInteger(cursor) || cursor < 0) {
      return c.json({ error: "cursor must be a non-negative safe integer" }, 400);
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_SYNC_PULL_LIMIT) {
      return c.json(
        { error: `limit must be an integer between 1 and ${MAX_SYNC_PULL_LIMIT}` },
        400,
      );
    }

    const db = c.env.DB;
    const stateRow = await db
      .prepare("SELECT last_seq, min_valid_seq FROM sync_state WHERE id = 1")
      .first<{ last_seq: number; min_valid_seq: number }>();

    const headSeq = stateRow?.last_seq ?? 0;
    const minValidSeq = stateRow?.min_valid_seq ?? 0;

    if (cursor < minValidSeq || cursor > headSeq) {
      return c.json({ resetRequired: true, headSeq }, 410);
    }

    // Single-row headSeq short-circuit: skip scanning all 7 entity tables when already caught up.
    if (cursor === headSeq) {
      return c.json(
        {
          headSeq,
          nextCursor: headSeq,
          hasMore: false,
          changes: createEmptyChanges(),
        },
        200,
      );
    }

    const fetchLimit = limit + 1;
    let queriedEntities: readonly SyncEntityName[] = SYNC_ENTITY_NAMES;
    let tableResults: D1Result<unknown>[];
    const runPullBatch = (entities: readonly SyncEntityName[]) =>
      db.batch(
        entities.map((table) =>
          db
            .prepare(`SELECT * FROM ${table} WHERE seq > ? AND seq <= ? ORDER BY seq ASC LIMIT ?`)
            .bind(cursor, headSeq, fetchLimit),
        ),
      );
    try {
      tableResults = await runPullBatch(SYNC_ENTITY_NAMES);
    } catch (err) {
      if (isMissingChatMessagesTableError(err)) {
        try {
          queriedEntities = V03_SYNC_ENTITY_NAMES;
          tableResults = await runPullBatch(V03_SYNC_ENTITY_NAMES);
        } catch (err2) {
          if (!isMissingUserSettingsTableError(err2)) {
            throw err2;
          }
          queriedEntities = V02_SYNC_ENTITY_NAMES;
          tableResults = await runPullBatch(V02_SYNC_ENTITY_NAMES);
        }
      } else if (isMissingUserSettingsTableError(err)) {
        queriedEntities = V02_SYNC_ENTITY_NAMES;
        tableResults = await runPullBatch(V02_SYNC_ENTITY_NAMES);
      } else {
        throw err;
      }
    }

    const merged: Array<{ entity: SyncEntityName; row: SyncEntityRecord }> = [];
    for (let i = 0; i < queriedEntities.length; i += 1) {
      const entity = queriedEntities[i];
      if (!entity) {
        continue;
      }
      const res = tableResults[i] as D1Result<SyncEntityRecord> | undefined;
      for (const row of res?.results ?? []) {
        merged.push({ entity, row });
      }
    }

    merged.sort((a, b) => a.row.seq - b.row.seq);

    const hasMore = merged.length > limit;
    const page = hasMore ? merged.slice(0, limit) : merged;
    const lastItem = page[page.length - 1];
    const nextCursor = hasMore && lastItem ? lastItem.row.seq : Math.max(cursor, headSeq);

    const changes = createEmptyChanges();
    for (const item of page) {
      switch (item.entity) {
        case "workspaces":
          changes.workspaces.push(item.row as SyncWorkspaceRecord);
          break;
        case "workspace_links":
          changes.workspace_links.push(item.row as SyncWorkspaceLinkRecord);
          break;
        case "nodes":
          changes.nodes.push(item.row as SyncNodeRecord);
          break;
        case "edges":
          changes.edges.push(item.row as SyncEdgeRecord);
          break;
        case "provider_profiles":
          changes.provider_profiles.push(item.row as SyncProviderProfileRecord);
          break;
        case "user_settings":
          changes.user_settings?.push(item.row as SyncUserSettingsRecord);
          break;
        case "chat_messages":
          changes.chat_messages?.push(item.row as SyncChatMessageRecord);
          break;
      }
    }

    return c.json(
      {
        headSeq,
        nextCursor,
        hasMore,
        changes,
      },
      200,
    );
  });

  sync.get("/snapshot", async (c) => {
    const db = c.env.DB;
    let batchResults: D1Result<unknown>[];
    let queriedEntities: readonly SyncEntityName[] = SYNC_ENTITY_NAMES;
    const runSnapshotBatch = (entities: readonly SyncEntityName[]) =>
      db.batch([
        db.prepare("SELECT last_seq FROM sync_state WHERE id = 1"),
        ...entities.map((table) =>
          db.prepare(
            `SELECT * FROM ${table} WHERE deleted_at IS NULL AND seq <= (SELECT last_seq FROM sync_state WHERE id = 1) ORDER BY seq ASC`,
          ),
        ),
      ]);
    try {
      batchResults = await runSnapshotBatch(SYNC_ENTITY_NAMES);
    } catch (err) {
      if (isMissingChatMessagesTableError(err)) {
        try {
          queriedEntities = V03_SYNC_ENTITY_NAMES;
          batchResults = await runSnapshotBatch(V03_SYNC_ENTITY_NAMES);
        } catch (err2) {
          if (!isMissingUserSettingsTableError(err2)) {
            throw err2;
          }
          queriedEntities = V02_SYNC_ENTITY_NAMES;
          batchResults = await runSnapshotBatch(V02_SYNC_ENTITY_NAMES);
        }
      } else if (isMissingUserSettingsTableError(err)) {
        queriedEntities = V02_SYNC_ENTITY_NAMES;
        batchResults = await runSnapshotBatch(V02_SYNC_ENTITY_NAMES);
      } else {
        throw err;
      }
    }

    const stateResult = batchResults[0] as D1Result<{ last_seq: number }> | undefined;
    const headSeq = stateResult?.results?.[0]?.last_seq ?? 0;

    const changes = createEmptyChanges();
    for (let i = 0; i < queriedEntities.length; i += 1) {
      const entity = queriedEntities[i];
      if (!entity) {
        continue;
      }
      const rows = (batchResults[i + 1] as D1Result<SyncEntityRecord> | undefined)?.results ?? [];
      switch (entity) {
        case "workspaces":
          changes.workspaces = rows as SyncWorkspaceRecord[];
          break;
        case "workspace_links":
          changes.workspace_links = rows as SyncWorkspaceLinkRecord[];
          break;
        case "nodes":
          changes.nodes = rows as SyncNodeRecord[];
          break;
        case "edges":
          changes.edges = rows as SyncEdgeRecord[];
          break;
        case "provider_profiles":
          changes.provider_profiles = rows as SyncProviderProfileRecord[];
          break;
        case "user_settings":
          changes.user_settings = rows as SyncUserSettingsRecord[];
          break;
        case "chat_messages":
          changes.chat_messages = rows as SyncChatMessageRecord[];
          break;
      }
    }

    return c.json({ headSeq, changes }, 200);
  });

  return sync;
}
