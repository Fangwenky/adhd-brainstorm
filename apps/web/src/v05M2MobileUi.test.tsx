import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createAiBranchNode, createNoteNode, createWorkspace } from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import { AuthGateModal, LOCAL_TRIAL_STORAGE_KEY } from "./components/AuthGateModal.js";
import { LeftGroupSidebar } from "./components/LeftGroupSidebar.js";
import { ModelSettingsContent } from "./components/ModelDrawer.js";
import { SearchBar } from "./components/SearchBar.js";
import { SelectionFloatingBar } from "./components/SelectionFloatingBar.js";
import { SettingsModal } from "./components/SettingsModal.js";
import { SyncStatusIndicator } from "./components/SyncStatusIndicator.js";
import { UnifiedRightPanel } from "./components/UnifiedRightPanel.js";
import { MOBILE_VIEWPORT_MEDIA_QUERY } from "./hooks/useIsMobileViewport.js";
import type { CloudAuthStatus } from "./sync/authClient.js";

function installViewportMock(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  const isMobile = width <= 767;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === MOBILE_VIEWPORT_MEDIA_QUERY ? isMobile : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function dispatchPointer(
  target: EventTarget,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  opts: {
    readonly pointerType?: "touch" | "mouse";
    readonly pointerId?: number;
    readonly clientX: number;
    readonly clientY: number;
    readonly timeStamp?: number;
  },
): PointerEvent {
  const evt = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(evt, {
    pointerType: { value: opts.pointerType ?? "touch", configurable: true },
    pointerId: { value: opts.pointerId ?? 1, configurable: true },
    clientX: { value: opts.clientX, configurable: true },
    clientY: { value: opts.clientY, configurable: true },
    button: { value: 0, configurable: true },
    buttons: {
      value: type === "pointerup" || type === "pointercancel" ? 0 : 1,
      configurable: true,
    },
    ...(opts.timeStamp !== undefined
      ? { timeStamp: { value: opts.timeStamp, configurable: true } }
      : {}),
  });
  target.dispatchEvent(evt);
  return evt;
}

const AUTHED_STATUS: CloudAuthStatus = {
  reachable: true,
  initialized: true,
  authenticated: true,
  hasEnvPassword: false,
  hasUsername: true,
  username: "tester",
  vaultSalt: null,
};

const UNAUTHED_STATUS: CloudAuthStatus = {
  reachable: true,
  initialized: true,
  authenticated: false,
  hasEnvPassword: false,
  hasUsername: true,
  username: "tester",
  vaultSalt: null,
};

describe("v0.5-M2 Mobile < 768px Full Responsive UI & Desktop Regression Suite", () => {
  const originalMatchMedia = window.matchMedia;
  const originalInnerWidth = window.innerWidth;
  const originalInnerHeight = window.innerHeight;

  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    window.localStorage.setItem(LOCAL_TRIAL_STORAGE_KEY, "1");
    delete document.documentElement.dataset.kbOpen;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    delete document.documentElement.dataset.kbOpen;
    vi.useRealTimers();
    vi.restoreAllMocks();
    window.matchMedia = originalMatchMedia;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalInnerWidth });
    Object.defineProperty(window, "innerHeight", {
      configurable: true,
      value: originalInnerHeight,
    });
    window.history.replaceState({}, "", "/");
  });

  it("mobile UnifiedRightPanel bottom sheet opens at half snap, drags/flings to full and closes, and auto-promotes on data-kb-open='true'", async () => {
    installViewportMock(390, 844);
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Tap a workspace card -> opens bottom sheet at half snap
    const cardB = document.querySelector<HTMLElement>('.card[data-node-id="B"]') as HTMLElement;
    expect(cardB).not.toBeNull();
    act(() => {
      dispatchPointer(cardB, "pointerdown", { pointerId: 10, clientX: 180, clientY: 200 });
      dispatchPointer(cardB, "pointerup", { pointerId: 10, clientX: 181, clientY: 201 });
    });

    const sheet = document.querySelector<HTMLElement>('[data-mobile-sheet="true"]') as HTMLElement;
    expect(sheet).not.toBeNull();
    expect(sheet.dataset.sheetSnap).toBe("half");

    // Bottom dock & settings gear smoothly fade out while sheet is open
    const dock = document.querySelector<HTMLElement>("[data-hud-dock]");
    const sys = document.querySelector<HTMLElement>("[data-hud-sys]");
    expect(dock?.classList.contains("is-sheet-hidden")).toBe(true);
    expect(sys?.classList.contains("is-sheet-hidden")).toBe(true);

    // Drag grabber upward quickly (>800px/s) -> snaps to full
    const grabber = sheet.querySelector<HTMLElement>('[data-sheet-grabber="true"]') as HTMLElement;
    expect(grabber).not.toBeNull();
    act(() => {
      dispatchPointer(grabber, "pointerdown", {
        pointerId: 11,
        clientX: 195,
        clientY: 400,
        timeStamp: 1000,
      });
      dispatchPointer(window, "pointermove", {
        pointerId: 11,
        clientX: 195,
        clientY: 260,
        timeStamp: 1050,
      });
      // Imperative inline height updated directly during drag with .is-sheet-dragging
      expect(sheet.classList.contains("is-sheet-dragging")).toBe(true);
      expect(sheet.style.height).not.toBe("");
      dispatchPointer(window, "pointerup", {
        pointerId: 11,
        clientX: 195,
        clientY: 220,
        timeStamp: 1080,
      });
    });
    expect(sheet.classList.contains("is-sheet-dragging")).toBe(false);
    expect(sheet.dataset.sheetSnap).toBe("full");

    // Switching selected card while sheet is open preserves current snap height
    const cardE = document.querySelector<HTMLElement>('.card[data-node-id="E"]') as HTMLElement;
    act(() => {
      dispatchPointer(cardE, "pointerdown", { pointerId: 12, clientX: 250, clientY: 160 });
      dispatchPointer(cardE, "pointerup", { pointerId: 12, clientX: 251, clientY: 160 });
    });
    expect(sheet.dataset.panelNodeId).toBe("E");
    expect(sheet.dataset.sheetSnap).toBe("full");

    // Downward fling from full -> steps down to half
    act(() => {
      dispatchPointer(grabber, "pointerdown", {
        pointerId: 13,
        clientX: 195,
        clientY: 120,
        timeStamp: 2000,
      });
      dispatchPointer(window, "pointermove", {
        pointerId: 13,
        clientX: 195,
        clientY: 250,
        timeStamp: 2050,
      });
      dispatchPointer(window, "pointerup", {
        pointerId: 13,
        clientX: 195,
        clientY: 320,
        timeStamp: 2080,
      });
    });
    expect(sheet.dataset.sheetSnap).toBe("half");

    // Soft keyboard opening (`data-kb-open="true"`) auto-promotes half -> full via MutationObserver
    await act(async () => {
      document.documentElement.dataset.kbOpen = "true";
      await Promise.resolve();
    });
    expect(sheet.dataset.sheetSnap).toBe("full");

    // Reset kbOpen and step down to half, then drag below 35dvh -> closes sheet
    document.documentElement.dataset.kbOpen = "false";
    act(() => {
      dispatchPointer(grabber, "pointerdown", {
        pointerId: 14,
        clientX: 195,
        clientY: 120,
        timeStamp: 3000,
      });
      dispatchPointer(window, "pointermove", {
        pointerId: 14,
        clientX: 195,
        clientY: 260,
        timeStamp: 3050,
      });
      dispatchPointer(window, "pointerup", {
        pointerId: 14,
        clientX: 195,
        clientY: 340,
        timeStamp: 3080,
      });
    });
    expect(sheet.dataset.sheetSnap).toBe("half");

    act(() => {
      dispatchPointer(grabber, "pointerdown", {
        pointerId: 15,
        clientX: 195,
        clientY: 400,
        timeStamp: 4000,
      });
      dispatchPointer(window, "pointermove", {
        pointerId: 15,
        clientX: 195,
        clientY: 650,
        timeStamp: 4500,
      });
      dispatchPointer(window, "pointerup", {
        pointerId: 15,
        clientX: 195,
        clientY: 700,
        timeStamp: 5000,
      });
    });
    expect(document.querySelector('[data-mobile-sheet="true"]')).toBeNull();
  });

  it("mobile 详情 Tab promotes half -> full on edit, renders 完成 + 问 AI/重新回答 without ⌘J, and swaps footer to inline touch selection bar with pointerdown preventDefault", () => {
    vi.useFakeTimers();
    installViewportMock(390, 844);

    const onSelectTab = vi.fn();
    const onChangeDetailEditing = vi.fn();
    const onSelectionBarAction = vi.fn();
    const onAskAi = vi.fn();

    const aiNode = createAiBranchNode({
      id: "ai-1",
      workspaceId: "ws-1",
      title: "连接池大小",
      prompt: "数据库连接池该设多大？",
      content: "通常设为 CPU 核心数的 2 到 4 倍，结合慢查询监控动态调整。",
    });
    const plainNote = createNoteNode({
      id: "note-1",
      workspaceId: "ws-1",
      title: "普通笔记",
      content: "写一点想法",
    });

    const baseProps = {
      activeTab: "detail" as const,
      detailEditing: "none" as const,
      canvasEditingThisNode: false,
      anchors: [],
      contextCrossLinkNodes: [],
      availableModels: [],
      activeTableCell: null,
      tableStreaming: false,
      tableAiError: null,
      lossyConversionHint: false,
      hasPreviousAiVersion: false,
      isMobileViewport: true,
      onSelectTab,
      onChangeDetailEditing,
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
      onAskAi,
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
      onSelectionBarAction,
    };

    const { rerender } = render(<UnifiedRightPanel {...baseProps} node={plainNote} />);
    const sheet = document.querySelector<HTMLElement>('[data-mobile-sheet="true"]') as HTMLElement;
    expect(sheet.dataset.sheetSnap).toBe("half");

    // Clicking prose in half snap promotes sheet to full AND enters edit
    const userProse = sheet.querySelector<HTMLElement>('[data-panel-prose="user"]') as HTMLElement;
    fireEvent.click(userProse);
    expect(sheet.dataset.sheetSnap).toBe("full");
    expect(onChangeDetailEditing).toHaveBeenCalledWith("user");

    // Render in user editing mode for plain note -> sticky footer has 完成 + 问 AI (NO ⌘J!)
    rerender(<UnifiedRightPanel {...baseProps} node={plainNote} detailEditing="user" />);
    const editFooter = document.querySelector<HTMLElement>('[data-mobile-edit-footer="true"]');
    expect(editFooter).not.toBeNull();
    expect(within(editFooter as HTMLElement).getByRole("button", { name: "完成" })).toBeTruthy();
    const askBtn = within(editFooter as HTMLElement).getByRole("button", { name: "问 AI" });
    expect(askBtn.querySelector("kbd")).toBeNull();

    // Render in user editing mode for AI node -> shows outlined 重新回答 (NO ⌘J!)
    rerender(<UnifiedRightPanel {...baseProps} node={aiNode} detailEditing="user" />);
    const regenBtn = document.querySelector<HTMLElement>(`[data-panel-ask-ai-btn="${aiNode.id}"]`);
    expect(regenBtn?.textContent).toBe("重新回答");
    expect(regenBtn?.querySelector("kbd")).toBeNull();

    // Touch text selection inside reading area triggers 150ms debounced inline 3-button bar
    rerender(<UnifiedRightPanel {...baseProps} node={aiNode} detailEditing="none" />);
    const answerProse = document.querySelector<HTMLElement>(
      '[data-panel-prose="answer"]',
    ) as HTMLElement;
    const textNode = answerProse.firstChild?.firstChild ?? answerProse;
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);

    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
      // Before 150ms debounce, inline bar is not shown yet
      expect(document.querySelector('[data-mobile-selection-bar="true"]')).toBeNull();
      vi.advanceTimersByTime(160);
    });

    const inlineBar = document.querySelector<HTMLElement>(
      '[data-mobile-selection-bar="true"]',
    ) as HTMLElement;
    expect(inlineBar).not.toBeNull();
    const branchBtn = within(inlineBar).getByRole("button", { name: "追问分支" });
    const newBtn = within(inlineBar).getByRole("button", { name: "另开问题" });
    const todoBtn = within(inlineBar).getByRole("button", { name: "转待办" });
    expect(branchBtn).toBeTruthy();
    expect(newBtn).toBeTruthy();
    expect(todoBtn).toBeTruthy();

    // Every inline selection button calls preventDefault() on pointerdown to keep text selection intact
    const pdEvent = dispatchPointer(branchBtn, "pointerdown", { clientX: 50, clientY: 800 });
    expect(pdEvent.defaultPrevented).toBe(true);
    fireEvent.click(branchBtn);
    expect(onSelectionBarAction).toHaveBeenCalledWith("branch");

    // Scrolling the body restores follow-up composer
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
      vi.advanceTimersByTime(160);
    });
    expect(document.querySelector('[data-mobile-selection-bar="true"]')).not.toBeNull();
    const scrollBody = document.querySelector<HTMLElement>('[data-panel-scroll-body="true"]');
    fireEvent.scroll(scrollBody as HTMLElement);
    expect(document.querySelector('[data-mobile-selection-bar="true"]')).toBeNull();
    expect(document.querySelector('[data-followup-input="true"]')).not.toBeNull();
  });

  it("mobile 要点 Tab reorders/deletes via ↑ ↓ × buttons and 样式 Tab triggers 连线到其他卡片", () => {
    vi.useFakeTimers();
    installViewportMock(390, 844);
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Open card A (has keyPoints in demo dataset) in mobile bottom sheet
    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    act(() => {
      dispatchPointer(cardA, "pointerdown", { pointerId: 20, clientX: 120, clientY: 160 });
      dispatchPointer(cardA, "pointerup", { pointerId: 20, clientX: 120, clientY: 161 });
    });

    // Switch to 要点 tab and populate two key points if empty
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-panel-tab-btn="points"]') as HTMLElement,
    );
    const addPointBtn = document.querySelector<HTMLElement>(
      '[data-add-keypoint-btn="true"]',
    ) as HTMLElement;
    expect(addPointBtn).not.toBeNull();
    if (document.querySelectorAll<HTMLInputElement>("[data-keypoint-input]").length < 2) {
      fireEvent.click(addPointBtn);
      fireEvent.click(addPointBtn);
      const createdInputs = Array.from(
        document.querySelectorAll<HTMLInputElement>("[data-keypoint-input]"),
      );
      fireEvent.change(createdInputs[0] as HTMLInputElement, { target: { value: "第一条要点" } });
      fireEvent.change(createdInputs[1] as HTMLInputElement, { target: { value: "第二条要点" } });
      act(() => {
        vi.advanceTimersByTime(170);
      });
    }
    const inputsBefore = Array.from(
      document.querySelectorAll<HTMLInputElement>("[data-keypoint-input]"),
    ).map((i) => i.value);
    expect(inputsBefore.length).toBeGreaterThanOrEqual(2);

    // First row ↑ is disabled; last row ↓ is disabled
    const upFirst = screen.getByRole("button", { name: "上移要点 1" }) as HTMLButtonElement;
    const downFirst = screen.getByRole("button", { name: "下移要点 1" }) as HTMLButtonElement;
    const downLast = screen.getByRole("button", {
      name: `下移要点 ${inputsBefore.length}`,
    }) as HTMLButtonElement;
    expect(upFirst.disabled).toBe(true);
    expect(downFirst.disabled).toBe(false);
    expect(downLast.disabled).toBe(true);

    // Click ↓ on first item -> reorders and syncs after 150ms debounce
    fireEvent.click(downFirst);
    act(() => {
      vi.advanceTimersByTime(170);
    });
    const inputsAfterMove = Array.from(
      document.querySelectorAll<HTMLInputElement>("[data-keypoint-input]"),
    ).map((i) => i.value);
    expect(inputsAfterMove[0]).toBe(inputsBefore[1]);
    expect(inputsAfterMove[1]).toBe(inputsBefore[0]);

    // Click × on first item -> removes point
    fireEvent.click(screen.getByRole("button", { name: "删除要点 1" }));
    act(() => {
      vi.advanceTimersByTime(170);
    });
    const inputsAfterDel = document.querySelectorAll<HTMLInputElement>("[data-keypoint-input]");
    expect(inputsAfterDel.length).toBe(inputsBefore.length - 1);

    // Switch to 样式 tab -> click 连线到其他卡片 -> closes sheet and enters connectingFrom mode!
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-panel-tab-btn="settings"]') as HTMLElement,
    );
    const connectBtn = document.querySelector<HTMLElement>(
      '[data-panel-connect-btn="true"]',
    ) as HTMLElement;
    expect(connectBtn).not.toBeNull();
    expect(connectBtn.textContent).toContain("连线到其他卡片");
    fireEvent.click(connectBtn);

    expect(document.querySelector('[data-mobile-sheet="true"]')).toBeNull();
    expect(document.querySelector('[data-touch-connect-banner="true"]')).not.toBeNull();
  });

  it("renders strictly 4 elements in 48px mobile topbar HUD, opens fullscreen search overlay, and renders 2-char compact sync pills", () => {
    installViewportMock(360, 800);
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Desktop top-left breadcrumb/search MUST be absent on mobile
    expect(document.querySelector(".hud--top-left")).toBeNull();
    const mobileTopbar = document.querySelector<HTMLElement>(
      '[data-mobile-topbar="true"]',
    ) as HTMLElement;
    expect(mobileTopbar).not.toBeNull();
    expect(mobileTopbar.children.length).toBe(4);

    // Element 2 on workspace is clickable `‹ <workspaceName>` button
    const backTitleBtn = mobileTopbar.querySelector<HTMLElement>(
      '[data-mobile-topbar-title="workspace"]',
    ) as HTMLElement;
    expect(backTitleBtn.tagName).toBe("BUTTON");
    expect(backTitleBtn.textContent).toContain("‹");

    // Element 3 opens mobile fullscreen SearchBar overlay with 取消 button
    const searchTrigger = mobileTopbar.querySelector<HTMLElement>(
      '[data-mobile-search-trigger="true"]',
    ) as HTMLElement;
    fireEvent.click(searchTrigger);
    const searchOverlay = document.querySelector<HTMLElement>(
      '[data-mobile-search-overlay="true"]',
    );
    expect(searchOverlay).not.toBeNull();
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-mobile-search-cancel="true"]') as HTMLElement,
    );
    expect(document.querySelector('[data-mobile-search-overlay="true"]')).toBeNull();

    // Clicking `‹ <workspaceName>` triggers portal exit back toward Atlas
    fireEvent.click(backTitleBtn);
    const rootAfterBack = document.querySelector<HTMLElement>(".spatial-root");
    expect(rootAfterBack?.dataset.viewMode).not.toBe("workspace");

    cleanup();

    // On Atlas root view, mobile topbar renders strictly 4 elements with non-navigating "Atlas" title
    render(<App storage={new MemoryStorage()} />);
    const atlasTopbar = document.querySelector<HTMLElement>(
      '[data-mobile-topbar="true"]',
    ) as HTMLElement;
    expect(atlasTopbar.children.length).toBe(4);
    const atlasTitle = atlasTopbar.querySelector<HTMLElement>('[data-mobile-topbar-title="atlas"]');
    expect(atlasTitle?.tagName).toBe("SPAN");
    expect(atlasTitle?.textContent).toBe("Atlas");

    cleanup();

    // Compact SyncStatusIndicator 2-char status pills: 离线 / 登录 / 出错 + dot-only idle/syncing
    const syncBase = {
      pendingOutboxCount: 0,
      sessionExpiresAt: null,
      mobileCompact: true,
      onOpenAuthGate: vi.fn(),
      onOpenSyncSettings: vi.fn(),
      onRetrySync: vi.fn(async () => ({ ok: true })),
    };

    const { rerender } = render(
      <SyncStatusIndicator
        {...syncBase}
        authStatus={AUTHED_STATUS}
        syncSnapshot={{
          state: "idle",
          lastSyncAt: Date.now(),
          pendingOutboxCount: 0,
          backoffAttempt: 0,
          nextRetryAt: null,
          lastError: null,
          cursor: 1,
        }}
      />,
    );
    expect(document.querySelector('[data-sync-compact-pill="true"]')).toBeNull();

    rerender(
      <SyncStatusIndicator
        {...syncBase}
        authStatus={AUTHED_STATUS}
        syncSnapshot={{
          state: "offline",
          lastSyncAt: null,
          pendingOutboxCount: 2,
          backoffAttempt: 0,
          nextRetryAt: null,
          lastError: null,
          cursor: 1,
        }}
      />,
    );
    expect(document.querySelector('[data-sync-compact-pill="true"]')?.textContent).toBe("离线");

    rerender(
      <SyncStatusIndicator {...syncBase} authStatus={UNAUTHED_STATUS} syncSnapshot={null} />,
    );
    expect(document.querySelector('[data-sync-compact-pill="true"]')?.textContent).toBe("登录");

    rerender(
      <SyncStatusIndicator
        {...syncBase}
        authStatus={AUTHED_STATUS}
        syncSnapshot={{
          state: "idle",
          lastSyncAt: null,
          pendingOutboxCount: 0,
          backoffAttempt: 0,
          nextRetryAt: null,
          lastError: "500",
          cursor: 1,
        }}
      />,
    );
    expect(document.querySelector('[data-sync-compact-pill="true"]')?.textContent).toBe("出错");
  });

  it("renders mobile Bottom Action Sheet for + 笔记 ▾ menu and 5s mobile undo toast", () => {
    vi.useFakeTimers();
    installViewportMock(390, 844);
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Open + 笔记 ▾ menu -> renders mobile Bottom Action Sheet with 笔记/表格/时间线 + 取消
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-dock-create-more="true"]') as HTMLElement,
    );
    const actionSheet = document.querySelector<HTMLElement>(
      '[data-mobile-action-sheet="dock-create"]',
    ) as HTMLElement;
    expect(actionSheet).not.toBeNull();
    expect(within(actionSheet).getByRole("menuitem", { name: /笔记/ })).toBeTruthy();
    expect(within(actionSheet).getByRole("menuitem", { name: /表格/ })).toBeTruthy();
    expect(within(actionSheet).getByRole("menuitem", { name: /时间线/ })).toBeTruthy();
    fireEvent.click(within(actionSheet).getByRole("button", { name: "取消" }));
    expect(document.querySelector('[data-mobile-action-sheet="dock-create"]')).toBeNull();

    // Tapping `+ 笔记` main button creates a note and opens full bottom sheet in edit mode
    fireEvent.click(
      document.querySelector<HTMLElement>("[data-dock-create-default]") as HTMLElement,
    );
    const sheet = document.querySelector<HTMLElement>('[data-mobile-sheet="true"]') as HTMLElement;
    expect(sheet).not.toBeNull();
    expect(sheet.dataset.sheetSnap).toBe("full");
    expect(sheet.dataset.detailEditing).toBe("user");

    // Delete card via mobile ··· Bottom Action Sheet -> shows 5-second mobile undo toast
    fireEvent.click(screen.getByRole("button", { name: "侧栏更多操作" }));
    const panelSheet = document.querySelector<HTMLElement>(
      '[data-mobile-action-sheet="panel-menu"]',
    ) as HTMLElement;
    expect(panelSheet).not.toBeNull();
    fireEvent.click(within(panelSheet).getByRole("menuitem", { name: "删除卡片" }));

    const undoToast = document.querySelector<HTMLElement>('[data-mobile-undo-toast="true"]');
    expect(undoToast).not.toBeNull();
    // Still visible after 4200ms (desktop is 4000ms, mobile is 5000ms!)
    act(() => {
      vi.advanceTimersByTime(4200);
    });
    expect(document.querySelector('[data-mobile-undo-toast="true"]')).not.toBeNull();
    // Dismisses after 5000ms total
    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(document.querySelector('[data-mobile-undo-toast="true"]')).toBeNull();
  });

  it("LeftGroupSidebar mobile overlay drawer dismisses on scrim tap or leftward swipe (and NEVER opens via left-edge swipe-right)", () => {
    installViewportMock(390, 844);
    const onClose = vi.fn();
    const ws = createWorkspace({
      id: "ws-1",
      title: "测试画布",
      summary: "",
      hub: true,
      cardCount: 1,
      x: 0,
      y: 0,
      lastVisitedDaysAgo: 0,
      defaultCardKind: "note",
    });

    render(
      <LeftGroupSidebar
        open={true}
        pinned={false}
        mode="atlas"
        workspaces={[ws]}
        groups={[]}
        nodes={[]}
        activeNodeId={null}
        isMobileViewport={true}
        onClose={onClose}
        onTogglePin={vi.fn()}
        onHoverGroup={vi.fn()}
        onFocusGroup={vi.fn()}
        onFocusNode={vi.fn()}
        onToggleNodeRoot={vi.fn()}
        onFocusWorkspace={vi.fn()}
      />,
    );

    const drawer = document.querySelector<HTMLElement>(
      '[data-mobile-drawer="true"]',
    ) as HTMLElement;
    const scrim = document.querySelector<HTMLElement>(
      '[data-left-sidebar-scrim="true"]',
    ) as HTMLElement;
    expect(drawer).not.toBeNull();
    expect(scrim).not.toBeNull();

    // Tapping scrim closes drawer
    fireEvent.click(scrim);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Swiping left > 64px closes drawer
    act(() => {
      dispatchPointer(drawer, "pointerdown", {
        pointerId: 30,
        clientX: 200,
        clientY: 200,
        timeStamp: 1000,
      });
      dispatchPointer(window, "pointermove", {
        pointerId: 30,
        clientX: 110,
        clientY: 202,
        timeStamp: 1150,
      });
      expect(drawer.classList.contains("is-drawer-dragging")).toBe(true);
      dispatchPointer(window, "pointerup", {
        pointerId: 30,
        clientX: 100,
        clientY: 202,
        timeStamp: 1200,
      });
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Verify full App does NOT open left sidebar on left-edge swipe-right (Android back gesture safe)
    cleanup();
    const storage = new MemoryStorage();
    render(<App storage={storage} />);
    const atlasLayer = document.querySelector<HTMLElement>(".atlas-layer") as HTMLElement;
    act(() => {
      dispatchPointer(atlasLayer, "pointerdown", { pointerId: 31, clientX: 5, clientY: 300 });
      dispatchPointer(atlasLayer, "pointermove", { pointerId: 31, clientX: 140, clientY: 302 });
      dispatchPointer(atlasLayer, "pointerup", { pointerId: 31, clientX: 140, clientY: 302 });
    });
    expect(
      document.querySelector<HTMLElement>('[data-left-sidebar="true"]')?.dataset.leftSidebarOpen,
    ).toBe("false");
  });

  it("SettingsModal renders mobile fullscreen page with 5 horizontal tab pills, 测试连接, bottom 保存, and AuthGateModal scrolls focused input into view", () => {
    installViewportMock(360, 800);
    const onSelectTab = vi.fn();
    const onClose = vi.fn();

    render(
      <SettingsModal
        open={true}
        activeTab="models"
        isMobileViewport={true}
        onSelectTab={onSelectTab}
        onClose={onClose}
        mode="atlas"
        activeWorkspace={null}
        workspaces={[]}
        profiles={[]}
        defaultProfileId={null}
        localSecretProfileIds={new Set()}
        statusNotice={null}
        enablePromptCache={true}
        onTogglePromptCache={vi.fn()}
        onSaveProfile={vi.fn(async () => ({ ok: true }))}
        onDeleteProfile={vi.fn(async () => {})}
        onSetDefaultProfile={vi.fn()}
        onConnectOpenRouter={vi.fn(async () => ({ ok: true }))}
        authStatus={AUTHED_STATUS}
        syncSnapshot={null}
        pendingOutboxCount={0}
        apiBaseUrl=""
        onChangeApiBaseUrl={vi.fn(() => ({ ok: true }))}
        onReprobe={vi.fn(async () => AUTHED_STATUS)}
        onSetUsername={vi.fn(async () => ({ ok: true }))}
        onLogout={vi.fn(async () => {})}
        onChangePassword={vi.fn(async () => ({ ok: true }))}
        defaultNewWorkspaceCardKind="note"
        onChangeDefaultNewWorkspaceCardKind={vi.fn()}
        onUpdateWorkspace={vi.fn()}
        theme="paper"
        onChangeTheme={vi.fn()}
        reducedMotion={false}
        motionPreference="system"
        onChangeMotionPreference={vi.fn()}
        atlasFloatEnabled={true}
        onToggleAtlasFloat={vi.fn()}
        onExportCurrentWorkspace={vi.fn()}
        onExportAtlas={vi.fn()}
        onExportCurrentWorkspaceJson={vi.fn()}
        onExportAtlasJson={vi.fn()}
        onCreateBlankWorkspace={vi.fn(async () => {})}
        onResetDemoDataset={vi.fn(async () => {})}
      />,
    );

    const modal = document.querySelector<HTMLElement>(
      '[data-mobile-settings="true"]',
    ) as HTMLElement;
    expect(modal).not.toBeNull();
    expect(modal.classList.contains("is-mobile-fullscreen")).toBe(true);
    expect(document.querySelector('[data-settings-mobile-back="true"]')).not.toBeNull();
    expect(modal.querySelectorAll('[role="tab"]').length).toBe(5);
    expect(document.querySelector('[data-model-form-test-btn="true"]')).not.toBeNull();
    expect(document.querySelector('[data-settings-mobile-save-bar="true"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: "保存" })).toBeTruthy();

    // Clicking back button closes settings
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-settings-mobile-back="true"]') as HTMLElement,
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    cleanup();

    // AuthGateModal defers scrollIntoView until after visualViewport shrink (or fallback timer)
    vi.useFakeTimers();
    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;
    render(
      <AuthGateModal
        authStatus={UNAUTHED_STATUS}
        authProbeSettled={true}
        isSameOrigin={true}
        localTrialDismissed={false}
        forceOpenDialog={false}
        onSetupPassword={vi.fn(async () => ({ ok: true }))}
        onLogin={vi.fn(async () => ({ ok: true }))}
        onContinueLocalTrial={vi.fn()}
        onCloseDialog={vi.fn()}
      />,
    );
    const pwInput = screen.getByLabelText("密码");
    fireEvent.focus(pwInput);
    expect(scrollSpy).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
    expect(screen.getByRole("button", { name: "暂不同步，仅本地试用" })).toBeTruthy();
  });

  it("Atlas mobile opens fullscreen single-zone edit sheet (no inline cramped editor) and unwinds 6-tier LIFO back stack cleanly", () => {
    vi.useFakeTimers();
    installViewportMock(390, 844);
    const storage = new MemoryStorage();
    render(<App storage={storage} />);

    // Long-press an Atlas doc card -> tap 编辑 -> opens fullscreen single-zone Atlas edit sheet (no tabs!)
    const docCard = document.querySelector<HTMLElement>(
      ".doc-card[data-workspace-id]",
    ) as HTMLElement;
    expect(docCard).not.toBeNull();
    const wsId = docCard.dataset.workspaceId as string;

    act(() => {
      dispatchPointer(docCard, "pointerdown", { pointerId: 40, clientX: 160, clientY: 200 });
      vi.advanceTimersByTime(320);
      dispatchPointer(docCard, "pointerup", { pointerId: 40, clientX: 161, clientY: 200 });
    });

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    const atlasSheet = document.querySelector<HTMLElement>(
      '[data-mobile-atlas-edit-sheet="true"]',
    ) as HTMLElement;
    expect(atlasSheet).not.toBeNull();
    expect(atlasSheet.querySelectorAll('[role="tab"]').length).toBe(0);

    // Edit title & summary and tap 完成 -> updates card immediately
    const editor = within(atlasSheet).getByLabelText("画布标题与简介") as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: "新移动端画布名\n这是新的画布简介" } });
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-mobile-atlas-done="true"]') as HTMLElement,
    );
    expect(document.querySelector('[data-mobile-atlas-edit-sheet="true"]')).toBeNull();
    const updatedCard = document.querySelector<HTMLElement>(
      `.doc-card[data-workspace-id="${wsId}"]`,
    );
    expect(updatedCard?.textContent).toContain("新移动端画布名");
    expect(updatedCard?.textContent).toContain("这是新的画布简介");

    // Settle JSDOM's sentinel cleanup popstate from closing the previous sheet, then reopen via `+ 新画布`
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    expect(document.querySelector('[data-mobile-atlas-edit-sheet="true"]')).not.toBeNull();
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(document.querySelector('[data-mobile-atlas-edit-sheet="true"]')).toBeNull();
  });

  it("desktop >= 768px keeps v0.4 topbar, right sidebar, SelectionFloatingBar, and 2-column SettingsModal unchanged", () => {
    installViewportMock(1440, 900);
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Desktop topbar present, mobile topbar absent
    expect(document.querySelector(".hud--top-left")).not.toBeNull();
    expect(document.querySelector(".hud--crumb")).not.toBeNull();
    expect(document.querySelector('[data-mobile-topbar="true"]')).toBeNull();

    // Clicking a card float-expands on canvas; clicking "在侧栏打开" opens desktop UnifiedRightPanel (NOT .is-mobile-sheet)
    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    fireEvent.click(cardA);
    expect(cardA.getAttribute("data-expanded")).toBe("true");
    fireEvent.click(
      cardA.querySelector<HTMLButtonElement>('[data-open-in-sidebar-btn="A"]') as HTMLButtonElement,
    );
    const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]') as HTMLElement;
    expect(panel).not.toBeNull();
    expect(panel.classList.contains("is-mobile-sheet")).toBe(false);
    expect(panel.querySelector('[data-sheet-grabber="true"]')).toBeNull();

    // Open SettingsModal -> desktop 2-column (NOT .is-mobile-fullscreen)
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-settings-trigger="true"]') ??
        screen.getByRole("button", { name: "关闭右侧栏" }),
    );
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-settings-trigger="true"]') as HTMLElement,
    );
    const settingsModal = document.querySelector<HTMLElement>(
      '[data-settings-modal="true"]',
    ) as HTMLElement;
    expect(settingsModal).not.toBeNull();
    expect(settingsModal.classList.contains("is-mobile-fullscreen")).toBe(false);

    cleanup();

    // SelectionFloatingBar preserves selection on pointerdown
    const onAction = vi.fn();
    render(
      <SelectionFloatingBar
        selection={{
          sourceNodeId: "A",
          quote: "测试片段",
          startOffset: 0,
          endOffset: 4,
          x: 200,
          y: 200,
        }}
        onAction={onAction}
      />,
    );
    const barBtn = screen.getByRole("button", { name: /追问分支/ });
    const pd = dispatchPointer(barBtn, "pointerdown", {
      pointerType: "mouse",
      clientX: 210,
      clientY: 210,
    });
    expect(pd.defaultPrevented).toBe(true);
    fireEvent.click(barBtn);
    expect(onAction).toHaveBeenCalledWith("branch");
  });

  it("enforces red-lines: interactive-widget=resizes-visual intact, ZERO hardcoded colors in styles.css, ZERO dangerouslySetInnerHTML", () => {
    const webRoot = resolve(__dirname, "..");
    const indexHtml = readFileSync(resolve(webRoot, "index.html"), "utf8");
    expect(indexHtml).toContain("interactive-widget=resizes-visual");
    expect(indexHtml).not.toContain("interactive-widget=resizes-content");

    const stylesCss = readFileSync(resolve(webRoot, "src/styles.css"), "utf8");
    expect(stylesCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(stylesCss).not.toMatch(/\brgba?\s*\(/i);
    expect(stylesCss).not.toMatch(/\bhsla?\s*\(/i);

    const sheetGesturesSrc = readFileSync(
      resolve(webRoot, "src/components/mobileSheetGestures.ts"),
      "utf8",
    );
    expect(sheetGesturesSrc).not.toContain("dangerouslySetInnerHTML");
  });

  it("[PR26 R2 P0-1/P0-2/P2-2] portals mobile SearchBar, SyncStatusIndicator popover & panel action sheet to document.body, keeps mobile sync visible when sheet opens, and closes Sync popover on Back", () => {
    installViewportMock(390, 844);
    const storage = new MemoryStorage();
    render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

    // Open mobile bottom sheet -> mobile topbar SyncStatusIndicator MUST remain visible (no .is-reading-open!)
    const cardA = document.querySelector<HTMLElement>('.card[data-node-id="A"]') as HTMLElement;
    act(() => {
      dispatchPointer(cardA, "pointerdown", { pointerId: 101, clientX: 140, clientY: 160 });
      dispatchPointer(cardA, "pointerup", { pointerId: 101, clientX: 140, clientY: 160 });
    });
    const mobileTopbar = document.querySelector<HTMLElement>(
      '[data-mobile-topbar="true"]',
    ) as HTMLElement;
    const syncWrap = mobileTopbar.querySelector<HTMLElement>(".hud--sync.is-mobile-compact");
    expect(syncWrap).not.toBeNull();
    expect(syncWrap?.classList.contains("is-reading-open")).toBe(false);

    // SearchBar mobile fullscreen overlay portals directly under document.body (outside <header>)
    const searchTrigger = mobileTopbar.querySelector<HTMLElement>(
      '[data-mobile-search-trigger="true"]',
    ) as HTMLElement;
    fireEvent.click(searchTrigger);
    const searchOverlay = document.querySelector<HTMLElement>(
      '[data-mobile-search-overlay="true"]',
    ) as HTMLElement;
    expect(searchOverlay).not.toBeNull();
    expect(searchOverlay.parentElement).toBe(document.body);
    expect(mobileTopbar.contains(searchOverlay)).toBe(false);
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-mobile-search-cancel="true"]') as HTMLElement,
    );
    expect(document.querySelector('[data-mobile-search-overlay="true"]')).toBeNull();

    // UnifiedRightPanel ··· action sheet portals directly under document.body (outside <aside>)
    fireEvent.click(screen.getByRole("button", { name: "侧栏更多操作" }));
    const panelActionSheet = document.querySelector<HTMLElement>(
      '[data-mobile-action-sheet="panel-menu"]',
    ) as HTMLElement;
    const sheetAside = document.querySelector<HTMLElement>(
      '[data-mobile-sheet="true"]',
    ) as HTMLElement;
    expect(panelActionSheet).not.toBeNull();
    expect(panelActionSheet.parentElement).toBe(document.body);
    expect(sheetAside.contains(panelActionSheet)).toBe(false);
    fireEvent.click(within(panelActionSheet).getByRole("button", { name: "取消" }));

    cleanup();

    // Portaled SyncStatusIndicator popover renders under document.body, preserves inside-click & outside-click dismissal, and supports closeSignal
    const onPopoverOpenChange = vi.fn();
    const { rerender } = render(
      <div className="hud--mobile-topbar" style={{ pointerEvents: "none" }}>
        <SyncStatusIndicator
          authStatus={AUTHED_STATUS}
          syncSnapshot={{
            state: "idle",
            lastSyncAt: Date.now(),
            pendingOutboxCount: 0,
            backoffAttempt: 0,
            nextRetryAt: null,
            lastError: null,
            cursor: 1,
          }}
          pendingOutboxCount={0}
          mobileCompact={true}
          sessionExpiresAt={null}
          popoverCloseSignal={0}
          onPopoverOpenChange={onPopoverOpenChange}
          onOpenAuthGate={vi.fn()}
          onOpenSyncSettings={vi.fn()}
          onRetrySync={vi.fn(async () => ({ ok: true }))}
        />
      </div>,
    );
    const pillBtn = screen.getByRole("button");
    fireEvent.click(pillBtn);
    const popover = document.querySelector<HTMLElement>(
      '[data-sync-popover="true"]',
    ) as HTMLElement;
    expect(popover).not.toBeNull();
    expect(popover.parentElement).toBe(document.body);
    expect(popover.classList.contains("is-mobile-compact")).toBe(true);
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(true);

    // Clicking inside portaled popover MUST NOT close it
    act(() => {
      dispatchPointer(popover, "pointerdown", { clientX: 250, clientY: 90 });
    });
    expect(document.querySelector('[data-sync-popover="true"]')).not.toBeNull();

    // Clicking outside closes it (pointerdown + trailing click completes the outside gesture)
    act(() => {
      dispatchPointer(document.body, "pointerdown", { clientX: 10, clientY: 500 });
      fireEvent.click(document.body);
    });
    expect(document.querySelector('[data-sync-popover="true"]')).toBeNull();
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);

    // Reopen and close programmatically via popoverCloseSignal (Tier-1 Back nav)
    fireEvent.click(pillBtn);
    expect(document.querySelector('[data-sync-popover="true"]')).not.toBeNull();
    rerender(
      <div className="hud--mobile-topbar" style={{ pointerEvents: "none" }}>
        <SyncStatusIndicator
          authStatus={AUTHED_STATUS}
          syncSnapshot={{
            state: "idle",
            lastSyncAt: Date.now(),
            pendingOutboxCount: 0,
            backoffAttempt: 0,
            nextRetryAt: null,
            lastError: null,
            cursor: 1,
          }}
          pendingOutboxCount={0}
          mobileCompact={true}
          sessionExpiresAt={null}
          popoverCloseSignal={1}
          onPopoverOpenChange={onPopoverOpenChange}
          onOpenAuthGate={vi.fn()}
          onOpenSyncSettings={vi.fn()}
          onRetrySync={vi.fn(async () => ({ ok: true }))}
        />
      </div>,
    );
    expect(document.querySelector('[data-sync-popover="true"]')).toBeNull();
  });

  it("[PR26 R2 P0-3/P0-4/P1-3/P1-9/P1-10/P1-12/P2-1/P2-6] enforces CSS invariants: zero double --kb-inset, opaque mobile auth dialog, full-snap top toast, end-of-file reduced-motion, single-col canvas grid, desktop badge preserved", () => {
    const webRoot = resolve(__dirname, "..");
    const css = readFileSync(resolve(webRoot, "src/styles.css"), "utf8");

    // P0-1: pointer-events: auto on mobile search overlay and sync popover
    expect(css).toMatch(
      /\.search-bar\.search-bar--mobile-overlay,\s*\.search-bar\.search-bar--mobile-overlay\.is-open\s*\{[^}]*pointer-events:\s*auto;/s,
    );
    expect(css).toMatch(/\.sync-popover\s*\{[^}]*pointer-events:\s*auto;/s);

    // P0-2: readingPanelOpen sync-hiding narrowed to >= 768px and <= 1099px, and mobile compact explicitly opacity: 1
    expect(css).toMatch(
      /@media\s*\(min-width:\s*768px\)\s+and\s+\(max-width:\s*1099px\)\s*\{\s*\.hud--sync\.is-reading-open/,
    );
    expect(css).toMatch(/\.hud--sync\.is-mobile-compact[^{]*\{[^}]*opacity:\s*1;/s);

    // P0-3: NO --kb-inset inside SearchBar, SettingsModal pane-body, or AuthGateModal
    const searchOverlayBlock =
      css.match(
        /\.search-bar\.search-bar--mobile-overlay,\s*\.search-bar\.search-bar--mobile-overlay\.is-open\s*\{[^}]*\}/s,
      )?.[0] ?? "";
    expect(searchOverlayBlock).toContain("top: var(--vv-top, 0px)");
    expect(searchOverlayBlock).not.toContain("--kb-inset");

    const settingsPaneBodyBlock =
      css.match(
        /\.settings-modal\.is-mobile-fullscreen \.settings-modal__pane-body\s*\{[^}]*\}/s,
      )?.[0] ?? "";
    expect(settingsPaneBodyBlock).not.toContain("--kb-inset");

    const authGateMobileBlock =
      css.match(/\/\* AuthGateModal:[^\n]*\n\s*(\.auth-gate\s*\{[^}]*\})/)?.[1] ?? "";
    expect(authGateMobileBlock).toContain("top: var(--vv-top, 0px)");
    expect(authGateMobileBlock).not.toContain("--kb-inset");

    // P0-4: Mobile AuthGateModal dialog mode opaque canvas background + hidden backdrop
    expect(css).toMatch(
      /\.auth-gate\.auth-gate--dialog\s*\{\s*background:\s*var\(--surface-canvas\);/,
    );
    expect(css).toMatch(
      /\.auth-gate\.auth-gate--dialog \.auth-gate__backdrop\s*\{\s*display:\s*none;/,
    );

    // P1-3: Full-snap undo toast positioned at top below mobile topbar
    expect(css).toMatch(
      /\.edge-undo-pill\.is-mobile-toast\.is-above-sheet\.is-snap-full\s*\{[^}]*top:\s*calc\(var\(--topbar-h\)\s*\+\s*var\(--sat\)\s*\+\s*8px\);[^}]*bottom:\s*auto;/s,
    );

    // P1-9: @media (prefers-reduced-motion: reduce) at end of stylesheet (after mobile sheet/drawer/HUD rules)
    const lastMobileHudIdx = css.lastIndexOf(".hud--sys {");
    const lastReducedMotionIdx = css.lastIndexOf("@media (prefers-reduced-motion: reduce)");
    expect(lastReducedMotionIdx).toBeGreaterThan(lastMobileHudIdx);
    const tailReducedBlock = css.slice(lastReducedMotionIdx);
    expect(tailReducedBlock).toContain(".hud--dock");
    expect(tailReducedBlock).toContain(".hud--sys");
    expect(tailReducedBlock).toContain(".unified-panel.is-mobile-sheet");
    expect(tailReducedBlock).toContain(".left-sidebar.is-mobile-drawer");

    // P1-10: Left drawer z-index 48 / scrim 47 (above connect 45 & long-press 46)
    expect(css).toMatch(/\.left-sidebar-scrim\s*\{[^}]*z-index:\s*47;/s);
    expect(css).toMatch(/\.left-sidebar\.is-mobile-drawer\s*\{[^}]*z-index:\s*48;/s);

    // P1-12: Canvas settings grid single column on mobile + overflow wrapping
    expect(css).toMatch(
      /\.settings-ws-row__top\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/s,
    );

    // P2-1: Desktop button.unified-panel__context-badge does NOT clobber background/font/color
    const badgeBtnBlock = css.match(/button\.unified-panel__context-badge\s*\{[^}]*\}/s)?.[0] ?? "";
    expect(badgeBtnBlock).not.toContain("background: transparent");
    expect(badgeBtnBlock).not.toContain("font: inherit");
    expect(badgeBtnBlock).not.toContain("color: inherit");

    // P2-6: .mobile-topbar__title is NOT in pointer-events: auto selector
    expect(css).not.toMatch(/\.mobile-topbar__btn,\s*\.mobile-topbar__title,/s);
  });

  it("[PR26 R2 P1-1/P1-2/P2-3] enforces strict touchInlineSelection node matching, body pull-down touchmove preventDefault & table/pre exclusion, locate drops full->half, and ↑/↓ reorder does not focus mobile input", () => {
    installViewportMock(390, 844);

    const rawNodeA = createAiBranchNode({
      id: "ai-a",
      workspaceId: "ws-1",
      title: "卡片 A",
      prompt: "问题 A",
      content: "回答内容 A",
    });
    const nodeA = {
      ...rawNodeA,
      aiMeta: {
        ...rawNodeA.aiMeta,
        providerId: "demo",
        model: "Demo",
        status: "completed" as const,
        keyPoints: ["要点一", "要点二"],
      },
    };
    const baseProps = {
      node: nodeA,
      activeTab: "detail" as const,
      detailEditing: "none" as const,
      canvasEditingThisNode: false,
      anchors: [],
      contextCrossLinkNodes: [],
      availableModels: [],
      activeTableCell: null,
      tableStreaming: false,
      tableAiError: null,
      lossyConversionHint: false,
      hasPreviousAiVersion: false,
      isMobileViewport: true,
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
      onSelectionBarAction: vi.fn(),
    };

    // P1-2: Wrong sourceNodeId MUST NOT display inline selection bar
    const { rerender } = render(
      <UnifiedRightPanel
        {...baseProps}
        touchInlineSelection={{
          sourceNodeId: "other-node",
          quote: "其他卡片的文本",
          startOffset: 0,
          endOffset: 5,
          x: 100,
          y: 100,
        }}
      />,
    );
    expect(document.querySelector('[data-mobile-selection-bar="true"]')).toBeNull();

    // Matching sourceNodeId displays inline selection bar
    rerender(
      <UnifiedRightPanel
        {...baseProps}
        touchInlineSelection={{
          sourceNodeId: nodeA.id,
          quote: "回答内容",
          startOffset: 0,
          endOffset: 4,
          x: 100,
          y: 100,
        }}
      />,
    );
    expect(document.querySelector('[data-mobile-selection-bar="true"]')).not.toBeNull();

    // P1-1: Pulling down on scrollBody at scrollTop === 0 calls preventDefault() on non-passive touchmove
    const scrollBody = document.querySelector<HTMLElement>(
      '[data-panel-scroll-body="true"]',
    ) as HTMLElement;
    scrollBody.scrollTop = 0;
    act(() => {
      dispatchPointer(scrollBody, "pointerdown", {
        pointerId: 55,
        clientX: 160,
        clientY: 240,
        timeStamp: 100,
      });
    });
    const tmEvt = new Event("touchmove", { bubbles: true, cancelable: true });
    Object.defineProperty(tmEvt, "touches", {
      value: [{ clientX: 162, clientY: 280 }],
      configurable: true,
    });
    scrollBody.dispatchEvent(tmEvt);
    expect(tmEvt.defaultPrevented).toBe(true);
    act(() => {
      dispatchPointer(window, "pointerup", {
        pointerId: 55,
        clientX: 162,
        clientY: 280,
        timeStamp: 180,
      });
    });

    // P2-3: Reordering key points via ↑/↓ on mobile MUST NOT focus the row input (no soft keyboard pop-up)
    rerender(<UnifiedRightPanel {...baseProps} activeTab="points" touchInlineSelection={null} />);
    const downBtn = screen.getByRole("button", { name: "下移要点 1" });
    fireEvent.click(downBtn);
    const pointInputs = Array.from(
      document.querySelectorAll<HTMLInputElement>("[data-keypoint-input]"),
    );
    expect(pointInputs.includes(document.activeElement as HTMLInputElement)).toBe(false);

    cleanup();

    // P2-3: handleLocatePanelCard drops full-snap bottom sheet to half-snap in full App
    render(<App initialWorkspaceId="ws-hub-0" storage={new MemoryStorage()} />);
    const cardB = document.querySelector<HTMLElement>('.card[data-node-id="B"]') as HTMLElement;
    act(() => {
      dispatchPointer(cardB, "pointerdown", { pointerId: 60, clientX: 180, clientY: 200 });
      dispatchPointer(cardB, "pointerup", { pointerId: 60, clientX: 181, clientY: 201 });
    });
    const sheet = document.querySelector<HTMLElement>('[data-mobile-sheet="true"]') as HTMLElement;
    const grabber = sheet.querySelector<HTMLElement>('[data-sheet-grabber="true"]') as HTMLElement;
    act(() => {
      dispatchPointer(grabber, "pointerdown", {
        pointerId: 61,
        clientX: 195,
        clientY: 400,
        timeStamp: 1000,
      });
      dispatchPointer(window, "pointermove", {
        pointerId: 61,
        clientX: 195,
        clientY: 220,
        timeStamp: 1040,
      });
      dispatchPointer(window, "pointerup", {
        pointerId: 61,
        clientX: 195,
        clientY: 180,
        timeStamp: 1070,
      });
    });
    expect(sheet.dataset.sheetSnap).toBe("full");

    // Open mobile ··· sheet -> tap 定位原卡片 -> drops snap from full to half
    fireEvent.click(screen.getByRole("button", { name: "侧栏更多操作" }));
    const menuSheet = document.querySelector<HTMLElement>(
      '[data-mobile-action-sheet="panel-menu"]',
    ) as HTMLElement;
    fireEvent.click(within(menuSheet).getByRole("menuitem", { name: "定位原卡片" }));
    expect(sheet.dataset.sheetSnap).toBe("half");
  });

  it("[PR26 R2 P1-4/P1-6/P1-8/P1-11/P2-2] Atlas Back saves non-empty edits & discards empty drafts, ModelDrawer row menu closes before Settings & errors sit above sticky bar, LeftGroupSidebar 节点 tab closes mobile drawer, SearchBar unmount resets open state", () => {
    installViewportMock(390, 844);
    const storage = new MemoryStorage();
    render(<App storage={storage} />);

    // P1-4: Opening `+ 新画布` mobile Atlas edit sheet, typing non-empty title, pressing Back -> SAVES workspace!
    const initialCount = document.querySelectorAll(".doc-card[data-workspace-id]").length;
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    const draftSheet = document.querySelector<HTMLElement>(
      '[data-mobile-atlas-edit-sheet="true"]',
    ) as HTMLElement;
    expect(draftSheet).not.toBeNull();
    const draftEditor = within(draftSheet).getByLabelText("新画布名称") as HTMLTextAreaElement;
    fireEvent.change(draftEditor, { target: { value: "返回键自动保存画布\n简介内容" } });
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(document.querySelector('[data-mobile-atlas-edit-sheet="true"]')).toBeNull();
    expect(document.querySelectorAll(".doc-card[data-workspace-id]").length).toBe(initialCount + 1);

    // Opening `+ 新画布` and pressing Back with EMPTY content -> silently discards (zero new card!)
    fireEvent.click(screen.getByRole("button", { name: "+ 新画布" }));
    expect(document.querySelector('[data-mobile-atlas-edit-sheet="true"]')).not.toBeNull();
    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    });
    expect(document.querySelector('[data-mobile-atlas-edit-sheet="true"]')).toBeNull();
    expect(document.querySelectorAll(".doc-card[data-workspace-id]").length).toBe(initialCount + 1);

    cleanup();

    // P1-6 & P1-11: ModelDrawer mobile row action sheet back-nav integration + error banner above sticky submit bar
    const onRowMenuOpenChange = vi.fn();
    const { rerender: rerenderModel } = render(
      <ModelSettingsContent
        active={true}
        isMobileViewport={true}
        profiles={[
          {
            id: "prof-1",
            name: "DeepSeek",
            adapterKind: "openai_compat",
            baseUrl: "https://api.deepseek.com/v1",
            defaultModel: "deepseek-chat",
            config: { useProxy: true },
            encryptedSecret: null,
            syncScope: "local_only",
            createdAt: Date.now(),
            updatedAt: Date.now(),
            deletedAt: null,
          },
        ]}
        defaultProfileId={null}
        localSecretProfileIds={new Set(["prof-1"])}
        statusNotice={null}
        onSaveProfile={vi.fn(async () => ({ ok: false, error: "API Key 不能为空" }))}
        onDeleteProfile={vi.fn(async () => {})}
        onSetDefaultProfile={vi.fn()}
        onConnectOpenRouter={vi.fn(async () => ({ ok: true }))}
        onMobileRowMenuOpenChange={onRowMenuOpenChange}
        mobileRowMenuCloseSignal={0}
      />,
    );

    // Open row ··· action sheet -> reports open=true and portals to document.body
    fireEvent.click(screen.getByRole("button", { name: "DeepSeek 更多操作" }));
    const rowSheet = document.querySelector<HTMLElement>(
      '[data-mobile-action-sheet="model-row-menu"]',
    ) as HTMLElement;
    expect(rowSheet).not.toBeNull();
    expect(rowSheet.parentElement).toBe(document.body);
    expect(onRowMenuOpenChange).toHaveBeenLastCalledWith(true);

    // Incrementing mobileRowMenuCloseSignal closes ONLY the row action sheet
    rerenderModel(
      <ModelSettingsContent
        active={true}
        isMobileViewport={true}
        profiles={[
          {
            id: "prof-1",
            name: "DeepSeek",
            adapterKind: "openai_compat",
            baseUrl: "https://api.deepseek.com/v1",
            defaultModel: "deepseek-chat",
            config: { useProxy: true },
            encryptedSecret: null,
            syncScope: "local_only",
            createdAt: Date.now(),
            updatedAt: Date.now(),
            deletedAt: null,
          },
        ]}
        defaultProfileId={null}
        localSecretProfileIds={new Set(["prof-1"])}
        statusNotice={null}
        onSaveProfile={vi.fn(async () => ({ ok: false, error: "API Key 不能为空" }))}
        onDeleteProfile={vi.fn(async () => {})}
        onSetDefaultProfile={vi.fn()}
        onConnectOpenRouter={vi.fn(async () => ({ ok: true }))}
        onMobileRowMenuOpenChange={onRowMenuOpenChange}
        mobileRowMenuCloseSignal={1}
      />,
    );
    expect(document.querySelector('[data-mobile-action-sheet="model-row-menu"]')).toBeNull();

    // P1-11: Trigger form validation error -> .drawer__error appears BEFORE .drawer__mobile-submit-bar in DOM order
    fireEvent.change(screen.getByLabelText("配置名称"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    const errEl = document.querySelector<HTMLElement>(".drawer__error") as HTMLElement;
    const saveBarEl = document.querySelector<HTMLElement>(
      '[data-settings-mobile-save-bar="true"]',
    ) as HTMLElement;
    expect(errEl).not.toBeNull();
    expect(saveBarEl).not.toBeNull();
    expect(
      errEl.compareDocumentPosition(saveBarEl) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    cleanup();

    // P1-8: Clicking a node in LeftGroupSidebar "节点" tab closes mobile overlay drawer
    const onCloseDrawer = vi.fn();
    const onFocusNode = vi.fn();
    const testNode = createNoteNode({
      id: "n-flat-1",
      workspaceId: "ws-1",
      title: "平铺节点一",
      content: "内容",
    });
    render(
      <LeftGroupSidebar
        open={true}
        pinned={false}
        mode="workspace"
        workspaces={[]}
        groups={[]}
        nodes={[testNode]}
        activeNodeId={null}
        isMobileViewport={true}
        onClose={onCloseDrawer}
        onTogglePin={vi.fn()}
        onHoverGroup={vi.fn()}
        onFocusGroup={vi.fn()}
        onFocusNode={onFocusNode}
        onToggleNodeRoot={vi.fn()}
        onFocusWorkspace={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "节点" }));
    fireEvent.click(screen.getByRole("button", { name: "平铺节点一" }));
    expect(onFocusNode).toHaveBeenCalledWith("n-flat-1");
    expect(onCloseDrawer).toHaveBeenCalledTimes(1);

    cleanup();

    // P2-2: SearchBar unmount while open calls onOpenChange(false) so back-nav never sticks
    const onSearchOpenChange = vi.fn();
    const { unmount: unmountSearch } = render(
      <SearchBar
        workspaces={[]}
        nodes={[]}
        mode="atlas"
        activeWorkspaceId={null}
        mobileMode={true}
        onSelectHit={vi.fn()}
        onOpenChange={onSearchOpenChange}
      />,
    );
    fireEvent.click(
      document.querySelector<HTMLElement>('[data-mobile-search-trigger="true"]') as HTMLElement,
    );
    expect(onSearchOpenChange).toHaveBeenLastCalledWith(true);
    unmountSearch();
    expect(onSearchOpenChange).toHaveBeenLastCalledWith(false);
  });

  it("[PR26 R3 P0-1/P1-1] enforces mobile SearchBar overlay specificity (width: 100vw, max-width: none, box-shadow: none) and SettingsModal horizontal tab pill sizing", () => {
    const webRoot = resolve(__dirname, "..");
    const css = readFileSync(resolve(webRoot, "src/styles.css"), "utf8");

    // P0-1: .search-bar.search-bar--mobile-overlay.is-open beats desktop .search-bar.is-open (width: 440px)
    expect(css).toMatch(
      /\.search-bar\.search-bar--mobile-overlay,\s*\.search-bar\.search-bar--mobile-overlay\.is-open\s*\{[^}]*width:\s*100vw;/s,
    );
    expect(css).toMatch(
      /html\[data-kb-open="true"\]\s+\.search-bar\.search-bar--mobile-overlay,\s*html\[data-kb-open="true"\]\s+\.search-bar\.search-bar--mobile-overlay\.is-open\s*\{[^}]*padding-bottom:\s*0;/s,
    );
    expect(css).toMatch(
      /\.search-bar\.search-bar--mobile-overlay\s+\.search-bar__field--mobile\s*\{[^}]*box-shadow:\s*none;/s,
    );
    expect(css).toMatch(/\.search-bar__dropdown--mobile\s*\{[^}]*max-width:\s*none;/s);

    // P1-1: Mobile SettingsModal 5 horizontal tab pills override desktop width: 100% / text-align: left
    const mobileTabBlock =
      css.match(
        /\.settings-modal\.is-mobile-fullscreen\s+\.settings-modal__tab\s*\{[^}]*\}/s,
      )?.[0] ?? "";
    expect(mobileTabBlock).toContain("width: auto;");
    expect(mobileTabBlock).toContain("text-align: center;");
  });

  it("[PR26 R3 P1-2] closes portaled UnifiedRightPanel action sheet, SyncStatusIndicator popover, and dock-create menu when inert / authGateVisible becomes true and prevents reopening while inert", async () => {
    installViewportMock(390, 844);

    // 1. UnifiedRightPanel portaled mobile ··· action sheet
    const noteNode = createNoteNode({
      id: "note-inert-1",
      workspaceId: "ws-1",
      title: "测试卡片",
      content: "内容",
    });
    const onMobileMenuOpenChange = vi.fn();
    const panelProps = {
      node: noteNode,
      activeTab: "detail" as const,
      detailEditing: "none" as const,
      canvasEditingThisNode: false,
      anchors: [],
      contextCrossLinkNodes: [],
      availableModels: [],
      activeTableCell: null,
      tableStreaming: false,
      tableAiError: null,
      lossyConversionHint: false,
      hasPreviousAiVersion: false,
      isMobileViewport: true,
      inert: false,
      onMobileMenuOpenChange,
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
    };

    const { rerender: rerenderPanel } = render(<UnifiedRightPanel {...panelProps} />);
    const panelMenuBtn = screen.getByRole("button", { name: "侧栏更多操作" });
    fireEvent.click(panelMenuBtn);
    expect(document.querySelector('[data-mobile-action-sheet="panel-menu"]')).not.toBeNull();
    expect(onMobileMenuOpenChange).toHaveBeenLastCalledWith(true);

    // Transitioning inert -> true immediately closes portaled action sheet
    rerenderPanel(<UnifiedRightPanel {...panelProps} inert={true} />);
    expect(document.querySelector('[data-mobile-action-sheet="panel-menu"]')).toBeNull();
    expect(onMobileMenuOpenChange).toHaveBeenLastCalledWith(false);

    // Cannot be re-opened while inert
    fireEvent.click(panelMenuBtn);
    expect(document.querySelector('[data-mobile-action-sheet="panel-menu"]')).toBeNull();

    // Returning inert -> false keeps it closed (no stale state)
    rerenderPanel(<UnifiedRightPanel {...panelProps} inert={false} />);
    expect(document.querySelector('[data-mobile-action-sheet="panel-menu"]')).toBeNull();

    cleanup();

    // 2. SyncStatusIndicator portaled mobile popover
    const onPopoverOpenChange = vi.fn();
    const syncProps = {
      authStatus: AUTHED_STATUS,
      syncSnapshot: {
        state: "idle" as const,
        lastSyncAt: Date.now(),
        pendingOutboxCount: 0,
        backoffAttempt: 0,
        nextRetryAt: null,
        lastError: null,
        cursor: 1,
      },
      pendingOutboxCount: 0,
      mobileCompact: true,
      inert: false,
      sessionExpiresAt: null,
      onPopoverOpenChange,
      onOpenAuthGate: vi.fn(),
      onOpenSyncSettings: vi.fn(),
      onRetrySync: vi.fn(async () => ({ ok: true })),
    };

    const { rerender: rerenderSync } = render(<SyncStatusIndicator {...syncProps} />);
    const syncPill = screen.getByRole("button");
    fireEvent.click(syncPill);
    expect(document.querySelector('[data-sync-popover="true"]')).not.toBeNull();
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(true);

    // Transitioning inert -> true immediately closes portaled popover
    rerenderSync(<SyncStatusIndicator {...syncProps} inert={true} />);
    expect(document.querySelector('[data-sync-popover="true"]')).toBeNull();
    expect(onPopoverOpenChange).toHaveBeenLastCalledWith(false);

    // Cannot be re-opened while inert
    fireEvent.click(syncPill);
    expect(document.querySelector('[data-sync-popover="true"]')).toBeNull();

    // Returning inert -> false keeps popover closed
    rerenderSync(<SyncStatusIndicator {...syncProps} inert={false} />);
    expect(document.querySelector('[data-sync-popover="true"]')).toBeNull();

    cleanup();

    // 3. SpatialApp dock-create mobile action sheet closes when AuthGateModal opens (authGateVisible = true)
    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/auth/status")) {
        return new Response(
          JSON.stringify({
            initialized: true,
            authenticated: false,
            hasEnvPassword: false,
            hasUsername: true,
            username: "tester",
            vaultSalt: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    });
    vi.stubGlobal("fetch", mockFetch);

    try {
      const storage = new MemoryStorage();
      render(<App initialWorkspaceId="ws-hub-0" storage={storage} />);

      // Wait for auth status probe so mobile topbar shows the compact "登录" pill
      const loginPill = await screen.findByRole("button", { name: "登录" });

      // Open dock-create mobile bottom action sheet
      const dockMoreBtn = document.querySelector<HTMLElement>(
        '[data-dock-create-more="true"]',
      ) as HTMLElement;
      fireEvent.click(dockMoreBtn);
      expect(document.querySelector('[data-mobile-action-sheet="dock-create"]')).not.toBeNull();

      // Open AuthGateModal -> authGateVisible becomes true -> dock-create MUST close automatically
      fireEvent.click(loginPill);
      expect(document.querySelector("[data-auth-gate]")).not.toBeNull();
      expect(document.querySelector('[data-mobile-action-sheet="dock-create"]')).toBeNull();

      // Clicking dock-create toggle while AuthGateModal is open MUST NOT re-open it
      fireEvent.click(dockMoreBtn);
      expect(document.querySelector('[data-mobile-action-sheet="dock-create"]')).toBeNull();

      // Dismissing AuthGateModal keeps dock-create closed
      fireEvent.click(screen.getByRole("button", { name: "关闭登录窗口" }));
      expect(document.querySelector("[data-auth-gate]")).toBeNull();
      expect(document.querySelector('[data-mobile-action-sheet="dock-create"]')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("[PR26 R3 P2-1/P2-2/P2-3] Escape closes mobile action sheet, deleting a key point row on mobile does not focus remaining input, and suppressFloatingSelBar aligns with canvasEditingNodeId", () => {
    installViewportMock(390, 844);

    const rawAiNode = createAiBranchNode({
      id: "ai-p2-1",
      workspaceId: "ws-1",
      title: "要点卡片",
      prompt: "测试问题",
      content: "测试回答",
    });
    const aiNode = {
      ...rawAiNode,
      aiMeta: {
        ...rawAiNode.aiMeta,
        providerId: "demo",
        model: "Demo",
        status: "completed" as const,
        keyPoints: ["第一条要点", "第二条要点", "第三条要点"],
      },
    };

    const onUpdateKeyPoints = vi.fn();
    render(
      <UnifiedRightPanel
        node={aiNode}
        activeTab="points"
        detailEditing="none"
        canvasEditingThisNode={false}
        anchors={[]}
        contextCrossLinkNodes={[]}
        availableModels={[]}
        activeTableCell={null}
        tableStreaming={false}
        tableAiError={null}
        lossyConversionHint={false}
        hasPreviousAiVersion={false}
        isMobileViewport={true}
        onSelectTab={vi.fn()}
        onChangeDetailEditing={vi.fn()}
        onSwitchFromCanvasToPanelEdit={vi.fn()}
        onClose={vi.fn()}
        onLocateCard={vi.fn()}
        onEnterCanvasEdit={vi.fn()}
        onToggleRoot={vi.fn()}
        onConvertKind={vi.fn()}
        onSwitchAiModel={vi.fn()}
        onUpdateNote={vi.fn()}
        onUpdateUserPrompt={vi.fn()}
        onUpdateAiAnswer={vi.fn()}
        onUpdateKeyPoints={onUpdateKeyPoints}
        onExtractKeyPoints={vi.fn()}
        onAskAi={vi.fn()}
        onAbortStream={vi.fn()}
        onRetryAi={vi.fn()}
        onForkWithModel={vi.fn()}
        onRestorePreviousAiVersion={vi.fn()}
        onDeleteAiAnswer={vi.fn()}
        onSubmitFollowUp={vi.fn()}
        onUpdateTable={vi.fn()}
        onGenerateTableWithAi={vi.fn()}
        onAbortTableStream={vi.fn()}
        onUpdateTimelineHeader={vi.fn()}
        onUpdateTimelineRange={vi.fn()}
        onUpdateTimelineLane={vi.fn()}
        onToggleTaskStatus={vi.fn()}
        onAddTimelineTask={vi.fn()}
        onJumpToNode={vi.fn()}
        onHighlightEdge={vi.fn()}
        onDeleteNode={vi.fn()}
      />,
    );

    // P2-1: Open mobile ··· action sheet -> outside pointerdown does not run desktop close, Escape closes it
    fireEvent.click(screen.getByRole("button", { name: "侧栏更多操作" }));
    expect(document.querySelector('[data-mobile-action-sheet="panel-menu"]')).not.toBeNull();
    act(() => {
      dispatchPointer(document.body, "pointerdown", { clientX: 10, clientY: 10 });
    });
    expect(document.querySelector('[data-mobile-action-sheet="panel-menu"]')).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector('[data-mobile-action-sheet="panel-menu"]')).toBeNull();

    // P2-3: Deleting a key point row on mobile MUST NOT focus the previous/next row input (no keyboard pop-up)
    const delBtn = screen.getByRole("button", { name: "删除要点 2" });
    fireEvent.click(delBtn);
    const remainingInputs = Array.from(
      document.querySelectorAll<HTMLInputElement>("[data-keypoint-input]"),
    );
    expect(remainingInputs.length).toBe(2);
    expect(remainingInputs.includes(document.activeElement as HTMLInputElement)).toBe(false);

    // P2-2: SpatialApp suppressFloatingSelBar includes canvasEditingNodeId !== rightPanel.nodeId
    const webRoot = resolve(__dirname, "..");
    const spatialAppSrc = readFileSync(resolve(webRoot, "src/components/SpatialApp.tsx"), "utf8");
    const suppressBlock =
      spatialAppSrc.match(/const suppressFloatingSelBar\s*=[\s\S]*?;/)?.[0] ?? "";
    expect(suppressBlock).toContain("canvasEditingNodeId !== rightPanel.nodeId");
  });
});
