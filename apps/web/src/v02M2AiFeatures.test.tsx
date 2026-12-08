import { createAiBranchNode } from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { parseStoredAiNodeMeta } from "./adapters/storage.js";
import { AiBranchCard } from "./components/AiBranchCard.js";
import { createDemoDataset } from "./data/demoDataset.js";
import {
  canvasNodeToSyncInput,
  seedDemoDatasetIntoStorage,
} from "./persistence/spatialPersistence.js";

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

    const draftInput = await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>(
        '[data-draft-prompt-input="draft-ai-1"]',
      );
      expect(el).toBeTruthy();
      return el as HTMLTextAreaElement;
    });

    const draftCard = document.querySelector('[data-node-id="draft-ai-1"]') as HTMLElement;
    const sendBtn = draftCard.querySelector<HTMLButtonElement>(".card__action-btn--primary");
    expect(sendBtn?.textContent?.trim()).toBe("发送 ⌘↵");
    expect(sendBtn?.disabled).toBe(true);

    // Type prompt
    draftInput.focus();
    fireEvent.change(draftInput, { target: { value: "空白卡片如何高效启动思考？" } });
    expect(sendBtn?.disabled).toBe(false);

    // IME composition Cmd+Enter MUST NOT submit
    fireEvent.keyDown(draftInput, {
      key: "Enter",
      metaKey: true,
      isComposing: true,
      keyCode: 229,
    });
    expect(draftCard.getAttribute("data-ai-status")).toBe("draft");

    // Escape blurs input WITHOUT exiting workspace
    fireEvent.keyDown(draftInput, { key: "Escape" });
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
    expect(draftCard.getAttribute("data-ai-status")).toBe("draft");

    // Clicking "发送 ⌘↵" transitions out of draft into Plan-A streaming and persists cleanly
    fireEvent.click(sendBtn as HTMLButtonElement);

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
  });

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

    // 1. Historical v0.1 card A has NO aiMeta.keyPoints -> collapsing derives fallback keyPoints automatically
    const cardA = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="A"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    // No cache hit on A -> must NOT show "· 已缓存"
    expect(cardA.querySelector(".card__meta")?.textContent).not.toContain("已缓存");

    const collapseBtnA = Array.from(cardA.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("收起为要点"),
    );
    expect(collapseBtnA).toBeTruthy();
    fireEvent.click(collapseBtnA as HTMLButtonElement);

    await waitFor(() => {
      expect(cardA.getAttribute("data-ai-collapsed")).toBe("true");
      expect(cardA.querySelector('[data-card-keypoints="A"]')).toBeTruthy();
    });
    expect(cardA.textContent).toContain("展开完整回答 ·");
    expect(cardA.querySelectorAll(".card__keypoints-list li").length).toBeGreaterThanOrEqual(2);

    // Expanding A back renders SafeMarkdown body again
    const expandBtnA = Array.from(cardA.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("展开完整回答"),
    );
    fireEvent.click(expandBtnA as HTMLButtonElement);
    await waitFor(() => {
      expect(cardA.getAttribute("data-ai-collapsed")).toBe("false");
      expect(cardA.querySelector('[data-card-body-id="A"]')).toBeTruthy();
    });

    // 2. Submit draft card `cached-ai` (collapsed: true) -> hits Anthropic SSE with cache_read_input_tokens=1280
    const cachedInput = document.querySelector<HTMLTextAreaElement>(
      '[data-draft-prompt-input="cached-ai"]',
    ) as HTMLTextAreaElement;
    fireEvent.change(cachedInput, { target: { value: "解释 Prompt Caching 如何工作" } });
    fireEvent.keyDown(cachedInput, { key: "Enter", metaKey: true });

    const cachedCard = document.querySelector<HTMLElement>(
      '[data-node-id="cached-ai"]',
    ) as HTMLElement;
    await waitFor(() => {
      expect(cachedCard.getAttribute("data-ai-status")).toBe("completed");
    });

    // Restrained "· 已缓存" micro-badge appears in metadata line
    expect(cachedCard.querySelector(".card__meta")?.textContent).toContain("· 已缓存");
    // Collapsed state shows streamed key points + "展开完整回答 · N 字"
    expect(cachedCard.textContent).toContain("Prompt Caching 复用共享祖先前缀");
    expect(cachedCard.textContent).toContain("展开完整回答 ·");

    // 3. Inline manual keyPoints edit persists keyPointsSource === "manual"
    const editKpBtn = Array.from(cachedCard.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "编辑要点",
    );
    expect(editKpBtn).toBeTruthy();
    fireEvent.click(editKpBtn as HTMLButtonElement);

    const kpEditor = screen.getByLabelText("编辑要点") as HTMLTextAreaElement;
    // Escape cancels without exiting workspace
    fireEvent.keyDown(kpEditor, { key: "Escape" });
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
    expect(screen.queryByLabelText("编辑要点")).toBeNull();

    // Re-open and save manual points
    fireEvent.click(
      Array.from(cachedCard.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === "编辑要点",
      ) as HTMLButtonElement,
    );
    const kpEditor2 = screen.getByLabelText("编辑要点") as HTMLTextAreaElement;
    fireEvent.change(kpEditor2, {
      target: { value: "手工要点 Alpha\n手工要点 Beta" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存要点" }));

    await waitFor(async () => {
      const persisted = await storage.getEntity("nodes", "cached-ai");
      const meta = parseStoredAiNodeMeta(persisted?.ai_meta_json ?? null);
      expect(meta.keyPoints).toEqual(["手工要点 Alpha", "手工要点 Beta"]);
      expect(meta.keyPointsSource).toBe("manual");
    });

    // 4. Expand collapsed card -> renders SafeMarkdown heading, bold, inline code, and "收起为要点"
    const expandCachedBtn = Array.from(cachedCard.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("展开完整回答"),
    );
    fireEvent.click(expandCachedBtn as HTMLButtonElement);
    await waitFor(() => {
      expect(cachedCard.querySelector("h2")?.textContent).toBe("缓存与流式解析");
      expect(cachedCard.querySelector("strong")?.textContent).toBe("纯黑白 Markdown");
      expect(cachedCard.querySelector("code")?.textContent).toBe("inlineCode");
      expect(cachedCard.textContent).toContain("收起为要点");
    });

    // 5. In-place resend preserves manual keyPoints (Planner §3.2) while updating answer body
    const promptBtn = cachedCard.querySelector<HTMLButtonElement>(".card__question--editable");
    expect(promptBtn).toBeTruthy();
    fireEvent.click(promptBtn as HTMLButtonElement);

    const promptEditor = document.querySelector<HTMLTextAreaElement>(
      '[data-prompt-editor="cached-ai"]',
    ) as HTMLTextAreaElement;
    fireEvent.change(promptEditor, { target: { value: "修改后的新问题：再讲一遍" } });
    fireEvent.click(screen.getByRole("button", { name: "原地重发" }));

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
    const originalPromptC = cardC.querySelector(".card__question")?.textContent?.trim() ?? "";
    expect(originalPromptC).toContain("学习策略");

    // 1. Click prompt on C -> edit -> click "分叉新答"
    fireEvent.click(cardC.querySelector(".card__question") as HTMLElement);
    const editorC1 = document.querySelector<HTMLTextAreaElement>(
      '[data-prompt-editor="C"]',
    ) as HTMLTextAreaElement;
    expect(editorC1).toBeTruthy();
    fireEvent.change(editorC1, { target: { value: "分叉新视角：如何用视觉线索触发启动？" } });
    fireEvent.click(screen.getByRole("button", { name: "分叉新答" }));

    // Original card C is untouched, while a sibling ai_branch under parentId === "A" is spawned!
    expect(cardC.querySelector(".card__question")?.textContent?.trim()).toBe(originalPromptC);

    await waitFor(async () => {
      const nodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      const sibling = nodes.find(
        (n) => n.prompt === "分叉新视角：如何用视觉线索触发启动？" && n.id !== "C",
      );
      expect(sibling).toBeDefined();
      expect(sibling?.parent_id).toBe("A");
      const edges = await storage.listEntities("edges", { workspaceId: "ws-hub-0" });
      expect(edges.some((e) => e.source_node_id === "A" && e.target_node_id === sibling?.id)).toBe(
        true,
      );
    });

    // 2. Click prompt on C -> trigger first 原地重发 (starts streaming), then immediately edit & 原地重发 again while streaming!
    fireEvent.click(cardC.querySelector(".card__question") as HTMLElement);
    const editorC2 = document.querySelector<HTMLTextAreaElement>(
      '[data-prompt-editor="C"]',
    ) as HTMLTextAreaElement;
    fireEvent.change(editorC2, { target: { value: "第一次原地重发问题" } });
    fireEvent.click(screen.getByRole("button", { name: "原地重发" }));

    await waitFor(() => {
      expect(cardC.getAttribute("data-ai-status")).toBe("streaming");
    });

    // Immediately edit prompt while STILL streaming and trigger second 原地重发
    fireEvent.click(cardC.querySelector(".card__question") as HTMLElement);
    const editorC3 = document.querySelector<HTMLTextAreaElement>(
      '[data-prompt-editor="C"]',
    ) as HTMLTextAreaElement;
    fireEvent.change(editorC3, { target: { value: "第二次打断后原地重发问题" } });
    fireEvent.click(screen.getByRole("button", { name: "原地重发" }));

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
  });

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
    const { container } = render(
      <AiBranchCard
        node={node}
        childCount={2}
        anchors={[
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
        ]}
        selected={false}
        flashing={false}
        dragging={false}
        onSelect={vi.fn()}
        onHoverChange={vi.fn()}
        onFocusChange={vi.fn()}
        onDragStart={vi.fn()}
        onJumpToNode={onJump}
        onHighlightEdge={onHighlight}
        onSpawnFollowUps={vi.fn()}
        onAbortStream={vi.fn()}
        onRegisterElement={vi.fn()}
      />,
    );

    expect(container.querySelector(".card__meta")?.textContent).toContain("· 已缓存");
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
});
