import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  BRAINSTORM_CHAT_MARKER,
  BRAINSTORM_END_OPS_MARKER,
  BRAINSTORM_OPS_MARKER,
  type CanvasNode,
  type ChatMessage,
  createChatMessage,
  createNoteNode,
} from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type MutableRefObject, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { BrainstormChatPanel, detectMentionTrigger } from "./components/BrainstormChatPanel.js";
import { createDemoDataset } from "./data/demoDataset.js";
import { seedDemoDatasetIntoStorage } from "./persistence/spatialPersistence.js";
import type { BrainstormController } from "./stream/brainstormController.js";

function ControlledChatHarness({
  nodes,
  messages = [],
  savedScrollTopRef,
  onSendMessage,
  onLocateNode,
  initialDraft = "",
  initialRefs = [],
}: {
  readonly nodes: readonly CanvasNode[];
  readonly messages?: readonly ChatMessage[];
  readonly savedScrollTopRef: MutableRefObject<Map<string, number>>;
  readonly onSendMessage: (text: string, refs: readonly string[]) => boolean;
  readonly onLocateNode?: (nodeId: string) => void;
  readonly initialDraft?: string;
  readonly initialRefs?: readonly string[];
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [refs, setRefs] = useState<readonly string[]>(initialRefs);
  return (
    <BrainstormChatPanel
      workspaceId="ws-hub-0"
      nodes={nodes}
      messages={messages}
      streamingState={null}
      selectedNode={null}
      pinnedFocusNodeId={null}
      onClearFocusNode={vi.fn()}
      availableModels={[]}
      selectedProfileId={null}
      selectedModel={null}
      onSelectModel={vi.fn()}
      onOpenModelSettings={vi.fn()}
      draftText={draft}
      onDraftChange={setDraft}
      referencedNodeIds={refs}
      onReferencedNodeIdsChange={setRefs}
      savedScrollTopRef={savedScrollTopRef}
      isMobile={false}
      compactMobileMode={false}
      canUndoMessage={() => false}
      canRedoMessage={() => false}
      onSendMessage={onSendMessage}
      onStopStreaming={vi.fn()}
      onRetryTurn={vi.fn()}
      onUndoMessage={vi.fn()}
      onRedoMessage={vi.fn()}
      onLocateNode={onLocateNode ?? vi.fn()}
      onLocateNodes={vi.fn()}
      onOpenCard={vi.fn()}
    />
  );
}

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
}

function installViewportMock(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: height,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => {
      const maxWidthMatch = /max-width:\s*(\d+)px/.exec(query);
      const minWidthMatch = /min-width:\s*(\d+)px/.exec(query);
      let matches = false;
      if (maxWidthMatch) {
        matches = width <= Number(maxWidthMatch[1]);
      } else if (minWidthMatch) {
        matches = width >= Number(minWidthMatch[1]);
      }
      return {
        matches,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(() => true),
      };
    }),
  });
}

beforeEach(() => {
  installViewportMock(1440, 900);
  window.history.replaceState({}, "", "/");
  window.sessionStorage.clear();
  window.localStorage.clear();
  document.documentElement.dataset.theme = "paper";
  delete document.documentElement.dataset.kbOpen;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.kbOpen;
  vi.restoreAllMocks();
});

