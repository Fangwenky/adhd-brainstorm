import { describe, expect, it } from "vitest";
import {
  AGENT_TOOL_DEFINITIONS,
  AGENT_TOOL_NAMES,
  type AgentExecutionMode,
  buildExploreSystemPrompt,
  buildSpatialLayoutSnapshot,
  buildToolCallingSystemPrompt,
  containsPlaintextSecretField,
  createAiBranchNode,
  createExploreMachineState,
  createNoteNode,
  DEFAULT_EXPLORE_LOOP_FUSE_CONFIG,
  DEFAULT_SYNCED_RESEARCH_SETTINGS,
  DEFAULT_SYNCED_USER_SETTINGS,
  type EncryptedSecretEnvelope,
  EXPLORE_MODE_TOOL_DEFINITIONS,
  executeInspectBranchTool,
  executeReadNodesTool,
  executeSearchWorkspaceTool,
  FAST_MODE_TOOL_DEFINITIONS,
  formatSpatialLayoutOverview,
  getToolsForMode,
  isAiNodeMeta,
  isContextMessage,
  isForbiddenSecretKey,
  isInteractiveAgentTool,
  isMutatingAgentTool,
  isNodeSourceCitation,
  isReadOnlyAgentTool,
  isResearchAgentTool,
  isSpatialAgentTool,
  isStreamChunk,
  isStreamErrorCode,
  isSyncedResearchSettings,
  isToolCallRequest,
  isValidAiMetaV02Fields,
  isValidSyncedUserSettings,
  isValidUserSettingsSyncPayload,
  LAYOUT_DENSITY_PRESETS,
  MAX_NODE_SOURCE_CITATIONS,
  NODE_SOURCE_CITATION_BOUNDS,
  normalizeSyncedResearchSettings,
  normalizeSyncedUserSettings,
  parseSyncedUserSettingsJson,
  recordExploreToolSignature,
  SEARCH_PROVIDER_IDS,
  type SyncedResearchSettings,
  type SyncedUserSettings,
  sanitizeNodeSourceCitations,
  shouldTriggerExploreCritic,
  solveArrangeNodes,
  solveMoveSubtree,
  solveOrganizeLayout,
  solveSetBranchSide,
  type ToolDefinition,
  transitionExploreMachine,
  validateToolDefinitionCrossProviderCompatibility,
  wrapExternalWebContentForPrompt,
} from "../index.js";

const VALID_ENVELOPE: EncryptedSecretEnvelope = {
  v: 2,
  salt: "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
  iv: "aXYxMmJ5dGVz",
  ct: "Y2lwaGVydGV4dA==",
};

