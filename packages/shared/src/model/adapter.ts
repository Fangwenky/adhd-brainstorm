export type AdapterKind =
  | "openai_compat"
  | "anthropic"
  | "gemini"
  | "openrouter_oauth"
  | "local_cli";

export type LocalCliBinary = "claude" | "codex" | "agy" | "gemini";

export type ProviderSyncScope = "cloud" | "local_only";

export type ToolParameterSchemaType =
  | "object"
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "array";

export interface ToolParameterSchema {
  readonly type: ToolParameterSchemaType;
  readonly description?: string;
  readonly enum?: readonly string[];
  readonly items?: ToolParameterSchema;
  readonly properties?: Readonly<Record<string, ToolParameterSchema>>;
  readonly required?: readonly string[];
  readonly additionalProperties?: boolean;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  /** Strictly uses the OpenAI / Anthropic / Gemini greatest-common-divisor JSON Schema subset. */
  readonly parameters: ToolParameterSchema & { readonly type: "object" };
}

export interface ToolCallRequest {
  readonly id: string;
  readonly name: string;
  readonly argumentsJson: string;
  /** Parsed arguments populated once the tool call stream finishes. */
  readonly arguments?: Readonly<Record<string, unknown>>;
  /** Opaque thought signature required by Gemini 2.5+/3.x when replaying assistant tool calls. */
  readonly thoughtSignature?: string;
}

export type ToolChoice = "auto" | "none" | "required" | { readonly name: string };

export type StreamFinishReason = "stop" | "length" | "aborted" | "tool_calls";

export interface ContextMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Optional for `role === "assistant"`: tool calls emitted by the model in this turn. */
  toolCalls?: readonly ToolCallRequest[];
  /** Required for `role === "tool"`: associates the tool output with `toolCall.id`. */
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
}

export interface StreamRequest {
  requestId: string;
  nodeId: string;
  profileId: string;
  model: string;
  messages: ContextMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Enables provider prompt caching pass-through (defaults to `true` when omitted). */
  enablePromptCache?: boolean;
  /** Optional cross-provider tool definitions for native tool calling. */
  readonly tools?: readonly ToolDefinition[];
  /** Optional tool selection policy when `tools` is provided. */
  readonly toolChoice?: ToolChoice;
  /** Enables provider-native built-in web search (e.g. Gemini google_search / OpenRouter :online). */
  readonly enableProviderWebSearch?: boolean;
  signal: AbortSignal;
}

export type StreamErrorCode =
  | "AUTH_FAILED"
  | "RATE_LIMITED"
  | "CORS_BLOCKED"
  | "NETWORK_ERROR"
  | "ABORTED"
  | "CLI_NOT_FOUND"
  | "CLI_EXIT_NONZERO"
  | "TOOLS_UNSUPPORTED"
  | "PROVIDER_ERROR";

export type StreamChunk =
  | { type: "start"; model: string; startedAt: number }
  | { type: "delta"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_call_start"; id: string; name: string; index: number }
  | { type: "tool_call_delta"; id: string; index: number; argumentsDelta: string }
  | { type: "tool_call_done"; call: ToolCallRequest; index: number }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cacheReadInputTokens?: number;
      cacheCreationInputTokens?: number;
    }
  | { type: "done"; finishReason: StreamFinishReason }
  | { type: "error"; code: StreamErrorCode; message: string; retryable: boolean };

export interface EncryptedSecretEnvelope {
  v: 1 | 2;
  salt: string;
  iv: string;
  ct: string;
}

export interface ProviderProfile {
  id: string;
  name: string;
  adapterKind: AdapterKind;
  baseUrl: string;
  defaultModel: string;
  config: Record<string, unknown>;
  encryptedSecret: string | null;
  syncScope: ProviderSyncScope;
  createdAt: number;
  updatedAt: number;
  deletedAt: number | null;
}

