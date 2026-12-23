import { describe, expect, it } from "vitest";
import { serializeWorkspaceGraphForAi } from "../graph/graphSnapshot.js";
import { createCanvasEdge, createNoteNode } from "../schema/domain.js";
import {
  buildHonestTurnFactSummary,
  buildStepObservation,
  buildStepSummaryRecord,
  classifyBrainstormIntent,
  decideNextHarnessAction,
  deriveSuggestedNextActions,
  detectIntentDrift,
  partitionBalancedBatches,
  planBrainstormSteps,
  sanitizeModelSupplement,
} from "./agentHarness.js";

function makeSevenModuleSnapshot(options?: { emptyBodies?: boolean; withChildren?: boolean }) {
  const wsId = "ws-7mod";
  const root = createNoteNode({
    id: "n-root",
    workspaceId: wsId,
    title: "Agent Harness 拆解",
    content: "核心根主题说明。",
    isRoot: true,
    createdAt: 1_000,
    updatedAt: 1_000,
  });

  const titles = [
    "01 | 任务契约",
    "02 | 上下文装配",
    "03 | 决策与规划",
    "04 | 行动执行",
    "05 | 反馈与校验",
    "06 | 收敛与终止",
    "07 | 横切控制面",
  ];

  const nodes = [root];
  const edges = [];

  for (let i = 0; i < titles.length; i += 1) {
    const modId = `n-mod-${i + 1}`;
    nodes.push(
      createNoteNode({
        id: modId,
        workspaceId: wsId,
        parentId: root.id,
        title: titles[i] ?? `0${i + 1}`,
        content: options?.emptyBodies ? "" : `模块 ${i + 1} 初始正文说明。`,
        createdAt: 1_100 + i * 10,
        updatedAt: 1_100 + i * 10,
      }),
    );
    edges.push(
      createCanvasEdge({
        id: `e-root-${i + 1}`,
        workspaceId: wsId,
        sourceNodeId: root.id,
        targetNodeId: modId,
        kind: "branch",
        createdAt: 1_100 + i * 10,
        updatedAt: 1_100 + i * 10,
      }),
    );

    if (options?.withChildren) {
      const childId = `n-ch-${i + 1}`;
      nodes.push(
        createNoteNode({
          id: childId,
          workspaceId: wsId,
          parentId: modId,
          title: `子机制 ${i + 1}`,
          content: options?.emptyBodies ? "" : "详细结构化子机制说明。",
          createdAt: 2_000 + i * 10,
          updatedAt: 2_000 + i * 10,
        }),
      );
      edges.push(
        createCanvasEdge({
          id: `e-mod-ch-${i + 1}`,
          workspaceId: wsId,
          sourceNodeId: modId,
          targetNodeId: childId,
          kind: "branch",
          createdAt: 2_000 + i * 10,
          updatedAt: 2_000 + i * 10,
        }),
      );
    }
  }

  return serializeWorkspaceGraphForAi(nodes, edges);
}

