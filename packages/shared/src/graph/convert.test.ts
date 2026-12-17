import { describe, expect, it } from "vitest";
import {
  CANVAS_NODE_KINDS,
  CARD_WIDTH_BOUNDS,
  type CanvasNode,
  createAiBranchNode,
  createNoteNode,
  createSourceSelection,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  DEFAULT_CARD_WIDTHS,
  isCanvasNode,
  isTableData,
  normalizeVisibleNodeKind,
  TABLE_BOUNDS,
  USER_VISIBLE_NODE_KINDS,
} from "../schema/domain.js";
import { isValidNodeSyncPayload, isValidTableJson } from "../sync/protocol.js";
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
        expect(converted.kind).toBe(normalizeVisibleNodeKind(targetKind));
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
    expect(asNote.kind).toBe("note");
    expect(asNote.content).toBe(originalAi.content);
    expect(asNote.prompt).toBe(originalAi.prompt);
    expect(asNote.sourceSelection).toEqual(originalAi.sourceSelection);
    expect(asNote.aiMeta).toEqual(originalAi.aiMeta);

    const backFromNote = convertNodeKind(asNote, "ai_branch", { now: 3000 });
    expect(backFromNote.kind).toBe("note");
    expect(backFromNote.prompt).toBe(originalAi.prompt);
    expect(backFromNote.content).toBe(originalAi.content);
    expect(backFromNote.sourceSelection).toEqual(originalAi.sourceSelection);
    expect(backFromNote.aiMeta).toEqual(originalAi.aiMeta);

    const asTable = convertNodeKind(originalAi, "table", { now: 2100 });
    const backFromTable = convertNodeKind(asTable, "note", { now: 3100 });
    expect(backFromTable.kind).toBe("note");
    expect(backFromTable.prompt).toBe(originalAi.prompt);
    expect(backFromTable.content).toBe(originalAi.content);
    expect(backFromTable.sourceSelection).toEqual(originalAi.sourceSelection);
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

  it("[PR11 R2 P1-4] preserves full AI content across ai_branch (with keyPoints) -> timeline_task -> ai_branch / note round-trips", () => {
    const fullContent = [
      "## 核心机制分析",
      "",
      "多巴胺神经元编码的是奖赏预测误差（RPE），而不是静态奖赏本身。",
      "",
      "因此将 2 小时的大任务拆成 15 分钟可见成果，可以显著降低启动阻力。",
    ].join("\n");

    const ai = createAiBranchNode({
      id: "ai-kp-rt",
      workspaceId: "ws-1",
      prompt: "为什么拆小任务有效？",
      content: fullContent,
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["编码奖赏预测误差", "15 分钟可见成果降低阻力"],
        keyPointsSource: "stream",
      },
    });

    const asTimeline = convertNodeKind(ai, "timeline_task", { now: 2000 });
    expect(asTimeline.timeline.items.map((item) => item.title)).toEqual([
      "编码奖赏预测误差",
      "15 分钟可见成果降低阻力",
    ]);

    // Unmodified timeline_task -> legacy ai_branch (normalized to note) AND -> note MUST preserve full multi-paragraph AI content!
    const backToAi = convertNodeKind(asTimeline, "ai_branch", { now: 3000 });
    expect(backToAi.kind).toBe("note");
    expect(backToAi.content).toBe(fullContent);
    expect(backToAi.aiMeta?.keyPoints).toEqual(["编码奖赏预测误差", "15 分钟可见成果降低阻力"]);

    const toNote = convertNodeKind(asTimeline, "note", { now: 3100 });
    expect(toNote.kind).toBe("note");
    expect(toNote.content).toBe(fullContent);
    expect(toNote.aiMeta?.keyPoints).toEqual(["编码奖赏预测误差", "15 分钟可见成果降低阻力"]);

    // If user explicitly edits the timeline items, converting to note projects the updated checklist
    const editedTimeline = {
      ...asTimeline,
      timeline: {
        ...asTimeline.timeline,
        items: [
          ...asTimeline.timeline.items,
          createTimelineTaskItem({ id: "t-extra", title: "新增用户任务", status: "doing" }),
        ],
      },
    };
    const editedToNote = convertNodeKind(editedTimeline, "note", { now: 3200 });
    expect(editedToNote.content).toContain("新增用户任务");
  });

  it("[PR11 R2 P1-5/P2-2] handles escaped pipes, backslashes, trailing \\\\|, and distinct ``` vs ~~~ / inline triple-backtick code fences", () => {
    const trickyTable = {
      columns: [
        { id: "col-1", label: "Expr \\| Path" },
        { id: "col-2", label: "Trailing \\" },
      ],
      rows: [
        { id: "row-1", cells: { "col-1": "a \\| b", "col-2": "C:\\Users\\adhd\\" } },
        { id: "row-2", cells: { "col-1": "x | y \\ z", "col-2": "end\\\\" } },
      ],
    };

    const md = serializeTableToMarkdown(trickyTable);
    expect(parseMarkdownTable(md)).toEqual(trickyTable);

    // Compact row with no spaces before closing pipe after escaped backslash: `|foo\\|bar|`
    const compactMd = ["|H1|H2|", "|---|---|", "|foo\\\\|bar|"].join("\n");
    const parsedCompact = parseMarkdownTable(compactMd);
    expect(parsedCompact?.rows[0]?.cells).toEqual({ "col-1": "foo\\", "col-2": "bar" });

    // Distinct ``` vs ~~~ fences AND single-line inline triple-backtick span before real table
    const fencedMd = [
      "~~~md",
      "```",
      "| still | inside-tilde |",
      "| --- | --- |",
      "| 1 | 2 |",
      "~~~",
      "",
      "```inline | code```",
      "",
      "| Real | Table |",
      "| --- | --- |",
      "| ok | yes |",
    ].join("\n");
    const parsedFenced = parseMarkdownTable(fencedMd);
    expect(parsedFenced?.columns.map((c) => c.label)).toEqual(["Real", "Table"]);
    expect(parsedFenced?.rows[0]?.cells).toEqual({ "col-1": "ok", "col-2": "yes" });
  });

  it("[PR11 R2 P1-6/P1-1] normalizes active streaming/queued aiMeta to aborted on convertNodeKind and guards Object.prototype cell reads", () => {
    for (const activeStatus of ["streaming", "queued"] as const) {
      const activeAi = createAiBranchNode({
        id: `ai-${activeStatus}`,
        workspaceId: "ws-1",
        prompt: "正在生成",
        content: "部分流式内容",
        aiMeta: {
          providerId: "anthropic",
          model: "claude-sonnet",
          status: activeStatus,
          timestampLabel: "生成中",
        },
      });

      const asNote = convertNodeKind(activeAi, "note", { now: 2000 });
      expect(asNote.aiMeta?.status).toBe("aborted");

      const backToAi = convertNodeKind(asNote, "ai_branch", { now: 3000 });
      expect(backToAi.kind).toBe("note");
      expect(backToAi.aiMeta?.status).toBe("aborted");
    }

    // Defensive Object.hasOwn guard: malformed table referencing "toString" never leaks Function.prototype.toString
    const malformedTable = {
      columns: [{ id: "toString", label: "Safe" }],
      rows: [{ id: "r1", cells: {} }],
    };
    const serialized = serializeTableToMarkdown(malformedTable);
    expect(serialized).not.toContain("native code");
    expect(serialized).toBe("| Safe |\n| --- |\n|  |");
  });

  it("[PR11 R2 P2-1] re-projects edited note content instead of restoring stale timeline or table sidecars", () => {
    // 1. timeline_task -> note (edited) -> timeline_task
    const tl = createTimelineTaskNode({
      id: "edit-tl",
      workspaceId: "ws-1",
      title: "迭代计划",
      timeline: {
        items: [
          createTimelineTaskItem({ id: "t1", title: "旧任务 A", status: "todo" }),
          createTimelineTaskItem({ id: "t2", title: "旧任务 B", status: "doing" }),
        ],
      },
    });
    const tlAsNote = convertNodeKind(tl, "note", { now: 2000 });
    const editedNote = {
      ...tlAsNote,
      content: "- [x] 新任务一\n- [-] 新任务二\n- [ ] 新任务三",
    };
    const reprojectedTl = convertNodeKind(editedNote, "timeline_task", { now: 3000 });
    expect(reprojectedTl.timeline.items.map((i) => ({ title: i.title, status: i.status }))).toEqual(
      [
        { title: "新任务一", status: "done" },
        { title: "新任务二", status: "doing" },
        { title: "新任务三", status: "todo" },
      ],
    );

    // 2. note -> table -> note (edited plain text) -> table
    const note = createNoteNode({
      id: "edit-tbl",
      workspaceId: "ws-1",
      title: "要点",
      content: "维度A: 初始值\n维度B: 初始值",
    });
    const asTable = convertNodeKind(note, "table", { now: 2000 });
    expect(asTable.table.rows).toHaveLength(2);
    const backNote = convertNodeKind(asTable, "note", { now: 2500 });
    const editedBackNote = {
      ...backNote,
      content: "维度A: 更新值\n维度B: 初始值\n维度C: 新增行",
    };
    const reprojectedTable = convertNodeKind(editedBackNote, "table", { now: 3000 });
    expect(reprojectedTable.table.rows).toHaveLength(3);
    expect(reprojectedTable.table.rows[0]?.cells["col-2"]).toBe("更新值");
    expect(reprojectedTable.table.rows[2]?.cells).toEqual({ "col-1": "维度C", "col-2": "新增行" });
  });

  it("[PR11 R2 P2 follow-up] normalizes transient timestampLabel on streaming/queued abort and detects edits across table <-> timeline_task conversions", () => {
    // 1. cloneAiNodeMeta replaces transient timestampLabel ("生成中" / "排队中" -> "已停止") when normalizing status to "aborted"
    for (const [status, label] of [
      ["streaming", "生成中"],
      ["queued", "排队中"],
    ] as const) {
      const activeAi = createAiBranchNode({
        id: `ai-${status}`,
        workspaceId: "ws-1",
        prompt: "正在生成的问题",
        content: "部分输出",
        aiMeta: {
          providerId: "anthropic",
          model: "claude-sonnet",
          status,
          timestampLabel: label,
        },
      });
      const asNote = convertNodeKind(activeAi, "note", { now: 2000 });
      expect(asNote.aiMeta?.status).toBe("aborted");
      expect(asNote.aiMeta?.timestampLabel).toBe("已停止");
    }

    // 2. timeline_task -> table -> (edit table cells/rows) -> timeline_task reflects table edits instead of restoring stale sidecar
    const originalTimeline = createTimelineTaskNode({
      id: "tl-tbl-edit",
      workspaceId: "ws-1",
      title: "里程碑",
      timeline: {
        items: [
          createTimelineTaskItem({ id: "t1", title: "初始任务", status: "todo", priority: "low" }),
        ],
      },
    });
    const asTable = convertNodeKind(originalTimeline, "table", { now: 2000 });
    const editedTable = {
      ...asTable,
      table: {
        ...asTable.table,
        rows: [
          {
            id: "row-1",
            cells: { "col-1": "改名后的任务", "col-2": "已完成", "col-3": "高" },
          },
          {
            id: "row-2",
            cells: { "col-1": "新增表格行任务", "col-2": "进行中", "col-3": "中" },
          },
        ],
      },
    };
    const backToTimeline = convertNodeKind(editedTable, "timeline_task", { now: 3000 });
    expect(
      backToTimeline.timeline.items.map((i) => ({
        title: i.title,
        status: i.status,
        priority: i.priority,
      })),
    ).toEqual([
      { title: "改名后的任务", status: "done", priority: "high" },
      { title: "新增表格行任务", status: "doing", priority: "medium" },
    ]);

    // 3. table -> timeline_task -> (edit timeline items) -> table reflects timeline edits instead of restoring stale table sidecar
    const originalTable = createTableNode({
      id: "tbl-tl-edit",
      workspaceId: "ws-1",
      title: "任务表",
      table: {
        columns: [
          { id: "c1", label: "任务" },
          { id: "c2", label: "状态" },
        ],
        rows: [{ id: "r1", cells: { c1: "原始项", c2: "待办" } }],
      },
    });
    const tblAsTimeline = convertNodeKind(originalTable, "timeline_task", { now: 2000 });
    const editedTimeline = {
      ...tblAsTimeline,
      timeline: {
        ...tblAsTimeline.timeline,
        items: [
          ...tblAsTimeline.timeline.items,
          createTimelineTaskItem({
            id: "t-added",
            title: "新加时间线任务",
            status: "done",
            priority: "high",
          }),
        ],
      },
    };
    const backToTable = convertNodeKind(editedTimeline, "table", { now: 3000 });
    expect(backToTable.table.rows).toHaveLength(2);
    expect(backToTable.table.rows[1]?.cells["col-1"]).toBe("新加时间线任务");
    expect(backToTable.table.rows[1]?.cells["col-2"]).toBe("已完成");
    expect(backToTable.table.rows[1]?.cells["col-3"]).toBe("高");
  });

  const hasLoneSurrogate = (s: string): boolean => {
    for (let i = 0; i < s.length; i += 1) {
      const code = s.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = s.charCodeAt(i + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
        i += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true;
      }
    }
    return false;
  };

  it("[PR14 R2 P0-1] clamps oversized >300 KiB ASCII and multibyte CJK/emoji text-to-table conversions to <= 256 KiB UTF-8 without broken UTF-16 surrogate pairs", () => {
    const encoder = new TextEncoder();

    // 1. >320 KiB ASCII note lines -> table
    const asciiLines = Array.from({ length: 200 }, (_, i) => `item-${i}: ${"A".repeat(1800)}`).join(
      "\n",
    );
    expect(encoder.encode(asciiLines).byteLength).toBeGreaterThan(300 * 1024);
    const asciiNote = createNoteNode({
      id: "note-huge-ascii",
      workspaceId: "ws-1",
      title: "Huge ASCII",
      content: asciiLines,
    });
    const asciiTableNode = convertNodeKind(asciiNote, "table", { now: 5000 });
    const asciiJson = JSON.stringify(asciiTableNode.table);
    expect(isTableData(asciiTableNode.table)).toBe(true);
    expect(isValidTableJson(asciiJson)).toBe(true);
    expect(encoder.encode(asciiJson).byteLength).toBeLessThanOrEqual(TABLE_BOUNDS.maxJsonBytes);
    expect(asciiTableNode.table.rows.length).toBeGreaterThan(0);
    expect(isValidNodeSyncPayload(toSyncCheckPayload(asciiTableNode))).toBe(true);

    // 2. >350 KiB multibyte CJK + surrogate-pair emoji (🚀 = 2 UTF-16 units / 4 UTF-8 bytes)
    //    positioned so a naive 2000-char slice would cut right in the middle of a surrogate pair!
    const emojiLine = `a${"🚀".repeat(999)}🚀中文测试${"测".repeat(200)}`;
    const multibyteLines = Array.from({ length: 180 }, (_, i) => `条目${i}：${emojiLine}`).join(
      "\n",
    );
    expect(encoder.encode(multibyteLines).byteLength).toBeGreaterThan(350 * 1024);
    const multibyteNote = createNoteNode({
      id: "note-huge-cjk-emoji",
      workspaceId: "ws-1",
      title: "超大中文字与表情",
      content: multibyteLines,
    });
    const multibyteTableNode = convertNodeKind(multibyteNote, "table", { now: 5100 });
    const multibyteJson = JSON.stringify(multibyteTableNode.table);
    expect(isTableData(multibyteTableNode.table)).toBe(true);
    expect(isValidTableJson(multibyteJson)).toBe(true);
    expect(encoder.encode(multibyteJson).byteLength).toBeLessThanOrEqual(TABLE_BOUNDS.maxJsonBytes);
    expect(multibyteTableNode.table.rows.length).toBeGreaterThan(0);
    expect(isValidNodeSyncPayload(toSyncCheckPayload(multibyteTableNode))).toBe(true);
    for (const col of multibyteTableNode.table.columns) {
      expect(hasLoneSurrogate(col.label)).toBe(false);
    }
    for (const row of multibyteTableNode.table.rows) {
      for (const val of Object.values(row.cells)) {
        expect(hasLoneSurrogate(val)).toBe(false);
      }
    }

    // 3. Oversized GFM pipe-table > 300 KiB UTF-8 via parseMarkdownTable & convertNodeKind
    const header = `| ${Array.from({ length: 10 }, (_, i) => `列${i}`).join(" | ")} |`;
    const sep = `| ${Array.from({ length: 10 }, () => "---").join(" | ")} |`;
    const rowBody = `| ${Array.from({ length: 10 }, () => `测${"🔥".repeat(120)}`).join(" | ")} |`;
    const hugeGfm = [header, sep, ...Array.from({ length: 120 }, () => rowBody)].join("\n");
    expect(encoder.encode(hugeGfm).byteLength).toBeGreaterThan(300 * 1024);
    const parsedGfm = parseMarkdownTable(hugeGfm);
    expect(parsedGfm).not.toBeNull();
    expect(isTableData(parsedGfm)).toBe(true);
    expect(isValidTableJson(JSON.stringify(parsedGfm))).toBe(true);
    expect(encoder.encode(JSON.stringify(parsedGfm)).byteLength).toBeLessThanOrEqual(
      TABLE_BOUNDS.maxJsonBytes,
    );

    const gfmAi = createAiBranchNode({
      id: "ai-huge-gfm",
      workspaceId: "ws-1",
      prompt: "超大表格",
      content: hugeGfm,
    });
    const convertedGfm = convertNodeKind(gfmAi, "table", { now: 5200 });
    expect(isTableData(convertedGfm.table)).toBe(true);
    expect(isValidTableJson(JSON.stringify(convertedGfm.table))).toBe(true);
    expect(isValidNodeSyncPayload(toSyncCheckPayload(convertedGfm))).toBe(true);
  });

  it("[PR14 R3 P2-5] clamps ai_branch prompt->title with UTF-16 surrogate safety and clamps oversized table in same-kind no-op conversion", () => {
    const encoder = new TextEncoder();
    // 47 ASCII chars + 🚀 (2 UTF-16 code units spanning indices 47..48) -> naive .slice(0, 48) breaks surrogate!
    const emojiBoundaryPrompt = `${"a".repeat(47)}🚀后续文字`;
    const aiNode = createAiBranchNode({
      id: "ai-surrogate-title",
      workspaceId: "ws-1",
      title: "",
      prompt: emojiBoundaryPrompt,
      content: "正文内容",
    });

    const asNote = convertNodeKind(aiNode, "note", { now: 6000 });
    expect(hasLoneSurrogate(asNote.title)).toBe(false);
    expect(asNote.title).toBe("a".repeat(47));

    const asTimeline = convertNodeKind(aiNode, "timeline_task", { now: 6100 });
    expect(hasLoneSurrogate(asTimeline.title)).toBe(false);
    expect(asTimeline.title).toBe("a".repeat(47));

    // Same-kind no-op conversion (table -> table) on an oversized >256 KiB table MUST reuse clamped preservedTable!
    const hugeCols = Array.from({ length: 8 }, (_, c) => ({
      id: `col-${c + 1}`,
      label: `列${c + 1}`,
    }));
    const hugeRows = Array.from({ length: 120 }, (_, r) => ({
      id: `row-${r + 1}`,
      cells: Object.fromEntries(hugeCols.map((c) => [c.id, `测${"🚀".repeat(120)}`])),
    }));
    const oversizedTableNode = createTableNode({
      id: "tbl-noop-oversized",
      workspaceId: "ws-1",
      title: "超大表同类型无损保护",
      table: { columns: hugeCols, rows: hugeRows },
    });
    expect(encoder.encode(JSON.stringify(oversizedTableNode.table)).byteLength).toBeGreaterThan(
      TABLE_BOUNDS.maxJsonBytes,
    );

    const noopTable = convertNodeKind(oversizedTableNode, "table", { now: 6200 });
    const noopJson = JSON.stringify(noopTable.table);
    expect(isTableData(noopTable.table)).toBe(true);
    expect(isValidTableJson(noopJson)).toBe(true);
    expect(encoder.encode(noopJson).byteLength).toBeLessThanOrEqual(TABLE_BOUNDS.maxJsonBytes);
    expect(isValidNodeSyncPayload(toSyncCheckPayload(noopTable))).toBe(true);
  });

  it("relaxes converted table card width to at least DEFAULT_CARD_WIDTHS.table (480px) within CARD_WIDTH_BOUNDS while preserving wider cards", () => {
    expect(DEFAULT_CARD_WIDTHS.table).toBe(480);
    expect(DEFAULT_CARD_WIDTHS.table).toBeGreaterThanOrEqual(CARD_WIDTH_BOUNDS.min);
    expect(DEFAULT_CARD_WIDTHS.table).toBeLessThanOrEqual(CARD_WIDTH_BOUNDS.max);

    const narrowNote = createNoteNode({
      id: "note-narrow-width",
      workspaceId: "ws-1",
      title: "三列对比",
      content:
        "| 策略 | 核心机制 | 适用场景 |\n| --- | --- | --- |\n| 小块化 | 缩短反馈回路 | 启动阻力高 |",
      width: 340,
    });
    const convertedFromNote = convertNodeKind(narrowNote, "table", { now: 7000 });
    expect(convertedFromNote.width).toBe(480);
    expect(convertedFromNote.width).toBeGreaterThanOrEqual(CARD_WIDTH_BOUNDS.min);
    expect(convertedFromNote.width).toBeLessThanOrEqual(CARD_WIDTH_BOUNDS.max);

    const wideNote = createNoteNode({
      id: "note-wide-width",
      workspaceId: "ws-1",
      title: "宽卡片对比",
      content: "| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |",
      width: 560,
    });
    const convertedFromWide = convertNodeKind(wideNote, "table", { now: 7100 });
    expect(convertedFromWide.width).toBe(560);
  });

  it("[PR18 R3 P1-2] losslessly restores timeline.description and original tasks on unmodified timeline_task -> note -> timeline_task round-trip without splitting description into fake tasks", () => {
    const originalItems = [
      createTimelineTaskItem({
        id: "t-design",
        title: "确定视觉规范",
        status: "done",
        priority: "high",
        startRatio: 0.05,
        endRatio: 0.35,
      }),
      createTimelineTaskItem({
        id: "t-impl",
        title: "实现统一编辑器",
        status: "doing",
        priority: "medium",
        startRatio: 0.35,
        endRatio: 0.85,
      }),
    ];
    const original = createTimelineTaskNode({
      id: "tl-with-desc",
      workspaceId: "ws-1",
      title: "v0.3 M2 冲刺",
      timeline: {
        lane: "前端",
        description: "第一阶段目标：统一单区编辑器\n同时保持零卡顿与无损切换",
        items: originalItems,
      },
    });

    const asNote = convertNodeKind(original, "note", { now: 8000 });
    expect(asNote.content).toBe(
      "第一阶段目标：统一单区编辑器\n同时保持零卡顿与无损切换\n\n- [x] 确定视觉规范\n- [-] 实现统一编辑器",
    );

    const backToTimeline = convertNodeKind(asNote, "timeline_task", { now: 8100 });
    expect(backToTimeline.timeline.description).toBe(
      "第一阶段目标：统一单区编辑器\n同时保持零卡顿与无损切换",
    );
    expect(backToTimeline.timeline.items).toEqual(originalItems);
    expect(backToTimeline.timeline.lane).toBe("前端");

    // Description-only timeline_task (zero tasks) -> note -> timeline_task must also preserve description without fake tasks
    const descOnly = createTimelineTaskNode({
      id: "tl-desc-only",
      workspaceId: "ws-1",
      title: "阶段说明",
      timeline: {
        description: "仅说明文字，暂无子任务",
        items: [],
      },
    });
    const descAsNote = convertNodeKind(descOnly, "note", { now: 8200 });
    expect(descAsNote.content).toBe("仅说明文字，暂无子任务");
    const descBack = convertNodeKind(descAsNote, "timeline_task", { now: 8300 });
    expect(descBack.timeline.description).toBe("仅说明文字，暂无子任务");
    expect(descBack.timeline.items).toEqual([]);
  });

  it("supports v0.4 3-kind lossless conversion for AI-enriched note nodes and legacy ai_branch normalization", () => {
    expect(USER_VISIBLE_NODE_KINDS).toEqual(["note", "table", "timeline_task"]);

    const sel = createSourceSelection({
      sourceNodeId: "p-root",
      quote: "微步骤反馈",
      startOffset: 0,
      endOffset: 5,
    });
    const aiNote = createNoteNode({
      id: "v04-ai-note",
      workspaceId: "ws-1",
      parentId: "p-root",
      title: "AI 充实笔记",
      prompt: "如何设计微步骤反馈？",
      content: "把任务拆成 10 分钟内可验收的动作，并记录完成信号。",
      sourceSelection: sel,
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["10分钟微步骤", "可视化完成信号"],
        keyPointsSource: "stream",
        editedByUser: true,
        usage: { inputTokens: 320, outputTokens: 90, cacheReadInputTokens: 200 },
      },
      createdAt: 1000,
    });

    // note -> table -> timeline_task -> note preserves ALL AI & anchor sidecars losslessly!
    const asTable = convertNodeKind(aiNote, "table", { now: 2000 });
    expect(asTable.kind).toBe("table");
    expect(asTable.prompt).toBe(aiNote.prompt);
    expect(asTable.aiMeta).toEqual(aiNote.aiMeta);
    expect(asTable.sourceSelection).toEqual(sel);

    const asTimeline = convertNodeKind(aiNote, "timeline_task", { now: 2100 });
    expect(asTimeline.kind).toBe("timeline_task");
    expect(asTimeline.timeline.items.map((i) => i.title)).toEqual([
      "10分钟微步骤",
      "可视化完成信号",
    ]);
    expect(asTimeline.aiMeta).toEqual(aiNote.aiMeta);

    const backFromTimeline = convertNodeKind(asTimeline, "note", { now: 2200 });
    expect(backFromTimeline.kind).toBe("note");
    expect(backFromTimeline.content).toBe(aiNote.content);
    expect(backFromTimeline.prompt).toBe(aiNote.prompt);
    expect(backFromTimeline.aiMeta).toEqual(aiNote.aiMeta);
    expect(backFromTimeline.sourceSelection).toEqual(sel);
    expect(isCanvasNode(backFromTimeline)).toBe(true);

    // Legacy ai_branch -> table -> note lands as kind: "note" with all AI fields preserved
    const legacyAi = createAiBranchNode({
      id: "v04-legacy-ai",
      workspaceId: "ws-1",
      parentId: "p-root",
      prompt: "历史 AI 问答",
      content: "历史 AI 回答正文",
      sourceSelection: sel,
      aiMeta: {
        providerId: "openai",
        model: "gpt-4o",
        status: "completed",
        timestampLabel: "09:30",
        keyPoints: ["历史要点 A"],
        keyPointsSource: "stream",
        editedByUser: true,
      },
      createdAt: 500,
    });
    const legacyToTable = convertNodeKind(legacyAi, "table", { now: 2300 });
    const legacyBackToNote = convertNodeKind(legacyToTable, "note", { now: 2400 });
    expect(legacyBackToNote.kind).toBe("note");
    expect(legacyBackToNote.prompt).toBe(legacyAi.prompt);
    expect(legacyBackToNote.content).toBe(legacyAi.content);
    expect(legacyBackToNote.aiMeta).toEqual(legacyAi.aiMeta);
    expect(legacyBackToNote.sourceSelection).toEqual(sel);

    // Direct legacy ai_branch -> note (or targetKind="ai_branch") normalizes kind to "note" cleanly
    const normalizedDirect = convertNodeKind(legacyAi, "note", { now: 2500 });
    expect(normalizedDirect.kind).toBe("note");
    expect(normalizedDirect.prompt).toBe(legacyAi.prompt);
    expect(normalizedDirect.aiMeta).toEqual(legacyAi.aiMeta);
    const normalizedLegacyTarget = convertNodeKind(legacyAi, "ai_branch", { now: 2600 });
    expect(normalizedLegacyTarget.kind).toBe("note");
    expect(normalizedLegacyTarget.prompt).toBe(legacyAi.prompt);
    expect(normalizedLegacyTarget.aiMeta).toEqual(legacyAi.aiMeta);
  });

  it("[PR23 R2 P2-3] preserves and normalizes aiMeta in same-kind convertNodeKind(streamingTableNode, 'table')", () => {
    const streamingTableNode = createTableNode({
      id: "table-streaming-noop",
      workspaceId: "ws-1",
      title: "流式表格卡",
      prompt: "对比三种方案",
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "streaming",
        timestampLabel: "生成中",
        keyPoints: ["低延迟", "零迁移"],
        keyPointsSource: "stream",
        usage: { inputTokens: 150, outputTokens: 60 },
      },
      createdAt: 1000,
    });

    const converted = convertNodeKind(streamingTableNode, "table", { now: 2000 });
    expect(converted.kind).toBe("table");
    expect(converted.aiMeta).toEqual({
      providerId: "anthropic",
      model: "claude-sonnet",
      status: "aborted",
      timestampLabel: "已停止",
      keyPoints: ["低延迟", "零迁移"],
      keyPointsSource: "stream",
      usage: { inputTokens: 150, outputTokens: 60 },
    });
    expect(converted.aiMeta?.keyPoints).not.toBe(streamingTableNode.aiMeta?.keyPoints);
    expect(converted.aiMeta?.usage).not.toBe(streamingTableNode.aiMeta?.usage);
  });
});