export interface AdapterRuntimeContext {
  profile: ProviderProfile;
  resolveSecret?: (profileId: string) => Promise<string | null>;
  proxyUrl?: string;
  fallbackProxyUrl?: string;
  authToken?: string;
  fetchImpl?: typeof fetch;
}

export interface ModelAdapter {
  readonly kind: AdapterKind;
  readonly requiresDesktop: boolean;
  stream(req: StreamRequest, runtime: AdapterRuntimeContext): AsyncIterable<StreamChunk>;
  checkAvailability?(profile: ProviderProfile): Promise<{ ok: boolean; detail?: string }>;
}

export const ADAPTER_KINDS: readonly AdapterKind[] = [
  "openai_compat",
  "anthropic",
  "gemini",
  "openrouter_oauth",
  "local_cli",
] as const;

export const LOCAL_CLI_BINARIES: readonly LocalCliBinary[] = [
  "claude",
  "codex",
  "agy",
  "gemini",
] as const;

export const PROVIDER_SYNC_SCOPES: readonly ProviderSyncScope[] = ["cloud", "local_only"] as const;

export const STREAM_ERROR_CODES: readonly StreamErrorCode[] = [
  "AUTH_FAILED",
  "RATE_LIMITED",
  "CORS_BLOCKED",
  "NETWORK_ERROR",
  "ABORTED",
  "CLI_NOT_FOUND",
  "CLI_EXIT_NONZERO",
  "TOOLS_UNSUPPORTED",
  "PROVIDER_ERROR",
] as const;

const VALID_ADAPTER_KINDS: ReadonlySet<string> = new Set<string>(ADAPTER_KINDS);
const VALID_LOCAL_CLI_BINARIES: ReadonlySet<string> = new Set<string>(LOCAL_CLI_BINARIES);
const VALID_SYNC_SCOPES: ReadonlySet<string> = new Set<string>(PROVIDER_SYNC_SCOPES);
const VALID_STREAM_ERROR_CODES: ReadonlySet<string> = new Set<string>(STREAM_ERROR_CODES);
const VALID_MESSAGE_ROLES: ReadonlySet<string> = new Set<string>([
  "system",
  "user",
  "assistant",
  "tool",
]);

