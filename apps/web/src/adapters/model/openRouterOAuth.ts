import type {
  AdapterRuntimeContext,
  ModelAdapter,
  StreamChunk,
  StreamRequest,
} from "@adhd-brainstorm/shared";
import type { StorageAdapter } from "../storage.js";
import { OpenAICompatAdapter } from "./openaiCompatAdapter.js";

export const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";
export const OPENROUTER_KEY_EXCHANGE_URL = "https://openrouter.ai/api/v1/auth/keys";
export const OPENROUTER_API_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_PKCE_VERIFIER_LENGTH = 64;
export const OPENROUTER_PKCE_STORAGE_KEY = "adhd_brainstorm_openrouter_pkce_v1";
export const OPENROUTER_PKCE_TTL_MS = 10 * 60 * 1000;

export type OpenRouterOAuthErrorCode =
  | "CRYPTO_UNAVAILABLE"
  | "STORAGE_UNAVAILABLE"
  | "INVALID_CALLBACK_URL"
  | "INVALID_STATE"
  | "MISSING_CODE"
  | "EXCHANGE_FAILED"
  | "INVALID_EXCHANGE_RESPONSE";

export class OpenRouterOAuthError extends Error {
  readonly code: OpenRouterOAuthErrorCode;

  constructor(code: OpenRouterOAuthErrorCode, message: string) {
    super(message);
    this.name = "OpenRouterOAuthError";
    this.code = code;
  }
}

export interface PkceSessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface StoredPkceSession {
  readonly state: string;
  readonly codeVerifier: string;
  readonly profileId: string;
  readonly callbackUrl: string;
  readonly createdAt: number;
}

export interface BeginOpenRouterOAuthOptions {
  readonly callbackUrl: string;
  readonly profileId: string;
  readonly baseOrigin?: string;
  readonly sessionStorage?: PkceSessionStorage;
  readonly now?: () => number;
}

export interface BeginOpenRouterOAuthResult {
  readonly authUrl: string;
  readonly state: string;
  readonly codeChallenge: string;
}

export interface HandleOpenRouterCallbackOptions {
  readonly callbackUrlOrParams: string | URL | URLSearchParams;
  readonly storage: StorageAdapter;
  readonly sessionStorage?: PkceSessionStorage;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => number;
  readonly maxAgeMs?: number;
}

export interface HandleOpenRouterCallbackResult {
  readonly profileId: string;
  readonly apiKeyStored: true;
}

const textEncoder = new TextEncoder();

function requireWebCrypto(): Crypto {
  const webCrypto = globalThis.crypto;
  if (!webCrypto?.subtle || typeof webCrypto.getRandomValues !== "function") {
    throw new OpenRouterOAuthError("CRYPTO_UNAVAILABLE", "Web Crypto API is unavailable.");
  }
  return webCrypto;
}

