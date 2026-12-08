import { describe, expect, it } from "vitest";
import {
  CARD_WIDTH_BOUNDS,
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
  createWorkspaceLink,
  cycleTimelineTaskStatus,
  DEFAULT_CARD_WIDTHS,
  deriveSummary,
  isAiNodeMeta,
  isCanvasEdge,
  isCanvasNode,
  isSourceSelection,
  isTableData,
  summarizeTimelineTasks,
  TABLE_BOUNDS,
} from "./domain.js";

describe("shared domain schema contracts", () => {
  it("creates a valid workspace with Paper Light defaults", () => {
    const ws = createWorkspace({ id: "ws-adhd", title: "注意力与 ADHD", hub: true, cardCount: 18 });

    expect(ws.id).toBe("ws-adhd");
    expect(ws.title).toBe("注意力与 ADHD");
    expect(ws.themeToken).toBe("paper");
    expect(ws.viewport.zoom).toBe(0.78);
    expect(ws.deletedAt).toBeNull();
  });

  it("rejects empty workspace id/title and self-loop workspace links", () => {
    expect(() => createWorkspace({ id: " ", title: "Topic" })).toThrow(RangeError);
    expect(() => createWorkspace({ id: "ws-1", title: "" })).toThrow(RangeError);
    expect(() =>
      createWorkspaceLink({ id: "wl-1", sourceWorkspaceId: "ws-1", targetWorkspaceId: "ws-1" }),
    ).toThrow(RangeError);
  });

  it("enforces sourceSelection parentId consistency on AI branch nodes", () => {
    const sel = createSourceSelection({
      sourceNodeId: "node-a",
      quote: "多巴胺奖赏预测误差",
      startOffset: 10,
      endOffset: 19,
      anchorIndex: 1,
    });

    const branch = createAiBranchNode({
      id: "node-b",
      workspaceId: "ws-1",
      prompt: "奖赏预测误差具体是怎么计算的？",
      sourceSelection: sel,
    });

    expect(branch.kind).toBe("ai_branch");
    expect(branch.parentId).toBe("node-a");
    expect(branch.width).toBe(DEFAULT_CARD_WIDTHS.ai_branch);
    expect(isCanvasNode(branch)).toBe(true);
    expect(isSourceSelection(branch.sourceSelection)).toBe(true);

    expect(() =>
      createAiBranchNode({
        id: "node-bad",
        workspaceId: "ws-1",
        prompt: "Mismatched parent",
        parentId: "node-other",
        sourceSelection: sel,
      }),
    ).toThrow(RangeError);
  });

  it("validates source selection offsets and clamps card widths", () => {
    expect(() =>
      createSourceSelection({
        sourceNodeId: "node-a",
        quote: "test",
        startOffset: 10,
        endOffset: 5,
      }),
    ).toThrow(RangeError);

    const wideNote = createNoteNode({
      id: "note-1",
      workspaceId: "ws-1",
      title: "宽笔记",
      width: 999,
    });
    expect(wideNote.width).toBe(CARD_WIDTH_BOUNDS.max);

    const narrowNote = createNoteNode({
      id: "note-2",
      workspaceId: "ws-1",
      title: "窄笔记",
      width: 100,
    });
    expect(narrowNote.width).toBe(CARD_WIDTH_BOUNDS.min);
  });

  it("creates timeline task nodes and cycles task statuses cleanly", () => {
    const items = [
      createTimelineTaskItem({
        id: "t1",
        title: "读 Schultz 1997",
        status: "done",
        startRatio: 0,
        endRatio: 0.28,
      }),
      createTimelineTaskItem({
        id: "t2",
        title: "整理 TD 学习笔记",
        status: "doing",
        startRatio: 0.22,
        endRatio: 0.62,
      }),
      createTimelineTaskItem({
        id: "t3",
        title: "设计番茄钟对照实验",
        status: "todo",
        startRatio: 0.55,
        endRatio: 0.95,
      }),
    ];

    const timelineNode = createTimelineTaskNode({
      id: "node-tl",
      workspaceId: "ws-1",
      title: "本周 · 注意力专题",
      timeline: { items },
    });

    expect(timelineNode.kind).toBe("timeline_task");
    expect(timelineNode.width).toBe(DEFAULT_CARD_WIDTHS.timeline_task);
    expect(timelineNode.summary).toBe("3 项任务 · 1 进行中");
    expect(cycleTimelineTaskStatus("todo")).toBe("doing");
    expect(cycleTimelineTaskStatus("doing")).toBe("done");
    expect(cycleTimelineTaskStatus("done")).toBe("todo");

    const allDone = items.map((item) => ({ ...item, status: "done" as const }));
    expect(summarizeTimelineTasks(allDone)).toBe("3 项任务 · 全部完成");
  });

  it("validates canvas edges and prevents self-loops", () => {
    const edge = createCanvasEdge({
      id: "e-1",
      workspaceId: "ws-1",
      sourceNodeId: "a",
      targetNodeId: "b",
      kind: "branch",
    });

    expect(isCanvasEdge(edge)).toBe(true);
    expect(isCanvasEdge({ ...edge, targetNodeId: "a" })).toBe(false);
    expect(() =>
      createCanvasEdge({
        id: "e-self",
        workspaceId: "ws-1",
        sourceNodeId: "a",
        targetNodeId: "a",
        kind: "branch",
      }),
    ).toThrow(RangeError);
  });

  it("derives concise summaries within max character budget", () => {
    const longText =
      "这是一段非常长的中文解释文本，用于验证摘要裁剪功能是否按最大字数截断并加上省略号。";
    const summary = deriveSummary(longText, 16);
    expect(summary.length).toBe(16);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("falls back to prompt for summary when AI branch content is empty", () => {
    const node = createAiBranchNode({
      id: "empty-content",
      workspaceId: "ws-1",
      prompt: "为什么新奇感会提升启动动机？",
      content: "",
    });
    expect(node.summary).toBe("为什么新奇感会提升启动动机？");
  });

  it("clamps createTimelineTaskItem ratios strictly within startRatio <= 0.95 and endRatio <= 1", () => {
    const atEnd = createTimelineTaskItem({
      id: "t-end",
      title: "收尾",
      startRatio: 0.99,
      endRatio: 1.5,
    });
    expect(atEnd.startRatio).toBeLessThanOrEqual(0.95);
    expect(atEnd.endRatio).toBeLessThanOrEqual(1);
    expect(atEnd.endRatio).toBeGreaterThan(atEnd.startRatio);

    const inverted = createTimelineTaskItem({
      id: "t-inv",
      title: "倒置区间",
      startRatio: 0.7,
      endRatio: 0.2,
    });
    expect(inverted.startRatio).toBe(0.7);
    expect(inverted.endRatio).toBeGreaterThan(inverted.startRatio);
    expect(inverted.endRatio).toBeLessThanOrEqual(1);

    const nonFinite = createTimelineTaskItem({
      id: "t-nan",
      title: "非法数值",
      startRatio: Number.NaN,
      endRatio: Number.POSITIVE_INFINITY,
    });
    expect(Number.isFinite(nonFinite.startRatio)).toBe(true);
    expect(Number.isFinite(nonFinite.endRatio)).toBe(true);
    expect(nonFinite.startRatio).toBeLessThanOrEqual(0.95);
    expect(nonFinite.endRatio).toBeLessThanOrEqual(1);
  });

  it("rejects malformed nodes, edges, and source selections in runtime guards", () => {
    const validBranch = createAiBranchNode({
      id: "node-1",
      workspaceId: "ws-1",
      prompt: "Prompt",
      parentId: "parent-1",
      sourceSelection: createSourceSelection({
        sourceNodeId: "parent-1",
        quote: "quote",
        startOffset: 0,
        endOffset: 5,
      }),
    });
    const validTimeline = createTimelineTaskNode({
      id: "tl-1",
      workspaceId: "ws-1",
      title: "Tasks",
      timeline: {
        items: [
          createTimelineTaskItem({ id: "i-1", title: "Item", startRatio: 0.1, endRatio: 0.5 }),
        ],
      },
    });
    const validEdge = createCanvasEdge({
      id: "e-1",
      workspaceId: "ws-1",
      sourceNodeId: "a",
      targetNodeId: "b",
      kind: "branch",
    });

    expect(isCanvasNode(validBranch)).toBe(true);
    expect(isCanvasNode(validTimeline)).toBe(true);
    expect(isCanvasEdge(validEdge)).toBe(true);

    // Arrays & primitives must fail
    expect(isCanvasNode([])).toBe(false);
    expect(isCanvasEdge([])).toBe(false);
    expect(isSourceSelection([])).toBe(false);
    expect(isCanvasNode(null)).toBe(false);

    // Non-finite numeric coords & missing required base fields must fail
    expect(isCanvasNode({ ...validBranch, x: Number.NaN })).toBe(false);
    expect(isCanvasNode({ ...validBranch, y: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isCanvasNode({ ...validBranch, width: 0 })).toBe(false);
    expect(isCanvasNode({ ...validBranch, collapsed: "no" })).toBe(false);
    expect(isCanvasNode({ ...validBranch, summary: undefined })).toBe(false);

    // Mismatched sourceSelection.sourceNodeId !== parentId must fail
    expect(
      isCanvasNode({
        ...validBranch,
        parentId: "different-parent",
      }),
    ).toBe(false);

    // Malformed aiMeta must fail
    expect(
      isCanvasNode({
        ...validBranch,
        aiMeta: { ...validBranch.aiMeta, status: "unknown-status" },
      }),
    ).toBe(false);
    expect(isCanvasNode({ ...validBranch, aiMeta: [] })).toBe(false);

    // Malformed timeline substructure must fail
    expect(
      isCanvasNode({
        ...validTimeline,
        timeline: { ...validTimeline.timeline, items: [{ id: "bad", title: "x" }] },
      }),
    ).toBe(false);
    expect(
      isCanvasNode({
        ...validTimeline,
        timeline: { ...validTimeline.timeline, nowRatio: Number.NaN },
      }),
    ).toBe(false);

    // Non-finite offsets in SourceSelection must fail
    expect(
      isSourceSelection({
        sourceNodeId: "node-a",
        quote: "ok",
        startOffset: Number.NaN,
        endOffset: 5,
      }),
    ).toBe(false);

    // Empty edge endpoints & non-finite timestamps must fail
    expect(isCanvasEdge({ ...validEdge, sourceNodeId: "   " })).toBe(false);
    expect(isCanvasEdge({ ...validEdge, targetNodeId: "" })).toBe(false);
    expect(isCanvasEdge({ ...validEdge, createdAt: Number.NaN })).toBe(false);
  });

  it("supports v0.2 Workspace.defaultCardKind, CanvasNode.isRoot, TableNode bounds, and AiNodeMeta keyPoints/usage", () => {
    const defaultWs = createWorkspace({ id: "ws-default", title: "Default" });
    expect(defaultWs.defaultCardKind).toBe("ai_branch");

    const tableWs = createWorkspace({
      id: "ws-table",
      title: "Table Default",
      defaultCardKind: "table",
    });
    expect(tableWs.defaultCardKind).toBe("table");

    const tableNode = createTableNode({
      id: "tbl-1",
      workspaceId: "ws-table",
      title: "对比表",
      isRoot: true,
      table: {
        columns: [
          { id: "c1", label: "方案", align: "left", width: 160 },
          { id: "c2", label: "结论", align: "right" },
        ],
        rows: [{ id: "r1", cells: { c1: "A", c2: "快" } }],
      },
    });
    expect(tableNode.kind).toBe("table");
    expect(tableNode.isRoot).toBe(true);
    expect(tableNode.width).toBe(DEFAULT_CARD_WIDTHS.table);
    expect(tableNode.summary).toBe("2 列 × 1 行");
    expect(isCanvasNode(tableNode)).toBe(true);

    // Reject oversized tables (> 20 columns, > 200 rows, oversized cell, duplicate IDs)
    expect(
      isTableData({
        columns: Array.from({ length: TABLE_BOUNDS.maxColumns + 1 }, (_, i) => ({
          id: `c-${i}`,
          label: `C${i}`,
        })),
        rows: [],
      }),
    ).toBe(false);
    expect(
      isTableData({
        columns: [{ id: "c1", label: "Col" }],
        rows: Array.from({ length: TABLE_BOUNDS.maxRows + 1 }, (_, i) => ({
          id: `r-${i}`,
          cells: { c1: "x" },
        })),
      }),
    ).toBe(false);
    expect(
      isTableData({
        columns: [{ id: "c1", label: "Col" }],
        rows: [{ id: "r1", cells: { c1: "x".repeat(TABLE_BOUNDS.maxCellChars + 1) } }],
      }),
    ).toBe(false);
    expect(
      isTableData({
        columns: [
          { id: "dup", label: "A" },
          { id: "dup", label: "B" },
        ],
        rows: [],
      }),
    ).toBe(false);

    // Validate v0.2 AiNodeMeta fields (keyPoints, keyPointsSource, usage)
    const aiNode = createAiBranchNode({
      id: "ai-v02",
      workspaceId: "ws-table",
      prompt: "Prompt",
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["要点 1", "要点 2"],
        keyPointsSource: "stream",
        usage: {
          inputTokens: 1000,
          outputTokens: 250,
          cacheReadInputTokens: 750,
          cacheCreationInputTokens: 0,
        },
      },
    });
    expect(isCanvasNode(aiNode)).toBe(true);
    expect(isAiNodeMeta(aiNode.aiMeta)).toBe(true);
    expect(isAiNodeMeta({ ...aiNode.aiMeta, keyPointsSource: "invalid-source" })).toBe(false);
    expect(isAiNodeMeta({ ...aiNode.aiMeta, usage: { cacheReadInputTokens: -5 } })).toBe(false);
  });

  it("[PR11 R2 P1-1/P1-2/P2-1] rejects prototype-polluting & Object.prototype keys in tables, enforces row.cells membership, and requires boolean isRoot", () => {
    // Reject forbidden & Object.prototype keys in TableColumn.id
    for (const badKey of [
      "__proto__",
      "constructor",
      "prototype",
      "toString",
      "valueOf",
      "hasOwnProperty",
    ]) {
      expect(
        isTableData({
          columns: [{ id: badKey, label: "Bad" }],
          rows: [],
        }),
      ).toBe(false);

      // Also reject in row.cells (including JSON.parse-produced own __proto__ key)
      const parsedBadCells = JSON.parse(
        `{"columns":[{"id":"c1","label":"Safe"}],"rows":[{"id":"r1","cells":{"${badKey}":"pwn"}}]}`,
      ) as unknown;
      expect(isTableData(parsedBadCells)).toBe(false);
    }

    // [P1-2] Reject undeclared orphan cell keys in row.cells while allowing sparse rows
    expect(
      isTableData({
        columns: [{ id: "c1", label: "A" }],
        rows: [{ id: "r1", cells: { c1: "ok", "col-orphan": "undeclared" } }],
      }),
    ).toBe(false);
    expect(
      isTableData({
        columns: [
          { id: "c1", label: "A" },
          { id: "c2", label: "B" },
        ],
        rows: [{ id: "r1", cells: { c1: "sparse-ok" } }],
      }),
    ).toBe(true);

    // [P2-1] isCanvasNode strictly enforces boolean isRoot
    const validNote = createNoteNode({ id: "n-root-check", workspaceId: "ws-1" });
    expect(isCanvasNode(validNote)).toBe(true);
    const { isRoot: _omitIsRoot, ...withoutIsRoot } = validNote;
    expect(isCanvasNode(withoutIsRoot)).toBe(false);
    expect(isCanvasNode({ ...validNote, isRoot: 1 })).toBe(false);
    expect(isCanvasNode({ ...validNote, isRoot: "true" })).toBe(false);
  });
});
