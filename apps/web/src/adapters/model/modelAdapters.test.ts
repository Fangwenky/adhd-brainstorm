import {
  type AdapterRuntimeContext,
  AGENT_TOOL_DEFINITIONS,
  isStreamChunk,
  type ProviderProfile,
  type StreamChunk,
  type StreamRequest,
  type ToolDefinition,
} from "@adhd-brainstorm/shared";
import { describe, expect, it } from "vitest";
import { MemoryStorage } from "../memoryStorage.js";
import {
  ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA,
  ANTHROPIC_WEB_SEARCH_TOOL_TYPE,
  AnthropicAdapter,
} from "./anthropicAdapter.js";
import {
  asNonNegativeInt,
  DIRECT_CORS_FAILED_ERROR_MESSAGE,
  executeStreamingFetch,
  isRemoteHttpsProxyEligible,
  LOCAL_MODEL_UNREACHABLE_ERROR_MESSAGE,
  PROXY_AUTH_REQUIRED_ERROR_MESSAGE,
  PROXY_UNREACHABLE_ERROR_MESSAGE,
  type ProxyStreamEnvelope,
  readSafeErrorBody,
  resolveProxyUrl,
  sanitizeErrorMessage,
  shouldDefaultUseProxyForUrl,
} from "./common.js";
import { GeminiAdapter, sanitizeGeminiSchema } from "./geminiAdapter.js";
import { OpenAICompatAdapter } from "./openaiCompatAdapter.js";
import {
  beginOpenRouterOAuth,
  derivePkceCodeChallengeS256,
  handleOpenRouterOAuthCallback,
  OPENROUTER_API_BASE_URL,
  OPENROUTER_KEY_EXCHANGE_URL,
  OPENROUTER_PKCE_STORAGE_KEY,
  OPENROUTER_PKCE_TTL_MS,
  OPENROUTER_PKCE_VERIFIER_LENGTH,
  OpenRouterOAuthAdapter,
  OpenRouterOAuthError,
  type PkceSessionStorage,
} from "./openRouterOAuth.js";
import { parseSseStream, type SseEvent } from "./sseParser.js";
import {
  createIncrementalJsonArrayExtractor,
  extractPartialStringField,
  isToolsUnsupportedErrorMessage,
  isToolsUnsupportedHttpError,
  MAX_INCREMENTAL_ARRAY_ITEM_CHARS,
  MAX_INCREMENTAL_ARRAY_KEY_CHARS,
  safeParseToolArguments,
} from "./toolStreamParser.js";

function streamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = chunks[index];
      index += 1;
      if (next !== undefined) {
        controller.enqueue(next);
      } else {
        controller.close();
      }
    },
  });
}

