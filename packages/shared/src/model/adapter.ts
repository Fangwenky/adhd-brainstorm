export type AdapterKind =
  | "openai_compat"
  | "anthropic"
  | "gemini"
  | "openrouter_oauth"
  | "local_cli";

export type LocalCliBinary = "claude" | "codex" | "agy" | "gemini";

export type ProviderSyncScope = "cloud" | "local_only";

export interface ContextMessage {
  role: "system" | "user" | "assistant";
  content: string;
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
  | "PROVIDER_ERROR";

export type StreamChunk =
  | { type: "start"; model: string; startedAt: number }
  | { type: "delta"; text: string }
  | { type: "thinking"; text: string }
  | {
      type: "usage";
      inputTokens?: number;
      outputTokens?: number;
      cacheReadInputTokens?: number;
      cacheCreationInputTokens?: number;
    }
  | { type: "done"; finishReason: "stop" | "length" | "aborted" }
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
  "PROVIDER_ERROR",
] as const;

const VALID_ADAPTER_KINDS: ReadonlySet<string> = new Set<string>(ADAPTER_KINDS);
const VALID_LOCAL_CLI_BINARIES: ReadonlySet<string> = new Set<string>(LOCAL_CLI_BINARIES);
const VALID_SYNC_SCOPES: ReadonlySet<string> = new Set<string>(PROVIDER_SYNC_SCOPES);
const VALID_STREAM_ERROR_CODES: ReadonlySet<string> = new Set<string>(STREAM_ERROR_CODES);
const VALID_MESSAGE_ROLES: ReadonlySet<string> = new Set<string>(["system", "user", "assistant"]);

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

/**
 * Recursively detects any plaintext secret fields in an object or JSON string field
 * (such as `config_json`). Explicitly permits `encryptedSecret` / `encrypted_secret`.
 */
export function containsPlaintextSecretField(value: unknown, maxDepth = 8): boolean {
  const seen = new Set<unknown>();

  const inspect = (current: unknown, depth: number): boolean => {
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
        if (inspect(item, depth + 1)) {
          return true;
        }
      }
      return false;
    }

    for (const [key, fieldValue] of Object.entries(current as Record<string, unknown>)) {
      if (isForbiddenSecretKey(key)) {
        return true;
      }
      if (
        (key === "config_json" ||
          key === "settings_json" ||
          key === "ops_json" ||
          key === "referenced_node_ids_json" ||
          key === "applied_summary_json") &&
        typeof fieldValue === "string" &&
        fieldValue.length <= 64 * 1024
      ) {
        try {
          const parsed: unknown = JSON.parse(fieldValue);
          if (inspect(parsed, depth + 1)) {
            return true;
          }
        } catch {
          // Malformed JSON is caught separately by schema validation.
        }
      }
      if (inspect(fieldValue, depth + 1)) {
        return true;
      }
    }
    return false;
  };

  return inspect(value, 0);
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

export function isContextMessage(value: unknown): value is ContextMessage {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.role === "string" &&
    VALID_MESSAGE_ROLES.has(value.role) &&
    typeof value.content === "string"
  );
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
        value.finishReason === "aborted"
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

function isValidBase64String(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length % 4 === 0 &&
    STRICT_BASE64_PATTERN.test(value)
  );
}

export function isEncryptedSecretEnvelope(value: unknown): value is EncryptedSecretEnvelope {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (containsPlaintextSecretField(value)) {
    return false;
  }
  const allowedKeys = new Set(["v", "salt", "iv", "ct"]);
  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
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