describe("v1.2 Stage 0 frozen agent tool contracts", () => {
  it("freezes exactly 17 unique tool definitions that pass cross-provider JSON Schema compatibility", () => {
    expect(AGENT_TOOL_NAMES).toHaveLength(17);
    expect(AGENT_TOOL_DEFINITIONS).toHaveLength(17);

    const uniqueNames = new Set(AGENT_TOOL_DEFINITIONS.map((tool) => tool.name));
    expect(uniqueNames.size).toBe(17);
    expect(AGENT_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([...AGENT_TOOL_NAMES]);

    for (const def of AGENT_TOOL_DEFINITIONS) {
      expect(validateToolDefinitionCrossProviderCompatibility(def)).toEqual([]);
    }
  });

  it("rejects forbidden cross-provider JSON Schema constructs in validateToolDefinitionCrossProviderCompatibility", () => {
    const withRef = {
      name: "bad_ref",
      description: "Uses $ref",
      parameters: {
        type: "object",
        properties: {
          a: { $ref: "#/definitions/A", type: "string" },
        },
      },
    } as unknown as ToolDefinition;
    expect(
      validateToolDefinitionCrossProviderCompatibility(withRef).some((msg) => msg.includes("$ref")),
    ).toBe(true);

    for (const keyword of ["oneOf", "anyOf", "allOf"] as const) {
      const badComposite = {
        name: `bad_${keyword}`,
        description: `Uses ${keyword}`,
        parameters: {
          type: "object",
          properties: {
            x: { type: "string", [keyword]: [{ type: "string" }] },
          },
        },
      } as unknown as ToolDefinition;
      expect(
        validateToolDefinitionCrossProviderCompatibility(badComposite).some((msg) =>
          msg.includes(keyword),
        ),
      ).toBe(true);
    }

    const missingArrayItems = {
      name: "bad_array",
      description: "Array missing items",
      parameters: {
        type: "object",
        properties: {
          ids: { type: "array" },
        },
      },
    } as unknown as ToolDefinition;
    expect(
      validateToolDefinitionCrossProviderCompatibility(missingArrayItems).some((msg) =>
        msg.includes("items"),
      ),
    ).toBe(true);

    const undeclaredRequired = {
      name: "bad_required",
      description: "Required references missing prop",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
        },
        required: ["title", "ghostProp"],
      },
    } as unknown as ToolDefinition;
    expect(
      validateToolDefinitionCrossProviderCompatibility(undeclaredRequired).some((msg) =>
        msg.includes("ghostProp"),
      ),
    ).toBe(true);

    const badRootType = {
      name: "bad_root",
      description: "Root is array",
      parameters: {
        type: "array",
        items: { type: "string" },
      },
    } as unknown as ToolDefinition;
    expect(
      validateToolDefinitionCrossProviderCompatibility(badRootType).some((msg) =>
        msg.includes('must be "object"'),
      ),
    ).toBe(true);

    const badNameAndEmptyDesc = {
      name: "123 invalid name",
      description: "   ",
      parameters: { type: "object", properties: {} },
    } as unknown as ToolDefinition;
    const violations = validateToolDefinitionCrossProviderCompatibility(badNameAndEmptyDesc);
    expect(violations.length).toBeGreaterThanOrEqual(2);
  });

  it("accurately classifies read-only, mutating, spatial, research, and interactive tools", () => {
    const readOnly = AGENT_TOOL_NAMES.filter((name) => isReadOnlyAgentTool(name));
    const mutating = AGENT_TOOL_NAMES.filter((name) => isMutatingAgentTool(name));
    const spatial = AGENT_TOOL_NAMES.filter((name) => isSpatialAgentTool(name));
    const research = AGENT_TOOL_NAMES.filter((name) => isResearchAgentTool(name));
    const interactive = AGENT_TOOL_NAMES.filter((name) => isInteractiveAgentTool(name));

    expect(readOnly).toEqual([
      "read_nodes",
      "search_workspace",
      "inspect_branch",
      "inspect_spatial_layout",
      "web_search",
      "fetch_url",
    ]);
    expect(mutating).toEqual([
      "create_node",
      "update_node",
      "delete_node",
      "reparent_node",
      "connect_nodes",
      "convert_node_kind",
      "move_subtree",
      "set_branch_side",
      "arrange_nodes",
      "organize_layout",
    ]);
    expect(spatial).toEqual([
      "inspect_spatial_layout",
      "move_subtree",
      "set_branch_side",
      "arrange_nodes",
      "organize_layout",
    ]);
    expect(research).toEqual(["web_search", "fetch_url"]);
    expect(interactive).toEqual(["ask_user"]);

    // Partition sanity: read-only, mutating, and interactive are mutually disjoint and cover all 17 tools.
    expect(readOnly.length + mutating.length + interactive.length).toBe(17);
    for (const name of AGENT_TOOL_NAMES) {
      expect(isReadOnlyAgentTool(name) && isMutatingAgentTool(name)).toBe(false);
    }
    expect(isReadOnlyAgentTool("nonexistent_tool")).toBe(false);
    expect(isMutatingAgentTool("nonexistent_tool")).toBe(false);
    expect(isSpatialAgentTool("nonexistent_tool")).toBe(false);
  });

  it("filters tool definitions accurately across fast/explore x webSearchEnabled combinations", () => {
    expect(EXPLORE_MODE_TOOL_DEFINITIONS).toHaveLength(17);
    expect(FAST_MODE_TOOL_DEFINITIONS).toHaveLength(16);
    expect(FAST_MODE_TOOL_DEFINITIONS.some((t) => t.name === "ask_user")).toBe(false);

    const exploreWebOn = getToolsForMode("explore", { webSearchEnabled: true });
    expect(exploreWebOn).toHaveLength(17);
    expect(exploreWebOn.some((t) => t.name === "ask_user")).toBe(true);
    expect(exploreWebOn.some((t) => t.name === "web_search")).toBe(true);
    expect(exploreWebOn.some((t) => t.name === "fetch_url")).toBe(true);

    const exploreWebOff = getToolsForMode("explore", { webSearchEnabled: false });
    expect(exploreWebOff).toHaveLength(15);
    expect(exploreWebOff.some((t) => t.name === "ask_user")).toBe(true);
    expect(exploreWebOff.some((t) => t.name === "web_search")).toBe(false);
    expect(exploreWebOff.some((t) => t.name === "fetch_url")).toBe(false);

    const fastWebOn = getToolsForMode("fast", { webSearchEnabled: true });
    expect(fastWebOn).toHaveLength(16);
    expect(fastWebOn.some((t) => t.name === "ask_user")).toBe(false);
    expect(fastWebOn.some((t) => t.name === "web_search")).toBe(true);
    expect(fastWebOn.some((t) => t.name === "fetch_url")).toBe(true);

    const fastWebOff = getToolsForMode("fast", { webSearchEnabled: false });
    expect(fastWebOff).toHaveLength(14);
    expect(fastWebOff.some((t) => t.name === "ask_user")).toBe(false);
    expect(fastWebOff.some((t) => t.name === "web_search")).toBe(false);
    expect(fastWebOff.some((t) => t.name === "fetch_url")).toBe(false);

    // Default options keep web search tools enabled
    const modes: readonly [AgentExecutionMode, AgentExecutionMode] = ["fast", "explore"];
    expect(getToolsForMode(modes[0])).toHaveLength(16);
    expect(getToolsForMode(modes[1])).toHaveLength(17);
  });

  it("validates extended tool-calling ContextMessage, StreamChunk, and StreamErrorCode contracts", () => {
    expect(isStreamErrorCode("TOOLS_UNSUPPORTED")).toBe(true);

    const call = {
      id: "call_1",
      name: "read_nodes",
      argumentsJson: '{"nodeIds":["N1"]}',
      arguments: { nodeIds: ["N1"] },
    };
    expect(isToolCallRequest(call)).toBe(true);
    expect(isToolCallRequest({ id: "", name: "read_nodes", argumentsJson: "{}" })).toBe(false);

    expect(
      isContextMessage({
        role: "assistant",
        content: "",
        toolCalls: [call],
      }),
    ).toBe(true);
    expect(
      isContextMessage({
        role: "tool",
        content: '{"nodes":[]}',
        toolCallId: "call_1",
        toolName: "read_nodes",
        isError: false,
      }),
    ).toBe(true);
    // Missing toolCallId on tool message must fail closed
    expect(isContextMessage({ role: "tool", content: "missing id" })).toBe(false);

    expect(
      isStreamChunk({ type: "tool_call_start", id: "call_1", name: "read_nodes", index: 0 }),
    ).toBe(true);
    expect(
      isStreamChunk({ type: "tool_call_delta", id: "call_1", index: 0, argumentsDelta: '{"a":' }),
    ).toBe(true);
    expect(isStreamChunk({ type: "tool_call_done", call, index: 0 })).toBe(true);
    expect(isStreamChunk({ type: "done", finishReason: "tool_calls" })).toBe(true);
    expect(
      isStreamChunk({ type: "tool_call_start", id: "call_1", name: "read_nodes", index: -1 }),
    ).toBe(false);
  });
});

