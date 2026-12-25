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
  ToolParameterSchema,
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
  stripPrototypePollutionKeys,
} from "./toolStreamParser.js";

export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";

const GEMINI_MIXED_SEARCH_AND_FUNCTION_TOOLS_PATTERN =
  /google[_\s-]?search|search\s+tools?|multiple\s+tools|multi[-_\s]?tool|grounding|tool\s+use\s+with\s+function\s+calling\s+is\s+unsupported|cannot\s+use\s+both|combine.*search/i;

function buildGeminiStreamUrl(baseUrl: string | undefined, model: string): string {
  const normalized = normalizeBaseUrl(baseUrl, DEFAULT_GEMINI_BASE_URL);
  const encodedModel = encodeURIComponent(model);
  const suffix = `/models/${encodedModel}:streamGenerateContent?alt=sse`;
  if (normalized.endsWith("/v1beta")) {
    return `${normalized}${suffix}`;
  }
  return `${normalized}/v1beta${suffix}`;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapGeminiError(errorObj: Record<string, unknown>): {
  code: StreamErrorCode;
  retryable: boolean;
} {
  const status = typeof errorObj.status === "string" ? errorObj.status : "";
  const numericCode = typeof errorObj.code === "number" ? errorObj.code : 0;

  if (
    status === "UNAUTHENTICATED" ||
    status === "PERMISSION_DENIED" ||
    numericCode === 401 ||
    numericCode === 403
  ) {
    return { code: "AUTH_FAILED", retryable: false };
  }
  if (status === "RESOURCE_EXHAUSTED" || numericCode === 429) {
    return { code: "RATE_LIMITED", retryable: true };
  }
  if (numericCode >= 500 || status === "UNAVAILABLE" || status === "INTERNAL") {
    return { code: "PROVIDER_ERROR", retryable: true };
  }
  return { code: "PROVIDER_ERROR", retryable: false };
}

/**
 * Recursively strips JSON Schema fields rejected by Gemini `v1beta` `Schema` proto
 * (such as `additionalProperties`, `$schema`, `$ref`, `oneOf`, `anyOf`, `default`)
 * while preserving the supported OpenAPI 3.0 subset (`type`, `description`, `enum`,
 * `items`, `properties`, `required`).
 */
export function sanitizeGeminiSchema(schema: ToolParameterSchema): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: schema.type,
  };
  if (typeof schema.description === "string" && schema.description.length > 0) {
    out.description = schema.description;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    out.enum = [...schema.enum];
  }
  if (schema.items !== undefined) {
    out.items = sanitizeGeminiSchema(schema.items);
  }
  if (schema.properties !== undefined) {
    const cleanProps: Record<string, unknown> = {};
    for (const [propName, propSchema] of Object.entries(schema.properties)) {
      cleanProps[propName] = sanitizeGeminiSchema(propSchema);
    }
    if (Object.keys(cleanProps).length > 0) {
      out.properties = cleanProps;
    }
  }
  if (Array.isArray(schema.required) && schema.required.length > 0) {
    out.required = [...schema.required];
  }
  return out;
}

function serializeGeminiFunctionDeclarations(
  tools: readonly ToolDefinition[],
): Array<Record<string, unknown>> {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: sanitizeGeminiSchema(tool.parameters),
  }));
}

function serializeGeminiToolConfig(toolChoice: ToolChoice): Record<string, unknown> {
  if (toolChoice === "auto") {
    return { functionCallingConfig: { mode: "AUTO" } };
  }
  if (toolChoice === "none") {
    return { functionCallingConfig: { mode: "NONE" } };
  }
  if (toolChoice === "required") {
    return { functionCallingConfig: { mode: "ANY" } };
  }
  return {
    functionCallingConfig: {
      mode: "ANY",
      allowedFunctionNames: [toolChoice.name],
    },
  };
}

function parseGeminiToolArgs(call: ToolCallRequest): Record<string, unknown> {
  if (call.arguments && isPlainRecord(call.arguments)) {
    return stripPrototypePollutionKeys({ ...call.arguments });
  }
  const parsed = safeParseToolArguments(call.argumentsJson);
  return parsed.ok ? { ...parsed.value } : {};
}

function buildGeminiFunctionResponseObject(
  content: string,
  isError: boolean | undefined,
): Record<string, unknown> {
  const trimmed = content.trim();
  if (trimmed.length > 0) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isPlainRecord(parsed)) {
        const sanitized = stripPrototypePollutionKeys(parsed);
        return isError ? { ...sanitized, isError: true } : sanitized;
      }
    } catch {
      // Plain text response; wrap in a structured object required by Gemini `Struct`.
    }
  }
  if (isError) {
    return { error: content };
  }
  return { result: content };
}

