import type {
  AdapterRuntimeContext,
  ContextMessage,
  ModelAdapter,
  StreamChunk,
  StreamErrorCode,
  StreamFinishReason,
  StreamRequest,
  ToolCallRequest,
  ToolChoice,
  ToolDefinition,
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

export const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";
export const ANTHROPIC_API_VERSION = "2023-06-01";
export const ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA = "fine-grained-tool-streaming-2025-05-14";
export const ANTHROPIC_WEB_SEARCH_TOOL_TYPE = "web_search_20250305";
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 8192;
const FALLBACK_ANTHROPIC_MAX_TOKENS = 4096;
const MAX_TOKENS_ERROR_PATTERN = /\bmax[_\s-]?tokens\b|\bmax_output_tokens\b/i;
const ANTHROPIC_BETA_HEADER_ERROR_PATTERN =
  /anthropic[-_\s]?beta|fine-grained-tool-streaming|\bbeta\s+header\b|\binvalid\s+beta\b|\bunknown\s+beta\b|\bunexpected\s+value.*beta\b/i;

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

function isAnthropicBetaHeaderHttpError(
  fetched: Extract<StreamingFetchResult, { ok: false }>,
): boolean {
  return (
    (fetched.httpStatus === 400 || fetched.httpStatus === 422) &&
    ANTHROPIC_BETA_HEADER_ERROR_PATTERN.test(fetched.errorChunk.message)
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

type AnthropicContentBlock = Record<string, unknown>;

interface AnthropicMessageTurn {
  role: "user" | "assistant";
  content: string | AnthropicContentBlock[];
}

function parseAnthropicToolInput(call: ToolCallRequest): Record<string, unknown> {
  if (call.arguments && isPlainRecord(call.arguments)) {
    return { ...call.arguments };
  }
  const parsed = safeParseToolArguments(call.argumentsJson);
  return parsed.ok ? { ...parsed.value } : {};
}

function appendBlocksToTurn(turn: AnthropicMessageTurn, blocks: AnthropicContentBlock[]): void {
  if (typeof turn.content === "string") {
    const existing: AnthropicContentBlock[] =
      turn.content.length > 0 ? [{ type: "text", text: turn.content }] : [];
    turn.content = [...existing, ...blocks];
  } else {
    turn.content.push(...blocks);
  }
}

function buildAnthropicMessages(reqMessages: readonly ContextMessage[]): {
  systemParts: string[];
  mergedMessages: AnthropicMessageTurn[];
} {
  const systemParts: string[] = [];
  const mergedMessages: AnthropicMessageTurn[] = [];

  for (const msg of reqMessages) {
    if (msg.role === "system") {
      if (msg.content.trim().length > 0) {
        systemParts.push(msg.content);
      }
      continue;
    }

    if (msg.role === "tool") {
      const toolResultBlock: AnthropicContentBlock = {
        type: "tool_result",
        tool_use_id: msg.toolCallId ?? "",
        content: msg.content,
        ...(msg.isError ? { is_error: true } : {}),
      };
      const previousTurn = mergedMessages[mergedMessages.length - 1];
      if (previousTurn && previousTurn.role === "user") {
        appendBlocksToTurn(previousTurn, [toolResultBlock]);
      } else {
        mergedMessages.push({ role: "user", content: [toolResultBlock] });
      }
      continue;
    }

    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const blocks: AnthropicContentBlock[] = [];
      if (msg.content.length > 0) {
        blocks.push({ type: "text", text: msg.content });
      }
      for (const call of msg.toolCalls) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: parseAnthropicToolInput(call),
        });
      }
      const previousTurn = mergedMessages[mergedMessages.length - 1];
      if (previousTurn && previousTurn.role === "assistant") {
        appendBlocksToTurn(previousTurn, blocks);
      } else {
        mergedMessages.push({ role: "assistant", content: blocks });
      }
      continue;
    }

    const anthropicRole: "user" | "assistant" = msg.role === "assistant" ? "assistant" : "user";
    const previousTurn = mergedMessages[mergedMessages.length - 1];
    if (previousTurn && previousTurn.role === anthropicRole) {
      if (typeof previousTurn.content === "string") {
        previousTurn.content = `${previousTurn.content}\n\n${msg.content}`;
      } else if (msg.content.length > 0) {
        previousTurn.content.push({ type: "text", text: msg.content });
      }
    } else {
      mergedMessages.push({ role: anthropicRole, content: msg.content });
    }
  }

  return { systemParts, mergedMessages };
}

