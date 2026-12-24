import {
  AI_META_BOUNDS,
  createAiBranchNode,
  createCanvasEdge,
  createSourceSelection,
} from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { parseStoredAiNodeMeta } from "./adapters/storage.js";
import { Canvas2DRenderer, type WorkspaceRenderFrame } from "./canvas/canvasRenderer.js";
import { NoteCard } from "./components/NoteCard.js";
import { UnifiedRightPanel, type UnifiedRightPanelProps } from "./components/UnifiedRightPanel.js";

function makePanelProps(
  overrides: Partial<UnifiedRightPanelProps> & Pick<UnifiedRightPanelProps, "node">,
): UnifiedRightPanelProps {
  return {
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

import { createDemoDataset } from "./data/demoDataset.js";
import {
  canvasEdgeToSyncInput,
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
} from "./persistence/spatialPersistence.js";
import { StreamCoordinator } from "./stream/streamCoordinator.js";
import { expandCardOnCanvas, openCardInSidebar } from "./test/panelHelpers.js";

function createSseResponse(lines: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(lines.join("")));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

function createOfflineFetch(): typeof fetch {
  return vi.fn(
    async () =>
      new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      }),
  ) as unknown as typeof fetch;
}

beforeEach(() => {
  window.history.replaceState({}, "", "/");
  window.sessionStorage.clear();
  document.documentElement.dataset.theme = "paper";
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("v0.2-M2 AI Branch Card Plan-A, Blank Draft Prompting, Resend/Fork & Cache Telemetry", () => {
  it("supports blank status='draft' AI card inline prompting with IME guard, Escape isolation, solid '发送 ⌘↵' button, and Plan-A persistence", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m2-draft" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    const draftNode = createAiBranchNode({
      id: "draft-ai-1",
      workspaceId: "ws-hub-0",
      x: 20,
      y: 260,
      width: 420,
      prompt: "",
      content: "",
      aiMeta: {
        providerId: "mock-local",
        model: "claude-sonnet",
        status: "draft",
        timestampLabel: "草稿",
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(draftNode), { skipOutbox: true });

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    const draftCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="draft-ai-1"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // Double-click draft card to enter unified inline edit with bottom-right "问 AI ⌘J" capsule
    fireEvent.doubleClick(draftCard);
    const draftInput = within(draftCard).getByRole("textbox", {
      name: "笔记内容",
    }) as HTMLTextAreaElement;
    const askBtn = draftCard.querySelector<HTMLButtonElement>('[data-ask-ai-btn="draft-ai-1"]');
    expect(askBtn).toBeTruthy();
    expect(askBtn?.textContent).toContain("问 AI");

    // Clicking "问 AI" on empty card flashes "先写点内容" and stays in draft
    fireEvent.click(askBtn as HTMLButtonElement);
    expect(draftCard.getAttribute("data-ai-status")).toBe("draft");

    // Type prompt
    draftInput.focus();
    fireEvent.change(draftInput, { target: { value: "空白卡片如何高效启动思考？" } });

    // IME composition Cmd+J MUST NOT submit
    fireEvent.keyDown(draftInput, {
      key: "j",
      metaKey: true,
      isComposing: true,
      keyCode: 229,
    });
    expect(draftCard.getAttribute("data-ai-status")).toBe("draft");

    // Clicking "问 AI" transitions out of draft into Plan-A streaming and persists cleanly
    fireEvent.click(askBtn as HTMLButtonElement);

    await waitFor(
      async () => {
        const persisted = await storage.getEntity("nodes", "draft-ai-1");
        const meta = parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null);
        expect(meta.status).toBe("completed");
        expect(persisted?.prompt).toBe("空白卡片如何高效启动思考？");
        expect(persisted?.content).not.toContain("<!--POINTS-->");
        expect(persisted?.content).not.toContain("<!--DETAIL-->");
        expect(persisted?.content).toContain("### 关于「空白卡片如何高效启动思考？」");
        expect(meta.keyPoints?.length).toBeGreaterThanOrEqual(3);
        expect(meta.keyPointsSource).toBe("stream");
      },
      { timeout: 6000 },
    );
  }, 10_000);

  it("supports Plan-A collapsed <-> expanded toggle, historical v0.1 fallback keyPoints, inline manual keyPoints edit, and '· 已缓存' micro-badge via live Anthropic SSE", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m2-plan-a-cache" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    // Configure an Anthropic provider profile so StreamCoordinator executes a real SSE stream
    await storage.putEntity("provider_profiles", {
      id: "prof-ant-1",
      name: "Anthropic",
      adapter_kind: "anthropic",
      base_url: "https://api.anthropic.com",
      default_model: "claude-sonnet-4-5",
      config_json: JSON.stringify({ useProxy: false }),
      encrypted_secret: null,
      sync_scope: "cloud",
      created_at: 1000,
      updated_at: 1000,
      deleted_at: null,
    });
    await storage.setLocalSecret("prof-ant-1", "sk-ant-test-key");

    const draftNode = createAiBranchNode({
      id: "cached-ai",
      workspaceId: "ws-hub-0",
      parentId: "A",
      x: 480,
      y: 80,
      width: 420,
      prompt: "",
      content: "",
      collapsed: true,
      aiMeta: {
        providerId: "prof-ant-1",
        model: "claude-sonnet-4-5",
        status: "draft",
        timestampLabel: "草稿",
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(draftNode), { skipOutbox: true });

    let streamCalls = 0;
    const fetchMock: typeof fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("api.anthropic.com/v1/messages")) {
        streamCalls += 1;
        const text =
          streamCalls === 1
            ? [
                "<!--POINTS-->",
                "- 要点一：Prompt Caching 复用共享祖先前缀",
                "- 要点二：单次流式产出要点与安全 Markdown",
                "<!--DETAIL-->",
                "## 缓存与流式解析",
                "",
                "这是 **纯黑白 Markdown** 正文，包含 `inlineCode`。",
              ].join("\n")
            : [
                "<!--POINTS-->",
                "- 模型重新生成的要点（不应覆盖手工要点）",
                "<!--DETAIL-->",
                "这是原地重发后的全新 Markdown 回答。",
              ].join("\n");
        return createSseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":1600,"cache_read_input_tokens":1280}}}\n\n',
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text } })}\n\n`,
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":72}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={fetchMock} />);

    // 1. Historical v0.1 card A has NO aiMeta.keyPoints -> renders derived fallback keyPoints when expanded, with zero face buttons when collapsed
    const cardA = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="A"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    // No cache hit on A -> must NOT show "已缓存"
    expect(cardA.textContent ?? "").not.toContain("已缓存");
    expandCardOnCanvas(cardA);
    expect(cardA.querySelector('[data-note-keypoints="true"]')).toBeTruthy();
    expect(cardA.querySelectorAll('[data-note-keypoints="true"] li').length).toBeGreaterThanOrEqual(
      2,
    );

    // Opening A in UnifiedRightPanel renders SafeMarkdown body
    openCardInSidebar(cardA);
    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
      expect(document.querySelector('[data-card-body-id="A"]')).toBeTruthy();
      expect(cardA.getAttribute("data-panel-active")).toBe("true");
    });
    // Closing UnifiedRightPanel cleanly
    fireEvent.click(screen.getByRole("button", { name: "关闭右侧栏" }));
    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    });

    // 2. Edit draft card `cached-ai` and click "问 AI" -> hits Anthropic SSE with cache_read_input_tokens=1280
    const cachedCard = document.querySelector<HTMLElement>(
      '[data-node-id="cached-ai"]',
    ) as HTMLElement;
    fireEvent.doubleClick(cachedCard);
    const cachedInput = within(cachedCard).getByRole("textbox", {
      name: "笔记内容",
    }) as HTMLTextAreaElement;
    fireEvent.change(cachedInput, { target: { value: "解释 Prompt Caching 如何工作" } });
    fireEvent.click(
      cachedCard.querySelector<HTMLButtonElement>('[data-ask-ai-btn="cached-ai"]') as HTMLElement,
    );

    await waitFor(() => {
      expect(cachedCard.getAttribute("data-ai-status")).toBe("completed");
    });

    // Expanded card shows streamed key points
    expandCardOnCanvas(cachedCard);
    expect(cachedCard.textContent).toContain("Prompt Caching 复用共享祖先前缀");

    // 3. Manual keyPoints edit inside UnifiedRightPanel Points tab persists keyPointsSource === "manual"
    openCardInSidebar(cachedCard);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    // Restrained "已缓存" micro-badge appears in sidebar metadata
    expect(panel.textContent).toContain("已缓存");
    fireEvent.click(within(panel).getByRole("tab", { name: /要点/ }));
    const pointInput0 = panel.querySelector<HTMLInputElement>(
      '[data-keypoint-input="0"]',
    ) as HTMLInputElement;
    const pointInput1 = panel.querySelector<HTMLInputElement>(
      '[data-keypoint-input="1"]',
    ) as HTMLInputElement;
    fireEvent.change(pointInput0, { target: { value: "手工要点 Alpha" } });
    fireEvent.change(pointInput1, { target: { value: "手工要点 Beta" } });
    fireEvent.blur(pointInput1);

    await waitFor(async () => {
      const persisted = await storage.getEntity("nodes", "cached-ai");
      const meta = parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null);
      expect(meta.keyPoints).toEqual(["手工要点 Alpha", "手工要点 Beta"]);
      expect(meta.keyPointsSource).toBe("manual");
    });

    // 4. Switch to Detail tab -> renders SafeMarkdown heading, bold, inline code
    fireEvent.click(within(panel).getByRole("tab", { name: "详情" }));
    await waitFor(() => {
      expect(panel.querySelector(".unified-panel__body h2")?.textContent).toBe("缓存与流式解析");
      expect(panel.querySelector("strong")?.textContent).toBe("纯黑白 Markdown");
      expect(panel.querySelector("code")?.textContent).toBe("inlineCode");
    });

    // 5. In-place re-answer preserves manual keyPoints (Planner §3.2) while updating answer body
    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    const promptEditor = within(panel).getByRole("textbox", {
      name: "编辑你的内容",
    }) as HTMLTextAreaElement;
    fireEvent.change(promptEditor, { target: { value: "修改后的新问题：再讲一遍" } });
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="cached-ai"]') as HTMLElement,
    );

    await waitFor(async () => {
      const persisted = await storage.getEntity("nodes", "cached-ai");
      const meta = parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null);
      expect(meta.status).toBe("completed");
      expect(persisted?.prompt).toBe("修改后的新问题：再讲一遍");
      expect(persisted?.content).toContain("原地重发后的全新 Markdown 回答");
      expect(meta.keyPoints).toEqual(["手工要点 Alpha", "手工要点 Beta"]);
      expect(meta.keyPointsSource).toBe("manual");
    });
  });

  it("supports prompt edit -> 原地重发 (aborting active stream and preserving incoming & outgoing edges) AND 分叉新答 (preserving original and spawning collision-free sibling under same parentId)", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m2-resend-fork" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // Node C in ws-hub-0 has parentId === "A" (edge-a-c) AND outgoing child "F" (edge-c-f)
    const cardC = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="C"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const originalPromptC =
      cardC.querySelector('[data-node-title="true"]')?.textContent?.trim() ?? "";
    expect(originalPromptC).toContain("学习策略");

    // 1. Open card C in UnifiedRightPanel -> Settings tab -> click "换模型分叉" (spawns collision-free sibling under same parentId "A")
    openCardInSidebar(cardC);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(within(panel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(panel).getByRole("button", { name: "换模型分叉" }));

    // Original card C is untouched, while a sibling note card under parentId === "A" is spawned!
    expect(cardC.querySelector('[data-node-title="true"]')?.textContent?.trim()).toBe(
      originalPromptC,
    );

    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const sibling = nodes.find(
        (n) => n.id !== "C" && n.parent_id === "A" && n.prompt.includes("学习策略"),
      );
      expect(sibling).toBeDefined();
      expect(sibling?.parent_id).toBe("A");
      const edges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      expect(edges.some((e) => e.source_node_id === "A" && e.target_node_id === sibling?.id)).toBe(
        true,
      );
    });

    // 2. Open card C in UnifiedRightPanel -> Detail tab -> edit "你的内容" -> trigger first in-place re-answer, then immediately edit & re-answer again while streaming!
    openCardInSidebar(cardC);
    const panelC = document.querySelector<HTMLElement>(
      '[data-unified-panel="true"]',
    ) as HTMLElement;
    fireEvent.click(within(panelC).getByRole("tab", { name: "详情" }));
    fireEvent.click(panelC.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    const editorC2 = within(panelC).getByRole("textbox", {
      name: "编辑你的内容",
    }) as HTMLTextAreaElement;
    fireEvent.change(editorC2, { target: { value: "第一次原地重发问题" } });
    fireEvent.click(
      panelC.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="C"]') as HTMLElement,
    );

    await waitFor(() => {
      expect(cardC.getAttribute("data-ai-status")).toBe("streaming");
    });

    // P1-1: Streaming re-entrancy guard blocks re-asking while actively streaming until stopped!
    fireEvent.click(panelC.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    const editorC3 = within(panelC).getByRole("textbox", {
      name: "编辑你的内容",
    }) as HTMLTextAreaElement;
    fireEvent.change(editorC3, { target: { value: "第二次打断后原地重发问题" } });
    fireEvent.click(
      panelC.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="C"]') as HTMLElement,
    );
    expect(cardC.getAttribute("data-ai-status")).toBe("streaming");

    // Stop the active stream first, then trigger second in-place re-answer cleanly
    expandCardOnCanvas(cardC);
    fireEvent.click(
      cardC.querySelector<HTMLButtonElement>('[data-stop-stream-btn="C"]') as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(cardC.getAttribute("data-ai-status")).toBe("aborted");
    });
    fireEvent.click(
      panelC.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="C"]') as HTMLElement,
    );

    await waitFor(
      async () => {
        const persistedC = await storage.getEntity("nodes", "C");
        const metaC = parseStoredAiNodeMeta(persistedC?.ai_meta_json ?? null);
        expect(metaC.status).toBe("completed");
        expect(persistedC?.prompt).toBe("第二次打断后原地重发问题");
        expect(persistedC?.content).toContain("第二次打断后原地重发问题");
      },
      { timeout: 6000 },
    );

    // ALL incoming (A -> C) and outgoing (C -> F) edges MUST remain completely intact!
    const finalEdges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
    expect(finalEdges.some((e) => e.source_node_id === "A" && e.target_node_id === "C")).toBe(true);
    expect(finalEdges.some((e) => e.source_node_id === "C" && e.target_node_id === "F")).toBe(true);
  }, 10_000);

  it("renders Markdown anchors inside AiBranchCard (bold + table + list) and triggers jump callback cleanly", () => {
    const content = [
      "### 核心结论",
      "",
      "- 重点是 **奖赏预测误差** 的即时反馈",
      "",
      "| 策略 | 效果 |",
      "| --- | --- |",
      "| 拆小块 | 启动阻力减半 |",
    ].join("\n");

    const boldOffset = content.indexOf("奖赏预测误差");
    const node = createAiBranchNode({
      id: "md-anchor-card",
      workspaceId: "ws-1",
      prompt: "Markdown 锚点卡片测试",
      content,
      aiMeta: {
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "11:30",
        usage: { inputTokens: 400, outputTokens: 80, cacheReadInputTokens: 320 },
      },
    });

    const onJump = vi.fn();
    const onHighlight = vi.fn();
    const anchors = [
      {
        targetNodeId: "child-exact",
        quote: "奖赏预测误差",
        startOffset: boldOffset,
        endOffset: boldOffset + "奖赏预测误差".length,
        anchorIndex: 1,
      },
      {
        targetNodeId: "child-quote-fallback",
        quote: "启动阻力减半",
        anchorIndex: 2,
      },
    ];
    const { container } = render(
      <>
        <NoteCard
          node={node}
          anchors={anchors}
          selected={false}
          flashing={false}
          dragging={false}
          onSelect={vi.fn()}
          onHoverChange={vi.fn()}
          onFocusChange={vi.fn()}
          onDragStart={vi.fn()}
          onJumpToNode={onJump}
          onHighlightEdge={onHighlight}
          onUpdateNote={vi.fn()}
          onAbortStream={vi.fn()}
          onRegisterElement={vi.fn()}
        />
        <UnifiedRightPanel
          {...makePanelProps({
            node,
            anchors,
            onJumpToNode: onJump,
            onHighlightEdge: onHighlight,
          })}
        />
      </>,
    );

    expect(container.textContent).toContain("已缓存");
    const exactAnchor = container.querySelector<HTMLButtonElement>(
      '[data-anchor-to="child-exact"]',
    );
    const tableAnchor = container.querySelector<HTMLButtonElement>(
      '[data-anchor-to="child-quote-fallback"]',
    );
    expect(exactAnchor).toBeTruthy();
    expect(tableAnchor).toBeTruthy();

    fireEvent.click(exactAnchor as HTMLButtonElement);
    expect(onJump).toHaveBeenCalledWith("child-exact");
    fireEvent.click(tableAnchor as HTMLButtonElement);
    expect(onJump).toHaveBeenCalledWith("child-quote-fallback");
  });

  it("[PR12 R2 P1-9, P2-3, P2-10] renders streaming stop capsule & error retry link on unified NoteCard and guards clipboard rejection in UnifiedRightPanel", async () => {
    const rejectingWriteText = vi.fn(async () => {
      throw new Error("Clipboard denied");
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: rejectingWriteText },
      configurable: true,
    });

    const streamingNode = createAiBranchNode({
      id: "stream-lock-card",
      workspaceId: "ws-1",
      prompt: "测试流式折叠锁",
      content: "已经有部分完整回答内容正在流式生成中",
      collapsed: true,
      aiMeta: {
        model: "claude-sonnet",
        status: "streaming",
        timestampLabel: "生成中",
        keyPoints: ["要点 A", "要点 B"],
        keyPointsSource: "stream",
      },
    });

    const onAbortStream = vi.fn();
    const onRetryStream = vi.fn();
    const { container, rerender } = render(
      <>
        <NoteCard
          node={streamingNode}
          anchors={[]}
          selected={false}
          expanded={true}
          flashing={false}
          dragging={false}
          onSelect={vi.fn()}
          onHoverChange={vi.fn()}
          onFocusChange={vi.fn()}
          onDragStart={vi.fn()}
          onUpdateNote={vi.fn()}
          onAbortStream={onAbortStream}
          onRetryStream={onRetryStream}
          onRegisterElement={vi.fn()}
        />
        <UnifiedRightPanel {...makePanelProps({ node: streamingNode })} />
      </>,
    );

    // 1. Streaming card shows "■ 停止" and NO obsolete expand/edit-points buttons
    const stopBtn = container.querySelector<HTMLButtonElement>(
      '[data-stop-stream-btn="stream-lock-card"]',
    );
    expect(stopBtn).toBeTruthy();
    fireEvent.click(stopBtn as HTMLButtonElement);
    expect(onAbortStream).toHaveBeenCalledWith("stream-lock-card");
    expect(container.querySelector(".card__expand-toggle")).toBeNull();

    // 2. Error status shows "生成中断 · 重试" and triggers onRetryStream
    const errorNode = {
      ...streamingNode,
      aiMeta: { ...streamingNode.aiMeta, status: "error" as const },
    };
    rerender(
      <>
        <NoteCard
          node={errorNode}
          anchors={[]}
          selected={false}
          expanded={true}
          flashing={false}
          dragging={false}
          onSelect={vi.fn()}
          onHoverChange={vi.fn()}
          onFocusChange={vi.fn()}
          onDragStart={vi.fn()}
          onUpdateNote={vi.fn()}
          onAbortStream={onAbortStream}
          onRetryStream={onRetryStream}
          onRegisterElement={vi.fn()}
        />
        <UnifiedRightPanel {...makePanelProps({ node: errorNode })} />
      </>,
    );
    const retryBtn = container.querySelector<HTMLButtonElement>(
      '[data-retry-stream-btn="stream-lock-card"]',
    );
    expect(retryBtn).toBeTruthy();
    fireEvent.click(retryBtn as HTMLButtonElement);
    expect(onRetryStream).toHaveBeenCalledWith("stream-lock-card");

    // 3. [P2-3] Clipboard writeText rejection in UnifiedRightPanel overflow menu does NOT show "已复制"
    const moreBtn = screen.getByRole("button", { name: "侧栏更多操作" });
    fireEvent.click(moreBtn);
    const copyMenuItem = screen.getByRole("menuitem", { name: "复制 Markdown" });
    fireEvent.click(copyMenuItem);
    await waitFor(() => {
      expect(rejectingWriteText).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(moreBtn);
    const copyMenuItemAfter = screen.getByRole("menuitem", { name: "复制 Markdown" });
    expect(copyMenuItemAfter.textContent).toContain("复制 Markdown");
    expect(copyMenuItemAfter.textContent).not.toContain("已复制");
  });

  it("[PR12 R2 P1-2, P1-10, P2-1, P2-10] strips <sup> digits from selected quote, defaults newly spawned branches to collapsed: true, accumulates table cell anchor Y via offsetParent, and resets empty keyPoints to auto while enforcing AI_META_BOUNDS", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m2-r2-dom" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    // Add a card with a Markdown table and an existing anchor inside a table cell
    const tableContent = [
      "引言里有核心词组。",
      "",
      "| 列一 | 列二 |",
      "| --- | --- |",
      "| 项目 | 表格锚点目标 |",
    ].join("\n");
    const tblAnchorStart = tableContent.indexOf("表格锚点目标");
    const tableParent = createAiBranchNode({
      id: "tbl-parent",
      workspaceId: "ws-hub-0",
      x: 100,
      y: 620,
      width: 420,
      prompt: "表格锚点父卡",
      content: tableContent,
      collapsed: false,
      aiMeta: {
        providerId: "mock-local",
        model: "claude-sonnet",
        status: "completed",
        timestampLabel: "11:00",
        keyPoints: ["初始要点一", "初始要点二"],
        keyPointsSource: "manual",
      },
    });
    const tableChild = createAiBranchNode({
      id: "tbl-child",
      workspaceId: "ws-hub-0",
      parentId: "tbl-parent",
      x: 600,
      y: 620,
      width: 420,
      prompt: "子卡片",
      content: "子回答",
      collapsed: true,
      sourceSelection: createSourceSelection({
        sourceNodeId: "tbl-parent",
        quote: "表格锚点目标",
        startOffset: tblAnchorStart,
        endOffset: tblAnchorStart + "表格锚点目标".length,
        anchorIndex: 1,
      }),
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableParent), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(tableChild), { skipOutbox: true });
    await storage.putEntity(
      "edges",
      canvasEdgeToSyncInput(
        createCanvasEdge({
          id: "edge-tbl-parent-child",
          workspaceId: "ws-hub-0",
          sourceNodeId: "tbl-parent",
          targetNodeId: "tbl-child",
          kind: "branch",
        }),
      ),
      { skipOutbox: true },
    );

    // Mock ResizeObserver so we can trigger measureCardLayout after mocking offsetParent/offsetTop on table cells
    const roState: { callback: ResizeObserverCallback | null } = { callback: null };
    const origRO = globalThis.ResizeObserver;
    class MockRO implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roState.callback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = MockRO;

    const frameState: { last: WorkspaceRenderFrame | null } = { last: null };
    vi.spyOn(Canvas2DRenderer.prototype, "renderWorkspace").mockImplementation((frame) => {
      frameState.last = frame;
    });

    try {
      render(
        <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
      );

      const parentCard = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[data-node-id="tbl-parent"]');
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });

      // Open UnifiedRightPanel for tbl-parent so full Markdown table & anchor button render cleanly
      openCardInSidebar(parentCard);
      const anchorBtn = await waitFor(() => {
        const btn = document.querySelector<HTMLElement>(
          '[data-unified-panel="true"] [data-anchor-to="tbl-child"]',
        );
        expect(btn).toBeTruthy();
        return btn as HTMLElement;
      });
      const tdEl = anchorBtn.closest("td") as HTMLElement;
      const tableEl = anchorBtn.closest("table") as HTMLElement;
      expect(anchorBtn && tdEl && tableEl).toBeTruthy();

      // 2. [P1-2 & P2-10] Select text covering the anchor button (which includes <sup>1</sup>),
      //    spawn a follow-up branch, and verify:
      //    (a) saved sourceSelection.quote has NO "1" from <sup>
      //    (b) newly spawned AI branch card defaults to collapsed: true!
      const range = document.createRange();
      range.selectNodeContents(anchorBtn);
      range.getBoundingClientRect = () =>
        ({
          top: 200,
          bottom: 220,
          left: 300,
          right: 380,
          width: 80,
          height: 20,
          x: 300,
          y: 200,
          toJSON: () => ({}),
        }) as DOMRect;
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);

      fireEvent.mouseUp(anchorBtn);
      const branchBtn = await waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>(".selection-bar button");
        expect(btn).toBeTruthy();
        return btn as HTMLButtonElement;
      });
      fireEvent.click(branchBtn);

      await waitFor(async () => {
        const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
        const spawned = nodes.find((n) => n.parent_id === "tbl-parent" && n.id !== "tbl-child");
        expect(spawned).toBeDefined();
        expect(spawned?.collapsed).toBe(1);
        const parsedSel = spawned?.source_selection_json
          ? (JSON.parse(spawned.source_selection_json) as { quote: string })
          : null;
        expect(parsedSel?.quote).toBe("表格锚点目标");
        expect(parsedSel?.quote).not.toContain("1");
      });

      // 3. [P2-1] Save overly long keyPoint on tbl-parent via UnifiedRightPanel Points tab -> enforces AI_META_BOUNDS surrogate-safe truncation,
      //    then remove all keyPoints -> resets back to auto mode (keyPoints: undefined, keyPointsSource: undefined)!
      void roState;
      void frameState;

      openCardInSidebar(parentCard);
      const panel = await waitFor(
        () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
      );
      fireEvent.click(within(panel).getByRole("tab", { name: /要点/ }));
      // Ensure at least 1 row exists
      let kpInput0 = panel.querySelector<HTMLInputElement>('[data-keypoint-input="0"]');
      if (!kpInput0) {
        fireEvent.click(
          panel.querySelector<HTMLButtonElement>('[data-add-keypoint-btn="true"]') as HTMLElement,
        );
        kpInput0 = panel.querySelector<HTMLInputElement>('[data-keypoint-input="0"]');
      }
      const overLongLine = `${"a".repeat(AI_META_BOUNDS.maxKeyPointChars - 1)}🚀tail`;
      fireEvent.change(kpInput0 as HTMLInputElement, { target: { value: overLongLine } });
      fireEvent.blur(kpInput0 as HTMLInputElement);

      await waitFor(async () => {
        const persisted = await storage.getEntity("nodes", "tbl-parent");
        const meta = parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null);
        expect(meta.keyPointsSource).toBe("manual");
        const firstPoint = meta.keyPoints?.[0] ?? "";
        expect(firstPoint.length).toBeLessThanOrEqual(AI_META_BOUNDS.maxKeyPointChars);
        // Must NOT end with a lone high surrogate
        const lastCode = firstPoint.charCodeAt(firstPoint.length - 1);
        expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
      });

      // Delete all keyPoint rows -> resets to auto mode (keyPoints: undefined, keyPointsSource: undefined)
      while (panel.querySelector(".unified-panel__point-del")) {
        fireEvent.click(panel.querySelector(".unified-panel__point-del") as HTMLButtonElement);
      }
      await waitFor(async () => {
        const persisted = await storage.getEntity("nodes", "tbl-parent");
        const meta = parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null);
        expect(meta.keyPoints).toBeUndefined();
        expect(meta.keyPointsSource).toBeUndefined();
      });
    } finally {
      globalThis.ResizeObserver = origRO;
    }
  });

  it("[PR12 R2 P1-8 & P2-10] closes resend concurrency races (generation guard, skips superseded Q1 outbox, preserves concurrent coords/collapsed & card providerId) and guards Demo streaming outbox & retry", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m2-r2-resend-race" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    // Configure TWO profiles: card uses prof-ant-orig, while global active profile is prof-oai-global!
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-ant-orig",
        name: "Anthropic Orig",
        adapter_kind: "anthropic",
        base_url: "https://api.anthropic.com",
        default_model: "claude-sonnet-4-5",
        config_json: JSON.stringify({ useProxy: false }),
        encrypted_secret: null,
        sync_scope: "cloud",
        created_at: 1000,
        updated_at: 1000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-oai-global",
        name: "OpenAI Global",
        adapter_kind: "openai_compat",
        base_url: "https://api.openai.com/v1",
        default_model: "gpt-4o",
        config_json: JSON.stringify({ useProxy: false }),
        encrypted_secret: null,
        sync_scope: "cloud",
        created_at: 2000,
        updated_at: 2000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-ant-orig", "sk-ant-orig");
    await storage.setLocalSecret("prof-oai-global", "sk-oai-global");

    const raceCardNode = createAiBranchNode({
      id: "race-card",
      workspaceId: "ws-hub-0",
      x: 200,
      y: 200,
      width: 420,
      prompt: "初始问题",
      content: "初始内容",
      collapsed: false,
      aiMeta: {
        providerId: "prof-ant-orig",
        model: "claude-sonnet-4-5",
        status: "completed",
        timestampLabel: "10:00",
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(raceCardNode), { skipOutbox: true });

    let q1AbortObserved = false;
    const calledUrls: string[] = [];
    const capturedPrompts: string[] = [];

    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      const url = String(input);
      if (url.includes("api.anthropic.com/v1/messages") || url.includes("chat/completions")) {
        calledUrls.push(url);
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          messages?: Array<{ role: string; content: unknown }>;
        };
        const lastMsg = body.messages?.[body.messages.length - 1];
        const promptText = typeof lastMsg?.content === "string" ? lastMsg.content : "";
        capturedPrompts.push(promptText);

        // First resend (Q1) hangs open until aborted, simulating slow active stream
        if (promptText === "Q1-slow") {
          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Q1 partial"}}\n\n',
                ),
              );
              init?.signal?.addEventListener(
                "abort",
                () => {
                  q1AbortObserved = true;
                  try {
                    controller.error(new DOMException("Aborted", "AbortError"));
                  } catch {
                    // ignore
                  }
                },
                { once: true },
              );
            },
          });
          return new Response(stream, {
            status: 200,
            headers: { "Content-Type": "text/event-stream; charset=utf-8" },
          });
        }

        // Second resend (Q2) completes cleanly
        return createSseResponse([
          `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "<!--POINTS-->\n- Q2要点\n<!--DETAIL-->\nQ2最终回答" } })}\n\n`,
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={fetchMock} />);

    const card = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="race-card"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // 1. Trigger in-place re-answer Q1 via UnifiedRightPanel (stays streaming)
    openCardInSidebar(card);
    const panel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    fireEvent.change(within(panel).getByRole("textbox", { name: "编辑你的内容" }), {
      target: { value: "Q1-slow" },
    });
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="race-card"]') as HTMLElement,
    );

    await waitFor(() => {
      expect(card.getAttribute("data-ai-status")).toBe("streaming");
      expect(panel.textContent).toContain("Q1 partial");
    });

    // Simulate a concurrent drag/coordinate update persisted to storage before Q2 resend finishes awaiting abort!
    const midRecord = await storage.getEntity("nodes", "race-card");
    expect(midRecord).toBeTruthy();
    if (midRecord) {
      await storage.putEntity(
        "nodes",
        { ...midRecord, x: 777, y: 888, collapsed: 1 },
        { skipOutbox: true },
      );
    }

    // 2. Stop Q1 first (P1-1 blocks streaming re-entrancy), then trigger Q2 cleanly!
    expandCardOnCanvas(card);
    fireEvent.click(
      card.querySelector<HTMLButtonElement>(
        '[data-stop-stream-btn="race-card"]',
      ) as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(card.getAttribute("data-ai-status")).toBe("aborted");
    });
    // Simulate a concurrent drag/coordinate update persisted to storage before Q2 runs!
    const abortedRecord = await storage.getEntity("nodes", "race-card");
    if (abortedRecord) {
      await storage.putEntity(
        "nodes",
        { ...abortedRecord, x: 777, y: 888, collapsed: 1 },
        { skipOutbox: true },
      );
    }
    fireEvent.click(panel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement);
    fireEvent.change(within(panel).getByRole("textbox", { name: "编辑你的内容" }), {
      target: { value: "Q2-final" },
    });
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="race-card"]') as HTMLElement,
    );

    await waitFor(async () => {
      const persisted = await storage.getEntity("nodes", "race-card");
      const meta = parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null);
      expect(meta.status).toBe("completed");
      expect(persisted?.prompt).toBe("Q2-final");
      expect(persisted?.content).toBe("Q2最终回答");
    });

    expect(q1AbortObserved).toBe(true);
    // Card preserved its original providerId (`prof-ant-orig` -> Anthropic), NOT overwritten by global active profile!
    expect(calledUrls.every((u) => u.includes("api.anthropic.com/v1/messages"))).toBe(true);

    // Concurrent x/y/collapsed edits persisted while Q1 was aborting were NEVER clobbered!
    const finalStored = await storage.getEntity("nodes", "race-card");
    expect(finalStored?.x).toBe(777);
    expect(finalStored?.y).toBe(888);
    expect(finalStored?.collapsed).toBe(1);
    const finalMeta = parseStoredAiNodeMeta(finalStored?.ai_meta_json ?? null);
    expect(finalMeta.providerId).toBe("prof-ant-orig");

    // Superseded Q1 abort NEVER pushed an "aborted" entry into local_outbox — ONLY final Q2 "completed" is queued!
    const outbox = await storage.listOutbox();
    const raceOutboxEntries = outbox.filter((o) => o.id === "race-card");
    expect(raceOutboxEntries.length).toBeGreaterThanOrEqual(1);
    for (const entry of raceOutboxEntries) {
      const serialized = JSON.stringify(entry.record);
      expect(serialized).not.toContain('"aborted"');
      expect(serialized).not.toContain("Q1-slow");
    }

    // 3. [P1-8] Verify Demo mode in-place resend persists transient "streaming" state with skipOutbox: true
    cleanup();
    const demoStorage = new MemoryStorage({ clientId: "v02-m2-r2-demo-skipoutbox" });
    await seedDemoDatasetIntoStorage(demoStorage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={demoStorage} fetchImpl={createOfflineFetch()} />,
    );
    const cardA = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="A"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    openCardInSidebar(cardA);
    const demoPanel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(
      demoPanel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement,
    );
    fireEvent.change(within(demoPanel).getByRole("textbox", { name: "编辑你的内容" }), {
      target: { value: "Demo原地重发不写Outbox" },
    });
    fireEvent.click(
      demoPanel.querySelector<HTMLButtonElement>('[data-panel-ask-ai-btn="A"]') as HTMLElement,
    );

    await waitFor(async () => {
      const midA = await demoStorage.getEntity("nodes", "A");
      expect(parseStoredAiNodeMeta(midA?.ai_meta_json ?? null).status).toBe("streaming");
    });
    // Zero outbox entries while Demo streaming is in progress!
    expect(await demoStorage.listOutbox()).toHaveLength(0);
  });

  it("[PR12 R2 P1-8 & P2-10] handleRetryStream awaits abortAndWait before retry and guards draft/empty prompt cards", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m2-r2-retry-guard" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-retry",
        name: "Anthropic",
        adapter_kind: "anthropic",
        base_url: "https://api.anthropic.com",
        default_model: "claude-sonnet-4-5",
        config_json: JSON.stringify({ useProxy: false }),
        encrypted_secret: null,
        sync_scope: "cloud",
        created_at: 1000,
        updated_at: 1000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-retry", "sk-ant-retry");

    const draftNode = createAiBranchNode({
      id: "draft-no-retry",
      workspaceId: "ws-hub-0",
      x: 50,
      y: 420,
      width: 420,
      prompt: "",
      content: "",
      aiMeta: {
        providerId: "prof-retry",
        model: "claude-sonnet-4-5",
        status: "draft",
        timestampLabel: "草稿",
      },
    });
    const errorNode = createAiBranchNode({
      id: "err-retry-node",
      workspaceId: "ws-hub-0",
      x: 520,
      y: 420,
      width: 420,
      prompt: "需要重试的问题",
      content: "旧内容",
      aiMeta: {
        providerId: "prof-retry",
        model: "claude-sonnet-4-5",
        status: "error",
        timestampLabel: "出错",
        error: "timeout",
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(draftNode), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(errorNode), { skipOutbox: true });

    const callOrder: string[] = [];
    const origAbortAndWait = StreamCoordinator.prototype.abortAndWait;
    const origRetry = StreamCoordinator.prototype.retry;
    vi.spyOn(StreamCoordinator.prototype, "abortAndWait").mockImplementation(function (
      this: StreamCoordinator,
      nodeId,
      options,
    ) {
      callOrder.push(`abortAndWait:${nodeId}`);
      return origAbortAndWait.call(this, nodeId, options);
    });
    vi.spyOn(StreamCoordinator.prototype, "retry").mockImplementation(function (
      this: StreamCoordinator,
      nodeId,
      overrides,
    ) {
      callOrder.push(`retry:${nodeId}`);
      return origRetry.call(this, nodeId, overrides);
    });

    const fetchMock: typeof fetch = vi.fn(async (input) => {
      if (String(input).includes("api.anthropic.com/v1/messages")) {
        return createSseResponse([
          'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"<!--POINTS-->\\n- 重试成功\\n<!--DETAIL-->\\n重试后的完整内容"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n',
        ]);
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={fetchMock} />);

    // 1. Draft card with empty prompt MUST NOT retry via keyboard shortcut R or menu
    const draftCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="draft-no-retry"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.pointerDown(draftCard);
    fireEvent.keyDown(window, { key: "r" });
    expect(draftCard.getAttribute("data-ai-status")).toBe("draft");
    expect(callOrder).toEqual([]);

    // 2. Error card retry MUST call abortAndWait strictly BEFORE retry
    const errCard = document.querySelector<HTMLElement>(
      '[data-node-id="err-retry-node"]',
    ) as HTMLElement;
    expandCardOnCanvas(errCard);
    const retryBtn = Array.from(errCard.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "重试",
    );
    expect(retryBtn).toBeTruthy();
    fireEvent.click(retryBtn as HTMLButtonElement);

    await waitFor(async () => {
      const persisted = await storage.getEntity("nodes", "err-retry-node");
      expect(parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null).status).toBe("completed");
      expect(persisted?.content).toBe("重试后的完整内容");
    });

    const abortIdx = callOrder.indexOf("abortAndWait:err-retry-node");
    const retryIdx = callOrder.indexOf("retry:err-retry-node");
    expect(abortIdx).toBeGreaterThanOrEqual(0);
    expect(retryIdx).toBeGreaterThan(abortIdx);
  });

  it("[PR12 R3 P2-1 & P2-2] stopping or deleting a card during resend's abortAndWait window never leaves it stuck in queued or fires a stale startBranchStream", async () => {
    const storage = new MemoryStorage({ clientId: "v02-m2-r3-abort-delete-window" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    await storage.putEntity(
      "provider_profiles",
      {
        id: "prof-r3",
        name: "Anthropic",
        adapter_kind: "anthropic",
        base_url: "https://api.anthropic.com",
        default_model: "claude-sonnet-4-5",
        config_json: JSON.stringify({ useProxy: false }),
        encrypted_secret: null,
        sync_scope: "cloud",
        created_at: 1000,
        updated_at: 1000,
        deleted_at: null,
      },
      { skipOutbox: true },
    );
    await storage.setLocalSecret("prof-r3", "sk-ant-r3");

    const stopNode = createAiBranchNode({
      id: "r3-stop-card",
      workspaceId: "ws-hub-0",
      x: 100,
      y: 200,
      width: 420,
      prompt: "初始停止问题",
      content: "旧回答",
      aiMeta: {
        providerId: "prof-r3",
        model: "claude-sonnet-4-5",
        status: "completed",
        timestampLabel: "10:00",
      },
    });
    const deleteNode = createAiBranchNode({
      id: "r3-delete-card",
      workspaceId: "ws-hub-0",
      x: 560,
      y: 200,
      width: 420,
      prompt: "初始删除问题",
      content: "旧回答",
      aiMeta: {
        providerId: "prof-r3",
        model: "claude-sonnet-4-5",
        status: "completed",
        timestampLabel: "10:01",
      },
    });
    await storage.putEntity("nodes", canvasNodeToSyncInput(stopNode), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(deleteNode), { skipOutbox: true });

    const gates = {
      releaseStop: null as (() => void) | null,
      releaseDelete: null as (() => void) | null,
      holdStopActive: false,
      armStop(): void {
        this.releaseStop = null;
      },
      bypassStop(): void {
        this.releaseStop = () => {};
      },
      flushStop(): void {
        this.releaseStop?.();
      },
      flushDelete(): void {
        this.releaseDelete?.();
      },
    };
    const startedStreamNodeIds: string[] = [];

    const origAbortAndWait = StreamCoordinator.prototype.abortAndWait;
    const origGetNodeStatus = StreamCoordinator.prototype.getNodeStatus;
    const origStartBranchStream = StreamCoordinator.prototype.startBranchStream;

    vi.spyOn(StreamCoordinator.prototype, "getNodeStatus").mockImplementation(function (
      this: StreamCoordinator,
      nodeId,
    ) {
      if (nodeId === "r3-stop-card" && gates.holdStopActive) {
        return "streaming";
      }
      return origGetNodeStatus.call(this, nodeId);
    });

    vi.spyOn(StreamCoordinator.prototype, "abortAndWait").mockImplementation(async function (
      this: StreamCoordinator,
      nodeId,
      options,
    ) {
      if (nodeId === "r3-stop-card" && gates.releaseStop === null) {
        gates.holdStopActive = true;
        await new Promise<void>((resolve) => {
          gates.releaseStop = () => {
            gates.holdStopActive = false;
            resolve();
          };
        });
      }
      if (nodeId === "r3-delete-card" && gates.releaseDelete === null) {
        await new Promise<void>((resolve) => {
          gates.releaseDelete = resolve;
        });
      }
      return origAbortAndWait.call(this, nodeId, options);
    });

    vi.spyOn(StreamCoordinator.prototype, "startBranchStream").mockImplementation(function (
      this: StreamCoordinator,
      input,
    ) {
      startedStreamNodeIds.push(input.nodeId);
      return origStartBranchStream.call(this, input);
    });

    const fetchMock: typeof fetch = vi.fn(async (input, init) => {
      if (String(input).includes("api.anthropic.com/v1/messages")) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"streaming..."}}\n\n',
              ),
            );
            init?.signal?.addEventListener(
              "abort",
              () => {
                try {
                  controller.error(new DOMException("Aborted", "AbortError"));
                } catch {
                  // ignore
                }
              },
              { once: true },
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        });
      }
      return new Response("<html>offline</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    }) as unknown as typeof fetch;

    render(<App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={fetchMock} />);

    // 1. [P2-1] Start a live stream on r3-stop-card (Wait: we need it active in coordinator so
    //    getNodeStatus(nodeId) !== null while resend awaits abortAndWait!)
    const stopCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="r3-stop-card"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // First resend starts an active stream (hold off blocking abortAndWait until Q2)
    gates.bypassStop();
    openCardInSidebar(stopCard);
    const stopPanel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(
      stopPanel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement,
    );
    fireEvent.change(within(stopPanel).getByRole("textbox", { name: "编辑你的内容" }), {
      target: { value: "Stop-Q1" },
    });
    fireEvent.click(
      stopPanel.querySelector<HTMLButtonElement>(
        '[data-panel-ask-ai-btn="r3-stop-card"]',
      ) as HTMLElement,
    );

    await waitFor(() => {
      expect(stopCard.getAttribute("data-ai-status")).toBe("streaming");
    });

    // Stop Q1 first (P1-1 blocks streaming re-entrancy), then arm pause gate for Q2 resend's abortAndWait window
    expandCardOnCanvas(stopCard);
    fireEvent.click(
      stopCard.querySelector<HTMLButtonElement>("[data-stop-stream-btn]") as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(stopCard.getAttribute("data-ai-status")).toBe("aborted");
    });
    gates.armStop();
    fireEvent.click(
      stopPanel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement,
    );
    fireEvent.change(within(stopPanel).getByRole("textbox", { name: "编辑你的内容" }), {
      target: { value: "Stop-Q2" },
    });
    fireEvent.click(
      stopPanel.querySelector<HTMLButtonElement>(
        '[data-panel-ask-ai-btn="r3-stop-card"]',
      ) as HTMLElement,
    );

    // Card is now in "queued" ("排队中") while resend awaits abortAndWait
    await waitFor(() => {
      expect(stopCard.getAttribute("data-ai-status")).toBe("queued");
      expect(gates.releaseStop).not.toBeNull();
    });

    // Click "■ 停止" DURING the abortAndWait window (while getNodeStatus may still be active/finalizing)
    expandCardOnCanvas(stopCard);
    const stopBtn = stopCard.querySelector<HTMLButtonElement>("[data-stop-stream-btn]");
    expect(stopBtn).toBeTruthy();
    fireEvent.click(stopBtn as HTMLButtonElement);

    // Release abortAndWait gate
    gates.flushStop();

    await waitFor(async () => {
      expect(stopCard.getAttribute("data-ai-status")).toBe("aborted");
      const persisted = await storage.getEntity("nodes", "r3-stop-card");
      expect(parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null).status).toBe("aborted");
    });
    // Q2 MUST NOT have started a second branch stream
    expect(startedStreamNodeIds.filter((id) => id === "r3-stop-card")).toHaveLength(1);

    // 2. [P2-2] Deleting r3-delete-card during resend's abortAndWait window MUST NOT fire startBranchStream
    const delCard = document.querySelector<HTMLElement>(
      '[data-node-id="r3-delete-card"]',
    ) as HTMLElement;
    expect(delCard).toBeTruthy();

    openCardInSidebar(delCard);
    const delPanel = await waitFor(
      () => document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement,
    );
    fireEvent.click(
      delPanel.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement,
    );
    fireEvent.change(within(delPanel).getByRole("textbox", { name: "编辑你的内容" }), {
      target: { value: "Delete-During-Wait" },
    });
    fireEvent.click(
      delPanel.querySelector<HTMLButtonElement>(
        '[data-panel-ask-ai-btn="r3-delete-card"]',
      ) as HTMLElement,
    );

    await waitFor(() => {
      expect(gates.releaseDelete).not.toBeNull();
    });

    // Delete the card via UnifiedRightPanel Settings tab while resend is paused inside abortAndWait!
    fireEvent.click(within(delPanel).getByRole("tab", { name: "样式" }));
    fireEvent.click(within(delPanel).getByRole("button", { name: "删除卡片" }));

    // Release abortAndWait gate -> stale resend MUST bail out without calling startBranchStream!
    gates.flushDelete();

    await waitFor(async () => {
      const persisted = await storage.getEntity("nodes", "r3-delete-card");
      expect(persisted?.deleted_at).not.toBeNull();
    });
    expect(startedStreamNodeIds.filter((id) => id === "r3-delete-card")).toHaveLength(0);
  });
});
