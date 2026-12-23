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
  type StreamChunk,
  type StreamRequest,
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
      const depthPart = metaParts.find((p) => /^d\d+$/.test(p));
      const depth = depthPart ? Number.parseInt(depthPart.slice(1), 10) : null;
      const rawTitle = (rest.split("::")[0] ?? rest).trim();
      const title = stripProtocolMarkers(rawTitle) || alias;
      const existingIdx = indexByAlias.get(alias);
      if (existingIdx === undefined) {
        indexByAlias.set(alias, results.length);
        results.push({ alias, kind, isRoot, isReferenced, isLeaf, depth, title });
      } else {
        const prev = results[existingIdx];
        if (prev) {
          results[existingIdx] = {
            ...prev,
            kind: prev.kind !== "note" ? prev.kind : kind,
            isRoot: prev.isRoot || isRoot,
            isReferenced: prev.isReferenced || isReferenced,
            isLeaf: prev.isLeaf || isLeaf,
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

  // Turn 1: Empty canvas -> build 3-level branching mind map (1 root -> 3 L1 -> 4 L2 + 2 cross_links)
  if (existingNodes.length === 0) {
    const chatText = `已围绕「${topic}」展开 3 层思维分支（8 节点、2 处跨分支关联）。想先深入哪一支？`;
    const ops: GraphOp[] = [
      {
        op: "create_node",
        tempId: "t1",
        kind: "note",
        title: topic,
        content: `围绕「${topic}」的核心拆解框架，聚焦目标边界、核心方案与落地风险。`,
        keyPoints: ["明确核心目标与约束", "对比可行技术路径", "识别关键依赖与风险"],
        isRoot: true,
      },
      {
        op: "create_node",
        tempId: "t2",
        parentId: "t1",
        kind: "note",
        title: "目标与核心约束",
        content: `界定「${topic}」的核心成功指标、资源预算与边界条件，避免范围蔓延。`,
        keyPoints: ["明确核心验收指标", "识别时间与人力边界"],
      },
      {
        op: "create_node",
        tempId: "t3",
        parentId: "t1",
        kind: "note",
        title: "核心方案与架构",
        content: `拆解「${topic}」的主路径实现方案，平衡复杂度、稳定性与迭代速度。`,
        keyPoints: ["优先轻量可演进结构", "保留关键扩展口"],
      },
      {
        op: "create_node",
        tempId: "t4",
        parentId: "t1",
        kind: "note",
        title: "风险与落地节奏",
        content: `列出「${topic}」执行中的主要风险点、验证检查点与分阶段交付节奏。`,
        keyPoints: ["先验证高风险假设", "按里程碑小步交付"],
      },
      {
        op: "create_node",
        tempId: "t5",
        parentId: "t2",
        kind: "note",
        title: "关键验收指标",
        content: `将「${topic}」的抽象目标收敛为可量化指标与边界阈值。`,
        keyPoints: ["定义核心性能与质量基线", "明确非目标与裁剪原则"],
      },
      {
        op: "create_node",
        tempId: "t6",
        parentId: "t3",
        kind: "note",
        title: "模块拆分与边界",
        content: `按职责拆分核心模块，降低耦合度并支持独立演进与测试。`,
        keyPoints: ["清晰划分输入输出契约", "隔离高频变更逻辑"],
      },
      {
        op: "create_node",
        tempId: "t7",
        parentId: "t3",
        kind: "note",
        title: "状态与扩展机制",
        content: `设计稳定的状态流转与插件扩展点，支撑后续需求演进。`,
        keyPoints: ["保持单一数据源与可回溯", "预留渐进式扩展接口"],
      },
      {
        op: "create_node",
        tempId: "t8",
        parentId: "t4",
        kind: "note",
        title: "里程碑与回滚预案",
        content: `制定分阶段验证里程碑与低成本回滚方案，控制上线风险。`,
        keyPoints: ["小步灰度与关键指标监测", "预置一键回退与降级开关"],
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
  const wantsMultiStepExpand =
    stepObservation.length > 0 ||
    /每个模块|全部模块|所有模块|全面展开|不断展开|逐层拆解|知识图谱|各扩|分别展开|继续展开|expand all|each module|knowledge graph/.test(
      lower,
    );

  // Multi-step batch expansion mode: expands focused/directed 2-3 modules with rich dual-layer
  // nodes (crisp keyPoints + 80-180 char structured Markdown content) and labeled cross_links.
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
      const crossLinkLabels = ["依赖", "对比", "反馈", "制约"];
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
          keyPoints: [
            `界定${shortLabel}的输入边界与约束`,
            `保证关键状态可观测与可回溯`,
            `降低上下游模块间的隐式耦合`,
          ],
          content: `### 核心机制\n围绕「${cleanLabel}」建立显式输入输出契约与状态边界，确保每一步执行都有可验证的结构化结果；通过隔离高频变更逻辑并保留幂等重试能力，降低长链路执行时的漂移与失败风险。`,
        });

        tempSeq += 1;
        const t2 = `t_exp_${tempSeq}`;
        ops.push({
          op: "create_node",
          tempId: t2,
          parentId: parentAlias,
          kind: "note",
          title: `${shortLabel} · 工程权衡`,
          keyPoints: [`平衡响应延迟与结构化质量`, `异常场景触发有界降级与兜底`],
          content: `### 关键取舍\n在「${cleanLabel}」落地过程中需权衡单步输出密度与稳定性：优先保持结构清晰、要点精炼与上下文紧凑，遇到截断或冲突时及时收敛并向用户透明反馈，避免盲目重试放大成本。`,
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
          ? "本批模块已补充核心机制与工程权衡，继续推进后续分支。"
          : "已补全各模块核心机制与跨分支逻辑关系，可按需继续深挖细节。",
        ops,
        stepStatus: hasMoreRemaining ? "continue" : "done",
      };
    }
  }

  if (wantsOrganize) {
    const ops: GraphOp[] = [
      {
        op: "update_node",
        nodeId: focusAlias,
        mode: "append",
        keyPoints: ["已完成结构化梳理与层级对齐"],
      },
      {
        op: "organize_layout",
        scope: "workspace",
      },
    ];
    if (secondaryAlias !== focusAlias) {
      ops.splice(1, 0, {
        op: "connect_nodes",
        sourceId: focusAlias,
        targetId: secondaryAlias,
        kind: "cross_link",
        label: "关联",
      });
    }
    return {
      chatText: "已为你重新整理画布树形层级并补充节点要点，可随时一键撤回。",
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
        {
          op: "update_node",
          nodeId: targetParent.alias,
          mode: "append",
          keyPoints: [`整合子分支：${leafCandidate.title}`],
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
        op: "update_node",
        nodeId: focusAlias,
        mode: "append",
        keyPoints: ["已补充横向对比维度"],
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
        sourceId: focusAlias,
        targetId: "t_tbl",
        kind: "cross_link",
        label: "对比",
      },
    ];
    return {
      chatText: "已生成方案对比表并与当前分支建立「对比」关联，可继续追问细节。",
      ops,
    };
  }

  // Default contextual Turn 2+: update focus node + add refined child + add comparison table + cross_link
  const ops: GraphOp[] = [
    {
      op: "update_node",
      nodeId: focusAlias,
      mode: "append",
      content: `补充方向：围绕「${topic}」进一步细化边界条件与验证标准。`,
      keyPoints: [`聚焦：${topic}`],
    },
    {
      op: "create_node",
      tempId: "t_detail",
      parentId: focusAlias,
      kind: "note",
      title: `细化 · ${topic}`,
      content: `针对「${focusNode?.title ?? focusAlias}」的深化拆解，列出可直接落地的执行动作与验收标准。`,
      keyPoints: ["拆出可验证的最小步骤", "明确负责人与检查节点"],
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
    chatText: `已补充「${focusNode?.title ?? focusAlias}」细节、新增对比表并建立关联，还需调整吗？`,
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

/**
 * Zero-key deterministic streaming `ModelAdapter` for Brainstorm Demo mode.
 * Streams standard `<!--CHAT-->` + NDJSON `<!--GRAPH_OPS-->` + `<!--END_OPS-->` chunks so it
 * executes through 100% the exact same `BrainstormController` + `brainstormStream` + `graphOps` +
 * `autoLayout` pipeline as real BYOK models.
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

  async *stream(req: StreamRequest, _runtime: AdapterRuntimeContext): AsyncIterable<StreamChunk> {
    const model = req.model || DEMO_BRAINSTORM_MODEL_ID;
    yield { type: "start", model, startedAt: this.now() };

    if (req.signal.aborted) {
      yield { type: "done", finishReason: "aborted" };
      return;
    }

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