function hasNonEmptyTurnContent(turn: AnthropicMessageTurn): boolean {
  if (typeof turn.content === "string") {
    return turn.content.trim().length > 0;
  }
  return turn.content.length > 0;
}

function serializeAnthropicTools(
  tools: readonly ToolDefinition[] | undefined,
  enableProviderWebSearch: boolean | undefined,
  withPromptCache: boolean,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  if (tools && tools.length > 0) {
    for (let idx = 0; idx < tools.length; idx += 1) {
      const tool = tools[idx] as ToolDefinition;
      const isLast = idx === tools.length - 1;
      out.push({
        name: tool.name,
        description: tool.description,
        input_schema: tool.parameters,
        ...(withPromptCache && isLast ? { cache_control: { type: "ephemeral" } } : {}),
      });
    }
  }
  if (enableProviderWebSearch === true && !tools?.some((tool) => tool.name === "web_search")) {
    out.push({
      type: ANTHROPIC_WEB_SEARCH_TOOL_TYPE,
      name: "web_search",
    });
  }
  return out;
}

function serializeAnthropicToolChoice(toolChoice: ToolChoice): Record<string, unknown> {
  if (toolChoice === "auto") {
    return { type: "auto" };
  }
  if (toolChoice === "required") {
    return { type: "any" };
  }
  if (toolChoice === "none") {
    return { type: "none" };
  }
  return { type: "tool", name: toolChoice.name };
}

interface ActiveAnthropicToolBlock {
  readonly id: string;
  readonly name: string;
  readonly toolIndex: number;
  readonly initialInput?: Record<string, unknown>;
  argumentsJson: string;
}

