import { describe, expect, it, vi } from "vitest";
import {
  CHAT_MESSAGE_BOUNDS,
  DEFAULT_SYNCED_USER_SETTINGS,
  DEFAULT_USER_SETTINGS_ID,
  isValidSyncedUserSettings,
  parseSyncedUserSettingsJson,
  TABLE_BOUNDS,
  USER_SETTINGS_BOUNDS,
} from "../schema/domain.js";
import {
  compareLwwStamp,
  isCloudSafeProviderProfilePayload,
  isIncomingLwwWinner,
  isSyncEntityName,
  isSyncOp,
  isSyncPullResetResponse,
  isSyncPullResponse,
  isSyncPushRequest,
  isSyncPushResponse,
  isSyncSnapshotResponse,
  isValidChatMessageSyncPayload,
  isValidNodeSyncPayload,
  isValidTableJson,
  isValidUserSettingsSyncPayload,
  isValidWorkspaceSyncPayload,
  MAX_SYNC_PUSH_BATCH_SIZE,
  nextMonotonicTimestamp,
  SYNC_ENTITY_NAMES,
} from "./protocol.js";

describe("sync protocol deterministic LWW & contracts", () => {
  it("orders LWW stamps deterministically by (updatedAt, clientRev, clientId)", () => {
    expect(
      compareLwwStamp(
        { updatedAt: 200, clientRev: 1, clientId: "a" },
        { updatedAt: 100, clientRev: 9, clientId: "z" },
      ),
    ).toBe(1);

    expect(
      compareLwwStamp(
        { updatedAt: 200, clientRev: 3, clientId: "a" },
        { updatedAt: 200, clientRev: 2, clientId: "z" },
      ),
    ).toBe(1);

    expect(
      compareLwwStamp(
        { updatedAt: 200, clientRev: 3, clientId: "client-b" },
        { updatedAt: 200, clientRev: 3, clientId: "client-a" },
      ),
    ).toBe(1);

    expect(
      compareLwwStamp(
        { updatedAt: 200, clientRev: 3, clientId: "client-a" },
        { updatedAt: 200, clientRev: 3, clientId: "client-a" },
      ),
    ).toBe(0);

    expect(
      isIncomingLwwWinner(
        { updatedAt: 200, clientRev: 3, clientId: "client-a" },
        { updatedAt: 200, clientRev: 3, clientId: "client-a" },
      ),
    ).toBe(false);
    expect(
      isIncomingLwwWinner(
        { updatedAt: 200, clientRev: 4, clientId: "client-a" },
        { updatedAt: 200, clientRev: 3, clientId: "client-z" },
      ),
    ).toBe(true);
  });

  it("computes strictly monotonic timestamps with safe finite-number handling", () => {
    expect(nextMonotonicTimestamp(1000, 500)).toBe(1000);
    expect(nextMonotonicTimestamp(1000, 1000)).toBe(1001);
    expect(nextMonotonicTimestamp(950, 1000)).toBe(1001);
    expect(nextMonotonicTimestamp(1000, null)).toBe(1000);
    expect(nextMonotonicTimestamp(1000, undefined)).toBe(1000);
    expect(nextMonotonicTimestamp(Number.NaN, 1000)).toBe(1001);
    expect(nextMonotonicTimestamp(1000, Number.POSITIVE_INFINITY)).toBe(1000);
  });

  it("validates sync entity names, ops, push requests, and responses", () => {
    expect(isSyncEntityName("workspaces")).toBe(true);
    expect(isSyncEntityName("workspace_links")).toBe(true);
    expect(isSyncEntityName("nodes")).toBe(true);
    expect(isSyncEntityName("edges")).toBe(true);
    expect(isSyncEntityName("provider_profiles")).toBe(true);
    expect(isSyncEntityName("user_settings")).toBe(true);
    expect(isSyncEntityName("users")).toBe(false);

    const validOp = {
      opId: "op-1",
      entity: "workspaces" as const,
      id: "ws-1",
      record: { title: "Focus" },
      updatedAt: 1000,
      clientRev: 1,
      deletedAt: null,
    };

    expect(isSyncOp(validOp)).toBe(true);
    expect(isSyncOp({ ...validOp, clientRev: 0 })).toBe(false);
    expect(isSyncOp({ ...validOp, updatedAt: Number.NaN })).toBe(false);
    expect(isSyncOp({ ...validOp, opId: "  " })).toBe(false);

    expect(isSyncPushRequest({ clientId: "web-1", ops: [validOp] })).toBe(true);
    expect(
      isSyncPushRequest({
        clientId: "web-1",
        ops: Array.from({ length: MAX_SYNC_PUSH_BATCH_SIZE + 1 }, (_, i) => ({
          ...validOp,
          opId: `op-${i}`,
        })),
      }),
    ).toBe(false);

    expect(
      isSyncPushResponse({
        serverSeq: 5,
        accepted: [{ opId: "op-1", seq: 5 }],
        conflicts: [],
      }),
    ).toBe(true);

    const emptyChanges = {
      workspaces: [],
      workspace_links: [],
      nodes: [],
      edges: [],
      provider_profiles: [],
    };
    expect(
      isSyncPullResponse({
        headSeq: 10,
        nextCursor: 10,
        hasMore: false,
        changes: emptyChanges,
      }),
    ).toBe(true);
    expect(isSyncPullResetResponse({ resetRequired: true, headSeq: 10 })).toBe(true);
    expect(isSyncSnapshotResponse({ headSeq: 10, changes: emptyChanges })).toBe(true);
  });

  it("strictly validates SyncedUserSettings and user_settings sync ops (8 KiB cap, prototype pollution, plaintext secrets)", () => {
    const validSettings = {
      ...DEFAULT_SYNCED_USER_SETTINGS,
      theme: "star" as const,
      enablePromptCache: false,
      defaultNewWorkspaceCardKind: "note" as const,
      motionPreference: "reduced" as const,
      atlasFloatEnabled: false,
      defaultProfileId: "prof_primary_1",
    };

    expect(isValidSyncedUserSettings(validSettings)).toBe(true);
    expect(parseSyncedUserSettingsJson(JSON.stringify(validSettings))).toEqual(validSettings);
    expect(
      isSyncOp({
        opId: "op-settings-1",
        entity: "user_settings",
        id: DEFAULT_USER_SETTINGS_ID,
        record: { settings_json: JSON.stringify(validSettings) },
        updatedAt: 5_000,
        clientRev: 1,
        deletedAt: null,
      }),
    ).toBe(true);

    // Reject unknown fields, prototype pollution keys, plaintext secret keys, and secret-like values
    expect(isValidSyncedUserSettings({ ...validSettings, extraField: true })).toBe(false);
    expect(
      parseSyncedUserSettingsJson(
        `{"theme":"paper","enablePromptCache":true,"defaultNewWorkspaceCardKind":"note","motionPreference":"system","atlasFloatEnabled":true,"defaultProfileId":null,"__proto__":{"polluted":true}}`,
      ),
    ).toBeNull();
    expect(
      isValidUserSettingsSyncPayload({
        settings_json: JSON.stringify({ ...validSettings, apiKey: "sk-leaked-secret" }),
      }),
    ).toBe(false);
    expect(
      isValidSyncedUserSettings({
        ...validSettings,
        defaultProfileId: "sk-proj-leaked-api-key-value-123456",
      }),
    ).toBe(false);

    // Reject oversized > 8192 UTF-8 byte payloads BEFORE calling JSON.parse / containsPlaintextSecretField
    const oversizedJson = `${" ".repeat(USER_SETTINGS_BOUNDS.maxJsonBytes)}${JSON.stringify(validSettings)}`;
    expect(parseSyncedUserSettingsJson(oversizedJson)).toBeNull();

    const multiByteOversizedSettingsJson = JSON.stringify({
      ...validSettings,
      defaultProfileId: "汉".repeat(3000),
    });
    expect(multiByteOversizedSettingsJson.length).toBeLessThan(USER_SETTINGS_BOUNDS.maxJsonBytes);
    expect(new TextEncoder().encode(multiByteOversizedSettingsJson).byteLength).toBeGreaterThan(
      USER_SETTINGS_BOUNDS.maxJsonBytes,
    );
    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      expect(isValidUserSettingsSyncPayload({ settings_json: oversizedJson })).toBe(false);
      expect(
        isValidUserSettingsSyncPayload({ settings_json: multiByteOversizedSettingsJson }),
      ).toBe(false);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }

    // Tombstone user_settings consistently permits omitted settings_json, "{}", or "" (while non-tombstone rejects them)
    expect(isValidUserSettingsSyncPayload({}, true)).toBe(true);
    expect(isValidUserSettingsSyncPayload({ settings_json: "{}" }, true)).toBe(true);
    expect(isValidUserSettingsSyncPayload({ settings_json: "" }, true)).toBe(true);
    expect(isValidUserSettingsSyncPayload({ settings_json: "{}" }, false)).toBe(false);
    expect(isValidUserSettingsSyncPayload({ settings_json: "" }, false)).toBe(false);
    expect(
      isSyncOp({
        opId: "op-settings-tomb-empty",
        entity: "user_settings",
        id: DEFAULT_USER_SETTINGS_ID,
        record: { settings_json: "" },
        updatedAt: 5_001,
        clientRev: 2,
        deletedAt: 5_001,
      }),
    ).toBe(true);
    expect(
      isSyncOp({
        opId: "op-settings-tomb-braces",
        entity: "user_settings",
        id: DEFAULT_USER_SETTINGS_ID,
        record: { settings_json: "{}" },
        updatedAt: 5_002,
        clientRev: 3,
        deletedAt: 5_002,
      }),
    ).toBe(true);
  });

  it("supports v0.3.2 fontScale in SyncedUserSettings with backward-compatible default and strict whitelist", () => {
    // Legacy payloads omitting fontScale remain valid and default to "standard"
    const legacyWithoutFontScale = {
      theme: "paper" as const,
      enablePromptCache: true,
      defaultNewWorkspaceCardKind: "note" as const,
      motionPreference: "system" as const,
      atlasFloatEnabled: true,
      defaultProfileId: null,
    };
    expect(isValidSyncedUserSettings(legacyWithoutFontScale)).toBe(true);
    expect(parseSyncedUserSettingsJson(JSON.stringify(legacyWithoutFontScale))).toEqual({
      ...legacyWithoutFontScale,
      fontScale: "standard",
    });

    // All 4 valid FontScaleId tiers pass strict validation and round-trip cleanly
    for (const fontScale of ["compact", "standard", "large", "xlarge"] as const) {
      const candidate = { ...DEFAULT_SYNCED_USER_SETTINGS, fontScale };
      expect(isValidSyncedUserSettings(candidate)).toBe(true);
      expect(parseSyncedUserSettingsJson(JSON.stringify(candidate))).toEqual(candidate);
      expect(isValidUserSettingsSyncPayload({ settings_json: JSON.stringify(candidate) })).toBe(
        true,
      );
    }

    // Invalid fontScale values are rejected strictly
    for (const invalidFontScale of ["huge", "tiny", "", null, 123, true, {}]) {
      const badCandidate = {
        ...DEFAULT_SYNCED_USER_SETTINGS,
        fontScale: invalidFontScale,
      };
      expect(isValidSyncedUserSettings(badCandidate)).toBe(false);
      expect(parseSyncedUserSettingsJson(JSON.stringify(badCandidate))).toBeNull();
      expect(isValidUserSettingsSyncPayload({ settings_json: JSON.stringify(badCandidate) })).toBe(
        false,
      );
    }
  });

  it("rejects local_only and plaintext secret provider_profiles sync ops", () => {
    const encrypted = JSON.stringify({ v: 1, salt: "c2FsdA==", iv: "aXY=", ct: "Y3Q=" });
    const baseOp = {
      opId: "op-p1",
      entity: "provider_profiles" as const,
      id: "prof-1",
      record: {
        name: "OpenAI",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o-mini",
        config_json: JSON.stringify({ temperature: 0.7 }),
        encrypted_secret: encrypted,
        sync_scope: "cloud",
      },
      updatedAt: 2000,
      clientRev: 1,
      deletedAt: null,
    };

    expect(isSyncOp(baseOp)).toBe(true);
    expect(isCloudSafeProviderProfilePayload(baseOp.record)).toBe(true);

    // Reject local_only in both snake_case and camelCase
    expect(isSyncOp({ ...baseOp, record: { ...baseOp.record, sync_scope: "local_only" } })).toBe(
      false,
    );
    expect(isSyncOp({ ...baseOp, record: { ...baseOp.record, syncScope: "local_only" } })).toBe(
      false,
    );

    // Reject plaintext secrets at top-level or inside config_json
    for (const secretField of ["apiKey", "api_key", "secret", "token", "accessToken", "password"]) {
      expect(
        isSyncOp({
          ...baseOp,
          record: { ...baseOp.record, [secretField]: "sk-live-secret" },
        }),
      ).toBe(false);
    }

    expect(
      isSyncOp({
        ...baseOp,
        record: {
          ...baseOp.record,
          config_json: JSON.stringify({ apiKey: "sk-hidden-in-config" }),
        },
      }),
    ).toBe(false);

    // Reject unencrypted string in encrypted_secret
    expect(
      isSyncOp({
        ...baseOp,
        record: { ...baseOp.record, encrypted_secret: "sk-plaintext-pretending" },
      }),
    ).toBe(false);

    // Reject local_cli when sync_scope/syncScope is omitted (defaults to local_only) or forced to cloud
    const { sync_scope: _omitScope, ...recordWithoutScope } = baseOp.record;
    expect(
      isCloudSafeProviderProfilePayload({
        ...recordWithoutScope,
        adapter_kind: "local_cli",
      }),
    ).toBe(false);
    expect(
      isSyncOp({
        ...baseOp,
        record: {
          ...recordWithoutScope,
          adapterKind: "local_cli",
        },
      }),
    ).toBe(false);
    expect(
      isSyncOp({
        ...baseOp,
        record: {
          ...baseOp.record,
          adapter_kind: "local_cli",
          sync_scope: "cloud",
        },
      }),
    ).toBe(false);

    // Reject 9-level deeply nested config payload (fail-closed depth guard)
    let deepConfig: Record<string, unknown> = { ok: true };
    for (let i = 0; i < 9; i += 1) {
      deepConfig = { nested: deepConfig };
    }
    expect(
      isSyncOp({
        ...baseOp,
        record: {
          ...baseOp.record,
          config_json: JSON.stringify(deepConfig),
        },
      }),
    ).toBe(false);
  });

  it("validates v0.2 workspace/node sync fields while staying backward-compatible with v0.1 payloads", () => {
    // v0.1 payloads omitting default_card_kind, is_root, table_json pass cleanly
    expect(isValidWorkspaceSyncPayload({ title: "Legacy Workspace" })).toBe(true);
    expect(isValidNodeSyncPayload({ workspace_id: "ws-1", kind: "note", title: "Legacy" })).toBe(
      true,
    );

    // v0.2 workspace default_card_kind validation
    expect(isValidWorkspaceSyncPayload({ title: "Table WS", default_card_kind: "table" })).toBe(
      true,
    );
    expect(isValidWorkspaceSyncPayload({ title: "Bad WS", default_card_kind: "kanban" })).toBe(
      false,
    );
    expect(isValidWorkspaceSyncPayload({ title: "Null WS", default_card_kind: null })).toBe(false);

    // v0.2 node table_json + key-presence null safety + is_root + ai_meta_json validation
    const validTable = JSON.stringify({
      columns: [{ id: "c1", label: "Col 1" }],
      rows: [{ id: "r1", cells: { c1: "Value" } }],
    });
    expect(isValidTableJson(validTable)).toBe(true);
    expect(
      isValidNodeSyncPayload({
        workspace_id: "ws-1",
        kind: "table",
        is_root: 1,
        table_json: validTable,
      }),
    ).toBe(true);
    // Explicit null clear on table_json is valid (and not swallowed by fallback)
    expect(
      isValidNodeSyncPayload({
        workspace_id: "ws-1",
        kind: "note",
        table_json: null,
        table: "ignored-when-table_json-present",
      }),
    ).toBe(true);
    // Invalid is_root and invalid table_json rejected
    expect(isValidNodeSyncPayload({ workspace_id: "ws-1", kind: "note", is_root: 2 })).toBe(false);
    expect(isValidNodeSyncPayload({ workspace_id: "ws-1", kind: "note", is_root: null })).toBe(
      false,
    );
    expect(
      isValidNodeSyncPayload({
        workspace_id: "ws-1",
        kind: "table",
        table_json: '{"columns":"not-array"}',
      }),
    ).toBe(false);
    expect(
      isValidNodeSyncPayload({
        workspace_id: "ws-1",
        kind: "ai_branch",
        ai_meta_json: JSON.stringify({ keyPointsSource: "bogus" }),
      }),
    ).toBe(false);
  });

  it("[PR11 R2 P1-1/P1-2/P1-3] enforces 256 KiB UTF-8 pre-parse cap on table_json/table and rejects prototype/orphan keys", () => {
    // 1. Pre-parse UTF-8 byte cap: multibyte CJK string (< 262,144 UTF-16 code units, > 262,144 UTF-8 bytes)
    // MUST fast-reject BEFORE calling JSON.parse!
    const multiBytePayload = JSON.stringify({
      columns: [{ id: "c1", label: "Col" }],
      rows: Array.from({ length: 180 }, (_, i) => ({
        id: `r-${i}`,
        cells: { c1: "汉".repeat(500) },
      })),
    });
    expect(multiBytePayload.length).toBeLessThan(TABLE_BOUNDS.maxJsonBytes);
    expect(new TextEncoder().encode(multiBytePayload).byteLength).toBeGreaterThan(
      TABLE_BOUNDS.maxJsonBytes,
    );

    const parseSpy = vi.spyOn(JSON, "parse");
    try {
      expect(isValidTableJson(multiBytePayload)).toBe(false);
      expect(parseSpy).not.toHaveBeenCalled();

      // Huge ASCII string also fast-rejects without calling JSON.parse
      const hugeAscii = `{"columns":[],"rows":[],"padding":"${"a".repeat(TABLE_BOUNDS.maxJsonBytes + 10)}"}`;
      expect(isValidTableJson(hugeAscii)).toBe(false);
      expect(parseSpy).not.toHaveBeenCalled();
    } finally {
      parseSpy.mockRestore();
    }

    // 2. Object `table` branch in isValidNodeSyncPayload ALSO enforces 256 KiB UTF-8 serialized byte cap
    const oversizedTableObject = {
      columns: [{ id: "c1", label: "Col" }],
      rows: Array.from({ length: 180 }, (_, i) => ({
        id: `r-${i}`,
        cells: { c1: "汉".repeat(500) },
      })),
    };
    expect(
      isValidNodeSyncPayload({
        workspace_id: "ws-1",
        kind: "table",
        table: oversizedTableObject,
      }),
    ).toBe(false);

    // 3. Valid table strictly under 256 KiB passes cleanly
    const compactTable = {
      columns: [{ id: "c1", label: "Col" }],
      rows: [{ id: "r1", cells: { c1: "汉".repeat(100) } }],
    };
    expect(isValidTableJson(JSON.stringify(compactTable))).toBe(true);
    expect(
      isValidNodeSyncPayload({
        workspace_id: "ws-1",
        kind: "table",
        table: compactTable,
      }),
    ).toBe(true);

    // 4. Prototype keys & undeclared orphan cell keys rejected via sync payload
    expect(
      isValidTableJson(
        '{"columns":[{"id":"c1","label":"A"}],"rows":[{"id":"r1","cells":{"__proto__":"pwn"}}]}',
      ),
    ).toBe(false);
    expect(
      isValidTableJson(
        '{"columns":[{"id":"c1","label":"A"}],"rows":[{"id":"r1","cells":{"c1":"ok","orphan":"bad"}}]}',
      ),
    ).toBe(false);
  });

  it("validates chat_messages as the 7th sync entity with strict role, workspace_id, UTF-8 byte caps, JSON checks, and secret rejection", () => {
    expect(SYNC_ENTITY_NAMES).toHaveLength(7);
    expect(isSyncEntityName("chat_messages")).toBe(true);

    expect(
      isSyncOp({
        opId: "op-chat-valid",
        entity: "chat_messages",
        id: "msg-1",
        record: {
          workspace_id: "ws-1",
          role: "assistant",
          content: "已生成 2 个节点",
          ops_json: JSON.stringify([{ op: "create_node", title: "节点 A" }]),
          referenced_node_ids_json: JSON.stringify(["n-1"]),
          applied_summary_json: JSON.stringify({ createdNodes: 1 }),
          model: "claude-sonnet-4-5",
        },
        updatedAt: 1000,
        clientRev: 1,
        deletedAt: null,
      }),
    ).toBe(true);

    expect(
      isValidChatMessageSyncPayload({ workspace_id: "ws-1", role: "system", content: "hi" }),
    ).toBe(false);
    expect(isValidChatMessageSyncPayload({ workspace_id: "", role: "user", content: "hi" })).toBe(
      false,
    );
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "user",
        content: "a".repeat(CHAT_MESSAGE_BOUNDS.maxContentBytes + 1),
      }),
    ).toBe(false);
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        ops_json: "{invalid",
      }),
    ).toBe(false);
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "user",
        referenced_node_ids_json: JSON.stringify([123]),
      }),
    ).toBe(false);
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        applied_summary_json: JSON.stringify({ apiKey: "sk-leak" }),
      }),
    ).toBe(false);

    expect(isValidChatMessageSyncPayload({ workspace_id: "ws-1", role: "user" }, true)).toBe(true);
    expect(isValidChatMessageSyncPayload({ role: "invalid" }, true)).toBe(false);
  });

  it("[v0.6 R2 P1-1/P2-1] allows OAuth/JWT/Token discussion tables in chat_messages while enforcing JSON array/object shapes, depth fail-closed, and secret rejection", () => {
    const oauthTable = {
      columns: [
        { id: "token", label: "Token" },
        { id: "secret", label: "Secret Storage" },
      ],
      rows: [
        {
          id: "row-1",
          cells: {
            token: "OAuth 2.0 Bearer Token / JWT",
            secret: "Vault-encrypted secret rotation",
          },
        },
      ],
    };

    // Valid AI-generated chat_message with OAuth/JWT table in both ops_json AND applied_summary_json.skipped
    expect(
      isSyncOp({
        opId: "op-chat-oauth-table",
        entity: "chat_messages",
        id: "msg-oauth-1",
        record: {
          workspace_id: "ws-1",
          role: "assistant",
          content: "已创建 OAuth / JWT 对比表。",
          ops_json: JSON.stringify([
            { op: "create_node", kind: "table", title: "OAuth Token 对比", table: oauthTable },
          ]),
          applied_summary_json: JSON.stringify({
            createdNodes: 1,
            skipped: [
              {
                reason: "duplicate",
                op: { op: "create_node", kind: "table", title: "OAuth", table: oauthTable },
              },
            ],
          }),
          model: "claude-sonnet-4-5",
        },
        updatedAt: 2_000,
        clientRev: 1,
        deletedAt: null,
      }),
    ).toBe(true);

    // Real plaintext API key field or secret value in chat_messages is still strictly fail-closed rejected
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        ops_json: JSON.stringify([
          {
            op: "create_node",
            kind: "table",
            title: "Leaked",
            table: {
              columns: [{ id: "col-1", label: "Key" }],
              rows: [{ id: "r1", cells: { "col-1": "sk-ant-api03-secretvalue12345" } }],
            },
          },
        ]),
      }),
    ).toBe(false);
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        ops_json: JSON.stringify([{ op: "create_node", apiKey: "sk-hidden" }]),
      }),
    ).toBe(false);

    // P2-1: ops_json must be a JSON array, applied_summary_json must be a JSON plain object
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        ops_json: JSON.stringify({ notAnArray: true }),
      }),
    ).toBe(false);
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        applied_summary_json: JSON.stringify(["not", "an", "object"]),
      }),
    ).toBe(false);

    // P2-1: hasForbiddenObjectKeysDeep fails closed when depth > maxDepth
    let deepNested: Record<string, unknown> = { ok: true };
    for (let i = 0; i < 10; i += 1) {
      deepNested = { nested: deepNested };
    }
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        ops_json: JSON.stringify([deepNested]),
      }),
    ).toBe(false);
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        applied_summary_json: JSON.stringify(deepNested),
      }),
    ).toBe(false);

    // [v0.6 R3 P1-1] Security bypass regressions:
    // 1. Malformed table column with nested secret object inside ops_json MUST be rejected
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        ops_json: JSON.stringify([
          {
            op: "create_node",
            kind: "table",
            title: "Bypass",
            table: {
              columns: [{ label: { apiKey: "sk-proj-secret1234567890" } }],
              rows: [],
            },
          },
        ]),
      }),
    ).toBe(false);
    // 2. Top-level `table` on chat_messages record (outside ops_json/applied_summary_json) is rejected
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        table: oauthTable,
      }),
    ).toBe(false);
    // 3. provider_profiles.config_json / config containing a `table` with secret-like keys MUST be rejected
    expect(
      isCloudSafeProviderProfilePayload({
        name: "Table Bypass",
        adapter_kind: "openai_compat",
        sync_scope: "cloud",
        config_json: JSON.stringify({ table: oauthTable }),
      }),
    ).toBe(false);
    expect(
      isCloudSafeProviderProfilePayload({
        name: "Table Bypass Obj",
        adapter_kind: "openai_compat",
        sync_scope: "cloud",
        config: { table: oauthTable },
      }),
    ).toBe(false);
  });

  it("[v0.7-M1 D2] accepts both legacy v0.6 and extended v0.7 applied_summary_json payloads without schema migration", () => {
    // Legacy v0.6 payload (none of the v0.7 optional fields present)
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        content: "旧版回执",
        applied_summary_json: JSON.stringify({
          createdNodes: 2,
          updatedNodes: 1,
          deletedNodes: 0,
          createdEdges: 2,
          deletedEdges: 0,
          skippedOps: 0,
          entries: [],
          affectedNodeIds: ["n1", "n2"],
          skipped: [],
        }),
      }),
    ).toBe(true);

    // Extended v0.7 payload with stepsCompleted, truncated, stepSummaries, remainingTargets, factSummary
    expect(
      isValidChatMessageSyncPayload({
        workspace_id: "ws-1",
        role: "assistant",
        content: "部分完成",
        applied_summary_json: JSON.stringify({
          createdNodes: 6,
          updatedNodes: 0,
          deletedNodes: 0,
          createdEdges: 6,
          deletedEdges: 0,
          skippedOps: 1,
          entries: [],
          affectedNodeIds: ["n1"],
          skipped: [{ reason: "malformed_json", detail: "bad line" }],
          stepsCompleted: 2,
          stepsPlanned: 3,
          truncated: true,
          intentDriftDetected: false,
          remainingTargets: [{ nodeId: "n4", title: "03 | 决策与规划" }],
          stepSummaries: [
            {
              step: 1,
              goal: "展开 01–02",
              createdNodes: 6,
              updatedNodes: 0,
              createdEdges: 6,
              skippedOps: 1,
              finishReason: "length",
            },
          ],
          factSummary: "部分完成：新增 6 个节点、6 条连线。",
        }),
      }),
    ).toBe(true);
  });
});
