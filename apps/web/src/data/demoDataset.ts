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
  MOTION_TOKENS,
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

const TOPIC_CLUSTERS: readonly (readonly [string, readonly string[]])[] = [
  [
    "注意力与 ADHD",
    ["多巴胺", "执行功能", "时间盲", "番茄钟实验", "新奇偏好", "睡眠", "药物机制", "环境设计"],
  ],
  ["Rust 所有权", ["借用检查", "生命周期", "Pin", "Send/Sync", "智能指针"]],
  ["量子计算入门", ["量子比特", "纠缠", "Shor 算法", "量子测量"]],
  ["2027 Q1 规划", ["开源发布", "体能训练", "读书清单", "预算模型", "系统设计", "搬家清单"]],
  ["长文写作结构", ["开头钩子", "论证骨架", "删改节奏", "案例密度"]],
  ["京都慢旅行", ["町屋住宿", "清晨寺院", "手冲咖啡"]],
];

const WEAK_CROSS_TOPIC_PAIRS: readonly (readonly [number, number])[] = [
  [2, 22],
  [5, 27],
  [9, 16],
  [1, 31],
  [13, 24],
  [18, 35],
];

function createSeededRandom(initialSeed = 11): () => number {
  let seed = initialSeed;
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

/**
 * Deterministic one-shot static force layout for Atlas home anchor coordinates.
 * Mirrors Designer prototype §5.3 offline layout calculation so nodes never jitter at rest.
 */
function runOfflineAtlasLayout(workspaces: Workspace[], links: readonly WorkspaceLink[]): void {
  const byId = new Map<string, Workspace>();
  const vx = new Map<string, number>();
  const vy = new Map<string, number>();

  for (const ws of workspaces) {
    byId.set(ws.id, ws);
    vx.set(ws.id, 0);
    vy.set(ws.id, 0);
  }

  for (let iter = 0; iter < 420; iter += 1) {
    const alpha = 1 - iter / 420;
    for (let i = 0; i < workspaces.length; i += 1) {
      const a = workspaces[i];
      if (!a) continue;
      for (let j = i + 1; j < workspaces.length; j += 1) {
        const b = workspaces[j];
        if (!b) continue;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const d2 = dx * dx + dy * dy + 1;
        const dist = Math.sqrt(d2);
        const force = ((a.hub && b.hub ? 9000 : 2600) / d2) * alpha;
        const fx = (dx / dist) * force;
        const fy = (dy / dist) * force;
        vx.set(a.id, (vx.get(a.id) ?? 0) + fx);
        vy.set(a.id, (vy.get(a.id) ?? 0) + fy);
        vx.set(b.id, (vx.get(b.id) ?? 0) - fx);
        vy.set(b.id, (vy.get(b.id) ?? 0) - fy);
      }
    }

    for (const link of links) {
      const a = byId.get(link.sourceWorkspaceId);
      const b = byId.get(link.targetWorkspaceId);
      if (!a || !b) continue;
      const idealLen = link.weak ? 380 : a.hub || b.hub ? 112 : 80;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const dist = Math.hypot(dx, dy) || 1;
      const force = (dist - idealLen) * 0.04 * link.weight * alpha;
      const fx = (dx / dist) * force;
      const fy = (dy / dist) * force;
      vx.set(a.id, (vx.get(a.id) ?? 0) + fx);
      vy.set(a.id, (vy.get(a.id) ?? 0) + fy);
      vx.set(b.id, (vx.get(b.id) ?? 0) - fx);
      vy.set(b.id, (vy.get(b.id) ?? 0) - fy);
    }

    for (const ws of workspaces) {
      const nvx = ((vx.get(ws.id) ?? 0) - ws.x * 0.0015) * 0.6;
      const nvy = ((vy.get(ws.id) ?? 0) - ws.y * 0.0015) * 0.6;
      ws.x += nvx * 0.5;
      ws.y += nvy * 0.5;
      vx.set(ws.id, nvx);
      vy.set(ws.id, nvy);
    }
  }
}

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
  const rnd = createSeededRandom(11);
  const workspaces: Workspace[] = [];
  const workspaceLinks: WorkspaceLink[] = [];

  TOPIC_CLUSTERS.forEach(([hubTitle, children], hubIndex) => {
    const angle = (hubIndex / TOPIC_CLUSTERS.length) * Math.PI * 2 + 0.4;
    const radius = 330;
    const hubId = `ws-hub-${hubIndex}`;
    const hubWs = createWorkspace({
      id: hubId,
      title: hubTitle,
      hub: true,
      cardCount: Math.round(30 + rnd() * 70),
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      lastVisitedDaysAgo: rnd() * 6,
      streaming: false,
      createdAt: DEMO_SEED_TIMESTAMP,
      updatedAt: DEMO_SEED_TIMESTAMP,
    });
    workspaces.push(hubWs);

    let prevChildId: string | null = null;
    children.forEach((childTitle, childIndex) => {
      const childAngle = angle + (childIndex - (children.length - 1) / 2) * 0.55;
      const childId = `ws-${hubIndex}-${childIndex}`;
      const childWs = createWorkspace({
        id: childId,
        title: childTitle,
        hub: false,
        cardCount: Math.round(2 + rnd() * 16),
        x: hubWs.x + Math.cos(childAngle) * 95,
        y: hubWs.y + Math.sin(childAngle) * 95,
        lastVisitedDaysAgo: rnd() * 40,
        streaming: false,
        createdAt: DEMO_SEED_TIMESTAMP,
        updatedAt: DEMO_SEED_TIMESTAMP,
      });
      workspaces.push(childWs);
      workspaceLinks.push(
        createWorkspaceLink({
          id: `link-${hubId}-${childId}`,
          sourceWorkspaceId: hubId,
          targetWorkspaceId: childId,
          weight: 1.0,
          weak: false,
          createdAt: DEMO_SEED_TIMESTAMP,
          updatedAt: DEMO_SEED_TIMESTAMP,
        }),
      );
      if (prevChildId && rnd() < 0.35) {
        workspaceLinks.push(
          createWorkspaceLink({
            id: `link-${prevChildId}-${childId}`,
            sourceWorkspaceId: prevChildId,
            targetWorkspaceId: childId,
            weight: 1.0,
            weak: false,
            createdAt: DEMO_SEED_TIMESTAMP,
            updatedAt: DEMO_SEED_TIMESTAMP,
          }),
        );
      }
      prevChildId = childId;
    });
  });

  WEAK_CROSS_TOPIC_PAIRS.forEach(([idxA, idxB], pairIndex) => {
    const a = workspaces[idxA];
    const b = workspaces[idxB];
    if (a && b) {
      workspaceLinks.push(
        createWorkspaceLink({
          id: `weak-link-${pairIndex}`,
          sourceWorkspaceId: a.id,
          targetWorkspaceId: b.id,
          weight: MOTION_TOKENS.network.weakWeight,
          weak: true,
          createdAt: DEMO_SEED_TIMESTAMP,
          updatedAt: DEMO_SEED_TIMESTAMP,
        }),
      );
    }
  });

  runOfflineAtlasLayout(workspaces, workspaceLinks);

  const workspaceContent: Record<string, { nodes: CanvasNode[]; edges: CanvasEdge[] }> = {};
  for (const ws of workspaces) {
    workspaceContent[ws.id] =
      ws.id === "ws-hub-0" ? buildAdhdWorkspaceContent(ws.id) : buildGenericTopicContent(ws);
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
  if (quote) {
    return `围绕「${quote}」进一步拆解：\n\n1. 本质机制：把抽象概念转成可观察的反馈回路，大脑更容易维持工作记忆。\n2. 反直觉细节：单次强刺激衰减很快，稳定的微进步比一次性大奖励更持久。\n3. 实操检验：把“${prompt.slice(0, 18)}”拆成 10 分钟可验证的小实验，记录前后预期差。`;
  }
  return `关于「${prompt}」的并行思路：\n\n1. 先界定最小边界，把大问题切成 2–3 个可独立验证的子假设。\n2. 对照已知经验与反例，观察哪些变量真正驱动结果变化。\n3. 把不确定的分支继续划词展开，让空间结构替你承担记忆负担。`;
}
