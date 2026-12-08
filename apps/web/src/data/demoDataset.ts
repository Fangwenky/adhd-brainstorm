import {
  type CanvasEdge,
  type CanvasNode,
  createAiBranchNode,
  createCanvasEdge,
  createNoteNode,
  createSourceSelection,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
  createWorkspaceLink,
  type Workspace,
  type WorkspaceLink,
} from "@adhd-brainstorm/shared";

export const DEMO_SEED_TIMESTAMP = 1_700_000_000_000;

export interface DemoWorkspaceBundle {
  readonly workspace: Workspace;
  readonly nodes: CanvasNode[];
  readonly edges: CanvasEdge[];
}

export interface DemoDataset {
  readonly workspaces: Workspace[];
  readonly workspaceLinks: WorkspaceLink[];
  readonly workspaceContent: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }>;
}

interface DemoDocSeed {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
  readonly x: number;
  readonly y: number;
  readonly lastVisitedDaysAgo: number;
  readonly blank?: boolean;
}

/**
 * v0.1.1 Plan B Home Atlas: 6 quiet, independent floating document-card workspaces
 * (exact coordinates from Designer spec §2.2, zero satellite dots).
 */
const DEMO_DOCUMENT_SEEDS: readonly DemoDocSeed[] = [
  { id: "ws-hub-0", title: "注意力与 ADHD", x: -430, y: -150, lastVisitedDaysAgo: 0 },
  { id: "ws-hub-1", title: "Rust 所有权", x: -330, y: 110, lastVisitedDaysAgo: 21 },
  {
    id: "ws-hub-2",
    title: "量子计算入门",
    summary: "从量子比特到 Shor 算法，只求能讲给别人听。",
    x: 60,
    y: 170,
    lastVisitedDaysAgo: 42,
  },
  {
    id: "ws-hub-3",
    title: "2027 Q1 规划",
    summary: "开源发布、健身和读书三条线并行，每周复盘一次。",
    x: 40,
    y: -250,
    lastVisitedDaysAgo: 2,
  },
  { id: "ws-hub-4", title: "长文写作结构", x: 300, y: -40, lastVisitedDaysAgo: 5 },
  { id: "ws-hub-5", title: "京都慢旅行", x: -120, y: -30, lastVisitedDaysAgo: 0, blank: true },
];

export const DEMO_WORKSPACE_AGE_DAYS: Readonly<Record<string, number>> = Object.fromEntries(
  DEMO_DOCUMENT_SEEDS.map((seed) => [seed.id, seed.lastVisitedDaysAgo]),
);

const DEMO_WORKSPACE_LINK_PAIRS: readonly (readonly [string, string])[] = [
  ["ws-hub-0", "ws-hub-3"],
  ["ws-hub-3", "ws-hub-4"],
];

