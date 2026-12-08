import { describe, expect, it } from "vitest";
import {
  CANVAS_NODE_KINDS,
  type CanvasNode,
  createAiBranchNode,
  createNoteNode,
  createSourceSelection,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  isCanvasNode,
  TABLE_BOUNDS,
} from "../schema/domain.js";
import { isValidNodeSyncPayload } from "../sync/protocol.js";
import { convertNodeKind, parseMarkdownTable, serializeTableToMarkdown } from "./convert.js";

function toSyncCheckPayload(node: CanvasNode): Record<string, unknown> {
  return {
    workspace_id: node.workspaceId,
    kind: node.kind,
    parent_id: node.parentId,
    title: node.title,
    prompt: node.prompt ?? "",
    content: node.content,
    summary: node.summary,
    source_selection_json: node.sourceSelection ? JSON.stringify(node.sourceSelection) : null,
    timeline_json: node.timeline ? JSON.stringify(node.timeline) : null,
    ai_meta_json: node.aiMeta ? JSON.stringify(node.aiMeta) : null,
    table_json: node.table ? JSON.stringify(node.table) : null,
    is_root: node.isRoot ? 1 : 0,
    collapsed: node.collapsed ? 1 : 0,
  };
}

describe("lossless 4-kind card conversion & GFM pipe-table serialization", () => {
  it("parses and serializes GFM pipe tables with alignment, escaped pipes, and code-fence skipping", () => {
    const md = [
      "Intro text before table.",
      "",
      "```md",
      "| ignored | fence |",
      "| --- | --- |",
      "| x | y |",
      "```",
      "",
      "| 策略 | 原理 \\| 说明 | 权重 |",
      "| :--- | :---: | ---: |",
      "| 小块化 | 缩短 \\| 延迟 | 95 |",
      "| 换媒介 | 制造新奇 | 80 |",
    ].join("\n");

    const parsed = parseMarkdownTable(md);
    expect(parsed).not.toBeNull();
    if (!parsed) {
      throw new Error("Expected markdown table to parse");
    }
    expect(parsed.columns).toEqual([
      { id: "col-1", label: "策略" },
      { id: "col-2", label: "原理 | 说明", align: "center" },
      { id: "col-3", label: "权重", align: "right" },
    ]);
    expect(parsed.rows).toEqual([
      { id: "row-1", cells: { "col-1": "小块化", "col-2": "缩短 | 延迟", "col-3": "95" } },
      { id: "row-2", cells: { "col-1": "换媒介", "col-2": "制造新奇", "col-3": "80" } },
    ]);

    const serialized = serializeTableToMarkdown(parsed);
    expect(serialized).toContain("| 策略 | 原理 \\| 说明 | 权重 |");
    expect(serialized).toContain("| --- | :---: | ---: |");
    expect(serialized).toContain("| 小块化 | 缩短 \\| 延迟 | 95 |");

    // Round-trip re-parse produces exact same data
    expect(parseMarkdownTable(serialized)).toEqual(parsed);
  });

  it("enforces max 20 columns x 200 rows bounds during parseMarkdownTable", () => {
    const headers = Array.from({ length: 25 }, (_, i) => `H${i + 1}`);
    const sep = headers.map(() => "---");
    const rowLines = Array.from(
      { length: 220 },
      (_, r) => `| ${headers.map((_, c) => `r${r}c${c}`).join(" | ")} |`,
    );
    const hugeMd = [`| ${headers.join(" | ")} |`, `| ${sep.join(" | ")} |`, ...rowLines].join("\n");

    const parsed = parseMarkdownTable(hugeMd);
    expect(parsed).not.toBeNull();
    expect(parsed?.columns).toHaveLength(TABLE_BOUNDS.maxColumns);
    expect(parsed?.rows).toHaveLength(TABLE_BOUNDS.maxRows);
  });

  it("converts every 4x4 kind pair validly and passes both isCanvasNode and sync validation", () => {
    const sources: CanvasNode[] = [
      createAiBranchNode({
        id: "node-ai",
        workspaceId: "ws-1",
        parentId: "parent-0",
        sourceSelection: createSourceSelection({
          sourceNodeId: "parent-0",
          quote: "多巴胺信号",
          startOffset: 0,
          endOffset: 5,
        }),
        prompt: "为什么新奇感有效？",
        content: "- 提高预期误差\n- 加速启动",
        isRoot: true,
        aiMeta: {
          providerId: "anthropic",
          model: "claude-sonnet",
          status: "completed",
          timestampLabel: "10:18",
          keyPoints: ["新奇感放大误差信号", "降低启动门槛"],
          keyPointsSource: "stream",
          usage: { inputTokens: 800, outputTokens: 200, cacheReadInputTokens: 600 },
        },
        createdAt: 1000,
      }),
      createNoteNode({
        id: "node-note",
        workspaceId: "ws-1",
        title: "学习笔记",
        content: "启动困难: 先写两行代码\n中途走神: 切换输入媒介",
        isRoot: true,
        createdAt: 1100,
      }),
      createTableNode({
        id: "node-table",
        workspaceId: "ws-1",
        title: "策略对比",
        isRoot: false,
        table: {
          columns: [
            { id: "c-strat", label: "策略", width: 160 },
            { id: "c-fit", label: "适合场景", align: "center" },
          ],
          rows: [
            { id: "r-1", cells: { "c-strat": "番茄钟", "c-fit": "启动困难" } },
            { id: "r-2", cells: { "c-strat": "白噪音", "c-fit": "环境干扰" } },
          ],
          caption: "实测对比",
        },
        createdAt: 1200,
      }),
      createTimelineTaskNode({
        id: "node-tl",
        workspaceId: "ws-1",
        title: "本周执行",
        timeline: {
          items: [
            createTimelineTaskItem({
              id: "t1",
              title: "完成 Schema",
              status: "done",
              priority: "high",
            }),
            createTimelineTaskItem({
              id: "t2",
              title: "编写单测",
              status: "doing",
              priority: "medium",
            }),
          ],
        },
        createdAt: 1300,
      }),
    ];

    for (const source of sources) {
      for (const targetKind of CANVAS_NODE_KINDS) {
        const converted = convertNodeKind(source, targetKind, { now: 9999 });
        expect(converted.id).toBe(source.id);
        expect(converted.kind).toBe(targetKind);
        expect(converted.parentId).toBe(source.parentId);
        expect(converted.isRoot).toBe(source.isRoot);
        expect(isCanvasNode(converted)).toBe(true);
        expect(isValidNodeSyncPayload(toSyncCheckPayload(converted))).toBe(true);
      }
    }
  });

  it("supports 100% lossless round-trip recovery across accidental kind switches", () => {
    // 1. ai_branch -> note -> ai_branch AND ai_branch -> table -> ai_branch
    const originalAi = createAiBranchNode({
      id: "rt-ai",
      workspaceId: "ws-1",
      parentId: "p-1",
      sourceSelection: createSourceSelection({
        sourceNodeId: "p-1",
        quote: "奖赏预测误差",
        startOffset: 3,
        endOffset: 9,
      }),
      prompt: "如何利用 RPE？",
      content: "完整回答内容：将大目标拆解为 15 分钟可见反馈。",
      isRoot: true,
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["拆分为 15 分钟反馈"],
        keyPointsSource: "stream",
        usage: { inputTokens: 500, outputTokens: 120, cacheReadInputTokens: 400 },
      },
      createdAt: 1000,
    });

    const asNote = convertNodeKind(originalAi, "note", { now: 2000 });
    expect(asNote.content).toBe(originalAi.content);
    const backFromNote = convertNodeKind(asNote, "ai_branch", { now: 3000 });
    expect(backFromNote.prompt).toBe(originalAi.prompt);
    expect(backFromNote.content).toBe(originalAi.content);
    expect(backFromNote.sourceSelection).toEqual(originalAi.sourceSelection);
    expect(backFromNote.aiMeta).toEqual(originalAi.aiMeta);

    const asTable = convertNodeKind(originalAi, "table", { now: 2100 });
    const backFromTable = convertNodeKind(asTable, "ai_branch", { now: 3100 });
    expect(backFromTable.prompt).toBe(originalAi.prompt);
    expect(backFromTable.content).toBe(originalAi.content);
    expect(backFromTable.aiMeta).toEqual(originalAi.aiMeta);

    // 2. table -> note -> table AND table -> timeline_task -> table (preserves custom col/row IDs, width, align, caption)
    const originalTable = createTableNode({
      id: "rt-table",
      workspaceId: "ws-1",
      title: "工具对比",
      table: {
        columns: [
          { id: "custom-col-name", label: "工具", width: 180 },
          { id: "custom-col-score", label: "评分", align: "right" },
        ],
        rows: [
          { id: "custom-row-1", cells: { "custom-col-name": "A", "custom-col-score": "9.5" } },
        ],
        caption: "内部评测",
      },
      createdAt: 1000,
    });

    const tableAsNote = convertNodeKind(originalTable, "note", { now: 2200 });
    expect(tableAsNote.content).toContain("| 工具 | 评分 |");
    const tableBackFromNote = convertNodeKind(tableAsNote, "table", { now: 3200 });
    expect(tableBackFromNote.table).toEqual(originalTable.table);

    const tableAsTimeline = convertNodeKind(originalTable, "timeline_task", { now: 2300 });
    expect(tableAsTimeline.timeline.items).toHaveLength(1);
    const tableBackFromTimeline = convertNodeKind(tableAsTimeline, "table", { now: 3300 });
    expect(tableBackFromTimeline.table).toEqual(originalTable.table);

    // 3. timeline_task -> table -> timeline_task AND timeline_task -> note -> timeline_task
    const originalTimeline = createTimelineTaskNode({
      id: "rt-tl",
      workspaceId: "ws-1",
      title: "迭代里程碑",
      timeline: {
        lane: "M1",
        items: [
          createTimelineTaskItem({
            id: "k1",
            title: "D1 迁移",
            status: "done",
            startRatio: 0,
            endRatio: 0.4,
            priority: "high",
          }),
          createTimelineTaskItem({
            id: "k2",
            title: "群算法",
            status: "doing",
            startRatio: 0.3,
            endRatio: 0.8,
            priority: "medium",
          }),
        ],
      },
      createdAt: 1000,
    });

    const tlAsTable = convertNodeKind(originalTimeline, "table", { now: 2400 });
    expect(tlAsTable.table.columns.map((c) => c.label)).toEqual(["任务", "状态", "优先级"]);
    const tlBack = convertNodeKind(tlAsTable, "timeline_task", { now: 3400 });
    expect(tlBack.timeline).toEqual(originalTimeline.timeline);

    const tlAsNote = convertNodeKind(originalTimeline, "note", { now: 2500 });
    expect(tlAsNote.content).toContain("- [x] D1 迁移");
    expect(tlAsNote.content).toContain("- [-] 群算法");
    const tlBackFromNote = convertNodeKind(tlAsNote, "timeline_task", { now: 3500 });
    expect(tlBackFromNote.timeline).toEqual(originalTimeline.timeline);
  });
});
