import {
  type AdapterKind,
  type AdapterRuntimeContext,
  type ContextMessage,
  isForbiddenSecretKey,
  type ModelAdapter,
  type StreamChunk,
  type StreamFinishReason,
  type StreamRequest,
  type ToolCallRequest,
  type ToolChoice,
  type ToolDefinition,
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
import {
  isToolsUnsupportedErrorMessage,
  isToolsUnsupportedHttpError,
  safeParseToolArguments,
} from "./toolStreamParser.js";

export const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com/v1";
const OPENAI_MAX_TOKENS_ERROR_PATTERN =
  /\bmax[_\s-]?tokens\b|\bmax[_\s-]?completion[_\s-]?tokens\b|\bcontext[_\s-]?length\b|\bmaximum\s+context\b/i;
const OPENAI_PARALLEL_TOOL_CALLS_ERROR_PATTERN = /\bparallel[_\s-]?tool[_\s-]?calls\b/i;

function isOpenAiMaxTokensHttp400Error(
  fetched: Extract<StreamingFetchResult, { ok: false }>,
): boolean {
  return (
    fetched.httpStatus === 400 && OPENAI_MAX_TOKENS_ERROR_PATTERN.test(fetched.errorChunk.message)
  );
}

function isOpenAiParallelToolCallsHttpError(
  fetched: Extract<StreamingFetchResult, { ok: false }>,
): boolean {
  return (
    (fetched.httpStatus === 400 || fetched.httpStatus === 422) &&
    OPENAI_PARALLEL_TOOL_CALLS_ERROR_PATTERN.test(fetched.errorChunk.message)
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

function isOpenRouterTarget(kind: AdapterKind, targetUrl: string): boolean {
  if (kind === "openrouter_oauth") {
    return true;
  }
  try {
    const hostname = new URL(targetUrl).hostname.toLowerCase();
    return hostname === "openrouter.ai" || hostname.endsWith(".openrouter.ai");
  } catch {
    return false;
  }
}

function resolveEffectiveOpenAiModel(
  rawModel: string,
  kind: AdapterKind,
  targetUrl: string,
  enableProviderWebSearch: boolean | undefined,
): string {
  if (
    enableProviderWebSearch === true &&
    isOpenRouterTarget(kind, targetUrl) &&
    rawModel.length > 0 &&
    !rawModel.endsWith(":online")
  ) {
    return `${rawModel}:online`;
  }
  return rawModel;
}

function serializeOpenAiTools(tools: readonly ToolDefinition[]): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

function serializeOpenAiToolChoice(
  toolChoice: ToolChoice,
): "auto" | "none" | "required" | { type: "function"; function: { name: string } } {
  if (typeof toolChoice === "string") {
    return toolChoice;
  }
  return {
    type: "function",
    function: {
      name: toolChoice.name,
    },
  };
}

function serializeOpenAiMessage(m: ContextMessage): Record<string, unknown> {
  if (m.role === "tool") {
    return {
      role: "tool",
      tool_call_id: m.toolCallId ?? "",
      content: m.content,
    };
  }
  if (m.role === "assistant" && m.toolCalls && m.toolCalls.length > 0) {
    return {
      role: "assistant",
      content: m.content.length > 0 ? m.content : null,
      tool_calls: m.toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: {
          name: call.name,
          arguments:
            call.argumentsJson.length > 0
              ? call.argumentsJson
              : call.arguments
                ? JSON.stringify(call.arguments)
                : "{}",
        },
      })),
    };
  }
  return { role: m.role, content: m.content };
}

interface PendingOpenAiToolCall {
  index: number;
  id: string;
  name: string;
  argumentsJson: string;
  started: boolean;
  finalized: boolean;
}