describe("ADHD-Brainstorm v0.6-M3: Single Right-Panel 对话 | 卡片 Fusion, BrainstormChatPanel & Mobile Drawer", () => {
  it("1. defaults brand-new workspaces to 'chat' view with focused input & 3 fill-only starter chips while preserving existing workspace state", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-new-ws" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    // Existing workspace: initial Atlas -> enter existing ws-hub-0 -> panel stays closed
    const existingDocCard = await waitFor(
      () =>
        document.querySelector<HTMLElement>(
          '.doc-card[data-workspace-id="ws-hub-0"]',
        ) as HTMLElement,
    );
    fireEvent.click(existingDocCard);
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
      },
      { timeout: 4000 },
    );
    expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();

    // Return to Atlas and create a brand-new workspace via `+ 新画布`
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
      },
      { timeout: 4000 },
    );

    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const nameInput = await waitFor(
      () => screen.getByRole("textbox", { name: "新画布名称" }) as HTMLTextAreaElement,
    );
    fireEvent.change(nameInput, { target: { value: "新头脑风暴画布" } });
    fireEvent.keyDown(nameInput, { key: "Enter", metaKey: true });

    const newWsCard = await waitFor(() => {
      const cards = Array.from(
        document.querySelectorAll<HTMLElement>(".doc-card[data-workspace-id]"),
      );
      const match = cards.find((el) => el.textContent?.includes("新头脑风暴画布"));
      expect(match).toBeTruthy();
      return match as HTMLElement;
    });
    const newWsId = newWsCard.getAttribute("data-workspace-id") as string;

    // Entering the newly created workspace automatically opens "chat" view with focused input & 3 starter chips!
    fireEvent.click(newWsCard);
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.getAttribute("data-panel-mode")).toBe("chat");
      return el as HTMLElement;
    });

    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    expect(document.activeElement).toBe(chatInput);

    const chips = panel.querySelectorAll<HTMLButtonElement>('[data-chat-starter-chip="true"]');
    expect(chips.length).toBe(3);

    // Clicking a starter chip ONLY fills input & focuses it (NEVER auto-sends!)
    const firstChip = chips[0];
    expect(firstChip).toBeTruthy();
    if (firstChip) {
      fireEvent.click(firstChip);
    }
    expect(chatInput.value).toBe("把脑子里的想法都倒出来");
    expect(document.activeElement).toBe(chatInput);
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);
    // Chips vanish once input becomes non-empty
    expect(panel.querySelectorAll('[data-chat-starter-chip="true"]').length).toBe(0);

    // Close panel, exit to Atlas, re-enter newWsId -> remembers closed state!
    fireEvent.click(within(panel).getByRole("button", { name: "关闭右侧栏" }));
    expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
      },
      { timeout: 4000 },
    );
    fireEvent.click(
      document.querySelector<HTMLElement>(
        `.doc-card[data-workspace-id="${newWsId}"]`,
      ) as HTMLElement,
    );
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
      },
      { timeout: 4000 },
    );
    expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
  }, 15_000);

  it("2. runs 2 consecutive zero-key Demo Brainstorm turns with Diff Receipts, node locate/pulse in chat, and atomic undo/redo", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-demo-turns" });
    render(<App storage={storage} fetchImpl={createOfflineFetch()} />);

    // Create blank workspace from Settings -> Data so we start with a clean empty canvas in chat mode
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: /^数据$/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "空白画布名称" }), {
      target: { value: "Demo 演练画布" },
    });
    fireEvent.click(screen.getByRole("button", { name: "新建空白画布" }));

    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.getAttribute("data-panel-mode")).toBe("chat");
      return el as HTMLElement;
    });

    // Context row shows "Demo 模型 · 去设置" when no BYOK profile is configured
    expect(panel.querySelector('[data-chat-demo-settings="true"]')?.textContent).toContain(
      "Demo 模型 · 去设置",
    );

    // Turn 1: send idea via Enter
    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    fireEvent.change(chatInput, { target: { value: "设计一个个人知识管理系统" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });

    // Wait for Turn 1 completion: canvas creates 10 nodes (v0.8 4-level pure-title tree) + receipt shows 图谱 · 第 1 轮
    const receipt1 = await waitFor(() => {
      const r = panel.querySelector<HTMLElement>("[data-chat-receipt]");
      expect(r?.textContent).toContain("图谱 · 第 1 轮");
      expect(r?.textContent).toContain("+10 节点");
      return r as HTMLElement;
    });

    const turn1NodeCount = document.querySelectorAll(".workspace-layer .card[data-node-id]").length;
    expect(turn1NodeCount).toBe(10);

    // Clicking a node name in the receipt pulses it while STAYING in "chat" view!
    const receiptNodeBtn = receipt1.querySelector<HTMLButtonElement>(
      "[data-receipt-node-id]",
    ) as HTMLButtonElement;
    const targetNodeId = receiptNodeBtn.getAttribute("data-receipt-node-id") as string;
    fireEvent.click(receiptNodeBtn);
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    await waitFor(() => {
      const card = document.querySelector<HTMLElement>(`.card[data-node-id="${targetNodeId}"]`);
      expect(card?.classList.contains("is-pulsing")).toBe(true);
    });

    // Turn 2: follow-up turn adds refined child + table + cross_link + updates focus node
    fireEvent.change(chatInput, { target: { value: "继续细化方案并做对比" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });

    const receipt2 = await waitFor(() => {
      const receipts = panel.querySelectorAll<HTMLElement>("[data-chat-receipt]");
      expect(receipts.length).toBe(2);
      expect(receipts[1]?.textContent).toContain("图谱 · 第 2 轮");
      return receipts[1] as HTMLElement;
    });

    const turn2NodeCount = document.querySelectorAll(".workspace-layer .card[data-node-id]").length;
    expect(turn2NodeCount).toBeGreaterThan(turn1NodeCount);

    // Click "撤回本轮" on Turn 2 -> atomically reverts Turn 2, header shows "· 已撤回", button switches to "重做"
    const undoBtn = receipt2.querySelector<HTMLButtonElement>(
      "[data-receipt-undo]",
    ) as HTMLButtonElement;
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(document.querySelectorAll(".workspace-layer .card[data-node-id]").length).toBe(
        turn1NodeCount,
      );
      const updatedReceipts = panel.querySelectorAll<HTMLElement>("[data-chat-receipt]");
      expect(updatedReceipts[1]?.getAttribute("data-receipt-undone")).toBe("true");
      expect(updatedReceipts[1]?.textContent).toContain("已撤回");
      expect(updatedReceipts[1]?.querySelector("[data-receipt-redo]")?.textContent).toBe("重做");
    });

    // Click "重做" -> restores Turn 2 nodes cleanly!
    const redoBtn = panel
      .querySelectorAll<HTMLElement>("[data-chat-receipt]")[1]
      ?.querySelector<HTMLButtonElement>("[data-receipt-redo]") as HTMLButtonElement;
    fireEvent.click(redoBtn);

    await waitFor(() => {
      expect(document.querySelectorAll(".workspace-layer .card[data-node-id]").length).toBe(
        turn2NodeCount,
      );
      const updatedReceipts = panel.querySelectorAll<HTMLElement>("[data-chat-receipt]");
      expect(updatedReceipts[1]?.getAttribute("data-receipt-undone")).toBe("false");
    });
  }, 15_000);

  it("3. enforces strict IME composition guards (isComposing / compositionstart / keyCode 229) and Shift+Enter newline", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-ime" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // Open chat via bottom-right "对话" launch pill
    const launchBtn = await screen.findByRole("button", { name: "对话" });
    fireEvent.click(launchBtn);

    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;

    fireEvent.change(chatInput, { target: { value: "测试输入法组字" } });

    // 1) Shift+Enter MUST NOT send
    fireEvent.keyDown(chatInput, { key: "Enter", shiftKey: true });
    expect(chatInput.value).toBe("测试输入法组字");
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);

    // 2) compositionstart -> Enter MUST NOT send
    fireEvent.compositionStart(chatInput);
    fireEvent.keyDown(chatInput, { key: "Enter" });
    expect(chatInput.value).toBe("测试输入法组字");
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);
    fireEvent.compositionEnd(chatInput);

    // 2b) [P1-4] Safari/WebKit < 50ms after compositionend -> Enter MUST NOT send!
    fireEvent.keyDown(chatInput, { key: "Enter" });
    expect(chatInput.value).toBe("测试输入法组字");
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);

    // 3) nativeEvent.isComposing = true -> Enter MUST NOT send
    fireEvent.keyDown(chatInput, { key: "Enter", isComposing: true });
    expect(chatInput.value).toBe("测试输入法组字");
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);

    // 4) keyCode 229 (legacy Android/Safari IME) -> Enter MUST NOT send
    fireEvent.keyDown(chatInput, { key: "Enter", keyCode: 229 });
    expect(chatInput.value).toBe("测试输入法组字");
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);

    // 5) After >= 50ms post-compositionend, plain Enter (not composing) DOES send!
    await new Promise((resolve) => setTimeout(resolve, 60));
    fireEvent.keyDown(chatInput, { key: "Enter" });
    await waitFor(() => {
      expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBeGreaterThanOrEqual(2);
    });
  }, 15_000);

  it("4. supports @ node mention autocomplete, referencedNodeIds attachment & clickable @mention pills in user messages", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-mention" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;

    // Type "@" -> portaled candidate list appears with active workspace nodes
    fireEvent.change(chatInput, { target: { value: "@", selectionStart: 1 } });
    const mentionMenu = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-chat-mention-menu="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const options = mentionMenu.querySelectorAll<HTMLButtonElement>('[role="option"]');
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThanOrEqual(6);

    // Keyboard ArrowDown + Enter selects candidate and inserts @<title>
    fireEvent.keyDown(chatInput, { key: "ArrowDown" });
    const expectedSecondId =
      options[1]?.getAttribute("data-mention-option-id") ??
      options[0]?.getAttribute("data-mention-option-id");
    fireEvent.keyDown(chatInput, { key: "Enter" });

    expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeNull();
    expect(chatInput.value).toMatch(/^@\S+/);

    // Append prompt and send
    fireEvent.change(chatInput, { target: { value: `${chatInput.value}帮我补充三个关键点` } });
    fireEvent.keyDown(chatInput, { key: "Enter" });

    // User bubble renders clickable @mention pill; clicking it pulses node & stays in chat view
    const mentionPill = await waitFor(() => {
      const pill = panel.querySelector<HTMLButtonElement>(".chat-mention-pill");
      expect(pill).toBeTruthy();
      return pill as HTMLButtonElement;
    });
    if (expectedSecondId) {
      expect(mentionPill.getAttribute("data-mention-node-id")).toBe(expectedSecondId);
    }

    // Verify stored user chat_message persisted referenced_node_ids_json
    await waitFor(async () => {
      const msgs = await storage.listChatMessages("ws-hub-0");
      const userMsg = msgs.find((m) => m.role === "user");
      expect(userMsg?.referenced_node_ids_json).toContain(expectedSecondId ?? "");
    });

    fireEvent.click(mentionPill);
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    if (expectedSecondId) {
      await waitFor(() => {
        expect(
          document
            .querySelector<HTMLElement>(`.card[data-node-id="${expectedSecondId}"]`)
            ?.classList.contains("is-pulsing"),
        ).toBe(true);
      });
    }
  }, 15_000);

  it("5. provides seamless 对话 | 卡片 coexistence: single-click selected bar, 引用, 打开卡片 + ‹ 对话 preserving draft, 围绕它继续聊, 新对话 & 一键整理布局", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-coexist" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");

    // Single-clicking card A in "chat" view shows selected bar WITHOUT switching away from chat!
    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    const selectedBar = panel.querySelector<HTMLElement>(
      '[data-chat-selected-bar="true"]',
    ) as HTMLElement;
    expect(selectedBar).toBeTruthy();
    expect(selectedBar.textContent).toContain("已选中 @");

    // Clicking "引用" inserts @<title> into input and focuses it
    fireEvent.click(within(selectedBar).getByRole("button", { name: "引用" }));
    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    expect(chatInput.value).toMatch(/^@.+ /);
    const savedDraft = `${chatInput.value}未发送草稿保留测试`;
    fireEvent.change(chatInput, { target: { value: savedDraft } });

    // Clicking "打开卡片" switches to "card" view with "‹ 对话" back button
    fireEvent.click(within(selectedBar).getByRole("button", { name: "打开卡片" }));
    expect(panel.getAttribute("data-panel-mode")).toBe("card");
    expect(panel.getAttribute("data-panel-node-id")).toBe("A");
    const backBtn = panel.querySelector<HTMLButtonElement>(
      '[data-back-to-chat-btn="true"]',
    ) as HTMLButtonElement;
    expect(backBtn).toBeTruthy();

    // Clicking "‹ 对话" returns to "chat" view with draft text 100% preserved!
    fireEvent.click(backBtn);
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    expect(
      (within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement).value,
    ).toBe(savedDraft);

    // Clicking blank canvas clears selected bar while keeping "chat" view OPEN!
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    fireEvent.pointerDown(wsLayer, { button: 0, clientX: 40, clientY: 40, pointerType: "mouse" });
    fireEvent.pointerUp(wsLayer, { button: 0, clientX: 40, clientY: 40, pointerType: "mouse" });
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    expect(panel.querySelector('[data-chat-selected-bar="true"]')).toBeNull();

    // Switch back to card A and submit "围绕它继续聊" -> sends @<cardA> into chat stream & switches to "chat" view!
    fireEvent.click(cardA);
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-selected-open-card-btn="true"]',
      ) as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-mode")).toBe("card");
    const followUpInput = within(panel).getByLabelText("追问输入框") as HTMLTextAreaElement;
    expect(followUpInput.placeholder).toContain("围绕它继续聊");
    fireEvent.change(followUpInput, { target: { value: "再展开执行清单" } });
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-followup-send-btn="true"]',
      ) as HTMLButtonElement,
    );

    await waitFor(async () => {
      expect(panel.getAttribute("data-panel-mode")).toBe("chat");
      expect(panel.querySelector("[data-chat-receipt]")).toBeTruthy();
      expect(panel.querySelector('[data-chat-streaming="true"]')).toBeNull();
      expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBeGreaterThanOrEqual(2);
      const persistedNodes = await storage.listEntities("nodes", { workspaceId: "ws-hub-0" });
      expect(document.querySelectorAll(".workspace-layer .card[data-node-id]").length).toBe(
        persistedNodes.length,
      );
    });
    expect(panel.querySelector('.chat-mention-pill[data-mention-node-id="A"]')).toBeTruthy();

    // Clicking "新对话" starts a fresh thread while preserving all canvas cards untouched!
    const cardsBeforeNewChat = document.querySelectorAll(
      ".workspace-layer .card[data-node-id]",
    ).length;
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-chat-new-btn="true"]') as HTMLButtonElement,
    );
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);
    expect(document.querySelectorAll(".workspace-layer .card[data-node-id]").length).toBe(
      cardsBeforeNewChat,
    );

    // Opening ··· menu exposes "一键整理布局"
    fireEvent.click(within(panel).getByRole("button", { name: "侧栏更多操作" }));
    const organizeBtn = document.querySelector<HTMLButtonElement>(
      '[data-chat-organize-layout="true"]',
    ) as HTMLButtonElement;
    expect(organizeBtn).toBeTruthy();
    fireEvent.click(organizeBtn);
  }, 15_000);

  it("6. enforces 8-second anti-hijack camera guard and shows clickable 'N 处变化在视野外 · 定位' offscreen pill", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-antihijack" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    let controller: BrainstormController | null = null;

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(c) => {
          controller = c;
        }}
      />,
    );

    await waitFor(() => {
      expect(controller).not.toBeNull();
    });

    // Open chat view
    fireEvent.click(await screen.findByRole("button", { name: "对话" }));

    // Simulate user panning far away on workspace canvas (stamps lastUserCanvasInteractionAtRef within 8s!)
    const wsLayer = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    fireEvent.pointerDown(wsLayer, { button: 0, clientX: 500, clientY: 400, pointerType: "mouse" });
    fireEvent.pointerMove(wsLayer, {
      button: 0,
      clientX: 4200,
      clientY: 3600,
      pointerType: "mouse",
    });
    fireEvent.pointerUp(wsLayer, { button: 0, clientX: 4200, clientY: 3600, pointerType: "mouse" });

    // Send a Brainstorm turn -> creates/updates nodes far from user's panned viewport
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    fireEvent.change(chatInput, { target: { value: "生成对比方案表格" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });

    // Offscreen change pill MUST appear because user interacted < 8s ago!
    const offscreenPill = await waitFor(() => {
      const pill = document.querySelector<HTMLButtonElement>('[data-offscreen-change-pill="true"]');
      expect(pill).toBeTruthy();
      expect(pill?.textContent).toMatch(/\d+ 处变化在视野外 · 定位/);
      return pill as HTMLButtonElement;
    });

    // Clicking the pill frames the offscreen nodes and dismisses the pill
    fireEvent.click(offscreenPill);
    expect(document.querySelector('[data-offscreen-change-pill="true"]')).toBeNull();
  }, 15_000);

  it("7. adapts Android < 768px bottom chat drawer: compact keyboard mode (<= 45%), Back closes @ menu before drawer, and inert closes portaled @ menu", async () => {
    installViewportMock(390, 844);
    const storage = new MemoryStorage({ clientId: "v06-m3-mobile" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());

    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // Open mobile bottom chat drawer via "对话" pill
    const launchBtn = await screen.findByRole("button", { name: "对话" });
    fireEvent.click(launchBtn);

    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.classList.contains("is-mobile-sheet")).toBe(true);
      expect(el?.getAttribute("data-panel-mode")).toBe("chat");
      expect(el?.getAttribute("data-sheet-snap")).toBe("half");
      return el as HTMLElement;
    });

    // Segmented toggle [对话 | 卡片] present inside mobile bottom sheet, desktop shortcut hints hidden
    expect(panel.querySelector('[data-panel-mode-btn="chat"]')).toBeTruthy();
    expect(panel.querySelector('[data-panel-mode-btn="card"]')).toBeTruthy();
    expect(panel.querySelector(".brainstorm-chat__hints")).toBeNull();

    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    expect(chatInput.getAttribute("enterkeyhint")).toBe("send");

    // Trigger @ mention popover on mobile -> Android Back closes @ menu FIRST while keeping chat drawer open!
    fireEvent.change(chatInput, { target: { value: "", selectionStart: 0 } });
    fireEvent.change(chatInput, { target: { value: "@", selectionStart: 1 } });
    await waitFor(() => {
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeTruthy();
    });

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    await waitFor(() => {
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeNull();
    });
    expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();

    // Activate mobile soft keyboard (`data-kb-open="true"`) -> enters compact mode WITHOUT auto-promoting to full!
    act(() => {
      document.documentElement.dataset.kbOpen = "true";
    });
    await waitFor(() => {
      expect(panel.getAttribute("data-chat-compact")).toBe("true");
      expect(panel.classList.contains("is-chat-compact")).toBe(true);
      expect(panel.getAttribute("data-sheet-snap")).toBe("half");
      expect(panel.querySelector('[data-chat-compact-preview="true"]')).toBeTruthy();
    });

    // Clear soft keyboard, open @ mention menu, then simulate blocking AuthGate (`inert`) -> @ menu closes!
    act(() => {
      delete document.documentElement.dataset.kbOpen;
    });
    await waitFor(() => {
      expect(panel.getAttribute("data-chat-compact")).toBeNull();
    });
    fireEvent.change(chatInput, { target: { value: "", selectionStart: 0 } });
    fireEvent.change(chatInput, { target: { value: "@", selectionStart: 1 } });
    await waitFor(() => {
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeTruthy();
    });

    // Android Back #1 closes @ menu, Back #2 closes bottom chat sheet, Back #3 exits workspace to Atlas!
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    await waitFor(() => {
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeNull();
    });
    expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    await waitFor(() => {
      expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();
    });
    expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    await waitFor(
      () => {
        expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
      },
      { timeout: 4000 },
    );

    // Verify inert={true} (e.g., AuthGateModal visible) immediately closes & unmounts portaled @ mention menu!
    cleanup();
    const demoNodes = createDemoDataset().workspaceContent["ws-hub-0"]?.nodes ?? [];
    const baseChatProps = {
      workspaceId: "ws-hub-0",
      nodes: demoNodes,
      messages: [],
      streamingState: null,
      selectedNode: null,
      pinnedFocusNodeId: null,
      onClearFocusNode: vi.fn(),
      availableModels: [],
      selectedProfileId: null,
      selectedModel: null,
      onSelectModel: vi.fn(),
      onOpenModelSettings: vi.fn(),
      draftText: "",
      onDraftChange: vi.fn(),
      referencedNodeIds: [],
      onReferencedNodeIdsChange: vi.fn(),
      isMobile: true,
      compactMobileMode: false,
      canUndoMessage: () => false,
      canRedoMessage: () => false,
      onSendMessage: vi.fn(() => true),
      onStopStreaming: vi.fn(),
      onRetryTurn: vi.fn(),
      onUndoMessage: vi.fn(),
      onRedoMessage: vi.fn(),
      onLocateNode: vi.fn(),
      onLocateNodes: vi.fn(),
      onOpenCard: vi.fn(),
    };
    const { rerender } = render(<BrainstormChatPanel {...baseChatProps} inert={false} />);
    const standaloneInput = screen.getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    fireEvent.change(standaloneInput, { target: { value: "@", selectionStart: 1 } });
    await waitFor(() => {
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeTruthy();
    });
    rerender(<BrainstormChatPanel {...baseChatProps} inert={true} />);
    await waitFor(() => {
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeNull();
    });
  }, 15_000);

  it("8. enforces all v0.6-M3 red lines: pure B&W tokens, zero dangerouslySetInnerHTML, zero ⌘I binding, interactive-widget=resizes-visual intact", () => {
    const webRoot = resolve(__dirname, "..");
    const indexHtml = readFileSync(resolve(webRoot, "index.html"), "utf8");
    expect(indexHtml).toContain("interactive-widget=resizes-visual");
    expect(indexHtml).not.toContain("interactive-widget=resizes-content");

    const stylesCss = readFileSync(resolve(webRoot, "src/styles.css"), "utf8");
    expect(stylesCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stylesCss).not.toMatch(/\brgba?\s*\(/i);
    expect(stylesCss).not.toMatch(/\bhsla?\s*\(/i);

    const chatPanelSrc = readFileSync(
      resolve(webRoot, "src/components/BrainstormChatPanel.tsx"),
      "utf8",
    );
    const unifiedPanelSrc = readFileSync(
      resolve(webRoot, "src/components/UnifiedRightPanel.tsx"),
      "utf8",
    );
    const spatialAppSrc = readFileSync(resolve(webRoot, "src/components/SpatialApp.tsx"), "utf8");

    for (const src of [chatPanelSrc, unifiedPanelSrc, spatialAppSrc]) {
      expect(src).not.toContain("dangerouslySetInnerHTML");
      expect(src).not.toMatch(/e\.key\.toLowerCase\(\)\s*===\s*["']i["']/);
    }

    // Zero hardcoded hex/rgb/hsl colors in BrainstormChatPanel.tsx
    expect(chatPanelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(chatPanelSrc).not.toMatch(/\brgba?\s*\(/i);
    expect(chatPanelSrc).not.toMatch(/\bhsla?\s*\(/i);
  });

  it("9. [R2 P0-1/P0-2/P0-3] mobile compact keyboard mode keeps composer intact, supports visualViewport @ mentions, prevents accidental compact-drag close, and lays out .hud--sys horizontally", async () => {
    installViewportMock(360, 740);
    const visualViewportListeners = new Map<string, Set<EventListener>>();
    const mockVisualViewport = {
      width: 360,
      height: 400,
      offsetTop: 20,
      offsetLeft: 0,
      scale: 1,
      addEventListener: vi.fn((type: string, cb: EventListener) => {
        if (!visualViewportListeners.has(type)) visualViewportListeners.set(type, new Set());
        visualViewportListeners.get(type)?.add(cb);
      }),
      removeEventListener: vi.fn((type: string, cb: EventListener) => {
        visualViewportListeners.get(type)?.delete(cb);
      }),
    };
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      writable: true,
      value: mockVisualViewport,
    });

    const storage = new MemoryStorage({ clientId: "v06-m3-r2-p01-p02" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    // P0-3: Verify .hud--sys uses horizontal flex layout in styles.css
    const webRoot = resolve(__dirname, "..");
    const stylesCss = readFileSync(resolve(webRoot, "src/styles.css"), "utf8");
    expect(stylesCss).toMatch(
      /\.hud--sys\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*gap:\s*8px;/s,
    );
    expect(stylesCss).toMatch(
      /\.brainstorm-chat__compact-preview\s*\{[^}]*min-height:\s*0;[^}]*overflow:\s*hidden;/s,
    );
    expect(stylesCss).toMatch(
      /\.unified-panel\.is-mobile-sheet\.is-chat-compact\.is-sheet-dragging\s*\{[^}]*max-height:/s,
    );
    expect(stylesCss).toMatch(/\.brainstorm-mention-menu\s*\{[^}]*z-index:\s*45;/s);

    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.classList.contains("is-mobile-sheet")).toBe(true);
      return el as HTMLElement;
    });

    // Enter mobile compact soft-keyboard mode
    act(() => {
      document.documentElement.dataset.kbOpen = "true";
    });
    await waitFor(() => {
      expect(panel.classList.contains("is-chat-compact")).toBe(true);
    });

    // P0-2: Typing "@" in compact mode STILL opens portaled @ mention menu positioned within visualViewport!
    const inputBox = panel.querySelector<HTMLElement>(".brainstorm-chat__input-box") as HTMLElement;
    vi.spyOn(inputBox, "getBoundingClientRect").mockReturnValue({
      top: 320,
      bottom: 376,
      left: 14,
      right: 346,
      width: 332,
      height: 56,
      x: 14,
      y: 320,
      toJSON: () => ({}),
    });

    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    fireEvent.change(chatInput, { target: { value: "@", selectionStart: 1 } });

    const mentionMenu = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-chat-mention-menu="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    // Positioned above composer within visualViewport (maxHeight clamped between 120 and 240)
    const maxH = Number.parseFloat(mentionMenu.style.maxHeight);
    expect(maxH).toBeGreaterThanOrEqual(120);
    expect(maxH).toBeLessThanOrEqual(240);

    // P0-1: Small drag on compact grabber (height below 35% without deliberate dy > 32) MUST NOT close sheet!
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
      top: 280,
      bottom: 400,
      left: 0,
      right: 360,
      width: 360,
      height: 120,
      x: 0,
      y: 280,
      toJSON: () => ({}),
    });
    const grabber = panel.querySelector<HTMLElement>('[data-sheet-grabber="true"]') as HTMLElement;
    fireEvent.pointerDown(grabber, { pointerId: 1, button: 0, clientX: 180, clientY: 285 });
    fireEvent.pointerMove(window, { pointerId: 1, clientX: 180, clientY: 270 }); // slight upward drag (-15px)
    fireEvent.pointerUp(window, { pointerId: 1, clientX: 180, clientY: 270 });
    expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();

    // Clean up mocked visualViewport
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      writable: true,
      value: undefined,
    });
  }, 15_000);

  it("10. [R2 P0-4] prevents duplicate empty cutoffs on 新对话, isolates aborted mid-stream messages into previous thread, and auto-switches historical thread to latest on send", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-r2-p04" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    render(
      <App initialWorkspaceId="ws-hub-0" storage={storage} fetchImpl={createOfflineFetch()} />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;

    // Clicking 新对话 on an already-empty thread MUST NOT push duplicate empty threads!
    const newChatBtn = panel.querySelector<HTMLButtonElement>(
      '[data-chat-new-btn="true"]',
    ) as HTMLButtonElement;
    fireEvent.click(newChatBtn);
    fireEvent.click(newChatBtn);
    fireEvent.click(within(panel).getByRole("button", { name: "侧栏更多操作" }));
    expect(document.body.textContent).not.toContain("历史对话 (");
    fireEvent.keyDown(window, { key: "Escape" });

    // Send message in Thread 1 and wait for completion
    fireEvent.change(chatInput, { target: { value: "第一轮主题" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });
    await waitFor(() => {
      expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBeGreaterThanOrEqual(2);
    });

    // Click 新对话 -> starts clean Thread 2
    fireEvent.click(newChatBtn);
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);

    // Switch back to historical Thread 1 via ··· menu -> shows historical banner with 切回最新对话
    fireEvent.click(within(panel).getByRole("button", { name: "侧栏更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /历史对话/ }));
    const historyItems = screen.getAllByRole("menuitemradio");
    expect(historyItems.length).toBe(2);
    if (historyItems[0]) {
      fireEvent.click(historyItems[0]);
    }
    await waitFor(() => {
      expect(panel.querySelector('[data-chat-history-banner="true"]')).toBeTruthy();
      expect(panel.textContent).toContain("第一轮主题");
    });

    // Sending a new message while viewing historical Thread 1 MUST auto-switch to latest thread so it NEVER vanishes!
    fireEvent.change(chatInput, { target: { value: "最新对话里的消息" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });
    await waitFor(() => {
      expect(panel.querySelector('[data-chat-history-banner="true"]')).toBeNull();
      expect(panel.textContent).toContain("最新对话里的消息");
    });

    // Mid-stream 新对话: start a turn and click 新对话 immediately while streaming -> aborted turn stays in old thread,
    // new thread stays completely clean with 0 messages!
    fireEvent.change(chatInput, { target: { value: "流式中断测试消息" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });
    fireEvent.click(newChatBtn);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);
    expect(panel.textContent).not.toContain("流式中断测试消息");
  }, 15_000);

  it("11. [R2 P0-5/P0-6] switching card 要点 tab to chat releases busyIds, and switching to 卡片 with no selected card renders .unified-panel__empty-card without unmounting", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-r2-p05-p06" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    let controller: BrainstormController | null = null;

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(c) => {
          controller = c;
        }}
      />,
    );
    await waitFor(() => {
      expect(controller).not.toBeNull();
    });

    // Open chat with NO selected card -> click [卡片] segment -> panel stays mounted with .unified-panel__empty-card!
    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-mode-btn="card"]') as HTMLButtonElement,
    );
    expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
    expect(panel.getAttribute("data-panel-mode")).toBe("card");
    expect(panel.querySelector('[data-panel-empty-card="true"]')).toBeTruthy();
    expect(panel.textContent).toContain("未选中卡片");

    // Click ‹ 返回对话 -> smoothly returns to chat mode
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-back-to-chat-btn="true"]') as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");

    // Open card A -> switch to 要点 tab (marks A busy while in card 要点 tab) -> switch back to 对话 -> MUST release busy & reset tab!
    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-selected-open-card-btn="true"]',
      ) as HTMLButtonElement,
    );
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-tab-btn="points"]') as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-tab")).toBe("points");

    // Return to chat -> card A is no longer held busy by stale 要点 tab, so Brainstorm can update it cleanly
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-back-to-chat-btn="true"]') as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    // Re-opening card A should show detail tab (activeTab was reset to "detail")
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-mode-btn="card"]') as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-tab")).toBe("detail");
  }, 15_000);

  it("12. [R2 P1-1/P1-2/P1-3] preserves non-bottom scrollTop on ‹ 对话, triggers Chinese no-space @ mentions, prunes deleted @tokens, and closes @ menu on Escape/outside-click without closing panel", async () => {
    // P1-3 unit checks for detectMentionTrigger
    expect(detectMentionTrigger("帮我优化@数据库", 8)).toEqual({
      startIndex: 4,
      endIndex: 8,
      query: "数据库",
    });
    expect(detectMentionTrigger("对比@Redis和@MySQL", 15)).toEqual({
      startIndex: 9,
      endIndex: 15,
      query: "MySQL",
    });
    expect(detectMentionTrigger("user@example.com", 16)).toBeNull();

    const demoNodes = createDemoDataset().workspaceContent["ws-hub-0"]?.nodes ?? [];
    const savedScrollTopRef = { current: new Map<string, number>([["ws-hub-0", 180]]) };
    const onSendMessage = vi.fn(() => true);

    // P1-1: Mock scrollHeight/clientHeight before mount so restored scrollTop (180) is not yanked back to 1200!
    const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
    const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
      configurable: true,
      get: () => 1200,
    });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get: () => 400,
    });

    try {
      render(
        <ControlledChatHarness
          nodes={demoNodes}
          savedScrollTopRef={savedScrollTopRef}
          onSendMessage={onSendMessage}
        />,
      );
      const streamEl = document.querySelector<HTMLElement>(
        '[data-chat-scroll-body="true"]',
      ) as HTMLElement;
      expect(streamEl.scrollTop).toBe(180);

      // P1-3: Chinese no-space @ trigger opens mention menu!
      const input = screen.getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
      input.focus();
      fireEvent.change(input, { target: { value: "帮我优化@", selectionStart: 5 } });
      await waitFor(() => {
        expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeTruthy();
      });

      // P1-2: Pressing Escape closes @ menu with stopPropagation & keeps textarea focused!
      const windowEscapeSpy = vi.fn();
      window.addEventListener("keydown", windowEscapeSpy);
      fireEvent.keyDown(window, { key: "Escape" });
      window.removeEventListener("keydown", windowEscapeSpy);
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeNull();
      expect(windowEscapeSpy).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input);

      // Re-open @ menu and close via outside pointerdown
      fireEvent.change(input, { target: { value: "继续@", selectionStart: 3 } });
      await waitFor(() => {
        expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeTruthy();
      });
      fireEvent.pointerDown(document.body);
      await waitFor(() => {
        expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeNull();
      });

      // P1-3: Pick a candidate, then delete its @token -> pruned from submitted referencedNodeIds!
      fireEvent.change(input, { target: { value: "@", selectionStart: 1 } });
      const firstOption = await waitFor(
        () =>
          document.querySelector<HTMLButtonElement>(
            '[data-chat-mention-menu="true"] [role="option"]',
          ) as HTMLButtonElement,
      );
      fireEvent.click(firstOption);
      expect(input.value).toMatch(/^@.+ /);
      fireEvent.change(input, { target: { value: "纯文本不引用节点", selectionStart: 8 } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onSendMessage).toHaveBeenCalledWith("纯文本不引用节点", []);
    } finally {
      if (origScrollHeight)
        Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
      if (origClientHeight)
        Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
    }
  }, 15_000);

  it("13. [R2 P1-7/P1-8/P1-11] card 围绕它继续聊 supports empty one-tap jump, deleting card in chat keeps chat open, and 0-change skipped undo preserves undone=false", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-r2-p17-p111" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    let controller: BrainstormController | null = null;

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(c) => {
          controller = c;
        }}
      />,
    );
    await waitFor(() => {
      expect(controller).not.toBeNull();
    });

    // Open chat & select card A -> open card A -> click empty 围绕它继续聊 -> jumps to chat pre-filled with @<title>!
    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-selected-open-card-btn="true"]',
      ) as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-mode")).toBe("card");
    const followUpBtn = panel.querySelector<HTMLButtonElement>(
      '[data-followup-send-btn="true"]',
    ) as HTMLButtonElement;
    expect(followUpBtn.disabled).toBe(false);
    fireEvent.click(followUpBtn);

    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    expect(chatInput.value).toMatch(/^@.+ $/);

    // P1-7: Submitting card 围绕它继续聊 WHILE Brainstorm is streaming preserves typed text in chat draft (NEVER drops it!)
    fireEvent.change(chatInput, { target: { value: "流式占位" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });
    fireEvent.click(cardA);
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>('[data-panel-mode-btn="card"]') as HTMLButtonElement,
    );
    const followUpInputStreaming = within(panel).getByLabelText(
      "追问输入框",
    ) as HTMLTextAreaElement;
    fireEvent.change(followUpInputStreaming, { target: { value: "流式期间保留的追问草稿" } });
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-followup-send-btn="true"]',
      ) as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    expect(
      (within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement).value,
    ).toContain("流式期间保留的追问草稿");
    await waitFor(() => {
      expect(controller?.isStreaming("ws-hub-0")).toBe(false);
    });

    // P1-8: Deleting selected card A while in chat mode MUST keep the chat panel open!
    fireEvent.click(cardA);
    fireEvent.keyDown(window, { key: "Backspace" });
    await waitFor(() => {
      expect(document.querySelector('.card[data-node-id="A"]')).toBeNull();
    });
    expect(document.querySelector('[data-unified-panel="true"]')).toBeTruthy();
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");

    // P1-11: In a 1-node workspace, send "整理" (updates ONLY that 1 node, 0 new edges),
    // externally modify that node, then click 撤回本轮 -> 0 actual changes applied, MUST NOT flip undone=true!
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: /^数据$/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "空白画布名称" }), {
      target: { value: "零变更撤回保护画布" },
    });
    fireEvent.click(screen.getByRole("button", { name: "新建空白画布" }));

    const newPanel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.getAttribute("data-panel-mode")).toBe("chat");
      expect(el?.querySelector('[data-chat-empty="true"]')).toBeTruthy();
      return el as HTMLElement;
    });

    // Create 1 manual note card via dock "+ 笔记"
    fireEvent.click(screen.getByRole("button", { name: "+ 笔记" }));
    const createdCard = await waitFor(() => {
      const card = document.querySelector<HTMLElement>(".workspace-layer .card[data-node-id]");
      expect(card).toBeTruthy();
      return card as HTMLElement;
    });
    const soleNodeId = createdCard.getAttribute("data-node-id") as string;
    // Commit title so card is non-blank and persisted
    const titleEl = createdCard.querySelector<HTMLElement>("textarea, [contenteditable='true']");
    if (titleEl) {
      fireEvent.change(titleEl, { target: { value: "独立测试卡" } });
    }
    // Exit inline editing before opening chat
    fireEvent.keyDown(window, { key: "Escape" });

    // Open chat and send "整理" (1-node organize only updates that 1 node, 0 edges created)
    if (!document.querySelector('[data-unified-panel="true"]')) {
      fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    }
    const chatPanel = document.querySelector<HTMLElement>(
      '[data-unified-panel="true"]',
    ) as HTMLElement;
    const newInput = within(chatPanel).getByLabelText(
      "Brainstorm 对话输入框",
    ) as HTMLTextAreaElement;
    fireEvent.change(newInput, { target: { value: "整理" } });
    fireEvent.keyDown(newInput, { key: "Enter" });

    await waitFor(() => {
      expect(chatPanel.querySelector("[data-chat-receipt]")).toBeTruthy();
    });

    // Close panel, select the sole card and nudge it via ArrowRight so updatedAt > AI baseline
    fireEvent.click(within(chatPanel).getByRole("button", { name: "关闭右侧栏" }));
    await new Promise((resolve) => setTimeout(resolve, 15));
    const cardNow = document.querySelector<HTMLElement>(
      `.card[data-node-id="${soleNodeId}"]`,
    ) as HTMLElement;
    fireEvent.pointerDown(cardNow, { button: 0, clientX: 100, clientY: 100, pointerType: "mouse" });
    fireEvent.pointerUp(window, { button: 0, clientX: 100, clientY: 100, pointerType: "mouse" });
    fireEvent.keyDown(window, { key: "ArrowRight" });

    // Reopen chat and click 撤回本轮 -> 0 actual changes applied -> shows toast & keeps undone=false!
    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const reopenedPanel = document.querySelector<HTMLElement>(
      '[data-unified-panel="true"]',
    ) as HTMLElement;
    const undoBtn = reopenedPanel.querySelector<HTMLButtonElement>(
      "[data-receipt-undo]",
    ) as HTMLButtonElement;
    expect(undoBtn.disabled).toBe(false);
    fireEvent.click(undoBtn);

    await waitFor(() => {
      expect(document.body.textContent).toContain("未执行撤回");
    });
    const receiptAfter = reopenedPanel.querySelector<HTMLElement>(
      "[data-chat-receipt]",
    ) as HTMLElement;
    expect(receiptAfter.getAttribute("data-receipt-undone")).toBe("false");
    expect(newPanel).toBeTruthy();
  }, 15_000);

  it("14. [R3 P1-1/P1-2/P2-3] Escape keyDown+keyUp keeps @ menu closed, span masking prevents '@AI 架构' attaching '@AI', duplicate-title FIFO & renamed fallback chips work, and short landscape maxHeight never overflows", async () => {
    const customNodes: CanvasNode[] = [
      createNoteNode({
        id: "n-ai-arch",
        workspaceId: "ws-hub-0",
        title: "AI 架构",
        content: "",
        x: 0,
        y: 0,
        createdAt: 1000,
        updatedAt: 5000,
      }),
      createNoteNode({
        id: "n-ai",
        workspaceId: "ws-hub-0",
        title: "AI",
        content: "",
        x: 200,
        y: 0,
        createdAt: 1000,
        updatedAt: 4000,
      }),
      createNoteNode({
        id: "dup-1",
        workspaceId: "ws-hub-0",
        title: "方案",
        content: "",
        x: 400,
        y: 0,
        createdAt: 1000,
        updatedAt: 3000,
      }),
      createNoteNode({
        id: "dup-2",
        workspaceId: "ws-hub-0",
        title: "方案",
        content: "",
        x: 600,
        y: 0,
        createdAt: 1000,
        updatedAt: 2000,
      }),
      createNoteNode({
        id: "n-renamed",
        workspaceId: "ws-hub-0",
        title: "全新标题",
        content: "",
        x: 800,
        y: 0,
        createdAt: 1000,
        updatedAt: 1000,
      }),
    ];

    const msgs: ChatMessage[] = [
      createChatMessage({
        id: "msg-dup",
        workspaceId: "ws-hub-0",
        role: "user",
        content: "对比 @方案 和 @方案 的优劣",
        referencedNodeIds: ["dup-1", "dup-2"],
        createdAt: 1000,
        updatedAt: 1000,
      }),
      createChatMessage({
        id: "msg-renamed",
        workspaceId: "ws-hub-0",
        role: "user",
        content: "帮我优化 @旧标题 的内容",
        referencedNodeIds: ["n-renamed"],
        createdAt: 2000,
        updatedAt: 2000,
      }),
    ];

    const onSendMessage = vi.fn(() => true);
    const onLocateNode = vi.fn();
    const savedScrollTopRef = { current: new Map<string, number>() };

    // P2-3: Short landscape visualViewport (height 200, input box at top 90)
    Object.defineProperty(window, "visualViewport", {
      configurable: true,
      writable: true,
      value: {
        width: 640,
        height: 200,
        offsetTop: 0,
        offsetLeft: 0,
        scale: 1,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    try {
      render(
        <ControlledChatHarness
          nodes={customNodes}
          messages={msgs}
          savedScrollTopRef={savedScrollTopRef}
          onSendMessage={onSendMessage}
          onLocateNode={onLocateNode}
        />,
      );

      // P1-2b: Duplicate-title FIFO binding renders distinct node IDs in exact order
      const dupBubble = document.querySelector<HTMLElement>(
        '[data-chat-msg-id="msg-dup"]',
      ) as HTMLElement;
      const dupPills = Array.from(
        dupBubble.querySelectorAll<HTMLButtonElement>(".chat-mention-pill"),
      );
      expect(dupPills).toHaveLength(2);
      expect(dupPills[0]?.getAttribute("data-mention-node-id")).toBe("dup-1");
      expect(dupPills[1]?.getAttribute("data-mention-node-id")).toBe("dup-2");

      // P1-2c: Renamed referenced node renders clickable fallback @<currentTitle> chip!
      const renamedBubble = document.querySelector<HTMLElement>(
        '[data-chat-msg-id="msg-renamed"]',
      ) as HTMLElement;
      const fallbackChip = renamedBubble.querySelector<HTMLButtonElement>(
        '[data-mention-fallback="true"][data-mention-node-id="n-renamed"]',
      ) as HTMLButtonElement;
      expect(fallbackChip).toBeTruthy();
      expect(fallbackChip.textContent).toBe("@全新标题");
      fireEvent.click(fallbackChip);
      expect(onLocateNode).toHaveBeenCalledWith("n-renamed");

      const inputBox = document.querySelector<HTMLElement>(
        ".brainstorm-chat__input-box",
      ) as HTMLElement;
      vi.spyOn(inputBox, "getBoundingClientRect").mockReturnValue({
        top: 90,
        bottom: 146,
        left: 14,
        right: 346,
        width: 332,
        height: 56,
        x: 14,
        y: 90,
        toJSON: () => ({}),
      });

      // P1-1: Open @ menu, dispatch BOTH keyDown(Escape) AND keyUp(Escape) -> menu MUST stay closed!
      const textarea = screen.getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
      fireEvent.change(textarea, { target: { value: "@AI", selectionStart: 3 } });
      const menu = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[data-chat-mention-menu="true"]');
        expect(el).toBeTruthy();
        return el as HTMLElement;
      });

      // P2-3: On short landscape viewport (effectiveTop=90, topSafeInset=12, gap=8 -> availableAbove=70 < 120),
      // maxHeight MUST be clamped to 70px (NOT forced to 120px!)
      expect(Number.parseFloat(menu.style.maxHeight)).toBe(70);

      // P2-3: Escape during IME composition MUST NOT close @ menu
      fireEvent.keyDown(textarea, { key: "Escape", isComposing: true });
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeTruthy();

      // P1-1: Real Escape keyDown + keyUp closes @ menu and NEVER reopens on keyUp!
      fireEvent.keyDown(textarea, { key: "Escape" });
      fireEvent.keyUp(textarea, { key: "Escape" });
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeNull();

      // P1-2a: Span masking prevents "@AI 架构" from also attaching shorter prefix node "@AI"!
      fireEvent.change(textarea, { target: { value: "优化 @AI 架构 细节", selectionStart: 12 } });
      fireEvent.keyDown(textarea, { key: "Enter" });
      expect(onSendMessage).toHaveBeenCalledTimes(1);
      expect(onSendMessage).toHaveBeenCalledWith("优化 @AI 架构 细节", ["n-ai-arch"]);
    } finally {
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        writable: true,
        value: undefined,
      });
    }
  }, 15_000);

  it("15. [R3 P1-3/P1-5/P2-4] preserves draft when onSendMessage returns false, deduplicates rapid New Chat clicks during streaming, refreshes portaled @ menu on transitionend/drag, and appends empty 围绕它继续聊 to existing draft", async () => {
    // Part A: P1-3 draft preservation when onSendMessage returns false + P1-5 transitionend & drag close
    const demoNodes = createDemoDataset().workspaceContent["ws-hub-0"]?.nodes ?? [];
    const savedScrollTopRef = { current: new Map<string, number>() };
    let acceptSend = false;
    const onSendMock = vi.fn(() => acceptSend);

    const { unmount } = render(
      <div className="unified-panel">
        <ControlledChatHarness
          nodes={demoNodes}
          savedScrollTopRef={savedScrollTopRef}
          onSendMessage={onSendMock}
          initialDraft="不要丢失这段草稿"
          initialRefs={["A"]}
        />
      </div>,
    );

    const standaloneInput = screen.getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;
    expect(standaloneInput.value).toBe("不要丢失这段草稿");
    fireEvent.keyDown(standaloneInput, { key: "Enter" });
    expect(onSendMock).toHaveBeenCalledTimes(1);
    // Draft MUST NOT be cleared when onSendMessage returned false!
    expect(standaloneInput.value).toBe("不要丢失这段草稿");

    // P1-5: Verify portaled @ menu refreshes coordinates on ancestor .unified-panel transitionend and closes on drag!
    let mockTop = 360;
    const inputBox = document.querySelector<HTMLElement>(
      ".brainstorm-chat__input-box",
    ) as HTMLElement;
    vi.spyOn(inputBox, "getBoundingClientRect").mockImplementation(() => ({
      top: mockTop,
      bottom: mockTop + 56,
      left: 14,
      right: 346,
      width: 332,
      height: 56,
      x: 14,
      y: mockTop,
      toJSON: () => ({}),
    }));
    fireEvent.change(standaloneInput, { target: { value: "@", selectionStart: 1 } });
    const portaledMenu = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-chat-mention-menu="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const bottomBefore = portaledMenu.style.bottom;
    mockTop = 240;
    const ancestorPanel = document.querySelector<HTMLElement>(".unified-panel") as HTMLElement;
    act(() => {
      ancestorPanel.dispatchEvent(new Event("transitionend"));
    });
    await waitFor(() => {
      expect(portaledMenu.style.bottom).not.toBe(bottomBefore);
    });
    // Starting sheet drag (`is-sheet-dragging` added on ancestor `.unified-panel`) closes portaled @ menu!
    act(() => {
      ancestorPanel.classList.add("is-sheet-dragging");
    });
    await waitFor(() => {
      expect(document.querySelector('[data-chat-mention-menu="true"]')).toBeNull();
    });

    // Now accept send -> draft clears cleanly
    acceptSend = true;
    fireEvent.change(standaloneInput, { target: { value: "正式发送内容", selectionStart: 6 } });
    fireEvent.keyDown(standaloneInput, { key: "Enter" });
    expect(standaloneInput.value).toBe("");
    unmount();

    // Part B: Integration — rapid duplicate "New Chat" during streaming + P2-4 empty 围绕它继续聊 appends to existing draft
    const storage = new MemoryStorage({ clientId: "v06-m3-r3-p13-p24" });
    await seedDemoDatasetIntoStorage(storage, createDemoDataset());
    let controller: BrainstormController | null = null;

    render(
      <App
        initialWorkspaceId="ws-hub-0"
        storage={storage}
        fetchImpl={createOfflineFetch()}
        onBrainstormControllerReady={(c) => {
          controller = c;
        }}
      />,
    );
    await waitFor(() => {
      expect(controller).not.toBeNull();
    });

    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;

    // Start streaming turn and rapidly click "新对话" 3 times while streaming!
    fireEvent.change(chatInput, { target: { value: "快速重复点击新对话测试" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });
    const newChatBtn = panel.querySelector<HTMLButtonElement>(
      '[data-chat-new-btn="true"]',
    ) as HTMLButtonElement;
    fireEvent.click(newChatBtn);
    fireEvent.click(newChatBtn);
    fireEvent.click(newChatBtn);

    await waitFor(() => {
      expect(controller?.isStreaming("ws-hub-0")).toBe(false);
    });

    // Open ··· menu -> MUST have strictly 2 threads (original aborted thread + 1 new thread, ZERO duplicate cutoffs!)
    fireEvent.click(within(panel).getByRole("button", { name: "侧栏更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /历史对话/ }));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(2);
    fireEvent.keyDown(window, { key: "Escape" });

    // P2-4: Existing draft in chat + empty click on card 「围绕它继续聊」 APPENDS `@<title> ` instead of overwriting!
    fireEvent.change(chatInput, { target: { value: "已有草稿前缀" } });
    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-selected-open-card-btn="true"]',
      ) as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-mode")).toBe("card");
    fireEvent.click(
      panel.querySelector<HTMLButtonElement>(
        '[data-followup-send-btn="true"]',
      ) as HTMLButtonElement,
    );
    expect(panel.getAttribute("data-panel-mode")).toBe("chat");
    expect(
      (within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement).value,
    ).toMatch(/^已有草稿前缀 @.+ $/);
  }, 15_000);

  it("16. [R3 P1-4] unblocks Turn 1 undo via ⌘Z and receipt button after Turn 2 is 100% manually modified in full App UI", async () => {
    const storage = new MemoryStorage({ clientId: "v06-m3-r3-p14-ui" });
    await storage.putEntity("provider_profiles", {
      id: "prof-r3-p14",
      name: "Scripted Mock",
      adapter_kind: "openai_compat",
      base_url: "https://mock.local/v1",
      default_model: "mock-model",
      config_json: JSON.stringify({}),
      encrypted_secret: null,
      sync_scope: "local_only",
      created_at: 1000,
      updated_at: 1000,
      deleted_at: null,
    });
    await storage.setLocalSecret("prof-r3-p14", "sk-test-local-mock");

    let streamTurnCount = 0;
    const scriptedFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/chat/completions")) {
        streamTurnCount += 1;
        const payload =
          streamTurnCount === 1
            ? `${BRAINSTORM_CHAT_MARKER}\n第一轮生成。\n${BRAINSTORM_OPS_MARKER}\n${JSON.stringify({
                op: "create_node",
                tempId: "t1",
                title: "第一轮节点",
                isRoot: true,
              })}\n${BRAINSTORM_END_OPS_MARKER}\n`
            : `${BRAINSTORM_CHAT_MARKER}\n第二轮生成。\n${BRAINSTORM_OPS_MARKER}\n${JSON.stringify({
                op: "create_node",
                tempId: "t2",
                title: "第二轮节点",
              })}\n${BRAINSTORM_END_OPS_MARKER}\n`;
        const sse =
          `data: ${JSON.stringify({ choices: [{ delta: { content: payload }, finish_reason: null }] })}\n\n` +
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n` +
          `data: [DONE]\n\n`;
        return new Response(sse, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;

    render(<App storage={storage} fetchImpl={scriptedFetch} />);

    // Create a clean blank workspace
    fireEvent.click(await screen.findByRole("button", { name: "设置" }));
    fireEvent.click(screen.getByRole("tab", { name: /^数据$/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "空白画布名称" }), {
      target: { value: "解除撤回阻塞测试" },
    });
    fireEvent.click(screen.getByRole("button", { name: "新建空白画布" }));

    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el?.getAttribute("data-panel-mode")).toBe("chat");
      return el as HTMLElement;
    });

    const chatInput = within(panel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement;

    // Turn 1: creates "第一轮节点"
    fireEvent.change(chatInput, { target: { value: "创建第一轮" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });
    await waitFor(() => {
      expect(panel.querySelectorAll("[data-chat-receipt]")).toHaveLength(1);
    });
    const turn1Card = document.querySelector<HTMLElement>(
      ".workspace-layer .card[data-node-id]",
    ) as HTMLElement;
    const turn1NodeId = turn1Card.getAttribute("data-node-id") as string;

    // Turn 2: creates "第二轮节点"
    fireEvent.change(chatInput, { target: { value: "创建第二轮" } });
    fireEvent.keyDown(chatInput, { key: "Enter" });
    await waitFor(() => {
      expect(panel.querySelectorAll("[data-chat-receipt]")).toHaveLength(2);
    });

    const allCards = Array.from(
      document.querySelectorAll<HTMLElement>(".workspace-layer .card[data-node-id]"),
    );
    const turn2Card = allCards.find(
      (el) => el.getAttribute("data-node-id") !== turn1NodeId,
    ) as HTMLElement;
    expect(turn2Card).toBeTruthy();
    const turn2NodeId = turn2Card.getAttribute("data-node-id") as string;

    // Close panel, select Turn 2's sole card and nudge via ArrowRight so Turn 2 is 100% externally modified!
    fireEvent.click(within(panel).getByRole("button", { name: "关闭右侧栏" }));
    await new Promise((resolve) => setTimeout(resolve, 15));
    const turn2CardNow = document.querySelector<HTMLElement>(
      `.card[data-node-id="${turn2NodeId}"]`,
    ) as HTMLElement;
    fireEvent.pointerDown(turn2CardNow, {
      button: 0,
      clientX: 120,
      clientY: 120,
      pointerType: "mouse",
    });
    fireEvent.pointerUp(window, { button: 0, clientX: 120, clientY: 120, pointerType: "mouse" });
    fireEvent.keyDown(window, { key: "ArrowRight" });

    // Reopen chat panel and blur textarea so global ⌘Z invokes handleUndoAction
    fireEvent.click(await screen.findByRole("button", { name: "对话" }));
    const reopenedPanel = document.querySelector<HTMLElement>(
      '[data-unified-panel="true"]',
    ) as HTMLElement;
    (within(reopenedPanel).getByLabelText("Brainstorm 对话输入框") as HTMLTextAreaElement).blur();

    // 1st ⌘Z tries Turn 2 -> 0 changes applied, Turn 2 keeps undone=false, toast notifies user, AND Turn 1 is unblocked!
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => {
      expect(document.body.textContent).toContain("未执行撤回");
    });
    const receiptsAfterFirstUndo =
      reopenedPanel.querySelectorAll<HTMLElement>("[data-chat-receipt]");
    expect(receiptsAfterFirstUndo[1]?.getAttribute("data-receipt-undone")).toBe("false");

    // Turn 1's 撤回本轮 button is now ENABLED!
    const turn1UndoBtn = receiptsAfterFirstUndo[0]?.querySelector<HTMLButtonElement>(
      "[data-receipt-undo]",
    ) as HTMLButtonElement;
    expect(turn1UndoBtn.disabled).toBe(false);

    // 2nd ⌘Z cleanly undoes Turn 1 -> removes "第一轮节点" while keeping manually modified "第二轮节点"!
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => {
      expect(document.querySelector(`.card[data-node-id="${turn1NodeId}"]`)).toBeNull();
      const receiptsAfterSecondUndo =
        reopenedPanel.querySelectorAll<HTMLElement>("[data-chat-receipt]");
      expect(receiptsAfterSecondUndo[0]?.getAttribute("data-receipt-undone")).toBe("true");
    });
    expect(document.querySelector(`.card[data-node-id="${turn2NodeId}"]`)).toBeTruthy();
  }, 15_000);

  it("[v0.6 Hotfix P2] 360px narrow screen chat context bar truncates long focus title with ellipsis CSS", () => {
    installViewportMock(360, 740);
    const css = readFileSync(resolve(process.cwd(), "src/styles.css"), "utf8");

    const contextLeftRule = /\.brainstorm-chat__context-left\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(contextLeftRule).toContain("min-width: 0");
    expect(contextLeftRule).toContain("overflow: hidden");

    const focusBtnRule = /\.brainstorm-chat__focus-btn\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(focusBtnRule).toContain("min-width: 0");
    expect(focusBtnRule).toContain("overflow: hidden");
    expect(focusBtnRule).toContain("text-overflow: ellipsis");
    expect(focusBtnRule).toContain("white-space: nowrap");

    const focusLabelRule = /\.brainstorm-chat__focus-label\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(focusLabelRule).toContain("min-width: 0");
    expect(focusLabelRule).toContain("overflow: hidden");
    expect(focusLabelRule).toContain("text-overflow: ellipsis");
    expect(focusLabelRule).toContain("white-space: nowrap");

    const longTitleNode = createNoteNode({
      id: "node-long-title-360",
      workspaceId: "ws-hub-0",
      title: "这是一个在 360px 窄屏下应当显示省略号而非硬裁切的超长聚焦节点标题",
      isRoot: true,
      createdAt: 1_000,
      updatedAt: 1_000,
    });
    const scrollMap = { current: new Map<string, number>() };
    const { container } = render(
      <ControlledChatHarness
        nodes={[longTitleNode]}
        savedScrollTopRef={scrollMap}
        onSendMessage={vi.fn(() => true)}
      />,
    );

    const focusBtn = container.querySelector<HTMLButtonElement>('[data-chat-focus-btn="true"]');
    expect(focusBtn).not.toBeNull();
    const focusLabel = focusBtn?.querySelector<HTMLSpanElement>(".brainstorm-chat__focus-label");
    expect(focusLabel).not.toBeNull();
    expect(focusLabel?.textContent).toContain(longTitleNode.title);
  });
});
