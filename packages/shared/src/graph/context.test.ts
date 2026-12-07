import { describe, expect, it } from "vitest";
import {
  type CanvasEdge,
  type CanvasNode,
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createTimelineTaskItem,
  createTimelineTaskNode,
} from "../schema/domain.js";
import { buildPromptMessages, wouldCreateCycle } from "./context.js";

describe("DAG cycle detection (wouldCreateCycle)", () => {
  it("rejects self-loops, 2-cycles, and multi-hop cycles over active branch edges", () => {
    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "A",
        targetNodeId: "B",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "B",
        targetNodeId: "C",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: "ws-1",
        sourceNodeId: "C",
        targetNodeId: "D",
        kind: "branch",
      }),
    ];

    expect(wouldCreateCycle(edges, "A", "A")).toBe(true);
    expect(wouldCreateCycle(edges, "B", "A")).toBe(true);
    expect(wouldCreateCycle(edges, "D", "A")).toBe(true);
    expect(wouldCreateCycle(edges, "D", "B")).toBe(true);
    expect(wouldCreateCycle(edges, "A", "D")).toBe(false);
    expect(wouldCreateCycle(edges, "B", "D")).toBe(false);
  });

  it("permits valid diamond DAG edges and ignores soft-deleted branch edges", () => {
    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "Root",
        targetNodeId: "A",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "Root",
        targetNodeId: "B",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: "ws-1",
        sourceNodeId: "A",
        targetNodeId: "Merge",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e-deleted",
        workspaceId: "ws-1",
        sourceNodeId: "Merge",
        targetNodeId: "Root",
        kind: "branch",
        deletedAt: 1000,
      }),
    ];

    expect(wouldCreateCycle(edges, "B", "Merge")).toBe(false);
    expect(wouldCreateCycle(edges, "Merge", "Root")).toBe(true);
  });

  it("ignores cross_link edges even when they form cycles", () => {
    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "A",
        targetNodeId: "B",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "B",
        targetNodeId: "C",
        kind: "cross_link",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: "ws-1",
        sourceNodeId: "C",
        targetNodeId: "A",
        kind: "cross_link",
      }),
    ];

    // C -> A is a cross_link, so adding B -> C as a branch does NOT form a branch cycle.
    expect(wouldCreateCycle(edges, "B", "C")).toBe(false);
    // B -> A would still close a branch cycle with A -> B.
    expect(wouldCreateCycle(edges, "B", "A")).toBe(true);
  });
});