const FORBIDDEN_NORMALIZED_SECRET_KEYS: ReadonlySet<string> = new Set<string>([
  "apikey",
  "secret",
  "secretkey",
  "clientsecret",
  "token",
  "accesstoken",
  "refreshtoken",
  "authtoken",
  "bearertoken",
  "idtoken",
  "sessiontoken",
  "password",
  "passwd",
  "privatekey",
  "rawkey",
  "plaintextkey",
  "plaintextsecret",
  "authorization",
  "xapikey",
  "xgoogapikey",
  "openaiapikey",
  "anthropicapikey",
  "geminiapikey",
  "openrouterkey",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizeKeyName(key: string): string {
  return key.replace(/[-_\s]/g, "").toLowerCase();
}

export function isForbiddenSecretKey(key: string): boolean {
  return FORBIDDEN_NORMALIZED_SECRET_KEYS.has(normalizeKeyName(key));
}

const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const PLAINTEXT_SECRET_VALUE_PATTERN =
  /(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-proj-[A-Za-z0-9_-]{10,}|sk-or-v1-[A-Za-z0-9_-]{10,}|sk_live_[A-Za-z0-9_-]{10,}|sk_test_[A-Za-z0-9_-]{10,}|AIza[0-9A-Za-z_-]{20,})/;

const ALLOWED_TABLE_DATA_KEYS: ReadonlySet<string> = new Set(["columns", "rows", "caption"]);
const ALLOWED_TABLE_COLUMN_KEYS: ReadonlySet<string> = new Set(["id", "label", "align", "width"]);
const ALLOWED_TABLE_ROW_KEYS: ReadonlySet<string> = new Set(["id", "cells"]);

const MAX_AUDITABLE_JSON_STRING_CHARS = 64 * 1024;

export interface ContainsPlaintextSecretFieldOptions {
  readonly maxDepth?: number;
  /**
   * Explicitly opts in to exempting declared `table.rows[*].cells` column-ID keys inside strictly
   * validated primitive `TableData` objects. Defaults to `false` and MUST ONLY be enabled when
   * auditing `chat_messages` `ops_json` / `applied_summary_json` payloads.
   */
  readonly allowTableCellKeys?: boolean;
}

interface StrictPrimitiveTableData {
  readonly columns: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly align?: string;
    readonly width?: number;
  }>;
  readonly rows: ReadonlyArray<{
    readonly id: string;
    readonly cells: Readonly<Record<string, string>>;
  }>;
  readonly caption?: string;
}

function isStrictPrimitiveTableData(value: unknown): value is StrictPrimitiveTableData {
  if (!isPlainRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (!ALLOWED_TABLE_DATA_KEYS.has(key)) {
      return false;
    }
  }
  if (!Array.isArray(value.columns) || !Array.isArray(value.rows)) {
    return false;
  }
  if (value.caption !== undefined && typeof value.caption !== "string") {
    return false;
  }

  for (const col of value.columns) {
    if (!isPlainRecord(col)) {
      return false;
    }
    for (const colKey of Object.keys(col)) {
      if (!ALLOWED_TABLE_COLUMN_KEYS.has(colKey)) {
        return false;
      }
    }
    if (
      typeof col.id !== "string" ||
      col.id.length === 0 ||
      FORBIDDEN_PROTOTYPE_KEYS.has(col.id) ||
      typeof col.label !== "string"
    ) {
      return false;
    }
    if (col.align !== undefined && typeof col.align !== "string") {
      return false;
    }
    if (col.width !== undefined && !isFiniteNumber(col.width)) {
      return false;
    }
  }

  for (const row of value.rows) {
    if (!isPlainRecord(row)) {
      return false;
    }
    for (const rowKey of Object.keys(row)) {
      if (!ALLOWED_TABLE_ROW_KEYS.has(rowKey)) {
        return false;
      }
    }
    if (typeof row.id !== "string" || !isPlainRecord(row.cells)) {
      return false;
    }
    for (const [cellKey, cellVal] of Object.entries(row.cells)) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(cellKey) || typeof cellVal !== "string") {
        return false;
      }
    }
  }

  return true;
}

/**
 * Recursively detects any plaintext secret fields in an object or JSON string field
 * (such as `config_json`). Explicitly permits `encryptedSecret` / `encrypted_secret`.
 *
 * When `options.allowTableCellKeys` is explicitly set to `true` (ONLY for `chat_messages`'s
 * `ops_json` / `applied_summary_json`), safely exempts declared `table.rows[*].cells` column-ID
 * keys inside strictly validated primitive `TableData` structures while failing closed on depth
 * limits, non-primitive/malformed table shapes, undeclared secret keys, and real plaintext API keys.
 */
