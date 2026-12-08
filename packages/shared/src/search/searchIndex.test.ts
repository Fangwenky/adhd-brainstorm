import { describe, expect, it } from "vitest";
import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
} from "../schema/domain.js";
import { createSearchIndex, searchWorkspaceGraph } from "./searchIndex.js";

describe("pure in-memory zero-dependency search index", () => {
  it("matches CJK and English case-insensitively across all workspace and node fields with accurate highlight ranges", () => {
    const ws1 = createWorkspace({
      id: "ws-adhd",
      title: "注意力与 ADHD 机制",
      summary: "探索 Dopamine Reward Prediction Error 与任务启动",
      updatedAt: 5000,
    });
    const wsDeleted = createWorkspace({
      id: "ws-deleted",
      title: "已删除画布 ADHD",
      summary: "不应被搜到",
      updatedAt: 9000,
      deletedAt: 9000,
    });

    const aiNode = createAiBranchNode({
      id: "node-ai",
      workspaceId: "ws-adhd",
      title: "新奇刺激原理",
      prompt: "为什么新奇感能激活前额叶？",
      content: "详细分析中提到瞬时多巴胺峰值与预期误差。",
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["核心要点：微任务拆解降低阻力", "避免长时间无反馈"],
        keyPointsSource: "stream",
      },
      updatedAt: 4000,
    });

    const tableNode = createTableNode({
      id: "node-table",
      workspaceId: "ws-adhd",
      title: "学习策略对比",
      table: {
        columns: [
          { id: "c1", label: "策略名称" },
          { id: "c2", label: "适用瓶颈" },
        ],
        rows: [
          { id: "r1", cells: { c1: "Body Doubling", c2: "启动瘫痪与孤独感" } },
          { id: "r2", cells: { c1: "番茄工作法", c2: "时间盲症" } },
        ],
        caption: "ADHD 实战对照表",
      },
      updatedAt: 4500,
    });

    const timelineNode = createTimelineTaskNode({
      id: "node-tl",
      workspaceId: "ws-adhd",
      title: "本周执行清单",
      timeline: {
        items: [
          createTimelineTaskItem({ id: "t1", title: "阅读 Barkley 论文", status: "doing" }),
          createTimelineTaskItem({ id: "t2", title: "整理睡眠日志", status: "todo" }),
        ],
      },
      updatedAt: 4200,
    });

    const deletedNode = createNoteNode({
      id: "node-deleted",
      workspaceId: "ws-adhd",
      title: "已删节点 Body Doubling",
      content: "不应出现",
      deletedAt: 8000,
      updatedAt: 8000,
    });

    const orphanInDeletedWs = createNoteNode({
      id: "node-in-deleted-ws",
      workspaceId: "ws-deleted",
      title: "归属已删画布 Body Doubling",
      content: "不应出现",
      updatedAt: 8500,
    });

    const index = createSearchIndex({
      workspaces: [ws1, wsDeleted],
      nodes: [aiNode, tableNode, timelineNode, deletedNode, orphanInDeletedWs],
    });

    // Deleted workspace, deleted node, and node inside deleted workspace are excluded.
    expect(index.size).toBe(4);

    // 1. Workspace summary English case-insensitive match
    const summaryHits = index.search("dopamine reward");
    expect(summaryHits).toHaveLength(1);
    expect(summaryHits[0]).toMatchObject({
      id: "ws-adhd",
      entity: "workspace",
      kind: "workspace",
      matchedField: "summary",
    });
    expect(summaryHits[0]?.snippetRanges.length).toBeGreaterThan(0);
    for (const range of summaryHits[0]?.snippetRanges ?? []) {
      const piece = summaryHits[0]?.snippet.slice(range.start, range.end).toLowerCase();
      expect(["dopamine reward", "dopamine", "reward"]).toContain(piece);
    }

    // 2. AI node keyPoints CJK substring match
    const kpHits = index.search("微任务拆解");
    expect(kpHits).toHaveLength(1);
    expect(kpHits[0]?.id).toBe("node-ai");
    expect(kpHits[0]?.matchedField).toBe("keyPoints");
    const kpRange = kpHits[0]?.snippetRanges[0];
    expect(kpRange).toBeDefined();
    if (kpRange) {
      expect(kpHits[0]?.snippet.slice(kpRange.start, kpRange.end)).toBe("微任务拆解");
    }

    // 3. Table cell English case-insensitive match + deleted nodes excluded
    const tableHits = index.search("body doubling");
    expect(tableHits).toHaveLength(1);
    expect(tableHits[0]?.id).toBe("node-table");
    expect(tableHits[0]?.matchedField).toBe("table");
    const tableRange = tableHits[0]?.snippetRanges[0];
    expect(tableRange).toBeDefined();
    if (tableRange) {
      expect(tableHits[0]?.snippet.slice(tableRange.start, tableRange.end).toLowerCase()).toBe(
        "body doubling",
      );
    }

    // 4. Table column header match
    const colHits = index.search("适用瓶颈");
    expect(colHits).toHaveLength(1);
    expect(colHits[0]?.id).toBe("node-table");

    // 5. Timeline task item title match
    const tlHits = index.search("barkley");
    expect(tlHits).toHaveLength(1);
    expect(tlHits[0]?.id).toBe("node-tl");
    expect(tlHits[0]?.matchedField).toBe("timeline");
  });

  it("ranks active workspace hits first and filters cleanly by workspaceId and kinds", () => {
    const wsA = createWorkspace({ id: "ws-a", title: "画布 A", updatedAt: 1000 });
    const wsB = createWorkspace({ id: "ws-b", title: "画布 B", updatedAt: 2000 });
    const noteA = createNoteNode({
      id: "n-a",
      workspaceId: "ws-a",
      title: "专注策略",
      content: "番茄钟",
      updatedAt: 1000,
    });
    const noteB = createNoteNode({
      id: "n-b",
      workspaceId: "ws-b",
      title: "专注策略",
      content: "番茄钟",
      updatedAt: 9000,
    });

    const prioritized = searchWorkspaceGraph(
      { workspaces: [wsA, wsB], nodes: [noteA, noteB] },
      "专注策略",
      { activeWorkspaceId: "ws-a" },
    );
    expect(prioritized[0]?.id).toBe("n-a");
    expect(prioritized[1]?.id).toBe("n-b");

    const scoped = searchWorkspaceGraph(
      { workspaces: [wsA, wsB], nodes: [noteA, noteB] },
      "专注策略",
      { workspaceId: "ws-b", kinds: ["note"] },
    );
    expect(scoped.map((h) => h.id)).toEqual(["n-b"]);
  });

  it("indexes and queries 1,000 nodes snappily in-memory", () => {
    const ws = createWorkspace({ id: "ws-perf", title: "Performance Test", updatedAt: 1000 });
    const nodes = Array.from({ length: 1_000 }, (_, i) =>
      createNoteNode({
        id: `perf-node-${i}`,
        workspaceId: "ws-perf",
        title: `Topic Card ${i}`,
        content:
          i === 777
            ? "Unique needle 量子纠缠与空间思维画布检索性能验证。"
            : `Regular brainstorm paragraph number ${i} with notes about planning and ideas.`,
        updatedAt: 1000 + i,
      }),
    );

    const start = performance.now();
    const index = createSearchIndex({ workspaces: [ws], nodes });
    const hits = index.search("量子纠缠");
    const elapsedMs = performance.now() - start;

    expect(hits).toHaveLength(1);
    expect(hits[0]?.id).toBe("perf-node-777");
    expect(elapsedMs).toBeLessThan(250);
  });
});
