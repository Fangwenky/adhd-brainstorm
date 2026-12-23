import {
  type AdapterKind,
  type AdapterRuntimeContext,
  isForbiddenSecretKey,
  type ModelAdapter,
  type StreamChunk,
  type StreamRequest,
} from "@adhd-brainstorm/shared";
import {
  asNonNegativeInt,
  asPositiveInt,
  executeStreamingFetch,
  mapThrownErrorToStreamError,
  normalizeBaseUrl,
  type StreamingFetchResult,
  sanitizeErrorMessage,
} from "./common.js";
import { parseSseStream } from "./sseParser.js";

export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const OPENAI_MAX_TOKENS_ERROR_PATTERN =
  /\bmax[_\s-]?tokens\b|\bmax[_\s-]?completion[_\s-]?tokens\b|\bcontext[_\s-]?length\b|\bmaximum\s+context\b/i;

function isOpenAiMaxTokensHttp400Error(
  fetched: Extract<StreamingFetchResult, { ok: false }>,
): boolean {
  return (
    fetched.httpStatus === 400 && OPENAI_MAX_TOKENS_ERROR_PATTERN.test(fetched.errorChunk.message)
  );
}

function buildChatCompletionsUrl(baseUrl: string | undefined, fallback: string): string {
  const normalized = normalizeBaseUrl(baseUrl, fallback);
  if (normalized.endsWith("/chat/completions")) {
    return normalized;
  }
  return `${normalized}/chat/completions`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Native OpenAI-compatible SSE streaming adapter supporting OpenAI, DeepSeek, OpenRouter,
 * SiliconFlow, Ollama (`/v1`), vLLM, and any custom OpenAI-compatible Base URL.
 */
export class OpenAICompatAdapter implements ModelAdapter {
  readonly kind: AdapterKind;
  readonly requiresDesktop = false;
  readonly #defaultBaseUrl: string;

  constructor(options: { kind?: AdapterKind; defaultBaseUrl?: string } = {}) {
    this.kind = options.kind ?? "openai_compat";
    this.#defaultBaseUrl = options.defaultBaseUrl ?? DEFAULT_OPENAI_BASE_URL;
  }

  async *stream(req: StreamRequest, runtime: AdapterRuntimeContext): AsyncIterable<StreamChunk> {
    const secret = runtime.resolveSecret ? await runtime.resolveSecret(runtime.profile.id) : null;
    const secrets = [secret, runtime.authToken];
    const model = req.model || runtime.profile.defaultModel;
    const targetUrl = buildChatCompletionsUrl(runtime.profile.baseUrl, this.#defaultBaseUrl);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };

    if (secret && secret.trim().length > 0) {
      headers.Authorization = `Bearer ${secret.trim()}`;
    }

    const extraHeaders = runtime.profile.config.extraHeaders;
    if (isPlainRecord(extraHeaders)) {
      for (const [key, val] of Object.entries(extraHeaders)) {
        if (typeof val === "string" && !isForbiddenSecretKey(key)) {
          headers[key] = val;
        }
      }
    }

    const body: Record<string, unknown> = {
      model,
      messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
      stream: true,
    };
    if (runtime.profile.config.includeUsage !== false) {
      body.stream_options = { include_usage: true };
    }
    if (req.temperature !== undefined) {
      body.temperature = req.temperature;
    }
    const validMaxTokens = asPositiveInt(req.maxTokens);
    if (validMaxTokens !== undefined) {
      body.max_tokens = validMaxTokens;
    }

    let fetched = await executeStreamingFetch({
      targetUrl,
      headers,
      body,
      runtime,
      signal: req.signal,
      secretsToRedact: secrets,
    });

    // Symmetric single-retry HTTP 400 fallback when `max_tokens` was explicitly sent and the
    // upstream gateway rejects it (e.g. GPT-5/o3 requiring `max_completion_tokens` or smaller
    // context limits): retry AT MOST ONCE omitting `max_tokens`.
    if (
      validMaxTokens !== undefined &&
      !fetched.ok &&
      !req.signal.aborted &&
      isOpenAiMaxTokensHttp400Error(fetched)
    ) {
      const retryBody: Record<string, unknown> = { ...body };
      delete retryBody.max_tokens;
      const retryRuntime: AdapterRuntimeContext =
        fetched.usedProxy &&
        runtime.profile.config.useProxy !== true &&
        typeof runtime.fallbackProxyUrl === "string" &&
        runtime.fallbackProxyUrl.trim().length > 0
          ? {
              ...runtime,
              profile: {
                ...runtime.profile,
                config: { ...runtime.profile.config, useProxy: true },
              },
              proxyUrl: runtime.fallbackProxyUrl.trim(),
            }
          : runtime;
      fetched = await executeStreamingFetch({
        targetUrl,
        headers,
        body: retryBody,
        runtime: retryRuntime,
        signal: req.signal,
        secretsToRedact: secrets,
      });
    }

    if (!fetched.ok) {
      yield fetched.errorChunk;
      return;
    }

    yield { type: "start", model, startedAt: Date.now() };

    let finishReason: "stop" | "length" | "aborted" = "stop";
    let sawUsage = false;

    try {
      for await (const event of parseSseStream(
        fetched.response.body as ReadableStream<Uint8Array>,
        {
          signal: req.signal,
        },
      )) {
        const trimmed = event.data.trim();
        if (trimmed.length === 0) {
          continue;
        }

        let payload: unknown;
        try {
          payload = JSON.parse(trimmed);
        } catch {
          continue;
        }

        if (!isPlainRecord(payload)) {
          continue;
        }

        if (payload.error !== undefined) {
          const errObj = isPlainRecord(payload.error) ? payload.error : null;
          const rawMsg =
            (errObj && typeof errObj.message === "string" ? errObj.message : null) ??
            (typeof payload.error === "string" ? payload.error : "Upstream streaming error");
          yield {
            type: "error",
            code: "PROVIDER_ERROR",
            message: sanitizeErrorMessage(rawMsg, secrets),
            retryable: false,
          };
          return;
        }

        if (Array.isArray(payload.choices) && payload.choices.length > 0) {
          const choice = payload.choices[0];
          if (isPlainRecord(choice)) {
            const delta = isPlainRecord(choice.delta) ? choice.delta : null;
            if (delta) {
              const reasoning =
                typeof delta.reasoning_content === "string"
                  ? delta.reasoning_content
                  : typeof delta.reasoning === "string"
                    ? delta.reasoning
                    : null;
              if (reasoning && reasoning.length > 0) {
                yield { type: "thinking", text: reasoning };
              }
              if (typeof delta.content === "string" && delta.content.length > 0) {
                yield { type: "delta", text: delta.content };
              }
            }
            if (choice.finish_reason === "length") {
              finishReason = "length";
            } else if (choice.finish_reason === "stop") {
              finishReason = "stop";
            }
          }
        }

        if (isPlainRecord(payload.usage)) {
          const inputTokens =
            asNonNegativeInt(payload.usage.prompt_tokens) ??
            asNonNegativeInt(payload.usage.input_tokens);
          const outputTokens =
            asNonNegativeInt(payload.usage.completion_tokens) ??
            asNonNegativeInt(payload.usage.output_tokens);
          const promptDetails = isPlainRecord(payload.usage.prompt_tokens_details)
            ? payload.usage.prompt_tokens_details
            : null;
          const primaryCachedTokens = asNonNegativeInt(promptDetails?.cached_tokens);
          const fallbackCachedTokens = asNonNegativeInt(payload.usage.prompt_cache_hit_tokens);
          const cacheReadInputTokens =
            primaryCachedTokens !== undefined && primaryCachedTokens > 0
              ? primaryCachedTokens
              : (fallbackCachedTokens ?? primaryCachedTokens);
          const cacheCreationInputTokens = asNonNegativeInt(
            payload.usage.cache_creation_input_tokens,
          );
          if (
            inputTokens !== undefined ||
            outputTokens !== undefined ||
            cacheReadInputTokens !== undefined ||
            cacheCreationInputTokens !== undefined
          ) {
            sawUsage = true;
            yield {
              type: "usage",
              ...(inputTokens !== undefined ? { inputTokens } : {}),
              ...(outputTokens !== undefined ? { outputTokens } : {}),
              ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
              ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
            };
          }
        }
      }
    } catch (err) {
      yield mapThrownErrorToStreamError(err, req.signal, secrets);
      return;
    }

    if (req.signal.aborted) {
      yield {
        type: "error",
        code: "ABORTED",
        message: "Stream aborted.",
        retryable: false,
      };
      return;
    }

    void sawUsage;
    yield { type: "done", finishReason };
  }
}