function resolveSessionStorage(override?: PkceSessionStorage): PkceSessionStorage {
  if (override) {
    return override;
  }
  if (typeof globalThis.sessionStorage !== "undefined") {
    return globalThis.sessionStorage;
  }
  throw new OpenRouterOAuthError(
    "STORAGE_UNAVAILABLE",
    "sessionStorage is unavailable; provide a PkceSessionStorage implementation.",
  );
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * Generates a cryptographically random 64-character URL-safe PKCE `code_verifier`.
 * 48 random bytes base64url-encoded without padding yields exactly 64 URL-safe characters.
 */
export function generatePkceCodeVerifier(): string {
  const webCrypto = requireWebCrypto();
  const bytes = new Uint8Array(new ArrayBuffer(48));
  webCrypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

/**
 * Computes RFC 7636 `S256` `code_challenge = BASE64URL(SHA256(ASCII(code_verifier)))`.
 */
export async function derivePkceCodeChallengeS256(codeVerifier: string): Promise<string> {
  const webCrypto = requireWebCrypto();
  const encoded = textEncoder.encode(codeVerifier);
  const buffer = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(buffer).set(encoded);
  const digest = await webCrypto.subtle.digest("SHA-256", buffer);
  return encodeBase64Url(new Uint8Array(digest));
}

export function generateOAuthState(): string {
  const webCrypto = requireWebCrypto();
  const bytes = new Uint8Array(new ArrayBuffer(32));
  webCrypto.getRandomValues(bytes);
  return encodeBase64Url(bytes);
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "::1" ||
    normalized === "[::1]"
  );
}

function assertAllowedCallbackProtocol(parsed: URL): void {
  if (parsed.protocol === "https:") {
    return;
  }
  if (parsed.protocol === "http:" && isLoopbackHostname(parsed.hostname)) {
    return;
  }
  throw new OpenRouterOAuthError(
    "INVALID_CALLBACK_URL",
    "callbackUrl must use https:// (http:// is allowed only for localhost, 127.0.0.1, or [::1]).",
  );
}

function resolveDefaultOrigin(override?: string): string | undefined {
  if (typeof override === "string" && override.trim().length > 0) {
    return override.trim();
  }
  if (
    typeof globalThis.location !== "undefined" &&
    typeof globalThis.location.origin === "string" &&
    globalThis.location.origin !== "null" &&
    globalThis.location.origin.trim().length > 0
  ) {
    return globalThis.location.origin;
  }
  return undefined;
}

function resolveAndValidateCallbackUrl(rawCallbackUrl: string, baseOrigin?: string): URL {
  const trimmed = typeof rawCallbackUrl === "string" ? rawCallbackUrl.trim() : "";
  if (trimmed.length === 0) {
    throw new OpenRouterOAuthError("INVALID_CALLBACK_URL", "callbackUrl must be a non-empty URL.");
  }
  if (trimmed.startsWith("/\\")) {
    throw new OpenRouterOAuthError(
      "INVALID_CALLBACK_URL",
      "callbackUrl must not use backslash protocol-relative paths.",
    );
  }

  let parsedCallback: URL;
  const isRelativePath = trimmed.startsWith("/") && !trimmed.startsWith("//");
  try {
    if (isRelativePath) {
      const origin = resolveDefaultOrigin(baseOrigin);
      if (!origin) {
        throw new OpenRouterOAuthError(
          "INVALID_CALLBACK_URL",
          "Relative callbackUrl requires a valid origin/base URL.",
        );
      }
      const parsedOrigin = new URL(origin);
      parsedCallback = new URL(trimmed, parsedOrigin);
      if (parsedCallback.origin !== parsedOrigin.origin) {
        throw new OpenRouterOAuthError(
          "INVALID_CALLBACK_URL",
          "Relative callbackUrl must resolve to the same origin.",
        );
      }
    } else {
      parsedCallback = new URL(trimmed);
    }
  } catch (err) {
    if (err instanceof OpenRouterOAuthError) {
      throw err;
    }
    throw new OpenRouterOAuthError("INVALID_CALLBACK_URL", "callbackUrl must be a valid URL.");
  }

  assertAllowedCallbackProtocol(parsedCallback);
  return parsedCallback;
}

/**
 * Starts the official OpenRouter PKCE (`S256`) OAuth flow.
 * Persists ephemeral `code_verifier` and CSRF `state` in `sessionStorage` and returns the
 * authorization URL targeting `https://openrouter.ai/auth`.
 */
export async function beginOpenRouterOAuth(
  options: BeginOpenRouterOAuthOptions,
): Promise<BeginOpenRouterOAuthResult> {
  if (!options.profileId || options.profileId.trim().length === 0) {
    throw new OpenRouterOAuthError("INVALID_CALLBACK_URL", "profileId must be non-empty.");
  }

  const parsedCallback = resolveAndValidateCallbackUrl(options.callbackUrl, options.baseOrigin);

  const sessionStorage = resolveSessionStorage(options.sessionStorage);
  const codeVerifier = generatePkceCodeVerifier();
  const codeChallenge = await derivePkceCodeChallengeS256(codeVerifier);
  const state = generateOAuthState();

  parsedCallback.searchParams.set("state", state);

  const session: StoredPkceSession = {
    state,
    codeVerifier,
    profileId: options.profileId,
    callbackUrl: parsedCallback.toString(),
    createdAt: (options.now ?? (() => Date.now()))(),
  };
  sessionStorage.setItem(OPENROUTER_PKCE_STORAGE_KEY, JSON.stringify(session));

  const authUrl = new URL(OPENROUTER_AUTH_URL);
  authUrl.searchParams.set("callback_url", parsedCallback.toString());
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");

  return {
    authUrl: authUrl.toString(),
    state,
    codeChallenge,
  };
}

function extractCallbackParams(input: string | URL | URLSearchParams): URLSearchParams {
  if (input instanceof URLSearchParams) {
    return input;
  }
  if (input instanceof URL) {
    assertAllowedCallbackProtocol(input);
    return input.searchParams;
  }
  if (typeof input !== "string") {
    throw new OpenRouterOAuthError("INVALID_CALLBACK_URL", "callbackUrlOrParams must be valid.");
  }
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return new URLSearchParams();
  }
  if (trimmed.startsWith("?")) {
    return new URLSearchParams(trimmed.slice(1));
  }
  if (trimmed.startsWith("/\\")) {
    throw new OpenRouterOAuthError(
      "INVALID_CALLBACK_URL",
      "callbackUrl must not use backslash protocol-relative paths.",
    );
  }
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
    try {
      const parsed = new URL(trimmed, "https://localhost");
      if (parsed.origin !== "https://localhost") {
        throw new OpenRouterOAuthError(
          "INVALID_CALLBACK_URL",
          "Relative callbackUrl must resolve to the same origin.",
        );
      }
      return parsed.searchParams;
    } catch (err) {
      if (err instanceof OpenRouterOAuthError) {
        throw err;
      }
      throw new OpenRouterOAuthError(
        "INVALID_CALLBACK_URL",
        "Relative callbackUrl could not be parsed.",
      );
    }
  }
  if (
    trimmed.startsWith("//") ||
    trimmed.includes("://") ||
    /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new OpenRouterOAuthError("INVALID_CALLBACK_URL", "callbackUrl must be a valid URL.");
    }
    assertAllowedCallbackProtocol(parsed);
    return parsed.searchParams;
  }
  if (!trimmed.includes("=")) {
    throw new OpenRouterOAuthError(
      "INVALID_CALLBACK_URL",
      "callbackUrlOrParams must be a valid callback URL or query string.",
    );
  }
  return new URLSearchParams(trimmed);
}

