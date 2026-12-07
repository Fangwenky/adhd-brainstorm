import {
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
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
    expect(md).toContain("## 笔记：下午专注观察");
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
    expect(md).toContain("### 笔记：甲笔记");
    expect(md).toContain("## 主题二");
    expect(md).toContain("### 笔记：乙笔记");
  });

  it("sanitizes filenames and revokes object URLs after triggering browser download", () => {
    expect(sanitizeMarkdownFilename("注意力 / ADHD: 测试")).toBe("注意力-ADHD-测试.md");
    expect(sanitizeMarkdownFilename("   ")).toBe("adhd-brainstorm.md");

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
      expect(revokeObjectUrlSpy).toHaveBeenCalledWith("blob:mock-md-url");
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      clickSpy.mockRestore();
    }
  });
});
