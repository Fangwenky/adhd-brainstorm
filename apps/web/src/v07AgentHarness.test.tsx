import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type BrainstormAppliedSummary,
  type BrainstormSuggestedAction,
  type CanvasEdge,
  type CanvasNode,
  createCanvasEdge,
  createChatMessage,
  createNoteNode,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { chatMessageToSyncInput } from "./adapters/storage.js";
import {
  BrainstormChatPanel,
  type BrainstormChatPanelProps,
  type BrainstormLiveStreamState,
  CHAT_CHIP_USER_MSG_IDS_KEY,
} from "./components/BrainstormChatPanel.js";
import { NoteCard } from "./components/NoteCard.js";
import { UnifiedRightPanel, type UnifiedRightPanelProps } from "./components/UnifiedRightPanel.js";
import { createDemoDataset } from "./data/demoDataset.js";
import { seedDemoDatasetIntoStorage } from "./persistence/spatialPersistence.js";
import type { BrainstormController } from "./stream/brainstormController.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new Error("offline");
  }) as unknown as typeof fetch;
}

function makeChatPanelProps(
  overrides: Partial<BrainstormChatPanelProps> = {},
): BrainstormChatPanelProps {
  return {
    workspaceId: "ws-v07",
    nodes: [],
    edges: [],
    messages: [],
    streamingState: null,
    selectedNode: null,
    pinnedFocusNodeId: null,
    onClearFocusNode: vi.fn(),
    availableModels: [{ profileId: "p1", name: "MiniMax", model: "MiniMax-M3.1-Flash" }],
    selectedProfileId: "p1",
    selectedModel: "MiniMax-M3.1-Flash",
    onSelectModel: vi.fn(),
    onOpenModelSettings: vi.fn(),
    draftText: "",
    onDraftChange: vi.fn(),
    referencedNodeIds: [],
    onReferencedNodeIdsChange: vi.fn(),
    isMobile: false,
    compactMobileMode: false,
    canUndoMessage: () => true,
    canRedoMessage: () => false,
    onSendMessage: vi.fn(() => true),
    onStopStreaming: vi.fn(),
    onRetryTurn: vi.fn(),
    onUndoMessage: vi.fn(),
    onRedoMessage: vi.fn(),
    onLocateNode: vi.fn(),
    onLocateNodes: vi.fn(),
    onOpenCard: vi.fn(),
    ...overrides,
  };
}

function makeDetailPanelProps(
  overrides: Partial<UnifiedRightPanelProps> = {},
): UnifiedRightPanelProps {
  return {
    node: null,
    panelOpen: true,
    panelMode: "card",
    activeTab: "detail",
    detailEditing: "none",
    canvasEditingThisNode: false,
    anchors: [],
    contextCrossLinkNodes: [],
    availableModels: [],
    activeTableCell: null,
    tableStreaming: false,
    tableAiError: null,
    lossyConversionHint: false,
    hasPreviousAiVersion: false,
    onSelectTab: vi.fn(),
    onChangeDetailEditing: vi.fn(),
    onSwitchFromCanvasToPanelEdit: vi.fn(),
    onClose: vi.fn(),
    onLocateCard: vi.fn(),
    onEnterCanvasEdit: vi.fn(),
    onToggleRoot: vi.fn(),
    onConvertKind: vi.fn(),
    onSwitchAiModel: vi.fn(),
    onUpdateNote: vi.fn(),
    onUpdateUserPrompt: vi.fn(),
    onUpdateAiAnswer: vi.fn(),
    onUpdateKeyPoints: vi.fn(),
    onExtractKeyPoints: vi.fn(),
    onAskAi: vi.fn(),
    onAbortStream: vi.fn(),
    onRetryAi: vi.fn(),
    onForkWithModel: vi.fn(),
    onRestorePreviousAiVersion: vi.fn(),
    onDeleteAiAnswer: vi.fn(),
    onSubmitFollowUp: vi.fn(),
    onUpdateTable: vi.fn(),
    onGenerateTableWithAi: vi.fn(),
    onAbortTableStream: vi.fn(),
    onUpdateTimelineHeader: vi.fn(),
    onUpdateTimelineRange: vi.fn(),
    onUpdateTimelineLane: vi.fn(),
    onToggleTaskStatus: vi.fn(),
    onAddTimelineTask: vi.fn(),
    onJumpToNode: vi.fn(),
    onHighlightEdge: vi.fn(),
    onDeleteNode: vi.fn(),
    ...overrides,
  };
}

function buildAgentHarnessTree(): { nodes: CanvasNode[]; edges: CanvasEdge[] } {
  const root = createNoteNode({
    id: "n-root",
    workspaceId: "ws-v07",
    title: "Agent Harness 设计拆解",
    content: "主路径与横切控制面的完整架构拆解。".repeat(12),
    isRoot: true,
    x: 0,
    y: 0,
    aiMeta: {
      providerId: "p1",
      model: "MiniMax-M3.1-Flash",
      status: "completed",
      timestampLabel: "20:10",
      keyPoints: ["主路径：契约→上下文→决策→行动→反馈→收敛", "横切：编排、安全、观测、评估"],
      keyPointsSource: "stream",
    },
    createdAt: 1000,
    updatedAt: 1000,
  });

  const moduleDefs = [
    { id: "n-m1", title: "01 任务契约", expanded: true },
    { id: "n-m2", title: "02 上下文装配", expanded: true },
    { id: "n-m3", title: "03 决策与规划", expanded: false },
    { id: "n-m4", title: "04 行动执行", expanded: false },
    { id: "n-m5", title: "05 反馈与校验", expanded: false },
    { id: "n-m6", title: "06 收敛与终止", expanded: false },
  ];

  const nodes: CanvasNode[] = [root];
  const edges: CanvasEdge[] = [];

  for (const [i, def] of moduleDefs.entries()) {
    const mod = createNoteNode({
      id: def.id,
      workspaceId: "ws-v07",
      parentId: root.id,
      title: def.title,
      content: `${def.title} 的核心机制与工程约束说明。`.repeat(10),
      x: 340,
      y: i * 160,
      aiMeta: {
        providerId: "p1",
        model: "MiniMax-M3.1-Flash",
        status: "completed",
        timestampLabel: "20:13",
        keyPoints: ["输入：目标、环境、约束", "失败策略：澄清、拒绝、降级"],
        keyPointsSource: "stream",
      },
      createdAt: 1100 + i * 10,
      updatedAt: 1100 + i * 10,
    });
    nodes.push(mod);
    edges.push(
      createCanvasEdge({
        id: `e-root-${def.id}`,
        workspaceId: "ws-v07",
        sourceNodeId: root.id,
        targetNodeId: def.id,
        kind: "branch",
        createdAt: 1100 + i * 10,
        updatedAt: 1100 + i * 10,
      }),
    );

    if (def.expanded) {
      const child = createNoteNode({
        id: `${def.id}-c1`,
        workspaceId: "ws-v07",
        parentId: def.id,
        title: `${def.title} 子节点`,
        content: "简短正文",
        x: 680,
        y: i * 160,
        aiMeta: {
          providerId: "p1",
          model: "MiniMax-M3.1-Flash",
          status: "completed",
          timestampLabel: "",
          keyPoints: ["子要点一", "子要点二"],
          keyPointsSource: "stream",
        },
        createdAt: 1200 + i * 10,
        updatedAt: 1200 + i * 10,
      });
      nodes.push(child);
      edges.push(
        createCanvasEdge({
          id: `e-${def.id}-c1`,
          workspaceId: "ws-v07",
          sourceNodeId: def.id,
          targetNodeId: child.id,
          kind: "branch",
          createdAt: 1200 + i * 10,
          updatedAt: 1200 + i * 10,
        }),
      );
    }
  }

  return { nodes, edges };
}

function ControlledContextHarness({
  wsId,
  nodes,
  edges,
  onLocateNode,
  onContextPopoverOpenChange,
  inert = false,
}: {
  readonly wsId: string;
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
  readonly onLocateNode: (nodeId: string) => void;
  readonly onContextPopoverOpenChange: (open: boolean) => void;
  readonly inert?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [refs, setRefs] = useState<readonly string[]>([]);
  return (
    <BrainstormChatPanel
      {...makeChatPanelProps({
        workspaceId: wsId,
        nodes,
        edges,
        messages: [
          createChatMessage({
            id: "m-c1",
            workspaceId: wsId,
            role: "user",
            content: "hi",
            createdAt: 1000,
            updatedAt: 1000,
          }),
        ],
        draftText: draft,
        onDraftChange: setDraft,
        referencedNodeIds: refs,
        onReferencedNodeIdsChange: setRefs,
        onLocateNode,
        onContextPopoverOpenChange,
        inert,
      })}
    />
  );
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-kb-open");
  document.documentElement.classList.remove("reduced-motion");
  window.localStorage.clear();
});

