import { describe, expect, it } from "vitest";
import {
  CARD_WIDTH_BOUNDS,
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
  createWorkspaceLink,
  cycleTimelineTaskStatus,
  DEFAULT_CARD_WIDTHS,
  deriveSummary,
  isCanvasEdge,
  isCanvasNode,
  isSourceSelection,
  summarizeTimelineTasks,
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
});
