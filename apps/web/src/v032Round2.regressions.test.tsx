import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createAiBranchNode,
  createNoteNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
  createWorkspace,
  type ProviderProfile,
  type SyncNodeRecord,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import {
  extractTargetHostname,
  maskApiKeyInText,
  sanitizeDisplayUrl,
  testModelConnection,
} from "./adapters/model/testConnection.js";
import { PhysicsEngine } from "./canvas/physicsEngine.js";
import { ModelSettingsContent } from "./components/ModelDrawer.js";
import { UnifiedRightPanel, type UnifiedRightPanelProps } from "./components/UnifiedRightPanel.js";

function makePanelProps(
  overrides: Partial<UnifiedRightPanelProps> & Pick<UnifiedRightPanelProps, "node">,
): UnifiedRightPanelProps {
  const noop = () => {};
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
    onSelectTab: noop,
    onChangeDetailEditing: noop,
    onSwitchFromCanvasToPanelEdit: noop,
    onClose: noop,
    onLocateCard: noop,
    onEnterCanvasEdit: noop,
    onToggleRoot: noop,
    onConvertKind: noop,
    onSwitchAiModel: noop,
    onUpdateNote: noop,
    onUpdateUserPrompt: noop,
    onUpdateAiAnswer: noop,
    onUpdateKeyPoints: noop,
    onExtractKeyPoints: noop,
    onAskAi: noop,
    onAbortStream: noop,
    onRetryAi: noop,
    onForkWithModel: noop,
    onRestorePreviousAiVersion: noop,
    onDeleteAiAnswer: noop,
    onSubmitFollowUp: noop,
    onUpdateTable: noop,
    onGenerateTableWithAi: noop,
    onAbortTableStream: noop,
    onUpdateTimelineHeader: noop,
    onUpdateTimelineRange: noop,
    onUpdateTimelineLane: noop,
    onToggleTaskStatus: noop,
    onAddTimelineTask: noop,
    onJumpToNode: noop,
    onHighlightEdge: noop,
    onDeleteNode: noop,
    ...overrides,
  };
}

import { TimelineTaskCard } from "./components/TimelineTaskCard.js";
import { canvasNodeToSyncInput, workspaceToSyncInput } from "./persistence/spatialPersistence.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new TypeError("offline");
  }) as unknown as typeof fetch;
}

