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

  it("[PR11 R2 P1-1/P1-10/P1-11/P2-4] handles Unicode İ case-fold offset drift, end-of-text & tight-budget snippets, primary activeWorkspace ranking, NaN/negative limits, surrogate safety, and Object.hasOwn guards", () => {
    const wsActive = createWorkspace({ id: "ws-active", title: "Active WS", updatedAt: 1000 });
    const wsOther = createWorkspace({ id: "ws-other", title: "Other WS", updatedAt: 9000 });

    // 1. [P1-10] Unicode Turkish İ (\u0130 -> "i\u0307" length change) exact highlight ranges with zero drift/OOB
    const turkishNode = createNoteNode({
      id: "n-turkish",
      workspaceId: "ws-active",
      title: "İSTANBUL Guide",
      content: "Prefix İSTANBUL tail BUL suffix",
      updatedAt: 2000,
    });
    const turkishHits = searchWorkspaceGraph(
      { workspaces: [wsActive], nodes: [turkishNode] },
      "bul",
    );
    expect(turkishHits).toHaveLength(1);
    const tHit = turkishHits[0];
    expect(tHit).toBeDefined();
    if (tHit) {
      expect(tHit.titleRanges.length).toBeGreaterThan(0);
      for (const r of tHit.titleRanges) {
        expect(r.start).toBeGreaterThanOrEqual(0);
        expect(r.end).toBeLessThanOrEqual(tHit.title.length);
        expect(tHit.title.slice(r.start, r.end)).toBe("BUL");
      }
      expect(tHit.snippetRanges.length).toBeGreaterThan(0);
      for (const r of tHit.snippetRanges) {
        expect(r.start).toBeGreaterThanOrEqual(0);
        expect(r.end).toBeLessThanOrEqual(tHit.snippet.length);
        expect(tHit.snippet.slice(r.start, r.end)).toBe("BUL");
      }
    }

    // 2. [P1-11] End-of-text match & tight-budget long match term are NEVER truncated
    const endMatchNode = createNoteNode({
      id: "n-end",
      workspaceId: "ws-active",
      title: "End Match",
      content: `${"a".repeat(80)} ENDNEEDLE`,
      updatedAt: 2100,
    });
    const endHits = searchWorkspaceGraph(
      { workspaces: [wsActive], nodes: [endMatchNode] },
      "endneedle",
      { snippetMaxChars: 30 },
    );
    expect(endHits[0]?.snippet).toContain("ENDNEEDLE");
    expect(endHits[0]?.snippet.endsWith("ENDNEEDLE")).toBe(true);
    expect(endHits[0]?.snippet.length).toBeLessThanOrEqual(30);

    const longTermNode = createNoteNode({
      id: "n-longterm",
      workspaceId: "ws-active",
      title: "Tight Budget",
      content: `${"x".repeat(40)} LONGMATCHTERM123 ${"y".repeat(40)}`,
      updatedAt: 2200,
    });
    const tightHits = searchWorkspaceGraph(
      { workspaces: [wsActive], nodes: [longTermNode] },
      "longmatchterm123",
      { snippetMaxChars: 20 },
    );
    expect(tightHits[0]?.snippet).toContain("LONGMATCHTERM123");
    expect(tightHits[0]?.snippet.length).toBeLessThanOrEqual(20);

    // 3. [P2-4] activeWorkspaceId is the PRIMARY sort key (beats multi-field cross-workspace hit)
    const activeLowScore = createNoteNode({
      id: "n-active-low",
      workspaceId: "ws-active",
      title: "Unrelated Title",
      content: "Contains focus somewhere deep inside body text.",
      updatedAt: 1000,
    });
    const otherHighScore = createAiBranchNode({
      id: "n-other-high",
      workspaceId: "ws-other",
      title: "focus",
      prompt: "focus",
      content: "focus",
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["focus"],
        keyPointsSource: "stream",
      },
      updatedAt: 99_999,
    });
    const ranked = searchWorkspaceGraph(
      { workspaces: [wsActive, wsOther], nodes: [otherHighScore, activeLowScore] },
      "focus",
      { activeWorkspaceId: "ws-active" },
    );
    expect(ranked[0]?.id).toBe("n-active-low");
    expect(ranked[1]?.id).toBe("n-other-high");

    // 4. [P2-4] NaN / negative limit guards & surrogate-pair-safe snippet truncation
    expect(
      searchWorkspaceGraph({ workspaces: [wsActive], nodes: [activeLowScore] }, "focus", {
        limit: -5,
      }),
    ).toEqual([]);
    expect(
      searchWorkspaceGraph({ workspaces: [wsActive], nodes: [activeLowScore] }, "focus", {
        limit: Number.NaN,
      }),
    ).toHaveLength(1);

    const emojiNode = createNoteNode({
      id: "n-emoji",
      workspaceId: "ws-active",
      title: "Emoji Snippet",
      content: `${"🚀".repeat(20)} target ${"🔥".repeat(20)}`,
      updatedAt: 2300,
    });
    const emojiHit = searchWorkspaceGraph(
      { workspaces: [wsActive], nodes: [emojiNode] },
      "target",
      { snippetMaxChars: 21 },
    )[0];
    expect(emojiHit?.snippet).toContain("target");
    if (emojiHit) {
      // No lone surrogates in snippet
      for (let i = 0; i < emojiHit.snippet.length; i += 1) {
        const code = emojiHit.snippet.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = emojiHit.snippet.charCodeAt(i + 1);
          expect(next).toBeGreaterThanOrEqual(0xdc00);
          expect(next).toBeLessThanOrEqual(0xdfff);
          i += 1;
        } else {
          expect(code < 0xdc00 || code > 0xdfff).toBe(true);
        }
      }
    }

    // 5. [P1-1] Defensive Object.hasOwn guard on malformed table column id "toString"
    const malformedTableNode = {
      ...createTableNode({ id: "n-proto-tbl", workspaceId: "ws-active", title: "Safe" }),
      table: {
        columns: [{ id: "toString", label: "Safe" }],
        rows: [{ id: "r1", cells: {} }],
      },
    };
    const protoHits = searchWorkspaceGraph(
      { workspaces: [wsActive], nodes: [malformedTableNode] },
      "native code",
    );
    expect(protoHits).toHaveLength(0);
  });

  it("[PR11 R2 P1-12] executes 2,000-node broad 2-term queries in a few milliseconds by highlighting only top-limit winners", () => {
    const ws = createWorkspace({ id: "ws-broad", title: "Broad Perf Workspace", updatedAt: 1000 });
    const nodes = Array.from({ length: 2_000 }, (_, i) =>
      createNoteNode({
        id: `broad-node-${i}`,
        workspaceId: "ws-broad",
        title: `Focus Strategy Note ${i}`,
        content: `Brainstorm entry ${i}: dopamine focus planning workflow with repeatable execution notes and context ${"detail ".repeat(15)}.`,
        updatedAt: 1000 + i,
      }),
    );

    const index = createSearchIndex({ workspaces: [ws], nodes });
    // Warm up JIT once
    const warmup = index.search("dopamine focus", { limit: 20 });
    expect(warmup).toHaveLength(20);

    const samples: number[] = [];
    for (let run = 0; run < 15; run += 1) {
      const t0 = performance.now();
      const hits = index.search("dopamine focus", { limit: 20 });
      samples.push(performance.now() - t0);
      expect(hits).toHaveLength(20);
      expect(hits[0]?.snippetRanges.length).toBeGreaterThan(0);
    }
    samples.sort((a, b) => a - b);
    const medianMs = samples[Math.floor(samples.length / 2)] ?? Number.POSITIVE_INFINITY;
    // Locally < 2ms (typically ~0.5-1.2ms); CI-safe threshold still catches any regression to ~59ms!
    expect(medianMs).toBeLessThan(15);
  });

  it("[PR11 R2 P2 follow-up] clamps snippet start <= firstMatch.start in suffix === '' branch so first match is never pushed off left edge", () => {
    const ws = createWorkspace({ id: "ws-clamp", title: "Clamp WS", updatedAt: 1000 });
    // Length = 22, budget = 20, matchLen = 18 -> worstCaseSliceMax = 18, contextBefore = 0,
    // initial start = 2 (firstMatch.start = 2), end = 22 (suffix === ""), sliceMax = 19.
    // candidateStart = 22 - 19 = 3 > firstMatch.start (2), directly exercising the clamping branch!
    const matchText = "ABCDEFGHIJKLMNOPQR";
    const note = createNoteNode({
      id: "n-clamp",
      workspaceId: "ws-clamp",
      title: "Unrelated",
      content: `xx${matchText}yy`,
      updatedAt: 2000,
    });

    const hits = searchWorkspaceGraph({ workspaces: [ws], nodes: [note] }, matchText, {
      snippetMaxChars: 20,
    });
    expect(hits).toHaveLength(1);
    const hit = hits[0];
    expect(hit).toBeDefined();
    if (hit) {
      expect(hit.snippet.length).toBeLessThanOrEqual(20);
      expect(hit.snippet).toContain(matchText);
      expect(hit.snippetRanges.length).toBeGreaterThan(0);
      const firstRange = hit.snippetRanges[0];
      expect(firstRange).toBeDefined();
      if (firstRange) {
        expect(hit.snippet.slice(firstRange.start, firstRange.end)).toBe(matchText);
      }
    }
  });

  it("indexes prompt and aiMeta.keyPoints on unified v0.4 note nodes", () => {
    const ws = createWorkspace({ id: "ws-v04-search", title: "v0.4 笔记搜索", updatedAt: 1000 });
    const aiEnrichedNote = createNoteNode({
      id: "n-v04-ai-note",
      workspaceId: "ws-v04-search",
      title: "注意力启动策略",
      prompt: "如何利用奖赏预测误差克服拖延",
      content: "通过微步骤反馈建立正向循环。",
      aiMeta: {
        providerId: "anthropic",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "10:18",
        keyPoints: ["2分钟极简起步", "多巴胺预期差闭环"],
        keyPointsSource: "stream",
      },
      updatedAt: 2000,
    });
    const manualKpNote = createNoteNode({
      id: "n-v04-manual-kp",
      workspaceId: "ws-v04-search",
      title: "读书笔记",
      content: "普通正文内容",
      aiMeta: {
        providerId: "",
        model: "",
        status: "draft",
        timestampLabel: "",
        keyPoints: ["手写独家关键洞见"],
        keyPointsSource: "manual",
      },
      updatedAt: 2100,
    });

    const index = createSearchIndex({ workspaces: [ws], nodes: [aiEnrichedNote, manualKpNote] });

    const promptHits = index.search("克服拖延");
    expect(promptHits).toHaveLength(1);
    expect(promptHits[0]?.id).toBe("n-v04-ai-note");
    expect(promptHits[0]?.matchedField).toBe("prompt");

    const aiKeyPointHits = index.search("预期差闭环");
    expect(aiKeyPointHits).toHaveLength(1);
    expect(aiKeyPointHits[0]?.id).toBe("n-v04-ai-note");
    expect(aiKeyPointHits[0]?.matchedField).toBe("keyPoints");

    const manualKeyPointHits = index.search("独家关键洞见");
    expect(manualKeyPointHits).toHaveLength(1);
    expect(manualKeyPointHits[0]?.id).toBe("n-v04-manual-kp");
    expect(manualKeyPointHits[0]?.matchedField).toBe("keyPoints");
  });
});