describe("v1.2 Stage 0 zero-migration domain extensions & secret audit", () => {
  it("sanitizes NodeSourceCitation lists strictly (http/https only, truncation, dedupe, 8-item cap)", () => {
    const rawInputs = [
      {
        url: "https://Example.COM/docs/guide",
        title: `  ${"T".repeat(220)}  `,
        siteName: "S".repeat(100),
        snippet: `Line 1\n\t${"X".repeat(300)}`,
        fetchedAt: 1_700_000_000_000,
      },
      // Duplicate normalized URL (different host casing) -> deduped
      {
        url: "https://example.com/docs/guide",
        title: "Duplicate should be skipped",
      },
      // Forbidden schemes & invalid URLs -> rejected
      { url: "javascript:alert(1)", title: "XSS" },
      { url: "data:text/html,<script>alert(1)</script>", title: "Data URI" },
      { url: "file:///etc/passwd", title: "Local file" },
      { url: "   ", title: "Empty URL" },
      { url: "https://evil.test/\u0000bad", title: "Control char URL" },
      // Valid http URL with missing title -> falls back to hostname
      { url: "http://inkandswitch.com/local-first/", title: "   " },
      // Add 9 more unique valid URLs to verify 8-item hard cap
      ...Array.from({ length: 9 }, (_, i) => ({
        url: `https://source-${i}.example.org/post/${i}`,
        title: `Article ${i}`,
        fetchedAt: i === 0 ? Number.NaN : 1_700_000_000_000 + i,
      })),
    ];

    const sanitized = sanitizeNodeSourceCitations(rawInputs);
    expect(sanitized).toHaveLength(MAX_NODE_SOURCE_CITATIONS);
    expect(sanitized.every((item) => isNodeSourceCitation(item))).toBe(true);

    const first = sanitized[0];
    expect(first?.url).toBe("https://example.com/docs/guide");
    expect(first?.title.length).toBeLessThanOrEqual(NODE_SOURCE_CITATION_BOUNDS.maxTitleChars);
    expect(first?.siteName?.length).toBeLessThanOrEqual(
      NODE_SOURCE_CITATION_BOUNDS.maxSiteNameChars,
    );
    expect(first?.snippet?.length).toBeLessThanOrEqual(NODE_SOURCE_CITATION_BOUNDS.maxSnippetChars);
    expect(first?.fetchedAt).toBe(1_700_000_000_000);

    const second = sanitized[1];
    expect(second?.url).toBe("http://inkandswitch.com/local-first/");
    expect(second?.title).toBe("inkandswitch.com");

    // Non-finite fetchedAt is stripped
    expect(sanitized[2]?.fetchedAt).toBeUndefined();

    // Runtime guards reject malicious citations inside AiNodeMeta & sync payload
    const validNote = createNoteNode({
      id: "n-cited",
      workspaceId: "ws-1",
      title: "调研结论",
      aiMeta: {
        providerId: "p1",
        model: "claude",
        status: "completed",
        timestampLabel: "12:00",
        sources: rawInputs as unknown as readonly { url: string; title: string }[],
      },
    });
    expect(validNote.aiMeta?.sources).toHaveLength(MAX_NODE_SOURCE_CITATIONS);
    expect(isAiNodeMeta(validNote.aiMeta)).toBe(true);
    expect(isValidAiMetaV02Fields(validNote.aiMeta as unknown as Record<string, unknown>)).toBe(
      true,
    );

    expect(
      isAiNodeMeta({
        ...validNote.aiMeta,
        sources: [{ url: "javascript:alert(1)", title: "bad" }],
      }),
    ).toBe(false);
    expect(
      isValidAiMetaV02Fields({
        sources: [{ url: "javascript:alert(1)", title: "bad" }],
      }),
    ).toBe(false);

    const branchNode = createAiBranchNode({
      id: "b-cited",
      workspaceId: "ws-1",
      prompt: "调研",
      aiMeta: {
        sources: [{ url: "https://docs.tavily.com/", title: "Tavily Docs" }],
      },
    });
    expect(branchNode.aiMeta.sources).toEqual([
      { url: "https://docs.tavily.com/", title: "Tavily Docs" },
    ]);
  });

  it("normalizes SyncedResearchSettings and preserves 100% backward compatibility with legacy SyncedUserSettings", () => {
    expect(SEARCH_PROVIDER_IDS).toEqual([
      "auto",
      "provider_native",
      "tavily",
      "brave",
      "exa",
      "serper",
      "jina",
      "off",
    ]);

    // Legacy 6-field settings JSON (no fontScale, no research) remains 100% valid
    const legacySixField = {
      theme: "star",
      enablePromptCache: true,
      defaultNewWorkspaceCardKind: "note",
      motionPreference: "system",
      atlasFloatEnabled: true,
      defaultProfileId: null,
    };
    expect(isValidSyncedUserSettings(legacySixField)).toBe(true);
    const parsedLegacy = parseSyncedUserSettingsJson(JSON.stringify(legacySixField));
    expect(parsedLegacy).toEqual({
      ...legacySixField,
      fontScale: DEFAULT_SYNCED_USER_SETTINGS.fontScale,
    });
    expect(parsedLegacy?.research).toBeUndefined();

    // New settings with research + encryptedProviderVault
    const research: SyncedResearchSettings = {
      defaultSearchProvider: "tavily",
      defaultAgentMode: "explore",
      encryptedProviderVault: {
        tavily: VALID_ENVELOPE,
      },
    };
    expect(isSyncedResearchSettings(research)).toBe(true);

    const settingsWithResearch: SyncedUserSettings = {
      ...DEFAULT_SYNCED_USER_SETTINGS,
      research,
    };
    expect(isValidSyncedUserSettings(settingsWithResearch)).toBe(true);

    const serialized = JSON.stringify(settingsWithResearch);
    const parsed = parseSyncedUserSettingsJson(serialized);
    expect(parsed).toEqual(settingsWithResearch);
    expect(isValidUserSettingsSyncPayload({ settings_json: serialized })).toBe(true);

    // Normalizers gracefully sanitize bad inputs to safe defaults
    expect(normalizeSyncedResearchSettings(null)).toEqual(DEFAULT_SYNCED_RESEARCH_SETTINGS);
    expect(
      normalizeSyncedResearchSettings({
        defaultSearchProvider: "invalid_provider",
        defaultAgentMode: "turbo",
        encryptedProviderVault: {
          tavily: VALID_ENVELOPE,
          brave: "plaintext-key-must-be-dropped",
          apiKey: VALID_ENVELOPE,
        },
      }),
    ).toEqual({
      defaultSearchProvider: "auto",
      defaultAgentMode: "fast",
      encryptedProviderVault: {
        tavily: VALID_ENVELOPE,
      },
    });

    const normalizedUser = normalizeSyncedUserSettings({
      theme: "paper",
      research: { defaultSearchProvider: "serper", defaultAgentMode: "explore" },
    });
    expect(normalizedUser.theme).toBe("paper");
    expect(normalizedUser.fontScale).toBe("standard");
    expect(normalizedUser.research).toEqual({
      defaultSearchProvider: "serper",
      defaultAgentMode: "explore",
    });
  });

  it("allows valid encryptedProviderVault envelopes in containsPlaintextSecretField while 100% blocking plaintext/malformed leaks", () => {
    expect(isForbiddenSecretKey("encryptedProviderVault")).toBe(false);

    const safePayload = {
      ...DEFAULT_SYNCED_USER_SETTINGS,
      research: {
        defaultSearchProvider: "tavily",
        defaultAgentMode: "explore",
        encryptedProviderVault: {
          tavily: VALID_ENVELOPE,
          jina: { ...VALID_ENVELOPE, v: 1 as const },
        },
      },
    };
    expect(containsPlaintextSecretField(safePayload)).toBe(false);
    expect(containsPlaintextSecretField({ settings_json: JSON.stringify(safePayload) })).toBe(
      false,
    );

    // 1. Plaintext string stuffed directly into encryptedProviderVault entry -> MUST block
    expect(
      containsPlaintextSecretField({
        research: {
          defaultSearchProvider: "tavily",
          encryptedProviderVault: {
            tavily: "tvly-plaintext-api-key-123456",
          },
        },
      }),
    ).toBe(true);

    // 2. Plaintext string directly assigned to encryptedProviderVault -> MUST block
    expect(
      containsPlaintextSecretField({
        research: {
          encryptedProviderVault: "sk-proj-raw-plaintext-1234567890",
        },
      }),
    ).toBe(true);

    // 3. Malformed envelope (invalid base64 / wrong version / extra field) -> MUST block
    expect(
      containsPlaintextSecretField({
        research: {
          encryptedProviderVault: {
            tavily: { v: 1, salt: "not!base64", iv: VALID_ENVELOPE.iv, ct: VALID_ENVELOPE.ct },
          },
        },
      }),
    ).toBe(true);
    expect(
      containsPlaintextSecretField({
        research: {
          encryptedProviderVault: {
            tavily: { ...VALID_ENVELOPE, extra: "unexpected" },
          },
        },
      }),
    ).toBe(true);

    // 4. Nested apiKey / secret / token inside encryptedProviderVault or sibling fields -> MUST block
    for (const forbidden of ["apiKey", "secret", "token"] as const) {
      expect(
        containsPlaintextSecretField({
          research: {
            encryptedProviderVault: {
              [forbidden]: VALID_ENVELOPE,
            },
          },
        }),
      ).toBe(true);
      expect(
        containsPlaintextSecretField({
          research: {
            encryptedProviderVault: {
              tavily: { ...VALID_ENVELOPE, [forbidden]: "leaked-value" },
            },
          },
        }),
      ).toBe(true);
      expect(
        containsPlaintextSecretField({
          research: {
            defaultSearchProvider: "tavily",
            [forbidden]: "leaked-value",
          },
        }),
      ).toBe(true);
    }

    // 5. Same interception holds through serialized `settings_json` and sync payload validators
    const poisonedSettingsJson = JSON.stringify({
      ...DEFAULT_SYNCED_USER_SETTINGS,
      research: {
        defaultSearchProvider: "tavily",
        encryptedProviderVault: {
          tavily: "tvly-raw-leak",
        },
      },
    });
    expect(containsPlaintextSecretField({ settings_json: poisonedSettingsJson })).toBe(true);
    expect(parseSyncedUserSettingsJson(poisonedSettingsJson)).toBeNull();
    expect(isValidUserSettingsSyncPayload({ settings_json: poisonedSettingsJson })).toBe(false);
  });

  it("exports all 5 Stage 1 contract stubs and density presets cleanly from packages/shared/src/index.ts", () => {
    // 1. spatialContext stub
    const snapshot = buildSpatialLayoutSnapshot({ nodes: [], edges: [] });
    expect(snapshot.totalNodeCount).toBe(0);
    expect(formatSpatialLayoutOverview(snapshot)).toBe("");

    // 2. spatialLayoutOps stub + density presets
    expect(LAYOUT_DENSITY_PRESETS.compact).toEqual({
      columnGap: 40,
      siblingGap: 8,
      subtreeGap: 12,
      groupGap: 22,
    });
    expect(LAYOUT_DENSITY_PRESETS.balanced).toEqual({
      columnGap: 48,
      siblingGap: 10,
      subtreeGap: 16,
      groupGap: 28,
    });
    expect(LAYOUT_DENSITY_PRESETS.spacious).toEqual({
      columnGap: 64,
      siblingGap: 16,
      subtreeGap: 24,
      groupGap: 40,
    });
    expect(
      solveMoveSubtree({ nodes: [], edges: [], nodeId: "n1", placement: "left_of" }).movedNodeIds,
    ).toEqual([]);
    expect(
      solveSetBranchSide({ nodes: [], edges: [], nodeId: "n1", side: "left" }).movedNodeIds,
    ).toEqual([]);
    expect(
      solveArrangeNodes({ nodes: [], edges: [], nodeIds: [], pattern: "row" }).movedNodeIds,
    ).toEqual([]);
    expect(solveOrganizeLayout({ nodes: [], edges: [] }).movedNodeIds).toEqual([]);

    // 3. readOnlyTools stub
    expect(executeReadNodesTool({ nodes: [], edges: [], nodeIds: [] })).toEqual({
      nodes: [],
      missingIds: [],
    });
    expect(executeSearchWorkspaceTool({ nodes: [], query: "test" })).toEqual({
      query: "test",
      totalMatches: 0,
      hits: [],
    });
    expect(executeInspectBranchTool({ nodes: [], edges: [], rootNodeId: "n1" }).found).toBe(false);

    // 4. exploreMachine stub (verify loop-fuse defaults and absence of hard step/node caps)
    expect(DEFAULT_EXPLORE_LOOP_FUSE_CONFIG).toEqual({
      maxConsecutiveZeroProgressRounds: 3,
      maxRepeatedToolSignatureCount: 3,
      criticMinCreatedNodes: 5,
    });
    const state = createExploreMachineState("explore");
    expect(state.phase).toBe("idle");
    expect(transitionExploreMachine(state, { type: "begin_execution" })).toBe(state);
    expect(shouldTriggerExploreCritic(state)).toBe(false);
    expect(recordExploreToolSignature(state, "read_nodes", "{}")).toBe(state);

    // 5. explorePrompt stub
    expect(buildExploreSystemPrompt({ mode: "explore" })).toBe("");
    expect(buildToolCallingSystemPrompt({ mode: "fast" })).toBe("");
    const wrapped = wrapExternalWebContentForPrompt("Hello", "https://example.com", "Example");
    expect(wrapped).toContain(
      '<external_web_content source="https://example.com" title="Example">',
    );
    expect(wrapped).toContain("</external_web_content>");
  });
});