function createCloudSyncFetch(options: {
  onPull: () => { headSeq: number; nodes?: SyncNodeRecord[] };
}): typeof fetch {
  const vaultSalt = "MDEyMzQ1Njc4OWFiY2RlZg==";
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/auth/status")) {
      return new Response(
        JSON.stringify({
          initialized: true,
          authenticated: true,
          hasEnvPassword: false,
          hasUsername: true,
          username: "fang",
          vaultSalt,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/sync/pull")) {
      const pull = options.onPull();
      return new Response(
        JSON.stringify({
          headSeq: pull.headSeq,
          nextCursor: pull.headSeq,
          hasMore: false,
          changes: {
            workspaces: [],
            workspace_links: [],
            nodes: pull.nodes ?? [],
            edges: [],
            provider_profiles: [],
            user_settings: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/api/sync/push")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        ops?: Array<{
          opId: string;
          entity: string;
          id: string;
          updatedAt: number;
          clientRev: number;
        }>;
      };
      const accepted = (body.ops ?? []).map((op, idx) => ({
        opId: op.opId,
        entity: op.entity,
        id: op.id,
        updatedAt: op.updatedAt,
        clientRev: op.clientRev,
        seq: 100 + idx,
      }));
      return new Response(JSON.stringify({ headSeq: 100, accepted, conflicts: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

function mockBrowserSelection(anchorNode: Node, selectedText: string) {
  const fullText = anchorNode.textContent ?? "";
  const idx = fullText.indexOf(selectedText);
  const textNode =
    anchorNode.nodeType === Node.TEXT_NODE
      ? anchorNode
      : (Array.from(anchorNode.childNodes).find(
          (child) => child.textContent?.includes(selectedText) ?? false,
        ) ?? anchorNode);

  const range = {
    commonAncestorContainer: anchorNode,
    startContainer: textNode,
    endContainer: textNode,
    startOffset: Math.max(0, idx),
    endOffset: Math.max(0, idx) + selectedText.length,
    getBoundingClientRect: () => ({
      left: 720,
      top: 260,
      right: 840,
      bottom: 282,
      width: 120,
      height: 22,
      x: 720,
      y: 260,
      toJSON: () => ({}),
    }),
  } as unknown as Range;

  const selection = {
    isCollapsed: false,
    rangeCount: 1,
    anchorNode: textNode,
    focusNode: textNode,
    toString: () => selectedText,
    getRangeAt: () => range,
    removeAllRanges: vi.fn(() => {
      (selection as { isCollapsed: boolean; rangeCount: number }).isCollapsed = true;
      (selection as { isCollapsed: boolean; rangeCount: number }).rangeCount = 0;
    }),
  } as unknown as Selection;

  vi.spyOn(window, "getSelection").mockReturnValue(selection);
  return selection;
}

describe("ADHD-Brainstorm PR #22 (v0.3.2) Round 2 — Root-Cause Regressions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.removeProperty("--font-scale");
  });

  // =========================================================================
  // [P1-1] Font-scale downward 24px overlap avoidance under default motion
  // =========================================================================
  it("[P1-1] PhysicsEngine.startAvoidance unfreezes frozen nodes and smoothly settles at target under default motion", () => {
    const engine = new PhysicsEngine("workspace_near_mid");
    engine.loadGraph(
      [
        { id: "n1", x: 100, y: 100, radius: 10, width: 380, height: 260 },
        { id: "n2", x: 100, y: 310, radius: 10, width: 380, height: 200 },
      ],
      [],
    );
    // Freeze n2 (e.g. selected or reading card) and verify startAvoidance wakes it cleanly
    engine.setFrozenNodes(["n2"], 1000);
    expect(engine.isNodeFrozen("n2", 1000)).toBe(true);

    const armed = engine.startAvoidance("n2", 100, 384);
    expect(armed).toBe(true);
    expect(engine.getNode("n2")?.avoiding).toBe(true);
    expect(engine.getNode("n2")?.avoidTargetY).toBe(384);

    // Even if passive reading-card sync tries to re-freeze n2 mid-glide, explicit avoidance finishes cleanly
    engine.setFrozenNodes(["n2"], 1016);
    let settled: Array<{ id: string; x: number; y: number }> = [];
    for (let i = 0; i < 180; i += 1) {
      const s = engine.step(1 / 60, { nowMs: 1016 + i * 16, reducedMotion: false });
      if (s.length > 0) {
        settled = s;
        break;
      }
    }
    expect(settled).toEqual([{ id: "n2", x: 100, y: 384 }]);
    expect(engine.getNode("n2")?.avoiding).toBe(false);
    expect(engine.getNode("n2")?.baseY).toBe(384);
  });

  it("[P1-1] switches font scale under default motion (NOT reduced motion) and pushes overlapping cards down >= 24px", async () => {
    const storage = new MemoryStorage();
    const ws = createWorkspace({
      id: "ws-font-avoid",
      title: "字号避让测试画布",
      hub: true,
      x: 0,
      y: 0,
    });
    const noteTop = createNoteNode({
      id: "note-top",
      workspaceId: ws.id,
      x: 120,
      y: 100,
      width: 360,
      height: 200,
      title: "顶部卡片",
      content: "第一段内容",
    });
    const noteBottom = createNoteNode({
      id: "note-bottom",
      workspaceId: ws.id,
      x: 120,
      y: 330,
      width: 360,
      height: 180,
      title: "下方卡片",
      content: "第二段内容",
    });

    await storage.putEntity("workspaces", workspaceToSyncInput(ws), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(noteTop), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(noteBottom), { skipOutbox: true });

    // Intercept RAF callbacks so we can drive deterministic default-motion physics frames
    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    let fakeNow = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => fakeNow);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      rafQueue.delete(id);
    });

    const stepFrames = (count: number, dtMs = 16) => {
      for (let i = 0; i < count; i += 1) {
        fakeNow += dtMs;
        const batch = Array.from(rafQueue.entries());
        rafQueue.clear();
        for (const [, cb] of batch) {
          cb(fakeNow);
        }
      }
    };

    render(<App storage={storage} initialWorkspaceId={ws.id} fetchImpl={createOfflineFetch()} />);

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="note-top"]')).toBeTruthy();
      expect(document.querySelector('[data-node-id="note-bottom"]')).toBeTruthy();
    });

    // Confirm we are running under DEFAULT motion (NOT reduced motion!)
    expect(document.documentElement.dataset.reducedMotion).toBe("false");

    // Simulate DOM reflow growth when font scale enlarges: note-top grows to 300px tall, overlapping note-bottom (y=330)
    const topEl = document.querySelector<HTMLElement>('[data-node-id="note-top"]') as HTMLElement;
    const bottomEl = document.querySelector<HTMLElement>(
      '[data-node-id="note-bottom"]',
    ) as HTMLElement;
    Object.defineProperty(topEl, "offsetHeight", { value: 300, configurable: true });
    Object.defineProperty(bottomEl, "offsetHeight", { value: 180, configurable: true });

    // Run a couple frames so physics engine loads the workspace graph in workspace_near_mid mode
    act(() => {
      stepFrames(3);
    });

    // Open Settings -> Appearance -> switch font scale to "超大" (xlarge)
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: "外观" }));
    const scaleGroup = await screen.findByRole("group", { name: "字号" });
    fireEvent.click(within(scaleGroup).getByRole("button", { name: "超大" }));

    // Drive default-motion avoidance spring frames until convergence
    act(() => {
      stepFrames(160, 16);
    });

    // note-top bottom = 100 + 300 = 400 -> note-bottom must be pushed to >= 424 (24px clearance)!
    await waitFor(async () => {
      const persistedBottom = await storage.getEntity("nodes", "note-bottom");
      expect(persistedBottom?.y).toBeGreaterThanOrEqual(424);
    });
    expect(Number.parseFloat(bottomEl.style.top)).toBeGreaterThanOrEqual(424);
  });

  // =========================================================================
  // [P1-3] & [P2-2] Mid-LOD editing exemption + Reduced-motion & editor/heading font scale CSS
  // =========================================================================
  it("[P1-3 & P2-2] exempts editing cards from mid-LOD hiding, keeps editor focusable, raises reduced-motion LOD specificity, and scales editor/body headings with --font-scale", async () => {
    const stylesCss = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

    // P1-3 CSS rules
    expect(stylesCss).toMatch(
      /\[data-lod="mid"\]\s+\.card\.is-editing\s+\.card__full\s*\{[^}]*opacity:\s*1;[^}]*visibility:\s*visible;/s,
    );
    expect(stylesCss).toMatch(
      /\[data-lod="mid"\]\s+\.card\.is-editing\s+\.card__mid\s*\{[^}]*opacity:\s*0;[^}]*visibility:\s*hidden;/s,
    );

    // P2-2 reduced-motion specificity for [data-lod="full"] .card__full & [data-lod="mid"] .card__mid
    const reducedMediaIdx = stylesCss.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(reducedMediaIdx).toBeGreaterThan(-1);
    const reducedBlock = stylesCss.slice(reducedMediaIdx);
    expect(reducedBlock).toContain('[data-lod="full"] .card__full');
    expect(reducedBlock).toContain('[data-lod="mid"] .card__mid');

    // P2-2 editor & body heading font scale tokens
    expect(stylesCss).toMatch(/\.md-editor\s+\.cm-content\s*\{[^}]*var\(--fs-body\)/s);
    expect(stylesCss).toMatch(/\.md-editor__fallback\s*\{[^}]*var\(--fs-body\)/s);
    expect(stylesCss).toMatch(
      /\.md--first-line-title\s+\.md__h1\.md__h-body,\s*\.md--first-line-title\s+\.md__h2\.md__h-body\s*\{[^}]*font-size:\s*var\(--fs-title\)/s,
    );
    expect(stylesCss).toMatch(
      /\.md--first-line-title\s+\.md__h3\.md__h-body,\s*\.md--first-line-title\s+\.md__h4\.md__h-body\s*\{[^}]*font-size:\s*var\(--fs-body\)/s,
    );

    // Component integration: double-click card while world has data-lod="mid" -> editor mounts & receives focus
    const storage = new MemoryStorage();
    render(
      <App storage={storage} initialWorkspaceId="ws-hub-0" fetchImpl={createOfflineFetch()} />,
    );
    const noteCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="D"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const worldEl = noteCard.closest<HTMLElement>("[data-lod]") as HTMLElement;
    expect(worldEl).toBeTruthy();
    worldEl.dataset.lod = "mid";

    fireEvent.doubleClick(noteCard);
    await waitFor(() => {
      expect(noteCard.classList.contains("is-editing")).toBe(true);
      expect(noteCard.getAttribute("data-editing")).toBe("true");
    });

    const cardFull = noteCard.querySelector<HTMLElement>(".card__full") as HTMLElement;
    expect(cardFull).toBeTruthy();
    const editorEl = cardFull.querySelector<HTMLElement>(
      "textarea, [contenteditable='true'], input",
    );
    expect(editorEl).toBeTruthy();
    editorEl?.focus();
    expect(cardFull.contains(document.activeElement)).toBe(true);
  });

  // =========================================================================
  // [P1-4] Clear ReadingPanel & SelectionFloatingBar on remote deletion AND Cmd+K cross-ws jump
  // =========================================================================
  it("[P1-4] closes ReadingPanel and clears SelectionFloatingBar on Cmd+K cross-workspace jump and remote node deletion", async () => {
    let remoteDeleted = false;
    let pullSeq = 1;
    const storage = new MemoryStorage();

    const wsA = createWorkspace({
      id: "ws-rp-a",
      title: "画布 A",
      hub: true,
      x: 0,
      y: 0,
    });
    const wsB = createWorkspace({
      id: "ws-rp-b",
      title: "画布 B",
      hub: true,
      x: 360,
      y: 0,
    });
    const remoteTargetNode = createAiBranchNode({
      id: "ai-remote-del",
      workspaceId: wsA.id,
      x: 100,
      y: 120,
      prompt: "远端同步删除测试问题",
      content: "这里是一段将被远端删除的完整 AI 回答正文内容，包含可划选片段。",
      aiMeta: {
        providerId: "p-1",
        model: "gpt-4o-mini",
        status: "completed",
        keyPoints: ["核心要点一"],
      },
    });
    const stayNode = createAiBranchNode({
      id: "ai-stay-a",
      workspaceId: wsA.id,
      x: 520,
      y: 120,
      prompt: "跨画布跳转前打开的回答",
      content: "这段正文用于验证跨画布跳转时关闭阅读侧栏与划词浮条。",
      aiMeta: {
        providerId: "p-1",
        model: "gpt-4o-mini",
        status: "completed",
        keyPoints: ["要点二"],
      },
    });
    const wsBNode = createNoteNode({
      id: "note-in-b",
      workspaceId: wsB.id,
      x: 120,
      y: 120,
      title: "跨画布目标笔记卡片",
      content: "画布 B 的唯一目标内容",
    });
    await storage.putEntity("workspaces", workspaceToSyncInput(wsA), { skipOutbox: true });
    await storage.putEntity("workspaces", workspaceToSyncInput(wsB), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(remoteTargetNode), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(stayNode), { skipOutbox: true });
    await storage.putEntity("nodes", canvasNodeToSyncInput(wsBNode), { skipOutbox: true });

    const cloudFetch = createCloudSyncFetch({
      onPull: () => {
        if (!remoteDeleted) {
          return { headSeq: pullSeq, nodes: [] };
        }
        pullSeq += 1;
        const deletedRec: SyncNodeRecord = {
          ...canvasNodeToSyncInput(remoteTargetNode),
          created_at: remoteTargetNode.createdAt,
          updated_at: Date.now() + 50_000,
          deleted_at: Date.now() + 50_000,
          client_rev: 99,
          client_id: "remote-device",
          seq: pullSeq,
        };
        return { headSeq: pullSeq, nodes: [deletedRec] };
      },
    });

    render(<App storage={storage} initialWorkspaceId={wsA.id} fetchImpl={cloudFetch} />);

    // Part A: Open UnifiedRightPanel on ai-remote-del -> select text -> simulate remote sync deletion
    const cardRemote = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="ai-remote-del"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    fireEvent.click(cardRemote);

    const readingPanelA = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-unified-panel='true']");
      expect(el?.getAttribute("data-panel-node-id")).toBe("ai-remote-del");
      return el as HTMLElement;
    });

    const paragraphA = readingPanelA.querySelector<HTMLElement>(
      "[data-reading-body='true'] p",
    ) as HTMLElement;
    expect(paragraphA).toBeTruthy();
    mockBrowserSelection(paragraphA, "可划选片段");
    fireEvent.mouseUp(paragraphA);
    await waitFor(() => {
      expect(document.querySelector(".selection-bar")).toBeTruthy();
    });

    // Trigger remote deletion pull via window focus
    remoteDeleted = true;
    fireEvent(window, new Event("focus"));

    await waitFor(() => {
      expect(document.querySelector("[data-unified-panel='true']")).toBeNull();
      expect(document.querySelector(".selection-bar")).toBeNull();
    });

    // Part B: Open UnifiedRightPanel on ai-stay-a -> select text -> Cmd+K jump to card in ws-rp-b
    const cardStay = document.querySelector<HTMLElement>(
      '[data-node-id="ai-stay-a"]',
    ) as HTMLElement;
    expect(cardStay).toBeTruthy();
    fireEvent.click(cardStay);

    const readingPanelB = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-unified-panel='true']");
      expect(el?.getAttribute("data-panel-node-id")).toBe("ai-stay-a");
      return el as HTMLElement;
    });

    const paragraphB = readingPanelB.querySelector<HTMLElement>(
      "[data-reading-body='true'] p",
    ) as HTMLElement;
    expect(paragraphB).toBeTruthy();
    mockBrowserSelection(paragraphB, "关闭阅读侧栏");
    fireEvent.mouseUp(paragraphB);
    await waitFor(() => {
      expect(document.querySelector(".selection-bar")).toBeTruthy();
    });

    // Open Cmd+K search and jump to note-in-b in workspace ws-rp-b
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const searchInput = await screen.findByLabelText("搜索画布与卡片");
    fireEvent.change(searchInput, { target: { value: "跨画布目标笔记卡片" } });
    const hitBtn = await waitFor(() => {
      const options = document.querySelectorAll<HTMLButtonElement>('[role="option"]');
      const match = Array.from(options).find((btn) =>
        btn.textContent?.includes("跨画布目标笔记卡片"),
      );
      expect(match).toBeTruthy();
      return match as HTMLButtonElement;
    });
    fireEvent.click(hitBtn);

    await waitFor(() => {
      expect(document.querySelector("[data-unified-panel='true']")).toBeNull();
      expect(document.querySelector(".selection-bar")).toBeNull();
      expect(document.querySelector('[data-node-id="note-in-b"]')).toBeTruthy();
    });
  });

  // =========================================================================
  // [P1-6 & P1-7 & P2-3] UnifiedRightPanel scroll clears selection, repeat/double-submit & streaming guards, retry re-pin
  // =========================================================================
  it("[P1-6 & P1-7 & P2-3] clears selection on UnifiedRightPanel scroll, guards repeat/double-submit & streaming follow-up, and re-pins auto-scroll on retry", async () => {
    const onClearSelection = vi.fn();
    const onSubmitFollowUp = vi.fn();
    const doneNode = createAiBranchNode({
      id: "ai-rp-1",
      workspaceId: "ws-0",
      x: 0,
      y: 0,
      prompt: "测试问题",
      content: "第一行内容\n\n第二行内容",
      aiMeta: { providerId: "p-1", model: "gpt-4o-mini", status: "completed", keyPoints: ["要点"] },
    });

    const { rerender } = render(
      <UnifiedRightPanel
        {...makePanelProps({
          node: doneNode,
          onClearSelection,
          onSubmitFollowUp,
        })}
      />,
    );

    // P1-6: Scrolling panel body invokes onClearSelection
    const scrollBody = document.querySelector<HTMLElement>(
      "[data-reading-scroll-body='true']",
    ) as HTMLElement;
    fireEvent.scroll(scrollBody);
    expect(onClearSelection).toHaveBeenCalledTimes(1);

    // P1-7: e.repeat ignored, and rapid double-submit in same tick dispatches at most 1 follow-up
    const input = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    const sendBtn = document.querySelector<HTMLButtonElement>(
      '[data-followup-send-btn="true"]',
    ) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "深入解释细节" } });

    fireEvent.keyDown(input, { key: "Enter", metaKey: true, repeat: true });
    expect(onSubmitFollowUp).toHaveBeenCalledTimes(0);

    fireEvent.keyDown(input, { key: "Enter", metaKey: true, repeat: false });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true, repeat: false });
    fireEvent.click(sendBtn);
    expect(onSubmitFollowUp).toHaveBeenCalledTimes(1);
    expect(onSubmitFollowUp).toHaveBeenCalledWith("ai-rp-1", "深入解释细节");

    // P1-7: streaming & queued disable follow-up send with "生成中…" while still allowing draft typing!
    Object.defineProperty(scrollBody, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(scrollBody, "scrollHeight", { value: 900, configurable: true });
    scrollBody.scrollTop = 100;
    fireEvent.scroll(scrollBody);

    const streamingNode = {
      ...doneNode,
      aiMeta: { ...doneNode.aiMeta, status: "streaming" as const },
      content: "重新生成中…",
    };
    rerender(
      <UnifiedRightPanel
        {...makePanelProps({
          node: streamingNode,
          onClearSelection,
          onSubmitFollowUp,
        })}
      />,
    );

    const streamingBtn = document.querySelector<HTMLButtonElement>(
      '[data-followup-send-btn="true"]',
    ) as HTMLButtonElement;
    expect(streamingBtn.disabled).toBe(true);
    expect(streamingBtn.textContent).toContain("生成中");

    // P2-3: Same node transitioning done -> streaming re-pins scrollTop to bottom!
    expect(scrollBody.scrollTop).toBe(900);
    Object.defineProperty(scrollBody, "scrollHeight", { value: 1200, configurable: true });
    rerender(
      <UnifiedRightPanel
        {...makePanelProps({
          node: { ...streamingNode, content: "重新生成中…更多流式增量文本" },
          onClearSelection,
          onSubmitFollowUp,
        })}
      />,
    );
    expect(scrollBody.scrollTop).toBe(1200);

    // Queued status also disables send with "生成中…"
    rerender(
      <UnifiedRightPanel
        {...makePanelProps({
          node: { ...doneNode, aiMeta: { ...doneNode.aiMeta, status: "queued" as const } },
          onClearSelection,
          onSubmitFollowUp,
        })}
      />,
    );
    expect(
      (
        document.querySelector<HTMLButtonElement>(
          '[data-followup-send-btn="true"]',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("[P1-6 & P2-3] dismisses SelectionFloatingBar on UnifiedRightPanel scroll, intercepts ArrowLeft/Right, and pulses task card on 转待办", async () => {
    const storage = new MemoryStorage();
    render(
      <App storage={storage} initialWorkspaceId="ws-hub-0" fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="A"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const initialLeft = cardA.style.left;

    fireEvent.click(cardA);

    const readingPanel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-unified-panel='true']");
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    // P2-3: ArrowLeft / ArrowRight do NOT nudge selected canvas card while ReadingPanel is open
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(cardA.style.left).toBe(initialLeft);

    // P1-6: Text selection inside ReadingPanel -> scroll reading body -> SelectionFloatingBar disappears
    const paragraph = readingPanel.querySelector<HTMLElement>(
      "[data-reading-body='true'] p",
    ) as HTMLElement;
    expect(paragraph).toBeTruthy();
    mockBrowserSelection(paragraph, "启动阈值");
    fireEvent.mouseUp(paragraph);
    await waitFor(() => {
      expect(document.querySelector(".selection-bar")).toBeTruthy();
    });

    const scrollBody = readingPanel.querySelector<HTMLElement>(
      "[data-reading-scroll-body='true']",
    ) as HTMLElement;
    fireEvent.scroll(scrollBody);
    await waitFor(() => {
      expect(document.querySelector(".selection-bar")).toBeNull();
    });

    // P2-3: Re-select & click "转待办" -> timeline card pulses (.is-pulsing)
    mockBrowserSelection(paragraph, "启动阈值");
    fireEvent.mouseUp(paragraph);
    const todoBtn = await waitFor(() => {
      const bar = document.querySelector<HTMLElement>(".selection-bar");
      expect(bar).toBeTruthy();
      return within(bar as HTMLElement).getByRole("button", { name: /转待办/ });
    });
    fireEvent.click(todoBtn);

    await waitFor(() => {
      const timelineCard = document.querySelector<HTMLElement>('[data-node-kind="timeline_task"]');
      expect(timelineCard?.classList.contains("is-pulsing")).toBe(true);
    });
  });

  // =========================================================================
  // [P2-4] TimelineTaskCard adding 9th+ task when capped at 8
  // =========================================================================
  it("[P2-4] opens ReadingPanel immediately when adding a 9th task on a browse-mode TimelineTaskCard capped at 8", () => {
    const onAddTask = vi.fn();
    const onOpenReading = vi.fn();
    const timelineNode = createTimelineTaskNode({
      id: "tl-cap",
      workspaceId: "ws-0",
      x: 0,
      y: 0,
      title: "8 项任务时间线",
      timeline: {
        items: Array.from({ length: 8 }, (_, idx) =>
          createTimelineTaskItem({
            id: `t-${idx + 1}`,
            title: `任务 ${idx + 1}`,
            status: "todo",
            startRatio: 0.1,
            endRatio: 0.4,
          }),
        ),
      },
    });

    render(
      <TimelineTaskCard
        node={timelineNode}
        selected={false}
        editing={false}
        readingOpen={false}
        dragging={false}
        onSelect={() => {}}
        onHoverChange={() => {}}
        onDragStart={() => {}}
        onToggleTaskStatus={() => {}}
        onAddTask={onAddTask}
        onOpenReading={onOpenReading}
        onRegisterElement={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "+ 任务" }));
    fireEvent.change(screen.getByLabelText("新任务标题"), { target: { value: "第 9 个任务" } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));

    expect(onAddTask).toHaveBeenCalledTimes(1);
    expect(onAddTask).toHaveBeenCalledWith(
      "tl-cap",
      expect.objectContaining({ title: "第 9 个任务" }),
    );
    expect(onOpenReading).toHaveBeenCalledTimes(1);
    expect(onOpenReading).toHaveBeenCalledWith("tl-cap");
  });

  // =========================================================================
  // [P1-8 & P2-5] testConnection.ts short/uppercase sk-* masking, 200 text/html rejection, URL redaction, abort priority
  // =========================================================================
  it("[P1-8 & P2-5] redacts short & uppercase SK-* keys, rejects 200 text/html on direct & proxy, strips URL credentials/query keys, and prioritizes external abort over timeout", async () => {
    // 1. Short sk-* keys (<= 10 chars) MUST become [REDACTED], never leaking trailing chars
    expect(maskApiKeyInText("err sk-1234", ["sk-1234"])).toBe("err [REDACTED]");
    expect(maskApiKeyInText("err sk-1234567", ["sk-1234567"])).toBe("err [REDACTED]");
    // Also via generic regex when not passed in secrets array
    expect(maskApiKeyInText("echoed sk-1234567 here")).toBe("echoed [REDACTED] here");

    // 2. Normal length (>= 11 chars) preserves last 4, and uppercase/mixed SK-* regex matches case-insensitively
    expect(maskApiKeyInText("bad sk-abcdefghijkl1234", ["sk-abcdefghijkl1234"])).toBe(
      "bad sk-…1234",
    );
    expect(maskApiKeyInText("echo SK-ABCDEFGHIJ9999 and Sk-MixedCaseKey5678")).toBe(
      "echo sk-…9999 and sk-…5678",
    );

    // 3. Uppercase SK-* in error response & detailsText ("复制详情")
    const upperFetch = vi.fn<typeof fetch>(async () => {
      return new Response("Invalid key: SK-ABCDEFGHIJ9999", {
        status: 401,
        headers: { "content-type": "text/plain" },
      });
    });
    const upperRes = await testModelConnection({
      adapterKind: "openai_compat",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "SK-ABCDEFGHIJ9999",
      useProxy: false,
      fetchImpl: upperFetch,
    });
    expect(upperRes.status).toBe("failed");
    if (upperRes.status === "failed") {
      expect(upperRes.responseSummary).toContain("sk-…9999");
      expect(upperRes.responseSummary).not.toContain("SK-ABCDEFGHIJ9999");
      expect(upperRes.detailsText).toContain("sk-…9999");
      expect(upperRes.detailsText).not.toContain("SK-ABCDEFGHIJ9999");
    }

    // 4. Reject 200 text/html on BOTH direct AND proxy paths (and cancel body)
    const directCancel = vi.fn(async () => {});
    const directHtmlFetch = vi.fn<typeof fetch>(async () => {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
        body: { cancel: directCancel },
      } as unknown as Response;
    });
    const directHtmlRes = await testModelConnection({
      adapterKind: "openai_compat",
      baseUrl: "https://spa.example.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-abcdefghijkl1234",
      useProxy: false,
      fetchImpl: directHtmlFetch,
    });
    expect(directHtmlRes.status).toBe("failed");
    expect(directCancel).toHaveBeenCalledTimes(1);

    const proxyCancel = vi.fn(async () => {});
    const proxyHtmlFetch = vi.fn<typeof fetch>(async () => {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "text/html" }),
        body: { cancel: proxyCancel },
      } as unknown as Response;
    });
    const proxyHtmlRes = await testModelConnection({
      adapterKind: "openai_compat",
      baseUrl: "https://api.example.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-abcdefghijkl1234",
      useProxy: true,
      proxyUrl: "/api/proxy/stream",
      fetchImpl: proxyHtmlFetch,
    });
    expect(proxyHtmlRes.status).toBe("failed");
    expect(proxyCancel).toHaveBeenCalledTimes(1);

    // 5. Strip/mask user:pass@ credentials & ?key= / ?api_key= query params in valid & invalid URLs
    const cleanValid = sanitizeDisplayUrl(
      "https://alice:topsecret@api.example.com/v1/chat/completions?api_key=mySecret99&foo=bar&key=otherSecret",
    );
    expect(cleanValid).not.toContain("alice");
    expect(cleanValid).not.toContain("topsecret");
    expect(cleanValid).not.toContain("mySecret99");
    expect(cleanValid).not.toContain("otherSecret");
    expect(cleanValid).toContain("api_key=[REDACTED]");
    expect(cleanValid).toContain("key=[REDACTED]");
    expect(cleanValid).toContain("foo=bar");

    const cleanInvalid = sanitizeDisplayUrl(
      "https://bob:pw123@bad host/v1?key=leakMe&api_key=leakToo",
    );
    expect(cleanInvalid).not.toContain("bob");
    expect(cleanInvalid).not.toContain("pw123");
    expect(cleanInvalid).not.toContain("leakMe");
    expect(cleanInvalid).not.toContain("leakToo");
    expect(
      extractTargetHostname("openai_compat", "https://bob:pw123@bad host/v1?key=leakMe"),
    ).not.toContain("pw123");

    // Also verified inside testModelConnection detailsText
    const credFailFetch = vi.fn<typeof fetch>(async () => {
      throw new TypeError("Failed to fetch");
    });
    const credRes = await testModelConnection({
      adapterKind: "openai_compat",
      baseUrl: "https://alice:superpass@api.example.com/v1/chat/completions?api_key=querySecret123",
      model: "gpt-4o-mini",
      apiKey: "",
      useProxy: false,
      fetchImpl: credFailFetch,
    });
    expect(credRes.status).toBe("failed");
    if (credRes.status === "failed") {
      expect(credRes.targetUrl).not.toContain("superpass");
      expect(credRes.targetUrl).not.toContain("querySecret123");
      expect(credRes.detailsText).not.toContain("superpass");
      expect(credRes.detailsText).not.toContain("querySecret123");
    }

    // 6. External abort checked BEFORE timedOut so user cancellation is never reported as timeout
    const extCtrl = new AbortController();
    const slowFetch = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            // Abort external signal right before rejection resolves
            extCtrl.abort();
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    const abortRes = await testModelConnection({
      adapterKind: "openai_compat",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      apiKey: "sk-abcdefghijkl1234",
      useProxy: false,
      timeoutMs: 10,
      signal: extCtrl.signal,
      fetchImpl: slowFetch,
    });
    expect(abortRes.status).toBe("aborted");
  });

  // =========================================================================
  // [P2-6] ModelDrawer clears stale row test on save & invalidates in-flight row test on delete
  // =========================================================================
  it("[P2-6] clears stale row test result when saving an edited profile and invalidates in-flight row tests on delete", async () => {
    const onTestConnection = vi.fn();
    const onSaveProfile = vi.fn(async () => ({ ok: true }));
    const onDeleteProfile = vi.fn(async () => {});
    const profile: ProviderProfile = {
      id: "prof-hygiene",
      name: "主力模型",
      adapterKind: "openai_compat",
      baseUrl: "https://api.openai.com/v1",
      defaultModel: "gpt-4o-mini",
      syncScope: "cloud",
      config: { useProxy: true },
      encryptedSecret: null,
      createdAt: 1_000,
      updatedAt: 1_000,
      deletedAt: null,
    };

    render(
      <ModelSettingsContent
        active={true}
        profiles={[profile]}
        defaultProfileId="prof-hygiene"
        localSecretProfileIds={new Set(["prof-hygiene"])}
        statusNotice={null}
        cloudProxyAvailable={true}
        masterKeyReady={true}
        onSaveProfile={onSaveProfile}
        onDeleteProfile={onDeleteProfile}
        onSetDefaultProfile={() => {}}
        onTestConnection={onTestConnection}
        onConnectOpenRouter={async () => ({ ok: true })}
      />,
    );

    // 1. Run row test -> shows connected badge -> edit & save -> stale row test result cleared!
    onTestConnection.mockResolvedValueOnce({
      status: "connected",
      latencyMs: 120,
      model: "gpt-4o-mini",
      targetUrl: "https://api.openai.com/v1/chat/completions",
      hostname: "api.openai.com",
      path: "proxy",
      pathLabel: "经 Worker 代理",
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "测试" }));
    });
    expect(screen.getByText(/已连通 · 120ms/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    fireEvent.change(screen.getByLabelText(/默认模型/), { target: { value: "gpt-4.1" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "保存" }));
    });
    expect(onSaveProfile).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/已连通 · 120ms/)).toBeNull();

    // 2. Start in-flight row test -> delete profile -> late resolution ignored & signal aborted
    let resolveLate: ((val: unknown) => void) | null = null;
    let capturedSignal: AbortSignal | undefined;
    onTestConnection.mockImplementationOnce(
      (input: { signal?: AbortSignal }) =>
        new Promise((res) => {
          capturedSignal = input.signal;
          resolveLate = res;
        }),
    );

    fireEvent.click(screen.getByRole("button", { name: "测试" }));
    expect(capturedSignal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "主力模型 更多操作" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    });
    expect(onDeleteProfile).toHaveBeenCalledWith("prof-hygiene");
    expect(capturedSignal?.aborted).toBe(true);

    // Late resolution after delete MUST NOT resurrect row test state
    await act(async () => {
      resolveLate?.({
        status: "connected",
        latencyMs: 99,
        model: "gpt-4o-mini",
        targetUrl: "https://api.openai.com/v1/chat/completions",
        hostname: "api.openai.com",
        path: "proxy",
        pathLabel: "经 Worker 代理",
      });
    });
    expect(screen.queryByText(/已连通 · 99ms/)).toBeNull();
  });
});