export function containsPlaintextSecretField(
  value: unknown,
  maxDepthOrOptions: number | ContainsPlaintextSecretFieldOptions = 8,
): boolean {
  const maxDepth =
    typeof maxDepthOrOptions === "number" ? maxDepthOrOptions : (maxDepthOrOptions.maxDepth ?? 8);
  const allowTableCellKeys =
    typeof maxDepthOrOptions === "number" ? false : (maxDepthOrOptions.allowTableCellKeys ?? false);

  const seen = new Set<unknown>();

  const inspectTableData = (table: unknown, tableDepth: number): boolean => {
    // Fail-closed at entry on depth overflow.
    if (tableDepth > maxDepth) {
      return true;
    }
    // If ANY column, row, or cell violates strict primitive TableData shape, bail out and run
    // full recursive `inspect` with ZERO table exemptions.
    if (!isStrictPrimitiveTableData(table)) {
      return inspect(table, tableDepth, false);
    }
    // Enforce the same maxDepth ceiling across table's internal levels (`columns`/`rows` at +1,
    // column/row objects at +2, `row.cells` at +3).
    if (
      tableDepth + 1 > maxDepth ||
      (table.columns.length > 0 && tableDepth + 2 > maxDepth) ||
      (table.rows.length > 0 && tableDepth + 3 > maxDepth)
    ) {
      return true;
    }
    if (seen.has(table)) {
      return false;
    }
    seen.add(table);

    if (typeof table.caption === "string" && PLAINTEXT_SECRET_VALUE_PATTERN.test(table.caption)) {
      return true;
    }

    const declaredColumnIds = new Set<string>();
    for (const col of table.columns) {
      if (
        PLAINTEXT_SECRET_VALUE_PATTERN.test(col.id) ||
        PLAINTEXT_SECRET_VALUE_PATTERN.test(col.label) ||
        (typeof col.align === "string" && PLAINTEXT_SECRET_VALUE_PATTERN.test(col.align))
      ) {
        return true;
      }
      declaredColumnIds.add(col.id);
    }

    for (const row of table.rows) {
      if (PLAINTEXT_SECRET_VALUE_PATTERN.test(row.id)) {
        return true;
      }
      for (const [cellKey, cellVal] of Object.entries(row.cells)) {
        // Only exempt keys that correspond to declared columns; orphan/extra keys are still checked.
        if (!declaredColumnIds.has(cellKey) && isForbiddenSecretKey(cellKey)) {
          return true;
        }
        if (PLAINTEXT_SECRET_VALUE_PATTERN.test(cellVal)) {
          return true;
        }
      }
    }

    return false;
  };

  const inspectEncryptedProviderVault = (vault: unknown, vaultDepth: number): boolean => {
    if (vault === undefined) {
      return false;
    }
    // Fail-closed: `encryptedProviderVault` MUST be a plain object mapping provider keys to strict
    // `EncryptedSecretEnvelope` objects — reject strings, arrays, null, or depth overflow.
    if (vaultDepth > maxDepth || !isPlainRecord(vault)) {
      return true;
    }
    if (seen.has(vault)) {
      return false;
    }
    seen.add(vault);

    const entries = Object.entries(vault);
    if (entries.length > 0 && vaultDepth + 2 > maxDepth) {
      return true;
    }
    for (const [providerKey, envelope] of entries) {
      if (
        !isNonEmptyString(providerKey) ||
        FORBIDDEN_PROTOTYPE_KEYS.has(providerKey) ||
        isForbiddenSecretKey(providerKey)
      ) {
        return true;
      }
      if (!isStrictEncryptedSecretEnvelopeShape(envelope)) {
        return true;
      }
    }
    return false;
  };

  const inspect = (current: unknown, depth: number, canUseTableExemption: boolean): boolean => {
    if (current === null || current === undefined) {
      return false;
    }
    if (typeof current !== "object") {
      return false;
    }
    // Fail-closed: reject overly deeply nested unauditable payloads.
    if (depth > maxDepth) {
      return true;
    }
    if (seen.has(current)) {
      return false;
    }
    seen.add(current);

    if (Array.isArray(current)) {
      for (const item of current) {
        if (inspect(item, depth + 1, canUseTableExemption)) {
          return true;
        }
      }
      return false;
    }

    for (const [key, fieldValue] of Object.entries(current as Record<string, unknown>)) {
      if (isForbiddenSecretKey(key)) {
        return true;
      }
      if (normalizeKeyName(key) === "encryptedprovidervault") {
        if (inspectEncryptedProviderVault(fieldValue, depth + 1)) {
          return true;
        }
        continue;
      }
      if (key === "table" && canUseTableExemption) {
        if (inspectTableData(fieldValue, depth + 1)) {
          return true;
        }
        continue;
      }
      if (
        (key === "config_json" ||
          key === "settings_json" ||
          key === "ops_json" ||
          key === "referenced_node_ids_json" ||
          key === "applied_summary_json") &&
        typeof fieldValue === "string"
      ) {
        // Fail-closed: oversized serialized JSON fields cannot be safely audited.
        if (fieldValue.length > MAX_AUDITABLE_JSON_STRING_CHARS) {
          return true;
        }
        // NEVER allow table cell-key exemptions inside config_json, settings_json, or referenced_node_ids_json.
        const nestedCanUseTableExemption =
          canUseTableExemption && (key === "ops_json" || key === "applied_summary_json");
        try {
          const parsed: unknown = JSON.parse(fieldValue);
          if (inspect(parsed, depth + 1, nestedCanUseTableExemption)) {
            return true;
          }
        } catch {
          // Malformed JSON is caught separately by schema validation.
        }
      }
      if (inspect(fieldValue, depth + 1, canUseTableExemption)) {
        return true;
      }
    }
    return false;
  };

  return inspect(value, 0, allowTableCellKeys);
}