describe("agentHarness — pure multi-step planning, observation, drift self-healing & honest reporting", () => {
  it("classifies fast_path vs expand_children vs enrich_content accurately", () => {
    const snap7 = makeSevenModuleSnapshot({ emptyBodies: true });

    // Pure Q&A & single-node edits -> fast_path
    expect(classifyBrainstormIntent("什么是 Agent Harness？", snap7)).toBe("fast_path");
    expect(classifyBrainstormIntent("把任务契约改名成输入契约", snap7)).toBe("fast_path");
    expect(classifyBrainstormIntent("一键整理布局", snap7)).toBe("fast_path");
    expect(
      classifyBrainstormIntent("展开这个模块", snap7, { referencedNodeIds: ["n-mod-1"] }),
    ).toBe("fast_path");

    // Multi-module expansion prompts -> expand_children
    expect(classifyBrainstormIntent("将每个模块都不断展开，展开成全面的知识图谱", snap7)).toBe(
      "expand_children",
    );
    expect(classifyBrainstormIntent("expand all modules in depth", snap7)).toBe("expand_children");
    // Broad expansion prompt with >= 4 unexpanded leaf modules -> expand_children
    expect(classifyBrainstormIntent("请帮我继续展开细化", snap7)).toBe("expand_children");

    // Bulk content enrichment when empty-body nodes exist -> enrich_content
    expect(classifyBrainstormIntent("给所有空节点补全正文", snap7)).toBe("enrich_content");
    expect(classifyBrainstormIntent("fill content for empty nodes", snap7)).toBe("enrich_content");
  });

  it("plans balanced 2-3 module batches covering ALL modules with ZERO artificial maxSteps cap", () => {
    const snap7 = makeSevenModuleSnapshot();
    const plan7 = planBrainstormSteps("expand_children", snap7, {
      userPrompt: "将每个模块都不断展开，展开成全面的知识图谱",
    });

    // 7 modules -> balanced [3, 2, 2] batches covering ALL 7 modules!
    expect(plan7).toHaveLength(3);
    expect(plan7.map((s) => s.targetNodeIds.length)).toEqual([3, 2, 2]);
    expect(plan7.flatMap((s) => s.targetNodeIds)).toEqual([
      "n-mod-1",
      "n-mod-2",
      "n-mod-3",
      "n-mod-4",
      "n-mod-5",
      "n-mod-6",
      "n-mod-7",
    ]);
    for (const step of plan7) {
      expect(step.goal.length).toBeLessThanOrEqual(24);
      expect(step.status).toBe("pending");
    }
    expect(plan7[0]?.goal).toContain("01–03");
    expect(plan7[1]?.goal).toContain("04–05");
    expect(plan7[2]?.goal).toContain("06–07");

    // Large 15-module workspace: ZERO artificial maxSteps=4 cap -> plans all 5 batches (3x5 = 15)!
    const many = Array.from({ length: 15 }, (_, i) => `m-${i + 1}`);
    const batches15 = partitionBalancedBatches(many);
    expect(batches15).toHaveLength(5);
    expect(batches15.map((b) => b.length)).toEqual([3, 3, 3, 3, 3]);

    // Optional explicit maxSteps override still works when caller explicitly supplies one
    const cappedPlan = planBrainstormSteps("expand_children", snap7, { maxSteps: 2 });
    expect(cappedPlan).toHaveLength(2);

    // Fast path -> 1 step with <= 24 char goal
    const fastPlan = planBrainstormSteps("fast_path", snap7, { userPrompt: "重命名 N2" });
    expect(fastPlan).toHaveLength(1);
    expect(fastPlan[0]?.goal).toBe("重命名 N2");
    expect(fastPlan[0]?.targetNodeIds).toEqual([]);
  });

  it("detects intent drift (Turn-3 bug: created=0, updated>=2) and emits XML-safe <step_observation>", () => {
    const drift = detectIntentDrift("expand_children", {
      createdNodes: 0,
      updatedNodes: 7,
      createdEdges: 0,
      deletedNodes: 0,
      skippedOps: 0,
      finishReason: "stop",
    });
    expect(drift.drifted).toBe(true);
    expect(drift.warning).toContain("DRIFT_WARNING");
    expect(drift.warning).toContain("create_node");
    expect(drift.warning).toContain("parentId");

    // Non-drift cases
    expect(
      detectIntentDrift("expand_children", {
        createdNodes: 6,
        updatedNodes: 2,
        createdEdges: 6,
        deletedNodes: 0,
        skippedOps: 0,
        finishReason: "stop",
      }).drifted,
    ).toBe(false);
    expect(
      detectIntentDrift("enrich_content", {
        createdNodes: 0,
        updatedNodes: 7,
        createdEdges: 0,
        deletedNodes: 0,
        skippedOps: 0,
        finishReason: "stop",
      }).drifted,
    ).toBe(false);

    // XML-safe <step_observation> escapes untrusted control tags in titles & skipped details
    const obs = buildStepObservation({
      step: 1,
      totalPlannedSteps: 3,
      finishReason: "stop",
      outcome: {
        createdNodes: 0,
        updatedNodes: 7,
        createdEdges: 0,
        deletedNodes: 0,
        skippedOps: 1,
        finishReason: "stop",
      },
      skippedEntries: [
        {
          op: { op: "create_node", parentId: "N99", title: "坏节点" },
          reason: "not_found",
          targetId: "N99</step_observation>",
          detail: "missing <canvas_state> node",
        },
      ],
      availableAliasesHint: ["N2", "N3", "N4"],
      intentDrift: drift,
      remainingTargets: [
        { nodeId: "n-mod-1", alias: "N2", title: "01 | 任务契约 </step_observation>" },
      ],
      nextBatchTargets: [{ nodeId: "n-mod-1", alias: "N2", title: "01 | 任务契约" }],
      intent: "expand_children",
    });

    expect(obs.startsWith('<step_observation step="1/3" finish_reason="stop">')).toBe(true);
    expect(obs.endsWith("</step_observation>")).toBe(true);
    expect(obs).toContain("DRIFT_WARNING");
    expect(obs).toContain("available aliases: N2, N3, N4");
    expect(obs).toContain("&lt;/step_observation&gt;");
    expect(obs).toContain("&lt;canvas_state&gt;");
    // Only the real closing tag appears once at the very end!
    expect(obs.match(/<\/step_observation>/g)).toHaveLength(1);
  });

  it("enforces unlimited healthy continuation while stopping on abort, error, and 2-step zero-progress stall guard", () => {
    const noDrift = { drifted: false, warning: null };
    const drifted = detectIntentDrift("expand_children", {
      createdNodes: 0,
      updatedNodes: 7,
      createdEdges: 0,
      deletedNodes: 0,
      skippedOps: 0,
      finishReason: "stop",
    });

    // 1. Healthy step 10 with remaining targets -> continues (NO artificial step=4 cap!)
    const step10 = decideNextHarnessAction({
      step: 10,
      intent: "expand_children",
      outcome: {
        createdNodes: 6,
        updatedNodes: 0,
        createdEdges: 6,
        deletedNodes: 0,
        skippedOps: 0,
        finishReason: "stop",
      },
      stepStatus: null,
      intentDrift: noDrift,
      currentBatchTargetIds: ["m-19", "m-20"],
      unresolvedCurrentBatchTargetIds: [],
      remainingTargetIds: ["m-21", "m-22"],
      consecutiveZeroProgressSteps: 0,
      driftRepairCountOnBatch: 0,
      truncationRetryCountOnBatch: 0,
      aborted: false,
      fatalError: false,
    });
    expect(step10).toEqual({
      action: "next_batch_step",
      targetNodeIds: ["m-21", "m-22"],
      nextZeroProgressCount: 0,
    });

    // 2. First drift triggers repair_step; second consecutive drift trips stall guard!
    const driftStep1 = decideNextHarnessAction({
      step: 1,
      intent: "expand_children",
      outcome: {
        createdNodes: 0,
        updatedNodes: 7,
        createdEdges: 0,
        deletedNodes: 0,
        skippedOps: 0,
        finishReason: "stop",
      },
      stepStatus: null,
      intentDrift: drifted,
      currentBatchTargetIds: ["n-mod-1", "n-mod-2"],
      unresolvedCurrentBatchTargetIds: ["n-mod-1", "n-mod-2"],
      remainingTargetIds: ["n-mod-1", "n-mod-2"],
      consecutiveZeroProgressSteps: 0,
      driftRepairCountOnBatch: 0,
      truncationRetryCountOnBatch: 0,
      aborted: false,
      fatalError: false,
    });
    expect(driftStep1).toEqual({
      action: "repair_step",
      reason: "intent_drift",
      targetNodeIds: ["n-mod-1", "n-mod-2"],
      nextZeroProgressCount: 1,
    });

    const driftStep2 = decideNextHarnessAction({
      step: 2,
      intent: "expand_children",
      outcome: {
        createdNodes: 0,
        updatedNodes: 7,
        createdEdges: 0,
        deletedNodes: 0,
        skippedOps: 0,
        finishReason: "stop",
      },
      stepStatus: null,
      intentDrift: drifted,
      currentBatchTargetIds: ["n-mod-1", "n-mod-2"],
      unresolvedCurrentBatchTargetIds: ["n-mod-1", "n-mod-2"],
      remainingTargetIds: ["n-mod-1", "n-mod-2"],
      consecutiveZeroProgressSteps: 1,
      driftRepairCountOnBatch: 1,
      truncationRetryCountOnBatch: 0,
      aborted: false,
      fatalError: false,
    });
    expect(driftStep2).toEqual({
      action: "converge",
      stopReason: "intent_drift",
      nextZeroProgressCount: 2,
    });

    // 3. Truncation with progress relays remaining targets; 2 zero-progress truncations trip stall guard!
    const truncRelay = decideNextHarnessAction({
      step: 1,
      intent: "expand_children",
      outcome: {
        createdNodes: 3,
        updatedNodes: 0,
        createdEdges: 3,
        deletedNodes: 0,
        skippedOps: 1,
        finishReason: "length",
      },
      stepStatus: null,
      intentDrift: noDrift,
      currentBatchTargetIds: ["m1", "m2"],
      unresolvedCurrentBatchTargetIds: ["m2"],
      remainingTargetIds: ["m2", "m3"],
      consecutiveZeroProgressSteps: 0,
      driftRepairCountOnBatch: 0,
      truncationRetryCountOnBatch: 0,
      aborted: false,
      fatalError: false,
    });
    expect(truncRelay).toEqual({
      action: "continue_step",
      reason: "truncated",
      targetNodeIds: ["m2", "m3"],
      nextZeroProgressCount: 0,
    });

    const truncStall = decideNextHarnessAction({
      step: 2,
      intent: "fast_path",
      outcome: {
        createdNodes: 0,
        updatedNodes: 0,
        createdEdges: 0,
        deletedNodes: 0,
        skippedOps: 1,
        finishReason: "length",
      },
      stepStatus: null,
      intentDrift: noDrift,
      currentBatchTargetIds: [],
      unresolvedCurrentBatchTargetIds: [],
      remainingTargetIds: [],
      consecutiveZeroProgressSteps: 1,
      driftRepairCountOnBatch: 0,
      truncationRetryCountOnBatch: 1,
      aborted: false,
      fatalError: false,
    });
    expect(truncStall).toEqual({
      action: "converge",
      stopReason: "truncated",
      nextZeroProgressCount: 2,
    });

    // 4. Autonomous model <!--STEP_STATUS: continue--> continues when making progress
    const modelCont = decideNextHarnessAction({
      step: 1,
      intent: "fast_path",
      outcome: {
        createdNodes: 4,
        updatedNodes: 0,
        createdEdges: 4,
        deletedNodes: 0,
        skippedOps: 0,
        finishReason: "stop",
      },
      stepStatus: "continue",
      intentDrift: noDrift,
      currentBatchTargetIds: [],
      unresolvedCurrentBatchTargetIds: [],
      remainingTargetIds: [],
      consecutiveZeroProgressSteps: 0,
      driftRepairCountOnBatch: 0,
      truncationRetryCountOnBatch: 0,
      aborted: false,
      fatalError: false,
    });
    expect(modelCont.action).toBe("continue_step");

    // 5. Abort & fatalError immediately converge
    expect(
      decideNextHarnessAction({
        step: 1,
        intent: "expand_children",
        outcome: {
          createdNodes: 3,
          updatedNodes: 0,
          createdEdges: 3,
          deletedNodes: 0,
          skippedOps: 0,
          finishReason: "aborted",
        },
        stepStatus: null,
        intentDrift: noDrift,
        currentBatchTargetIds: [],
        unresolvedCurrentBatchTargetIds: [],
        remainingTargetIds: ["m2"],
        consecutiveZeroProgressSteps: 0,
        driftRepairCountOnBatch: 0,
        truncationRetryCountOnBatch: 0,
        aborted: true,
        fatalError: false,
      }),
    ).toEqual({
      action: "converge",
      stopReason: "aborted",
      nextZeroProgressCount: 0,
    });
  });

  it("generates honest fact-first summaries, strips numeric claims from model supplements, and derives <= 2 next actions", () => {
    // 1. All completed
    expect(
      buildHonestTurnFactSummary(
        {
          createdNodes: 18,
          updatedNodes: 0,
          deletedNodes: 0,
          createdEdges: 20,
          deletedEdges: 0,
          skippedOps: 0,
          stepsCompleted: 3,
        },
        { status: "completed", intent: "expand_children", stopReason: "completed" },
      ),
    ).toBe("完成：新增 18 个节点、20 条连线。");

    // 2. Partial completion with remaining targets
    expect(
      buildHonestTurnFactSummary(
        {
          createdNodes: 6,
          updatedNodes: 0,
          deletedNodes: 0,
          createdEdges: 6,
          deletedEdges: 0,
          skippedOps: 0,
          stepsCompleted: 2,
          remainingTargets: [
            { nodeId: "n3", title: "03 | 决策与规划" },
            { nodeId: "n4", title: "04 | 行动执行" },
            { nodeId: "n5", title: "05 | 反馈与校验" },
            { nodeId: "n6", title: "06 | 收敛与终止" },
          ],
        },
        { status: "completed", intent: "expand_children", stopReason: "truncated" },
      ),
    ).toBe("部分完成：新增 6 个节点、6 条连线；03–06 还没展开。");

    // 3. Intent drift: expand_children with created=0, updated=7
    expect(
      buildHonestTurnFactSummary(
        {
          createdNodes: 0,
          updatedNodes: 7,
          deletedNodes: 0,
          createdEdges: 0,
          deletedEdges: 0,
          skippedOps: 0,
          stepsCompleted: 2,
          intentDriftDetected: true,
        },
        { status: "completed", intent: "expand_children", stopReason: "intent_drift" },
      ),
    ).toBe("没有新增节点。只更新了 7 个节点的正文。");

    // 4. Aborted mid-loop
    expect(
      buildHonestTurnFactSummary(
        {
          createdNodes: 3,
          updatedNodes: 0,
          deletedNodes: 0,
          createdEdges: 3,
          deletedEdges: 0,
          skippedOps: 0,
          stepsCompleted: 1,
        },
        { status: "aborted", intent: "expand_children", stopReason: "aborted" },
      ),
    ).toBe("已停止：前 1 步已生效，新增 3 个节点、3 条连线。");

    // 5. Model supplement filter strips numeric/Chinese count claims and keeps concise non-numeric explanation
    const zeroCreateSummary = {
      createdNodes: 0,
      updatedNodes: 7,
      deletedNodes: 0,
      createdEdges: 0,
      deletedEdges: 0,
      skippedOps: 0,
      truncated: false,
    };
    expect(
      sanitizeModelSupplement(
        "已把七个模块各扩为 2–3 个知识节点并补齐 6 条连线！核心思路是先收敛契约边界。",
        zeroCreateSummary,
      ),
    ).toBe("核心思路是先收敛契约边界。");
    expect(sanitizeModelSupplement("已新增了 7 个节点和 12 条连线。", zeroCreateSummary)).toBe("");
    // Pure Q&A preserves numbers verbatim
    expect(
      sanitizeModelSupplement("答案有 3 个关键原因。", zeroCreateSummary, { isPureQa: true }),
    ).toBe("答案有 3 个关键原因。");

    // 6. Suggested next actions: at most 2, at most 1 primary
    const snapEmptyBodies = makeSevenModuleSnapshot({ emptyBodies: true });
    const actionsPartial = deriveSuggestedNextActions(
      {
        createdNodes: 6,
        skippedOps: 1,
        truncated: true,
        intentDriftDetected: false,
        remainingTargets: [
          { nodeId: "n-mod-4", title: "04 | 行动执行" },
          { nodeId: "n-mod-5", title: "05 | 反馈与校验" },
        ],
      },
      snapEmptyBodies,
      { intent: "expand_children" },
    );
    expect(actionsPartial).toHaveLength(2);
    expect(actionsPartial[0]?.kind).toBe("continue_expand");
    expect(actionsPartial[0]?.primary).toBe(true);
    expect(actionsPartial[0]?.label).toBe("继续展开 04–05");
    expect(actionsPartial[1]?.kind).toBe("retry_failed");
    expect(actionsPartial[1]?.primary).toBe(false);

    // All L1 expanded to depth >= 2 with non-empty bodies & 0 cross-links -> suggests add_cross_links
    const snapExpanded = makeSevenModuleSnapshot({ emptyBodies: false, withChildren: true });
    const actionsCross = deriveSuggestedNextActions(
      {
        createdNodes: 14,
        skippedOps: 0,
        truncated: false,
        intentDriftDetected: false,
        remainingTargets: [],
      },
      snapExpanded,
      { crossLinkCount: 0, intent: "expand_children" },
    );
    expect(actionsCross).toHaveLength(1);
    expect(actionsCross[0]?.kind).toBe("add_cross_links");
    expect(actionsCross[0]?.primary).toBe(false);

    // Step summary record builds accurate reason codes
    const stepRec = buildStepSummaryRecord({
      step: 1,
      id: "step-1",
      goal: "展开 01–03",
      targetNodeIds: ["n-mod-1", "n-mod-2"],
      outcome: {
        createdNodes: 2,
        updatedNodes: 0,
        createdEdges: 2,
        deletedNodes: 0,
        skippedOps: 1,
        finishReason: "length",
      },
    });
    expect(stepRec.status).toBe("partial");
    expect(stepRec.reasonCode).toBe("truncated");
  });
});
