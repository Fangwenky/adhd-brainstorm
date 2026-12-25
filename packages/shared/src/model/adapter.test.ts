import { describe, expect, it } from "vitest";
import {
  containsPlaintextSecretField,
  isAdapterKind,
  isCloudSafeProviderProfile,
  isContextMessage,
  isEncryptedSecretJson,
  isLocalCliBinary,
  isProviderProfile,
  isStreamChunk,
  isStreamErrorCode,
  isToolCallRequest,
  type ProviderProfile,
} from "./adapter.js";

describe("model adapter & cloud-safe ProviderProfile contracts", () => {
  const validEncryptedSecret = JSON.stringify({
    v: 1,
    salt: "c2FsdDE2Ynl0ZXM=",
    iv: "aXYxMmJ5dGVz",
    ct: "Y2lwaGVydGV4dA==",
  });

  const validCloudProfile: ProviderProfile = {
    id: "prof-openai",
    name: "OpenAI Primary",
    adapterKind: "openai_compat",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o",
    config: { temperature: 0.7 },
    encryptedSecret: validEncryptedSecret,
    syncScope: "cloud",
    createdAt: 1000,
    updatedAt: 1000,
    deletedAt: null,
  };

  it("validates adapter kinds, local CLI binaries, context messages, and stream chunks", () => {
    expect(isAdapterKind("openai_compat")).toBe(true);
    expect(isAdapterKind("anthropic")).toBe(true);
    expect(isAdapterKind("gemini")).toBe(true);
    expect(isAdapterKind("openrouter_oauth")).toBe(true);
    expect(isAdapterKind("local_cli")).toBe(true);
    expect(isAdapterKind("unofficial_cookie_oauth")).toBe(false);

    expect(isLocalCliBinary("claude")).toBe(true);
    expect(isLocalCliBinary("codex")).toBe(true);
    expect(isLocalCliBinary("agy")).toBe(true);
    expect(isLocalCliBinary("gemini")).toBe(true);
    expect(isLocalCliBinary("bash")).toBe(false);

    expect(isContextMessage({ role: "user", content: "hello" })).toBe(true);
    expect(isContextMessage({ role: "tool", content: "bad" })).toBe(false);

    expect(isStreamErrorCode("RATE_LIMITED")).toBe(true);
    expect(isStreamErrorCode("UNKNOWN_ERR")).toBe(false);

    expect(isStreamChunk({ type: "start", model: "gpt-4o", startedAt: 123 })).toBe(true);
    expect(isStreamChunk({ type: "delta", text: "hi" })).toBe(true);
    expect(isStreamChunk({ type: "thinking", text: "step 1" })).toBe(true);
    expect(isStreamChunk({ type: "usage", inputTokens: 10, outputTokens: 20 })).toBe(true);
    expect(
      isStreamChunk({
        type: "usage",
        inputTokens: 100,
        outputTokens: 20,
        cacheReadInputTokens: 80,
        cacheCreationInputTokens: 15,
      }),
    ).toBe(true);
    expect(isStreamChunk({ type: "usage", cacheReadInputTokens: -1 })).toBe(false);
    expect(isStreamChunk({ type: "usage", cacheCreationInputTokens: Number.NaN })).toBe(false);
    expect(isStreamChunk({ type: "done", finishReason: "stop" })).toBe(true);
    expect(
      isStreamChunk({
        type: "error",
        code: "AUTH_FAILED",
        message: "invalid key",
        retryable: false,
      }),
    ).toBe(true);
    expect(isStreamChunk({ type: "error", code: "BAD", message: "x", retryable: true })).toBe(
      false,
    );
    expect(isStreamChunk({ type: "done", finishReason: "crash" })).toBe(false);
  });

  it("accepts valid cloud ProviderProfile with null or v1/v2 encryptedSecret envelope and rejects invalid base64", () => {
    const validV2EncryptedSecret = JSON.stringify({
      v: 2,
      salt: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
      iv: "aXYxMmJ5dGVz",
      ct: "Y2lwaGVydGV4dA==",
    });

    expect(isEncryptedSecretJson(validEncryptedSecret)).toBe(true);
    expect(isEncryptedSecretJson(validV2EncryptedSecret)).toBe(true);
    expect(
      isEncryptedSecretJson(JSON.stringify({ v: 3, salt: "c2FsdA==", iv: "aXY=", ct: "Y3Q=" })),
    ).toBe(false);
    expect(
      isEncryptedSecretJson(JSON.stringify({ v: 2, salt: "not!base64", iv: "aXY=", ct: "Y3Q=" })),
    ).toBe(false);
    expect(isProviderProfile(validCloudProfile)).toBe(true);
    expect(isCloudSafeProviderProfile(validCloudProfile)).toBe(true);
    expect(
      isCloudSafeProviderProfile({ ...validCloudProfile, encryptedSecret: validV2EncryptedSecret }),
    ).toBe(true);
    expect(isCloudSafeProviderProfile({ ...validCloudProfile, encryptedSecret: null })).toBe(true);
  });

  it("rejects local_only profiles from cloud sync while allowing them locally", () => {
    const localCliProfile: ProviderProfile = {
      id: "prof-claude-cli",
      name: "Local Claude CLI",
      adapterKind: "local_cli",
      baseUrl: "",
      defaultModel: "claude-sonnet",
      config: { cliBinary: "claude" },
      encryptedSecret: null,
      syncScope: "local_only",
      createdAt: 1000,
      updatedAt: 1000,
      deletedAt: null,
    };

    expect(isProviderProfile(localCliProfile)).toBe(true);
    expect(isCloudSafeProviderProfile(localCliProfile)).toBe(false);
    expect(
      isProviderProfile({
        ...localCliProfile,
        config: { cliBinary: "sh" },
      }),
    ).toBe(false);
  });

  it("rejects any plaintext secret fields at top level or nested in config", () => {
    const forbiddenFields = [
      "apiKey",
      "api_key",
      "secret",
      "token",
      "accessToken",
      "password",
      "Authorization",
      "x-api-key",
    ];

    for (const field of forbiddenFields) {
      expect(containsPlaintextSecretField({ [field]: "sk-123" })).toBe(true);
      expect(isProviderProfile({ ...validCloudProfile, [field]: "sk-123" })).toBe(false);
      expect(isCloudSafeProviderProfile({ ...validCloudProfile, [field]: "sk-123" })).toBe(false);
      expect(
        isCloudSafeProviderProfile({
          ...validCloudProfile,
          config: { nested: { [field]: "sk-123" } },
        }),
      ).toBe(false);
    }

    // Reject raw plaintext stuffed into encryptedSecret
    expect(
      isCloudSafeProviderProfile({
        ...validCloudProfile,
        encryptedSecret: "sk-proj-raw-plaintext",
      }),
    ).toBe(false);
    expect(
      isCloudSafeProviderProfile({
        ...validCloudProfile,
        encryptedSecret: JSON.stringify({ v: 1, salt: "a", iv: "b", ct: "c", apiKey: "leak" }),
      }),
    ).toBe(false);
  });

  it("fails closed on 9-level deeply nested objects and rejects local_cli from cloud sync", () => {
    let eightLevels: Record<string, unknown> = { ok: "safe" };
    for (let i = 0; i < 7; i += 1) {
      eightLevels = { nested: eightLevels };
    }
    expect(containsPlaintextSecretField(eightLevels)).toBe(false);

    let nineLevelsBenign: Record<string, unknown> = { ok: "too-deep" };
    for (let i = 0; i < 9; i += 1) {
      nineLevelsBenign = { nested: nineLevelsBenign };
    }
    expect(containsPlaintextSecretField(nineLevelsBenign)).toBe(true);

    let nineLevelsSecret: Record<string, unknown> = { apiKey: "sk-deep-bypass" };
    for (let i = 0; i < 9; i += 1) {
      nineLevelsSecret = { nested: nineLevelsSecret };
    }
    expect(containsPlaintextSecretField(nineLevelsSecret)).toBe(true);

    // local_cli is rejected from cloud sync even if syncScope is erroneously set to "cloud"
    expect(
      isCloudSafeProviderProfile({
        ...validCloudProfile,
        adapterKind: "local_cli",
        syncScope: "cloud",
      }),
    ).toBe(false);
  });

  it("[v0.6 R2/R3 P1-1/P2-7] scopes TableData cell-key exemption to explicit opt-in, audits malformed table shapes, and rejects real secrets & >64KiB JSON", () => {
    // Legitimate TableData discussing OAuth/JWT/Token with column IDs like "token" / "secret":
    // REJECTED by default (`allowTableCellKeys: false`), ALLOWED only with explicit opt-in!
    const oauthTableOp = {
      ops_json: JSON.stringify([
        {
          op: "create_node",
          kind: "table",
          title: "OAuth 2.0 & JWT 对比",
          table: {
            columns: [
              { id: "token", label: "Token 类型" },
              { id: "secret", label: "签名方式" },
            ],
            rows: [
              {
                id: "row-1",
                cells: {
                  token: "JWT Access Token (15m TTL)",
                  secret: "RS256 / HMAC-SHA256 Secret Key",
                },
              },
            ],
          },
        },
      ]),
    };
    expect(containsPlaintextSecretField(oauthTableOp)).toBe(true);
    expect(containsPlaintextSecretField(oauthTableOp, { allowTableCellKeys: true })).toBe(false);

    // [R3 P1-1 Mandatory Test 1]: Malformed table column with nested object inside `label`
    // MUST be rejected even when `allowTableCellKeys: true`!
    expect(
      containsPlaintextSecretField(
        {
          table: {
            columns: [{ label: { apiKey: "sk-proj-secret1234567890" } }],
            rows: [],
          },
        },
        { allowTableCellKeys: true },
      ),
    ).toBe(true);

    // Non-string nested object inside a declared table cell MUST also bail out and be rejected!
    expect(
      containsPlaintextSecretField(
        {
          table: {
            columns: [{ id: "token", label: "Token" }],
            rows: [{ id: "r1", cells: { token: { apiKey: "sk-nested-in-cell" } } }],
          },
        },
        { allowTableCellKeys: true },
      ),
    ).toBe(true);

    // Deeply nested table exceeding maxDepth fails closed even with `allowTableCellKeys: true`
    let deepTable: Record<string, unknown> = {
      table: {
        columns: [{ id: "col-1", label: "Safe" }],
        rows: [{ id: "r1", cells: { "col-1": "ok" } }],
      },
    };
    for (let i = 0; i < 6; i += 1) {
      deepTable = { nested: deepTable };
    }
    expect(containsPlaintextSecretField(deepTable, { allowTableCellKeys: true })).toBe(true);

    // [R3 P1-1 Mandatory Test 2]: `provider_profiles.config_json` / `config` containing a `table`
    // object with secret-like keys MUST be rejected (default false opt-in + config_json never exempt)!
    const tableBypassPayload = {
      table: {
        columns: [
          { id: "token", label: "Token" },
          { id: "apiKey", label: "Key" },
        ],
        rows: [
          {
            id: "r1",
            cells: { token: "my-raw-bearer-value", apiKey: "plain-raw-key" },
          },
        ],
      },
    };
    expect(containsPlaintextSecretField({ config_json: JSON.stringify(tableBypassPayload) })).toBe(
      true,
    );
    expect(
      containsPlaintextSecretField(
        { config_json: JSON.stringify(tableBypassPayload) },
        { allowTableCellKeys: true },
      ),
    ).toBe(true);
    expect(
      isCloudSafeProviderProfile({
        ...validCloudProfile,
        config: tableBypassPayload,
      }),
    ).toBe(false);

    // Real plaintext API key inside a table cell value is still fail-closed rejected
    const leakedKeyInCell = {
      ops_json: JSON.stringify([
        {
          op: "create_node",
          kind: "table",
          title: "Keys",
          table: {
            columns: [{ id: "col-1", label: "Value" }],
            rows: [{ id: "row-1", cells: { "col-1": "sk-proj-secretleak1234567890" } }],
          },
        },
      ]),
    };
    expect(containsPlaintextSecretField(leakedKeyInCell, { allowTableCellKeys: true })).toBe(true);

    // Undeclared orphan secret key inside row.cells or on column object is still rejected
    expect(
      containsPlaintextSecretField(
        {
          table: {
            columns: [{ id: "col-1", label: "A", apiKey: "sk-123" }],
            rows: [],
          },
        },
        { allowTableCellKeys: true },
      ),
    ).toBe(true);
    expect(
      containsPlaintextSecretField(
        {
          table: {
            columns: [{ id: "col-1", label: "A" }],
            rows: [{ id: "r1", cells: { "col-1": "ok", apiKey: "orphan-secret" } }],
          },
        },
        { allowTableCellKeys: true },
      ),
    ).toBe(true);

    // Oversized > 64 KiB serialized JSON string fails closed (consistent with depth overflow)
    expect(
      containsPlaintextSecretField({
        config_json: `{"pad":"${"a".repeat(65 * 1024)}"}`,
      }),
    ).toBe(true);
    expect(
      containsPlaintextSecretField(
        {
          ops_json: `[{"pad":"${"a".repeat(65 * 1024)}"}]`,
        },
        { allowTableCellKeys: true },
      ),
    ).toBe(true);
  });

  it("[v1.2-L1] validates native tool calling StreamChunk, ToolCallRequest, ContextMessage, and TOOLS_UNSUPPORTED error code", () => {
    expect(isStreamErrorCode("TOOLS_UNSUPPORTED")).toBe(true);

    expect(
      isToolCallRequest({
        id: "call_1",
        name: "create_node",
        argumentsJson: '{"title":"Root"}',
        arguments: { title: "Root" },
        thoughtSignature: "sig_gemini_opaque_token",
      }),
    ).toBe(true);
    expect(
      isToolCallRequest({
        id: "call_2",
        name: "inspect_spatial_layout",
        argumentsJson: "",
      }),
    ).toBe(true);
    expect(isToolCallRequest({ id: "", name: "create_node", argumentsJson: "{}" })).toBe(false);
    expect(
      isToolCallRequest({
        id: "call_1",
        name: "create_node",
        argumentsJson: "[]",
        arguments: [] as unknown as Record<string, unknown>,
      }),
    ).toBe(false);
    expect(
      isToolCallRequest({
        id: "call_1",
        name: "create_node",
        argumentsJson: "{}",
        thoughtSignature: 123,
      }),
    ).toBe(false);

    expect(
      isContextMessage({
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "call_1",
            name: "create_node",
            argumentsJson: '{"title":"Node A"}',
            arguments: { title: "Node A" },
            thoughtSignature: "sig-1",
          },
        ],
      }),
    ).toBe(true);
    expect(
      isContextMessage({
        role: "assistant",
        content: "",
        toolCalls: [{ id: "", name: "bad", argumentsJson: "{}" }],
      }),
    ).toBe(false);
    expect(
      isContextMessage({
        role: "tool",
        content: '{"ok":true}',
        toolCallId: "call_1",
        toolName: "create_node",
        isError: false,
      }),
    ).toBe(true);
    expect(
      isContextMessage({
        role: "tool",
        content: "missing toolCallId",
      }),
    ).toBe(false);
    expect(
      isContextMessage({
        role: "tool",
        content: "bad isError",
        toolCallId: "call_1",
        isError: "yes",
      }),
    ).toBe(false);

    expect(
      isStreamChunk({
        type: "tool_call_start",
        id: "call_1",
        name: "create_node",
        index: 0,
      }),
    ).toBe(true);
    expect(
      isStreamChunk({
        type: "tool_call_start",
        id: "call_1",
        name: "create_node",
        index: -1,
      }),
    ).toBe(false);
    expect(
      isStreamChunk({
        type: "tool_call_delta",
        id: "call_1",
        index: 0,
        argumentsDelta: '{"title":"Hi',
      }),
    ).toBe(true);
    expect(
      isStreamChunk({
        type: "tool_call_delta",
        id: "call_1",
        index: 1.5,
        argumentsDelta: "}",
      }),
    ).toBe(false);
    expect(
      isStreamChunk({
        type: "tool_call_done",
        index: 0,
        call: {
          id: "call_1",
          name: "create_node",
          argumentsJson: '{"title":"Hi"}',
          arguments: { title: "Hi" },
          thoughtSignature: "sig-xyz",
        },
      }),
    ).toBe(true);
    expect(
      isStreamChunk({
        type: "tool_call_done",
        index: 0,
        call: { id: "call_1", name: "", argumentsJson: "{}" },
      }),
    ).toBe(false);
    expect(isStreamChunk({ type: "done", finishReason: "tool_calls" })).toBe(true);
    expect(
      isStreamChunk({
        type: "error",
        code: "TOOLS_UNSUPPORTED",
        message: "HTTP 400: model does not support tools",
        retryable: false,
      }),
    ).toBe(true);
  });
});
