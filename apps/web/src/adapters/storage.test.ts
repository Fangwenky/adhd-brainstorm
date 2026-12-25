import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskNode,
  createWorkspace,
  MAX_NODE_SOURCE_CITATIONS,
  type NodeSourceCitation,
} from "@adhd-brainstorm/shared";
import { describe, expect, it } from "vitest";
import {
  canvasNodeToSyncInput,
  loadSpatialStateFromStorage,
  workspaceToSyncInput,
} from "../persistence/spatialPersistence.js";
import { MemoryStorage } from "./memoryStorage.js";
import { parseStoredAiNodeMeta, syncNodeRecordToCanvasNode } from "./storage.js";

describe("storage adapter aiMeta.sources persistence & hydration", () => {
  it("preserves valid aiMeta.sources across local persistence and hydration for all node kinds", async () => {
    const storage = new MemoryStorage({ clientId: "sources-roundtrip-client" });
    const ws = createWorkspace({ id: "ws-sources", title: "研究画布" });
    await storage.putEntity("workspaces", workspaceToSyncInput(ws));

    const firstSource: NodeSourceCitation = {
      url: "https://docs.anthropic.com/en/docs/build-with-claude/tool-use",
      title: "Tool Use with Claude",
      siteName: "Anthropic Docs",
      snippet: "Native cross-provider tool calling guidance.",
      fetchedAt: 1_770_000_123_000,
    };
    const secondSource: NodeSourceCitation = {
      url: "https://ai.google.dev/gemini-api/docs/function-calling",
      title: "Gemini Function Calling",
      siteName: "Google AI",
    };
    const validSources: readonly NodeSourceCitation[] = [firstSource, secondSource];

    const noteNode = createNoteNode({
      id: "node-note-cited",
      workspaceId: ws.id,
      title: "调研结论笔记",
      content: "整理了各厂商工具调用规范。",
      aiMeta: {
        providerId: "prof-1",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "14:20",
        sources: validSources,
      },
    });
    const branchNode = createAiBranchNode({
      id: "node-branch-cited",
      workspaceId: ws.id,
      prompt: "对比 Tool Calling",
      content: "对比结果",
      aiMeta: {
        providerId: "prof-1",
        model: "gemini-2.5-pro",
        status: "completed",
        timestampLabel: "14:21",
        sources: validSources,
      },
    });
    const tableNode = createTableNode({
      id: "node-table-cited",
      workspaceId: ws.id,
      title: "方案对比表",
      aiMeta: {
        providerId: "prof-1",
        model: "gpt-4o",
        status: "completed",
        timestampLabel: "14:22",
        sources: [firstSource],
      },
    });
    const timelineNode = createTimelineTaskNode({
      id: "node-timeline-cited",
      workspaceId: ws.id,
      title: "实现排期",
      aiMeta: {
        providerId: "prof-1",
        model: "gpt-4o",
        status: "completed",
        timestampLabel: "14:23",
        sources: [secondSource],
      },
    });

    for (const node of [noteNode, branchNode, tableNode, timelineNode]) {
      await storage.putEntity("nodes", canvasNodeToSyncInput(node));
    }

    const hydrated = await loadSpatialStateFromStorage(storage);
    const nodes = hydrated.workspaceContent[ws.id]?.nodes ?? [];
    expect(nodes).toHaveLength(4);

    const hydratedNote = nodes.find((n) => n.id === noteNode.id);
    expect(hydratedNote?.aiMeta?.sources).toEqual(validSources);

    const hydratedBranch = nodes.find((n) => n.id === branchNode.id);
    expect(hydratedBranch?.aiMeta?.sources).toEqual(validSources);

    const hydratedTable = nodes.find((n) => n.id === tableNode.id);
    expect(hydratedTable?.aiMeta?.sources).toEqual([validSources[0]]);

    const hydratedTimeline = nodes.find((n) => n.id === timelineNode.id);
    expect(hydratedTimeline?.aiMeta?.sources).toEqual([validSources[1]]);
  });

  it("sanitizes malicious, credentialed, duplicate, and oversized sources during parseStoredAiNodeMeta and syncNodeRecordToCanvasNode hydration", async () => {
    const storage = new MemoryStorage({ clientId: "sources-sanitize-client" });

    const dirtySources = [
      { url: "javascript:alert(1)", title: "XSS payload" },
      { url: "data:text/html,<script>alert(1)</script>", title: "Data URI" },
      { url: "file:///etc/passwd", title: "Local file" },
      { url: "https://user:pass@example.com/private", title: "Embedded credentials" },
      {
        url: "https://Example.COM/valid-1",
        title: "Valid Source 1",
        siteName: "Example",
        fetchedAt: 1_770_000_000_000,
      },
      // Duplicate URL after normalization -> deduped
      {
        url: "https://example.com/valid-1",
        title: "Duplicate Source 1",
      },
      ...Array.from({ length: 10 }, (_, idx) => ({
        url: `https://source-${idx}.example.org/doc`,
        title: `Source ${idx}`,
      })),
    ];

    const rawAiMetaJson = JSON.stringify({
      providerId: "prof-1",
      model: "claude-sonnet",
      status: "completed",
      timestampLabel: "15:00",
      sources: dirtySources,
    });

    const parsedMeta = parseStoredAiNodeMeta(rawAiMetaJson);
    expect(parsedMeta.sources).toHaveLength(MAX_NODE_SOURCE_CITATIONS);
    expect(parsedMeta.sources?.[0]).toEqual({
      url: "https://example.com/valid-1",
      title: "Valid Source 1",
      siteName: "Example",
      fetchedAt: 1_770_000_000_000,
    });
    expect(
      parsedMeta.sources?.every(
        (s) => s.url.startsWith("https://") && !s.url.includes("user:pass"),
      ),
    ).toBe(true);

    // Save raw tainted record into storage and verify hydration strips all invalid URLs
    const { record } = await storage.putEntity("nodes", {
      id: "node-tainted-sources",
      workspace_id: "ws-1",
      kind: "note",
      parent_id: null,
      x: 10,
      y: 20,
      width: 320,
      height: null,
      title: "Tainted Citations",
      prompt: "",
      content: "Body",
      summary: "Body",
      source_selection_json: null,
      timeline_json: null,
      ai_meta_json: rawAiMetaJson,
      table_json: null,
      is_root: 0,
      collapsed: 0,
      created_at: 1_770_000_000_000,
      updated_at: 1_770_000_000_000,
      deleted_at: null,
    });

    const hydratedNode = syncNodeRecordToCanvasNode(record);
    expect(hydratedNode.aiMeta?.sources).toHaveLength(MAX_NODE_SOURCE_CITATIONS);
    expect(hydratedNode.aiMeta?.sources?.some((s) => s.url.startsWith("javascript:"))).toBe(false);
    expect(hydratedNode.aiMeta?.sources?.some((s) => s.url.startsWith("data:"))).toBe(false);
    expect(hydratedNode.aiMeta?.sources?.some((s) => s.url.startsWith("file:"))).toBe(false);
    expect(hydratedNode.aiMeta?.sources?.some((s) => s.url.includes("user:pass"))).toBe(false);

    // When all stored sources are invalid or non-array, sources is cleanly omitted
    const allInvalidMeta = parseStoredAiNodeMeta(
      JSON.stringify({
        providerId: "p1",
        model: "m1",
        status: "completed",
        timestampLabel: "15:01",
        sources: [
          { url: "javascript:void(0)", title: "Bad" },
          { url: "https://admin:secret@example.com", title: "Bad Creds" },
        ],
      }),
    );
    expect(allInvalidMeta.sources).toBeUndefined();

    const nonArraySourcesMeta = parseStoredAiNodeMeta(
      JSON.stringify({
        providerId: "p1",
        model: "m1",
        status: "completed",
        timestampLabel: "15:02",
        sources: "not-an-array",
      }),
    );
    expect(nonArraySourcesMeta.sources).toBeUndefined();
  });
});