function readStoredPkceSession(sessionStorage: PkceSessionStorage): StoredPkceSession | null {
  const raw = sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY);
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const rec = parsed as Record<string, unknown>;
    if (
      typeof rec.state !== "string" ||
      typeof rec.codeVerifier !== "string" ||
      typeof rec.profileId !== "string" ||
      typeof rec.callbackUrl !== "string" ||
      typeof rec.createdAt !== "number"
    ) {
      return null;
    }
    return {
      state: rec.state,
      codeVerifier: rec.codeVerifier,
      profileId: rec.profileId,
      callbackUrl: rec.callbackUrl,
      createdAt: rec.createdAt,
    };
  } catch {
    return null;
  }
}

/**
 * Completes the official OpenRouter PKCE (`S256`) OAuth callback:
 * 1. Strictly validates CSRF `state` against ephemeral session state (rejects missing/mismatched).
 * 2. Exchanges `code` + `code_verifier` at `POST https://openrouter.ai/api/v1/auth/keys`.
 * 3. Persists the returned scoped API key exclusively into `storage.setLocalSecret(...)` (never cloud).
 * 4. Clears ephemeral PKCE session state.
 */
export async function handleOpenRouterOAuthCallback(
  options: HandleOpenRouterCallbackOptions,
): Promise<HandleOpenRouterCallbackResult> {
  const sessionStorage = resolveSessionStorage(options.sessionStorage);
  // Consume ephemeral PKCE state immediately upon reading so EVERY failure/validation path
  // (INVALID_CALLBACK_URL, INVALID_STATE, expired TTL, MISSING_CODE) prevents replay attacks.
  const session = readStoredPkceSession(sessionStorage);
  sessionStorage.removeItem(OPENROUTER_PKCE_STORAGE_KEY);

  const params = extractCallbackParams(options.callbackUrlOrParams);
  const callbackState = params.get("state");
  const code = params.get("code");

  const nowMs = (options.now ?? (() => Date.now()))();
  const maxAgeMs = options.maxAgeMs ?? OPENROUTER_PKCE_TTL_MS;
  if (!session || !Number.isFinite(session.createdAt) || nowMs - session.createdAt > maxAgeMs) {
    throw new OpenRouterOAuthError(
      "INVALID_STATE",
      "OAuth callback PKCE session is missing or has expired.",
    );
  }

  if (
    !callbackState ||
    callbackState.length === 0 ||
    !timingSafeStringEqual(callbackState, session.state)
  ) {
    throw new OpenRouterOAuthError(
      "INVALID_STATE",
      "OAuth callback state is missing or does not match the active PKCE session.",
    );
  }

  if (!code || code.trim().length === 0) {
    throw new OpenRouterOAuthError("MISSING_CODE", "OAuth callback did not include a code.");
  }

  const fetchImpl =
    options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));

  let response: Response;
  try {
    response = await fetchImpl(OPENROUTER_KEY_EXCHANGE_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        code: code.trim(),
        code_verifier: session.codeVerifier,
        code_challenge_method: "S256",
      }),
    });
  } catch {
    throw new OpenRouterOAuthError(
      "EXCHANGE_FAILED",
      "Network error while exchanging OpenRouter OAuth code.",
    );
  }

  if (!response.ok) {
    throw new OpenRouterOAuthError(
      "EXCHANGE_FAILED",
      `OpenRouter key exchange failed with HTTP ${response.status}.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    throw new OpenRouterOAuthError(
      "INVALID_EXCHANGE_RESPONSE",
      "OpenRouter key exchange returned invalid JSON.",
    );
  }

  const key =
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    typeof (parsed as Record<string, unknown>).key === "string"
      ? ((parsed as Record<string, unknown>).key as string).trim()
      : "";

  if (key.length === 0) {
    throw new OpenRouterOAuthError(
      "INVALID_EXCHANGE_RESPONSE",
      "OpenRouter key exchange response did not contain a valid API key.",
    );
  }

  // Store exclusively in local_secrets (never cloud synced / never enters local_outbox).
  await options.storage.setLocalSecret(
    session.profileId,
    key,
    (options.now ?? (() => Date.now()))(),
  );

  return {
    profileId: session.profileId,
    apiKeyStored: true,
  };
}

/**
 * Runtime ModelAdapter for `openrouter_oauth` profiles.
 * Reuses `OpenAICompatAdapter` targeting `https://openrouter.ai/api/v1`.
 */
export class OpenRouterOAuthAdapter implements ModelAdapter {
  readonly kind = "openrouter_oauth" as const;
  readonly requiresDesktop = false;
  readonly #delegate = new OpenAICompatAdapter({
    kind: "openrouter_oauth",
    defaultBaseUrl: OPENROUTER_API_BASE_URL,
  });

  stream(req: StreamRequest, runtime: AdapterRuntimeContext): AsyncIterable<StreamChunk> {
    return this.#delegate.stream(req, runtime);
  }
}
