import type {
  AdapterRuntimeContext,
  ModelAdapter,
  StreamChunk,
  StreamErrorCode,
  StreamRequest,
} from "@adhd-brainstorm/shared";
import {
  asNonNegativeInt,
  executeStreamingFetch,
  mapThrownErrorToStreamError,
  normalizeBaseUrl,
  type StreamingFetchResult,
  sanitizeErrorMessage,
} from "./common.js";
import { parseSseStream } from "./sseParser.js";

export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";
export const ANTHROPIC_API_VERSION = "2023-06-01";
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 8192;
const FALLBACK_ANTHROPIC_MAX_TOKENS = 4096;
const MAX_TOKENS_ERROR_PATTERN = /\bmax[_\s-]?tokens\b|\bmax_output_tokens\b/i;

function isMaxTokensHttp400Error(
  fetched: Extract<StreamingFetchResult, { ok: false }>,
  attemptedMaxTokens: number,
): boolean {
  return (
    fetched.httpStatus === 400 &&
    attemptedMaxTokens > FALLBACK_ANTHROPIC_MAX_TOKENS &&
    MAX_TOKENS_ERROR_PATTERN.test(fetched.errorChunk.message)
  );
}

function buildAnthropicMessagesUrl(baseUrl: string | undefined): string {
  const normalized = normalizeBaseUrl(baseUrl, DEFAULT_ANTHROPIC_BASE_URL);
  if (normalized.endsWith("/v1/messages")) {
    return normalized;
  }
  if (normalized.endsWith("/v1")) {
    return `${normalized}/messages`;
  }
  return `${normalized}/v1/messages`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapAnthropicErrorType(typeName: unknown): { code: StreamErrorCode; retryable: boolean } {
  switch (typeName) {
    case "authentication_error":
    case "permission_error":
      return { code: "AUTH_FAILED", retryable: false };
    case "rate_limit_error":
      return { code: "RATE_LIMITED", retryable: true };
    case "overloaded_error":
    case "api_error":
      return { code: "PROVIDER_ERROR", retryable: true };
    default:
      return { code: "PROVIDER_ERROR", retryable: false };
  }
}

/**
 * Native Anthropic Messages API SSE streaming adapter (`POST {baseUrl}/v1/messages`).
 */
export class AnthropicAdapter implements ModelAdapter {
  readonly kind = "anthropic" as const;
  readonly requiresDesktop = false;

  async *stream(req: StreamRequest, runtime: AdapterRuntimeContext): AsyncIterable<StreamChunk> {
    const secret = runtime.resolveSecret ? await runtime.resolveSecret(runtime.profile.id) : null;
    const secrets = [secret, runtime.authToken];
    const model = req.model || runtime.profile.defaultModel;
    const targetUrl = buildAnthropicMessagesUrl(runtime.profile.baseUrl);

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "anthropic-version": ANTHROPIC_API_VERSION,
    };
    if (secret && secret.trim().length > 0) {
      headers["x-api-key"] = secret.trim();
    }
    if (
      typeof runtime.profile.config.anthropicBeta === "string" &&
      runtime.profile.config.anthropicBeta.trim().length > 0
    ) {
      headers["anthropic-beta"] = runtime.profile.config.anthropicBeta.trim();
    }

    const enablePromptCache = req.enablePromptCache !== false;
    const systemParts: string[] = [];
    const mergedMessages: Array<{ role: "user" | "assistant"; content: string }> = [];
    for (const msg of req.messages) {
      if (msg.role === "system") {
        if (msg.content.trim().length > 0) {
          systemParts.push(msg.content);
        }
      } else {
        const previousTurn = mergedMessages[mergedMessages.length - 1];
        if (previousTurn && previousTurn.role === msg.role) {
          previousTurn.content = `${previousTurn.content}\n\n${msg.content}`;
        } else {
          mergedMessages.push({ role: msg.role, content: msg.content });
        }
      }
    }

    let cacheBreakpointIdx = -1;
    if (enablePromptCache && mergedMessages.length >= 3) {
      for (let idx = mergedMessages.length - 2; idx >= 0; idx -= 1) {
        const candidate = mergedMessages[idx];
        if (candidate && candidate.content.trim().length > 0) {
          cacheBreakpointIdx = idx;
          break;
        }
      }
    }
    const messages = mergedMessages.map((msg, idx) => {
      if (idx === cacheBreakpointIdx && msg.content.trim().length > 0) {
        return {
          role: msg.role,
          content: [
            {
              type: "text",
              text: msg.content,
              cache_control: { type: "ephemeral" },
            },
          ],
        };
      }
      return msg;
    });

    const configuredMaxTokens =
      typeof runtime.profile.config.maxTokens === "number" &&
      Number.isFinite(runtime.profile.config.maxTokens) &&
      runtime.profile.config.maxTokens > 0
        ? Math.floor(runtime.profile.config.maxTokens)
        : DEFAULT_ANTHROPIC_MAX_TOKENS;

    let activeMaxTokens = req.maxTokens ?? configuredMaxTokens;
    let useCompatPayload = false;

    const buildRequestBody = (maxTokens: number, compatPlain: boolean): Record<string, unknown> => {
      const payload: Record<string, unknown> = {
        model,
        messages: compatPlain ? mergedMessages : messages,
        max_tokens: maxTokens,
        stream: true,
      };
      if (systemParts.length > 0) {
        const systemText = systemParts.join("\n\n");
        payload.system =
          !compatPlain && enablePromptCache
            ? [
                {
                  type: "text",
                  text: systemText,
                  cache_control: { type: "ephemeral" },
                },
              ]
            : systemText;
      }
      if (req.temperature !== undefined) {
        payload.temperature = req.temperature;
      }
      return payload;
    };

    const resolveRetryRuntime = (usedProxy: boolean | undefined): AdapterRuntimeContext =>
      usedProxy &&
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

    const sentPromptCachePayload =
      enablePromptCache && (systemParts.length > 0 || cacheBreakpointIdx >= 0);

    let fetched = await executeStreamingFetch({
      targetUrl,
      headers,
      body: buildRequestBody(activeMaxTokens, useCompatPayload),
      runtime,
      signal: req.signal,
      secretsToRedact: secrets,
    });

    let retriedMaxTokens = false;
    let retriedCompat = false;

    // Single-retry safety fallback when an Anthropic-compatible gateway rejects max_tokens > 4096
    // with HTTP 400 mentioning max_tokens / max tokens / max_output_tokens.
    if (!fetched.ok && !req.signal.aborted && isMaxTokensHttp400Error(fetched, activeMaxTokens)) {
      retriedMaxTokens = true;
      activeMaxTokens = FALLBACK_ANTHROPIC_MAX_TOKENS;
      fetched = await executeStreamingFetch({
        targetUrl,
        headers,
        body: buildRequestBody(activeMaxTokens, useCompatPayload),
        runtime: resolveRetryRuntime(fetched.usedProxy),
        signal: req.signal,
        secretsToRedact: secrets,
      });
    }

    // Anthropic-compatible gateways (e.g. MiniMax) may reject `cache_control` or block-array
    // `system` with HTTP 400 / 422. Retry ONCE cleanly with plain-string `system` and zero
    // `cache_control` fields across both direct and Worker proxy paths.
    if (
      !fetched.ok &&
      sentPromptCachePayload &&
      !retriedCompat &&
      (fetched.httpStatus === 400 || fetched.httpStatus === 422) &&
      !MAX_TOKENS_ERROR_PATTERN.test(fetched.errorChunk.message) &&
      !req.signal.aborted
    ) {
      retriedCompat = true;
      useCompatPayload = true;
      fetched = await executeStreamingFetch({
        targetUrl,
        headers,
        body: buildRequestBody(activeMaxTokens, useCompatPayload),
        runtime: resolveRetryRuntime(fetched.usedProxy),
        signal: req.signal,
        secretsToRedact: secrets,
      });

      // If the gateway first rejected cache_control and then rejects max_tokens > 4096, allow ONE
      // max_tokens fallback to 4096 on the plain-compat payload (never looping).
      if (
        !fetched.ok &&
        !req.signal.aborted &&
        !retriedMaxTokens &&
        isMaxTokensHttp400Error(fetched, activeMaxTokens)
      ) {
        retriedMaxTokens = true;
        activeMaxTokens = FALLBACK_ANTHROPIC_MAX_TOKENS;
        fetched = await executeStreamingFetch({
          targetUrl,
          headers,
          body: buildRequestBody(activeMaxTokens, useCompatPayload),
          runtime: resolveRetryRuntime(fetched.usedProxy),
          signal: req.signal,
          secretsToRedact: secrets,
        });
      }
    }

    if (!fetched.ok) {
      yield fetched.errorChunk;
      return;
    }

    yield { type: "start", model, startedAt: Date.now() };

    let finishReason: "stop" | "length" | "aborted" = "stop";
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let cacheReadInputTokens: number | undefined;
    let cacheCreationInputTokens: number | undefined;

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

        const eventType = typeof payload.type === "string" ? payload.type : event.event;

        if (eventType === "error") {
          const errObj = isPlainRecord(payload.error) ? payload.error : null;
          const mapped = mapAnthropicErrorType(errObj?.type);
          const rawMsg =
            errObj && typeof errObj.message === "string"
              ? errObj.message
              : "Anthropic streaming error";
          yield {
            type: "error",
            code: mapped.code,
            message: sanitizeErrorMessage(rawMsg, secrets),
            retryable: mapped.retryable,
          };
          return;
        }

        if (eventType === "message_start" && isPlainRecord(payload.message)) {
          const usage = isPlainRecord(payload.message.usage) ? payload.message.usage : null;
          if (usage) {
            const parsedInput = asNonNegativeInt(usage.input_tokens);
            if (parsedInput !== undefined) {
              inputTokens = parsedInput;
            }
            const parsedOutput = asNonNegativeInt(usage.output_tokens);
            if (parsedOutput !== undefined) {
              outputTokens = parsedOutput;
            }
            const parsedCacheRead = asNonNegativeInt(usage.cache_read_input_tokens);
            if (parsedCacheRead !== undefined) {
              cacheReadInputTokens = parsedCacheRead;
            }
            const parsedCacheCreation = asNonNegativeInt(usage.cache_creation_input_tokens);
            if (parsedCacheCreation !== undefined) {
              cacheCreationInputTokens = parsedCacheCreation;
            }
          }
          continue;
        }

        if (eventType === "content_block_delta" && isPlainRecord(payload.delta)) {
          const delta = payload.delta;
          if (
            delta.type === "text_delta" &&
            typeof delta.text === "string" &&
            delta.text.length > 0
          ) {
            yield { type: "delta", text: delta.text };
          } else if (
            delta.type === "thinking_delta" &&
            typeof delta.thinking === "string" &&
            delta.thinking.length > 0
          ) {
            yield { type: "thinking", text: delta.thinking };
          }
          continue;
        }

        if (eventType === "message_delta") {
          if (isPlainRecord(payload.delta) && typeof payload.delta.stop_reason === "string") {
            if (payload.delta.stop_reason === "max_tokens") {
              finishReason = "length";
            } else if (
              payload.delta.stop_reason === "end_turn" ||
              payload.delta.stop_reason === "stop_sequence"
            ) {
              finishReason = "stop";
            }
          }
          if (isPlainRecord(payload.usage)) {
            const parsedInput = asNonNegativeInt(payload.usage.input_tokens);
            if (parsedInput !== undefined) {
              inputTokens = parsedInput;
            }
            const parsedOutput = asNonNegativeInt(payload.usage.output_tokens);
            if (parsedOutput !== undefined) {
              outputTokens = parsedOutput;
            }
            const parsedCacheRead = asNonNegativeInt(payload.usage.cache_read_input_tokens);
            if (parsedCacheRead !== undefined) {
              cacheReadInputTokens = parsedCacheRead;
            }
            const parsedCacheCreation = asNonNegativeInt(payload.usage.cache_creation_input_tokens);
            if (parsedCacheCreation !== undefined) {
              cacheCreationInputTokens = parsedCacheCreation;
            }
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

    if (
      inputTokens !== undefined ||
      outputTokens !== undefined ||
      cacheReadInputTokens !== undefined ||
      cacheCreationInputTokens !== undefined
    ) {
      yield {
        type: "usage",
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
        ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
      };
    }

    yield { type: "done", finishReason };
  }
}
