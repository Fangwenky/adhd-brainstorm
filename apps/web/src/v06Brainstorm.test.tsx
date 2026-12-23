import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { BrainstormChatPanel } from "./components/BrainstormChatPanel.js";
import { createDemoDataset } from "./data/demoDataset.js";
import { seedDemoDatasetIntoStorage } from "./persistence/spatialPersistence.js";
import type { BrainstormController } from "./stream/brainstormController.js";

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
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
    });
    expect(document.querySelector('[data-unified-panel="true"]')).toBeNull();

    // Return to Atlas and create a brand-new workspace via `+ 新画布`
    fireEvent.click(screen.getByRole("button", { name: "Atlas" }));
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });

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
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });
    fireEvent.click(
      document.querySelector<HTMLElement>(
        `.doc-card[data-workspace-id="${newWsId}"]`,
      ) as HTMLElement,
    );
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="workspace"]')).toBeTruthy();
    });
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

    // Wait for Turn 1 completion: canvas creates 4 nodes + receipt shows 图谱 · 第 1 轮
    const receipt1 = await waitFor(() => {
      const r = panel.querySelector<HTMLElement>("[data-chat-receipt]");
      expect(r?.textContent).toContain("图谱 · 第 1 轮");
      expect(r?.textContent).toContain("+4 节点");
      return r as HTMLElement;
    });

    const turn1NodeCount = document.querySelectorAll(".workspace-layer .card[data-node-id]").length;
    expect(turn1NodeCount).toBe(4);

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

    // 3) nativeEvent.isComposing = true -> Enter MUST NOT send
    fireEvent.keyDown(chatInput, { key: "Enter", isComposing: true });
    expect(chatInput.value).toBe("测试输入法组字");
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);

    // 4) keyCode 229 (legacy Android/Safari IME) -> Enter MUST NOT send
    fireEvent.keyDown(chatInput, { key: "Enter", keyCode: 229 });
    expect(chatInput.value).toBe("测试输入法组字");
    expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBe(0);

    // 5) Plain Enter (not composing) DOES send!
    fireEvent.keyDown(chatInput, { key: "Enter" });
    await waitFor(() => {
      expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBeGreaterThanOrEqual(2);
    });
  });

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
  });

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

    await waitFor(() => {
      expect(panel.getAttribute("data-panel-mode")).toBe("chat");
      expect(panel.querySelectorAll("[data-chat-msg-id]").length).toBeGreaterThanOrEqual(2);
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
  });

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
    await waitFor(() => {
      expect(document.querySelector('[data-view-mode="atlas"]')).toBeTruthy();
    });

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
      onSendMessage: vi.fn(),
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
  });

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
});
