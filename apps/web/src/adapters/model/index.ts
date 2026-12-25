import type { AdapterKind, ModelAdapter } from "@adhd-brainstorm/shared";
import { AnthropicAdapter } from "./anthropicAdapter.js";
import { GeminiAdapter } from "./geminiAdapter.js";
import { OpenAICompatAdapter } from "./openaiCompatAdapter.js";
import { OpenRouterOAuthAdapter } from "./openRouterOAuth.js";

export {
  ANTHROPIC_API_VERSION,
  AnthropicAdapter,
  DEFAULT_ANTHROPIC_BASE_URL,
} from "./anthropicAdapter.js";
export {
  DEFAULT_WORKER_PROXY_PATH,
  DIRECT_CORS_FAILED_ERROR_MESSAGE,
  executeNativeStreamHttpAsResponse,
  executeStreamingFetch,
  isLoopbackHostname,
  isRemoteHttpsProxyEligible,
  LOCAL_MODEL_UNREACHABLE_ERROR_MESSAGE,
  mapHttpStatusToStreamError,
  mapThrownErrorToStreamError,
  NATIVE_PROXY_UNCONNECTED_ERROR_MESSAGE,
  normalizeBaseUrl,
  PROXY_AUTH_REQUIRED_ERROR_MESSAGE,
  PROXY_UNREACHABLE_ERROR_MESSAGE,
  type ProxyStreamEnvelope,
  readSafeErrorBody,
  resolveProxyUrl,
  type StreamingFetchResult,
  sanitizeErrorMessage,
  shouldDefaultUseProxyForUrl,
} from "./common.js";
export { DEFAULT_GEMINI_BASE_URL, GeminiAdapter } from "./geminiAdapter.js";
export { DEFAULT_OPENAI_BASE_URL, OpenAICompatAdapter } from "./openaiCompatAdapter.js";
export {
  type BeginOpenRouterOAuthOptions,
  type BeginOpenRouterOAuthResult,
  beginOpenRouterOAuth,
  derivePkceCodeChallengeS256,
  generateOAuthState,
  generatePkceCodeVerifier,
  type HandleOpenRouterCallbackOptions,
  type HandleOpenRouterCallbackResult,
  handleOpenRouterOAuthCallback,
  OPENROUTER_API_BASE_URL,
  OPENROUTER_AUTH_URL,
  OPENROUTER_KEY_EXCHANGE_URL,
  OPENROUTER_PKCE_STORAGE_KEY,
  OPENROUTER_PKCE_TTL_MS,
  OPENROUTER_PKCE_VERIFIER_LENGTH,
  OpenRouterOAuthAdapter,
  OpenRouterOAuthError,
  type OpenRouterOAuthErrorCode,
  type PkceSessionStorage,
} from "./openRouterOAuth.js";
export {
  type ParseSseOptions,
  parseSseStream,
  SSE_DONE_SENTINEL,
  type SseEvent,
} from "./sseParser.js";
export {
  buildModelProbeRequest,
  extractTargetHostname,
  MODEL_TEST_TIMEOUT_MS,
  type ModelConnectionPath,
  type ModelConnectionTestResult,
  type ModelTestAdapterKind,
  maskApiKeyInText,
  sanitizeDisplayUrl,
  type TestModelConnectionInput,
  testModelConnection,
} from "./testConnection.js";

/**
 * Creates the default registry of web-compatible streaming `ModelAdapter` instances.
 */
export function createDefaultWebModelAdapters(): Map<AdapterKind, ModelAdapter> {
  const map = new Map<AdapterKind, ModelAdapter>();
  const openai = new OpenAICompatAdapter();
  const anthropic = new AnthropicAdapter();
  const gemini = new GeminiAdapter();
  const openrouter = new OpenRouterOAuthAdapter();

  map.set(openai.kind, openai);
  map.set(anthropic.kind, anthropic);
  map.set(gemini.kind, gemini);
  map.set(openrouter.kind, openrouter);
  return map;
}
