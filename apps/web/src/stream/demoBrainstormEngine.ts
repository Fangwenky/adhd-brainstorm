import {
  type AdapterRuntimeContext,
  BRAINSTORM_CHAT_MARKER,
  BRAINSTORM_END_OPS_MARKER,
  BRAINSTORM_OPS_MARKER,
  BRAINSTORM_STEP_INTENT_MARKER,
  BRAINSTORM_STEP_STATUS_CONTINUE_MARKER,
  BRAINSTORM_STEP_STATUS_DONE_MARKER,
  type BrainstormStepStatusSignal,
  type ContextMessage,
  clampUtf16Safe,
  type GraphOp,
  type ModelAdapter,
  type NodeSourceCitation,
  type StreamChunk,
  type StreamRequest,
  type ToolCallRequest,
} from "@adhd-brainstorm/shared";

export const DEMO_BRAINSTORM_PROFILE_ID = "demo-brainstorm";
export const DEMO_BRAINSTORM_MODEL_ID = "demo-brainstorm-v06";

export interface DemoBrainstormEngineOptions {
  /** Number of UTF-16 code units per emitted stream delta chunk (default 28). */
  readonly chunkSize?: number;
  /** Optional delay in ms between emitted stream chunks (default 0 for instant deterministic runs). */
  readonly chunkDelayMs?: number;
  readonly now?: () => number;
}

interface ParsedAliasNode {
  readonly alias: string;
  readonly kind: string;
  readonly isRoot: boolean;
  readonly isReferenced: boolean;
  readonly isLeaf: boolean;
  readonly isHub: boolean;
  readonly hasNote: boolean;
  readonly depth: number | null;
  readonly title: string;
}

interface DemoScriptPlan {
  readonly chatText: string;
  readonly ops: readonly GraphOp[];
  readonly stepStatus?: BrainstormStepStatusSignal;
}