export function isAdapterKind(value: unknown): value is AdapterKind {
  return typeof value === "string" && VALID_ADAPTER_KINDS.has(value);
}

export function isLocalCliBinary(value: unknown): value is LocalCliBinary {
  return typeof value === "string" && VALID_LOCAL_CLI_BINARIES.has(value);
}

export function isProviderSyncScope(value: unknown): value is ProviderSyncScope {
  return typeof value === "string" && VALID_SYNC_SCOPES.has(value);
}

export function isStreamErrorCode(value: unknown): value is StreamErrorCode {
  return typeof value === "string" && VALID_STREAM_ERROR_CODES.has(value);
}

export function isToolCallRequest(value: unknown): value is ToolCallRequest {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.name) &&
    typeof value.argumentsJson === "string" &&
    (value.arguments === undefined || isPlainRecord(value.arguments)) &&
    (value.thoughtSignature === undefined || typeof value.thoughtSignature === "string")
  );
}

export function isContextMessage(value: unknown): value is ContextMessage {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (
    typeof value.role !== "string" ||
    !VALID_MESSAGE_ROLES.has(value.role) ||
    typeof value.content !== "string"
  ) {
    return false;
  }
  if (value.role === "tool" && !isNonEmptyString(value.toolCallId)) {
    return false;
  }
  if (
    value.toolCalls !== undefined &&
    (!Array.isArray(value.toolCalls) || !value.toolCalls.every((call) => isToolCallRequest(call)))
  ) {
    return false;
  }
  if (value.toolCallId !== undefined && !isNonEmptyString(value.toolCallId)) {
    return false;
  }
  if (value.toolName !== undefined && !isNonEmptyString(value.toolName)) {
    return false;
  }
  if (value.isError !== undefined && typeof value.isError !== "boolean") {
    return false;
  }
  return true;
}

function isNonNegativeInteger(value: unknown): value is number {
  return isFiniteNumber(value) && Number.isInteger(value) && value >= 0;
}

export function isStreamChunk(value: unknown): value is StreamChunk {
  if (!isPlainRecord(value) || typeof value.type !== "string") {
    return false;
  }
  switch (value.type) {
    case "start":
      return typeof value.model === "string" && isFiniteNumber(value.startedAt);
    case "delta":
    case "thinking":
      return typeof value.text === "string";
    case "tool_call_start":
      return (
        isNonEmptyString(value.id) &&
        isNonEmptyString(value.name) &&
        isNonNegativeInteger(value.index)
      );
    case "tool_call_delta":
      return (
        typeof value.id === "string" &&
        isNonNegativeInteger(value.index) &&
        typeof value.argumentsDelta === "string"
      );
    case "tool_call_done":
      return isToolCallRequest(value.call) && isNonNegativeInteger(value.index);
    case "usage":
      return (
        (value.inputTokens === undefined ||
          (isFiniteNumber(value.inputTokens) && value.inputTokens >= 0)) &&
        (value.outputTokens === undefined ||
          (isFiniteNumber(value.outputTokens) && value.outputTokens >= 0)) &&
        (value.cacheReadInputTokens === undefined ||
          (isFiniteNumber(value.cacheReadInputTokens) && value.cacheReadInputTokens >= 0)) &&
        (value.cacheCreationInputTokens === undefined ||
          (isFiniteNumber(value.cacheCreationInputTokens) && value.cacheCreationInputTokens >= 0))
      );
    case "done":
      return (
        value.finishReason === "stop" ||
        value.finishReason === "length" ||
        value.finishReason === "aborted" ||
        value.finishReason === "tool_calls"
      );
    case "error":
      return (
        isStreamErrorCode(value.code) &&
        typeof value.message === "string" &&
        typeof value.retryable === "boolean"
      );
    default:
      return false;
  }
}

