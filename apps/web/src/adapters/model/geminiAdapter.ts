import type {
  AdapterRuntimeContext,
  ModelAdapter,
  StreamChunk,
  StreamErrorCode,
  StreamRequest,
} from "@adhd-brainstorm/shared";
import {
  asNonNegativeInt,
  asPositiveInt,
  executeStreamingFetch,
  mapThrownErrorToStreamError,
  normalizeBaseUrl,
  sanitizeErrorMessage,
} from "./common.js";
import { parseSseStream } from "./sseParser.js";

export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com";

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

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    };
    if (secret && secret.trim().length > 0) {
      // Pass API key via header rather than URL query param to prevent URL/log leakage.
      headers["x-goog-api-key"] = secret.trim();
    }

    const systemParts: string[] = [];
    const contents: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];

    for (const msg of req.messages) {
      if (msg.role === "system") {
        if (msg.content.trim().length > 0) {
          systemParts.push(msg.content);
        }
      } else {
        const geminiRole: "user" | "model" = msg.role === "assistant" ? "model" : "user";
        const previousTurn = contents[contents.length - 1];
        if (previousTurn && previousTurn.role === geminiRole) {
          previousTurn.parts.push({ text: msg.content });
        } else {
          contents.push({
            role: geminiRole,
            parts: [{ text: msg.content }],
          });
        }
      }
    }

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

    const fetched = await executeStreamingFetch({
      targetUrl,
      headers,
      body,
      runtime,
      signal: req.signal,
      secretsToRedact: secrets,
    });

    if (!fetched.ok) {
      yield fetched.errorChunk;
      return;
    }

    yield { type: "start", model, startedAt: Date.now() };

    let finishReason: "stop" | "length" | "aborted" = "stop";
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let cacheReadInputTokens: number | undefined;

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
          yield {
            type: "error",
            code: mapped.code,
            message: sanitizeErrorMessage(rawMsg, secrets),
            retryable: mapped.retryable,
          };
          return;
        }

        if (Array.isArray(payload.candidates) && payload.candidates.length > 0) {
          const candidate = payload.candidates[0];
          if (isPlainRecord(candidate)) {
            if (isPlainRecord(candidate.content) && Array.isArray(candidate.content.parts)) {
              for (const part of candidate.content.parts) {
                if (isPlainRecord(part) && typeof part.text === "string" && part.text.length > 0) {
                  if (part.thought === true) {
                    yield { type: "thinking", text: part.text };
                  } else {
                    yield { type: "delta", text: part.text };
                  }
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
