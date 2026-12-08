import { describe, expect, it } from "vitest";
import {
  type CanvasEdge,
  type CanvasNode,
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createTableNode,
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

  it("strictly respects maxContextChars under tight Stage 5 budgets for single-parent and multi-parent merge graphs", () => {
    const parentA = createAiBranchNode({
      id: "n-a",
      workspaceId: "ws-1",
      title: "并行分支方案 Alpha",
      prompt: `分支A提问：${"细节A".repeat(120)}`,
      content: `分支A结论：${"正文A".repeat(200)}`,
      createdAt: 100,
    });
    const parentB = createAiBranchNode({
      id: "n-b",
      workspaceId: "ws-1",
      title: "并行分支方案 Beta",
      prompt: `分支B提问：${"细节B".repeat(120)}`,
      content: `分支B结论：${"正文B".repeat(200)}`,
      createdAt: 200,
    });
    const singleTarget = createAiBranchNode({
      id: "n-single-target",
      workspaceId: "ws-1",
      parentId: "n-a",
      prompt: "单父紧预算提问",
      createdAt: 300,
    });
    const mergeTarget = createAiBranchNode({
      id: "n-merge-target",
      workspaceId: "ws-1",
      parentId: "n-a",
      prompt: "多父汇聚紧预算提问",
      createdAt: 400,
    });

    const singleEdges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e-single",
        workspaceId: "ws-1",
        sourceNodeId: "n-a",
        targetNodeId: "n-single-target",
        kind: "branch",
      }),
    ];
    const mergeEdges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e-ma",
        workspaceId: "ws-1",
        sourceNodeId: "n-a",
        targetNodeId: "n-merge-target",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e-mb",
        workspaceId: "ws-1",
        sourceNodeId: "n-b",
        targetNodeId: "n-merge-target",
        kind: "branch",
      }),
    ];

    for (const tightBudget of [60, 120, 180, 260, 400]) {
      const singleMessages = buildPromptMessages(
        { nodes: [parentA, singleTarget], edges: singleEdges },
        "n-single-target",
        { maxContextChars: tightBudget },
      );
      const singleTotal = singleMessages.reduce((sum, msg) => sum + msg.content.length, 0);
      expect(singleTotal, `single-parent budget ${tightBudget}`).toBeLessThanOrEqual(tightBudget);
      expect(singleMessages[singleMessages.length - 1]?.content).toBe("单父紧预算提问");

      const mergeMessages = buildPromptMessages(
        { nodes: [parentA, parentB, mergeTarget], edges: mergeEdges },
        "n-merge-target",
        { maxContextChars: tightBudget },
      );
      const mergeTotal = mergeMessages.reduce((sum, msg) => sum + msg.content.length, 0);
      expect(mergeTotal, `multi-parent merge budget ${tightBudget}`).toBeLessThanOrEqual(
        tightBudget,
      );
      expect(mergeMessages[mergeMessages.length - 1]?.content).toBe("多父汇聚紧预算提问");
    }
  });

  it("recovers deterministically from dirty persisted cycles without dropping direct parents", () => {
    const nodeA = createAiBranchNode({
      id: "n-cycle-a",
      workspaceId: "ws-1",
      prompt: "Cycle A Prompt",
      content: "CYCLE_A_CONTENT",
      createdAt: 100,
    });
    const nodeB = createAiBranchNode({
      id: "n-cycle-b",
      workspaceId: "ws-1",
      prompt: "Cycle B Prompt",
      content: "CYCLE_B_DIRECT_PARENT_CONTENT",
      createdAt: 200,
    });
    const target = createAiBranchNode({
      id: "n-cycle-target",
      workspaceId: "ws-1",
      parentId: "n-cycle-b",
      prompt: "Target after dirty cycle",
      createdAt: 300,
    });

    // Dirty cycle: A -> B -> A and B -> target
    const dirtyEdges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e-ab",
        workspaceId: "ws-1",
        sourceNodeId: "n-cycle-a",
        targetNodeId: "n-cycle-b",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e-ba",
        workspaceId: "ws-1",
        sourceNodeId: "n-cycle-b",
        targetNodeId: "n-cycle-a",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e-bt",
        workspaceId: "ws-1",
        sourceNodeId: "n-cycle-b",
        targetNodeId: "n-cycle-target",
        kind: "branch",
      }),
    ];

    const messages = buildPromptMessages(
      { nodes: [target, nodeB, nodeA], edges: dirtyEdges },
      "n-cycle-target",
    );
    const joined = messages.map((m) => m.content).join("\n");
    expect(joined).toContain("CYCLE_A_CONTENT");
    expect(joined).toContain("CYCLE_B_DIRECT_PARENT_CONTENT");
    expect(joined.indexOf("CYCLE_A_CONTENT")).toBeLessThan(
      joined.indexOf("CYCLE_B_DIRECT_PARENT_CONTENT"),
    );
    expect(messages[messages.length - 1]?.content).toBe("Target after dirty cycle");
  });

  it("never inflates ancestor length when downgrading to [摘要] summary mode", () => {
    const root = createAiBranchNode({
      id: "n-root",
      workspaceId: "ws-1",
      prompt: "Root",
      content: "ROOT_BODY",
      createdAt: 100,
    });
    // Intermediate node has short content (12 chars) and summary (10 chars) where `[摘要] ` + summary would be 15 > 12
    const shortMid = createAiBranchNode({
      id: "n-mid-short",
      workspaceId: "ws-1",
      prompt: "Mid",
      content: "123456789012",
      summary: "1234567890",
      createdAt: 200,
    });
    const parent = createAiBranchNode({
      id: "n-parent",
      workspaceId: "ws-1",
      prompt: "Parent",
      content: "P".repeat(200),
      createdAt: 300,
    });
    const target = createAiBranchNode({
      id: "n-target",
      workspaceId: "ws-1",
      parentId: "n-parent",
      prompt: "Target",
      createdAt: 400,
    });

    const edges: CanvasEdge[] = [
      createCanvasEdge({
        id: "e1",
        workspaceId: "ws-1",
        sourceNodeId: "n-root",
        targetNodeId: "n-mid-short",
        kind: "branch",
      }),
      createCanvasEdge({
        id: "e2",
        workspaceId: "ws-1",
        sourceNodeId: "n-mid-short",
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

    const fullMessages = buildPromptMessages(
      { nodes: [root, shortMid, parent, target], edges },
      "n-target",
      { maxContextChars: 10_000 },
    );
    const fullChars = fullMessages.reduce((sum, m) => sum + m.content.length, 0);

    // Budget 1 char below fullChars forces Stage 1 summary downgrade on shortMid
    const trimmedMessages = buildPromptMessages(
      { nodes: [root, shortMid, parent, target], edges },
      "n-target",
      { maxContextChars: fullChars - 1 },
    );
    const trimmedChars = trimmedMessages.reduce((sum, m) => sum + m.content.length, 0);
    expect(trimmedChars).toBeLessThanOrEqual(fullChars - 1);
    for (const msg of trimmedMessages) {
      if (msg.content.startsWith("[摘要] ")) {
        expect(msg.content.length).toBeLessThanOrEqual(shortMid.content.length);
      }
    }
  });

  it("serializes TableNode ancestors as GFM Markdown tables and strictly obeys maxContextChars", () => {
    const tableParent = createTableNode({
      id: "n-table",
      workspaceId: "ws-1",
      title: "学习策略对比",
      table: {
        columns: [
          { id: "c1", label: "策略" },
          { id: "c2", label: "效果说明" },
        ],
        rows: [
          { id: "r1", cells: { c1: "小块化", c2: "降低启动阻力，每 10 分钟可见正反馈" } },
          { id: "r2", cells: { c1: "换媒介", c2: "纸笔与屏幕交替制造新奇刺激" } },
        ],
      },
      createdAt: 100,
    });
    const followUp = createAiBranchNode({
      id: "n-followup",
      workspaceId: "ws-1",
      parentId: "n-table",
      prompt: "基于上表给出今天下午的执行顺序",
      createdAt: 200,
    });
    const edge = createCanvasEdge({
      id: "e-table-followup",
      workspaceId: "ws-1",
      sourceNodeId: "n-table",
      targetNodeId: "n-followup",
      kind: "branch",
    });

    const fullMessages = buildPromptMessages(
      { nodes: [tableParent, followUp], edges: [edge] },
      "n-followup",
    );
    expect(fullMessages).toHaveLength(2);
    expect(fullMessages[0]?.role).toBe("user");
    expect(fullMessages[0]?.content).toContain("[参考表格: 学习策略对比]");
    expect(fullMessages[0]?.content).toContain("| 策略 | 效果说明 |");
    expect(fullMessages[0]?.content).toContain("| 小块化 | 降低启动阻力，每 10 分钟可见正反馈 |");
    expect(fullMessages[1]?.content).toBe("基于上表给出今天下午的执行顺序");

    // Large TableNode ancestor under tight maxContextChars MUST stay strictly <= maxContextChars
    const hugeTable = createTableNode({
      id: "n-huge-table",
      workspaceId: "ws-1",
      title: "超大数据对照表",
      table: {
        columns: [
          { id: "c1", label: "指标" },
          { id: "c2", label: "详情" },
        ],
        rows: Array.from({ length: 40 }, (_, i) => ({
          id: `r-${i}`,
          cells: { c1: `项 ${i}`, c2: `详细说明内容_${"数据".repeat(20)}_${i}` },
        })),
      },
      createdAt: 100,
    });
    const targetFromHuge = createAiBranchNode({
      id: "n-huge-target",
      workspaceId: "ws-1",
      parentId: "n-huge-table",
      prompt: "提炼前三条结论",
      createdAt: 200,
    });
    const hugeEdge = createCanvasEdge({
      id: "e-huge",
      workspaceId: "ws-1",
      sourceNodeId: "n-huge-table",
      targetNodeId: "n-huge-target",
      kind: "branch",
    });

    for (const budget of [60, 140, 300]) {
      const trimmed = buildPromptMessages(
        { nodes: [hugeTable, targetFromHuge], edges: [hugeEdge] },
        "n-huge-target",
        { maxContextChars: budget },
      );
      const totalChars = trimmed.reduce((sum, msg) => sum + msg.content.length, 0);
      expect(totalChars, `table budget ${budget}`).toBeLessThanOrEqual(budget);
      expect(trimmed[trimmed.length - 1]?.content).toBe("提炼前三条结论");
    }
  });

  it("[PR11 R2 P2-2] sanitizes CRLF/newlines in TableNode title and caption headings", () => {
    const tableWithNewlines = createTableNode({
      id: "n-tbl-nl",
      workspaceId: "ws-1",
      title: "表格标题\r\n注入行",
      table: {
        columns: [{ id: "c1", label: "项" }],
        rows: [{ id: "r1", cells: { c1: "值" } }],
        caption: "表注第一行\r\n表注第二行",
      },
      createdAt: 100,
    });
    const target = createAiBranchNode({
      id: "n-nl-target",
      workspaceId: "ws-1",
      parentId: "n-tbl-nl",
      prompt: "继续",
      createdAt: 200,
    });
    const edge = createCanvasEdge({
      id: "e-nl",
      workspaceId: "ws-1",
      sourceNodeId: "n-tbl-nl",
      targetNodeId: "n-nl-target",
      kind: "branch",
    });

    const messages = buildPromptMessages(
      { nodes: [tableWithNewlines, target], edges: [edge] },
      "n-nl-target",
    );
    const refContent = messages[0]?.content ?? "";
    const lines = refContent.split("\n");
    expect(lines[0]).toBe("[参考表格: 表格标题 注入行]");
    expect(lines[1]).toBe("表注第一行 表注第二行");
    expect(refContent).not.toContain("\r");
  });
});