function sseResponse(lines: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const payload = encoder.encode(lines.join(""));
  return new Response(streamFromChunks([payload]), {
    status,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

function makeProfile(overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    id: "prof-1",
    name: "Test Provider",
    adapterKind: "openai_compat",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-reasoner",
    config: {},
    encryptedSecret: null,
    syncScope: "cloud",
    createdAt: 1_000,
    updatedAt: 1_000,
    deletedAt: null,
    ...overrides,
  };
}

function makeRequest(overrides: Partial<StreamRequest> = {}): StreamRequest {
  return {
    requestId: "req-1",
    nodeId: "node-1",
    profileId: "prof-1",
    model: "deepseek-reasoner",
    messages: [
      { role: "system", content: "You are concise." },
      { role: "user", content: "Explain DAGs." },
      { role: "assistant", content: "A directed acyclic graph has no cycles." },
      { role: "user", content: "Give one example." },
    ],
    signal: new AbortController().signal,
    ...overrides,
  };
}

async function collectChunks(iterable: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const out: StreamChunk[] = [];
  for await (const chunk of iterable) {
    expect(isStreamChunk(chunk)).toBe(true);
    out.push(chunk);
  }
  return out;
}

class MemoryPkceSessionStorage implements PkceSessionStorage {
  readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

describe("sseParser", () => {
  it("decodes multi-byte UTF-8 Chinese and emoji characters split mid-codepoint across chunks", async () => {
    const encoder = new TextEncoder();
    const raw = encoder.encode("event: message\ndata: 你好世界🚀并行思维\n\n");
    // Split every 2 bytes so every 3-byte CJK character and 4-byte emoji is cut mid-codepoint!
    const splitChunks: Uint8Array[] = [];
    for (let i = 0; i < raw.length; i += 2) {
      splitChunks.push(raw.slice(i, i + 2));
    }

    const events: SseEvent[] = [];
    for await (const ev of parseSseStream(streamFromChunks(splitChunks))) {
      events.push(ev);
    }

    expect(events).toEqual([{ event: "message", data: "你好世界🚀并行思维" }]);
  });

  it("handles CRLF, LF, chunk-split CRLF, comments, multi-line data, event names, and [DONE]", async () => {
    const encoder = new TextEncoder();
    // Deliberately split \r and \n across chunks
    const chunks = [
      encoder.encode(": keep-alive comment\r"),
      encoder.encode("\nevent: custom\r\ndata: line 1\r\ndata: line 2\r\n\r\n"),
      encoder.encode("data: before-done\n\ndata: [DONE]\n\ndata: after-done-ignored\n\n"),
    ];

    const events: SseEvent[] = [];
    for await (const ev of parseSseStream(streamFromChunks(chunks))) {
      events.push(ev);
    }

    expect(events).toEqual([
      { event: "custom", data: "line 1\nline 2" },
      { event: "message", data: "before-done" },
    ]);
  });

  it("immediately cancels underlying ReadableStream reader when AbortSignal fires", async () => {
    const controller = new AbortController();
    let cancelled = false;
    const encoder = new TextEncoder();
    let emittedFirst = false;

    const hangingStream = new ReadableStream<Uint8Array>({
      pull(streamCtrl) {
        if (!emittedFirst) {
          emittedFirst = true;
          streamCtrl.enqueue(encoder.encode("data: first\n\n"));
        }
        // Intentionally never enqueue a second chunk or close until cancelled
      },
      cancel() {
        cancelled = true;
      },
    });

    const received: SseEvent[] = [];
    const readerTask = (async () => {
      for await (const ev of parseSseStream(hangingStream, { signal: controller.signal })) {
        received.push(ev);
        if (received.length === 1) {
          // Abort while waiting for the next hanging read
          setTimeout(() => controller.abort(), 5);
        }
      }
    })();

    await readerTask;
    expect(received).toEqual([{ event: "message", data: "first" }]);
    expect(cancelled).toBe(true);
  });
});

describe("Native ModelAdapters (OpenAI-compat, Anthropic, Gemini) & Worker Proxy", () => {
  it("OpenAICompatAdapter supports custom Base URL, reasoning_content -> thinking, delta, usage, and done", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const fetchMock: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        'data: {"choices":[{"delta":{"reasoning_content":"Let me think... "}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"Git commit history"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":" is a DAG."},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":18}}\n\n',
        "data: [DONE]\n\n",
      ]);
    };

    const adapter = new OpenAICompatAdapter();
    const runtime: AdapterRuntimeContext = {
      profile: makeProfile({ baseUrl: "https://api.deepseek.com/v1/" }),
      resolveSecret: async () => "sk-deepseek-secret",
      fetchImpl: fetchMock,
    };

    const chunks = await collectChunks(adapter.stream(makeRequest(), runtime));

    expect(capturedUrl).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(capturedHeaders.Authorization).toBe("Bearer sk-deepseek-secret");
    expect(capturedBody.stream).toBe(true);
    expect(capturedBody.model).toBe("deepseek-reasoner");

    expect(chunks.map((c) => c.type)).toEqual([
      "start",
      "thinking",
      "delta",
      "delta",
      "usage",
      "done",
    ]);
    expect(chunks[1]).toEqual({ type: "thinking", text: "Let me think... " });
    expect(chunks[2]).toEqual({ type: "delta", text: "Git commit history" });
    expect(chunks[3]).toEqual({ type: "delta", text: " is a DAG." });
    expect(chunks[4]).toEqual({ type: "usage", inputTokens: 42, outputTokens: 18 });
    expect(chunks[5]).toEqual({ type: "done", finishReason: "stop" });
  });

  it("AnthropicAdapter extracts top-level system, sends anthropic-version, and parses text/thinking deltas & usage", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const fetchMock: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":100}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"Checking graph..."}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Build pipelines are DAGs."}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":27}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    };

    const adapter = new AnthropicAdapter();
    const runtime: AdapterRuntimeContext = {
      profile: makeProfile({
        adapterKind: "anthropic",
        baseUrl: "https://api.anthropic.com",
        defaultModel: "claude-sonnet-4-5",
      }),
      resolveSecret: async () => "sk-ant-secret",
      fetchImpl: fetchMock,
    };

    const chunks = await collectChunks(
      adapter.stream(makeRequest({ model: "claude-sonnet-4-5" }), runtime),
    );

    expect(capturedUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(capturedHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(capturedHeaders["x-api-key"]).toBe("sk-ant-secret");
    // Default enablePromptCache emits cache_control breakpoints on system block array AND messages[length - 2]
    expect(capturedBody.system).toEqual([
      {
        type: "text",
        text: "You are concise.",
        cache_control: { type: "ephemeral" },
      },
    ]);
    const sentMessages = capturedBody.messages as Array<{ role: string; content: unknown }>;
    expect(sentMessages.every((m) => m.role !== "system")).toBe(true);
    expect(sentMessages).toHaveLength(3);
    expect(sentMessages[1]).toEqual({
      role: "assistant",
      content: [
        {
          type: "text",
          text: "A directed acyclic graph has no cycles.",
          cache_control: { type: "ephemeral" },
        },
      ],
    });

    expect(chunks.map((c) => c.type)).toEqual(["start", "thinking", "delta", "usage", "done"]);
    expect(chunks[1]).toEqual({ type: "thinking", text: "Checking graph..." });
    expect(chunks[2]).toEqual({ type: "delta", text: "Build pipelines are DAGs." });
    expect(chunks[3]).toEqual({ type: "usage", inputTokens: 100, outputTokens: 27 });
    expect(chunks[4]).toEqual({ type: "done", finishReason: "stop" });
  });

  it("GeminiAdapter maps assistant -> model, system -> systemInstruction, x-goog-api-key header, parts & usageMetadata", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const fetchMock: typeof fetch = async (input, init) => {
      capturedUrl = String(input);
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Step 1...","thought":true},{"text":"Task scheduling"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":" forms a DAG."}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":55,"candidatesTokenCount":12}}\n\n',
      ]);
    };

    const adapter = new GeminiAdapter();
    const runtime: AdapterRuntimeContext = {
      profile: makeProfile({
        adapterKind: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        defaultModel: "gemini-2.5-flash",
      }),
      resolveSecret: async () => "AIza-gemini-secret",
      fetchImpl: fetchMock,
    };

    const chunks = await collectChunks(
      adapter.stream(makeRequest({ model: "gemini-2.5-flash" }), runtime),
    );

    expect(capturedUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    expect(capturedUrl).not.toContain("AIza-gemini-secret");
    expect(capturedHeaders["x-goog-api-key"]).toBe("AIza-gemini-secret");
    expect(capturedBody.systemInstruction).toEqual({
      parts: [{ text: "You are concise." }],
    });
    expect(capturedBody.contents).toEqual([
      { role: "user", parts: [{ text: "Explain DAGs." }] },
      { role: "model", parts: [{ text: "A directed acyclic graph has no cycles." }] },
      { role: "user", parts: [{ text: "Give one example." }] },
    ]);

    expect(chunks.map((c) => c.type)).toEqual([
      "start",
      "thinking",
      "delta",
      "delta",
      "usage",
      "done",
    ]);
    expect(chunks[1]).toEqual({ type: "thinking", text: "Step 1..." });
    expect(chunks[2]).toEqual({ type: "delta", text: "Task scheduling" });
    expect(chunks[3]).toEqual({ type: "delta", text: " forms a DAG." });
    expect(chunks[4]).toEqual({ type: "usage", inputTokens: 55, outputTokens: 12 });
    expect(chunks[5]).toEqual({ type: "done", finishReason: "stop" });
  });

  it("maps HTTP/network/CORS/abort errors to StreamErrorCode and NEVER leaks API keys", async () => {
    const secretKey = "sk-top-secret-never-echo-999";
    const adapter = new OpenAICompatAdapter();

    // 401 with upstream echoing the secret back in error text
    const authChunks = await collectChunks(
      adapter.stream(makeRequest(), {
        profile: makeProfile(),
        resolveSecret: async () => secretKey,
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: { message: `Invalid key ${secretKey}` } }), {
            status: 401,
          }),
      }),
    );
    expect(authChunks).toHaveLength(1);
    expect(authChunks[0]).toMatchObject({ type: "error", code: "AUTH_FAILED", retryable: false });
    if (authChunks[0]?.type === "error") {
      expect(authChunks[0].message).not.toContain(secretKey);
      expect(authChunks[0].message).toContain("[REDACTED]");
    }

    // 429 Rate Limited
    const rateChunks = await collectChunks(
      adapter.stream(makeRequest(), {
        profile: makeProfile(),
        resolveSecret: async () => secretKey,
        fetchImpl: async () => new Response("Too Many Requests", { status: 429 }),
      }),
    );
    expect(rateChunks[0]).toMatchObject({ type: "error", code: "RATE_LIMITED", retryable: true });

    // CORS blocked
    const corsChunks = await collectChunks(
      adapter.stream(makeRequest(), {
        profile: makeProfile(),
        resolveSecret: async () => secretKey,
        fetchImpl: async () => {
          throw new TypeError("Blocked by CORS policy: No Access-Control-Allow-Origin header");
        },
      }),
    );
    expect(corsChunks[0]).toMatchObject({ type: "error", code: "CORS_BLOCKED", retryable: false });

    // Network failure
    const netChunks = await collectChunks(
      adapter.stream(makeRequest(), {
        profile: makeProfile(),
        resolveSecret: async () => secretKey,
        fetchImpl: async () => {
          throw new TypeError(`Network error contacting ${secretKey}`);
        },
      }),
    );
    expect(netChunks[0]).toMatchObject({ type: "error", code: "NETWORK_ERROR", retryable: true });
    if (netChunks[0]?.type === "error") {
      expect(netChunks[0].message).not.toContain(secretKey);
    }

    // Aborted before start
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    const abortChunks = await collectChunks(
      adapter.stream(makeRequest({ signal: abortCtrl.signal }), {
        profile: makeProfile(),
        resolveSecret: async () => secretKey,
        fetchImpl: async () => sseResponse([]),
      }),
    );
    expect(abortChunks[0]).toMatchObject({ type: "error", code: "ABORTED", retryable: false });
  });

  it("routes through Worker /api/proxy/stream with { targetUrl, method, headers, body } envelope and zero key leakage", async () => {
    const secretKey = "sk-ant-proxy-secret-777";
    let capturedProxyUrl = "";
    let capturedProxyHeaders: Record<string, string> = {};
    const capturedEnvelopes: ProxyStreamEnvelope[] = [];

    const adapter = new AnthropicAdapter();
    const runtime: AdapterRuntimeContext = {
      profile: makeProfile({
        adapterKind: "anthropic",
        baseUrl: "https://api.anthropic.com",
        defaultModel: "claude-sonnet-4-5",
        config: { useProxy: true },
      }),
      proxyUrl: "/api/proxy/stream",
      authToken: "desktop-session-token-123",
      resolveSecret: async () => secretKey,
      fetchImpl: async (input, init) => {
        capturedProxyUrl = String(input);
        capturedProxyHeaders = (init?.headers ?? {}) as Record<string, string>;
        capturedEnvelopes.push(JSON.parse(String(init?.body)) as ProxyStreamEnvelope);
        return sseResponse([
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Proxied OK"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      },
    };

    const chunks = await collectChunks(
      adapter.stream(makeRequest({ model: "claude-sonnet-4-5" }), runtime),
    );

    const capturedEnvelope = capturedEnvelopes[0];
    expect(capturedProxyUrl).toBe("/api/proxy/stream");
    expect(capturedProxyHeaders.Authorization).toBe("Bearer desktop-session-token-123");
    expect(capturedEnvelope).toBeDefined();
    expect(capturedEnvelope?.method).toBe("POST");
    expect(capturedEnvelope?.targetUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(capturedEnvelope?.headers["x-api-key"]).toBe(secretKey);
    expect(capturedEnvelope?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(chunks.some((c) => c.type === "delta" && c.text === "Proxied OK")).toBe(true);

    // Proxy error must NEVER leak user API key or session authToken
    const errChunks = await collectChunks(
      adapter.stream(makeRequest({ model: "claude-sonnet-4-5" }), {
        ...runtime,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ error: `Proxy rejected ${secretKey} / desktop-session-token-123` }),
            { status: 502 },
          ),
      }),
    );
    expect(errChunks[0]).toMatchObject({ type: "error", code: "PROVIDER_ERROR", retryable: true });
    if (errChunks[0]?.type === "error") {
      expect(errChunks[0].message).not.toContain(secretKey);
      expect(errChunks[0].message).not.toContain("desktop-session-token-123");
    }
  });

  it("merges consecutive same-role turns in GeminiAdapter and AnthropicAdapter without sending adjacent user turns", async () => {
    let geminiBody: Record<string, unknown> = {};
    let anthropicBody: Record<string, unknown> = {};

    const consecutiveMessages: StreamRequest["messages"] = [
      { role: "system", content: "System rule." },
      { role: "user", content: "Parent note context A" },
      { role: "user", content: "Parent branch B" },
      { role: "assistant", content: "First reply" },
      { role: "assistant", content: "Second reply part" },
      { role: "user", content: "Follow-up prompt 1" },
      { role: "user", content: "Follow-up prompt 2" },
    ];

    const gemini = new GeminiAdapter();
    await collectChunks(
      gemini.stream(makeRequest({ model: "gemini-2.5-flash", messages: consecutiveMessages }), {
        profile: makeProfile({
          adapterKind: "gemini",
          baseUrl: "https://generativelanguage.googleapis.com",
          defaultModel: "gemini-2.5-flash",
        }),
        resolveSecret: async () => "AIza-test",
        fetchImpl: async (_input, init) => {
          geminiBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return sseResponse([
            'data: {"candidates":[{"content":{"parts":[{"text":"OK"}]},"finishReason":"STOP"}]}\n\n',
          ]);
        },
      }),
    );

    expect(geminiBody.contents).toEqual([
      { role: "user", parts: [{ text: "Parent note context A" }, { text: "Parent branch B" }] },
      { role: "model", parts: [{ text: "First reply" }, { text: "Second reply part" }] },
      { role: "user", parts: [{ text: "Follow-up prompt 1" }, { text: "Follow-up prompt 2" }] },
    ]);

    const anthropic = new AnthropicAdapter();
    await collectChunks(
      anthropic.stream(makeRequest({ model: "claude-sonnet-4-5", messages: consecutiveMessages }), {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.anthropic.com",
          defaultModel: "claude-sonnet-4-5",
        }),
        resolveSecret: async () => "sk-ant-test",
        fetchImpl: async (_input, init) => {
          anthropicBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return sseResponse([
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"OK"}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          ]);
        },
      }),
    );

    expect(anthropicBody.messages).toEqual([
      { role: "user", content: "Parent note context A\n\nParent branch B" },
      {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "First reply\n\nSecond reply part",
            cache_control: { type: "ephemeral" },
          },
        ],
      },
      { role: "user", content: "Follow-up prompt 1\n\nFollow-up prompt 2" },
    ]);
  });

  it("resolveProxyUrl respects profile.config.useProxy === false for local Ollama even with global proxyUrl, and preserves cookies on blank authToken", async () => {
    const ollamaRuntime: AdapterRuntimeContext = {
      profile: makeProfile({
        baseUrl: "http://127.0.0.1:11434/v1",
        defaultModel: "llama3.2",
        config: { useProxy: false },
      }),
      proxyUrl: "/api/proxy/stream",
    };
    expect(resolveProxyUrl(ollamaRuntime)).toBeNull();
    expect(resolveProxyUrl(ollamaRuntime, true)).toBe("/api/proxy/stream");

    const undefinedUseProxyRuntime: AdapterRuntimeContext = {
      profile: makeProfile({
        baseUrl: "http://127.0.0.1:11434/v1",
        defaultModel: "llama3.2",
        config: {},
      }),
      proxyUrl: "/api/proxy/stream",
    };
    expect(resolveProxyUrl(undefinedUseProxyRuntime)).toBeNull();

    // Verify OpenAICompatAdapter connects directly to local Ollama instead of proxy
    let directUrl = "";
    const adapter = new OpenAICompatAdapter();
    await collectChunks(
      adapter.stream(makeRequest({ model: "llama3.2" }), {
        ...ollamaRuntime,
        fetchImpl: async (input) => {
          directUrl = String(input);
          return sseResponse([
            'data: {"choices":[{"delta":{"content":"Local OK"}}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );
    expect(directUrl).toBe("http://127.0.0.1:11434/v1/chat/completions");

    // Verify blank/whitespace authToken preserves credentials: "include" (same-origin cookies)
    let capturedCredentials: RequestCredentials | undefined;
    let capturedHeaders: Record<string, string> = {};
    await collectChunks(
      adapter.stream(makeRequest(), {
        profile: makeProfile({ config: { useProxy: true } }),
        proxyUrl: "/api/proxy/stream",
        authToken: "   \t  ",
        fetchImpl: async (_input, init) => {
          capturedCredentials = init?.credentials;
          capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
          return sseResponse([
            'data: {"choices":[{"delta":{"content":"Cookie OK"}}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );
    expect(capturedCredentials).toBe("include");
    expect(capturedHeaders.Authorization).toBeUndefined();

    // Verify cross-origin proxyUrl WITHOUT authToken uses credentials: "omit" (never leaks cookies)
    let crossOriginCreds: RequestCredentials | undefined;
    await collectChunks(
      adapter.stream(makeRequest(), {
        profile: makeProfile({ config: { useProxy: true } }),
        proxyUrl: "https://other-worker.example.com/api/proxy/stream",
        fetchImpl: async (_input, init) => {
          crossOriginCreds = init?.credentials;
          return sseResponse([
            'data: {"choices":[{"delta":{"content":"Cross-Origin Omit OK"}}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );
    expect(crossOriginCreds).toBe("omit");
  });

  it("redacts whitespace-padded & URL-encoded secrets and redacts before 500-char truncation in readSafeErrorBody", async () => {
    const paddedSecret = "  sk-secret+key/value=123  ";
    const trimmed = paddedSecret.trim();

    const sanitized = sanitizeErrorMessage(
      `raw=${paddedSecret} trimmed=${trimmed} encRaw=${encodeURIComponent(paddedSecret)} encTrim=${encodeURIComponent(trimmed)}`,
      [paddedSecret, "   ", "", null, undefined],
    );
    expect(sanitized).toBe(
      "raw=[REDACTED] trimmed=[REDACTED] encRaw=[REDACTED] encTrim=[REDACTED]",
    );
    expect(sanitized).not.toContain("sk-secret");

    // Secret straddling the 500-char boundary must be redacted BEFORE truncation
    const prefix = "x".repeat(492);
    const bodyText = `${prefix}${trimmed}trailing-text`;
    const safeBody = await readSafeErrorBody(new Response(bodyText, { status: 500 }), [
      paddedSecret,
    ]);
    expect(safeBody).not.toContain("sk-secret");
    expect(safeBody).not.toContain("sk-sec");
    expect(safeBody).toContain("[REDAC");
  });
});

describe("OpenRouter PKCE OAuth (S256)", () => {
  it("generates a 64-char verifier whose SHA-256 base64url challenge matches authUrl, rejects CSRF state mismatch/missing, and exchanges valid callback into local_secrets only", async () => {
    const sessionStorage = new MemoryPkceSessionStorage();
    const storage = new MemoryStorage({ clientId: "client-oauth" });

    const started = await beginOpenRouterOAuth({
      callbackUrl: "https://brainstorm.example.workers.dev/oauth/openrouter",
      profileId: "openrouter-main",
      sessionStorage,
    });

    const storedRaw = sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY);
    expect(storedRaw).not.toBeNull();
    const stored = JSON.parse(storedRaw ?? "{}") as {
      state: string;
      codeVerifier: string;
      profileId: string;
    };

    expect(stored.codeVerifier).toHaveLength(OPENROUTER_PKCE_VERIFIER_LENGTH);
    expect(stored.codeVerifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
    const expectedChallenge = await derivePkceCodeChallengeS256(stored.codeVerifier);
    expect(started.codeChallenge).toBe(expectedChallenge);

    const parsedAuthUrl = new URL(started.authUrl);
    expect(parsedAuthUrl.origin).toBe("https://openrouter.ai");
    expect(parsedAuthUrl.pathname).toBe("/auth");
    expect(parsedAuthUrl.searchParams.get("code_challenge")).toBe(expectedChallenge);
    expect(parsedAuthUrl.searchParams.get("code_challenge_method")).toBe("S256");

    const embeddedCallback = new URL(parsedAuthUrl.searchParams.get("callback_url") ?? "");
    expect(embeddedCallback.searchParams.get("state")).toBe(started.state);

    let exchangeCalls = 0;
    const exchangeFetch: typeof fetch = async (input, init) => {
      exchangeCalls += 1;
      expect(String(input)).toBe(OPENROUTER_KEY_EXCHANGE_URL);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toEqual({
        code: "or-auth-code-xyz",
        code_verifier: stored.codeVerifier,
        code_challenge_method: "S256",
      });
      return new Response(JSON.stringify({ key: "sk-or-v1-scoped-oauth-key" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    // Reject missing state (CSRF guard) and immediately clear sessionStorage
    await expect(
      handleOpenRouterOAuthCallback({
        callbackUrlOrParams:
          "https://brainstorm.example.workers.dev/oauth/openrouter?code=or-auth-code-xyz",
        storage,
        sessionStorage,
        fetchImpl: exchangeFetch,
      }),
    ).rejects.toMatchObject({
      name: "OpenRouterOAuthError",
      code: "INVALID_STATE",
    });
    expect(sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY)).toBeNull();

    // Start fresh PKCE session and reject mismatched state (CSRF guard) + clear sessionStorage
    await beginOpenRouterOAuth({
      callbackUrl: "https://brainstorm.example.workers.dev/oauth/openrouter",
      profileId: "openrouter-main",
      sessionStorage,
    });
    await expect(
      handleOpenRouterOAuthCallback({
        callbackUrlOrParams:
          "https://brainstorm.example.workers.dev/oauth/openrouter?code=or-auth-code-xyz&state=forged-csrf-state",
        storage,
        sessionStorage,
        fetchImpl: exchangeFetch,
      }),
    ).rejects.toBeInstanceOf(OpenRouterOAuthError);
    expect(sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY)).toBeNull();
    expect(exchangeCalls).toBe(0);

    // Start fresh PKCE session for valid callback exchange into local_secrets only (0 outbox entries!)
    const validStart = await beginOpenRouterOAuth({
      callbackUrl: "https://brainstorm.example.workers.dev/oauth/openrouter",
      profileId: "openrouter-main",
      sessionStorage,
    });
    const validStored = JSON.parse(sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY) ?? "{}") as {
      codeVerifier: string;
    };
    const validExchangeFetch: typeof fetch = async (input, init) => {
      exchangeCalls += 1;
      expect(String(input)).toBe(OPENROUTER_KEY_EXCHANGE_URL);
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body).toEqual({
        code: "or-auth-code-xyz",
        code_verifier: validStored.codeVerifier,
        code_challenge_method: "S256",
      });
      return new Response(JSON.stringify({ key: "sk-or-v1-scoped-oauth-key" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    };

    const callbackUrl = `https://brainstorm.example.workers.dev/oauth/openrouter?state=${encodeURIComponent(validStart.state)}&code=or-auth-code-xyz`;
    const result = await handleOpenRouterOAuthCallback({
      callbackUrlOrParams: callbackUrl,
      storage,
      sessionStorage,
      fetchImpl: validExchangeFetch,
    });

    expect(result).toEqual({ profileId: "openrouter-main", apiKeyStored: true });
    expect(exchangeCalls).toBe(1);
    expect(await storage.getLocalSecret("openrouter-main")).toBe("sk-or-v1-scoped-oauth-key");
    expect(await storage.countOutbox()).toBe(0);
    // Ephemeral PKCE session cleared to prevent replay
    expect(sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY)).toBeNull();

    // Runtime OpenRouterOAuthAdapter reuses OpenAICompatAdapter targeting OpenRouter base URL
    let runtimeUrl = "";
    const oauthAdapter = new OpenRouterOAuthAdapter();
    const runtimeChunks = await collectChunks(
      oauthAdapter.stream(makeRequest({ model: "anthropic/claude-3.7-sonnet" }), {
        profile: makeProfile({
          id: "openrouter-main",
          adapterKind: "openrouter_oauth",
          baseUrl: "",
          defaultModel: "anthropic/claude-3.7-sonnet",
        }),
        resolveSecret: (id) => storage.getLocalSecret(id),
        fetchImpl: async (input) => {
          runtimeUrl = String(input);
          return sseResponse([
            'data: {"choices":[{"delta":{"content":"Via OpenRouter"}}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );

    expect(runtimeUrl).toBe(`${OPENROUTER_API_BASE_URL}/chat/completions`);
    expect(runtimeChunks.some((c) => c.type === "delta" && c.text === "Via OpenRouter")).toBe(true);
  });

  it("clears sessionStorage on MISSING_CODE & expired (>10m TTL), enforces https/loopback callback validation, and handles relative paths & invalid URLs", async () => {
    const sessionStorage = new MemoryPkceSessionStorage();
    const storage = new MemoryStorage({ clientId: "client-oauth-hardened" });

    // 1. MISSING_CODE clears sessionStorage immediately
    const s1 = await beginOpenRouterOAuth({
      callbackUrl: "http://localhost:5173/oauth/cb",
      profileId: "or-1",
      sessionStorage,
      now: () => 10_000,
    });
    expect(sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY)).not.toBeNull();
    await expect(
      handleOpenRouterOAuthCallback({
        callbackUrlOrParams: `http://localhost:5173/oauth/cb?state=${encodeURIComponent(s1.state)}`,
        storage,
        sessionStorage,
        now: () => 15_000,
      }),
    ).rejects.toMatchObject({ code: "MISSING_CODE" });
    expect(sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY)).toBeNull();

    // 2. Expired TTL (>10m) rejects and clears sessionStorage immediately
    const s2 = await beginOpenRouterOAuth({
      callbackUrl: "http://127.0.0.1:5173/oauth/cb",
      profileId: "or-1",
      sessionStorage,
      now: () => 10_000,
    });
    await expect(
      handleOpenRouterOAuthCallback({
        callbackUrlOrParams: `http://127.0.0.1:5173/oauth/cb?state=${encodeURIComponent(s2.state)}&code=late-code`,
        storage,
        sessionStorage,
        now: () => 10_000 + OPENROUTER_PKCE_TTL_MS + 1,
      }),
    ).rejects.toMatchObject({ code: "INVALID_STATE" });
    expect(sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY)).toBeNull();

    // 3. Rejects non-loopback http:// while allowing loopback http:// ([::1], localhost, 127.0.0.1) & https://
    await expect(
      beginOpenRouterOAuth({
        callbackUrl: "http://example.com/cb",
        profileId: "or-1",
        sessionStorage,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CALLBACK_URL" });

    await expect(
      beginOpenRouterOAuth({
        callbackUrl: "javascript:alert(1)",
        profileId: "or-1",
        sessionStorage,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CALLBACK_URL" });

    await expect(
      beginOpenRouterOAuth({
        callbackUrl: "http://[::invalid",
        profileId: "or-1",
        sessionStorage,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CALLBACK_URL" });

    // Rejects backslash protocol-relative trick ("/\\evil.com") in both start and callback
    await expect(
      beginOpenRouterOAuth({
        callbackUrl: "/\\evil.com/cb",
        baseOrigin: "https://app.example.dev",
        profileId: "or-1",
        sessionStorage,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CALLBACK_URL" });

    await expect(
      handleOpenRouterOAuthCallback({
        callbackUrlOrParams: "/\\evil.com/cb?state=abc&code=123",
        storage,
        sessionStorage,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CALLBACK_URL" });

    // IPv6 loopback allowed
    const ipv6Start = await beginOpenRouterOAuth({
      callbackUrl: "http://[::1]:5173/cb",
      profileId: "or-1",
      sessionStorage,
    });
    expect(ipv6Start.authUrl).toContain("http%3A%2F%2F%5B%3A%3A1%5D%3A5173%2Fcb");

    // Relative path resolved cleanly against baseOrigin and relative callback path parsed cleanly
    const relStart = await beginOpenRouterOAuth({
      callbackUrl: "/oauth/openrouter",
      baseOrigin: "https://app.example.dev",
      profileId: "or-rel",
      sessionStorage,
      now: () => 50_000,
    });
    expect(relStart.authUrl).toContain("https%3A%2F%2Fapp.example.dev%2Foauth%2Fopenrouter");

    const relResult = await handleOpenRouterOAuthCallback({
      callbackUrlOrParams: `/oauth/openrouter?state=${encodeURIComponent(relStart.state)}&code=rel-code`,
      storage,
      sessionStorage,
      now: () => 55_000,
      fetchImpl: async () =>
        new Response(JSON.stringify({ key: "sk-or-rel-key" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    });
    expect(relResult).toEqual({ profileId: "or-rel", apiKeyStored: true });
    expect(await storage.getLocalSecret("or-rel")).toBe("sk-or-rel-key");

    // Invalid URL passed to handleOpenRouterOAuthCallback throws typed INVALID_CALLBACK_URL
    await beginOpenRouterOAuth({
      callbackUrl: "https://app.example.dev/cb",
      profileId: "or-bad",
      sessionStorage,
    });
    await expect(
      handleOpenRouterOAuthCallback({
        callbackUrlOrParams: "http://[not-a-valid-url",
        storage,
        sessionStorage,
      }),
    ).rejects.toMatchObject({ code: "INVALID_CALLBACK_URL" });
    expect(sessionStorage.getItem(OPENROUTER_PKCE_STORAGE_KEY)).toBeNull();
  });
});

describe("Provider Prompt Caching Pass-Through & Cache Hit Telemetry (v0.2-M2)", () => {
  it("AnthropicAdapter emits dual ephemeral cache_control breakpoints by default, merges message_start + message_delta cache usage, and omits cache_control when enablePromptCache is false", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1200,"cache_read_input_tokens":950,"cache_creation_input_tokens":120}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Cached reply"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":44}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    };

    const adapter = new AnthropicAdapter();
    const runtime: AdapterRuntimeContext = {
      profile: makeProfile({
        adapterKind: "anthropic",
        baseUrl: "https://api.anthropic.com",
        defaultModel: "claude-sonnet-4-5",
      }),
      resolveSecret: async () => "sk-ant-cache",
      fetchImpl: fetchMock,
    };

    // 1. Default (enablePromptCache omitted -> true) with 3 turns (system + user + assistant + user)
    const defaultChunks = await collectChunks(
      adapter.stream(makeRequest({ model: "claude-sonnet-4-5" }), runtime),
    );
    expect(capturedBodies[0]?.system).toEqual([
      {
        type: "text",
        text: "You are concise.",
        cache_control: { type: "ephemeral" },
      },
    ]);
    const defaultMsgs = capturedBodies[0]?.messages as Array<{ role: string; content: unknown }>;
    expect(defaultMsgs).toHaveLength(3);
    expect(defaultMsgs[0]?.content).toBe("Explain DAGs.");
    expect(defaultMsgs[1]?.content).toEqual([
      {
        type: "text",
        text: "A directed acyclic graph has no cycles.",
        cache_control: { type: "ephemeral" },
      },
    ]);
    expect(defaultMsgs[2]?.content).toBe("Give one example.");
    expect(defaultChunks.find((c) => c.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 1200,
      outputTokens: 44,
      cacheReadInputTokens: 950,
      cacheCreationInputTokens: 120,
    });

    // 2. Short single-turn request (< 3 messages): marks system ONLY, leaves messages[0] plain string
    await collectChunks(
      adapter.stream(
        makeRequest({
          model: "claude-sonnet-4-5",
          messages: [
            { role: "system", content: "Sys" },
            { role: "user", content: "Root question" },
          ],
        }),
        runtime,
      ),
    );
    expect(capturedBodies[1]?.system).toEqual([
      { type: "text", text: "Sys", cache_control: { type: "ephemeral" } },
    ]);
    expect(capturedBodies[1]?.messages).toEqual([{ role: "user", content: "Root question" }]);

    // 3. enablePromptCache: false omits cache_control completely on both system and messages
    await collectChunks(
      adapter.stream(
        makeRequest({ model: "claude-sonnet-4-5", enablePromptCache: false }),
        runtime,
      ),
    );
    expect(capturedBodies[2]?.system).toBe("You are concise.");
    expect(capturedBodies[2]?.messages).toEqual([
      { role: "user", content: "Explain DAGs." },
      { role: "assistant", content: "A directed acyclic graph has no cycles." },
      { role: "user", content: "Give one example." },
    ]);
    expect(JSON.stringify(capturedBodies[2])).not.toContain("cache_control");
  });

  it("OpenAICompatAdapter parses OpenAI/OpenRouter cached_tokens AND DeepSeek prompt_cache_hit_tokens into cacheReadInputTokens", async () => {
    const adapter = new OpenAICompatAdapter();

    // OpenAI / OpenRouter format: usage.prompt_tokens_details.cached_tokens
    const openaiChunks = await collectChunks(
      adapter.stream(makeRequest({ model: "gpt-4o" }), {
        profile: makeProfile({ baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o" }),
        resolveSecret: async () => "sk-openai",
        fetchImpl: async () =>
          sseResponse([
            'data: {"choices":[{"delta":{"content":"OpenAI cached"}}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":800,"completion_tokens":35,"prompt_tokens_details":{"cached_tokens":640}}}\n\n',
            "data: [DONE]\n\n",
          ]),
      }),
    );
    expect(openaiChunks.find((c) => c.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 800,
      outputTokens: 35,
      cacheReadInputTokens: 640,
    });

    // DeepSeek format: usage.prompt_cache_hit_tokens
    const deepseekChunks = await collectChunks(
      adapter.stream(makeRequest({ model: "deepseek-chat" }), {
        profile: makeProfile({
          baseUrl: "https://api.deepseek.com/v1",
          defaultModel: "deepseek-chat",
        }),
        resolveSecret: async () => "sk-deepseek",
        fetchImpl: async () =>
          sseResponse([
            'data: {"choices":[{"delta":{"content":"DeepSeek cached"}}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":900,"completion_tokens":50,"prompt_cache_hit_tokens":720,"prompt_cache_miss_tokens":180}}\n\n',
            "data: [DONE]\n\n",
          ]),
      }),
    );
    expect(deepseekChunks.find((c) => c.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 900,
      outputTokens: 50,
      cacheReadInputTokens: 720,
    });
  });

  it("GeminiAdapter maintains byte-identical prefix serialization and parses usageMetadata.cachedContentTokenCount", async () => {
    const capturedBodies: string[] = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      capturedBodies.push(String(init?.body));
      return sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"Gemini cached answer."}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":1500,"candidatesTokenCount":60,"cachedContentTokenCount":1100}}\n\n',
      ]);
    };

    const adapter = new GeminiAdapter();
    const runtime: AdapterRuntimeContext = {
      profile: makeProfile({
        adapterKind: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        defaultModel: "gemini-2.5-pro",
      }),
      resolveSecret: async () => "AIza-test",
      fetchImpl: fetchMock,
    };

    const reqA = makeRequest({ model: "gemini-2.5-pro" });
    const reqB = makeRequest({
      model: "gemini-2.5-pro",
      messages: [
        { role: "system", content: "You are concise." },
        { role: "user", content: "Explain DAGs." },
        { role: "assistant", content: "A directed acyclic graph has no cycles." },
        { role: "user", content: "Give a second example." },
      ],
    });

    const chunksA = await collectChunks(adapter.stream(reqA, runtime));
    await collectChunks(adapter.stream(reqB, runtime));

    expect(chunksA.find((c) => c.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 1500,
      outputTokens: 60,
      cacheReadInputTokens: 1100,
    });

    // Byte-identical systemInstruction and shared ancestor contents prefix across sibling branches
    const parsedA = JSON.parse(capturedBodies[0] ?? "{}") as {
      systemInstruction: unknown;
      contents: unknown[];
    };
    const parsedB = JSON.parse(capturedBodies[1] ?? "{}") as {
      systemInstruction: unknown;
      contents: unknown[];
    };
    expect(JSON.stringify(parsedA.systemInstruction)).toBe(
      JSON.stringify(parsedB.systemInstruction),
    );
    expect(JSON.stringify(parsedA.contents.slice(0, 2))).toBe(
      JSON.stringify(parsedB.contents.slice(0, 2)),
    );
  });

  it("[PR12 R2 P1-6 & P2-8] sanitizes negative/NaN/float usage across all 3 adapters, chains OpenAI cached_tokens -> prompt_cache_hit_tokens, and omits stream_options when includeUsage: false", async () => {
    // 1. Anthropic: strips negative/NaN/string usage, floors floats, omits chunk when all invalid
    const antAdapter = new AnthropicAdapter();
    const antInvalidChunks = await collectChunks(
      antAdapter.stream(makeRequest({ model: "claude-sonnet-4-5" }), {
        profile: makeProfile({ adapterKind: "anthropic", defaultModel: "claude-sonnet-4-5" }),
        fetchImpl: async () =>
          sseResponse([
            'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":-10,"cache_read_input_tokens":-5}}}\n\n',
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":-1}}\n\n',
          ]),
      }),
    );
    expect(antInvalidChunks.find((c) => c.type === "usage")).toBeUndefined();

    const antFloatChunks = await collectChunks(
      antAdapter.stream(makeRequest({ model: "claude-sonnet-4-5" }), {
        profile: makeProfile({ adapterKind: "anthropic", defaultModel: "claude-sonnet-4-5" }),
        fetchImpl: async () =>
          sseResponse([
            'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":120.9,"cache_read_input_tokens":80.7,"cache_creation_input_tokens":-3}}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":45.4}}\n\n',
          ]),
      }),
    );
    expect(antFloatChunks.find((c) => c.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 120,
      outputTokens: 45,
      cacheReadInputTokens: 80,
    });

    // 2. OpenAI-compatible: sanitizes usage, chains cached_tokens -> prompt_cache_hit_tokens when primary is invalid or 0,
    //    and omits stream_options when includeUsage === false
    const oaiAdapter = new OpenAICompatAdapter();
    let capturedNoUsageBody: Record<string, unknown> | null = null;
    const oaiChainedChunks = await collectChunks(
      oaiAdapter.stream(makeRequest({ model: "gpt-4o" }), {
        profile: makeProfile({ config: { includeUsage: false } }),
        fetchImpl: async (_input, init) => {
          capturedNoUsageBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return sseResponse([
            'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":-5,"input_tokens":50.8,"completion_tokens":12.9,"prompt_tokens_details":{"cached_tokens":0},"prompt_cache_hit_tokens":32.6}}\n\n',
            'data: {"choices":[],"usage":{"prompt_tokens":-1,"completion_tokens":-2}}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );
    expect(capturedNoUsageBody).not.toBeNull();
    expect("stream_options" in (capturedNoUsageBody ?? {})).toBe(false);
    const oaiUsageChunks = oaiChainedChunks.filter((c) => c.type === "usage");
    expect(oaiUsageChunks).toHaveLength(1);
    expect(oaiUsageChunks[0]).toEqual({
      type: "usage",
      inputTokens: 50,
      outputTokens: 12,
      cacheReadInputTokens: 32,
    });

    // Also verify invalid primary cached_tokens (-9) falls back cleanly to prompt_cache_hit_tokens
    const oaiInvalidPrimaryChunks = await collectChunks(
      oaiAdapter.stream(makeRequest({ model: "gpt-4o" }), {
        profile: makeProfile(),
        fetchImpl: async () =>
          sseResponse([
            'data: {"choices":[],"usage":{"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":-9},"prompt_cache_hit_tokens":64}}\n\n',
            "data: [DONE]\n\n",
          ]),
      }),
    );
    expect(oaiInvalidPrimaryChunks.find((c) => c.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 100,
      cacheReadInputTokens: 64,
    });

    // 3. Gemini: strips negative usage and floors floats; omits chunk when all invalid
    const geminiAdapter = new GeminiAdapter();
    const geminiInvalidChunks = await collectChunks(
      geminiAdapter.stream(makeRequest({ model: "gemini-2.5-pro" }), {
        profile: makeProfile({ adapterKind: "gemini", defaultModel: "gemini-2.5-pro" }),
        fetchImpl: async () =>
          sseResponse([
            'data: {"candidates":[{"content":{"parts":[{"text":"hi"}]}}],"usageMetadata":{"promptTokenCount":-1,"candidatesTokenCount":-2,"cachedContentTokenCount":-3}}\n\n',
          ]),
      }),
    );
    expect(geminiInvalidChunks.find((c) => c.type === "usage")).toBeUndefined();

    const geminiFloatChunks = await collectChunks(
      geminiAdapter.stream(makeRequest({ model: "gemini-2.5-pro" }), {
        profile: makeProfile({ adapterKind: "gemini", defaultModel: "gemini-2.5-pro" }),
        fetchImpl: async () =>
          sseResponse([
            'data: {"candidates":[{"content":{"parts":[{"text":"hi"}]}}],"usageMetadata":{"promptTokenCount":210.8,"candidatesTokenCount":-4,"cachedContentTokenCount":99.9}}\n\n',
          ]),
      }),
    );
    expect(geminiFloatChunks.find((c) => c.type === "usage")).toEqual({
      type: "usage",
      inputTokens: 210,
      cacheReadInputTokens: 99,
    });
  });

  it("[PR12 R2 P1-7] AnthropicAdapter never attaches cache_control to empty/whitespace-only messages and walks backward to last non-empty history turn", async () => {
    const adapter = new AnthropicAdapter();
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      capturedBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return sseResponse([
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ]);
    };
    const runtime: AdapterRuntimeContext = {
      profile: makeProfile({ adapterKind: "anthropic", defaultModel: "claude-sonnet-4-5" }),
      resolveSecret: async () => "sk-ant-test",
      fetchImpl: fetchMock,
    };

    // Case 1: messages[length - 2] is whitespace-only -> walks backward to index 0 ("First turn")
    await collectChunks(
      adapter.stream(
        makeRequest({
          model: "claude-sonnet-4-5",
          messages: [
            { role: "system", content: "System" },
            { role: "user", content: "First turn" },
            { role: "assistant", content: "   \n\t  " },
            { role: "user", content: "Follow-up" },
          ],
        }),
        runtime,
      ),
    );
    const msgs1 = (capturedBodies[0]?.messages ?? []) as Array<{
      role: string;
      content: unknown;
    }>;
    expect(msgs1[0]?.content).toEqual([
      { type: "text", text: "First turn", cache_control: { type: "ephemeral" } },
    ]);
    // Empty/whitespace assistant turn MUST NOT carry cache_control
    expect(msgs1[1]?.content).toBe("   \n\t  ");

    // Case 2: ALL history turns before final user message are empty/whitespace -> skips message breakpoint cleanly
    await collectChunks(
      adapter.stream(
        makeRequest({
          model: "claude-sonnet-4-5",
          messages: [
            { role: "user", content: "   " },
            { role: "assistant", content: "" },
            { role: "user", content: "Real question" },
          ],
        }),
        runtime,
      ),
    );
    const msgs2 = (capturedBodies[1]?.messages ?? []) as Array<{
      role: string;
      content: unknown;
    }>;
    for (const msg of msgs2) {
      expect(typeof msg.content).toBe("string");
    }
  });

  it("[PR12 R3 P2-3] asNonNegativeInt normalizes -0 to +0", () => {
    const normalized = asNonNegativeInt(-0);
    expect(Object.is(normalized, 0)).toBe(true);
    expect(Object.is(normalized, -0)).toBe(false);
    expect(asNonNegativeInt(0)).toBe(0);
    expect(asNonNegativeInt(3.9)).toBe(3);
    expect(asNonNegativeInt(-1)).toBeUndefined();
    expect(asNonNegativeInt(Number.NaN)).toBeUndefined();
  });

  it("[v0.3.1] isRemoteHttpsProxyEligible and shouldDefaultUseProxyForUrl exclude loopback/private targets", () => {
    expect(isRemoteHttpsProxyEligible("https://api.minimaxi.com/anthropic")).toBe(true);
    expect(isRemoteHttpsProxyEligible("https://api.openai.com/v1")).toBe(true);
    expect(isRemoteHttpsProxyEligible("http://api.openai.com/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://localhost:8443/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://127.0.0.1:8443/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://10.0.0.1/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://192.168.1.50/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://172.16.0.1/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://172.31.255.254/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://169.254.169.254/latest")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://0.0.0.0/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://[::1]/v1")).toBe(false);
    expect(isRemoteHttpsProxyEligible("https://mybox.local/v1")).toBe(false);

    expect(shouldDefaultUseProxyForUrl("https://api.openai.com/v1", true)).toBe(true);
    expect(shouldDefaultUseProxyForUrl("https://api.openai.com/v1", false)).toBe(false);
    expect(shouldDefaultUseProxyForUrl("http://localhost:11434/v1", true)).toBe(false);
    expect(shouldDefaultUseProxyForUrl("http://127.0.0.1:11434/v1", true)).toBe(false);
    expect(shouldDefaultUseProxyForUrl("http://[::1]:11434/v1", true)).toBe(false);
    expect(shouldDefaultUseProxyForUrl("http://0.0.0.0:11434/v1", true)).toBe(false);
  });

  it("[v0.3.1] executeStreamingFetch transparently retries ONCE via fallbackProxyUrl on direct Failed to fetch and streams tokens cleanly", async () => {
    const secretKey = "sk-minimax-secret-999";
    const bearerToken = "owner-jwt-secret-888";
    const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

    const adapter = new OpenAICompatAdapter();
    const chunks = await collectChunks(
      adapter.stream(makeRequest({ model: "MiniMax-M1" }), {
        profile: makeProfile({
          baseUrl: "https://api.minimaxi.com/v1",
          defaultModel: "MiniMax-M1",
          config: { useProxy: false },
        }),
        fallbackProxyUrl: "/api/proxy/stream",
        authToken: bearerToken,
        resolveSecret: async () => secretKey,
        fetchImpl: async (input, init) => {
          const url = String(input);
          calls.push({ url, init });
          if (url === "https://api.minimaxi.com/v1/chat/completions") {
            throw new TypeError("Failed to fetch");
          }
          expect(url).toBe("/api/proxy/stream");
          const proxyHeaders = (init?.headers ?? {}) as Record<string, string>;
          expect(proxyHeaders.Authorization).toBe(`Bearer ${bearerToken}`);
          const envelope = JSON.parse(String(init?.body ?? "{}")) as ProxyStreamEnvelope;
          expect(envelope.targetUrl).toBe("https://api.minimaxi.com/v1/chat/completions");
          expect(envelope.headers.Authorization).toBe(`Bearer ${secretKey}`);
          return sseResponse([
            'data: {"choices":[{"delta":{"content":"Proxy fallback works!"}}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );

    expect(calls).toHaveLength(2);
    expect(calls[0]?.url).toBe("https://api.minimaxi.com/v1/chat/completions");
    expect(calls[1]?.url).toBe("/api/proxy/stream");
    expect(chunks.some((c) => c.type === "delta" && c.text === "Proxy fallback works!")).toBe(true);
    expect(chunks.at(-1)).toEqual({ type: "done", finishReason: "stop" });
  });

  it("[v0.3.1] executeStreamingFetch maps fallback 401 and unavailable/404 proxy to clear Chinese diagnostics with ZERO key leakage or raw Failed to fetch", async () => {
    const secretKey = "sk-secret-must-not-leak-abc";
    const authToken = "jwt-must-not-leak-xyz";

    // 1. Fallback proxy returns 401 -> exact Chinese auth/CORS guidance
    const authFail = await executeStreamingFetch({
      targetUrl: "https://api.minimaxi.com/anthropic/v1/messages",
      headers: { "x-api-key": secretKey },
      body: { model: "MiniMax-M1" },
      runtime: {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.minimaxi.com/anthropic",
          config: { useProxy: false },
        }),
        fallbackProxyUrl: "/api/proxy/stream",
        authToken,
        fetchImpl: async (input) => {
          if (String(input).startsWith("https://")) {
            throw new TypeError(`Failed to fetch with ${secretKey}`);
          }
          return new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        },
      },
      signal: new AbortController().signal,
      secretsToRedact: [secretKey, authToken],
    });
    expect(authFail.ok).toBe(false);
    if (!authFail.ok) {
      expect(authFail.errorChunk.code).toBe("AUTH_FAILED");
      expect(authFail.errorChunk.message).toBe(PROXY_AUTH_REQUIRED_ERROR_MESSAGE);
      expect(authFail.errorChunk.message).not.toContain("Failed to fetch");
      expect(authFail.errorChunk.message).not.toContain(secretKey);
      expect(authFail.errorChunk.message).not.toContain(authToken);
    }

    // 2. Fallback proxy returns 404 (static hosting) -> clear Chinese CORS/proxy guidance
    const static404 = await executeStreamingFetch({
      targetUrl: "https://api.minimaxi.com/anthropic/v1/messages",
      headers: { "x-api-key": secretKey },
      body: { model: "MiniMax-M1" },
      runtime: {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.minimaxi.com/anthropic",
          config: { useProxy: false },
        }),
        fallbackProxyUrl: "/api/proxy/stream",
        fetchImpl: async (input) => {
          if (String(input).startsWith("https://")) {
            throw new TypeError("Failed to fetch");
          }
          return new Response("Not Found", { status: 404 });
        },
      },
      signal: new AbortController().signal,
      secretsToRedact: [secretKey],
    });
    expect(static404.ok).toBe(false);
    if (!static404.ok) {
      expect(static404.errorChunk.message).toBe(DIRECT_CORS_FAILED_ERROR_MESSAGE);
      expect(static404.errorChunk.message).not.toContain("Failed to fetch");
      expect(static404.errorChunk.message).not.toContain(secretKey);
    }

    // 3. No fallbackProxyUrl available -> clear Chinese CORS/proxy guidance
    const noProxy = await executeStreamingFetch({
      targetUrl: "https://api.openai.com/v1/chat/completions",
      headers: { Authorization: `Bearer ${secretKey}` },
      body: { model: "gpt-4o-mini" },
      runtime: {
        profile: makeProfile({ config: { useProxy: false } }),
        fetchImpl: async () => {
          throw new TypeError("Failed to fetch");
        },
      },
      signal: new AbortController().signal,
      secretsToRedact: [secretKey],
    });
    expect(noProxy.ok).toBe(false);
    if (!noProxy.ok) {
      expect(noProxy.errorChunk.message).toBe(DIRECT_CORS_FAILED_ERROR_MESSAGE);
      expect(noProxy.errorChunk.message).not.toContain("Failed to fetch");
    }

    // 4. Loopback URL MUST NEVER retry via fallbackProxyUrl and never surface raw Failed to fetch
    const loopbackCalls: string[] = [];
    const loopbackFail = await executeStreamingFetch({
      targetUrl: "http://127.0.0.1:11434/v1/chat/completions",
      headers: {},
      body: { model: "llama3.2" },
      runtime: {
        profile: makeProfile({
          baseUrl: "http://127.0.0.1:11434/v1",
          config: { useProxy: false },
        }),
        fallbackProxyUrl: "/api/proxy/stream",
        fetchImpl: async (input) => {
          loopbackCalls.push(String(input));
          throw new TypeError("Failed to fetch");
        },
      },
      signal: new AbortController().signal,
      secretsToRedact: [],
    });
    expect(loopbackCalls).toEqual(["http://127.0.0.1:11434/v1/chat/completions"]);
    expect(loopbackFail.ok).toBe(false);
    if (!loopbackFail.ok) {
      expect(loopbackFail.errorChunk.message).toBe(LOCAL_MODEL_UNREACHABLE_ERROR_MESSAGE);
      expect(loopbackFail.errorChunk.message).not.toContain("Failed to fetch");
    }
  });

  it("[v0.3.1] AnthropicAdapter retries ONCE with plain-string system and zero cache_control on HTTP 400 and 422 across direct and proxy paths", async () => {
    const adapter = new AnthropicAdapter();

    // Case A: Direct fetch 400 -> compat retry succeeds with plain string system and plain messages
    const directPayloads: Array<Record<string, unknown>> = [];
    const directChunks = await collectChunks(
      adapter.stream(
        makeRequest({
          model: "MiniMax-M1",
          enablePromptCache: true,
          messages: [
            { role: "system", content: "You are concise." },
            { role: "user", content: "Turn 1" },
            { role: "assistant", content: "Reply 1" },
            { role: "user", content: "Turn 2" },
          ],
        }),
        {
          profile: makeProfile({
            adapterKind: "anthropic",
            baseUrl: "https://api.minimaxi.com/anthropic",
            defaultModel: "MiniMax-M1",
            config: { useProxy: false },
          }),
          resolveSecret: async () => "sk-ant-mm-direct",
          fetchImpl: async (_input, init) => {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            directPayloads.push(parsed);
            if (directPayloads.length === 1) {
              return new Response(
                JSON.stringify({ error: { message: "cache_control is not supported" } }),
                { status: 400, headers: { "Content-Type": "application/json" } },
              );
            }
            return sseResponse([
              'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Direct compat OK"}}\n\n',
              'event: message_stop\ndata: {"type":"message_stop"}\n\n',
            ]);
          },
        },
      ),
    );
    expect(directPayloads).toHaveLength(2);
    expect(Array.isArray(directPayloads[0]?.system)).toBe(true);
    expect(JSON.stringify(directPayloads[0])).toContain("cache_control");
    expect(typeof directPayloads[1]?.system).toBe("string");
    expect(directPayloads[1]?.system).toBe("You are concise.");
    expect(JSON.stringify(directPayloads[1])).not.toContain("cache_control");
    const retryMsgs = (directPayloads[1]?.messages ?? []) as Array<{ content: unknown }>;
    expect(retryMsgs.every((m) => typeof m.content === "string")).toBe(true);
    expect(directChunks.some((c) => c.type === "delta" && c.text === "Direct compat OK")).toBe(
      true,
    );

    // Case B: Transparent CORS fallback -> proxy returns 422 -> compat retry via proxy succeeds!
    const proxyUrls: string[] = [];
    const proxyBodies: Array<Record<string, unknown>> = [];
    const proxyChunks = await collectChunks(
      adapter.stream(
        makeRequest({
          model: "MiniMax-M1",
          enablePromptCache: true,
          messages: [
            { role: "system", content: "System prompt" },
            { role: "user", content: "Hello" },
          ],
        }),
        {
          profile: makeProfile({
            adapterKind: "anthropic",
            baseUrl: "https://api.minimaxi.com/anthropic",
            defaultModel: "MiniMax-M1",
            config: { useProxy: false },
          }),
          fallbackProxyUrl: "/api/proxy/stream",
          resolveSecret: async () => "sk-ant-mm-proxy",
          fetchImpl: async (input, init) => {
            const url = String(input);
            proxyUrls.push(url);
            if (url.startsWith("https://")) {
              throw new TypeError("Failed to fetch");
            }
            const env = JSON.parse(String(init?.body ?? "{}")) as ProxyStreamEnvelope;
            proxyBodies.push(env.body as Record<string, unknown>);
            if (proxyBodies.length === 1) {
              return new Response(
                JSON.stringify({ error: { message: "Unprocessable system array" } }),
                { status: 422, headers: { "Content-Type": "application/json" } },
              );
            }
            return sseResponse([
              'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Proxy 422 compat OK"}}\n\n',
              'event: message_stop\ndata: {"type":"message_stop"}\n\n',
            ]);
          },
        },
      ),
    );
    expect(proxyUrls).toEqual([
      "https://api.minimaxi.com/anthropic/v1/messages",
      "/api/proxy/stream",
      "/api/proxy/stream",
    ]);
    expect(proxyBodies).toHaveLength(2);
    expect(Array.isArray(proxyBodies[0]?.system)).toBe(true);
    expect(proxyBodies[1]?.system).toBe("System prompt");
    expect(JSON.stringify(proxyBodies[1])).not.toContain("cache_control");
    expect(proxyChunks.some((c) => c.type === "delta" && c.text === "Proxy 422 compat OK")).toBe(
      true,
    );
  });

  it("[v0.3.1 R2 P1-2] executeStreamingFetch distinguishes Worker proxy 401/404/405 from real upstream LLM errors across explicit and fallback proxy paths", async () => {
    const secretKey = "sk-ant-secret-key-xyz";

    // 1. Explicit useProxy=true with Worker requireOwnerAuth 401 -> PROXY_AUTH_REQUIRED_ERROR_MESSAGE
    const explicitWorker401 = await executeStreamingFetch({
      targetUrl: "https://api.anthropic.com/v1/messages",
      headers: { "x-api-key": secretKey },
      body: { model: "claude-sonnet-4-5" },
      runtime: {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.anthropic.com",
          config: { useProxy: true },
        }),
        proxyUrl: "/api/proxy/stream",
        fetchImpl: async () =>
          new Response(JSON.stringify({ error: "Unauthorized" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          }),
      },
      signal: new AbortController().signal,
      secretsToRedact: [secretKey],
    });
    expect(explicitWorker401.ok).toBe(false);
    if (!explicitWorker401.ok) {
      expect(explicitWorker401.errorChunk.code).toBe("AUTH_FAILED");
      expect(explicitWorker401.errorChunk.message).toBe(PROXY_AUTH_REQUIRED_ERROR_MESSAGE);
    }

    // 2. Fallback proxy with empty 401 body -> PROXY_AUTH_REQUIRED_ERROR_MESSAGE
    const fallbackEmpty401 = await executeStreamingFetch({
      targetUrl: "https://api.anthropic.com/v1/messages",
      headers: { "x-api-key": secretKey },
      body: { model: "claude-sonnet-4-5" },
      runtime: {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.anthropic.com",
          config: { useProxy: false },
        }),
        fallbackProxyUrl: "/api/proxy/stream",
        fetchImpl: async (input) => {
          if (String(input).startsWith("https://")) {
            throw new TypeError("Failed to fetch");
          }
          return new Response("", { status: 401 });
        },
      },
      signal: new AbortController().signal,
      secretsToRedact: [secretKey],
    });
    expect(fallbackEmpty401.ok).toBe(false);
    if (!fallbackEmpty401.ok) {
      expect(fallbackEmpty401.errorChunk.code).toBe("AUTH_FAILED");
      expect(fallbackEmpty401.errorChunk.message).toBe(PROXY_AUTH_REQUIRED_ERROR_MESSAGE);
    }

    // 3. Real upstream Anthropic authentication_error 401 through proxy (both explicit and fallback)
    // MUST surface real upstream auth error (with secrets redacted), NOT PROXY_AUTH_REQUIRED_ERROR_MESSAGE!
    for (const useProxy of [true, false]) {
      const upstream401 = await executeStreamingFetch({
        targetUrl: "https://api.anthropic.com/v1/messages",
        headers: { "x-api-key": secretKey },
        body: { model: "claude-sonnet-4-5" },
        runtime: {
          profile: makeProfile({
            adapterKind: "anthropic",
            baseUrl: "https://api.anthropic.com",
            config: { useProxy },
          }),
          ...(useProxy
            ? { proxyUrl: "/api/proxy/stream" }
            : { fallbackProxyUrl: "/api/proxy/stream" }),
          fetchImpl: async (input) => {
            if (!useProxy && String(input).startsWith("https://")) {
              throw new TypeError("Failed to fetch");
            }
            return new Response(
              JSON.stringify({
                type: "error",
                error: {
                  type: "authentication_error",
                  message: `invalid x-api-key ${secretKey}`,
                },
              }),
              { status: 401, headers: { "Content-Type": "application/json" } },
            );
          },
        },
        signal: new AbortController().signal,
        secretsToRedact: [secretKey],
      });
      expect(upstream401.ok).toBe(false);
      if (!upstream401.ok) {
        expect(upstream401.errorChunk.code).toBe("AUTH_FAILED");
        expect(upstream401.errorChunk.message).not.toBe(PROXY_AUTH_REQUIRED_ERROR_MESSAGE);
        expect(upstream401.errorChunk.message).toContain("invalid x-api-key");
        expect(upstream401.errorChunk.message).toContain("[REDACTED]");
        expect(upstream401.errorChunk.message).not.toContain(secretKey);
      }
    }

    // 4. Fallback proxy 404/405 HTML or empty (static host) -> DIRECT_CORS_FAILED_ERROR_MESSAGE
    for (const [status, body, contentType] of [
      [404, "<!doctype html><html><body>404 Not Found</body></html>", "text/html"],
      [405, "", "text/plain"],
    ] as const) {
      const staticFail = await executeStreamingFetch({
        targetUrl: "https://api.minimaxi.com/anthropic/v1/messages",
        headers: { "x-api-key": secretKey },
        body: { model: "MiniMax-M1" },
        runtime: {
          profile: makeProfile({
            adapterKind: "anthropic",
            baseUrl: "https://api.minimaxi.com/anthropic",
            config: { useProxy: false },
          }),
          fallbackProxyUrl: "/api/proxy/stream",
          fetchImpl: async (input) => {
            if (String(input).startsWith("https://")) {
              throw new TypeError("Failed to fetch");
            }
            return new Response(body, { status, headers: { "Content-Type": contentType } });
          },
        },
        signal: new AbortController().signal,
        secretsToRedact: [secretKey],
      });
      expect(staticFail.ok).toBe(false);
      if (!staticFail.ok) {
        expect(staticFail.errorChunk.message).toBe(DIRECT_CORS_FAILED_ERROR_MESSAGE);
      }
    }

    // 5. Fallback proxy 404 JSON upstream error (e.g., wrong model ID) -> surfaces real upstream error!
    const upstreamModelNotFound = await executeStreamingFetch({
      targetUrl: "https://api.openai.com/v1/chat/completions",
      headers: { Authorization: `Bearer ${secretKey}` },
      body: { model: "nonexistent-model" },
      runtime: {
        profile: makeProfile({
          baseUrl: "https://api.openai.com/v1",
          config: { useProxy: false },
        }),
        fallbackProxyUrl: "/api/proxy/stream",
        fetchImpl: async (input) => {
          if (String(input).startsWith("https://")) {
            throw new TypeError("Failed to fetch");
          }
          return new Response(JSON.stringify({ error: { message: "model not found" } }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        },
      },
      signal: new AbortController().signal,
      secretsToRedact: [secretKey],
    });
    expect(upstreamModelNotFound.ok).toBe(false);
    if (!upstreamModelNotFound.ok) {
      expect(upstreamModelNotFound.errorChunk.message).not.toBe(DIRECT_CORS_FAILED_ERROR_MESSAGE);
      expect(upstreamModelNotFound.errorChunk.message).toContain("model not found");
    }
  });

  it("[v0.3.1 R2 P2-1 & P2-2] rejects 200 text/html SPA fallback from proxy and classifies unreachable LAN/HTTP models as local connection errors", async () => {
    // 1. Explicit proxy returning 200 text/html (SPA index.html) cancels body and reports PROXY_UNREACHABLE_ERROR_MESSAGE
    let explicitCanceled = false;
    const explicitHtmlStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("<!doctype html><html></html>"));
      },
      cancel() {
        explicitCanceled = true;
      },
    });
    const explicitHtmlRes = await executeStreamingFetch({
      targetUrl: "https://api.openai.com/v1/chat/completions",
      headers: {},
      body: { model: "gpt-4o-mini" },
      runtime: {
        profile: makeProfile({ config: { useProxy: true } }),
        proxyUrl: "/api/proxy/stream",
        fetchImpl: async () =>
          new Response(explicitHtmlStream, {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      },
      signal: new AbortController().signal,
      secretsToRedact: [],
    });
    expect(explicitCanceled).toBe(true);
    expect(explicitHtmlRes.ok).toBe(false);
    if (!explicitHtmlRes.ok) {
      expect(explicitHtmlRes.errorChunk.message).toBe(PROXY_UNREACHABLE_ERROR_MESSAGE);
    }

    // 2. Fallback proxy returning 200 text/html cancels body and reports DIRECT_CORS_FAILED_ERROR_MESSAGE
    let fallbackCanceled = false;
    const fallbackHtmlStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("<!doctype html><html></html>"));
      },
      cancel() {
        fallbackCanceled = true;
      },
    });
    const fallbackHtmlRes = await executeStreamingFetch({
      targetUrl: "https://api.openai.com/v1/chat/completions",
      headers: {},
      body: { model: "gpt-4o-mini" },
      runtime: {
        profile: makeProfile({ config: { useProxy: false } }),
        fallbackProxyUrl: "/api/proxy/stream",
        fetchImpl: async (input) => {
          if (String(input).startsWith("https://")) {
            throw new TypeError("Failed to fetch");
          }
          return new Response(fallbackHtmlStream, {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        },
      },
      signal: new AbortController().signal,
      secretsToRedact: [],
    });
    expect(fallbackCanceled).toBe(true);
    expect(fallbackHtmlRes.ok).toBe(false);
    if (!fallbackHtmlRes.ok) {
      expect(fallbackHtmlRes.errorChunk.message).toBe(DIRECT_CORS_FAILED_ERROR_MESSAGE);
    }

    // 3. Unreachable LAN / private IP / non-HTTPS models report LOCAL_MODEL_UNREACHABLE_ERROR_MESSAGE
    // instead of wrongly advising to enable Cloudflare Worker proxy!
    for (const lanTarget of [
      "http://192.168.1.10:11434/v1/chat/completions",
      "https://192.168.1.10:8443/v1/chat/completions",
      "http://10.0.0.5:8000/v1/chat/completions",
      "http://intranet-llm.example.com:8000/v1/chat/completions",
    ]) {
      const seenUrls: string[] = [];
      const lanFail = await executeStreamingFetch({
        targetUrl: lanTarget,
        headers: {},
        body: { model: "llama3.2" },
        runtime: {
          profile: makeProfile({ baseUrl: lanTarget, config: { useProxy: false } }),
          fallbackProxyUrl: "/api/proxy/stream",
          fetchImpl: async (input) => {
            seenUrls.push(String(input));
            throw new TypeError("Failed to fetch");
          },
        },
        signal: new AbortController().signal,
        secretsToRedact: [],
      });
      expect(seenUrls).toEqual([lanTarget]);
      expect(lanFail.ok).toBe(false);
      if (!lanFail.ok) {
        expect(lanFail.errorChunk.message).toBe(LOCAL_MODEL_UNREACHABLE_ERROR_MESSAGE);
      }
    }
  });

  it("[v0.7-M1 D1] AnthropicAdapter defaults max_tokens to 8192, honors profile override, retries HTTP 400 max_tokens ONCE with 4096 (no loop), and emits finishReason='length'", async () => {
    const adapter = new AnthropicAdapter();

    // 1. Default max_tokens = 8192 and stop_reason='max_tokens' -> finishReason='length'
    let defaultBody: Record<string, unknown> = {};
    const defaultChunks = await collectChunks(
      adapter.stream(makeRequest({ model: "claude-sonnet-4-5" }), {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.anthropic.com",
          defaultModel: "claude-sonnet-4-5",
          config: {},
        }),
        resolveSecret: async () => "sk-ant-default",
        fetchImpl: async (_input, init) => {
          defaultBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return sseResponse([
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Cut off..."}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":8192}}\n\n',
            'event: message_stop\ndata: {"type":"message_stop"}\n\n',
          ]);
        },
      }),
    );
    expect(defaultBody.max_tokens).toBe(8192);
    expect(defaultChunks[defaultChunks.length - 1]).toEqual({
      type: "done",
      finishReason: "length",
    });

    // 2. Profile config.maxTokens override is honored
    let profileOverrideBody: Record<string, unknown> = {};
    await collectChunks(
      adapter.stream(makeRequest({ model: "claude-sonnet-4-5" }), {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.anthropic.com",
          defaultModel: "claude-sonnet-4-5",
          config: { maxTokens: 12000 },
        }),
        resolveSecret: async () => "sk-ant-override",
        fetchImpl: async (_input, init) => {
          profileOverrideBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return sseResponse([
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
          ]);
        },
      }),
    );
    expect(profileOverrideBody.max_tokens).toBe(12000);

    // 3. HTTP 400 mentioning max_tokens triggers single retry with max_tokens=4096 and succeeds
    const retryBodies: Array<Record<string, unknown>> = [];
    const retryChunks = await collectChunks(
      adapter.stream(makeRequest({ model: "MiniMax-M1" }), {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.minimaxi.com/anthropic",
          defaultModel: "MiniMax-M1",
          config: {},
        }),
        resolveSecret: async () => "sk-ant-mm",
        fetchImpl: async (_input, init) => {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          retryBodies.push(parsed);
          if (retryBodies.length === 1) {
            return new Response(
              JSON.stringify({ error: { message: "max_tokens: 8192 exceeds limit 4096" } }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            );
          }
          return sseResponse([
            'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Fallback 4096 OK"}}\n\n',
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"stop_sequence"}}\n\n',
          ]);
        },
      }),
    );
    expect(retryBodies).toHaveLength(2);
    expect(retryBodies[0]?.max_tokens).toBe(8192);
    expect(retryBodies[1]?.max_tokens).toBe(4096);
    expect(retryChunks.some((c) => c.type === "delta" && c.text === "Fallback 4096 OK")).toBe(true);
    expect(retryChunks[retryChunks.length - 1]).toEqual({ type: "done", finishReason: "stop" });

    // 4. Second HTTP 400 after fallback to 4096 NEVER loops (strictly at most 1 retry = 2 calls total)
    const failingBodies: Array<Record<string, unknown>> = [];
    const failChunks = await collectChunks(
      adapter.stream(makeRequest({ model: "MiniMax-M1" }), {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.minimaxi.com/anthropic",
          defaultModel: "MiniMax-M1",
          config: {},
        }),
        resolveSecret: async () => "sk-ant-mm-fail",
        fetchImpl: async (_input, init) => {
          failingBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return new Response(
            JSON.stringify({ error: { message: "max_output_tokens invalid for model" } }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        },
      }),
    );
    expect(failingBodies).toHaveLength(2);
    expect(failingBodies[0]?.max_tokens).toBe(8192);
    expect(failingBodies[1]?.max_tokens).toBe(4096);
    expect(failChunks).toHaveLength(1);
    expect(failChunks[0]).toMatchObject({ type: "error", code: "PROVIDER_ERROR" });

    // 5. OpenAICompatAdapter parity: finish_reason='length' emits done finishReason='length'
    const openaiAdapter = new OpenAICompatAdapter();
    const oaiChunks = await collectChunks(
      openaiAdapter.stream(makeRequest({ maxTokens: 8192 }), {
        profile: makeProfile(),
        resolveSecret: async () => "sk-oai-test",
        fetchImpl: async () =>
          sseResponse([
            'data: {"choices":[{"delta":{"content":"Partial"},"finish_reason":"length"}]}\n\n',
            "data: [DONE]\n\n",
          ]),
      }),
    );
    expect(oaiChunks[oaiChunks.length - 1]).toEqual({ type: "done", finishReason: "length" });
  });

  it("[v0.7-M1 R2 P1-1 & P2-2] OpenAICompatAdapter retries HTTP 400 max_tokens/max_completion_tokens ONCE omitting max_tokens (never looping), skips retry when unconfigured, and validates positive finite maxTokens", async () => {
    const openaiAdapter = new OpenAICompatAdapter();

    // 1. Explicit maxTokens + HTTP 400 mentioning max_completion_tokens -> retries ONCE without max_tokens
    const retryBodies: Array<Record<string, unknown>> = [];
    const retryChunks = await collectChunks(
      openaiAdapter.stream(makeRequest({ model: "gpt-5", maxTokens: 8192 }), {
        profile: makeProfile({ defaultModel: "gpt-5" }),
        resolveSecret: async () => "sk-oai-gpt5",
        fetchImpl: async (_input, init) => {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          retryBodies.push(parsed);
          if (retryBodies.length === 1) {
            return new Response(
              JSON.stringify({
                error: {
                  message:
                    "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
                },
              }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            );
          }
          return sseResponse([
            'data: {"choices":[{"delta":{"content":"Retry OK"},"finish_reason":"stop"}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );
    expect(retryBodies).toHaveLength(2);
    expect(retryBodies[0]?.max_tokens).toBe(8192);
    expect(retryBodies[1]?.max_tokens).toBeUndefined();
    expect("max_tokens" in (retryBodies[1] ?? {})).toBe(false);
    expect(retryChunks.some((c) => c.type === "delta" && c.text === "Retry OK")).toBe(true);
    expect(retryChunks[retryChunks.length - 1]).toEqual({ type: "done", finishReason: "stop" });

    // 2. Second HTTP 400 after omitting max_tokens NEVER loops (strictly at most 1 retry = 2 calls)
    const doubleFailBodies: Array<Record<string, unknown>> = [];
    const doubleFailChunks = await collectChunks(
      openaiAdapter.stream(makeRequest({ maxTokens: 8192 }), {
        profile: makeProfile(),
        resolveSecret: async () => "sk-oai-fail",
        fetchImpl: async (_input, init) => {
          doubleFailBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return new Response(
            JSON.stringify({
              error: { message: "This model's maximum context length is 4096 tokens" },
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        },
      }),
    );
    expect(doubleFailBodies).toHaveLength(2);
    expect(doubleFailBodies[0]?.max_tokens).toBe(8192);
    expect("max_tokens" in (doubleFailBodies[1] ?? {})).toBe(false);
    expect(doubleFailChunks).toHaveLength(1);
    expect(doubleFailChunks[0]).toMatchObject({ type: "error", code: "PROVIDER_ERROR" });

    // 3. When maxTokens is NOT sent, HTTP 400 mentioning max_tokens does NOT retry (1 call only)
    let unconfiguredCalls = 0;
    const unconfiguredChunks = await collectChunks(
      openaiAdapter.stream(makeRequest(), {
        profile: makeProfile(),
        resolveSecret: async () => "sk-oai-none",
        fetchImpl: async (_input, init) => {
          unconfiguredCalls += 1;
          const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          expect("max_tokens" in parsed).toBe(false);
          return new Response(JSON.stringify({ error: { message: "context length exceeded" } }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        },
      }),
    );
    expect(unconfiguredCalls).toBe(1);
    expect(unconfiguredChunks[0]).toMatchObject({ type: "error", code: "PROVIDER_ERROR" });

    // 4. Invalid non-positive / non-finite maxTokens (0, -5, 0.5, NaN) are sanitized safely in OpenAI & Anthropic
    let oaiInvalidBody: Record<string, unknown> = {};
    await collectChunks(
      openaiAdapter.stream(makeRequest({ maxTokens: 0 }), {
        profile: makeProfile(),
        resolveSecret: async () => "sk-oai-zero",
        fetchImpl: async (_input, init) => {
          oaiInvalidBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return sseResponse([
            'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );
    expect("max_tokens" in oaiInvalidBody).toBe(false);

    const anthropicAdapter = new AnthropicAdapter();
    let antInvalidBody: Record<string, unknown> = {};
    await collectChunks(
      anthropicAdapter.stream(makeRequest({ model: "claude-sonnet-4-5", maxTokens: 0.5 }), {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://api.anthropic.com",
          defaultModel: "claude-sonnet-4-5",
          config: { maxTokens: Number.NaN },
        }),
        resolveSecret: async () => "sk-ant-nan",
        fetchImpl: async (_input, init) => {
          antInvalidBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return sseResponse([
            'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
          ]);
        },
      }),
    );
    expect(antInvalidBody.max_tokens).toBe(8192);
  });
});

describe("v1.2-L1 Native Streaming Tool Calling, Auto-Downgrade & toolStreamParser", () => {
  const sampleTools: readonly ToolDefinition[] = [
    {
      name: "create_node",
      description: "Create a single atomic canvas node.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Node title" },
          parentId: { type: "string", description: "Optional parent alias" },
          kind: { type: "string", enum: ["note", "table", "timeline_task"] },
          content: { type: "string" },
        },
        required: ["title"],
        additionalProperties: false,
      },
    },
    {
      name: "inspect_spatial_layout",
      description: "Inspect spatial layout.",
      parameters: {
        type: "object",
        properties: {
          includeViewport: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
  ];

  it("OpenAICompatAdapter serializes tools, tool_choice, assistant tool_calls, tool results, OpenRouter :online, and emits parallel tool_call_done live on index switch", async () => {
    let capturedBody: Record<string, unknown> = {};
    const adapter = new OpenAICompatAdapter();

    const chunks = await collectChunks(
      adapter.stream(
        makeRequest({
          model: "gpt-4o",
          tools: sampleTools,
          toolChoice: { name: "create_node" },
          messages: [
            { role: "system", content: "You build spatial graphs." },
            { role: "user", content: "Create two branches." },
            {
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "call_prev_1",
                  name: "inspect_spatial_layout",
                  argumentsJson: '{"includeViewport":true}',
                  arguments: { includeViewport: true },
                },
              ],
            },
            {
              role: "tool",
              toolCallId: "call_prev_1",
              toolName: "inspect_spatial_layout",
              content: '{"groups":1}',
            },
          ],
        }),
        {
          profile: makeProfile({ baseUrl: "https://api.openai.com/v1", defaultModel: "gpt-4o" }),
          resolveSecret: async () => "sk-oai-tools",
          fetchImpl: async (_input, init) => {
            capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            return sseResponse([
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"create_node","arguments":""}}]}}]}\n\n',
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"title\\":\\"Branch "}}]}}]}\n\n',
              'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"Alpha\\"}"}}]}}]}\n\n',
              // Index switches to 1 BEFORE finish_reason: index 0 MUST emit tool_call_done immediately!
              'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_b","type":"function","function":{"name":"create_node","arguments":"{\\"title\\":\\"Branch Beta\\"}"}}]}}]}\n\n',
              'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
              'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":45}}\n\n',
              "data: [DONE]\n\n",
            ]);
          },
        },
      ),
    );

    expect(capturedBody.parallel_tool_calls).toBe(true);
    expect(capturedBody.tool_choice).toEqual({
      type: "function",
      function: { name: "create_node" },
    });
    expect(capturedBody.tools).toEqual([
      {
        type: "function",
        function: {
          name: "create_node",
          description: sampleTools[0]?.description,
          parameters: sampleTools[0]?.parameters,
        },
      },
      {
        type: "function",
        function: {
          name: "inspect_spatial_layout",
          description: sampleTools[1]?.description,
          parameters: sampleTools[1]?.parameters,
        },
      },
    ]);
    expect(capturedBody.messages).toEqual([
      { role: "system", content: "You build spatial graphs." },
      { role: "user", content: "Create two branches." },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_prev_1",
            type: "function",
            function: {
              name: "inspect_spatial_layout",
              arguments: '{"includeViewport":true}',
            },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_prev_1",
        content: '{"groups":1}',
      },
    ]);

    // Verify exact live streaming sequence: call_a completes BEFORE call_b starts!
    expect(chunks.map((c) => c.type)).toEqual([
      "start",
      "tool_call_start",
      "tool_call_delta",
      "tool_call_delta",
      "tool_call_done",
      "tool_call_start",
      "tool_call_delta",
      "tool_call_done",
      "usage",
      "done",
    ]);
    expect(chunks[4]).toEqual({
      type: "tool_call_done",
      index: 0,
      call: {
        id: "call_a",
        name: "create_node",
        argumentsJson: '{"title":"Branch Alpha"}',
        arguments: { title: "Branch Alpha" },
      },
    });
    expect(chunks[5]).toEqual({
      type: "tool_call_start",
      id: "call_b",
      name: "create_node",
      index: 1,
    });
    expect(chunks[7]).toEqual({
      type: "tool_call_done",
      index: 1,
      call: {
        id: "call_b",
        name: "create_node",
        argumentsJson: '{"title":"Branch Beta"}',
        arguments: { title: "Branch Beta" },
      },
    });
    expect(chunks[9]).toEqual({ type: "done", finishReason: "tool_calls" });

    // OpenRouter enableProviderWebSearch appends :online once (and does not duplicate)
    const openRouterAdapter = new OpenRouterOAuthAdapter();
    const sentModels: string[] = [];
    for (const reqModel of ["anthropic/claude-sonnet-4", "anthropic/claude-sonnet-4:online"]) {
      await collectChunks(
        openRouterAdapter.stream(
          makeRequest({
            model: reqModel,
            enableProviderWebSearch: true,
            tools: sampleTools,
            toolChoice: "required",
          }),
          {
            profile: makeProfile({
              adapterKind: "openrouter_oauth",
              baseUrl: OPENROUTER_API_BASE_URL,
              defaultModel: reqModel,
            }),
            resolveSecret: async () => "sk-or-v1-test",
            fetchImpl: async (_input, init) => {
              const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
              sentModels.push(String(parsed.model));
              expect(parsed.tool_choice).toBe("required");
              return sseResponse([
                'data: {"choices":[{"delta":{"content":"Searched"},"finish_reason":"stop"}]}\n\n',
                "data: [DONE]\n\n",
              ]);
            },
          },
        ),
      );
    }
    expect(sentModels).toEqual([
      "anthropic/claude-sonnet-4:online",
      "anthropic/claude-sonnet-4:online",
    ]);
  });

  it("OpenAICompatAdapter emits TOOLS_UNSUPPORTED on HTTP 400/422 unsupported-tools errors and preserves malformed tool JSON without throwing", async () => {
    const adapter = new OpenAICompatAdapter();

    // 1. Ollama HTTP 400 "does not support tools" -> TOOLS_UNSUPPORTED
    const ollamaErr = await collectChunks(
      adapter.stream(makeRequest({ model: "llama3.2", tools: sampleTools }), {
        profile: makeProfile({ baseUrl: "http://127.0.0.1:11434/v1", defaultModel: "llama3.2" }),
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: {
                message: "registry.ollama.ai/library/llama3.2:latest does not support tools",
              },
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          ),
      }),
    );
    expect(ollamaErr).toHaveLength(1);
    expect(ollamaErr[0]).toMatchObject({
      type: "error",
      code: "TOOLS_UNSUPPORTED",
      retryable: false,
    });

    // 2. OpenRouter HTTP 422 "No endpoints found that support tool use" -> TOOLS_UNSUPPORTED
    const openRouterErr = await collectChunks(
      adapter.stream(makeRequest({ model: "some/free-model", tools: sampleTools }), {
        profile: makeProfile({ baseUrl: OPENROUTER_API_BASE_URL }),
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: { message: "No endpoints found that support tool use." },
            }),
            { status: 422, headers: { "Content-Type": "application/json" } },
          ),
      }),
    );
    expect(openRouterErr[0]).toMatchObject({
      type: "error",
      code: "TOOLS_UNSUPPORTED",
      retryable: false,
    });

    // 3. Truncated/malformed tool call JSON still emits valid tool_call_done with undefined arguments
    const malformedChunks = await collectChunks(
      adapter.stream(makeRequest({ tools: sampleTools }), {
        profile: makeProfile(),
        fetchImpl: async () =>
          sseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_cut","type":"function","function":{"name":"create_node","arguments":"{\\"title\\":\\"Cut off"}}]},"finish_reason":"length"}]}\n\n',
            "data: [DONE]\n\n",
          ]),
      }),
    );
    const doneCall = malformedChunks.find((c) => c.type === "tool_call_done");
    expect(doneCall).toEqual({
      type: "tool_call_done",
      index: 0,
      call: {
        id: "call_cut",
        name: "create_node",
        argumentsJson: '{"title":"Cut off',
      },
    });
    expect(malformedChunks[malformedChunks.length - 1]).toEqual({
      type: "done",
      finishReason: "length",
    });
  });

  it("AnthropicAdapter places cache_control on last tool, sends fine-grained-tool-streaming beta with 400 fallback, packs consecutive tool results, and emits tool_call_done on content_block_stop", async () => {
    const adapter = new AnthropicAdapter();
    const capturedHeadersList: Array<Record<string, string>> = [];
    const capturedBodies: Array<Record<string, unknown>> = [];

    // 1. Beta header rejection triggers single retry dropping ONLY fine-grained-tool-streaming-2025-05-14
    const chunks = await collectChunks(
      adapter.stream(
        makeRequest({
          model: "claude-sonnet-4-5",
          tools: sampleTools,
          toolChoice: "required",
          enableProviderWebSearch: true,
          messages: [
            { role: "system", content: "System static prefix." },
            { role: "user", content: "Research and create nodes." },
            {
              role: "assistant",
              content: "Checking workspace first.",
              toolCalls: [
                {
                  id: "toolu_1",
                  name: "inspect_spatial_layout",
                  argumentsJson: '{"includeViewport":true}',
                  arguments: { includeViewport: true },
                },
                {
                  id: "toolu_2",
                  name: "create_node",
                  argumentsJson: '{"title":"Draft"}',
                  arguments: { title: "Draft" },
                },
              ],
            },
            {
              role: "tool",
              toolCallId: "toolu_1",
              toolName: "inspect_spatial_layout",
              content: "viewport ok",
            },
            {
              role: "tool",
              toolCallId: "toolu_2",
              toolName: "create_node",
              content: "duplicate node",
              isError: true,
            },
          ],
        }),
        {
          profile: makeProfile({
            adapterKind: "anthropic",
            baseUrl: "https://api.anthropic.com",
            defaultModel: "claude-sonnet-4-5",
            config: { anthropicBeta: "prompt-caching-2024-07-31" },
          }),
          resolveSecret: async () => "sk-ant-tools",
          fetchImpl: async (_input, init) => {
            const hdrs = (init?.headers ?? {}) as Record<string, string>;
            const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            capturedHeadersList.push(hdrs);
            capturedBodies.push(body);

            if (capturedHeadersList.length === 1) {
              return new Response(
                JSON.stringify({
                  type: "error",
                  error: {
                    type: "invalid_request_error",
                    message: `Unexpected value for anthropic-beta header: ${ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA}`,
                  },
                }),
                { status: 400, headers: { "Content-Type": "application/json" } },
              );
            }

            return sseResponse([
              'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":200,"cache_read_input_tokens":150}}}\n\n',
              'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_a","name":"create_node","input":{}}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"title\\":\\"Node "}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"One\\"}"}}\n\n',
              'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
              'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"toolu_b","name":"create_node","input":{}}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\\"title\\":\\"Node Two\\"}"}}\n\n',
              'event: content_block_stop\ndata: {"type":"content_block_stop","index":1}\n\n',
              'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":60}}\n\n',
              'event: message_stop\ndata: {"type":"message_stop"}\n\n',
            ]);
          },
        },
      ),
    );

    // Attempt 1 sent merged beta header; attempt 2 dropped fine-grained-tool-streaming while keeping user's beta
    expect(capturedHeadersList).toHaveLength(2);
    expect(capturedHeadersList[0]?.["anthropic-beta"]).toBe(
      `prompt-caching-2024-07-31,${ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA}`,
    );
    expect(capturedHeadersList[1]?.["anthropic-beta"]).toBe("prompt-caching-2024-07-31");

    // Verify tool serialization: cache_control ONLY on last custom tool + native web_search appended
    const sentTools = capturedBodies[1]?.tools as Array<Record<string, unknown>>;
    expect(sentTools).toHaveLength(3);
    expect(sentTools[0]?.cache_control).toBeUndefined();
    expect(sentTools[0]?.input_schema).toEqual(sampleTools[0]?.parameters);
    expect(sentTools[1]?.cache_control).toEqual({ type: "ephemeral" });
    expect(sentTools[2]).toEqual({
      type: ANTHROPIC_WEB_SEARCH_TOOL_TYPE,
      name: "web_search",
    });
    expect(capturedBodies[1]?.tool_choice).toEqual({ type: "any" });

    // Verify consecutive role:"tool" messages packed into ONE user turn with tool_result blocks
    const sentMessages = capturedBodies[1]?.messages as Array<{
      role: string;
      content: unknown;
    }>;
    expect(sentMessages).toHaveLength(3);
    expect(sentMessages[1]?.role).toBe("assistant");
    expect(sentMessages[1]?.content).toEqual([
      { type: "text", text: "Checking workspace first." },
      {
        type: "tool_use",
        id: "toolu_1",
        name: "inspect_spatial_layout",
        input: { includeViewport: true },
      },
      {
        type: "tool_use",
        id: "toolu_2",
        name: "create_node",
        input: { title: "Draft" },
        cache_control: { type: "ephemeral" },
      },
    ]);
    expect(sentMessages[2]).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_1",
          content: "viewport ok",
        },
        {
          type: "tool_result",
          tool_use_id: "toolu_2",
          content: "duplicate node",
          is_error: true,
        },
      ],
    });

    // Verify live immediate tool_call_done at block 0 stop BEFORE block 1 start!
    expect(chunks.map((c) => c.type)).toEqual([
      "start",
      "tool_call_start",
      "tool_call_delta",
      "tool_call_delta",
      "tool_call_done",
      "tool_call_start",
      "tool_call_delta",
      "tool_call_done",
      "usage",
      "done",
    ]);
    expect(chunks[4]).toEqual({
      type: "tool_call_done",
      index: 0,
      call: {
        id: "toolu_a",
        name: "create_node",
        argumentsJson: '{"title":"Node One"}',
        arguments: { title: "Node One" },
      },
    });
    expect(chunks[7]).toEqual({
      type: "tool_call_done",
      index: 1,
      call: {
        id: "toolu_b",
        name: "create_node",
        argumentsJson: '{"title":"Node Two"}',
        arguments: { title: "Node Two" },
      },
    });
    expect(chunks[9]).toEqual({ type: "done", finishReason: "tool_calls" });

    // 2. TOOLS_UNSUPPORTED on HTTP 422 emits immediately WITHOUT wasting a compatPlain retry
    let unsupportedAttempts = 0;
    const unsupportedChunks = await collectChunks(
      adapter.stream(makeRequest({ model: "claude-compat", tools: sampleTools }), {
        profile: makeProfile({
          adapterKind: "anthropic",
          baseUrl: "https://compat.example.com/anthropic",
          defaultModel: "claude-compat",
        }),
        resolveSecret: async () => "sk-ant-compat",
        fetchImpl: async () => {
          unsupportedAttempts += 1;
          return new Response(
            JSON.stringify({
              error: { message: "tools: Extra inputs are not permitted on this model" },
            }),
            { status: 422, headers: { "Content-Type": "application/json" } },
          );
        },
      }),
    );
    expect(unsupportedAttempts).toBe(1);
    expect(unsupportedChunks[0]).toMatchObject({
      type: "error",
      code: "TOOLS_UNSUPPORTED",
      retryable: false,
    });
  });

  it("GeminiAdapter strips additionalProperties recursively, preserves thoughtSignature round-trip, falls back when mixing google_search + functionDeclarations, and emits deterministic tool calls", async () => {
    const adapter = new GeminiAdapter();

    // Verify recursive schema sanitization across all 17 frozen AGENT_TOOL_DEFINITIONS
    for (const tool of AGENT_TOOL_DEFINITIONS) {
      const sanitized = sanitizeGeminiSchema(tool.parameters);
      expect(JSON.stringify(sanitized)).not.toContain("additionalProperties");
    }

    const capturedBodies: Array<Record<string, unknown>> = [];
    const chunks = await collectChunks(
      adapter.stream(
        makeRequest({
          requestId: "req-gem-42",
          model: "gemini-2.5-pro",
          tools: sampleTools,
          toolChoice: { name: "create_node" },
          enableProviderWebSearch: true,
          messages: [
            { role: "system", content: "Build structured graphs." },
            { role: "user", content: "Create child nodes." },
            {
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "gemini_call_prev_0",
                  name: "inspect_spatial_layout",
                  argumentsJson: '{"includeViewport":true}',
                  arguments: { includeViewport: true },
                  thoughtSignature: "opaque-thought-sig-roundtrip-token-abc123",
                },
              ],
            },
            {
              role: "tool",
              toolCallId: "gemini_call_prev_0",
              content: '{"groups":2}',
            },
            {
              role: "tool",
              toolCallId: "gemini_call_prev_0",
              toolName: "inspect_spatial_layout",
              content: "fallback error text",
              isError: true,
            },
          ],
        }),
        {
          profile: makeProfile({
            adapterKind: "gemini",
            baseUrl: "https://generativelanguage.googleapis.com",
            defaultModel: "gemini-2.5-pro",
          }),
          resolveSecret: async () => "AIza-gem-tools",
          fetchImpl: async (_input, init) => {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            capturedBodies.push(parsed);

            // Simulate Gemini rejecting combined functionDeclarations + google_search on attempt 1
            if (capturedBodies.length === 1) {
              return new Response(
                JSON.stringify({
                  error: {
                    code: 400,
                    status: "INVALID_ARGUMENT",
                    message:
                      "Tool use with function calling is unsupported when combined with google_search.",
                  },
                }),
                { status: 400, headers: { "Content-Type": "application/json" } },
              );
            }

            return sseResponse([
              'data: {"candidates":[{"content":{"parts":[{"text":"Planning...","thought":true},{"functionCall":{"name":"create_node","args":{"title":"Gemini A"}},"thoughtSignature":"sig-out-1"}]}}]}\n\n',
              'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"create_node","args":{"title":"Gemini B"}},"thoughtSignature":"sig-out-2"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":90,"candidatesTokenCount":30}}\n\n',
            ]);
          },
        },
      ),
    );

    // Attempt 1 had both functionDeclarations + google_search; attempt 2 cleanly dropped google_search
    expect(capturedBodies).toHaveLength(2);
    expect(capturedBodies[0]?.tools).toHaveLength(2);
    expect(capturedBodies[0]?.tools).toContainEqual({ google_search: {} });
    expect(capturedBodies[1]?.tools).toHaveLength(1);
    expect(JSON.stringify(capturedBodies[1]?.tools)).not.toContain("additionalProperties");
    expect(capturedBodies[1]?.toolConfig).toEqual({
      functionCallingConfig: {
        mode: "ANY",
        allowedFunctionNames: ["create_node"],
      },
    });

    // Verify thoughtSignature round-trip & merged functionResponse parts
    expect(capturedBodies[1]?.contents).toEqual([
      { role: "user", parts: [{ text: "Create child nodes." }] },
      {
        role: "model",
        parts: [
          {
            functionCall: {
              name: "inspect_spatial_layout",
              args: { includeViewport: true },
            },
            thoughtSignature: "opaque-thought-sig-roundtrip-token-abc123",
          },
        ],
      },
      {
        role: "user",
        parts: [
          {
            functionResponse: {
              name: "inspect_spatial_layout",
              response: { groups: 2 },
            },
          },
          {
            functionResponse: {
              name: "inspect_spatial_layout",
              response: { error: "fallback error text" },
            },
          },
        ],
      },
    ]);

    expect(chunks.map((c) => c.type)).toEqual([
      "start",
      "thinking",
      "tool_call_start",
      "tool_call_done",
      "tool_call_start",
      "tool_call_done",
      "usage",
      "done",
    ]);
    expect(chunks[3]).toEqual({
      type: "tool_call_done",
      index: 0,
      call: {
        id: "gemini_call_req-gem-42_0",
        name: "create_node",
        argumentsJson: '{"title":"Gemini A"}',
        arguments: { title: "Gemini A" },
        thoughtSignature: "sig-out-1",
      },
    });
    expect(chunks[5]).toEqual({
      type: "tool_call_done",
      index: 1,
      call: {
        id: "gemini_call_req-gem-42_1",
        name: "create_node",
        argumentsJson: '{"title":"Gemini B"}',
        arguments: { title: "Gemini B" },
        thoughtSignature: "sig-out-2",
      },
    });
    expect(chunks[7]).toEqual({ type: "done", finishReason: "tool_calls" });

    // Gemini HTTP 400 when function calling is not enabled -> TOOLS_UNSUPPORTED
    const gemUnsupported = await collectChunks(
      adapter.stream(makeRequest({ model: "gemma-2-9b", tools: sampleTools }), {
        profile: makeProfile({
          adapterKind: "gemini",
          baseUrl: "https://generativelanguage.googleapis.com",
          defaultModel: "gemma-2-9b",
        }),
        resolveSecret: async () => "AIza-gem-test",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: {
                code: 400,
                status: "INVALID_ARGUMENT",
                message: "Function calling is not enabled for models/gemma-2-9b",
              },
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          ),
      }),
    );
    expect(gemUnsupported[0]).toMatchObject({
      type: "error",
      code: "TOOLS_UNSUPPORTED",
      retryable: false,
    });
  });

  it("toolStreamParser extracts partial string fields with escapes/unicode/truncation, incrementally unpacks JSON arrays, and safely parses arguments", () => {
    // 1. Progressive partial string extraction with escapes, unicode, surrogate pairs & truncation
    expect(extractPartialStringField("", "title")).toBeNull();
    expect(extractPartialStringField('{"title": ', "title")).toBeNull();
    expect(extractPartialStringField('{"title": "', "title")).toBe("");
    expect(extractPartialStringField('{"title": "Hello \\"ADHD\\"\\nLine 2', "title")).toBe(
      'Hello "ADHD"\nLine 2',
    );
    expect(extractPartialStringField('{"title": "Path C:\\\\dir\\\\', "title")).toBe(
      "Path C:\\dir\\",
    );
    // Trailing incomplete escape backslash or incomplete \uXXXX must not emit garbage
    expect(extractPartialStringField('{"title": "abc\\', "title")).toBe("abc");
    expect(extractPartialStringField('{"title": "abc\\u4e', "title")).toBe("abc");
    expect(extractPartialStringField('{"title": "中文\\u4e2d\\u6587', "title")).toBe("中文中文");
    // Surrogate pair split mid-pair waits cleanly until low surrogate finishes
    expect(extractPartialStringField('{"title": "Rocket \\uD83D', "title")).toBe("Rocket ");
    expect(extractPartialStringField('{"title": "Rocket \\uD83D\\uDE', "title")).toBe("Rocket ");
    expect(extractPartialStringField('{"title": "Rocket \\uD83D\\uDE80!"', "title")).toBe(
      "Rocket 🚀!",
    );
    // Ignores identically named keys inside nested objects/arrays or earlier string values
    const nestedJson =
      '{"note":"\\"title\\": \\"FAKE\\"","meta":{"title":"NESTED"},"arr":[{"title":"IN_ARR"}],"count":42,"title":"REAL_TITLE","content":"Body';
    expect(extractPartialStringField(nestedJson, "title")).toBe("REAL_TITLE");
    expect(extractPartialStringField(nestedJson, "content")).toBe("Body");
    expect(extractPartialStringField(nestedJson, "count")).toBeNull();
    expect(extractPartialStringField(nestedJson, "missing")).toBeNull();

    // 2. Incremental JSON array extractor: root array emits immediately per closed object
    const rootExtractor = createIncrementalJsonArrayExtractor();
    expect(
      rootExtractor.push('  [ {"title":"A", "meta":{"x":1},"note":"brace } in string"'),
    ).toEqual([]);
    expect(rootExtractor.push("}")).toEqual([
      { title: "A", meta: { x: 1 }, note: "brace } in string" },
    ]);
    expect(rootExtractor.isArrayClosed()).toBe(false);
    expect(rootExtractor.getCompletedCount()).toBe(1);
    expect(rootExtractor.push(', {"title":"B"}')).toEqual([{ title: "B" }]);
    expect(rootExtractor.isArrayClosed()).toBe(false);
    expect(rootExtractor.push("]")).toEqual([]);
    expect(rootExtractor.isArrayClosed()).toBe(true);
    expect(rootExtractor.getCompletedCount()).toBe(2);

    rootExtractor.reset();
    expect(rootExtractor.getCompletedCount()).toBe(0);
    expect(rootExtractor.isArrayClosed()).toBe(false);
    expect(rootExtractor.push("[]")).toEqual([]);
    expect(rootExtractor.isArrayClosed()).toBe(true);

    // 3. Incremental JSON array extractor: object-wrapped array (auto-detect & explicit arrayField)
    const autoObjExtractor = createIncrementalJsonArrayExtractor();
    const wrappedPayload =
      '{"tags":["ignore","me"],"nodes":[{"title":"N1"},{"title":"N2","text":"quote \\"}\\" ok"}]}';
    const collectedAuto: Array<Record<string, unknown>> = [];
    // Feed 3 chars at a time to stress-test chunk boundaries
    for (let i = 0; i < wrappedPayload.length; i += 3) {
      collectedAuto.push(...autoObjExtractor.push(wrappedPayload.slice(i, i + 3)));
    }
    expect(collectedAuto).toEqual([{ title: "N1" }, { title: "N2", text: 'quote "}" ok' }]);
    expect(autoObjExtractor.isArrayClosed()).toBe(true);

    const fieldExtractor = createIncrementalJsonArrayExtractor({ arrayField: "items" });
    expect(fieldExtractor.push('{"other":[{"skip":1}],"items":[{"id":1}')).toEqual([{ id: 1 }]);
    expect(fieldExtractor.push(',{"id":2}]}')).toEqual([{ id: 2 }]);
    expect(fieldExtractor.isArrayClosed()).toBe(true);

    // 4. safeParseToolArguments
    expect(safeParseToolArguments("")).toEqual({ ok: true, value: {}, normalizedJson: "{}" });
    expect(safeParseToolArguments("   ")).toEqual({ ok: true, value: {}, normalizedJson: "{}" });
    expect(safeParseToolArguments('{"title":"OK"}')).toEqual({
      ok: true,
      value: { title: "OK" },
      normalizedJson: '{"title":"OK"}',
    });
    expect(safeParseToolArguments('{"title":')).toMatchObject({ ok: false, rawJson: '{"title":' });
    expect(safeParseToolArguments("[1,2,3]")).toMatchObject({ ok: false, rawJson: "[1,2,3]" });
    expect(safeParseToolArguments('"plain string"')).toMatchObject({ ok: false });

    // 5. TOOLS_UNSUPPORTED classifier excludes beta header & max_tokens noise
    expect(isToolsUnsupportedHttpError(400, "model does not support tools")).toBe(true);
    expect(isToolsUnsupportedHttpError(422, "tool_choice is not supported")).toBe(true);
    expect(isToolsUnsupportedHttpError(500, "model does not support tools")).toBe(false);
    expect(
      isToolsUnsupportedErrorMessage(
        `Unexpected value for anthropic-beta header: ${ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA}`,
      ),
    ).toBe(false);
    expect(isToolsUnsupportedErrorMessage("max_tokens: 8192 exceeds limit 4096")).toBe(false);
  });

  it("[v1.2-L1 R1 P1-1 & P2-1] OpenAICompatAdapter preserves interleaved empty-header parallel tool_calls, blocks post-finalize deltas, and allocates distinct slots when index is omitted", async () => {
    const adapter = new OpenAICompatAdapter();

    // 1. Interleaved parallel tool_calls: both start with arguments: "" before real arguments arrive
    const interleavedChunks = await collectChunks(
      adapter.stream(makeRequest({ tools: sampleTools }), {
        profile: makeProfile(),
        fetchImpl: async () =>
          sseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_i0","type":"function","function":{"name":"create_node","arguments":""}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_i1","type":"function","function":{"name":"create_node","arguments":""}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"title\\":\\"Interleaved "}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"{\\"title\\":\\"Second "}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"First\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"function":{"arguments":"Call\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            "data: [DONE]\n\n",
          ]),
      }),
    );

    const doneCalls = interleavedChunks.filter(
      (c): c is Extract<StreamChunk, { type: "tool_call_done" }> => c.type === "tool_call_done",
    );
    expect(doneCalls).toEqual([
      {
        type: "tool_call_done",
        index: 0,
        call: {
          id: "call_i0",
          name: "create_node",
          argumentsJson: '{"title":"Interleaved First"}',
          arguments: { title: "Interleaved First" },
        },
      },
      {
        type: "tool_call_done",
        index: 1,
        call: {
          id: "call_i1",
          name: "create_node",
          argumentsJson: '{"title":"Second Call"}',
          arguments: { title: "Second Call" },
        },
      },
    ]);
    // Verify no tool_call_delta ever arrives after tool_call_done for the same index
    for (const idx of [0, 1]) {
      const donePos = interleavedChunks.findIndex(
        (c) => c.type === "tool_call_done" && c.index === idx,
      );
      const laterDeltaPos = interleavedChunks.findIndex(
        (c, pos) => pos > donePos && c.type === "tool_call_delta" && c.index === idx,
      );
      expect(donePos).toBeGreaterThan(-1);
      expect(laterDeltaPos).toBe(-1);
    }

    // 2. Late trailing delta for an already-finalized tool call is ignored (never emits delta post-done)
    const lateDeltaChunks = await collectChunks(
      adapter.stream(makeRequest({ tools: sampleTools }), {
        profile: makeProfile(),
        fetchImpl: async () =>
          sseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_0","type":"function","function":{"name":"create_node","arguments":"{\\"title\\":\\"Done\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_1","type":"function","function":{"name":"create_node","arguments":"{\\"title\\":\\"Two\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"trailing-ignored"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            "data: [DONE]\n\n",
          ]),
      }),
    );
    const call0DonePos = lateDeltaChunks.findIndex(
      (c) => c.type === "tool_call_done" && c.index === 0,
    );
    expect(
      lateDeltaChunks.some(
        (c, pos) => pos > call0DonePos && c.type === "tool_call_delta" && c.index === 0,
      ),
    ).toBe(false);

    // 3. [P2-1] Non-standard gateway omitting `index` with distinct `id` allocates separate slots
    const omittedIndexChunks = await collectChunks(
      adapter.stream(makeRequest({ tools: sampleTools }), {
        profile: makeProfile(),
        fetchImpl: async () =>
          sseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_noidx_a","type":"function","function":{"name":"create_node","arguments":"{\\"title\\":\\"Alpha\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"id":"call_noidx_b","type":"function","function":{"name":"create_node","arguments":"{\\"title\\":\\"Beta\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            "data: [DONE]\n\n",
          ]),
      }),
    );
    const omittedDoneCalls = omittedIndexChunks.filter(
      (c): c is Extract<StreamChunk, { type: "tool_call_done" }> => c.type === "tool_call_done",
    );
    expect(omittedDoneCalls).toEqual([
      {
        type: "tool_call_done",
        index: 0,
        call: {
          id: "call_noidx_a",
          name: "create_node",
          argumentsJson: '{"title":"Alpha"}',
          arguments: { title: "Alpha" },
        },
      },
      {
        type: "tool_call_done",
        index: 1,
        call: {
          id: "call_noidx_b",
          name: "create_node",
          argumentsJson: '{"title":"Beta"}',
          arguments: { title: "Beta" },
        },
      },
    ]);
  });

  it("[v1.2-L1 R1 P1-2] OpenAICompatAdapter retries ONCE omitting parallel_tool_calls on 400/422, coordinates cleanly with max_tokens fallback, and never emits TOOLS_UNSUPPORTED", async () => {
    const adapter = new OpenAICompatAdapter();

    // 1. parallel_tool_calls rejected -> retry 1 omits parallel_tool_calls -> hits max_tokens -> retry 2 omits max_tokens -> succeeds!
    const bodies: Array<Record<string, unknown>> = [];
    const chunks = await collectChunks(
      adapter.stream(makeRequest({ model: "gpt-5", maxTokens: 8192, tools: sampleTools }), {
        profile: makeProfile({ defaultModel: "gpt-5" }),
        fetchImpl: async (_input, init) => {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          bodies.push(parsed);
          if (bodies.length === 1) {
            return new Response(
              JSON.stringify({
                error: { message: "Unknown field: parallel_tool_calls is not supported" },
              }),
              { status: 422, headers: { "Content-Type": "application/json" } },
            );
          }
          if (bodies.length === 2) {
            return new Response(
              JSON.stringify({
                error: {
                  message:
                    "Unsupported parameter: 'max_tokens' is not supported. Use 'max_completion_tokens'.",
                },
              }),
              { status: 400, headers: { "Content-Type": "application/json" } },
            );
          }
          return sseResponse([
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_ok","type":"function","function":{"name":"create_node","arguments":"{\\"title\\":\\"Recovered\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        },
      }),
    );

    expect(bodies).toHaveLength(3);
    expect(bodies[0]?.parallel_tool_calls).toBe(true);
    expect(bodies[0]?.max_tokens).toBe(8192);
    expect("parallel_tool_calls" in (bodies[1] ?? {})).toBe(false);
    expect(bodies[1]?.max_tokens).toBe(8192);
    expect(bodies[1]?.tools).toBeDefined();
    expect("parallel_tool_calls" in (bodies[2] ?? {})).toBe(false);
    expect("max_tokens" in (bodies[2] ?? {})).toBe(false);
    expect(chunks.some((c) => c.type === "tool_call_done" && c.call.name === "create_node")).toBe(
      true,
    );

    // 2. Repeated parallel_tool_calls error NEVER loops (max 2 calls) and returns PROVIDER_ERROR (not TOOLS_UNSUPPORTED)
    let repeatCalls = 0;
    const repeatErr = await collectChunks(
      adapter.stream(makeRequest({ tools: sampleTools }), {
        profile: makeProfile(),
        fetchImpl: async () => {
          repeatCalls += 1;
          return new Response(
            JSON.stringify({ error: { message: "parallel_tool_calls is unsupported" } }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        },
      }),
    );
    expect(repeatCalls).toBe(2);
    expect(repeatErr[0]).toMatchObject({ type: "error", code: "PROVIDER_ERROR" });
  });

  it("[v1.2-L1 R1 P1-3] isToolsUnsupportedErrorMessage rejects history/sub-schema validation errors while accurately classifying unsupported capabilities", () => {
    const negativeSamples = [
      "Invalid parameter: messages[2].tool_call_id is unknown",
      "Invalid tool_use_id: toolu_123 is not allowed",
      "Invalid parameter at tools[0].function.parameters: unknown field 'foo'",
      "function_declarations[0].parameters: additionalProperties is not allowed",
      "tools.0.input_schema: Extra inputs are not permitted",
      "messages[1]: assistant message with tool_calls must be followed by tool messages responding to each tool_call_id",
      "contents[3]: unknown field in functionResponse",
      "Unknown parameter: parallel_tool_calls",
      "Unsupported tool type: web_search_20250305",
      `Unexpected value for anthropic-beta header: ${ANTHROPIC_FINE_GRAINED_TOOL_STREAMING_BETA}`,
      "max_tokens: 8192 exceeds limit 4096",
    ];
    for (const msg of negativeSamples) {
      expect(isToolsUnsupportedErrorMessage(msg), msg).toBe(false);
      expect(isToolsUnsupportedHttpError(400, msg), msg).toBe(false);
    }

    const positiveSamples = [
      "registry.ollama.ai/library/llama3.2:latest does not support tools",
      "No endpoints found that support tool use.",
      "Function calling is not enabled for models/gemma-2-9b",
      "Unrecognized request argument supplied: tools",
      "tools: Extra inputs are not permitted on this model",
      'Unknown name "functionDeclarations"',
      "Invalid parameter: 'tool_config'",
      "tool_choice is not supported for this model",
    ];
    for (const msg of positiveSamples) {
      expect(isToolsUnsupportedErrorMessage(msg), msg).toBe(true);
      expect(isToolsUnsupportedHttpError(400, msg), msg).toBe(true);
    }
  });

  it("[v1.2-L1 R1 P1-4 & P2-3] strips prototype-pollution keys across toolStreamParser & GeminiAdapter and enforces bounded incremental array buffers", async () => {
    // 1. safeParseToolArguments strips nested __proto__ / constructor / prototype and keeps normalizedJson aligned
    const poisonRaw =
      '{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"title":"Safe","nested":{"__proto__":{"deep":true},"constructor":"evil","items":[{"prototype":"x","ok":1}]}}';
    const parsed = safeParseToolArguments(poisonRaw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(Object.hasOwn(parsed.value, "__proto__")).toBe(false);
      expect(Object.hasOwn(parsed.value, "constructor")).toBe(false);
      expect(Object.hasOwn(parsed.value, "prototype")).toBe(false);
      expect(parsed.value).toEqual({
        title: "Safe",
        nested: { items: [{ ok: 1 }] },
      });
      expect(parsed.normalizedJson).toBe(JSON.stringify(parsed.value));
      expect(parsed.normalizedJson).not.toContain("__proto__");
      expect(parsed.normalizedJson).not.toContain("constructor");
      expect(parsed.normalizedJson).not.toContain("prototype");
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }

    // 2. createIncrementalJsonArrayExtractor strips prototype-pollution keys
    const arrExtractor = createIncrementalJsonArrayExtractor();
    const extracted = arrExtractor.push(
      '[{"__proto__":{"polluted":true},"nested":{"constructor":"x","prototype":"y","ok":true},"title":"Clean"}]',
    );
    expect(extracted).toEqual([{ nested: { ok: true }, title: "Clean" }]);
    expect(Object.hasOwn(extracted[0] ?? {}, "__proto__")).toBe(false);

    // 3. [P2-3] Defensive caps: oversized keyRaw (> 4 KiB) and oversized itemBuffer (> 256 KiB) recover cleanly
    const hugeKey = "k".repeat(MAX_INCREMENTAL_ARRAY_KEY_CHARS + 512);
    const keyCapExtractor = createIncrementalJsonArrayExtractor({ arrayField: "nodes" });
    expect(keyCapExtractor.push(`{"${hugeKey}":[1,2],"nodes":[{"title":"AfterHugeKey"}]}`)).toEqual(
      [{ title: "AfterHugeKey" }],
    );
    expect(keyCapExtractor.isArrayClosed()).toBe(true);

    const hugePayload = "a".repeat(MAX_INCREMENTAL_ARRAY_ITEM_CHARS + 1024);
    const itemCapExtractor = createIncrementalJsonArrayExtractor();
    expect(itemCapExtractor.push(`[{"blob":"${hugePayload}"},{"title":"AfterHugeItem"}]`)).toEqual([
      { title: "AfterHugeItem" },
    ]);
    expect(itemCapExtractor.getCompletedCount()).toBe(1);
    expect(itemCapExtractor.isArrayClosed()).toBe(true);

    // 4. GeminiAdapter strips prototype-pollution keys on both incoming functionCall.args and outgoing functionResponse.response
    let capturedGeminiBody: Record<string, unknown> = {};
    const gemini = new GeminiAdapter();
    const gemChunks = await collectChunks(
      gemini.stream(
        makeRequest({
          requestId: "req-gem-proto",
          model: "gemini-2.5-pro",
          tools: sampleTools,
          messages: [
            { role: "user", content: "Run tool" },
            {
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: "call_1",
                  name: "create_node",
                  argumentsJson: '{"title":"T"}',
                },
              ],
            },
            {
              role: "tool",
              toolCallId: "call_1",
              toolName: "create_node",
              content: '{"__proto__":{"polluted":true},"constructor":"bad","ok":true}',
            },
          ],
        }),
        {
          profile: makeProfile({
            adapterKind: "gemini",
            baseUrl: "https://generativelanguage.googleapis.com",
            defaultModel: "gemini-2.5-pro",
          }),
          resolveSecret: async () => "AIza-gem-proto",
          fetchImpl: async (_input, init) => {
            capturedGeminiBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            return sseResponse([
              'data: {"candidates":[{"content":{"parts":[{"functionCall":{"name":"create_node","args":{"__proto__":{"p":1},"nested":{"prototype":"bad","ok":1},"title":"Clean"}}}]},"finishReason":"STOP"}]}\n\n',
            ]);
          },
        },
      ),
    );

    const sentContents = capturedGeminiBody.contents as Array<{
      role: string;
      parts: Array<Record<string, unknown>>;
    }>;
    const fnRespPart = sentContents[2]?.parts[0]?.functionResponse as Record<string, unknown>;
    expect(fnRespPart?.response).toEqual({ ok: true });
    expect(JSON.stringify(fnRespPart?.response)).not.toContain("__proto__");
    expect(JSON.stringify(fnRespPart?.response)).not.toContain("constructor");

    const gemDoneCall = gemChunks.find(
      (c): c is Extract<StreamChunk, { type: "tool_call_done" }> => c.type === "tool_call_done",
    );
    expect(gemDoneCall?.call.arguments).toEqual({ nested: { ok: 1 }, title: "Clean" });
    expect(gemDoneCall?.call.argumentsJson).not.toContain("__proto__");
    expect(gemDoneCall?.call.argumentsJson).not.toContain("prototype");
  });

  it("[v1.2-L1 R1 P1-5] AnthropicAdapter retries ONCE omitting web_search_20250305 when rejected, preserves custom tools, and emits TOOLS_UNSUPPORTED only if custom tools also fail", async () => {
    const adapter = new AnthropicAdapter();

    // 1. web_search_20250305 rejected -> retries ONCE omitting web_search_20250305 while keeping custom tools -> succeeds
    const bodies1: Array<Record<string, unknown>> = [];
    const chunks1 = await collectChunks(
      adapter.stream(
        makeRequest({
          model: "claude-sonnet-4-5",
          tools: sampleTools,
          enableProviderWebSearch: true,
        }),
        {
          profile: makeProfile({
            adapterKind: "anthropic",
            baseUrl: "https://api.anthropic.com",
            defaultModel: "claude-sonnet-4-5",
          }),
          resolveSecret: async () => "sk-ant-ws",
          fetchImpl: async (_input, init) => {
            const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
            bodies1.push(parsed);
            if (bodies1.length === 1) {
              return new Response(
                JSON.stringify({
                  type: "error",
                  error: {
                    type: "invalid_request_error",
                    message: `Unsupported tool type: ${ANTHROPIC_WEB_SEARCH_TOOL_TYPE}`,
                  },
                }),
                { status: 400, headers: { "Content-Type": "application/json" } },
              );
            }
            return sseResponse([
              'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_ws","name":"create_node","input":{}}}\n\n',
              'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"title\\":\\"Custom OK\\"}"}}\n\n',
              'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
              'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"}}\n\n',
            ]);
          },
        },
      ),
    );
    expect(bodies1).toHaveLength(2);
    expect(bodies1[0]?.tools).toHaveLength(3);
    expect(bodies1[1]?.tools).toHaveLength(2);
    expect(JSON.stringify(bodies1[1]?.tools)).not.toContain(ANTHROPIC_WEB_SEARCH_TOOL_TYPE);
    expect(chunks1.some((c) => c.type === "tool_call_done" && c.call.name === "create_node")).toBe(
      true,
    );

    // 2. Attempt 1 rejects web_search_20250305, attempt 2 (custom tools only) rejects tools -> emits TOOLS_UNSUPPORTED
    const bodies2: Array<Record<string, unknown>> = [];
    const chunks2 = await collectChunks(
      adapter.stream(
        makeRequest({
          model: "claude-compat-notools",
          tools: sampleTools,
          enableProviderWebSearch: true,
        }),
        {
          profile: makeProfile({
            adapterKind: "anthropic",
            baseUrl: "https://compat.example.com/anthropic",
            defaultModel: "claude-compat-notools",
          }),
          resolveSecret: async () => "sk-ant-ws2",
          fetchImpl: async (_input, init) => {
            bodies2.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
            if (bodies2.length === 1) {
              return new Response(
                JSON.stringify({
                  error: { message: "web_search_20250305 is not supported on this endpoint" },
                }),
                { status: 400, headers: { "Content-Type": "application/json" } },
              );
            }
            return new Response(
              JSON.stringify({
                error: { message: "tools: Extra inputs are not permitted on this model" },
              }),
              { status: 422, headers: { "Content-Type": "application/json" } },
            );
          },
        },
      ),
    );
    expect(bodies2).toHaveLength(2);
    expect(chunks2).toHaveLength(1);
    expect(chunks2[0]).toMatchObject({
      type: "error",
      code: "TOOLS_UNSUPPORTED",
      retryable: false,
    });
  });

  it("[v1.2-L1 R1 P2-2] GeminiAdapter omits empty object properties:{} and falls back on multi-tool/grounding rejection", async () => {
    expect(
      sanitizeGeminiSchema({
        type: "object",
        properties: {},
        additionalProperties: false,
      }),
    ).toEqual({ type: "object" });

    const adapter = new GeminiAdapter();
    const bodies: Array<Record<string, unknown>> = [];
    const chunks = await collectChunks(
      adapter.stream(
        makeRequest({
          model: "gemini-2.5-flash",
          tools: sampleTools,
          enableProviderWebSearch: true,
        }),
        {
          profile: makeProfile({
            adapterKind: "gemini",
            baseUrl: "https://generativelanguage.googleapis.com",
            defaultModel: "gemini-2.5-flash",
          }),
          resolveSecret: async () => "AIza-gem-ground",
          fetchImpl: async (_input, init) => {
            bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
            if (bodies.length === 1) {
              return new Response(
                JSON.stringify({
                  error: {
                    code: 400,
                    status: "INVALID_ARGUMENT",
                    message: "Multi-tool grounding is not supported with function declarations.",
                  },
                }),
                { status: 400, headers: { "Content-Type": "application/json" } },
              );
            }
            return sseResponse([
              'data: {"candidates":[{"content":{"parts":[{"text":"OK"}]},"finishReason":"STOP"}]}\n\n',
            ]);
          },
        },
      ),
    );
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.tools).toHaveLength(2);
    expect(bodies[1]?.tools).toHaveLength(1);
    expect(chunks.some((c) => c.type === "delta" && c.text === "OK")).toBe(true);
  });
});