function buildGeminiContents(reqMessages: readonly ContextMessage[]): {
  systemParts: string[];
  contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }>;
} {
  const systemParts: string[] = [];
  const contents: Array<{ role: "user" | "model"; parts: Array<Record<string, unknown>> }> = [];
  const toolCallIdToName = new Map<string, string>();

  for (const msg of reqMessages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const call of msg.toolCalls) {
        toolCallIdToName.set(call.id, call.name);
      }
    }
  }

  const pushTurnParts = (role: "user" | "model", parts: Array<Record<string, unknown>>): void => {
    if (parts.length === 0) {
      return;
    }
    const previousTurn = contents[contents.length - 1];
    if (previousTurn && previousTurn.role === role) {
      previousTurn.parts.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  };

  for (const msg of reqMessages) {
    if (msg.role === "system") {
      if (msg.content.trim().length > 0) {
        systemParts.push(msg.content);
      }
      continue;
    }

    if (msg.role === "tool") {
      const resolvedName =
        (typeof msg.toolName === "string" && msg.toolName.trim().length > 0
          ? msg.toolName.trim()
          : undefined) ??
        (msg.toolCallId ? toolCallIdToName.get(msg.toolCallId) : undefined) ??
        "tool";
      pushTurnParts("user", [
        {
          functionResponse: {
            name: resolvedName,
            response: buildGeminiFunctionResponseObject(msg.content, msg.isError),
          },
        },
      ]);
      continue;
    }

    if (msg.role === "assistant" && msg.toolCalls && msg.toolCalls.length > 0) {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content.length > 0) {
        parts.push({ text: msg.content });
      }
      for (const call of msg.toolCalls) {
        parts.push({
          functionCall: {
            name: call.name,
            args: parseGeminiToolArgs(call),
          },
          ...(typeof call.thoughtSignature === "string" && call.thoughtSignature.length > 0
            ? { thoughtSignature: call.thoughtSignature }
            : {}),
        });
      }
      pushTurnParts("model", parts);
      continue;
    }

    const geminiRole: "user" | "model" = msg.role === "assistant" ? "model" : "user";
    pushTurnParts(geminiRole, [{ text: msg.content }]);
  }

  return { systemParts, contents };
}

function isGeminiMixedToolsHttpError(
  fetched: Extract<StreamingFetchResult, { ok: false }>,
): boolean {
  return (
    (fetched.httpStatus === 400 || fetched.httpStatus === 422) &&
    GEMINI_MIXED_SEARCH_AND_FUNCTION_TOOLS_PATTERN.test(fetched.errorChunk.message)
  );
}

/**
 * Native Google Gemini SSE streaming adapter
 * (`POST {baseUrl}/v1beta/models/{model}:streamGenerateContent?alt=sse`).
 */
export class GeminiAdapter implements ModelAdapter {
  readonly kind = "gemini" as const;
  readonly requiresDesktop = false;