const STRICT_BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const ALLOWED_ENCRYPTED_ENVELOPE_KEYS: ReadonlySet<string> = new Set(["v", "salt", "iv", "ct"]);

function isValidBase64String(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length % 4 === 0 &&
    STRICT_BASE64_PATTERN.test(value)
  );
}

function isStrictEncryptedSecretEnvelopeShape(value: unknown): value is EncryptedSecretEnvelope {
  if (!isPlainRecord(value)) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (
      FORBIDDEN_PROTOTYPE_KEYS.has(key) ||
      !ALLOWED_ENCRYPTED_ENVELOPE_KEYS.has(key) ||
      isForbiddenSecretKey(key)
    ) {
      return false;
    }
  }
  return (
    (value.v === 1 || value.v === 2) &&
    isValidBase64String(value.salt) &&
    isValidBase64String(value.iv) &&
    isValidBase64String(value.ct)
  );
}

export function isEncryptedSecretEnvelope(value: unknown): value is EncryptedSecretEnvelope {
  if (!isStrictEncryptedSecretEnvelopeShape(value)) {
    return false;
  }
  return !containsPlaintextSecretField(value);
}

export function isEncryptedSecretJson(value: unknown): value is string {
  if (!isNonEmptyString(value)) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return isEncryptedSecretEnvelope(parsed);
  } catch {
    return false;
  }
}

export function isProviderProfile(value: unknown): value is ProviderProfile {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (containsPlaintextSecretField(value)) {
    return false;
  }
  const secretValid =
    value.encryptedSecret === null || isEncryptedSecretJson(value.encryptedSecret);
  if (!secretValid) {
    return false;
  }
  if (!isPlainRecord(value.config)) {
    return false;
  }
  if (
    value.adapterKind === "local_cli" &&
    value.config.cliBinary !== undefined &&
    !isLocalCliBinary(value.config.cliBinary)
  ) {
    return false;
  }
  return (
    isNonEmptyString(value.id) &&
    isNonEmptyString(value.name) &&
    isAdapterKind(value.adapterKind) &&
    typeof value.baseUrl === "string" &&
    typeof value.defaultModel === "string" &&
    isProviderSyncScope(value.syncScope) &&
    isFiniteNumber(value.createdAt) &&
    isFiniteNumber(value.updatedAt) &&
    (value.deletedAt === null || isFiniteNumber(value.deletedAt))
  );
}

/**
 * Strict cloud-sync guard for `ProviderProfile`:
 * - Rejects any plaintext secret fields anywhere in the profile or its config.
 * - Rejects `adapterKind === "local_cli"` and `syncScope === "local_only"`.
 * - Requires `encryptedSecret` to be `null` or a valid encrypted JSON envelope `{ v: 1, salt, iv, ct }`.
 */
export function isCloudSafeProviderProfile(value: unknown): value is ProviderProfile {
  if (!isProviderProfile(value)) {
    return false;
  }
  if (value.adapterKind === "local_cli") {
    return false;
  }
  return value.syncScope === "cloud";
}
