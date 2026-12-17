import {
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
  createWorkspaceLink,
} from "@adhd-brainstorm/shared";
import { describe, expect, it, vi } from "vitest";
import {
  downloadMarkdownFile,
  exportAtlasToMarkdown,
  exportWorkspaceToMarkdown,
  sanitizeJsonFilename,
  sanitizeMarkdownFilename,
  sortWorkspaceNodesTopologically,
} from "./markdownExport.js";

describe("markdownExport", () => {
  it("exports a workspace in deterministic DAG topological order without duplicating multi-parent merge nodes", () => {
    const ws = createWorkspace({
      id: "ws-1",
      title: "注意力机制研究",
      summary: "并行拆分与多视角汇聚",
      createdAt: 1000,
    });

    const root = createAiBranchNode({
      id: "n-root",
      workspaceId: ws.id,
      prompt: "什么是多巴胺奖赏预测误差？",
      content: "当实际奖赏高于预期时，多巴胺神经元短暂爆发放电。",
      aiMeta: { model: "claude-sonnet", status: "completed", timestampLabel: "10:00" },
      createdAt: 1000,
    });

    const branchA = createAiBranchNode({
      id: "n-a",
      workspaceId: ws.id,
      parentId: root.id,
      prompt: "分支 A：TD 学习公式",
      content: "误差 δ = r + γV(s') - V(s)。",
      sourceSelection: createSourceSelection({
        sourceNodeId: root.id,
        quote: "多巴胺神经元短暂爆发放电",
        startOffset: 12,
        endOffset: 24,
        anchorIndex: 1,
      }),
      aiMeta: { model: "deepseek-chat", status: "completed", timestampLabel: "10:01" },
      createdAt: 2000,
    });

    const branchB = createAiBranchNode({
      id: "n-b",
      workspaceId: ws.id,
      parentId: root.id,
      prompt: "分支 B：学习策略设计",
      content: "将任务拆小以增加正向反馈频率。",
      aiMeta: { model: "gemini-2.5", status: "completed", timestampLabel: "10:02" },
      createdAt: 3000,
    });

    const merged = createAiBranchNode({
      id: "n-merge",
      workspaceId: ws.id,
      parentId: branchA.id,
      prompt: "综合 A 与 B 的实验方案",
      content: "结合预测误差记录与 10 分钟微任务闭环。",
      aiMeta: { model: "gpt-4o", status: "completed", timestampLabel: "10:03" },
      createdAt: 4000,
    });

    const note = createNoteNode({
      id: "n-note",
      workspaceId: ws.id,
      title: "下午专注观察",
      content: "换媒介画图可以明显延长专注时间。",
      createdAt: 5000,
    });

    const timeline = createTimelineTaskNode({
      id: "n-tl",
      workspaceId: ws.id,
      title: "本周执行清单",
      timeline: {
        items: [
          createTimelineTaskItem({
            id: "t1",
            title: "读完论文",
            status: "done",
            startRatio: 0,
            endRatio: 0.3,
          }),
          createTimelineTaskItem({
            id: "t2",
            title: "整理公式推导",
            status: "doing",
            startRatio: 0.25,
            endRatio: 0.65,
          }),
          createTimelineTaskItem({
            id: "t3",
            title: "运行对照实验",
            status: "todo",
            startRatio: 0.6,
            endRatio: 0.95,
          }),
        ],
      },
      createdAt: 6000,
    });

    const deletedNode = createNoteNode({
      id: "n-deleted",
      workspaceId: ws.id,
      title: "已删除草稿",
      content: "不应导出",
      createdAt: 7000,
      deletedAt: 8000,
    });

    // Deliberately pass nodes in shuffled order to prove topological sort is deterministic
    const nodes = [merged, branchB, deletedNode, timeline, branchA, note, root];
    const edges = [
      createCanvasEdge({
        id: "e1",
        workspaceId: ws.id,
        sourceNodeId: root.id,
        targetNodeId: branchA.id,
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: ws.id,
        sourceNodeId: root.id,
        targetNodeId: branchB.id,
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: ws.id,
        sourceNodeId: branchA.id,
        targetNodeId: merged.id,
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e4",
        workspaceId: ws.id,
        sourceNodeId: branchB.id,
        targetNodeId: merged.id,
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e5",
        workspaceId: ws.id,
        sourceNodeId: note.id,
        targetNodeId: merged.id,
        kind: "cross_link",
        label: "个人验证",
      }),
    ];

    const md = exportWorkspaceToMarkdown(ws, nodes, edges);

    expect(md).toContain("# 注意力机制研究");
    expect(md).toContain("> 摘自「什么是多巴胺奖赏预测误差？」：多巴胺神经元短暂爆发放电");
    expect(md).toContain("多父汇聚：「分支 A：TD 学习公式」 + 「分支 B：学习策略设计」");
    expect(md).toContain("## 下午专注观察");
    expect(md).toContain("- [x] 读完论文 (0%–30%)");
    expect(md).toContain("- [-] 整理公式推导 (进行中 · 25%–65%)");
    expect(md).toContain("- [ ] 运行对照实验 (60%–95%)");
    expect(md).toContain("[[综合 A 与 B 的实验方案]]（个人验证）");
    expect(md).not.toContain("已删除草稿");

    // Verify topological order: root -> branchA -> branchB -> merged (and merged appears exactly once)
    const rootPos = md.indexOf("## 什么是多巴胺奖赏预测误差？");
    const aPos = md.indexOf("## 分支 A：TD 学习公式");
    const bPos = md.indexOf("## 分支 B：学习策略设计");
    const mergePos = md.indexOf("## 综合 A 与 B 的实验方案");
    expect(rootPos).toBeGreaterThan(-1);
    expect(aPos).toBeGreaterThan(rootPos);
    expect(bPos).toBeGreaterThan(aPos);
    expect(mergePos).toBeGreaterThan(bPos);
    expect(md.split("## 综合 A 与 B 的实验方案").length - 1).toBe(1);
  });

  it("handles dirty cyclic branch edges gracefully without hanging or dropping nodes", () => {
    const n1 = createAiBranchNode({
      id: "c1",
      workspaceId: "ws-dirty",
      prompt: "节点 1",
      createdAt: 10,
    });
    const n2 = createAiBranchNode({
      id: "c2",
      workspaceId: "ws-dirty",
      prompt: "节点 2",
      createdAt: 20,
    });
    const edges = [
      createCanvasEdge({
        id: "ce1",
        workspaceId: "ws-dirty",
        sourceNodeId: "c1",
        targetNodeId: "c2",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "ce2",
        workspaceId: "ws-dirty",
        sourceNodeId: "c2",
        targetNodeId: "c1",
        kind: "branch",
      }),
    ];

    const ordered = sortWorkspaceNodesTopologically([n2, n1], edges);
    expect(ordered.map((n) => n.id)).toEqual(["c1", "c2"]);
  });

  it("exports full macro atlas including overview index, cross-topic links, and all workspaces", () => {
    const ws1 = createWorkspace({
      id: "ws-1",
      title: "主题一",
      hub: true,
      createdAt: 100,
    });
    const ws2 = createWorkspace({
      id: "ws-2",
      title: "主题二",
      hub: false,
      createdAt: 200,
    });
    const wsDeleted = createWorkspace({
      id: "ws-del",
      title: "已删主题",
      createdAt: 300,
      deletedAt: 400,
    });
    const link = createWorkspaceLink({
      id: "wl-1",
      sourceWorkspaceId: "ws-1",
      targetWorkspaceId: "ws-2",
      weak: true,
      label: "跨领域类比",
    });

    const md = exportAtlasToMarkdown(
      [ws2, wsDeleted, ws1],
      [link],
      {
        "ws-1": [
          createNoteNode({ id: "n1", workspaceId: "ws-1", title: "甲笔记", content: "甲内容" }),
        ],
        "ws-2": [
          createNoteNode({ id: "n2", workspaceId: "ws-2", title: "乙笔记", content: "乙内容" }),
        ],
      },
      { "ws-1": [], "ws-2": [] },
    );

    expect(md).toContain("# ADHD-Brainstorm 知识总图谱");
    expect(md).toContain("- [[主题一]]（枢纽 · 1 节点）");
    expect(md).toContain("- [[主题二]]（子主题 · 1 节点）");
    expect(md).not.toContain("已删主题");
    expect(md).toContain("- [[主题一]] ↔ [[主题二]]（弱关联 · 跨领域类比）");
    expect(md).toContain("## 主题一");
    expect(md).toContain("### 甲笔记");
    expect(md).toContain("## 主题二");
    expect(md).toContain("### 乙笔记");
  });

  it("sanitizes filenames and defers revoking object URLs after triggering browser download", () => {
    expect(sanitizeMarkdownFilename("注意力 / ADHD: 测试")).toBe("注意力-ADHD-测试.md");
    expect(sanitizeMarkdownFilename("   ")).toBe("adhd-brainstorm.md");

    vi.useFakeTimers();
    const createObjectUrlSpy = vi.fn().mockReturnValue("blob:mock-md-url");
    const revokeObjectUrlSpy = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjectUrlSpy;
    URL.revokeObjectURL = revokeObjectUrlSpy;

    try {
      downloadMarkdownFile("test-export", "# Hello");
      expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      // Must NOT synchronously revoke before Safari/Firefox starts the download
      expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:mock-md-url");
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      clickSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("blocks .md filename traversal bypasses, double extensions, and control chars in sanitizeMarkdownFilename and downloadMarkdownFile", () => {
    expect(sanitizeMarkdownFilename("../../evil.md")).toBe("evil.md");
    expect(sanitizeMarkdownFilename("..\\..\\secret\\payload.MD")).toBe("secret-payload.md");
    expect(sanitizeMarkdownFilename("notes.md.md")).toBe("notes.md");
    expect(sanitizeMarkdownFilename("foo.md..")).toBe("foo.md");
    expect(sanitizeMarkdownFilename("foo.md..md.")).toBe("foo.md");
    expect(sanitizeMarkdownFilename("notes.MD...")).toBe("notes.md");
    expect(sanitizeMarkdownFilename("..")).toBe("adhd-brainstorm.md");
    expect(sanitizeMarkdownFilename("bad\u0000name\nline.md")).toBe("bad-name-line.md");
    expect(sanitizeMarkdownFilename("a".repeat(200)).length).toBeLessThanOrEqual(123);

    vi.useFakeTimers();
    const createObjectUrlSpy = vi.fn().mockReturnValue("blob:safe-url");
    const revokeObjectUrlSpy = vi.fn();
    let downloadedName = "";
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloadedName = this.download;
    });

    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjectUrlSpy;
    URL.revokeObjectURL = revokeObjectUrlSpy;

    try {
      downloadMarkdownFile("../../evil.md", "# Safe");
      expect(downloadedName).toBe("evil.md");
      expect(downloadedName).not.toContain("..");
      expect(downloadedName).not.toContain("/");
      expect(revokeObjectUrlSpy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:safe-url");
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      clickSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("prefixes every line of multi-line quotes with '> ', flattens multi-line headings/wikilinks, and sorts edges/links deterministically", () => {
    const ws1 = createWorkspace({
      id: "ws-1",
      title: "第一行标题\n第二行标题",
      hub: true,
      createdAt: 100,
    });
    const ws2 = createWorkspace({
      id: "ws-2",
      title: "目标主题\r\n副标题",
      hub: false,
      createdAt: 200,
    });
    const ws3 = createWorkspace({
      id: "ws-3",
      title: "第三主题",
      hub: false,
      createdAt: 300,
    });

    const parent = createAiBranchNode({
      id: "p1",
      workspaceId: ws1.id,
      prompt: "多行问题\n第二行",
      content: "第一段内容\n第二段内容",
      aiMeta: { model: "gpt-4o", status: "completed", timestampLabel: "10:00" },
      createdAt: 10,
    });
    const child = createAiBranchNode({
      id: "c1",
      workspaceId: ws1.id,
      parentId: parent.id,
      prompt: "子追问\n换行测试",
      content: "结论",
      sourceSelection: createSourceSelection({
        sourceNodeId: parent.id,
        quote: "第一行引文\n第二行引文\n第三行引文",
        startOffset: 0,
        endOffset: 10,
        anchorIndex: 1,
      }),
      aiMeta: { model: "gpt-4o", status: "completed", timestampLabel: "10:01" },
      createdAt: 20,
    });
    const note = createNoteNode({
      id: "n1",
      workspaceId: ws1.id,
      title: "笔记\n多行名",
      content: "正文",
      createdAt: 30,
    });

    const edgeEarly = createCanvasEdge({
      id: "e-early",
      workspaceId: ws1.id,
      sourceNodeId: parent.id,
      targetNodeId: note.id,
      kind: "cross_link",
      label: "早关联\n换行",
      createdAt: 100,
    });
    const edgeLate = createCanvasEdge({
      id: "e-late",
      workspaceId: ws1.id,
      sourceNodeId: parent.id,
      targetNodeId: child.id,
      kind: "cross_link",
      label: "晚关联",
      createdAt: 200,
    });
    const branchEdge = createCanvasEdge({
      id: "e-branch",
      workspaceId: ws1.id,
      sourceNodeId: parent.id,
      targetNodeId: child.id,
      kind: "branch",
      createdAt: 50,
    });

    const mdOrderA = exportWorkspaceToMarkdown(
      ws1,
      [parent, child, note],
      [edgeLate, branchEdge, edgeEarly],
    );
    const mdOrderB = exportWorkspaceToMarkdown(
      ws1,
      [note, child, parent],
      [edgeEarly, edgeLate, branchEdge],
    );

    expect(mdOrderA).toBe(mdOrderB);
    expect(mdOrderA).toContain("# 第一行标题 第二行标题");
    expect(mdOrderA).toContain("## 多行问题 第二行");
    expect(mdOrderA).toContain("## 笔记 多行名");
    expect(mdOrderA).toContain("> 摘自「多行问题 第二行」：第一行引文\n> 第二行引文\n> 第三行引文");
    expect(mdOrderA).toContain("- 跨分支关联：[[笔记 多行名]]（早关联 换行）");
    expect(mdOrderA.indexOf("早关联 换行")).toBeLessThan(mdOrderA.indexOf("晚关联"));

    const linkLate = createWorkspaceLink({
      id: "wl-2",
      sourceWorkspaceId: "ws-1",
      targetWorkspaceId: "ws-3",
      label: "晚主题关联",
      createdAt: 500,
    });
    const linkEarly = createWorkspaceLink({
      id: "wl-1",
      sourceWorkspaceId: "ws-1",
      targetWorkspaceId: "ws-2",
      label: "早主题\n关联",
      createdAt: 100,
    });

    const atlasA = exportAtlasToMarkdown(
      [ws3, ws2, ws1],
      [linkLate, linkEarly],
      { "ws-1": [parent], "ws-2": [], "ws-3": [] },
      { "ws-1": [], "ws-2": [], "ws-3": [] },
    );
    const atlasB = exportAtlasToMarkdown(
      [ws1, ws2, ws3],
      [linkEarly, linkLate],
      { "ws-1": [parent], "ws-2": [], "ws-3": [] },
      { "ws-1": [], "ws-2": [], "ws-3": [] },
    );
    expect(atlasA).toBe(atlasB);
    expect(atlasA).toContain(
      "- [[第一行标题 第二行标题]] ↔ [[目标主题 副标题]]（主关联 · 早主题 关联）",
    );
    expect(atlasA.indexOf("早主题 关联")).toBeLessThan(atlasA.indexOf("晚主题关联"));
  });

  it("[PR14 R2 P2-6] exports AiBranchNode.aiMeta.keyPoints and isRoot markers, and truncates filenames without splitting UTF-16 surrogate pairs", () => {
    const ws = createWorkspace({
      id: "ws-p26",
      title: "要点与根节点导出测试",
      createdAt: 100,
    });
    const rootAi = createAiBranchNode({
      id: "ai-root",
      workspaceId: ws.id,
      prompt: "核心问题",
      content: "详细回答正文。",
      isRoot: true,
      aiMeta: {
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:00",
        keyPoints: ["第一要点", "第二要点"],
        keyPointsSource: "stream",
      },
      createdAt: 100,
    });
    const rootNote = createNoteNode({
      id: "note-root",
      workspaceId: ws.id,
      title: "根笔记",
      content: "笔记正文",
      isRoot: true,
      createdAt: 200,
    });
    const rootTable = createTableNode({
      id: "tbl-root",
      workspaceId: ws.id,
      title: "根表格",
      isRoot: true,
      createdAt: 300,
    });
    const rootTimeline = createTimelineTaskNode({
      id: "tl-root",
      workspaceId: ws.id,
      title: "根时间线",
      isRoot: true,
      createdAt: 400,
    });

    const md = exportWorkspaceToMarkdown(ws, [rootAi, rootNote, rootTable, rootTimeline], []);
    expect(md).toContain("_根节点 · 模型：`claude-sonnet`_");
    expect(md).toContain("> 要点");
    expect(md).toContain("> - 第一要点");
    expect(md).toContain("> - 第二要点");
    expect(md).toContain("### AI 回答");
    expect(md).toContain("## 根笔记\n_根节点_");
    expect(md).toContain("## 表格：根表格\n_根节点_");
    expect(md).toContain("## 时间线：根时间线\n_根节点_");

    // Emoji (2 UTF-16 code units) positioned right at index 119..120 boundary
    const boundaryName = `${"a".repeat(119)}🚀tail`;
    const mdName = sanitizeMarkdownFilename(boundaryName);
    const jsonName = sanitizeJsonFilename(boundaryName);
    const hasLoneSurrogate = (s: string) => {
      for (let i = 0; i < s.length; i += 1) {
        const c = s.charCodeAt(i);
        if (c >= 0xd800 && c <= 0xdbff) {
          const next = s.charCodeAt(i + 1);
          if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
          i += 1;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
          return true;
        }
      }
      return false;
    };
    expect(mdName).toBe(`${"a".repeat(119)}.md`);
    expect(jsonName).toBe(`${"a".repeat(119)}.json`);
    expect(hasLoneSurrogate(mdName)).toBe(false);
    expect(hasLoneSurrogate(jsonName)).toBe(false);
  });

  it("[PR24 R2 P1-12] preserves custom-title AI note prompt and avoids duplicating line 2 of untitled multiline legacy ai_branch", () => {
    const ws = createWorkspace({
      id: "ws-p112",
      title: "导出回归测试",
      createdAt: 100,
    });

    // Case 1: Custom-titled AI note whose title differs from prompt -> prompt MUST NOT be dropped!
    const customTitledAiNote = createNoteNode({
      id: "ai-custom-title",
      workspaceId: ws.id,
      title: "自定义专注卡片",
      prompt: "如何设计低阻力的 10 分钟番茄钟？",
      content: "把启动动作拆解到 2 分钟以内。",
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "completed",
        timestampLabel: "10:15",
      },
      createdAt: 100,
    });

    // Case 2: Untitled multiline legacy ai_branch -> heading takes line 1 ONLY, body emits line 2 ONCE!
    const untitledLegacyAi = createAiBranchNode({
      id: "ai-untitled-multi",
      workspaceId: ws.id,
      title: "",
      prompt: "第一行核心问题\n\n第二行补充上下文",
      content: "这里是详细回答。",
      aiMeta: {
        providerId: "mock-local",
        model: "Demo",
        status: "completed",
        timestampLabel: "10:20",
      },
      createdAt: 200,
    });

    const md = exportWorkspaceToMarkdown(ws, [customTitledAiNote, untitledLegacyAi], []);

    // Custom-title AI note keeps BOTH its custom heading AND its full user prompt!
    expect(md).toContain("## 自定义专注卡片");
    expect(md).toContain("如何设计低阻力的 10 分钟番茄钟？");
    expect(md).toContain("把启动动作拆解到 2 分钟以内。");

    // Untitled multiline legacy ai_branch uses ONLY line 1 as heading and emits line 2 strictly ONCE!
    expect(md).toContain("## 第一行核心问题\n");
    expect(md).not.toContain("## 第一行核心问题 第二行补充上下文");
    const occurrencesOfLine2 = md.split("第二行补充上下文").length - 1;
    expect(occurrencesOfLine2).toBe(1);
    expect(md).toContain("### AI 回答\n\n这里是详细回答。");
  });
});