function finalizePendingOpenAiToolCall(entry: PendingOpenAiToolCall): StreamChunk[] {
  if (entry.finalized || entry.name.trim().length === 0) {
    return [];
  }
  entry.finalized = true;

  const chunks: StreamChunk[] = [];
  if (!entry.started) {
    entry.started = true;
    chunks.push({
      type: "tool_call_start",
      id: entry.id,
      name: entry.name,
      index: entry.index,
    });
    if (entry.argumentsJson.length > 0) {
      chunks.push({
        type: "tool_call_delta",
        id: entry.id,
        index: entry.index,
        argumentsDelta: entry.argumentsJson,
      });
    }
  }

  const parsed = safeParseToolArguments(entry.argumentsJson);
  const call: ToolCallRequest = {
    id: entry.id,
    name: entry.name,
    argumentsJson:
      parsed.ok && entry.argumentsJson.trim().length > 0
        ? parsed.normalizedJson
        : entry.argumentsJson,
    ...(parsed.ok ? { arguments: parsed.value } : {}),
  };
  chunks.push({ type: "tool_call_done", call, index: entry.index });
  return chunks;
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
    const baseModel = req.model || runtime.profile.defaultModel;
    const targetUrl = buildChatCompletionsUrl(runtime.profile.baseUrl, this.#defaultBaseUrl);
    const model = resolveEffectiveOpenAiModel(
      baseModel,
      this.kind,
      targetUrl,
      req.enableProviderWebSearch,
    );
    const hasTools = Array.isArray(req.tools) && req.tools.length > 0;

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

    const validMaxTokens = asPositiveInt(req.maxTokens);
    let omitMaxTokens = validMaxTokens === undefined;
    let omitParallelToolCalls = !hasTools;

    const buildRequestBody = (): Record<string, unknown> => {
      const nextBody: Record<string, unknown> = {
        model,
        messages: req.messages.map(serializeOpenAiMessage),
        stream: true,
      };
      if (runtime.profile.config.includeUsage !== false) {
        nextBody.stream_options = { include_usage: true };
      }
      if (req.temperature !== undefined) {
        nextBody.temperature = req.temperature;
      }
      if (!omitMaxTokens && validMaxTokens !== undefined) {
        nextBody.max_tokens = validMaxTokens;
      }
      if (hasTools && req.tools) {
        nextBody.tools = serializeOpenAiTools(req.tools);
        if (!omitParallelToolCalls) {
          nextBody.parallel_tool_calls = true;
        }
        if (req.toolChoice !== undefined) {
          nextBody.tool_choice = serializeOpenAiToolChoice(req.toolChoice);
        }
      }
      return nextBody;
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

    let fetched = await executeStreamingFetch({
      targetUrl,
      headers,
      body: buildRequestBody(),
      runtime,
      signal: req.signal,
      secretsToRedact: secrets,
    });

    // Bounded single-retry HTTP 400/422 fallbacks:
    // 1. If `parallel_tool_calls` is rejected by a gateway/provider, omit it and retry AT MOST ONCE.
    // 2. If explicit `max_tokens` is rejected (e.g. GPT-5/o3 requiring `max_completion_tokens`),
    //    omit `max_tokens` and retry AT MOST ONCE.
    // Each flag can flip from `false` -> `true` at most once so retries are strictly bounded.
    while (!fetched.ok && !req.signal.aborted) {
      if (hasTools && !omitParallelToolCalls && isOpenAiParallelToolCallsHttpError(fetched)) {
        omitParallelToolCalls = true;
      } else if (!omitMaxTokens && isOpenAiMaxTokensHttp400Error(fetched)) {
        omitMaxTokens = true;
      } else {
        break;
      }
      fetched = await executeStreamingFetch({
        targetUrl,
        headers,
        body: buildRequestBody(),
        runtime: resolveRetryRuntime(fetched.usedProxy),
        signal: req.signal,
        secretsToRedact: secrets,
      });
    }

    if (!fetched.ok) {
      if (hasTools && isToolsUnsupportedHttpError(fetched.httpStatus, fetched.errorChunk.message)) {
        yield {
          type: "error",
          code: "TOOLS_UNSUPPORTED",
          message: fetched.errorChunk.message,
          retryable: false,
        };
        return;
      }
      yield fetched.errorChunk;
      return;
    }

    yield { type: "start", model, startedAt: Date.now() };

    let finishReason: StreamFinishReason = "stop";
    let sawUsage = false;
    let emittedAnyToolCall = false;
    let activeToolIndex: number | null = null;
    const pendingToolCalls = new Map<number, PendingOpenAiToolCall>();
    const toolIndexById = new Map<string, number>();

    const allocateToolIndexForId = (id: string): number => {
      const existing = toolIndexById.get(id);
      if (existing !== undefined) {
        return existing;
      }
      let nextIdx = pendingToolCalls.size;
      while (pendingToolCalls.has(nextIdx)) {
        nextIdx += 1;
      }
      toolIndexById.set(id, nextIdx);
      return nextIdx;
    };

    const flushAllPendingToolCalls = (): StreamChunk[] => {
      const ordered = Array.from(pendingToolCalls.values()).sort((a, b) => a.index - b.index);
      const out: StreamChunk[] = [];
      for (const entry of ordered) {
        const chunks = finalizePendingOpenAiToolCall(entry);
        if (chunks.length > 0) {
          emittedAnyToolCall = true;
          out.push(...chunks);
        }
      }
      return out;
    };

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
          const sanitizedMsg = sanitizeErrorMessage(rawMsg, secrets);
          yield {
            type: "error",
            code:
              hasTools && isToolsUnsupportedErrorMessage(sanitizedMsg)
                ? "TOOLS_UNSUPPORTED"
                : "PROVIDER_ERROR",
            message: sanitizedMsg,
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

              if (Array.isArray(delta.tool_calls)) {
                for (let pos = 0; pos < delta.tool_calls.length; pos += 1) {
                  const rawCallDelta = delta.tool_calls[pos];
                  if (!isPlainRecord(rawCallDelta)) {
                    continue;
                  }
                  const trimmedExplicitId =
                    typeof rawCallDelta.id === "string" && rawCallDelta.id.trim().length > 0
                      ? rawCallDelta.id.trim()
                      : null;
                  const explicitIndex = asNonNegativeInt(rawCallDelta.index);
                  const toolIdx: number =
                    explicitIndex ??
                    (trimmedExplicitId !== null
                      ? allocateToolIndexForId(trimmedExplicitId)
                      : (activeToolIndex ?? pos));

                  // When the stream advances to a new tool call index, immediately emit
                  // `tool_call_done` for the previous tool call ONLY if it already holds a
                  // non-empty complete JSON object (never eagerly finalizing empty header `""`
                  // frames from interleaved parallel tool calls).
                  if (activeToolIndex !== null && activeToolIndex !== toolIdx) {
                    const prev = pendingToolCalls.get(activeToolIndex);
                    if (prev && !prev.finalized && prev.name.trim().length > 0) {
                      const trimmedPrevArgs = prev.argumentsJson.trim();
                      if (
                        trimmedPrevArgs.length > 0 &&
                        trimmedPrevArgs.startsWith("{") &&
                        safeParseToolArguments(trimmedPrevArgs).ok
                      ) {
                        for (const doneChunk of finalizePendingOpenAiToolCall(prev)) {
                          emittedAnyToolCall = true;
                          yield doneChunk;
                        }
                      }
                    }
                  }
                  activeToolIndex = toolIdx;

                  let entry = pendingToolCalls.get(toolIdx);
                  if (!entry) {
                    entry = {
                      index: toolIdx,
                      id: trimmedExplicitId ?? `call_${toolIdx}`,
                      name: "",
                      argumentsJson: "",
                      started: false,
                      finalized: false,
                    };
                    pendingToolCalls.set(toolIdx, entry);
                    if (trimmedExplicitId !== null) {
                      toolIndexById.set(trimmedExplicitId, toolIdx);
                    }
                  } else if (trimmedExplicitId !== null && !entry.started) {
                    entry.id = trimmedExplicitId;
                    toolIndexById.set(trimmedExplicitId, toolIdx);
                  }

                  if (entry.finalized) {
                    continue;
                  }

                  const fn = isPlainRecord(rawCallDelta.function) ? rawCallDelta.function : null;
                  if (fn && typeof fn.name === "string" && fn.name.length > 0) {
                    if (entry.name.length === 0) {
                      entry.name = fn.name;
                    } else if (!entry.started && fn.name !== entry.name) {
                      entry.name += fn.name;
                    }
                  }

                  const argDelta = fn && typeof fn.arguments === "string" ? fn.arguments : "";

                  if (!entry.started && entry.name.trim().length > 0) {
                    entry.started = true;
                    emittedAnyToolCall = true;
                    yield {
                      type: "tool_call_start",
                      id: entry.id,
                      name: entry.name,
                      index: entry.index,
                    };
                    if (entry.argumentsJson.length > 0) {
                      yield {
                        type: "tool_call_delta",
                        id: entry.id,
                        index: entry.index,
                        argumentsDelta: entry.argumentsJson,
                      };
                    }
                  }

                  if (argDelta.length > 0 && !entry.finalized) {
                    entry.argumentsJson += argDelta;
                    if (entry.started) {
                      yield {
                        type: "tool_call_delta",
                        id: entry.id,
                        index: entry.index,
                        argumentsDelta: argDelta,
                      };
                    }
                  }
                }
              }
            }

            if (choice.finish_reason === "tool_calls" || choice.finish_reason === "function_call") {
              finishReason = "tool_calls";
              for (const flushedChunk of flushAllPendingToolCalls()) {
                yield flushedChunk;
              }
            } else if (choice.finish_reason === "length") {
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

    for (const flushedChunk of flushAllPendingToolCalls()) {
      yield flushedChunk;
    }

    if (emittedAnyToolCall && finishReason === "stop") {
      finishReason = "tool_calls";
    }

    void sawUsage;
    yield { type: "done", finishReason };
  }
}