function finalizeAnthropicToolBlock(entry: ActiveAnthropicToolBlock): StreamChunk {
  const rawJson =
    entry.argumentsJson.length > 0
      ? entry.argumentsJson
      : entry.initialInput
        ? JSON.stringify(entry.initialInput)
        : "{}";
  const parsed = safeParseToolArguments(rawJson);
  const call: ToolCallRequest = {
    id: entry.id,
    name: entry.name,
    argumentsJson: rawJson,
    ...(parsed.ok ? { arguments: parsed.value } : {}),
  };
  return { type: "tool_call_done", call, index: entry.toolIndex };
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
    const hasTools = Array.isArray(req.tools) && req.tools.length > 0;

    const configuredBetaFlags =
      typeof runtime.profile.config.anthropicBeta === "string"
        ? runtime.profile.config.anthropicBeta
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part.length > 0)
        : [];

    const buildHeaders = (includeFineGrainedBeta: boolean): Record<string, string> => {
      const nextHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        "anthropic-version": ANTHROPIC_API_VERSION,
      };
      if (secret && secret.trim().length > 0) {
        nextHeaders["x-api-key"] = secret.trim();
      }
      const betas = [...configuredBetaFlags];
      if (
        includeFineGrainedBeta &&
        hasTools &&
        !betas.includes(ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA)
      ) {
        betas.push(ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA);
      }
      if (betas.length > 0) {
        nextHeaders["anthropic-beta"] = betas.join(",");
      }
      return nextHeaders;
    };

    const sentFineGrainedBeta =
      hasTools && !configuredBetaFlags.includes(ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA);
    let activeHeaders = buildHeaders(true);

    const enablePromptCache = req.enablePromptCache !== false;
    const { systemParts, mergedMessages } = buildAnthropicMessages(req.messages);

    let cacheBreakpointIdx = -1;
    if (enablePromptCache && mergedMessages.length >= 3) {
      for (let idx = mergedMessages.length - 2; idx >= 0; idx -= 1) {
        const candidate = mergedMessages[idx];
        if (candidate && hasNonEmptyTurnContent(candidate)) {
          cacheBreakpointIdx = idx;
          break;
        }
      }
    }
    const messagesWithCache = mergedMessages.map((msg, idx) => {
      if (idx === cacheBreakpointIdx && hasNonEmptyTurnContent(msg)) {
        if (typeof msg.content === "string") {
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
        const clonedBlocks = msg.content.map((block, blockIdx) =>
          blockIdx === msg.content.length - 1
            ? { ...block, cache_control: { type: "ephemeral" } }
            : block,
        );
        return {
          role: msg.role,
          content: clonedBlocks,
        };
      }
      return msg;
    });

    const configuredMaxTokens =
      asPositiveInt(runtime.profile.config.maxTokens) ?? DEFAULT_ANTHROPIC_MAX_TOKENS;

    let activeMaxTokens = asPositiveInt(req.maxTokens) ?? configuredMaxTokens;
    let useCompatPayload = false;

    const buildRequestBody = (maxTokens: number, compatPlain: boolean): Record<string, unknown> => {
      const payload: Record<string, unknown> = {
        model,
        messages: compatPlain ? mergedMessages : messagesWithCache,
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
      const serializedTools = serializeAnthropicTools(
        req.tools,
        req.enableProviderWebSearch,
        !compatPlain && enablePromptCache,
      );
      if (serializedTools.length > 0) {
        payload.tools = serializedTools;
      }
      if (hasTools && req.toolChoice !== undefined) {
        payload.tool_choice = serializeAnthropicToolChoice(req.toolChoice);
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
      enablePromptCache && (systemParts.length > 0 || cacheBreakpointIdx >= 0 || hasTools);

    let fetched = await executeStreamingFetch({
      targetUrl,
      headers: activeHeaders,
      body: buildRequestBody(activeMaxTokens, useCompatPayload),
      runtime,
      signal: req.signal,
      secretsToRedact: secrets,
    });

    let retriedWithoutBeta = false;
    let retriedMaxTokens = false;
    let retriedCompat = false;

    // Single-retry fallback when an upstream Anthropic-compatible gateway rejects the
    // `fine-grained-tool-streaming-2025-05-14` beta header with HTTP 400/422.
    if (
      !fetched.ok &&
      sentFineGrainedBeta &&
      !retriedWithoutBeta &&
      !req.signal.aborted &&
      isAnthropicBetaHeaderHttpError(fetched)
    ) {
      retriedWithoutBeta = true;
      activeHeaders = buildHeaders(false);
      fetched = await executeStreamingFetch({
        targetUrl,
        headers: activeHeaders,
        body: buildRequestBody(activeMaxTokens, useCompatPayload),
        runtime: resolveRetryRuntime(fetched.usedProxy),
        signal: req.signal,
        secretsToRedact: secrets,
      });
    }

    // Single-retry safety fallback when an Anthropic-compatible gateway rejects max_tokens > 4096
    // with HTTP 400 mentioning max_tokens / max tokens / max_output_tokens.
    if (!fetched.ok && !req.signal.aborted && isMaxTokensHttp400Error(fetched, activeMaxTokens)) {
      retriedMaxTokens = true;
      activeMaxTokens = FALLBACK_ANTHROPIC_MAX_TOKENS;
      fetched = await executeStreamingFetch({
        targetUrl,
        headers: activeHeaders,
        body: buildRequestBody(activeMaxTokens, useCompatPayload),
        runtime: resolveRetryRuntime(fetched.usedProxy),
        signal: req.signal,
        secretsToRedact: secrets,
      });
    }

    // Anthropic-compatible gateways (e.g. MiniMax) may reject `cache_control` or block-array
    // `system` with HTTP 400 / 422. Retry ONCE cleanly with plain-string `system` and zero
    // `cache_control` fields across both direct and Worker proxy paths — unless the error
    // explicitly states tools are unsupported (which should downgrade immediately).
    if (
      !fetched.ok &&
      sentPromptCachePayload &&
      !retriedCompat &&
      (fetched.httpStatus === 400 || fetched.httpStatus === 422) &&
      !MAX_TOKENS_ERROR_PATTERN.test(fetched.errorChunk.message) &&
      !(hasTools && isToolsUnsupportedHttpError(fetched.httpStatus, fetched.errorChunk.message)) &&
      !req.signal.aborted
    ) {
      retriedCompat = true;
      useCompatPayload = true;
      fetched = await executeStreamingFetch({
        targetUrl,
        headers: activeHeaders,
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
          headers: activeHeaders,
          body: buildRequestBody(activeMaxTokens, useCompatPayload),
          runtime: resolveRetryRuntime(fetched.usedProxy),
          signal: req.signal,
          secretsToRedact: secrets,
        });
      }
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
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let cacheReadInputTokens: number | undefined;
    let cacheCreationInputTokens: number | undefined;
    let nextToolIndex = 0;
    let emittedAnyToolCall = false;
    const activeToolBlocks = new Map<number, ActiveAnthropicToolBlock>();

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
          const sanitizedMsg = sanitizeErrorMessage(rawMsg, secrets);
          const toolsUnsupported = hasTools && isToolsUnsupportedErrorMessage(sanitizedMsg);
          yield {
            type: "error",
            code: toolsUnsupported ? "TOOLS_UNSUPPORTED" : mapped.code,
            message: sanitizedMsg,
            retryable: toolsUnsupported ? false : mapped.retryable,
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

        if (eventType === "content_block_start" && isPlainRecord(payload.content_block)) {
          const block = payload.content_block;
          if (
            block.type === "tool_use" &&
            typeof block.name === "string" &&
            block.name.trim().length > 0
          ) {
            const blockIndex = asNonNegativeInt(payload.index) ?? activeToolBlocks.size;
            const toolIndex = nextToolIndex;
            nextToolIndex += 1;
            const id =
              typeof block.id === "string" && block.id.trim().length > 0
                ? block.id.trim()
                : `toolu_${toolIndex}`;
            const initialInput =
              isPlainRecord(block.input) && Object.keys(block.input).length > 0
                ? block.input
                : undefined;
            activeToolBlocks.set(blockIndex, {
              id,
              name: block.name,
              toolIndex,
              ...(initialInput ? { initialInput } : {}),
              argumentsJson: "",
            });
            emittedAnyToolCall = true;
            yield {
              type: "tool_call_start",
              id,
              name: block.name,
              index: toolIndex,
            };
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
          } else if (
            delta.type === "input_json_delta" &&
            typeof delta.partial_json === "string" &&
            delta.partial_json.length > 0
          ) {
            const blockIndex = asNonNegativeInt(payload.index);
            const entry = blockIndex !== undefined ? activeToolBlocks.get(blockIndex) : undefined;
            if (entry) {
              entry.argumentsJson += delta.partial_json;
              yield {
                type: "tool_call_delta",
                id: entry.id,
                index: entry.toolIndex,
                argumentsDelta: delta.partial_json,
              };
            }
          }
          continue;
        }

        if (eventType === "content_block_stop") {
          const blockIndex = asNonNegativeInt(payload.index);
          const entry = blockIndex !== undefined ? activeToolBlocks.get(blockIndex) : undefined;
          if (entry) {
            activeToolBlocks.delete(blockIndex as number);
            yield finalizeAnthropicToolBlock(entry);
          }
          continue;
        }

        if (eventType === "message_delta") {
          if (isPlainRecord(payload.delta) && typeof payload.delta.stop_reason === "string") {
            if (payload.delta.stop_reason === "tool_use") {
              finishReason = "tool_calls";
            } else if (payload.delta.stop_reason === "max_tokens") {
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

    if (activeToolBlocks.size > 0) {
      const remaining = Array.from(activeToolBlocks.values()).sort(
        (a, b) => a.toolIndex - b.toolIndex,
      );
      activeToolBlocks.clear();
      for (const entry of remaining) {
        yield finalizeAnthropicToolBlock(entry);
      }
    }

    if (emittedAnyToolCall && finishReason === "stop") {
      finishReason = "tool_calls";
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