describe("ADHD-Brainstorm v0.7-M3 Agent Harness UI & Knowledge Cards", () => {
  it("[1] reproduces owner Turn-3 screenshot: fact-first '没有新增节点。' + merged content-update receipt + retry chip, hides raw model draft during streaming, and falls back smoothly for legacy messages", () => {
    const { nodes, edges } = buildAgentHarnessTree();
    const extraMod = createNoteNode({
      id: "n-m7",
      workspaceId: "ws-v07",
      parentId: "n-root",
      title: "07 横切控制面",
      content: "横切编排与安全策略",
      createdAt: 1180,
      updatedAt: 1180,
    });
    const allNodes = [...nodes, extraMod];
    const updatedModules = allNodes.filter((n) => n.parentId === "n-root");

    const turn3Summary: BrainstormAppliedSummary = {
      createdNodes: 0,
      updatedNodes: 7,
      deletedNodes: 0,
      createdEdges: 0,
      deletedEdges: 0,
      skippedOps: 0,
      entries: updatedModules.map((m) => ({
        symbol: "↻" as const,
        description: `${m.title}（内容）`,
        nodeId: m.id,
      })),
      affectedNodeIds: updatedModules.map((m) => m.id),
      skipped: [],
      stepsCompleted: 1,
      stepsPlanned: 1,
      truncated: false,
      intentDriftDetected: true,
      factSummary: "没有新增节点。只更新了 7 个节点的正文。",
      honestSupplement: "模型本轮仅补充了既有模块的正文内容。",
      stepSummaries: [
        {
          step: 1,
          goal: "展开 01–07",
          status: "partial",
          reasonCode: "intent_drift",
          reasonText: "仅更新了 7 个节点，未新增子节点",
          createdNodes: 0,
          updatedNodes: 7,
          createdEdges: 0,
          skippedOps: 0,
          finishReason: "stop",
        },
      ],
      suggestedNextActions: [
        {
          kind: "retry_failed",
          label: "重试未完成项",
          prompt: "请重试上一轮未完成项",
          primary: true,
          targetNodeIds: updatedModules.map((m) => m.id),
        },
      ],
    };

    const legacyMsg = createChatMessage({
      id: "m-legacy-ai",
      workspaceId: "ws-v07",
      role: "assistant",
      content: "这是一条 v0.6 旧对话回复（没有 factSummary）。",
      appliedSummaryJson: null,
      createdAt: 1000,
      updatedAt: 1000,
    });
    const userMsg = createChatMessage({
      id: "m-u3",
      workspaceId: "ws-v07",
      role: "user",
      content: "将每个模块都不断展开，展开成全面的知识图谱",
      createdAt: 2000,
      updatedAt: 2000,
    });
    const aiTurn3Msg = createChatMessage({
      id: "m-a3",
      workspaceId: "ws-v07",
      role: "assistant",
      content: "已把七个模块各扩为 2–3 个知识节点（旧自由文本不应替代事实句）",
      appliedSummaryJson: JSON.stringify(turn3Summary),
      createdAt: 2005,
      updatedAt: 2005,
    });

    const onLocateNode = vi.fn();
    const { container, rerender } = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes: allNodes,
          edges,
          messages: [legacyMsg, userMsg, aiTurn3Msg],
          onLocateNode,
        })}
      />,
    );

    // 1. Legacy message falls back to message.content smoothly
    expect(container.querySelector('[data-chat-msg-id="m-legacy-ai"]')?.textContent).toContain(
      "这是一条 v0.6 旧对话回复",
    );

    // 2. Fact-first sentence with bold leading status phrase + muted honestSupplement
    const turn3El = container.querySelector('[data-chat-msg-id="m-a3"]') as HTMLElement;
    const factEl = turn3El.querySelector('[data-chat-fact-summary="true"]');
    expect(factEl?.textContent).toBe("没有新增节点。只更新了 7 个节点的正文。");
    expect(factEl?.querySelector(".chat-msg__fact-prefix")?.textContent).toBe("没有新增节点。");
    expect(turn3El.querySelector('[data-chat-honest-supplement="true"]')?.textContent).toBe(
      "模型本轮仅补充了既有模块的正文内容。",
    );
    // Unverified raw content is NEVER rendered instead of factSummary
    expect(turn3El.textContent).not.toContain("已把七个模块各扩为 2–3 个知识节点");

    // 3. Merged content-update receipt compresses 7 rows into 1 compact line with clickable node names & expand toggle
    const mergedRow = turn3El.querySelector('[data-receipt-merged-updates="true"]');
    expect(mergedRow).not.toBeNull();
    expect(mergedRow?.textContent).toContain("7 个节点补充了正文：");
    const firstModBtn = mergedRow?.querySelector<HTMLButtonElement>(
      '[data-receipt-node-id="n-m1"]',
    );
    expect(firstModBtn?.textContent).toBe("01 任务契约");
    fireEvent.click(firstModBtn as HTMLButtonElement);
    expect(onLocateNode).toHaveBeenCalledWith("n-m1");
    // Compact inline preview shows 3 + expand toggle; clicking reveals all 7
    const expandMergedBtn = mergedRow?.querySelector<HTMLButtonElement>(
      '[data-receipt-merged-expand="m-a3"]',
    );
    expect(expandMergedBtn?.textContent).toContain("其余 4 个");
    fireEvent.click(expandMergedBtn as HTMLButtonElement);
    expect(mergedRow?.querySelector('[data-receipt-node-id="n-m7"]')?.textContent).toBe(
      "07 横切控制面",
    );

    // 4. Retry chip appears below latest assistant message
    const retryChip = turn3El.querySelector('[data-chat-next-chip="retry_failed"]');
    expect(retryChip?.textContent).toBe("重试未完成项");

    // 5. While streaming, raw unverified model text draft is strictly hidden!
    const liveStream: BrainstormLiveStreamState = {
      turnId: "turn-live-1",
      userMessageId: "m-u4",
      assistantMessageId: "m-a4",
      userContent: "继续展开",
      userReferencedNodeIds: [],
      chatText: "我吹牛已经新增了 100 个节点和 200 条连线！",
      appliedOpsCount: 1,
      totalOpsSeen: 2,
      status: "streaming",
      summary: null,
      stepsPlanned: 2,
      currentStep: 1,
      steps: [
        {
          step: 1,
          id: "step-1",
          goal: "展开 03、04",
          status: "running",
          targetNodeIds: ["n-m3", "n-m4"],
          createdNodes: 2,
          updatedNodes: 0,
          createdEdges: 2,
          skippedOps: 0,
        },
        {
          step: 2,
          id: "step-2",
          goal: "展开 05、06",
          status: "pending",
          targetNodeIds: ["n-m5", "n-m6"],
          createdNodes: 0,
          updatedNodes: 0,
          createdEdges: 0,
          skippedOps: 0,
        },
      ],
    };

    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes: allNodes,
          edges,
          messages: [legacyMsg, userMsg, aiTurn3Msg],
          streamingState: liveStream,
        })}
      />,
    );

    const streamingEl = container.querySelector('[data-chat-streaming="true"]') as HTMLElement;
    expect(streamingEl).not.toBeNull();
    expect(streamingEl.textContent).not.toContain("我吹牛已经新增了 100 个节点");
    expect(streamingEl.querySelectorAll("[data-chat-step-card]").length).toBe(1);
    expect(streamingEl.textContent).toContain("步骤 1 / 2");
    expect(streamingEl.textContent).toContain("+2");
  });

  it("[2] renders single in-place monochrome step card across live updates, stop button, truncation/lock reasons, auto-collapse on next turn, and default-collapsed multi-step receipt with warning", () => {
    const { nodes, edges } = buildAgentHarnessTree();
    const onStopStreaming = vi.fn();

    const multiStepSummary: BrainstormAppliedSummary = {
      createdNodes: 6,
      updatedNodes: 0,
      deletedNodes: 0,
      createdEdges: 6,
      deletedEdges: 0,
      skippedOps: 2,
      entries: [
        { symbol: "+", description: "输入与目标", nodeId: "n-m1-c1" },
        { symbol: "+", description: "来源分层", nodeId: "n-m2-c1" },
      ],
      affectedNodeIds: ["n-m1-c1", "n-m2-c1"],
      skipped: [{ reason: "busy", targetId: "n-m4" }],
      stepsCompleted: 2,
      stepsPlanned: 3,
      truncated: true,
      factSummary: "部分完成：新增 6 个节点、6 条连线；03–06 还没展开。",
      honestSupplement: "第 3 步输出被截断，已重试一次仍不完整。",
      stepSummaries: [
        {
          step: 1,
          id: "step-1",
          goal: "展开 01 任务契约",
          status: "done",
          createdNodes: 3,
          updatedNodes: 0,
          createdEdges: 3,
          skippedOps: 0,
          finishReason: "stop",
        },
        {
          step: 2,
          id: "step-2",
          goal: "展开 02 上下文装配",
          status: "skipped",
          reasonCode: "busy",
          reasonText: "节点被你锁定",
          createdNodes: 0,
          updatedNodes: 0,
          createdEdges: 0,
          skippedOps: 1,
          finishReason: "stop",
        },
        {
          step: 3,
          id: "step-3",
          goal: "展开 03–06",
          status: "partial",
          reasonCode: "truncated",
          reasonText: "输出被截断 · 0 / 4 生效",
          createdNodes: 0,
          updatedNodes: 0,
          createdEdges: 0,
          skippedOps: 1,
          finishReason: "length",
        },
      ],
    };

    const msg1 = createChatMessage({
      id: "m-ai-multi-1",
      workspaceId: "ws-v07",
      role: "assistant",
      content: multiStepSummary.factSummary ?? "",
      appliedSummaryJson: JSON.stringify(multiStepSummary),
      createdAt: 3000,
      updatedAt: 3000,
    });

    const { container, rerender } = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [msg1],
          onStopStreaming,
        })}
      />,
    );

    // 1. Completed step card: header shows "执行步骤 2 / 3 完成" and defaults expanded once
    const stepCard = container.querySelector('[data-chat-step-card="m-ai-multi-1"]') as HTMLElement;
    expect(stepCard).not.toBeNull();
    expect(stepCard.getAttribute("data-step-card-expanded")).toBe("true");
    expect(stepCard.textContent).toContain("执行步骤");
    expect(stepCard.textContent).toContain("2 / 3 完成");
    expect(stepCard.querySelector('[data-step-status="done"]')).not.toBeNull();
    expect(stepCard.querySelector('[data-step-status="skipped"]')).not.toBeNull();
    expect(stepCard.querySelector('[data-step-status="partial"]')).not.toBeNull();
    expect(stepCard.querySelector('[data-step-reason="1"]')).toBeNull();
    expect(stepCard.querySelector('[data-step-reason="2"]')?.textContent).toBe("节点被你锁定");
    expect(stepCard.querySelector('[data-step-reason="3"]')?.textContent).toBe(
      "输出被截断 · 0 / 4 生效",
    );

    // 2. Multi-step receipt defaults collapsed with stats + warning + expand toggle
    const receipt = container.querySelector('[data-chat-receipt="m-ai-multi-1"]') as HTMLElement;
    expect(receipt.getAttribute("data-receipt-multistep")).toBe("true");
    expect(receipt.getAttribute("data-receipt-expanded")).toBe("false");
    expect(receipt.querySelector(".chat-receipt__list")).toBeNull();
    expect(receipt.querySelector('[data-receipt-warning="true"]')?.textContent).toContain(
      "输出被截断",
    );
    expect(receipt.querySelector('[data-receipt-warning="true"]')?.textContent).toContain(
      "2 项操作被跳过",
    );
    expect(receipt.querySelector('[data-receipt-warning="true"]')?.textContent).toContain(
      "节点被你锁定",
    );

    // Clicking expand reveals the diff entries
    fireEvent.click(receipt.querySelector('[data-receipt-toggle="m-ai-multi-1"]') as HTMLElement);
    expect(receipt.getAttribute("data-receipt-expanded")).toBe("true");
    expect(receipt.querySelector(".chat-receipt__list")).not.toBeNull();

    // 3. When a new turn starts streaming, previous step card auto-collapses and new live card shows Stop button
    const nextLiveStream: BrainstormLiveStreamState = {
      turnId: "turn-2",
      userMessageId: "m-u-next",
      assistantMessageId: "m-ai-next",
      userContent: "继续展开 03–06",
      userReferencedNodeIds: [],
      chatText: "",
      appliedOpsCount: 0,
      totalOpsSeen: 0,
      status: "streaming",
      summary: null,
      stepsPlanned: 2,
      currentStep: 1,
      steps: [
        {
          step: 1,
          id: "step-1",
          goal: "展开 03、04",
          status: "running",
          targetNodeIds: ["n-m3", "n-m4"],
          createdNodes: 1,
          updatedNodes: 0,
          createdEdges: 1,
          skippedOps: 0,
        },
        {
          step: 2,
          id: "step-2",
          goal: "展开 05、06",
          status: "pending",
          targetNodeIds: ["n-m5", "n-m6"],
          createdNodes: 0,
          updatedNodes: 0,
          createdEdges: 0,
          skippedOps: 0,
        },
      ],
    };

    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [msg1],
          streamingState: nextLiveStream,
          onStopStreaming,
        })}
      />,
    );

    // Previous step card auto-collapsed!
    expect(
      container
        .querySelector('[data-chat-step-card="m-ai-multi-1"]')
        ?.getAttribute("data-step-card-expanded"),
    ).toBe("false");
    // User can still manually re-expand the previous step card
    fireEvent.click(
      container.querySelector('[data-step-toggle="m-ai-multi-1"]') as HTMLButtonElement,
    );
    expect(
      container
        .querySelector('[data-chat-step-card="m-ai-multi-1"]')
        ?.getAttribute("data-step-card-expanded"),
    ).toBe("true");

    // Live step card renders single in-place block with running/pending glyphs & working Stop button
    const liveCard = container.querySelector('[data-chat-step-card="live-turn-2"]') as HTMLElement;
    expect(liveCard).not.toBeNull();
    expect(liveCard.querySelector('[data-step-status="running"]')).not.toBeNull();
    expect(liveCard.querySelector('[data-step-status="pending"]')).not.toBeNull();
    fireEvent.click(liveCard.querySelector('[data-step-stop-btn="true"]') as HTMLButtonElement);
    expect(onStopStreaming).toHaveBeenCalledTimes(1);
  });

  it("[3] renders max 2 next-step chips (at most 1 primary), previews dashed outline on canvas nodes on hover/focus and clears on leave/blur/click, and sends outlined chip user bubble routing cleanly to controller", async () => {
    const { nodes, edges } = buildAgentHarnessTree();

    const suggestedActions: BrainstormSuggestedAction[] = [
      {
        kind: "continue_expand",
        label: "继续展开 03–06",
        prompt: "继续展开 03–06",
        primary: true,
        targetNodeIds: ["n-m3", "n-m4", "n-m5", "n-m6", "n-deleted-stale"],
      },
      {
        kind: "fill_content",
        label: "给已展开节点补正文",
        prompt: "给已展开节点补正文",
        primary: true, // Even if backend flags 2 primary, UI enforces max 1 primary!
        targetNodeIds: ["n-m1-c1"],
      },
      {
        kind: "add_cross_links",
        label: "第三颗不应出现",
        prompt: "补齐跨分支关系",
        primary: false,
      },
    ];

    const summary: BrainstormAppliedSummary = {
      createdNodes: 2,
      updatedNodes: 0,
      deletedNodes: 0,
      createdEdges: 2,
      deletedEdges: 0,
      skippedOps: 0,
      entries: [],
      affectedNodeIds: ["n-m1-c1", "n-m2-c1"],
      skipped: [],
      remainingTargets: [
        { nodeId: "n-m3", title: "03 决策与规划" },
        { nodeId: "n-m4", title: "04 行动执行" },
      ],
      factSummary: "部分完成：新增 2 个节点、2 条连线；03–06 还没展开。",
      suggestedNextActions: suggestedActions,
    };

    const msg = createChatMessage({
      id: "m-ai-chips",
      workspaceId: "ws-v07",
      role: "assistant",
      content: summary.factSummary ?? "",
      appliedSummaryJson: JSON.stringify(summary),
      createdAt: 4000,
      updatedAt: 4000,
    });

    const onPreviewTargetNodes = vi.fn();
    const onExecuteNextAction = vi.fn(() => true);

    const { container, rerender } = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [msg],
          onPreviewTargetNodes,
          onExecuteNextAction,
        })}
      />,
    );

    // 1. At most 2 chips rendered, at most 1 primary solid
    const chips = container.querySelectorAll<HTMLButtonElement>("[data-chat-next-chip]");
    expect(chips).toHaveLength(2);
    expect(chips[0]?.getAttribute("data-chat-next-primary")).toBe("true");
    expect(chips[1]?.getAttribute("data-chat-next-primary")).toBe("false");
    expect(container.textContent).not.toContain("第三颗不应出现");

    // 2. Hover & focus emit ONLY active (non-deleted) targetNodeIds; leave & blur clear immediately
    const chip0 = chips[0];
    const chip1 = chips[1];
    if (!chip0 || !chip1) throw new Error("Expected 2 chips");
    fireEvent.mouseEnter(chip0);
    expect(onPreviewTargetNodes).toHaveBeenLastCalledWith(["n-m3", "n-m4", "n-m5", "n-m6"]);
    fireEvent.mouseLeave(chip0);
    expect(onPreviewTargetNodes).toHaveBeenLastCalledWith([]);

    fireEvent.focus(chip1);
    expect(onPreviewTargetNodes).toHaveBeenLastCalledWith(["n-m1-c1"]);
    fireEvent.blur(chip1);
    expect(onPreviewTargetNodes).toHaveBeenLastCalledWith([]);

    // 3. Rapid double-click deduplicates dispatch & clears preview
    fireEvent.click(chip0);
    fireEvent.click(chip0);
    expect(onExecuteNextAction).toHaveBeenCalledTimes(1);
    expect(onExecuteNextAction).toHaveBeenCalledWith(
      suggestedActions[0],
      expect.objectContaining({ factSummary: summary.factSummary }),
      "m-ai-chips",
    );

    // 4. Outlined user bubble style for chip-triggered messages
    const chipUserMsg = createChatMessage({
      id: "m-u-chip",
      workspaceId: "ws-v07",
      role: "user",
      content: "继续展开 03–06",
      createdAt: 4100,
      updatedAt: 4100,
    });
    const manualUserMsg = createChatMessage({
      id: "m-u-manual",
      workspaceId: "ws-v07",
      role: "user",
      content: "手动输入的想法",
      createdAt: 4050,
      updatedAt: 4050,
    });
    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [manualUserMsg, msg, chipUserMsg],
          chipTriggeredUserMsgIds: new Set(["m-u-chip"]),
        })}
      />,
    );
    expect(
      container
        .querySelector('[data-chat-msg-id="m-u-manual"] [data-chat-bubble-style]')
        ?.getAttribute("data-chat-bubble-style"),
    ).toBe("solid");
    expect(
      container
        .querySelector('[data-chat-msg-id="m-u-chip"] [data-chat-bubble-style]')
        ?.getAttribute("data-chat-bubble-style"),
    ).toBe("outlined-chip");

    // 5. End-to-end App test: hovering chip sets dashed preview on canvas NoteCard & clicking routes to controller.continueRemainingTargets!
    const storage = new MemoryStorage({ clientId: "v07-chip-e2e" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    const controllerBox: { current: BrainstormController | null } = { current: null };

    // Seed an assistant message with suggestedNextActions on ws-hub-0
    await storage.saveChatMessage(
      chatMessageToSyncInput(
        createChatMessage({
          id: "e2e-u1",
          workspaceId: "ws-hub-0",
          role: "user",
          content: "展开全部模块",
          referencedNodeIds: [],
          createdAt: 5000,
          updatedAt: 5000,
        }),
      ),
    );
    await storage.saveChatMessage(
      chatMessageToSyncInput(
        createChatMessage({
          id: "e2e-a1",
          workspaceId: "ws-hub-0",
          role: "assistant",
          content: "部分完成：新增 1 个节点；B 还没展开。",
          opsJson: null,
          referencedNodeIds: [],
          appliedSummaryJson: JSON.stringify({
            createdNodes: 1,
            updatedNodes: 0,
            deletedNodes: 0,
            createdEdges: 1,
            deletedEdges: 0,
            skippedOps: 0,
            entries: [{ symbol: "+", description: "A", nodeId: "A" }],
            affectedNodeIds: ["A"],
            skipped: [],
            remainingTargets: [{ nodeId: "B", title: "B" }],
            factSummary: "部分完成：新增 1 个节点；B 还没展开。",
            suggestedNextActions: [
              {
                kind: "continue_expand",
                label: "继续展开 B",
                prompt: "继续展开 B",
                primary: true,
                targetNodeIds: ["B"],
              },
            ],
          }),
          model: "demo-brainstorm-v06",
          createdAt: 5005,
          updatedAt: 5005,
        }),
      ),
    );

    cleanup();
    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(ctrl) => {
          controllerBox.current = ctrl;
        }}
      />,
    );

    const chatToggle = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-brainstorm-launch-btn="true"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(chatToggle);

    const continueChip = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        '[data-chat-next-chip="continue_expand"]',
      );
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });

    // Hovering chip adds dashed preview attribute to card B on canvas; leaving clears it immediately!
    fireEvent.mouseEnter(continueChip);
    await waitFor(() => {
      expect(
        document.querySelector('[data-node-id="B"]')?.getAttribute("data-preview-target"),
      ).toBe("true");
    });
    fireEvent.mouseLeave(continueChip);
    await waitFor(() => {
      expect(
        document.querySelector('[data-node-id="B"]')?.getAttribute("data-preview-target"),
      ).toBeNull();
    });

    // Clicking chip routes directly to controller.continueRemainingTargets!
    const ctrl = controllerBox.current;
    expect(ctrl).not.toBeNull();
    if (!ctrl) throw new Error("Expected BrainstormController instance");
    const continueSpy = vi.spyOn(ctrl, "continueRemainingTargets");
    fireEvent.click(continueChip);
    expect(continueSpy).toHaveBeenCalledTimes(1);
    expect(continueSpy.mock.calls[0]?.[0].remainingTargets[0]?.nodeId).toBe("B");
  });

  it("[4] opens portaled 'Agent 这一轮看到的' context popover with depth dots, module click fly+mention+close, and closes on outside/Escape/workspace-switch/inert/mutual-exclusion with @ mention", () => {
    const { nodes, edges } = buildAgentHarnessTree();
    const onLocateNode = vi.fn();
    const onContextPopoverOpenChange = vi.fn();

    const { container, rerender } = render(
      <ControlledContextHarness
        wsId="ws-v07"
        nodes={nodes}
        edges={edges}
        onLocateNode={onLocateNode}
        onContextPopoverOpenChange={onContextPopoverOpenChange}
      />,
    );

    const trigger = container.querySelector<HTMLButtonElement>(
      '[data-chat-context-trigger="true"]',
    ) as HTMLButtonElement;
    expect(trigger).not.toBeNull();
    expect(trigger.textContent).toContain("聚焦 Agent Harness 设计拆解 · 已展开 2 / 6 个模块");

    // 1. Click opens Portal in document.body
    fireEvent.click(trigger);
    const popover = document.body.querySelector<HTMLElement>('[data-chat-context-popover="true"]');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain("Agent 这一轮看到的");
    expect(popover?.textContent).toContain("聚焦节点及其下两层 · 9 个节点 · 最近 1 条消息");
    expect(onContextPopoverOpenChange).toHaveBeenLastCalledWith(true);

    // Depth indicators: 01 expanded (2 dots), 03 leaf (1 dot)
    const mod1Btn = popover?.querySelector<HTMLButtonElement>('[data-context-module-id="n-m1"]');
    const mod3Btn = popover?.querySelector<HTMLButtonElement>('[data-context-module-id="n-m3"]');
    expect(mod1Btn?.getAttribute("data-context-module-depth")).toBe("2");
    expect(mod1Btn?.querySelectorAll(".brainstorm-context-popover__dot.is-filled")).toHaveLength(2);
    expect(mod3Btn?.getAttribute("data-context-module-depth")).toBe("1");
    expect(mod3Btn?.querySelectorAll(".brainstorm-context-popover__dot.is-filled")).toHaveLength(1);

    // 2. Click module flies camera, inserts @<title> into composer, and closes popover
    fireEvent.click(mod3Btn as HTMLButtonElement);
    expect(onLocateNode).toHaveBeenCalledWith("n-m3");
    const textarea = container.querySelector<HTMLTextAreaElement>(
      '[data-brainstorm-input="true"]',
    ) as HTMLTextAreaElement;
    expect(textarea.value).toBe("@03 决策与规划 ");
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).toBeNull();

    // 3. Closes on Escape
    fireEvent.click(trigger);
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).toBeNull();

    // 4. Closes on outside pointerdown
    fireEvent.click(trigger);
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).not.toBeNull();
    fireEvent.pointerDown(document.body);
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).toBeNull();

    // 5. Mutual exclusion with @ mention menu: typing @ closes context popover
    fireEvent.click(trigger);
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).not.toBeNull();
    fireEvent.change(textarea, { target: { value: "@01", selectionStart: 3 } });
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).toBeNull();
    expect(document.body.querySelector('[data-chat-mention-menu="true"]')).not.toBeNull();

    // 6. Clicking context trigger closes @ mention menu
    fireEvent.click(trigger);
    expect(document.body.querySelector('[data-chat-mention-menu="true"]')).toBeNull();
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).not.toBeNull();

    // 7. Closes immediately on inert (e.g., AuthGateModal)
    rerender(
      <ControlledContextHarness
        wsId="ws-v07"
        nodes={nodes}
        edges={edges}
        onLocateNode={onLocateNode}
        onContextPopoverOpenChange={onContextPopoverOpenChange}
        inert={true}
      />,
    );
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).toBeNull();

    // 8. Closes immediately on workspace switch
    rerender(
      <ControlledContextHarness
        wsId="ws-v07"
        nodes={nodes}
        edges={edges}
        onLocateNode={onLocateNode}
        onContextPopoverOpenChange={onContextPopoverOpenChange}
        inert={false}
      />,
    );
    fireEvent.click(trigger);
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).not.toBeNull();
    rerender(
      <ControlledContextHarness
        wsId="ws-other"
        nodes={nodes}
        edges={edges}
        onLocateNode={onLocateNode}
        onContextPopoverOpenChange={onContextPopoverOpenChange}
        inert={false}
      />,
    );
    expect(document.body.querySelector('[data-chat-context-popover="true"]')).toBeNull();
  });

  it("[5] enforces card knowledge hierarchy (hides Brainstorm face meta, caps face keyPoints to 3, shows static '正文 · N 字' only when > 120 chars with keyPoints, preserves manual Ask AI meta, and jumps from Detail '第 N 轮生成' back to highlighted chat turn)", () => {
    const noop = vi.fn();

    // 1. Brainstorm-generated card with 5 keyPoints & 150-char body:
    //    no [data-note-meta], max 3 keyPoints on face, static '正文 · 150 字' shown
    const longBody = "任务契约定义输入边界与验收标准。".repeat(10); // 160 chars
    const brainstormLongCard = createNoteNode({
      id: "bs-long",
      workspaceId: "ws-v07",
      title: "01 任务契约",
      content: longBody,
      aiMeta: {
        providerId: "p1",
        model: "MiniMax-M3.1-Flash",
        status: "completed",
        timestampLabel: "20:13",
        keyPoints: ["要点 1", "要点 2", "要点 3", "要点 4", "要点 5"],
        keyPointsSource: "stream",
      },
    });
    const rLong = render(
      <NoteCard
        node={brainstormLongCard}
        selected={false}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateNote={noop}
        onRegisterElement={noop}
      />,
    );
    expect(rLong.container.querySelector("[data-note-meta]")).toBeNull();
    expect(rLong.container.querySelectorAll('[data-note-keypoints="true"] li')).toHaveLength(3);
    const bodyHint = rLong.container.querySelector('[data-note-body-hint="true"]');
    expect(bodyHint).not.toBeNull();
    expect(bodyHint?.tagName).toBe("DIV");
    expect(bodyHint?.textContent).toBe(`正文 · ${longBody.length} 字`);

    // 2. Brainstorm card with <= 120 chars body: NO '正文 · N 字'
    const shortBody = "短正文".repeat(20); // 60 chars
    const brainstormShortCard = createNoteNode({
      ...brainstormLongCard,
      id: "bs-short",
      content: shortBody,
    });
    const rShort = render(
      <NoteCard
        node={brainstormShortCard}
        selected={false}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateNote={noop}
        onRegisterElement={noop}
      />,
    );
    expect(rShort.container.querySelector('[data-note-body-hint="true"]')).toBeNull();

    // 3. Plain handwritten card with NO keyPoints and long body: preserves browse preview, NO '正文 · N 字'
    const plainCard = createNoteNode({
      id: "plain-long",
      workspaceId: "ws-v07",
      title: "手写长笔记",
      content: longBody,
    });
    const rPlain = render(
      <NoteCard
        node={plainCard}
        selected={false}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateNote={noop}
        onRegisterElement={noop}
      />,
    );
    expect(rPlain.container.querySelector('[data-note-browse="true"]')).not.toBeNull();
    expect(rPlain.container.querySelector('[data-note-body-hint="true"]')).toBeNull();

    // 4. Manual "Ask AI" card (has prompt): still displays [data-note-meta]
    const manualAiCard = createNoteNode({
      id: "manual-ai",
      workspaceId: "ws-v07",
      title: "手动问 AI 卡片",
      prompt: "帮我总结这段内容",
      content: longBody,
      aiMeta: {
        providerId: "p1",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "14:02",
        keyPoints: ["要点 A", "要点 B"],
        keyPointsSource: "stream",
      },
    });
    const rManual = render(
      <NoteCard
        node={manualAiCard}
        selected={false}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateNote={noop}
        onRegisterElement={noop}
      />,
    );
    expect(rManual.container.querySelector("[data-note-meta]")?.textContent).toContain(
      "claude-sonnet · 14:02",
    );

    // 5. Right panel Detail tab displays "MiniMax-M3.1-Flash · 20:13 · 第 3 轮生成" & clicking jumps back to chat
    const onJumpToChatMessage = vi.fn();
    const rDetail = render(
      <UnifiedRightPanel
        {...makeDetailPanelProps({
          node: brainstormLongCard,
          nodeChatProvenance: {
            messageId: "m-turn-3",
            turnNumber: 3,
            model: "MiniMax-M3.1-Flash",
            createdAt: 1700000000000,
          },
          onJumpToChatMessage,
        })}
      />,
    );
    const metaRow = rDetail.container.querySelector('[data-panel-meta-row="true"]');
    expect(metaRow?.textContent).toContain("MiniMax-M3.1-Flash");
    expect(metaRow?.textContent).toContain("20:13");
    const jumpBtn = rDetail.container.querySelector<HTMLButtonElement>(
      '[data-jump-to-chat-turn="3"]',
    );
    expect(jumpBtn?.textContent).toBe("第 3 轮生成");
    fireEvent.click(jumpBtn as HTMLButtonElement);
    expect(onJumpToChatMessage).toHaveBeenCalledWith("m-turn-3");

    // 6. BrainstormChatPanel highlights the jumped-to message when jumpToMessageRequest fires
    const targetMsg = createChatMessage({
      id: "m-turn-3",
      workspaceId: "ws-v07",
      role: "assistant",
      content: "完成：新增 3 个节点。",
      appliedSummaryJson: JSON.stringify({
        createdNodes: 3,
        updatedNodes: 0,
        deletedNodes: 0,
        createdEdges: 3,
        deletedEdges: 0,
        skippedOps: 0,
        entries: [],
        affectedNodeIds: ["bs-long"],
        skipped: [],
        factSummary: "完成：新增 3 个节点。",
      }),
      createdAt: 5000,
      updatedAt: 5000,
    });
    const rJump = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes: [brainstormLongCard],
          messages: [targetMsg],
          jumpToMessageRequest: { messageId: "m-turn-3", seq: 1 },
        })}
      />,
    );
    expect(
      rJump.container
        .querySelector('[data-chat-msg-id="m-turn-3"]')
        ?.getAttribute("data-chat-msg-highlighted"),
    ).toBe("true");
  });

  it("[6] adapts Android soft-keyboard compact mode (1-line step + stop while streaming; factSummary + primary chip when done; full view at 92dvh) and enforces monochrome / safety redlines", () => {
    const { nodes, edges } = buildAgentHarnessTree();
    const onStopStreaming = vi.fn();
    const onExecuteNextAction = vi.fn(() => true);

    const summary: BrainstormAppliedSummary = {
      createdNodes: 6,
      updatedNodes: 0,
      deletedNodes: 0,
      createdEdges: 6,
      deletedEdges: 0,
      skippedOps: 0,
      entries: [],
      affectedNodeIds: ["n-m1-c1"],
      skipped: [],
      factSummary: "部分完成：新增 6 个节点、6 条连线；03–06 还没展开。",
      suggestedNextActions: [
        {
          kind: "continue_expand",
          label: "继续展开 03–06",
          prompt: "继续展开 03–06",
          primary: true,
          targetNodeIds: ["n-m3", "n-m4", "n-m5", "n-m6"],
        },
        {
          kind: "fill_content",
          label: "给已展开节点补正文",
          prompt: "补正文",
          primary: false,
        },
      ],
    };
    const msg = createChatMessage({
      id: "m-mob-1",
      workspaceId: "ws-v07",
      role: "assistant",
      content: summary.factSummary ?? "",
      appliedSummaryJson: JSON.stringify(summary),
      createdAt: 6000,
      updatedAt: 6000,
    });

    const liveStream: BrainstormLiveStreamState = {
      turnId: "turn-mob",
      userMessageId: "m-mob-u",
      assistantMessageId: "m-mob-a",
      userContent: "继续展开 03–06",
      userReferencedNodeIds: [],
      chatText: "",
      appliedOpsCount: 1,
      totalOpsSeen: 1,
      status: "streaming",
      summary: null,
      stepsPlanned: 2,
      currentStep: 1,
      steps: [
        {
          step: 1,
          id: "step-1",
          goal: "展开 03、04",
          status: "running",
          targetNodeIds: ["n-m3", "n-m4"],
          createdNodes: 1,
          updatedNodes: 0,
          createdEdges: 1,
          skippedOps: 0,
        },
      ],
    };

    // 1. Mobile compact keyboard mode while streaming -> single-line step progress + Stop button
    document.documentElement.dataset.kbOpen = "true";
    const { container, rerender } = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [msg],
          streamingState: liveStream,
          isMobile: true,
          compactMobileMode: true,
          onStopStreaming,
          onExecuteNextAction,
        })}
      />,
    );
    const compactStreaming = container.querySelector('[data-chat-compact-streaming="true"]');
    expect(compactStreaming).not.toBeNull();
    expect(compactStreaming?.textContent).toContain("步骤 1 / 2 · 展开 03、04");
    fireEvent.click(container.querySelector('[data-compact-stop-btn="true"]') as HTMLButtonElement);
    expect(onStopStreaming).toHaveBeenCalledTimes(1);

    // 2. Mobile compact keyboard mode after completion -> 1-line factSummary + primary chip ONLY
    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [msg],
          streamingState: null,
          isMobile: true,
          compactMobileMode: true,
          onStopStreaming,
          onExecuteNextAction,
        })}
      />,
    );
    const compactDone = container.querySelector('[data-chat-compact-done="true"]');
    expect(compactDone).not.toBeNull();
    expect(compactDone?.textContent).toContain(
      "部分完成：新增 6 个节点、6 条连线；03–06 还没展开。",
    );
    const compactChip = compactDone?.querySelector<HTMLButtonElement>(
      '[data-compact-next-chip="true"]',
    );
    expect(compactChip?.textContent).toBe("继续展开 03–06");
    fireEvent.click(compactChip as HTMLButtonElement);
    expect(onExecuteNextAction).toHaveBeenCalledTimes(1);

    // 3. Expanding drawer to full (compactMobileMode=false) restores full message stream & all chips
    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [msg],
          streamingState: null,
          isMobile: true,
          compactMobileMode: false,
          onStopStreaming,
          onExecuteNextAction,
        })}
      />,
    );
    expect(container.querySelector('[data-chat-compact-preview="true"]')).toBeNull();
    expect(container.querySelectorAll("[data-chat-next-chip]")).toHaveLength(2);

    // 4. Static redline gate: zero hardcoded colors in styles.css, Mid-LOD hides .note__body-hint,
    //    44px mobile touch targets, reduced-motion disables step breathing, zero dangerouslySetInnerHTML
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/\brgba?\s*\(/i);
    expect(css).not.toMatch(/\bhsla?\s*\(/i);
    expect(css).toContain('[data-lod="mid"] .note__body-hint');
    expect(css).toContain(".card.is-preview-target");
    expect(css).toContain(".unified-panel.is-mobile-sheet .chat-next-chip");
    expect(css).toContain(".reduced-motion .chat-steps__breath-dot");

    for (const rel of [
      "src/components/BrainstormChatPanel.tsx",
      "src/components/NoteCard.tsx",
      "src/components/UnifiedRightPanel.tsx",
      "src/components/SpatialApp.tsx",
    ]) {
      const src = readFileSync(resolve(process.cwd(), rel), "utf8");
      expect(src).not.toContain("dangerouslySetInnerHTML");
    }
  });

  it("[R2 P1-1] preserves manual Ask AI face meta even when provenance exists, keeps Brainstorm inline-edited title meta hidden, and skips undone / update_node-only turns in provenance", async () => {
    const noop = vi.fn();

    // 1. Brainstorm card that was later manually "Ask AI" / "Re-answer" (prompt + timestampLabel both non-empty)
    //    MUST keep displaying [data-note-meta] even if isBrainstormGenerated={true}
    const reansweredCard = createNoteNode({
      id: "bs-reanswered",
      workspaceId: "ws-v07",
      title: "重新问过 AI 的卡",
      prompt: "请按工程落地重新回答",
      content: "新的工程化 AI 回答正文",
      aiMeta: {
        providerId: "p1",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "18:45",
        keyPoints: ["新要点 1", "新要点 2"],
        keyPointsSource: "stream",
      },
    });
    const rReanswered = render(
      <NoteCard
        node={reansweredCard}
        isBrainstormGenerated={true}
        selected={false}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateNote={noop}
        onRegisterElement={noop}
      />,
    );
    expect(rReanswered.container.querySelector("[data-note-meta]")?.textContent).toContain(
      "claude-sonnet · 18:45",
    );

    // 2. Brainstorm card whose title was inline-edited (prompt set, timestampLabel still empty) keeps face meta hidden
    const inlineRenamedBrainstormCard = createNoteNode({
      id: "bs-renamed",
      workspaceId: "ws-v07",
      title: "改过标题的 Brainstorm 卡",
      prompt: "改过标题的 Brainstorm 卡",
      content: "Brainstorm 原始正文",
      aiMeta: {
        providerId: "p1",
        model: "MiniMax-M3.1-Flash",
        status: "completed",
        timestampLabel: "",
        keyPoints: ["要点 1", "要点 2"],
        keyPointsSource: "stream",
      },
    });
    const rRenamed = render(
      <NoteCard
        node={inlineRenamedBrainstormCard}
        isBrainstormGenerated={true}
        selected={false}
        dragging={false}
        onSelect={noop}
        onHoverChange={noop}
        onFocusChange={noop}
        onDragStart={noop}
        onUpdateNote={noop}
        onRegisterElement={noop}
      />,
    );
    expect(rRenamed.container.querySelector("[data-note-meta]")).toBeNull();
    cleanup();

    // 3. End-to-end App: undone turn and update_node-only turn do NOT attach Brainstorm provenance
    const storage = new MemoryStorage({ clientId: "v07-r2-p1-1" });
    const dataset = createDemoDataset();
    await seedDemoDatasetIntoStorage(storage, dataset);

    // Turn 1: undone turn that had created node B
    await storage.saveChatMessage(
      chatMessageToSyncInput(
        createChatMessage({
          id: "prov-a1-undone",
          workspaceId: "ws-hub-0",
          role: "assistant",
          content: "已撤回轮",
          appliedSummaryJson: JSON.stringify({
            createdNodes: 1,
            updatedNodes: 0,
            deletedNodes: 0,
            createdEdges: 0,
            deletedEdges: 0,
            skippedOps: 0,
            entries: [{ symbol: "+", description: "B", nodeId: "B" }],
            affectedNodeIds: ["B"],
            skipped: [],
            undone: true,
          }),
          createdAt: 5000,
          updatedAt: 5000,
        }),
      ),
    );
    // Turn 2: update_node-only turn touching manual Ask AI card A (in affectedNodeIds, symbol "↻")
    await storage.saveChatMessage(
      chatMessageToSyncInput(
        createChatMessage({
          id: "prov-a2-update-only",
          workspaceId: "ws-hub-0",
          role: "assistant",
          content: "只更新正文",
          appliedSummaryJson: JSON.stringify({
            createdNodes: 0,
            updatedNodes: 1,
            deletedNodes: 0,
            createdEdges: 0,
            deletedEdges: 0,
            skippedOps: 0,
            entries: [{ symbol: "↻", description: "A（内容）", nodeId: "A" }],
            affectedNodeIds: ["A"],
            skipped: [],
          }),
          createdAt: 5100,
          updatedAt: 5100,
        }),
      ),
    );

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="A"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    // Manual Ask AI card A keeps its face meta row ("claude-sonnet · 14:02") despite being in Turn 2's affectedNodeIds
    expect(cardA.querySelector("[data-note-meta]")?.textContent).toContain("claude-sonnet · 14:02");

    // Clicking card A opens Detail tab WITHOUT "第 N 轮生成" provenance link
    fireEvent.click(cardA);
    await waitFor(() => {
      expect(document.querySelector('[data-panel-meta-row="true"]')).toBeTruthy();
    });
    expect(document.querySelector("[data-jump-to-chat-turn]")).toBeNull();

    // Clicking card B (from undone Turn 1) ALSO has NO "第 N 轮生成" provenance link
    const cardB = document.querySelector<HTMLElement>('[data-node-id="B"]') as HTMLElement;
    fireEvent.click(cardB);
    await waitFor(() => {
      expect(document.querySelector('[data-panel-meta-row="true"]')).toBeTruthy();
    });
    expect(document.querySelector("[data-jump-to-chat-turn]")).toBeNull();
  });

  it("[R2 P1-2 / P1-3 / P2-7] consumes jumpToMessageRequest without focusing composer, clears highlight on workspace switch, guards CSS.escape, and clears selection/menu on provenance jump", async () => {
    // 1. UnifiedRightPanel provenance click calls onClearSelection
    const onClearSelection = vi.fn();
    const onJumpToChatMessage = vi.fn();
    const { nodes } = buildAgentHarnessTree();
    const firstNode = nodes[0];
    if (!firstNode) throw new Error("Expected root node");
    const rPanel = render(
      <UnifiedRightPanel
        {...makeDetailPanelProps({
          node: firstNode,
          nodeChatProvenance: {
            messageId: "m-jump-1",
            turnNumber: 2,
            model: "MiniMax-M3.1-Flash",
            createdAt: 1700000000000,
          },
          onClearSelection,
          onJumpToChatMessage,
        })}
      />,
    );
    fireEvent.click(
      rPanel.container.querySelector('[data-jump-to-chat-turn="2"]') as HTMLButtonElement,
    );
    expect(onClearSelection).toHaveBeenCalledTimes(1);
    expect(onJumpToChatMessage).toHaveBeenCalledWith("m-jump-1");
    cleanup();

    // 2. BrainstormChatPanel consumes jumpToMessageRequest, handles missing global CSS.escape, and resets highlight on workspace switch
    const originalCss = globalThis.CSS;
    const onConsumeJumpRequest = vi.fn();
    const quotedId = 'msg-"quote"\\1';
    const targetMsg = createChatMessage({
      id: quotedId,
      workspaceId: "ws-a",
      role: "assistant",
      content: "完成：新增 1 个节点。",
      createdAt: 1000,
      updatedAt: 1000,
    });
    try {
      // Simulate environment without CSS.escape
      Object.defineProperty(globalThis, "CSS", {
        value: undefined,
        configurable: true,
        writable: true,
      });
      const { container, rerender } = render(
        <BrainstormChatPanel
          {...makeChatPanelProps({
            workspaceId: "ws-a",
            nodes,
            messages: [targetMsg],
            jumpToMessageRequest: { messageId: quotedId, seq: 1 },
            onConsumeJumpRequest,
          })}
        />,
      );
      expect(onConsumeJumpRequest).toHaveBeenCalledTimes(1);
      expect(
        container
          .querySelector("[data-chat-msg-highlighted='true']")
          ?.getAttribute("data-chat-msg-id"),
      ).toBe(quotedId);

      // Switching workspace immediately clears highlightedMessageId
      rerender(
        <BrainstormChatPanel
          {...makeChatPanelProps({
            workspaceId: "ws-b",
            nodes,
            messages: [targetMsg],
            jumpToMessageRequest: null,
            onConsumeJumpRequest,
          })}
        />,
      );
      expect(container.querySelector("[data-chat-msg-highlighted='true']")).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "CSS", {
        value: originalCss,
        configurable: true,
        writable: true,
      });
    }
    cleanup();

    // 3. End-to-end App: clicking "第 1 轮生成" jumps to chat WITHOUT auto-focusing composer and consumes request so mode toggling does not re-highlight
    const storage = new MemoryStorage({ clientId: "v07-r2-p1-2-3" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await storage.saveChatMessage(
      chatMessageToSyncInput(
        createChatMessage({
          id: "jump-a1",
          workspaceId: "ws-hub-0",
          role: "assistant",
          content: "完成：创建节点 B。",
          appliedSummaryJson: JSON.stringify({
            createdNodes: 1,
            updatedNodes: 0,
            deletedNodes: 0,
            createdEdges: 0,
            deletedEdges: 0,
            skippedOps: 0,
            entries: [{ symbol: "+", description: "B", nodeId: "B" }],
            affectedNodeIds: ["B"],
            skipped: [],
            factSummary: "完成：创建节点 B。",
          }),
          createdAt: 6000,
          updatedAt: 6000,
        }),
      ),
    );
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const cardB = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="B"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(cardB);

    const provBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-jump-to-chat-turn="1"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(provBtn);

    await waitFor(() => {
      expect(
        document
          .querySelector('[data-chat-msg-id="jump-a1"]')
          ?.getAttribute("data-chat-msg-highlighted"),
      ).toBe("true");
    });
    const chatTextarea = document.querySelector<HTMLTextAreaElement>(
      '[data-brainstorm-input="true"]',
    );
    expect(chatTextarea).not.toBeNull();
    // P1-3: Jumping from provenance link must NOT auto-focus composer textarea
    expect(document.activeElement).not.toBe(chatTextarea);

    // Switch to Card mode and back to Chat mode: consumed jump request must NOT re-highlight
    const cardModeBtn = document.querySelector<HTMLButtonElement>('[data-panel-mode-btn="card"]');
    const chatModeBtn = document.querySelector<HTMLButtonElement>('[data-panel-mode-btn="chat"]');
    if (cardModeBtn && chatModeBtn) {
      fireEvent.click(cardModeBtn);
      fireEvent.click(chatModeBtn);
      await waitFor(() => {
        expect(document.querySelector('[data-chat-msg-id="jump-a1"]')).toBeTruthy();
      });
      expect(
        document
          .querySelector('[data-chat-msg-id="jump-a1"]')
          ?.getAttribute("data-chat-msg-highlighted"),
      ).toBeNull();
    }
  });

  it("[R2 P1-4 / P1-5] auto-releases chipDispatchLock on rejection/messages/timeout and clears dashed preview when chips hide or unmount", async () => {
    const { nodes, edges } = buildAgentHarnessTree();
    const summary: BrainstormAppliedSummary = {
      createdNodes: 1,
      updatedNodes: 0,
      deletedNodes: 0,
      createdEdges: 1,
      deletedEdges: 0,
      skippedOps: 0,
      entries: [],
      affectedNodeIds: ["n-m1-c1"],
      skipped: [],
      factSummary: "部分完成：新增 1 个节点。",
      suggestedNextActions: [
        {
          kind: "continue_expand",
          label: "继续展开 03",
          prompt: "继续展开 03",
          primary: true,
          targetNodeIds: ["n-m3"],
        },
      ],
    };
    const msg = createChatMessage({
      id: "m-lock-1",
      workspaceId: "ws-v07",
      role: "assistant",
      content: summary.factSummary ?? "",
      appliedSummaryJson: JSON.stringify(summary),
      createdAt: 1000,
      updatedAt: 1000,
    });

    vi.useFakeTimers();
    try {
      const onExecuteNextAction = vi
        .fn<NonNullable<BrainstormChatPanelProps["onExecuteNextAction"]>>()
        .mockReturnValueOnce(false)
        .mockReturnValueOnce(true)
        .mockReturnValueOnce(true);
      const onPreviewTargetNodes = vi.fn();

      const { container, rerender, unmount } = render(
        <BrainstormChatPanel
          {...makeChatPanelProps({
            nodes,
            edges,
            messages: [msg],
            onExecuteNextAction,
            onPreviewTargetNodes,
          })}
        />,
      );

      const chip = container.querySelector<HTMLButtonElement>(
        '[data-chat-next-chip="continue_expand"]',
      ) as HTMLButtonElement;
      expect(chip).not.toBeNull();

      // 1. Rejection (returns false) unlocks immediately
      fireEvent.click(chip);
      fireEvent.click(chip);
      expect(onExecuteNextAction).toHaveBeenCalledTimes(2);

      // 2. While locked (accepted=true), immediate duplicate click is blocked
      fireEvent.click(chip);
      expect(onExecuteNextAction).toHaveBeenCalledTimes(2);

      // 3. After 500ms fallback timeout, lock automatically releases
      vi.advanceTimersByTime(520);
      fireEvent.click(chip);
      expect(onExecuteNextAction).toHaveBeenCalledTimes(3);

      // 4. P1-5: Hovering previews ["n-m3"], then entering compactMobileMode clears preview to []
      fireEvent.mouseEnter(chip);
      expect(onPreviewTargetNodes).toHaveBeenLastCalledWith(["n-m3"]);

      rerender(
        <BrainstormChatPanel
          {...makeChatPanelProps({
            nodes,
            edges,
            messages: [msg],
            compactMobileMode: true,
            onExecuteNextAction,
            onPreviewTargetNodes,
          })}
        />,
      );
      expect(onPreviewTargetNodes).toHaveBeenLastCalledWith([]);

      // Restore full view, hover again, then switch to historical thread -> clears preview to []
      rerender(
        <BrainstormChatPanel
          {...makeChatPanelProps({
            nodes,
            edges,
            messages: [msg],
            compactMobileMode: false,
            onExecuteNextAction,
            onPreviewTargetNodes,
          })}
        />,
      );
      const chipAgain = container.querySelector<HTMLButtonElement>(
        '[data-chat-next-chip="continue_expand"]',
      ) as HTMLButtonElement;
      fireEvent.mouseEnter(chipAgain);
      expect(onPreviewTargetNodes).toHaveBeenLastCalledWith(["n-m3"]);

      rerender(
        <BrainstormChatPanel
          {...makeChatPanelProps({
            nodes,
            edges,
            messages: [msg],
            isViewingHistoricalThread: true,
            onExecuteNextAction,
            onPreviewTargetNodes,
          })}
        />,
      );
      expect(onPreviewTargetNodes).toHaveBeenLastCalledWith([]);

      // Unmount also emits cleanup []
      onPreviewTargetNodes.mockClear();
      unmount();
      expect(onPreviewTargetNodes).toHaveBeenLastCalledWith([]);
    } finally {
      vi.useRealTimers();
    }

    // 5. End-to-end App: if controller.continueRemainingTargets does not enter streaming state
    //    (e.g. returns synthetic no-op handle when targets were deleted), handleExecuteBrainstormNextAction
    //    returns false and chip does NOT deadlock!
    const storage = new MemoryStorage({ clientId: "v07-r2-p1-4-e2e" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await storage.saveChatMessage(
      chatMessageToSyncInput(
        createChatMessage({
          id: "lock-e2e-a1",
          workspaceId: "ws-hub-0",
          role: "assistant",
          content: "部分完成：B 还没展开。",
          appliedSummaryJson: JSON.stringify({
            createdNodes: 1,
            updatedNodes: 0,
            deletedNodes: 0,
            createdEdges: 0,
            deletedEdges: 0,
            skippedOps: 0,
            entries: [{ symbol: "+", description: "A", nodeId: "A" }],
            affectedNodeIds: ["A"],
            skipped: [],
            remainingTargets: [{ nodeId: "B", title: "B" }],
            factSummary: "部分完成：B 还没展开。",
            suggestedNextActions: [
              {
                kind: "continue_expand",
                label: "继续展开 B",
                prompt: "继续展开 B",
                primary: true,
                targetNodeIds: ["B"],
              },
            ],
          }),
          createdAt: 5000,
          updatedAt: 5000,
        }),
      ),
    );
    const ctrlBox: { current: BrainstormController | null } = { current: null };
    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(ctrl) => {
          ctrlBox.current = ctrl;
        }}
      />,
    );
    const launchBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-brainstorm-launch-btn="true"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(launchBtn);
    const e2eChip = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>(
        '[data-chat-next-chip="continue_expand"]',
      );
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    const ctrl = ctrlBox.current;
    expect(ctrl).not.toBeNull();
    if (!ctrl) throw new Error("Expected BrainstormController");
    const noopSpy = vi.spyOn(ctrl, "continueRemainingTargets").mockImplementation(
      () =>
        ({
          turnId: "noop-turn",
          workspaceId: "ws-hub-0",
          userMessageId: "noop-u",
          assistantMessageId: "noop-a",
          done: Promise.resolve({} as never),
          stop: () => false,
        }) as ReturnType<BrainstormController["continueRemainingTargets"]>,
    );
    // First click returns non-streaming handle -> SpatialApp returns false -> lock immediately releases!
    fireEvent.click(e2eChip);
    fireEvent.click(e2eChip);
    expect(noopSpy).toHaveBeenCalledTimes(2);
  });

  it("[R2 P1-6 / P2-8] collapses single-step receipts to 5 rows with '还有 N 项 ›', skips redundant 1-node content merge, and shows leading collapsed hint in >4-step live stream", () => {
    const { nodes, edges } = buildAgentHarnessTree();

    // 1. Single-step receipt with 7 created entries defaults collapsed to 5 rows + "还有 2 项 ›"
    const singleStep7Summary: BrainstormAppliedSummary = {
      createdNodes: 7,
      updatedNodes: 0,
      deletedNodes: 0,
      createdEdges: 0,
      deletedEdges: 0,
      skippedOps: 0,
      entries: Array.from({ length: 7 }, (_, idx) => ({
        symbol: "+" as const,
        description: `新节点 ${idx + 1}`,
        nodeId: `new-n-${idx + 1}`,
      })),
      affectedNodeIds: Array.from({ length: 7 }, (_, idx) => `new-n-${idx + 1}`),
      skipped: [],
      stepsCompleted: 1,
      stepsPlanned: 1,
      factSummary: "完成：新增 7 个节点。",
    };

    // 2. Single node with 2 duplicate `（内容）` entries skips "1 个节点补充了正文" merge
    const dupSingleNodeSummary: BrainstormAppliedSummary = {
      createdNodes: 0,
      updatedNodes: 2,
      deletedNodes: 0,
      createdEdges: 0,
      deletedEdges: 0,
      skippedOps: 0,
      entries: [
        { symbol: "↻", description: "01 任务契约（内容）", nodeId: "n-m1" },
        { symbol: "↻", description: "01 任务契约（内容）", nodeId: "n-m1" },
      ],
      affectedNodeIds: ["n-m1"],
      skipped: [],
      stepsCompleted: 1,
      stepsPlanned: 1,
      factSummary: "完成：更新了 01 任务契约的正文。",
    };

    const msg7 = createChatMessage({
      id: "m-single-7",
      workspaceId: "ws-v07",
      role: "assistant",
      content: singleStep7Summary.factSummary ?? "",
      appliedSummaryJson: JSON.stringify(singleStep7Summary),
      createdAt: 1000,
      updatedAt: 1000,
    });
    const msgDup = createChatMessage({
      id: "m-dup-1",
      workspaceId: "ws-v07",
      role: "assistant",
      content: dupSingleNodeSummary.factSummary ?? "",
      appliedSummaryJson: JSON.stringify(dupSingleNodeSummary),
      createdAt: 2000,
      updatedAt: 2000,
    });

    // 3. Live streaming with 6 steps (step 4 running) -> sliding window shows leading "前 2 步已完成" + trailing "还有 1 步"
    const live6Steps: BrainstormLiveStreamState = {
      turnId: "turn-6",
      userMessageId: "m-u-6",
      assistantMessageId: "m-a-6",
      userContent: "展开全部 6 步",
      userReferencedNodeIds: [],
      chatText: "",
      appliedOpsCount: 3,
      totalOpsSeen: 3,
      status: "streaming",
      summary: null,
      stepsPlanned: 6,
      currentStep: 4,
      steps: [
        {
          step: 1,
          id: "s1",
          goal: "步骤 1",
          status: "done",
          targetNodeIds: [],
          createdNodes: 1,
          updatedNodes: 0,
          createdEdges: 1,
          skippedOps: 0,
        },
        {
          step: 2,
          id: "s2",
          goal: "步骤 2",
          status: "done",
          targetNodeIds: [],
          createdNodes: 1,
          updatedNodes: 0,
          createdEdges: 1,
          skippedOps: 0,
        },
        {
          step: 3,
          id: "s3",
          goal: "步骤 3",
          status: "done",
          targetNodeIds: [],
          createdNodes: 1,
          updatedNodes: 0,
          createdEdges: 1,
          skippedOps: 0,
        },
        {
          step: 4,
          id: "s4",
          goal: "步骤 4",
          status: "running",
          targetNodeIds: [],
          createdNodes: 0,
          updatedNodes: 0,
          createdEdges: 0,
          skippedOps: 0,
        },
        {
          step: 5,
          id: "s5",
          goal: "步骤 5",
          status: "pending",
          targetNodeIds: [],
          createdNodes: 0,
          updatedNodes: 0,
          createdEdges: 0,
          skippedOps: 0,
        },
        {
          step: 6,
          id: "s6",
          goal: "步骤 6",
          status: "pending",
          targetNodeIds: [],
          createdNodes: 0,
          updatedNodes: 0,
          createdEdges: 0,
          skippedOps: 0,
        },
      ],
    };

    const { container } = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [msg7, msgDup],
          streamingState: live6Steps,
        })}
      />,
    );

    const receipt7 = container.querySelector('[data-chat-receipt="m-single-7"]') as HTMLElement;
    expect(receipt7.getAttribute("data-receipt-expanded")).toBe("false");
    expect(receipt7.querySelectorAll(".chat-receipt__row")).toHaveLength(5);
    const expandBtn = receipt7.querySelector<HTMLButtonElement>(
      '[data-receipt-expand="m-single-7"]',
    ) as HTMLButtonElement;
    expect(expandBtn.textContent).toBe("还有 2 项 ›");

    fireEvent.click(expandBtn);
    expect(receipt7.getAttribute("data-receipt-expanded")).toBe("true");
    expect(receipt7.querySelectorAll(".chat-receipt__row")).toHaveLength(7);
    const collapseBtn = receipt7.querySelector<HTMLButtonElement>(".chat-receipt__more");
    expect(collapseBtn?.textContent).toBe("收起");
    fireEvent.click(collapseBtn as HTMLButtonElement);
    expect(receipt7.querySelectorAll(".chat-receipt__row")).toHaveLength(5);

    // Duplicate single-node content updates skip merged row
    const receiptDup = container.querySelector('[data-chat-receipt="m-dup-1"]') as HTMLElement;
    expect(receiptDup.querySelector('[data-receipt-merged-updates="true"]')).toBeNull();
    expect(receiptDup.textContent).not.toContain("1 个节点补充了正文");

    // Live 6-step sliding window renders both leading and trailing collapse hints
    const liveCard = container.querySelector('[data-chat-step-card="live-turn-6"]') as HTMLElement;
    expect(liveCard.querySelector('[data-step-prev-hint="true"]')?.textContent).toBe(
      "前 2 步已完成",
    );
    expect(liveCard.querySelector('[data-step-more-hint="true"]')?.textContent).toBe("还有 1 步");
  });

  it("[R2 P1-7] clears CHAT_CHIP_USER_MSG_IDS_KEY from localStorage and resets v0.7 state on demo reset", async () => {
    window.localStorage.setItem(CHAT_CHIP_USER_MSG_IDS_KEY, JSON.stringify(["old-chip-msg"]));
    const storage = new MemoryStorage({ clientId: "v07-r2-p1-7" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // Open Settings -> 数据 tab -> 重置演示知识网络 -> 确认重置演示数据
    const settingsBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[aria-label="设置"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(settingsBtn);

    const dataTab = await waitFor(() => {
      const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      const found = tabs.find((t) => t.textContent?.includes("数据"));
      expect(found).toBeTruthy();
      return found as HTMLButtonElement;
    });
    fireEvent.click(dataTab);

    const resetBtn = await waitFor(() => {
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
      const found = buttons.find((b) => b.textContent?.includes("重置演示知识网络"));
      expect(found).toBeTruthy();
      return found as HTMLButtonElement;
    });
    fireEvent.click(resetBtn);

    const confirmBtn = await waitFor(() => {
      const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>("button"));
      const found = buttons.find((b) => b.textContent?.includes("确认重置演示数据"));
      expect(found).toBeTruthy();
      return found as HTMLButtonElement;
    });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(window.localStorage.getItem(CHAT_CHIP_USER_MSG_IDS_KEY)).toBeNull();
    });
  });

  it("[R2 P1-8 / P2-2 / P2-3 / P2-5 / P2-6] hides stale chips when latest message is user, omits secondary-only chip in compact mode, wraps chip labels for flex ellipsis, fixes insertMentionCandidate selectionEnd & unfocused append, and enforces Round 2 CSS rules", () => {
    const { nodes, edges } = buildAgentHarnessTree();

    const secondaryOnlySummary: BrainstormAppliedSummary = {
      createdNodes: 1,
      updatedNodes: 0,
      deletedNodes: 0,
      createdEdges: 0,
      deletedEdges: 0,
      skippedOps: 0,
      entries: [],
      affectedNodeIds: ["n-m1"],
      skipped: [],
      factSummary: "完成：新增 1 个节点。",
      suggestedNextActions: [
        {
          kind: "fill_content",
          label: "给已展开节点补充超长说明文案以便测试省略号裁切",
          prompt: "补正文",
          primary: false,
        },
      ],
    };

    const aiMsg = createChatMessage({
      id: "m-ai-tail",
      workspaceId: "ws-v07",
      role: "assistant",
      content: secondaryOnlySummary.factSummary ?? "",
      appliedSummaryJson: JSON.stringify(secondaryOnlySummary),
      createdAt: 1000,
      updatedAt: 1000,
    });
    const newerUserMsg = createChatMessage({
      id: "m-u-newer",
      workspaceId: "ws-v07",
      role: "user",
      content: "用户新发了一条消息",
      createdAt: 2000,
      updatedAt: 2000,
    });

    // 1. When latest message is a user message (not assistant), NO next-step chips appear
    const { container, rerender } = render(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [aiMsg, newerUserMsg],
        })}
      />,
    );
    expect(container.querySelectorAll("[data-chat-next-chip]")).toHaveLength(0);

    // 2. When assistant IS latest message, secondary chip wraps label in .chat-next-chip__label
    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [aiMsg],
        })}
      />,
    );
    const chipLabel = container.querySelector(".chat-next-chip .chat-next-chip__label");
    expect(chipLabel?.textContent).toBe("给已展开节点补充超长说明文案以便测试省略号裁切");

    // 3. In compact mobile mode, secondary-only actions do NOT render a solid primary chip
    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [aiMsg],
          isMobile: true,
          compactMobileMode: true,
        })}
      />,
    );
    expect(container.querySelector('[data-compact-next-chip="true"]')).toBeNull();

    // 4. P2-6: insertMentionCandidate appends to end when textarea is unfocused at (0,0),
    //    and replaces selection using selectionEnd when focused
    const onDraftChange = vi.fn();
    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [aiMsg],
          draftText: "先看这段草稿",
          onDraftChange,
          isMobile: false,
          compactMobileMode: false,
        })}
      />,
    );
    const textarea = container.querySelector<HTMLTextAreaElement>(
      '[data-brainstorm-input="true"]',
    ) as HTMLTextAreaElement;
    textarea.blur();
    textarea.setSelectionRange(0, 0);

    // Open context popover and click module 03 while textarea is unfocused at (0,0) -> appends to end!
    fireEvent.click(
      container.querySelector('[data-chat-context-trigger="true"]') as HTMLButtonElement,
    );
    // P2-5: internal scroll inside popover or stream is ignored cleanly
    const popoverEl = document.body.querySelector<HTMLElement>(
      '[data-chat-context-popover="true"]',
    );
    expect(popoverEl).not.toBeNull();
    fireEvent.scroll(popoverEl as HTMLElement);
    const mod3Btn = document.body.querySelector<HTMLButtonElement>(
      '[data-context-module-id="n-m3"]',
    ) as HTMLButtonElement;
    fireEvent.click(mod3Btn);
    expect(onDraftChange).toHaveBeenLastCalledWith("先看这段草稿 @03 决策与规划 ");

    // Focused with active selection (2..6 -> "这段草稿"): replaces selection cleanly using selectionEnd
    rerender(
      <BrainstormChatPanel
        {...makeChatPanelProps({
          nodes,
          edges,
          messages: [aiMsg],
          draftText: "先看这段草稿末尾",
          onDraftChange,
          selectedNode: nodes[1] ?? null,
        })}
      />,
    );
    textarea.focus();
    textarea.setSelectionRange(2, 6);
    fireEvent.click(
      container.querySelector('[data-selected-quote-btn="true"]') as HTMLButtonElement,
    );
    expect(onDraftChange).toHaveBeenLastCalledWith("先看 @01 任务契约 末尾");

    // 5. Round 2 CSS gates (P1-8 & P2-8)
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");
    expect(css).toContain(
      "max-height: clamp(190px, calc(var(--vvh, 100dvh) * 0.45), calc(var(--vvh, 100dvh) - 64px));",
    );
    expect(css).toContain(".chat-next-chip__label");
    expect(css).toContain(".unified-panel.is-mobile-sheet .chat-receipt__row--merged");
    expect(css).toContain(".reduced-motion .chat-next-chip");
  });

  it("[v0.7 Hotfix P1] does not replay stale chatAutoFocusSeq when jumping from Card Detail '第 N 轮生成' back to Chat after prior Chat open and unmount", async () => {
    const storage = new MemoryStorage({ clientId: "v07-hotfix-jump-no-autofocus" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await storage.saveChatMessage(
      chatMessageToSyncInput(
        createChatMessage({
          id: "hotfix-jump-a1",
          workspaceId: "ws-hub-0",
          role: "assistant",
          content: "完成：创建节点 B。",
          appliedSummaryJson: JSON.stringify({
            createdNodes: 1,
            updatedNodes: 0,
            deletedNodes: 0,
            createdEdges: 0,
            deletedEdges: 0,
            skippedOps: 0,
            entries: [{ symbol: "+", description: "B", nodeId: "B" }],
            affectedNodeIds: ["B"],
            skipped: [],
            factSummary: "完成：创建节点 B。",
          }),
          createdAt: 6000,
          updatedAt: 6000,
        }),
      ),
    );
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // 1. Open Chat first so chatAutoFocusSeq >= 1 and verify initial open DOES focus textarea
    const launchChatBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-brainstorm-launch-btn="true"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(launchChatBtn);

    const initialTextarea = await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>('[data-brainstorm-input="true"]');
      expect(el).toBeTruthy();
      return el as HTMLTextAreaElement;
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(initialTextarea);
    });

    // 2. Select card B and switch to "卡片 -> 详情" tab, unmounting <BrainstormChatPanel>
    const cardB = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="B"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(cardB);

    const cardModeBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-panel-mode-btn="card"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(cardModeBtn);

    const provBtn = await waitFor(() => {
      expect(document.querySelector('[data-brainstorm-input="true"]')).toBeNull();
      const btn = document.querySelector<HTMLButtonElement>('[data-jump-to-chat-turn="1"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });

    // 3. Click "第 1 轮生成" to jump back to Chat -> remounts <BrainstormChatPanel>
    fireEvent.click(provBtn);

    await waitFor(() => {
      expect(
        document
          .querySelector('[data-chat-msg-id="hotfix-jump-a1"]')
          ?.getAttribute("data-chat-msg-highlighted"),
      ).toBe("true");
    });

    const remountedTextarea = document.querySelector<HTMLTextAreaElement>(
      '[data-brainstorm-input="true"]',
    );
    expect(remountedTextarea).not.toBeNull();
    // Stale chatAutoFocusSeq must NOT replay on remount (no mobile soft keyboard popup)
    expect(document.activeElement).not.toBe(remountedTextarea);
  });
});