function extractTagContent(text: string, tagName: string): string {
  const re = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tagName}>`, "i");
  const match = re.exec(text);
  return match?.[1]?.trim() ?? "";
}

function extractAliasesFromBracketSection(text: string, linePrefixPattern: RegExp): string[] {
  const lines = text.split(/\r?\n/);
  const targetLine = lines.find((line) => linePrefixPattern.test(line));
  if (!targetLine) {
    return [];
  }
  const openIdx = targetLine.indexOf("[");
  const closeIdx = targetLine.lastIndexOf("]");
  if (openIdx === -1 || closeIdx <= openIdx) {
    return [];
  }
  const inside = targetLine.slice(openIdx + 1, closeIdx);
  if (inside.length === 0) {
    return [];
  }
  const aliases: string[] = [];
  const seen = new Set<string>();
  const aliasRe = /\b(N\d+)\b/g;
  let m = aliasRe.exec(inside);
  while (m !== null) {
    const alias = m[1];
    if (alias && !seen.has(alias)) {
      seen.add(alias);
      aliases.push(alias);
    }
    m = aliasRe.exec(inside);
  }
  return aliases;
}

function stripProtocolMarkers(text: string): string {
  return text
    .replaceAll(BRAINSTORM_CHAT_MARKER, "")
    .replaceAll(BRAINSTORM_OPS_MARKER, "")
    .replaceAll(BRAINSTORM_END_OPS_MARKER, "")
    .replaceAll(BRAINSTORM_STEP_INTENT_MARKER, "")
    .replace(/<!--\s*STEP_STATUS\s*:\s*(?:continue|done)\s*-->/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function pickCleanerTitle(prevTitle: string, nextTitle: string, alias: string): string {
  if (prevTitle === alias && nextTitle !== alias) {
    return nextTitle;
  }
  if (nextTitle === alias && prevTitle !== alias) {
    return prevTitle;
  }
  const prevTruncated = prevTitle.endsWith("…");
  const nextTruncated = nextTitle.endsWith("…");
  if (prevTruncated && !nextTruncated) {
    return nextTitle;
  }
  if (!prevTruncated && nextTruncated) {
    return prevTitle;
  }
  return nextTitle.length > prevTitle.length ? nextTitle : prevTitle;
}

function parseCanvasAliases(canvasState: string): ParsedAliasNode[] {
  const results: ParsedAliasNode[] = [];
  const indexByAlias = new Map<string, number>();
  const lineRe = /^(?:\s*-\s+)?\[(N\d+)(?:\|([^\]]+))?\]\s*(.+)$/gm;
  let match: RegExpExecArray | null = lineRe.exec(canvasState);
  while (match !== null) {
    const alias = match[1] ?? "";
    const metaRaw = match[2] ?? "note";
    const rest = match[3] ?? "";
    if (alias.length > 0) {
      const metaParts = metaRaw.split("|").map((p) => p.trim());
      const kind = metaParts.includes("table")
        ? "table"
        : metaParts.includes("timeline_task")
          ? "timeline_task"
          : "note";
      const isRoot = metaParts.includes("root");
      const isReferenced = metaParts.includes("@ref");
      const isLeaf = metaParts.includes("LEAF");
      const isHub = metaParts.includes("HUB");
      const hasNote = metaParts.some((p) => /^note:[1-9]\d*c$/.test(p));
      const depthPart = metaParts.find((p) => /^d\d+$/.test(p));
      const depth = depthPart ? Number.parseInt(depthPart.slice(1), 10) : null;
      const rawTitle = (rest.split("::")[0] ?? rest).trim();
      const title = stripProtocolMarkers(rawTitle) || alias;
      const existingIdx = indexByAlias.get(alias);
      if (existingIdx === undefined) {
        indexByAlias.set(alias, results.length);
        results.push({ alias, kind, isRoot, isReferenced, isLeaf, isHub, hasNote, depth, title });
      } else {
        const prev = results[existingIdx];
        if (prev) {
          results[existingIdx] = {
            ...prev,
            kind: prev.kind !== "note" ? prev.kind : kind,
            isRoot: prev.isRoot || isRoot,
            isReferenced: prev.isReferenced || isReferenced,
            isLeaf: prev.isLeaf || isLeaf,
            isHub: prev.isHub || isHub,
            hasNote: prev.hasNote || hasNote,
            depth: prev.depth !== null ? prev.depth : depth,
            title: pickCleanerTitle(prev.title, title, alias),
          };
        }
      }
    }
    match = lineRe.exec(canvasState);
  }
  return results;
}

function deriveTopicLabel(userMessage: string): string {
  const cleaned = stripProtocolMarkers(userMessage)
    .replace(/@\S+/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[。！？?!.,，、：:；;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length === 0) {
    return "核心主题拆解";
  }
  return cleaned.length <= 18 ? cleaned : `${clampUtf16Safe(cleaned, 17).trimEnd()}…`;
}

/**
 * Deterministically builds a realistic Brainstorm script (concise Chinese `<= 80` char reply +
 * structured `GraphOp` NDJSON payload) from the real `<canvas_state>` and `<user_message>`
 * prompt messages.
 */
export function buildDemoBrainstormScript(messages: readonly ContextMessage[]): DemoScriptPlan {
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const rawContent = lastUser?.content ?? "";
  const canvasState = extractTagContent(rawContent, "canvas_state");
  const userMessage = extractTagContent(rawContent, "user_message") || rawContent.trim();
  const stepObservation = extractTagContent(rawContent, "step_observation");
  const existingNodes = parseCanvasAliases(canvasState);
  const topic = deriveTopicLabel(userMessage);

  // Turn 1: Empty canvas -> build clean v0.8 4-level pure-title tree
  // (1 inverted root -> 3 pure-title L1 hubs -> 4 L2 nodes -> 2 L3 atomic leaves + 2 labeled cross_links)
  // Zero hub bullet-hoarding, zero labels on parent-child branch edges, concise supplements ONLY on key leaves.
  if (existingNodes.length === 0) {
    const chatText = `已围绕「${topic}」搭好四层导图主干，可点选关键叶子看补充说明或继续拆解。`;
    const ops: GraphOp[] = [
      {
        op: "create_node",
        tempId: "t1",
        kind: "note",
        title: topic,
        content: "",
        keyPoints: [],
        isRoot: true,
      },
      {
        op: "create_node",
        tempId: "t2",
        parentId: "t1",
        kind: "note",
        title: "目标与核心约束",
        content: "",
        keyPoints: [],
      },
      {
        op: "create_node",
        tempId: "t3",
        parentId: "t1",
        kind: "note",
        title: "核心方案与架构",
        content: "",
        keyPoints: [],
      },
      {
        op: "create_node",
        tempId: "t4",
        parentId: "t1",
        kind: "note",
        title: "风险与落地节奏",
        content: "",
        keyPoints: [],
      },
      {
        op: "create_node",
        tempId: "t5",
        parentId: "t2",
        kind: "note",
        title: "关键验收指标",
        content: "将抽象目标收敛为可量化的延迟、正确率与稳定性阈值，明确非目标边界以防范围蔓延。",
        keyPoints: [],
      },
      {
        op: "create_node",
        tempId: "t6",
        parentId: "t3",
        kind: "note",
        title: "模块拆分与边界",
        content: "",
        keyPoints: [],
      },
      {
        op: "create_node",
        tempId: "t7",
        parentId: "t3",
        kind: "note",
        title: "状态与扩展机制",
        content: "保持单一数据源与可回溯变更记录，通过清晰接口预留后续渐进扩展能力。",
        keyPoints: [],
      },
      {
        op: "create_node",
        tempId: "t8",
        parentId: "t4",
        kind: "note",
        title: "里程碑与回滚预案",
        content: "按小步灰度推进验证，提前准备一键降级与原子回退机制以控制上线风险。",
        keyPoints: [],
      },
      {
        op: "create_node",
        tempId: "t9",
        parentId: "t6",
        kind: "note",
        title: "输入输出契约",
        content: "",
        keyPoints: [],
      },
      {
        op: "create_node",
        tempId: "t10",
        parentId: "t6",
        kind: "note",
        title: "高频变更隔离",
        content: "将易变业务规则与稳定底座解耦，确保局部改动不引发全局回归。",
        keyPoints: [],
      },
      {
        op: "connect_nodes",
        sourceId: "t3",
        targetId: "t4",
        kind: "cross_link",
        label: "依赖",
      },
      {
        op: "connect_nodes",
        sourceId: "t5",
        targetId: "t6",
        kind: "cross_link",
        label: "制约",
      },
    ];
    return { chatText, ops };
  }

  // Turn 2+: Context-aware follow-up reading actual N1..Nk aliases from <canvas_state>
  const referenced = existingNodes.find((n) => n.isReferenced);
  const rootNode = existingNodes.find((n) => n.isRoot) ?? existingNodes[0];
  const focusNode =
    referenced ?? (existingNodes.length > 1 ? existingNodes[1] : existingNodes[0]) ?? rootNode;
  const secondaryNode =
    existingNodes.find((n) => n.alias !== focusNode?.alias && n.alias !== rootNode?.alias) ??
    existingNodes.find((n) => n.alias !== focusNode?.alias) ??
    rootNode;

  const focusAlias = focusNode?.alias ?? "N1";
  const rootAlias = rootNode?.alias ?? "N1";
  const secondaryAlias = secondaryNode?.alias ?? rootAlias;

  const lower = userMessage.toLowerCase();
  const wantsOrganize = /整理|重排|布局|对齐|organize|tidy|layout/.test(lower);
  const wantsReparent = /移动|归类|移到|挂到|reparent|move/.test(lower);
  const wantsTable = /表格|对比|比较|清单|table|compare/.test(lower);
  const wantsEnrichLeaves =
    /补精炼说明|补充精炼说明|补全正文|补正文|补充正文|润色|写详细笔记|fill.*content|enrich/i.test(
      lower,
    ) && !/展开|拆解|子节点|expand|subnode/i.test(lower);
  const wantsSingleNodeExpand =
    referenced !== undefined &&
    stepObservation.length === 0 &&
    /展开|拆解|拆成|子节点|细化|expand|break down|subnode/i.test(lower) &&
    !/每个模块|全部模块|所有模块|未细化分支|展开\s*\d{1,2}\s*(?:[-–—~～到至、,，]\s*\d{1,2})|expand all/i.test(
      lower,
    );
  const wantsMultiStepExpand =
    !wantsSingleNodeExpand &&
    (stepObservation.length > 0 ||
      /每个模块|全部模块|所有模块|全面展开|不断展开|逐层拆解|知识图谱|各扩|分别展开|继续展开|未细化分支|展开\s*\d{1,2}(?:\s*[-–—~～到至、,，]\s*\d{1,2})+|拆解成\s*2\s*[-–—~～]\s*4\s*个清晰子节点|拆成|expand all|each module|knowledge graph/i.test(
        lower,
      ));

  // Leaf enrichment mode: concisely enriches empty [LEAF] note nodes without EVER touching [HUB] / root parents
  if (wantsEnrichLeaves) {
    const emptyLeaves = existingNodes.filter(
      (n) => n.kind === "note" && n.isLeaf && !n.hasNote && !n.isHub && !n.isRoot,
    );
    const directiveAliases =
      stepObservation.length > 0
        ? extractAliasesFromBracketSection(stepObservation, /^\s*next_directive:/i)
        : [];
    const directedEmptyLeaves =
      directiveAliases.length > 0
        ? emptyLeaves.filter((n) => directiveAliases.includes(n.alias))
        : [];
    const referencedLeaf =
      referenced &&
      referenced.kind === "note" &&
      referenced.isLeaf &&
      !referenced.isHub &&
      !referenced.isRoot
        ? referenced
        : undefined;
    const targets =
      directedEmptyLeaves.length > 0
        ? directedEmptyLeaves.slice(0, 4)
        : emptyLeaves.length > 0
          ? emptyLeaves.slice(0, 4)
          : referencedLeaf
            ? [referencedLeaf]
            : [];
    if (targets.length === 0) {
      const hasAnyNoteLeaf = existingNodes.some(
        (n) => n.kind === "note" && n.isLeaf && !n.isHub && !n.isRoot,
      );
      return {
        chatText: hasAnyNoteLeaf
          ? "当前所有叶子节点均已有精炼说明，父节点保持纯标题简洁；可继续点选节点拆分子节点。"
          : "当前画布暂无可补充说明的叶子节点，可先拆出子节点后再按需补充说明。",
        ops: [],
        stepStatus: "done",
      };
    }
    const ops: GraphOp[] = targets.map((target) => ({
      op: "update_node",
      nodeId: target.alias,
      mode: "replace",
      content: `围绕「${target.title}」的精炼机制说明：明确输入边界、判定条件与典型反例，便于快速复用。`,
    }));
    return {
      chatText: "已为关键叶子补充精炼说明，父节点保持纯标题简洁。",
      ops,
      stepStatus: "done",
    };
  }

  // Multi-step batch expansion mode: expands directed 2-3 modules into clean atomic subnodes
  // (pure-title hubs, concise optional note only on key leaves, unlabeled branch edges, labeled cross_links).
  if (wantsMultiStepExpand && existingNodes.length >= 2) {
    const nodeByAlias = new Map(existingNodes.map((n) => [n.alias, n]));
    const directiveAliases = extractAliasesFromBracketSection(
      stepObservation,
      /^\s*next_directive:/i,
    );
    const remainingObsAliases = extractAliasesFromBracketSection(
      stepObservation,
      /^\s*remaining_targets:/i,
    );
    const prevCreatedAliases = extractAliasesFromBracketSection(
      stepObservation,
      /^\s*created_nodes:/i,
    );

    const leafModules = existingNodes.filter((n) => !n.isRoot && n.isLeaf);
    const batchAliases =
      directiveAliases.length > 0
        ? directiveAliases.filter((a) => nodeByAlias.has(a))
        : leafModules.length > 0
          ? leafModules.slice(0, 3).map((n) => n.alias)
          : existingNodes
              .filter((n) => !n.isRoot)
              .slice(0, 3)
              .map((n) => n.alias);

    if (batchAliases.length > 0) {
      const ops: GraphOp[] = [];
      const firstChildTempIdByParent: string[] = [];
      const crossLinkLabels = ["依赖", "对比", "约束", "触发"];
      let tempSeq = 0;

      for (const parentAlias of batchAliases) {
        const parent = nodeByAlias.get(parentAlias);
        const rawTitle = parent?.title ?? parentAlias;
        const cleanLabel = rawTitle.replace(/^\d{1,2}\s*[|｜.\-—:：、]\s*/, "").trim() || rawTitle;
        const shortLabel =
          cleanLabel.length <= 12 ? cleanLabel : clampUtf16Safe(cleanLabel, 12).trimEnd();

        tempSeq += 1;
        const t1 = `t_exp_${tempSeq}`;
        firstChildTempIdByParent.push(t1);
        ops.push({
          op: "create_node",
          tempId: t1,
          parentId: parentAlias,
          kind: "note",
          title: `${shortLabel} · 核心机制`,
          keyPoints: [],
          content: `围绕「${cleanLabel}」建立显式输入输出契约与状态边界，确保每步变更可验证、可回溯。`,
        });

        tempSeq += 1;
        const t2 = `t_exp_${tempSeq}`;
        ops.push({
          op: "create_node",
          tempId: t2,
          parentId: parentAlias,
          kind: "note",
          title: `${shortLabel} · 边界与权衡`,
          keyPoints: [],
          content: "",
        });
      }

      // Connect across newly created branch children and optionally link back to earlier step nodes
      for (let i = 0; i < firstChildTempIdByParent.length - 1; i += 1) {
        const src = firstChildTempIdByParent[i];
        const tgt = firstChildTempIdByParent[i + 1];
        if (src && tgt) {
          ops.push({
            op: "connect_nodes",
            sourceId: src,
            targetId: tgt,
            kind: "cross_link",
            label: crossLinkLabels[i % crossLinkLabels.length] ?? "依赖",
          });
        }
      }
      const prevAnchor = prevCreatedAliases.find((a) => nodeByAlias.has(a));
      const firstNew = firstChildTempIdByParent[0];
      if (prevAnchor && firstNew) {
        ops.push({
          op: "connect_nodes",
          sourceId: firstNew,
          targetId: prevAnchor,
          kind: "cross_link",
          label: "反馈",
        });
      }

      const hasMoreRemaining = remainingObsAliases.some((a) => !batchAliases.includes(a));
      return {
        chatText: hasMoreRemaining
          ? "本批分支已拆出原子子节点，继续推进后续模块。"
          : "已完成各模块的子节点拆解与跨分支关联，可继续按需细化。",
        ops,
        stepStatus: hasMoreRemaining ? "continue" : "done",
      };
    }
  }

  // Single-node "展开子节点" action: split @referenced node into 3 clean atomic subnodes (zero hub hoarding!)
  if (wantsSingleNodeExpand) {
    const cleanFocusTitle = focusNode?.title ?? focusAlias;
    const shortFocus =
      cleanFocusTitle.length <= 10
        ? cleanFocusTitle
        : clampUtf16Safe(cleanFocusTitle, 10).trimEnd();
    const ops: GraphOp[] = [
      {
        op: "create_node",
        tempId: "t_sub_1",
        parentId: focusAlias,
        kind: "note",
        title: `${shortFocus} · 核心路径`,
        keyPoints: [],
        content: `梳理「${cleanFocusTitle}」的主执行路径与前置约束，保证核心链路可独立验证。`,
      },
      {
        op: "create_node",
        tempId: "t_sub_2",
        parentId: focusAlias,
        kind: "note",
        title: `${shortFocus} · 异常边界`,
        keyPoints: [],
        content: "",
      },
      {
        op: "create_node",
        tempId: "t_sub_3",
        parentId: focusAlias,
        kind: "note",
        title: `${shortFocus} · 验证指标`,
        keyPoints: [],
        content: "",
      },
    ];
    if (secondaryAlias !== focusAlias) {
      ops.push({
        op: "connect_nodes",
        sourceId: "t_sub_1",
        targetId: secondaryAlias,
        kind: "cross_link",
        label: "依赖",
      });
    }
    return {
      chatText: `已将「${cleanFocusTitle}」直接外化拆解为子节点，父节点保持纯标题简洁。`,
      ops,
    };
  }

  if (wantsOrganize) {
    const ops: GraphOp[] = [
      {
        op: "organize_layout",
        scope: "workspace",
      },
    ];
    if (existingNodes.length === 1) {
      ops.unshift({
        op: "update_node",
        nodeId: focusAlias,
        mode: "append",
        content: "已完成结构化梳理。",
      });
    } else if (secondaryAlias !== focusAlias) {
      ops.unshift({
        op: "connect_nodes",
        sourceId: focusAlias,
        targetId: secondaryAlias,
        kind: "cross_link",
        label: "关联",
      });
    }
    return {
      chatText: "已为你重新整理画布树形层级并保持节点简洁，可随时一键撤回。",
      ops,
    };
  }

  if (wantsReparent && existingNodes.length >= 3) {
    const leafCandidate = existingNodes[existingNodes.length - 1];
    const targetParent = existingNodes[1];
    if (
      leafCandidate &&
      targetParent &&
      leafCandidate.alias !== targetParent.alias &&
      leafCandidate.alias !== rootAlias
    ) {
      const ops: GraphOp[] = [
        {
          op: "reparent_node",
          nodeId: leafCandidate.alias,
          newParentId: targetParent.alias,
        },
      ];
      return {
        chatText: `已将「${leafCandidate.title}」归入「${targetParent.title}」下方并自动避让。`,
        ops,
      };
    }
  }

  if (wantsTable) {
    const ops: GraphOp[] = [
      {
        op: "create_node",
        tempId: "t_sub_tbl",
        parentId: focusAlias,
        kind: "note",
        title: `细化 · ${topic}`,
        keyPoints: [],
        content: `针对「${focusNode?.title ?? focusAlias}」的落地权衡补充，便于对照右侧方案矩阵决策。`,
      },
      {
        op: "create_node",
        tempId: "t_tbl",
        parentId: rootAlias,
        kind: "table",
        title: "方案对比矩阵",
        table: {
          caption: `${rootNode?.title ?? "方案"}关键维度对比`,
          columns: [
            { id: "col-opt", label: "方案", align: "left" },
            { id: "col-pro", label: "核心优势", align: "left" },
            { id: "col-risk", label: "主要权衡", align: "left" },
          ],
          rows: [
            {
              id: "row-1",
              cells: {
                "col-opt": "轻量 MVP",
                "col-pro": "上线快、成本低",
                "col-risk": "后期需渐进扩展",
              },
            },
            {
              id: "row-2",
              cells: {
                "col-opt": "完备架构",
                "col-pro": "扩展性与一致性强",
                "col-risk": "初期研发周期更长",
              },
            },
          ],
        },
      },
      {
        op: "connect_nodes",
        sourceId: "t_sub_tbl",
        targetId: "t_tbl",
        kind: "cross_link",
        label: "对比",
      },
    ];
    return {
      chatText: "已生成方案对比表并与细分节点建立「对比」关联，可继续追问细节。",
      ops,
    };
  }

  // Default contextual Turn 2+: extend focus node directly into clean atomic subnodes + comparison table
  // (NEVER hoards bullets or prose inside the parent hub node!)
  const ops: GraphOp[] = [
    {
      op: "create_node",
      tempId: "t_detail",
      parentId: focusAlias,
      kind: "note",
      title: `细化 · ${topic}`,
      content: `围绕「${focusNode?.title ?? focusAlias}」收敛最小可执行动作与边界条件，便于逐步验证。`,
      keyPoints: [],
    },
    {
      op: "create_node",
      tempId: "t_boundary",
      parentId: focusAlias,
      kind: "note",
      title: `边界 · ${topic}`,
      content: "",
      keyPoints: [],
    },
    {
      op: "create_node",
      tempId: "t_table",
      parentId: rootAlias,
      kind: "table",
      title: "方案权衡对比",
      table: {
        columns: [
          { id: "col-dim", label: "评估维度", align: "left" },
          { id: "col-a", label: "快速验证", align: "left" },
          { id: "col-b", label: "长期演进", align: "left" },
        ],
        rows: [
          {
            id: "row-1",
            cells: {
              "col-dim": "交付速度",
              "col-a": "高（1 周内）",
              "col-b": "中（分期迭代）",
            },
          },
          {
            id: "row-2",
            cells: {
              "col-dim": "维护成本",
              "col-a": "低",
              "col-b": "可控且稳定",
            },
          },
        ],
      },
    },
    {
      op: "connect_nodes",
      sourceId: "t_detail",
      targetId: "t_table",
      kind: "cross_link",
      label: "对比",
    },
  ];

  return {
    chatText: `已沿「${focusNode?.title ?? focusAlias}」拆出细分节点并补充对比表，还需深入吗？`,
    ops,
  };
}

/**
 * Serializes a `DemoScriptPlan` into the exact Plan-A `<!--CHAT-->` + NDJSON `<!--GRAPH_OPS-->`
 * wire format parsed by `createBrainstormStreamParser()`.
 */
export function formatDemoBrainstormProtocol(plan: DemoScriptPlan): string {
  const lines: string[] = [BRAINSTORM_CHAT_MARKER, plan.chatText];
  if (plan.ops.length > 0) {
    lines.push(BRAINSTORM_OPS_MARKER);
    for (const op of plan.ops) {
      lines.push(JSON.stringify(op));
    }
    lines.push(BRAINSTORM_END_OPS_MARKER);
  }
  if (plan.stepStatus === "continue") {
    lines.push(BRAINSTORM_STEP_STATUS_CONTINUE_MARKER);
  } else if (plan.stepStatus === "done") {
    lines.push(BRAINSTORM_STEP_STATUS_DONE_MARKER);
  }
  return lines.join("\n");
}

function waitDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

interface DemoToolCallSpec {
  readonly id: string;
  readonly name: string;
  readonly args: Readonly<Record<string, unknown>>;
}

interface DemoToolRoundPlan {
  readonly chatText?: string;
  readonly toolCalls: readonly DemoToolCallSpec[];
}

function getInitialUserPromptFromMessages(messages: readonly ContextMessage[]): {
  readonly canvasState: string;
  readonly userMessage: string;
  readonly existingNodes: readonly ParsedAliasNode[];
  readonly topic: string;
} {
  const firstUser =
    messages.find((m) => m.role === "user" && m.content.includes("<user_message>")) ??
    [...messages].reverse().find((m) => m.role === "user");
  const rawContent = firstUser?.content ?? "";
  const canvasState = extractTagContent(rawContent, "canvas_state");
  const userMessage = extractTagContent(rawContent, "user_message") || rawContent.trim();
  const existingNodes = parseCanvasAliases(canvasState);
  const topic = deriveTopicLabel(userMessage);
  return { canvasState, userMessage, existingNodes, topic };
}

function parseUrlsFromSearchToolMessages(
  messages: readonly ContextMessage[],
): NodeSourceCitation[] {
  const citations: NodeSourceCitation[] = [];
  const seen = new Set<string>();
  const urlLineRe =
    /^\s*\d+\.\s+(.+?)\s+\(([^|)]+?)(?:\s*\|[^)]+)?\)\s*\n\s*URL:\s*(https?:\/\/\S+)(?:\n\s*(.+))?/gm;

  for (const msg of messages) {
    if (msg.role !== "tool" || msg.toolName !== "web_search") {
      continue;
    }
    let match = urlLineRe.exec(msg.content);
    while (match !== null) {
      const title = (match[1] ?? "").trim();
      const siteName = (match[2] ?? "").trim();
      const url = (match[3] ?? "").trim();
      const snippet = (match[4] ?? "").trim();
      if (url.length > 0 && !seen.has(url)) {
        seen.add(url);
        citations.push({
          url,
          title: title || siteName || url,
          ...(siteName ? { siteName } : {}),
          ...(snippet ? { snippet } : {}),
        });
      }
      match = urlLineRe.exec(msg.content);
    }
  }
  return citations;
}

function parseClarifyFocusFromMessages(messages: readonly ContextMessage[]): {
  readonly skipped: boolean;
  readonly focusLabel: string;
} {
  const askToolMsg = messages.find((m) => m.role === "tool" && m.toolName === "ask_user");
  if (!askToolMsg) {
    return { skipped: true, focusLabel: "全维度均衡" };
  }
  try {
    const parsed = JSON.parse(askToolMsg.content) as {
      skipped?: boolean;
      summaryLine?: string;
      answers?: Array<{ selectedLabels?: string[]; customText?: string }>;
    };
    if (parsed.skipped === true) {
      return { skipped: true, focusLabel: "全维度均衡" };
    }
    const firstLabel = parsed.answers?.[0]?.selectedLabels?.[0]?.trim();
    return {
      skipped: false,
      focusLabel: firstLabel && firstLabel.length > 0 ? firstLabel : "定向深入",
    };
  } catch {
    return { skipped: false, focusLabel: "定向深入" };
  }
}

function buildDemoSpatialToolPlan(
  req: StreamRequest,
  userMessage: string,
  existingNodes: readonly ParsedAliasNode[],
): DemoToolRoundPlan | null {
  const hasSpatialTools =
    req.tools?.some((t) => t.name === "move_subtree") === true &&
    req.tools?.some((t) => t.name === "arrange_nodes") === true;
  if (!hasSpatialTools || existingNodes.length === 0) {
    return null;
  }

  // Check if a spatial tool already executed in this turn -> finish with honest spatial receipt
  const spatialToolNames = new Set([
    "move_subtree",
    "set_branch_side",
    "arrange_nodes",
    "organize_layout",
  ]);
  const ranSpatialTool = req.messages.some(
    (m) => m.role === "tool" && m.toolName !== undefined && spatialToolNames.has(m.toolName),
  );
  if (ranSpatialTool) {
    return {
      chatText: "已完成空间排布调整并确保卡片零重叠，可随时按 ⌘Z 一步撤回。",
      toolCalls: [],
    };
  }

  const lower = userMessage.toLowerCase();
  const rootNode = existingNodes.find((n) => n.isRoot) ?? existingNodes[0];
  const referencedNodes = existingNodes.filter((n) => n.isReferenced);
  const l1Branches = existingNodes.filter(
    (n) => !n.isRoot && n.alias !== rootNode?.alias && n.depth === 1,
  );
  const nonRootNodes = existingNodes.filter((n) => !n.isRoot && n.alias !== rootNode?.alias);
  const targetNode = referencedNodes[0] ?? l1Branches[0] ?? nonRootNodes[0] ?? rootNode;
  const rootAlias = rootNode?.alias ?? "N1";
  const targetAlias = targetNode?.alias ?? rootAlias;

  // 1. Arrange patterns (two_column_compare / row / column / grid / timeline_horizontal)
  const arrangeTargets =
    referencedNodes.length >= 2
      ? referencedNodes.map((n) => n.alias)
      : l1Branches.length >= 2
        ? l1Branches.slice(0, 4).map((n) => n.alias)
        : nonRootNodes.length >= 2
          ? nonRootNodes.slice(0, 4).map((n) => n.alias)
          : existingNodes.slice(0, 4).map((n) => n.alias);

  if (/并排对比|两列对比|双列对比|two_column_compare/.test(lower)) {
    return {
      toolCalls: [
        {
          id: "demo_spatial_arrange",
          name: "arrange_nodes",
          args: {
            nodeIds: arrangeTargets,
            pattern: "two_column_compare",
            anchor: "below_all",
            gap: "balanced",
          },
        },
      ],
    };
  }
  if (/水平时间线|时间线横排|timeline_horizontal/.test(lower)) {
    return {
      toolCalls: [
        {
          id: "demo_spatial_arrange",
          name: "arrange_nodes",
          args: {
            nodeIds: arrangeTargets,
            pattern: "timeline_horizontal",
            anchor: "in_place",
            gap: "balanced",
          },
        },
      ],
    };
  }
  if (/横排|横向排列|排成一行|并排|\brow\b/.test(lower)) {
    return {
      toolCalls: [
        {
          id: "demo_spatial_arrange",
          name: "arrange_nodes",
          args: {
            nodeIds: arrangeTargets,
            pattern: "row",
            anchor: "in_place",
            gap: "balanced",
          },
        },
      ],
    };
  }
  if (/竖排|纵向排列|排成一列|\bcolumn\b/.test(lower)) {
    return {
      toolCalls: [
        {
          id: "demo_spatial_arrange",
          name: "arrange_nodes",
          args: {
            nodeIds: arrangeTargets,
            pattern: "column",
            anchor: "in_place",
            gap: "balanced",
          },
        },
      ],
    };
  }
  if (/网格|宫格|\bgrid\b/.test(lower)) {
    return {
      toolCalls: [
        {
          id: "demo_spatial_arrange",
          name: "arrange_nodes",
          args: {
            nodeIds: arrangeTargets,
            pattern: "grid",
            anchor: "in_place",
            gap: "balanced",
          },
        },
      ],
    };
  }

  // 2. Density / mode organize_layout (compact / spacious / by_group)
  if (/整理成紧凑|紧凑布局|紧凑一点|\bcompact\b/.test(lower)) {
    return {
      toolCalls: [
        {
          id: "demo_spatial_organize",
          name: "organize_layout",
          args: {
            scope: "workspace",
            mode: "balanced",
            density: "compact",
          },
        },
      ],
    };
  }
  if (/整理成宽松|宽松布局|拉开间距|宽松一点|\bspacious\b/.test(lower)) {
    return {
      toolCalls: [
        {
          id: "demo_spatial_organize",
          name: "organize_layout",
          args: {
            scope: "workspace",
            mode: "balanced",
            density: "spacious",
          },
        },
      ],
    };
  }
  if (/按群整理|分组整理|by_group/.test(lower)) {
    return {
      toolCalls: [
        {
          id: "demo_spatial_organize",
          name: "organize_layout",
          args: {
            scope: "workspace",
            mode: "by_group",
            density: "balanced",
          },
        },
      ],
    };
  }

  // 3. Explicit subtree relocation (independent zone / corner / above / below / viewport center)
  const wantsSubtreeMove =
    /独立(?:成)?区|左上|右上|左下|右下|上方|下方|顶部|底部|视口中心|挪到左|挪到右|move\s+subtree/.test(
      lower,
    );
  if (wantsSubtreeMove) {
    const placement = /左上/.test(lower)
      ? "top_left"
      : /右上/.test(lower)
        ? "top_right"
        : /左下/.test(lower)
          ? "bottom_left"
          : /右下/.test(lower)
            ? "bottom_right"
            : /上方|顶部/.test(lower)
              ? "above"
              : /下方|底部/.test(lower)
                ? "below"
                : /视口中心/.test(lower)
                  ? "near_viewport_center"
                  : /右/.test(lower)
                    ? "right_of"
                    : "left_of";
    return {
      toolCalls: [
        {
          id: "demo_spatial_move",
          name: "move_subtree",
          args: {
            nodeId: targetAlias,
            placement,
            ...(targetAlias !== rootAlias ? { referenceNodeId: rootAlias } : {}),
            pin: true,
          },
        },
      ],
    };
  }

  // 4. Branch side flip (left / right)
  const wantsLeftSide =
    /放到?左[边侧]|放左[边侧]|切到?左[边侧]|移到?左[边侧]|move.*left|left\s+side/.test(lower);
  const wantsRightSide =
    /放到?右[边侧]|放右[边侧]|切到?右[边侧]|移到?右[边侧]|move.*right|right\s+side/.test(lower);
  if (wantsLeftSide || wantsRightSide) {
    const side = wantsLeftSide ? "left" : "right";
    const isL1 = targetNode !== undefined && !targetNode.isRoot && targetNode.depth === 1;
    if (isL1) {
      return {
        toolCalls: [
          {
            id: "demo_spatial_side",
            name: "set_branch_side",
            args: {
              nodeId: targetAlias,
              side,
            },
          },
        ],
      };
    }
    return {
      toolCalls: [
        {
          id: "demo_spatial_move_side",
          name: "move_subtree",
          args: {
            nodeId: targetAlias,
            placement: side === "left" ? "left_of" : "right_of",
            ...(targetAlias !== rootAlias ? { referenceNodeId: rootAlias } : {}),
            pin: true,
          },
        },
      ],
    };
  }

  return null;
}

function buildDemoExploreRoundPlan(req: StreamRequest): DemoToolRoundPlan | null {
  const isExploreMode = req.tools?.some((t) => t.name === "ask_user") === true;
  if (!isExploreMode) {
    return null;
  }

  const { userMessage, existingNodes, topic } = getInitialUserPromptFromMessages(req.messages);

  // If user issued a spatial rearrangement command on a populated canvas even in explore mode, handle it directly!
  const spatialPlan = buildDemoSpatialToolPlan(req, userMessage, existingNodes);
  if (spatialPlan !== null) {
    return spatialPlan;
  }

  const lastMessage = req.messages[req.messages.length - 1];
  const isCriticPass =
    lastMessage?.role === "user" && lastMessage.content.includes("[CRITIC_SELF_CHECK]");
  if (isCriticPass) {
    return {
      chatText:
        "自检完成：左右分支均衡、关键叶子均附带结构化来源引用且无重复节点，可随时点选卡片查看出处或按 ⌘Z 一步撤回。",
      toolCalls: [],
    };
  }

  const toolMessages = req.messages.filter((m) => m.role === "tool");
  const hasAskUserResult = toolMessages.some((m) => m.toolName === "ask_user");
  const hasWebSearchResult = toolMessages.some((m) => m.toolName === "web_search");
  const hasCreatedNodes = toolMessages.some((m) => m.toolName === "create_node");
  const hasWebSearchTool = req.tools?.some((t) => t.name === "web_search") === true;

  // Round 1: Ask 2 crisp, high-leverage clarifying questions
  if (!hasAskUserResult && !hasCreatedNodes) {
    return {
      toolCalls: [
        {
          id: "demo_ask_user_1",
          name: "ask_user",
          args: {
            summary: `开始深度探索「${topic}」前，先确认 2 个方向以聚焦地图结构。`,
            questions: [
              {
                id: "q_focus",
                question: "本次探索更侧重哪个维度？",
                options: [
                  { label: "架构与技术选型", value: "architecture", recommended: true },
                  { label: "落地路线与避坑", value: "roadmap" },
                  { label: "全维度均衡拆解", value: "balanced" },
                ],
                allowCustom: true,
                multiSelect: false,
              },
              {
                id: "q_format",
                question: "希望优先附带哪类结构化卡片？",
                options: [
                  { label: "方案对比表", value: "table", recommended: true },
                  { label: "阶段里程碑时间线", value: "timeline" },
                  { label: "仅保留精简导图树", value: "tree_only" },
                ],
                allowCustom: false,
                multiSelect: false,
              },
            ],
          },
        },
      ],
    };
  }

  // Round 2: Simulate concurrent web_search research phase when web search is enabled
  if (hasWebSearchTool && !hasWebSearchResult && !hasCreatedNodes) {
    return {
      toolCalls: [
        {
          id: "demo_search_1",
          name: "web_search",
          args: {
            query: `${topic} architecture trade-offs`,
            maxResults: 3,
            recency: "year",
          },
        },
        {
          id: "demo_search_2",
          name: "web_search",
          args: {
            query: `${topic} engineering best practices`,
            maxResults: 3,
            recency: "year",
          },
        },
      ],
    };
  }

  // Round 3: Incrementally grow a balanced multi-level knowledge map with verified structured sources
  if (!hasCreatedNodes) {
    const clarify = parseClarifyFocusFromMessages(req.messages);
    const searchCitations = hasWebSearchTool ? parseUrlsFromSearchToolMessages(req.messages) : [];
    const fallbackCitations: NodeSourceCitation[] = hasWebSearchTool
      ? [
          {
            url: "https://docs.example.org/guides/architecture",
            title: `${topic} · 架构权衡与工程实践`,
            siteName: "docs.example.org",
            snippet: `总结「${topic}」核心设计边界与生产落地最佳实践。`,
          },
          {
            url: "https://research.example.dev/benchmarks/matrix",
            title: `${topic} · 主流方案基准评测`,
            siteName: "research.example.dev",
            snippet: "对比主流技术路线在延迟、一致性与维护成本上的真实表现。",
          },
        ]
      : [];
    const citeA = hasWebSearchTool ? (searchCitations[0] ?? fallbackCitations[0]) : undefined;
    const citeB = hasWebSearchTool
      ? (searchCitations[1] ?? fallbackCitations[1] ?? citeA)
      : undefined;
    const rootFocusTitle = clarify.skipped ? topic : `${topic}`;

    return {
      toolCalls: [
        {
          id: "demo_ex_1",
          name: "create_node",
          args: {
            tempId: "t_ex_root",
            kind: "note",
            title: rootFocusTitle,
            isRoot: true,
          },
        },
        {
          id: "demo_ex_2",
          name: "create_node",
          args: {
            tempId: "t_ex_arch",
            parentId: "t_ex_root",
            kind: "note",
            title: "核心架构与边界",
          },
        },
        {
          id: "demo_ex_3",
          name: "create_node",
          args: {
            tempId: "t_ex_tradeoff",
            parentId: "t_ex_root",
            kind: "note",
            title: "关键权衡与风险",
          },
        },
        {
          id: "demo_ex_4",
          name: "create_node",
          args: {
            tempId: "t_ex_delivery",
            parentId: "t_ex_root",
            kind: "note",
            title: `演进路线（${clarify.focusLabel}）`,
          },
        },
        {
          id: "demo_ex_5",
          name: "create_node",
          args: {
            tempId: "t_ex_leaf1",
            parentId: "t_ex_arch",
            kind: "note",
            title: "状态同步与一致性模型",
            content: `围绕「${topic}」优先采用可回溯单一数据源，将高频写入与持久化边界解耦。`,
            ...(citeA ? { sources: [citeA] } : {}),
          },
        },
        {
          id: "demo_ex_6",
          name: "create_node",
          args: {
            tempId: "t_ex_leaf2",
            parentId: "t_ex_tradeoff",
            kind: "note",
            title: "常见瓶颈与降级兜底",
            content: "针对网络抖动、冲突合并与体积上限预设熔断与降级策略，防止单点故障扩大。",
            ...(citeB ? { sources: [citeB] } : {}),
          },
        },
        {
          id: "demo_ex_7",
          name: "create_node",
          args: {
            tempId: "t_ex_leaf3",
            parentId: "t_ex_delivery",
            kind: "note",
            title: "分阶段验证与回滚基线",
            content: "先通过最小闭环验证端到端延迟与正确率，再按灰度节奏逐步放量。",
            ...(citeA ? { sources: [citeA] } : {}),
          },
        },
        {
          id: "demo_ex_8",
          name: "create_node",
          args: {
            tempId: "t_ex_table",
            parentId: "t_ex_root",
            kind: "table",
            title: "方案对比矩阵",
            table: {
              caption: `${topic} 选型对比`,
              columns: [
                { id: "opt", label: "路线", align: "left" },
                { id: "pro", label: "核心优势", align: "left" },
                { id: "risk", label: "主要权衡", align: "left" },
              ],
              rows: [
                {
                  id: "r1",
                  cells: [
                    { columnId: "opt", value: "轻量本地优先" },
                    { columnId: "pro", value: "响应快、运维极简" },
                    { columnId: "risk", value: "跨端冲突需增量同步" },
                  ],
                },
                {
                  id: "r2",
                  cells: [
                    { columnId: "opt", value: "云端协同架构" },
                    { columnId: "pro", value: "多端实时一致" },
                    { columnId: "risk", value: "初期架构与带宽成本更高" },
                  ],
                },
              ],
            },
            ...(citeB ? { sources: [citeB] } : {}),
          },
        },
        {
          id: "demo_ex_9",
          name: "connect_nodes",
          args: {
            sourceId: "t_ex_leaf1",
            targetId: "t_ex_table",
            kind: "cross_link",
            label: "对比",
          },
        },
      ],
    };
  }

  // Round 4: Wrap up build phase (triggers on-demand Critic self-check in Explore mode!)
  return {
    chatText: `已完成围绕「${topic}」的探索建图与来源整理。`,
    toolCalls: [],
  };
}

/**
 * Zero-key deterministic streaming `ModelAdapter` for Brainstorm Demo mode.
 * - In `fast` mode: streams Plan-A NDJSON (`<!--CHAT-->` + `<!--GRAPH_OPS-->`) for full backward
 *   compatibility, and executes native spatial tool calls (`move_subtree`, `set_branch_side`,
 *   `arrange_nodes`, `organize_layout`) when spatial rearrangement commands are issued.
 * - In `explore` mode: executes the complete native Tool Calling Explore lifecycle
 *   (`ask_user` clarification -> `web_search` research -> live incremental `create_node` with
 *   structured `sources` -> on-demand Critic self-check).
 */
export class DemoBrainstormModelAdapter implements ModelAdapter {
  readonly kind = "openai_compat" as const;
  readonly requiresDesktop = false;

  private readonly chunkSize: number;
  private readonly chunkDelayMs: number;
  private readonly now: () => number;

  constructor(options: DemoBrainstormEngineOptions = {}) {
    this.chunkSize =
      options.chunkSize !== undefined && Number.isFinite(options.chunkSize)
        ? Math.max(1, Math.floor(options.chunkSize))
        : 28;
    this.chunkDelayMs =
      options.chunkDelayMs !== undefined && Number.isFinite(options.chunkDelayMs)
        ? Math.max(0, Math.floor(options.chunkDelayMs))
        : 0;
    this.now = options.now ?? (() => Date.now());
  }

  private async *emitToolRound(
    plan: DemoToolRoundPlan,
    signal: AbortSignal,
  ): AsyncIterable<StreamChunk> {
    if (plan.chatText && plan.chatText.length > 0) {
      const chars = Array.from(plan.chatText);
      for (let cursor = 0; cursor < chars.length; cursor += this.chunkSize) {
        if (signal.aborted) {
          yield { type: "done", finishReason: "aborted" };
          return;
        }
        if (this.chunkDelayMs > 0 && cursor > 0) {
          await waitDelay(this.chunkDelayMs, signal);
          if (signal.aborted) {
            yield { type: "done", finishReason: "aborted" };
            return;
          }
        }
        yield { type: "delta", text: chars.slice(cursor, cursor + this.chunkSize).join("") };
      }
    }

    for (let idx = 0; idx < plan.toolCalls.length; idx += 1) {
      if (signal.aborted) {
        yield { type: "done", finishReason: "aborted" };
        return;
      }
      const spec = plan.toolCalls[idx];
      if (!spec) {
        continue;
      }
      const argsJson = JSON.stringify(spec.args);
      yield { type: "tool_call_start", id: spec.id, name: spec.name, index: idx };

      const argChars = Array.from(argsJson);
      const step = Math.max(12, this.chunkSize);
      for (let cursor = 0; cursor < argChars.length; cursor += step) {
        if (signal.aborted) {
          yield { type: "done", finishReason: "aborted" };
          return;
        }
        if (this.chunkDelayMs > 0 && cursor > 0) {
          await waitDelay(this.chunkDelayMs, signal);
          if (signal.aborted) {
            yield { type: "done", finishReason: "aborted" };
            return;
          }
        }
        yield {
          type: "tool_call_delta",
          id: spec.id,
          index: idx,
          argumentsDelta: argChars.slice(cursor, cursor + step).join(""),
        };
      }

      if (signal.aborted) {
        yield { type: "done", finishReason: "aborted" };
        return;
      }

      const call: ToolCallRequest = {
        id: spec.id,
        name: spec.name,
        argumentsJson: argsJson,
        arguments: spec.args,
      };
      yield { type: "tool_call_done", call, index: idx };
    }

    if (signal.aborted) {
      yield { type: "done", finishReason: "aborted" };
      return;
    }

    yield {
      type: "done",
      finishReason: plan.toolCalls.length > 0 ? "tool_calls" : "stop",
    };
  }

  async *stream(req: StreamRequest, _runtime: AdapterRuntimeContext): AsyncIterable<StreamChunk> {
    const model = req.model || DEMO_BRAINSTORM_MODEL_ID;
    yield { type: "start", model, startedAt: this.now() };

    if (req.signal.aborted) {
      yield { type: "done", finishReason: "aborted" };
      return;
    }

    // 1. Explore Mode full native Tool Calling lifecycle
    const explorePlan = buildDemoExploreRoundPlan(req);
    if (explorePlan !== null) {
      yield* this.emitToolRound(explorePlan, req.signal);
      return;
    }

    // 2. Fast Mode explicit spatial rearrangement commands via deterministic spatial tools
    const { userMessage, existingNodes } = getInitialUserPromptFromMessages(req.messages);
    const spatialPlan = buildDemoSpatialToolPlan(req, userMessage, existingNodes);
    if (spatialPlan !== null) {
      yield* this.emitToolRound(spatialPlan, req.signal);
      return;
    }

    // 3. Classic Fast Mode Plan-A NDJSON stream (100% backward compatible)
    const plan = buildDemoBrainstormScript(req.messages);
    const wirePayload = formatDemoBrainstormProtocol(plan);
    const chars = Array.from(wirePayload);

    for (let cursor = 0; cursor < chars.length; cursor += this.chunkSize) {
      if (req.signal.aborted) {
        yield { type: "done", finishReason: "aborted" };
        return;
      }
      if (this.chunkDelayMs > 0 && cursor > 0) {
        await waitDelay(this.chunkDelayMs, req.signal);
        if (req.signal.aborted) {
          yield { type: "done", finishReason: "aborted" };
          return;
        }
      }
      const delta = chars.slice(cursor, cursor + this.chunkSize).join("");
      yield { type: "delta", text: delta };
    }

    if (req.signal.aborted) {
      yield { type: "done", finishReason: "aborted" };
      return;
    }

    yield { type: "done", finishReason: "stop" };
  }
}

export function createDemoBrainstormAdapter(
  options?: DemoBrainstormEngineOptions,
): DemoBrainstormModelAdapter {
  return new DemoBrainstormModelAdapter(options);
}