function buildAdhdWorkspaceContent(workspaceId: string): {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
} {
  const nodeA = createAiBranchNode({
    id: "A",
    workspaceId,
    x: 0,
    y: 0,
    width: 420,
    prompt: "为什么 ADHD 大脑更容易被新奇刺激吸引？",
    isRoot: true,
    content:
      "新奇刺激会触发更强的多巴胺奖赏预测误差：当结果好于预期，中脑多巴胺神经元会短暂爆发放电，把注意力“拉”向这个刺激。\n\nADHD 个体的基线多巴胺信号较弱，因此日常、可预测的任务很难产生足够的误差信号；新奇事物则天然带来“惊喜”，更容易越过启动阈值。",
    summary: "新奇刺激产生更强的奖赏预测误差",
    aiMeta: {
      model: "claude-sonnet",
      status: "completed",
      timestampLabel: "14:02",
    },
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const nodeB = createAiBranchNode({
    id: "B",
    workspaceId,
    parentId: "A",
    x: 520,
    y: -110,
    width: 400,
    prompt: "奖赏预测误差具体是怎么计算的？",
    content:
      "可以用时序差分（TD）学习来描述：误差 δ = 实际奖赏 + 对下一刻的预期 − 当前预期。δ 为正时多巴胺爆发，为负时放电被抑制。大脑用这个信号持续修正“什么值得关注”的地图。",
    summary: "TD 误差 δ = r + γV(s′) − V(s)",
    sourceSelection: createSourceSelection({
      sourceNodeId: "A",
      quote: "多巴胺奖赏预测误差",
      startOffset: 10,
      endOffset: 19,
      anchorIndex: 1,
    }),
    aiMeta: {
      model: "deepseek-v3",
      status: "completed",
      timestampLabel: "14:05",
    },
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const nodeC = createAiBranchNode({
    id: "C",
    workspaceId,
    parentId: "A",
    x: 520,
    y: 230,
    width: 400,
    prompt: "有哪些利用这一机制的学习策略？",
    content:
      "1. 把任务切成能快速看到结果的小块，让“好于预期”频繁出现。\n2. 主动给熟悉材料制造新角度：换媒介、换提问方式、限时挑战。\n3. 在开始前写下预期，结束后对照，让误差信号显性化。",
    summary: "小块化、换角度、写下预期再对照",
    aiMeta: {
      model: "codex",
      status: "completed",
      timestampLabel: "14:06",
    },
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const nodeF = createAiBranchNode({
    id: "F",
    workspaceId,
    parentId: "C",
    x: 1010,
    y: 260,
    width: 360,
    prompt: "“写下预期再对照”有研究支持吗？",
    content:
      "有。预测-反馈练习（prediction-then-feedback）在记忆与元认知研究中反复被证明能提高保持率，因为它把被动阅读变成了带误差信号的检索。",
    summary: "预测-反馈练习可提高保持率",
    aiMeta: {
      model: "gemini-2.5",
      status: "completed",
      timestampLabel: "14:09",
    },
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const nodeD = createNoteNode({
    id: "D",
    workspaceId,
    x: -40,
    y: 420,
    width: 340,
    title: "我的观察",
    content:
      "下午 3 点后读论文几乎读不进去，但换成画图解释给自己听就能继续。也许“换媒介”本身就是新奇来源？",
    summary: "换媒介能延长专注",
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const nodeE = createTimelineTaskNode({
    id: "E",
    workspaceId,
    x: 0,
    y: 650,
    width: 480,
    title: "本周 · 注意力专题",
    timeline: {
      lane: "本周 · 注意力专题",
      nowRatio: 0.43,
      items: [
        createTimelineTaskItem({
          id: "task-1",
          title: "读 Schultz 1997",
          status: "done",
          startRatio: 0,
          endRatio: 0.28,
        }),
        createTimelineTaskItem({
          id: "task-2",
          title: "整理 TD 学习笔记",
          status: "doing",
          startRatio: 0.22,
          endRatio: 0.62,
        }),
        createTimelineTaskItem({
          id: "task-3",
          title: "设计番茄钟对照实验",
          status: "todo",
          startRatio: 0.55,
          endRatio: 0.95,
        }),
      ],
    },
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const edges: CanvasEdge[] = [
    createCanvasEdge({
      id: "edge-a-b",
      workspaceId,
      sourceNodeId: "A",
      targetNodeId: "B",
      kind: "branch",
      createdAt: DEMO_SEED_TIMESTAMP,
      updatedAt: DEMO_SEED_TIMESTAMP,
    }),
    createCanvasEdge({
      id: "edge-a-c",
      workspaceId,
      sourceNodeId: "A",
      targetNodeId: "C",
      kind: "branch",
      createdAt: DEMO_SEED_TIMESTAMP,
      updatedAt: DEMO_SEED_TIMESTAMP,
    }),
    createCanvasEdge({
      id: "edge-c-f",
      workspaceId,
      sourceNodeId: "C",
      targetNodeId: "F",
      kind: "branch",
      createdAt: DEMO_SEED_TIMESTAMP,
      updatedAt: DEMO_SEED_TIMESTAMP,
    }),
    createCanvasEdge({
      id: "edge-d-a",
      workspaceId,
      sourceNodeId: "D",
      targetNodeId: "A",
      kind: "cross_link",
      label: "个人观察",
      createdAt: DEMO_SEED_TIMESTAMP,
      updatedAt: DEMO_SEED_TIMESTAMP,
    }),
  ];

  return {
    nodes: [nodeA, nodeB, nodeC, nodeF, nodeD, nodeE],
    edges,
  };
}

function buildGenericTopicContent(workspace: Workspace): {
  nodes: CanvasNode[];
  edges: CanvasEdge[];
} {
  const rootId = `${workspace.id}-root`;
  const branchId = `${workspace.id}-b1`;
  const noteId = `${workspace.id}-n1`;
  const tlId = `${workspace.id}-tl1`;
  const anchorPhrase = "核心结构与关键约束";

  const root = createAiBranchNode({
    id: rootId,
    workspaceId: workspace.id,
    x: 0,
    y: 0,
    width: 420,
    prompt: `如何系统梳理「${workspace.title}」的思考脉络？`,
    content: `可以先从${anchorPhrase}入手：拆出 2–3 条相互独立的探索方向，并行比较，避免在单一线性对话里迷失主线。\n\n把直觉记录到左侧自由笔记，再把本周可执行动作沉淀到时间线卡片。`,
    summary: `围绕「${workspace.title}」建立并行探索分支`,
    aiMeta: {
      model: "claude-sonnet",
      status: "completed",
      timestampLabel: "10:18",
    },
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const child = createAiBranchNode({
    id: branchId,
    workspaceId: workspace.id,
    parentId: rootId,
    x: 510,
    y: -30,
    width: 390,
    prompt: `围绕「${anchorPhrase}」最容易踩哪些坑？`,
    content: "最常见的误区是一开始追求面面俱到。建议先列出最小可验证问题，再通过划词分叉逐个击破。",
    summary: "先定最小问题，再按概念分叉深入",
    sourceSelection: createSourceSelection({
      sourceNodeId: rootId,
      quote: anchorPhrase,
      startOffset: 4,
      endOffset: 4 + anchorPhrase.length,
      anchorIndex: 1,
    }),
    aiMeta: {
      model: "gemini-2.5",
      status: "completed",
      timestampLabel: "10:21",
    },
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const note = createNoteNode({
    id: noteId,
    workspaceId: workspace.id,
    x: -20,
    y: 360,
    width: 340,
    title: `${workspace.title} · 灵感速记`,
    content: "把还没想清楚的直觉先丢在这里，等分支收敛后再决定是否合并。",
    summary: "暂存未成型直觉",
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  const tl = createTimelineTaskNode({
    id: tlId,
    workspaceId: workspace.id,
    x: 420,
    y: 360,
    width: 460,
    title: `${workspace.title} · 轻量排期`,
    timeline: {
      lane: `${workspace.title} · 轻量排期`,
      nowRatio: 0.35,
      items: [
        createTimelineTaskItem({
          id: `${workspace.id}-t1`,
          title: "收集关键参考资料",
          status: "done",
          startRatio: 0.05,
          endRatio: 0.3,
        }),
        createTimelineTaskItem({
          id: `${workspace.id}-t2`,
          title: "并行追问 2 个核心分支",
          status: "doing",
          startRatio: 0.25,
          endRatio: 0.65,
        }),
        createTimelineTaskItem({
          id: `${workspace.id}-t3`,
          title: "输出一页结构化结论",
          status: "todo",
          startRatio: 0.6,
          endRatio: 0.92,
        }),
      ],
    },
    createdAt: DEMO_SEED_TIMESTAMP,
    updatedAt: DEMO_SEED_TIMESTAMP,
  });

  return {
    nodes: [root, child, note, tl],
    edges: [
      createCanvasEdge({
        id: `${workspace.id}-e1`,
        workspaceId: workspace.id,
        sourceNodeId: rootId,
        targetNodeId: branchId,
        kind: "branch",
        createdAt: DEMO_SEED_TIMESTAMP,
        updatedAt: DEMO_SEED_TIMESTAMP,
      }),
      createCanvasEdge({
        id: `${workspace.id}-e2`,
        workspaceId: workspace.id,
        sourceNodeId: noteId,
        targetNodeId: rootId,
        kind: "cross_link",
        createdAt: DEMO_SEED_TIMESTAMP,
        updatedAt: DEMO_SEED_TIMESTAMP,
      }),
    ],
  };
}

export function createDemoDataset(): DemoDataset {
  const workspaces: Workspace[] = [];
  const workspaceLinks: WorkspaceLink[] = [];
  const workspaceContent: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }> = {};

  for (const seed of DEMO_DOCUMENT_SEEDS) {
    const ws = createWorkspace({
      id: seed.id,
      title: seed.title,
      summary: seed.summary ?? "",
      hub: true,
      cardCount: 0,
      x: seed.x,
      y: seed.y,
      lastVisitedDaysAgo: seed.lastVisitedDaysAgo,
      streaming: false,
      createdAt: DEMO_SEED_TIMESTAMP,
      updatedAt: DEMO_SEED_TIMESTAMP,
    });
    const content = seed.blank
      ? { nodes: [] as CanvasNode[], edges: [] as CanvasEdge[] }
      : seed.id === "ws-hub-0"
        ? buildAdhdWorkspaceContent(seed.id)
        : buildGenericTopicContent(ws);

    ws.cardCount = content.nodes.length;
    workspaces.push(ws);
    workspaceContent[ws.id] = content;
  }

  for (const [sourceId, targetId] of DEMO_WORKSPACE_LINK_PAIRS) {
    workspaceLinks.push(
      createWorkspaceLink({
        id: `link-${sourceId}-${targetId}`,
        sourceWorkspaceId: sourceId,
        targetWorkspaceId: targetId,
        weight: 1.0,
        weak: false,
        createdAt: DEMO_SEED_TIMESTAMP,
        updatedAt: DEMO_SEED_TIMESTAMP,
      }),
    );
  }

  return {
    workspaces,
    workspaceLinks,
    workspaceContent,
  };
}

const MOCK_MODELS = ["claude-sonnet", "deepseek-v3", "gemini-2.5", "codex"] as const;

export function pickMockModel(seedIndex: number): string {
  return MOCK_MODELS[Math.abs(seedIndex) % MOCK_MODELS.length] ?? "claude-sonnet";
}

export function buildMockAiAnswer(prompt: string, quote?: string): string {
  const safePrompt = prompt.replace(/[\r\n`"]/g, " ").trim();
  const shortPrompt = safePrompt.slice(0, 18) || "当前问题";
  if (quote) {
    const safeQuote = quote.replace(/[\r\n`"]/g, " ").trim();
    return [
      "<!--POINTS-->",
      `- 围绕「${safeQuote}」的并行思路：把抽象概念转成可观察的反馈回路`,
      "- 稳定微进步比单次强刺激更持久，可避免注意力快速衰减",
      `- 把“${shortPrompt}”拆成 10 分钟可验证的小实验记录预期差`,
      "<!--DETAIL-->",
      `### 围绕「${safeQuote}」深入拆解`,
      "",
      "1. **本质机制**：把抽象概念转成可观察的反馈回路，大脑更容易维持工作记忆。",
      "2. **反直觉细节**：单次强刺激衰减很快，稳定的微进步比一次性大奖励更持久。",
      `3. **实操检验**：把“${shortPrompt}”拆成 10 分钟可验证的小实验，记录前后预期差。`,
      "",
      "| 阶段 | 动作 | 观察信号 |",
      "| --- | --- | --- |",
      "| 启动 | 缩小第一步到 2 分钟 | 阻力明显下降 |",
      "| 验证 | 对照预期与实际结果 | 误差信号清晰可见 |",
      "",
      "```ts",
      `const experiment = { focus: "${safeQuote.slice(0, 16)}", minutes: 10 };`,
      "```",
    ].join("\n");
  }
  return [
    "<!--POINTS-->",
    `- 关于「${shortPrompt}」的并行思路：拆成 2–3 个可独立验证的子假设`,
    "- 对照已知经验与反例，定位真正驱动结果变化的核心变量",
    "- 把不确定分支继续划词展开，用空间结构承担工作记忆负担",
    "<!--DETAIL-->",
    `### 关于「${safePrompt}」的并行思路`,
    "",
    "1. **界定最小边界**：把大问题切成 2–3 个可独立验证的子假设。",
    "2. **对照反例验证**：观察哪些变量真正驱动结果变化，避免陷入线性叙述。",
    "3. **空间结构外化**：把不确定的分支继续划词展开，让画布替你承担记忆负担。",
    "",
    "| 维度 | 推荐做法 | 验证信号 |",
    "| --- | --- | --- |",
    "| 问题切分 | 10 分钟可验证最小步骤 | 很快出现反馈差 |",
    "| 并行探索 | 同层分叉 2–3 条对照分支 | 结论差异一目了然 |",
    "",
    "```ts",
    `const plan = { topic: "${shortPrompt}", parallelBranches: 2 };`,
    "```",
  ].join("\n");
}

/**
 * Generates a realistic GFM pipe table for zero-config Demo mode AI table streaming.
 */
export function buildMockTableMarkdown(prompt: string): string {
  const safeTopic =
    prompt
      .replace(/[\r\n|`"]/g, " ")
      .trim()
      .slice(0, 18) || "主题对比";
  return [
    "| 策略 | 核心机制 | 适用场景 |",
    "| --- | --- | --- |",
    `| 小块化（${safeTopic}） | 缩短反馈回路，频繁触发正误差 | 任务启动阻力高 |`,
    "| 换媒介表达 | 切换输入输出通道制造新奇 | 中途注意力衰减 |",
    "| 写下预期对照 | 把隐性猜测转为显性校验 | 深度复习与复盘 |",
    "| 限时微挑战 | 适度抬升唤醒度与时间感知 | 枯燥例行工作 |",
  ].join("\n");
}