describe("buildPromptMessages", () => {
  it("assembles single-parent chains including note and timeline_task references while ignoring cross_link cycles", () => {
    const note = createNoteNode({
      id: "n-note",
      workspaceId: "ws-1",
      title: "背景资料",
      content: "ADHD 大脑对高新奇刺激更敏感。",
      createdAt: 100,
    });
    const timeline = createTimelineTaskNode({
      id: "n-tl",
      workspaceId: "ws-1",
      title: "实验排期",
      timeline: {
        items: [
          createTimelineTaskItem({
            id: "t1",
            title: "记录基线专注时长",
            status: "done",
            priority: "high",
          }),
          createTimelineTaskItem({
            id: "t2",
            title: "对比番茄钟策略",
            status: "doing",
            priority: "medium",
          }),
        ],
      },
      createdAt: 200,
    });
    const parentAi = createAiBranchNode({
      id: "n-ai-1",
      workspaceId: "ws-1",
      prompt: "如何设计低阻力启动任务？",
      content: "可以把启动动作拆成 2 分钟微步骤，并结合明确视觉反馈。",
      createdAt: 300,
    });
    const unrelated = createAiBranchNode({
      id: "n-unrelated",
      workspaceId: "ws-1",
      prompt: "不应出现的交叉链接节点",
      content: "CROSS_LINK_SECRET_CONTENT",
      createdAt: 50,
    });
    const target = createAiBranchNode({
      id: "n-target",
      workspaceId: "ws-1",
      parentId: "n-ai-1",
      prompt: "请给出 3 个具体例子。",
      sourceSelection: createSourceSelection({
        sourceNodeId: "n-ai-1",
        quote: "2 分钟微步骤",
        startOffset: 8,
        endOffset: 15,
      }),
      createdAt: 400,
    });

    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "n-note",
        targetNodeId: "n-tl",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "n-tl",
        targetNodeId: "n-ai-1",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: "ws-1",
        sourceNodeId: "n-ai-1",
        targetNodeId: "n-target",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e-cross-1",
        workspaceId: "ws-1",
        sourceNodeId: "n-unrelated",
        targetNodeId: "n-target",
        kind: "cross_link",
      }),
      createCanvasEdge({
        id: "e-cross-2",
        workspaceId: "ws-1",
        sourceNodeId: "n-target",
        targetNodeId: "n-unrelated",
        kind: "cross_link",
      }),
    ];

    const messages = buildPromptMessages(
      { nodes: [note, timeline, parentAi, unrelated, target], edges },
      "n-target",
      { systemPrompt: "You are a concise cognitive science tutor." },
    );

    expect(messages[0]).toEqual({
      role: "system",
      content: "You are a concise cognitive science tutor.",
    });
    expect(messages[1]).toEqual({
      role: "user",
      content: "[参考笔记/任务块: 背景资料]\nADHD 大脑对高新奇刺激更敏感。",
    });
    expect(messages[2]?.role).toBe("user");
    expect(messages[2]?.content).toContain("[参考笔记/任务块: 实验排期]");
    expect(messages[2]?.content).toContain("记录基线专注时长");
    expect(messages[3]).toEqual({ role: "user", content: "如何设计低阻力启动任务？" });
    expect(messages[4]).toEqual({
      role: "assistant",
      content: "可以把启动动作拆成 2 分钟微步骤，并结合明确视觉反馈。",
    });
    expect(messages[5]).toEqual({
      role: "user",
      content: "> 针对上一节点中划选的片段：「2 分钟微步骤」\n\n请给出 3 个具体例子。",
    });

    const joined = messages.map((m) => m.content).join("\n");
    expect(joined).not.toContain("CROSS_LINK_SECRET_CONTENT");
  });

  it("deduplicates shared LCA ancestors strictly once and formats multi-parent merges with <branch> blocks", () => {
    const lcaMarker = "UNIQUE_LCA_TOKEN_XYZ";
    const root = createAiBranchNode({
      id: "n-root",
      workspaceId: "ws-1",
      title: "根节点",
      prompt: "如何做局部优先同步？",
      content: `核心取舍是 ${lcaMarker}。`,
      createdAt: 100,
    });
    const branchA = createAiBranchNode({
      id: "n-a",
      workspaceId: "ws-1",
      title: "方案A",
      prompt: "评估单调 seq + LWW",
      content: "实现极简，零 Durable Objects 费用。",
      createdAt: 200,
    });
    const branchB = createAiBranchNode({
      id: "n-b",
      workspaceId: "ws-1",
      title: "方案B",
      prompt: "评估 Yjs CRDT",
      content: "适合多人富文本协同，但服务端状态更重。",
      createdAt: 200, // Equal createdAt tests deterministic id ASC tie-breaking (n-a before n-b)
    });
    const mergeNode = createAiBranchNode({
      id: "n-merge",
      workspaceId: "ws-1",
      parentId: "n-a",
      prompt: "综合对比这两个方案并给出推荐。",
      createdAt: 300,
    });

    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "n-root",
        targetNodeId: "n-a",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "n-root",
        targetNodeId: "n-b",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: "ws-1",
        sourceNodeId: "n-a",
        targetNodeId: "n-merge",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e4",
        workspaceId: "ws-1",
        sourceNodeId: "n-b",
        targetNodeId: "n-merge",
        kind: "branch",
      }),
    ];

    // Pass nodes in reverse order to verify deterministic Kahn ordering (createdAt ASC, id ASC).
    const messages = buildPromptMessages(
      { nodes: [mergeNode, branchB, branchA, root], edges },
      "n-merge",
    );

    const joined = messages.map((m) => m.content).join("\n");
    const lcaOccurrences = joined.split(lcaMarker).length - 1;
    expect(lcaOccurrences).toBe(1);

    expect(messages[0]).toEqual({ role: "user", content: "如何做局部优先同步？" });
    expect(messages[1]).toEqual({ role: "assistant", content: `核心取舍是 ${lcaMarker}。` });

    const mergeMessage = messages[2];
    expect(mergeMessage?.role).toBe("user");
    expect(mergeMessage?.content).toContain('<branch index="1" title="方案A">');
    expect(mergeMessage?.content).toContain('<branch index="2" title="方案B">');
    expect(mergeMessage?.content.indexOf("方案A")).toBeLessThan(
      mergeMessage?.content.indexOf("方案B") ?? -1,
    );
    expect(messages[3]).toEqual({ role: "user", content: "综合对比这两个方案并给出推荐。" });
  });

  it("enforces maxDepth = 32 guard on deep ancestor chains", () => {
    const nodes: CanvasNode[] = [];
    const edges: CanvasEdge[] = [];

    // Build 40-node chain: n-0 -> n-1 -> ... -> n-39 (target)
    for (let i = 0; i < 40; i += 1) {
      nodes.push(
        createAiBranchNode({
          id: `n-${String(i).padStart(2, "0")}`,
          workspaceId: "ws-1",
          prompt: `PROMPT_DEPTH_${i}`,
          content: `CONTENT_DEPTH_${i}`,
          createdAt: i * 10,
        }),
      );
      if (i > 0) {
        edges.push(
          createCanvasEdge({
            id: `e-${i}`,
            workspaceId: "ws-1",
            sourceNodeId: `n-${String(i - 1).padStart(2, "0")}`,
            targetNodeId: `n-${String(i).padStart(2, "0")}`,
            kind: "branch",
          }),
        );
      }
    }

    const messages = buildPromptMessages({ nodes, edges }, "n-39");
    const joined = messages.map((m) => m.content).join("\n");

    // Distance 32 from n-39 is n-07 (included); distance 33 is n-06 (excluded).
    expect(joined).toContain("CONTENT_DEPTH_7");
    expect(joined).not.toContain("CONTENT_DEPTH_6");
    expect(joined).not.toContain("CONTENT_DEPTH_0");
    expect(joined).toContain("PROMPT_DEPTH_39");
  });

  it("trims intermediate ancestors to summary before touching root, direct parent, or target prompt/quote", () => {
    const root = createAiBranchNode({
      id: "n-root",
      workspaceId: "ws-1",
      prompt: "根节点主题：构建离线同步引擎",
      content: "ROOT_ESSENTIAL_CONTEXT",
      summary: "根摘要",
      createdAt: 100,
    });
    const intermediate = createAiBranchNode({
      id: "n-mid",
      workspaceId: "ws-1",
      prompt: "中间冗长推理步骤",
      content: `MIDDLE_FULL_START_${"冗长细节".repeat(400)}_MIDDLE_FULL_END`,
      summary: "中间节点精炼摘要",
      createdAt: 200,
    });
    const directParent = createAiBranchNode({
      id: "n-parent",
      workspaceId: "ws-1",
      prompt: "直接父节点提问",
      content: "DIRECT_PARENT_FULL_CONTENT_MUST_SURVIVE",
      summary: "父摘要",
      createdAt: 300,
    });
    const target = createAiBranchNode({
      id: "n-target",
      workspaceId: "ws-1",
      parentId: "n-parent",
      prompt: "TARGET_PROMPT_MUST_SURVIVE",
      sourceSelection: createSourceSelection({
        sourceNodeId: "n-parent",
        quote: "ANCHOR_QUOTE_MUST_SURVIVE",
        startOffset: 0,
        endOffset: 10,
      }),
      createdAt: 400,
    });

    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "n-root",
        targetNodeId: "n-mid",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "n-mid",
        targetNodeId: "n-parent",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e3",
        workspaceId: "ws-1",
        sourceNodeId: "n-parent",
        targetNodeId: "n-target",
        kind: "branch",
      }),
    ];

    const messages = buildPromptMessages(
      { nodes: [root, intermediate, directParent, target], edges },
      "n-target",
      { maxContextChars: 420 },
    );

    const joined = messages.map((m) => m.content).join("\n");
    const totalChars = messages.reduce((sum, msg) => sum + msg.content.length, 0);

    expect(totalChars).toBeLessThanOrEqual(420);
    // Intermediate full content was downgraded to summary
    expect(joined).not.toContain("MIDDLE_FULL_START_");
    expect(joined).toContain("中间节点精炼摘要");
    // Root, direct parent, target prompt, and sourceSelection quote survived untouched
    expect(joined).toContain("ROOT_ESSENTIAL_CONTEXT");
    expect(joined).toContain("DIRECT_PARENT_FULL_CONTENT_MUST_SURVIVE");
    expect(joined).toContain("ANCHOR_QUOTE_MUST_SURVIVE");
    expect(joined).toContain("TARGET_PROMPT_MUST_SURVIVE");
  });

  it("throws RangeError when target node is missing or soft-deleted", () => {
    const deleted = createAiBranchNode({
      id: "n-del",
      workspaceId: "ws-1",
      prompt: "deleted",
      deletedAt: 500,
    });

    expect(() => buildPromptMessages({ nodes: [deleted], edges: [] }, "n-del")).toThrow(RangeError);
    expect(() => buildPromptMessages({ nodes: [], edges: [] }, "missing")).toThrow(RangeError);
  });
});