  async *stream(req: StreamRequest, runtime: AdapterRuntimeContext): AsyncIterable<StreamChunk> {
    const secret = runtime.resolveSecret ? await runtime.resolveSecret(runtime.profile.id) : null;
    const secrets = [secret, runtime.authToken];
    const model = req.model || runtime.profile.defaultModel;
    const targetUrl = buildGeminiStreamUrl(runtime.profile.baseUrl, model);
    const hasTools = Array.isArray(req.tools) && req.tools.length > 0;
    const wantsGoogleSearch = req.enableProviderWebSearch === true;

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (secret && secret.trim().length > 0) {
      // Pass API key via header rather than URL query param to prevent URL/log leakage.
      headers["x-goog-api-key"] = secret.trim();
    }

    const { systemParts, contents } = buildGeminiContents(req.messages);

    const buildRequestBody = (includeGoogleSearch: boolean): Record<string, unknown> => {
      const body: Record<string, unknown> = {
        contents,
      };
      if (systemParts.length > 0) {
        body.systemInstruction = {
          parts: [{ text: systemParts.join("\n\n") }],
        };
      }

      const generationConfig: Record<string, unknown> = {};
      if (req.temperature !== undefined) {
        generationConfig.temperature = req.temperature;
      }
      const validMaxTokens = asPositiveInt(req.maxTokens);
      if (validMaxTokens !== undefined) {
        generationConfig.maxOutputTokens = validMaxTokens;
      }
      if (Object.keys(generationConfig).length > 0) {
        body.generationConfig = generationConfig;
      }

      const toolsList: Array<Record<string, unknown>> = [];
      if (hasTools && req.tools) {
        toolsList.push({
          functionDeclarations: serializeGeminiFunctionDeclarations(req.tools),
        });
      }
      if (includeGoogleSearch) {
        toolsList.push({ google_search: {} });
      }
      if (toolsList.length > 0) {
        body.tools = toolsList;
      }
      if (hasTools && req.toolChoice !== undefined) {
        body.toolConfig = serializeGeminiToolConfig(req.toolChoice);
      }

      return body;
    };

    let fetched = await executeStreamingFetch({
      targetUrl,
      headers,
      body: buildRequestBody(wantsGoogleSearch),
      runtime,
      signal: req.signal,
      secretsToRedact: secrets,
    });

    // Some Gemini endpoints reject mixing `functionDeclarations` and `google_search` in the
    // same request. Retry ONCE cleanly with `functionDeclarations` alone so tool calling works.
    if (
      !fetched.ok &&
      hasTools &&
      wantsGoogleSearch &&
      !req.signal.aborted &&
      isGeminiMixedToolsHttpError(fetched)
    ) {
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
        body: buildRequestBody(false),
        runtime: retryRuntime,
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
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let cacheReadInputTokens: number | undefined;
    let nextToolIndex = 0;
    let sawFunctionCall = false;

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

        if (isPlainRecord(payload.error)) {
          const mapped = mapGeminiError(payload.error);
          const rawMsg =
            typeof payload.error.message === "string"
              ? payload.error.message
              : "Gemini streaming error";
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

        if (Array.isArray(payload.candidates) && payload.candidates.length > 0) {
          const candidate = payload.candidates[0];
          if (isPlainRecord(candidate)) {
            if (isPlainRecord(candidate.content) && Array.isArray(candidate.content.parts)) {
              for (const part of candidate.content.parts) {
                if (!isPlainRecord(part)) {
                  continue;
                }
                if (typeof part.text === "string" && part.text.length > 0) {
                  if (part.thought === true) {
                    yield { type: "thinking", text: part.text };
                  } else {
                    yield { type: "delta", text: part.text };
                  }
                }
                if (
                  isPlainRecord(part.functionCall) &&
                  typeof part.functionCall.name === "string" &&
                  part.functionCall.name.trim().length > 0
                ) {
                  const fc = part.functionCall;
                  const fcName = part.functionCall.name;
                  const toolIndex = nextToolIndex;
                  nextToolIndex += 1;
                  const callId =
                    typeof fc.id === "string" && fc.id.trim().length > 0
                      ? fc.id.trim()
                      : `gemini_call_${req.requestId}_${toolIndex}`;
                  const argsObj = isPlainRecord(fc.args)
                    ? stripPrototypePollutionKeys(fc.args)
                    : {};
                  const argumentsJson = JSON.stringify(argsObj);
                  const thoughtSignature =
                    typeof part.thoughtSignature === "string" && part.thoughtSignature.length > 0
                      ? part.thoughtSignature
                      : typeof part.thought_signature === "string" &&
                          part.thought_signature.length > 0
                        ? part.thought_signature
                        : undefined;

                  sawFunctionCall = true;
                  yield {
                    type: "tool_call_start",
                    id: callId,
                    name: fcName,
                    index: toolIndex,
                  };
                  const call: ToolCallRequest = {
                    id: callId,
                    name: fcName,
                    argumentsJson,
                    arguments: argsObj,
                    ...(thoughtSignature !== undefined ? { thoughtSignature } : {}),
                  };
                  yield {
                    type: "tool_call_done",
                    call,
                    index: toolIndex,
                  };
                }
              }
            }
            if (candidate.finishReason === "MAX_TOKENS") {
              finishReason = "length";
            }
          }
        }

        if (isPlainRecord(payload.usageMetadata)) {
          const parsedInput = asNonNegativeInt(payload.usageMetadata.promptTokenCount);
          if (parsedInput !== undefined) {
            inputTokens = parsedInput;
          }
          const parsedOutput = asNonNegativeInt(payload.usageMetadata.candidatesTokenCount);
          if (parsedOutput !== undefined) {
            outputTokens = parsedOutput;
          }
          const parsedCacheRead = asNonNegativeInt(payload.usageMetadata.cachedContentTokenCount);
          if (parsedCacheRead !== undefined) {
            cacheReadInputTokens = parsedCacheRead;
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

    if (sawFunctionCall && finishReason === "stop") {
      finishReason = "tool_calls";
    }

    if (
      inputTokens !== undefined ||
      outputTokens !== undefined ||
      cacheReadInputTokens !== undefined
    ) {
      yield {
        type: "usage",
        ...(inputTokens !== undefined ? { inputTokens } : {}),
        ...(outputTokens !== undefined ? { outputTokens } : {}),
        ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
      };
    }

    yield { type: "done", finishReason };
  }
}
