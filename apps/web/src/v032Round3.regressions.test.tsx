import { createAiBranchNode, type ProviderProfile } from "@adhd-brainstorm/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { MemoryStorage } from "./adapters/memoryStorage.js";
import {
  extractTargetHostname,
  type ModelConnectionTestResult,
  sanitizeDisplayUrl,
  testModelConnection,
} from "./adapters/model/testConnection.js";
import { ModelSettingsContent } from "./components/ModelDrawer.js";
import { ReadingPanel } from "./components/ReadingPanel.js";
import { RightInspectorSidebar } from "./components/RightInspectorSidebar.js";

function createOfflineFetch(): typeof fetch {
  return vi.fn(async () => {
    throw new TypeError("offline");
  }) as unknown as typeof fetch;
}

function makeRect(top: number, bottom: number, left = 640, right = 780): DOMRect {
  return {
    top,
    bottom,
    left,
    right,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function mockBrowserSelectionWithMutableRect(
  anchorNode: Node,
  selectedText: string,
  initialRect: DOMRect,
) {
  const fullText = anchorNode.textContent ?? "";
  const idx = fullText.indexOf(selectedText);
  const textNode =
    anchorNode.nodeType === Node.TEXT_NODE
      ? anchorNode
      : (Array.from(anchorNode.childNodes).find(
          (child) => child.textContent?.includes(selectedText) ?? false,
        ) ?? anchorNode);

  let currentRect = initialRect;

  const range = {
    commonAncestorContainer: anchorNode,
    startContainer: textNode,
    endContainer: textNode,
    startOffset: Math.max(0, idx),
    endOffset: Math.max(0, idx) + selectedText.length,
    getBoundingClientRect: () => currentRect,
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
  return {
    selection,
    setRect(nextRect: DOMRect) {
      currentRect = nextRect;
    },
  };
}

describe("ADHD-Brainstorm PR #22 (v0.3.2) Round 3 — Security P1 + 5 P2 Regressions", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.removeProperty("--font-scale");
  });

  // =========================================================================
  // [P1-1] sanitizeDisplayUrl & extractTargetHostname scheme-less / malformed URL credentials
  // =========================================================================
  it("[P1-1] strips credentials from scheme-less, multi-@ malformed, and single-token URLs without leaking secrets or null prefix", () => {
    const cases: ReadonlyArray<{
      readonly rawUrl: string;
      readonly forbidden: readonly string[];
      readonly expectedDisplay: string;
      readonly expectedHost: string;
    }> = [
      {
        rawUrl: "user:secret@host/v1",
        forbidden: ["user", "secret", "null"],
        expectedDisplay: "host/v1",
        expectedHost: "host/v1",
      },
      {
        rawUrl: "user:secret@host/v1?api_key=xyz",
        forbidden: ["user", "secret", "xyz", "null"],
        expectedDisplay: "host/v1?api_key=[REDACTED]",
        expectedHost: "host/v1?api_key=[REDACTED]",
      },
      {
        rawUrl: "123user:secret@host/v1",
        forbidden: ["123user", "secret", "null"],
        expectedDisplay: "host/v1",
        expectedHost: "host/v1",
      },
      {
        rawUrl: "https://user:p@ss@host:badport/v1?api_key=xyz",
        forbidden: ["user", "p@ss", "xyz", "null"],
        expectedDisplay: "https://host:badport/v1?api_key=[REDACTED]",
        expectedHost: "https://host:badport/v1?api_key=[REDACTED]",
      },
      {
        rawUrl: "https://token@api.example.com/v1",
        forbidden: ["token", "null"],
        expectedDisplay: "https://api.example.com/v1",
        expectedHost: "api.example.com",
      },
    ];

    for (const tc of cases) {
      const display = sanitizeDisplayUrl(tc.rawUrl);
      const hostname = extractTargetHostname("openai_compat", tc.rawUrl);

      expect(display).toBe(tc.expectedDisplay);
      expect(hostname).toBe(tc.expectedHost);

      for (const secret of tc.forbidden) {
        expect(display).not.toContain(secret);
        expect(hostname).not.toContain(secret);
      }
    }
  });

  // =========================================================================
  // [P2-1] extractUrlEmbeddedSecrets redacts raw input.baseUrl, username tokens & malformed/scheme-less userinfo echoed in fetch exceptions
  // =========================================================================
  it("[P2-1] redacts embedded URL credentials (single-token username, multi-@ malformed, scheme-less, query key) when fetch echoes raw URL in error messages", async () => {
    const scenarios: ReadonlyArray<{
      readonly baseUrl: string;
      readonly thrownMessage: string;
      readonly forbidden: readonly string[];
    }> = [
      {
        baseUrl: "https://token@api.example.com/v1",
        thrownMessage: "Failed to fetch https://token@api.example.com/v1/chat/completions",
        forbidden: ["token"],
      },
      {
        baseUrl: "https://user:p@ss@host:badport/v1?api_key=xyz",
        thrownMessage: "Invalid URL: https://user:p@ss@host:badport/v1?api_key=xyz",
        forbidden: ["user", "p@ss", "xyz"],
      },
      {
        baseUrl: "user:secret@host/v1",
        thrownMessage: "Failed to parse URL from user:secret@host/v1/chat/completions",
        forbidden: ["user", "secret", "null"],
      },
      {
        baseUrl: "123user:secret@host/v1",
        thrownMessage: "Failed to parse URL from 123user:secret@host/v1/chat/completions",
        forbidden: ["123user", "secret", "null"],
      },
    ];

    for (const sc of scenarios) {
      const echoFetch = vi.fn<typeof fetch>(async () => {
        throw new TypeError(sc.thrownMessage);
      });

      const res = await testModelConnection({
        adapterKind: "openai_compat",
        baseUrl: sc.baseUrl,
        model: "gpt-4o-mini",
        apiKey: "",
        useProxy: false,
        fetchImpl: echoFetch,
      });

      expect(res.status).toBe("failed");
      if (res.status === "failed") {
        for (const secret of sc.forbidden) {
          expect(res.targetUrl).not.toContain(secret);
          expect(res.hostname).not.toContain(secret);
          expect(res.responseSummary).not.toContain(secret);
          expect(res.detailsText).not.toContain(secret);
        }
      }
    }
  });

  // =========================================================================
  // [P2-2] ModelDrawer clears row testing state even when onDeleteProfile rejects
  // =========================================================================
  it("[P2-2] clears row '测试中…' state when onDeleteProfile rejects instead of leaving the row stuck forever", async () => {
    let capturedSignal: AbortSignal | undefined;
    const onTestConnection = vi.fn(
      (input: { signal?: AbortSignal }) =>
        new Promise<ModelConnectionTestResult>(() => {
          capturedSignal = input.signal;
        }),
    );
    const onDeleteProfile = vi.fn(async () => {
      throw new Error("删除失败：云端不可达");
    });

    const profile: ProviderProfile = {
      id: "prof-delete-fail",
      name: "备用模型",
      adapterKind: "openai_compat",
      baseUrl: "https://api.example.com/v1",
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
        defaultProfileId="prof-delete-fail"
        localSecretProfileIds={new Set(["prof-delete-fail"])}
        statusNotice={null}
        cloudProxyAvailable={true}
        masterKeyReady={true}
        onSaveProfile={async () => ({ ok: true })}
        onDeleteProfile={onDeleteProfile}
        onSetDefaultProfile={() => {}}
        onTestConnection={onTestConnection}
        onConnectOpenRouter={async () => ({ ok: true })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "测试" }));
    expect(screen.getByRole("button", { name: "测试中…" })).toBeTruthy();
    expect(screen.getByText(/正在连接 api\.example\.com/)).toBeTruthy();
    expect(capturedSignal?.aborted).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "备用模型 更多操作" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    });

    expect(onDeleteProfile).toHaveBeenCalledWith("prof-delete-fail");
    expect(capturedSignal?.aborted).toBe(true);
    expect(screen.getByText("删除失败：云端不可达")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "测试中…" })).toBeNull();
    expect(screen.queryByText(/正在连接 api\.example\.com/)).toBeNull();
    expect(screen.getByRole("button", { name: "测试" })).toBeTruthy();
  });

  // =========================================================================
  // [P2-3] Disable "在阅读侧栏中打开" for draft AI card & guard handleOpenReadingPanel after exitEditingNode()
  // =========================================================================
  it("[P2-3] disables '在阅读侧栏中打开' in RightInspectorSidebar for draft AI cards and guards handleOpenReadingPanel against auto-deleted transient blank cards", async () => {
    const draftNode = createAiBranchNode({
      id: "ai-draft-1",
      workspaceId: "ws-0",
      x: 0,
      y: 0,
      prompt: "",
      content: "",
      aiMeta: {
        providerId: "p-1",
        model: "gpt-4o-mini",
        status: "draft",
      },
    });
    const completedNode = createAiBranchNode({
      id: "ai-done-1",
      workspaceId: "ws-0",
      x: 0,
      y: 0,
      prompt: "测试提问",
      content: "完整回答正文",
      aiMeta: {
        providerId: "p-1",
        model: "gpt-4o-mini",
        status: "completed",
      },
    });

    const onOpenReading = vi.fn();
    const { rerender, unmount } = render(
      <RightInspectorSidebar
        node={draftNode}
        availableModels={[]}
        tableStreaming={false}
        tableAiError={null}
        activeTableCell={null}
        lossyConversionHint={false}
        onConvertKind={() => {}}
        onToggleRoot={() => {}}
        onSwitchAiModel={() => {}}
        onRetryAi={() => {}}
        onResendAi={() => {}}
        onForkAi={() => {}}
        onOpenReading={onOpenReading}
        onUpdateTable={() => {}}
        onGenerateTableWithAi={() => {}}
        onAbortTableStream={() => {}}
        onUpdateTimelineRange={() => {}}
        onUpdateTimelineLane={() => {}}
        onAddTimelineTask={() => {}}
        onDeleteNode={() => {}}
      />,
    );

    const draftBtn = screen.getByRole("button", { name: "在阅读侧栏中打开" }) as HTMLButtonElement;
    expect(draftBtn.disabled).toBe(true);
    fireEvent.click(draftBtn);
    expect(onOpenReading).not.toHaveBeenCalled();

    rerender(
      <RightInspectorSidebar
        node={completedNode}
        availableModels={[]}
        tableStreaming={false}
        tableAiError={null}
        activeTableCell={null}
        lossyConversionHint={false}
        onConvertKind={() => {}}
        onToggleRoot={() => {}}
        onSwitchAiModel={() => {}}
        onRetryAi={() => {}}
        onResendAi={() => {}}
        onForkAi={() => {}}
        onOpenReading={onOpenReading}
        onUpdateTable={() => {}}
        onGenerateTableWithAi={() => {}}
        onAbortTableStream={() => {}}
        onUpdateTimelineRange={() => {}}
        onUpdateTimelineLane={() => {}}
        onAddTimelineTask={() => {}}
        onDeleteNode={() => {}}
      />,
    );
    const doneBtn = screen.getByRole("button", { name: "在阅读侧栏中打开" }) as HTMLButtonElement;
    expect(doneBtn.disabled).toBe(false);
    fireEvent.click(doneBtn);
    expect(onOpenReading).toHaveBeenCalledWith("ai-done-1");
    unmount();

    // Integration: Create transient blank draft AI card via canvas double-click -> inspector opens with disabled button.
    // Even if onOpenReading is triggered for that transient blank node, exitEditingNode() auto-deletes it and
    // handleOpenReadingPanel MUST NOT open ReadingPanel or corrupt readingNodeIdRef with a deleted node ID.
    const storage = new MemoryStorage();
    render(
      <App storage={storage} initialWorkspaceId="ws-hub-0" fetchImpl={createOfflineFetch()} />,
    );

    await waitFor(() => {
      expect(document.querySelector('[data-node-id="A"]')).toBeTruthy();
      expect(document.querySelector(".stage")?.hasAttribute("inert")).toBe(false);
    });
    const stage = document.querySelector<HTMLElement>(".workspace-layer") as HTMLElement;
    expect(stage).toBeTruthy();

    fireEvent.doubleClick(stage, { clientX: 420, clientY: 320 });

    const inspector = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-right-inspector="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const transientNodeId = inspector.getAttribute("data-inspector-node-id");
    expect(transientNodeId).toBeTruthy();

    // Switch default blank note to ai_branch draft if needed
    const aiKindBtn = inspector.querySelector<HTMLButtonElement>(
      '[data-inspector-kind="ai_branch"]',
    ) as HTMLButtonElement;
    if (aiKindBtn && aiKindBtn.getAttribute("aria-pressed") !== "true") {
      fireEvent.click(aiKindBtn);
    }

    const openReadingBtn = await waitFor(() => {
      const btn = screen.getByRole("button", { name: "在阅读侧栏中打开" }) as HTMLButtonElement;
      expect(btn.disabled).toBe(true);
      return btn;
    });

    // Clicking the disabled button MUST NOT open ReadingPanel or delete the draft card prematurely
    fireEvent.click(openReadingBtn);
    expect(document.querySelector('[data-reading-panel="true"]')).toBeNull();

    // Opening ReadingPanel on an existing card exits editing, auto-deletes the transient blank card,
    // verifies the target still exists, and opens ReadingPanel cleanly on "A"
    const toggleA = document.querySelector<HTMLButtonElement>(
      '[data-reading-toggle="A"]',
    ) as HTMLButtonElement;
    expect(toggleA).toBeTruthy();
    fireEvent.click(toggleA);
    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${transientNodeId}"]`)).toBeNull();
      expect(
        document
          .querySelector<HTMLElement>('[data-reading-panel="true"]')
          ?.getAttribute("data-reading-node-id"),
      ).toBe("A");
    });

    // Double-clicking completed card "A" opens inspector with enabled "在阅读侧栏中打开" button
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    fireEvent.doubleClick(cardA);
    const enabledOpenBtn = await waitFor(() => {
      const btn = screen.getByRole("button", { name: "在阅读侧栏中打开" }) as HTMLButtonElement;
      expect(btn.disabled).toBe(false);
      return btn;
    });
    fireEvent.click(enabledOpenBtn);
    await waitFor(() => {
      expect(
        document
          .querySelector<HTMLElement>('[data-reading-panel="true"]')
          ?.getAttribute("data-reading-node-id"),
      ).toBe("A");
    });
  });

  // =========================================================================
  // [P2-4] ReadingPanel disables bottom follow-up input & send button for draft AI card
  // =========================================================================
  it("[P2-4] disables bottom follow-up input and send button when ReadingPanel displays a draft ai_branch node", () => {
    const onSubmitFollowUp = vi.fn();
    const draftNode = createAiBranchNode({
      id: "ai-draft-rp",
      workspaceId: "ws-0",
      x: 0,
      y: 0,
      prompt: "",
      content: "",
      aiMeta: {
        providerId: "p-1",
        model: "gpt-4o-mini",
        status: "draft",
      },
    });

    render(
      <ReadingPanel
        node={draftNode}
        anchors={[]}
        onClose={() => {}}
        onLocateCard={() => {}}
        onEnterEdit={() => {}}
        onToggleRoot={() => {}}
        onDeleteNode={() => {}}
        onJumpToNode={() => {}}
        onHighlightEdge={() => {}}
        onSubmitFollowUp={onSubmitFollowUp}
      />,
    );

    const input = screen.getByLabelText("追问输入框") as HTMLInputElement;
    const sendBtn = screen.getByRole("button", { name: "发送追问" }) as HTMLButtonElement;

    expect(input.disabled).toBe(true);
    expect(sendBtn.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "不应该能发送" } });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    fireEvent.click(sendBtn);
    expect(onSubmitFollowUp).not.toHaveBeenCalled();
  });

  // =========================================================================
  // [P2-5] evaluateSelection requires range rect to intersect [data-reading-scroll-body] viewport
  // =========================================================================
  it("[P2-5] prevents an out-of-view scrolled ReadingPanel selection from re-popping SelectionFloatingBar when clicking a header button", async () => {
    const storage = new MemoryStorage();
    render(
      <App storage={storage} initialWorkspaceId="ws-hub-0" fetchImpl={createOfflineFetch()} />,
    );

    const openBtn = await waitFor(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-reading-toggle="A"]');
      expect(btn).toBeTruthy();
      return btn as HTMLButtonElement;
    });
    fireEvent.click(openBtn);

    const readingPanel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-reading-panel="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    const scrollBody = readingPanel.querySelector<HTMLElement>(
      '[data-reading-scroll-body="true"]',
    ) as HTMLElement;
    expect(scrollBody).toBeTruthy();

    // Give the scroll container realistic measured viewport bounds (64px below header to 640px)
    vi.spyOn(scrollBody, "getBoundingClientRect").mockReturnValue(makeRect(64, 640, 600, 1120));

    const paragraph = readingPanel.querySelector<HTMLElement>(
      '[data-reading-body="true"] p',
    ) as HTMLElement;
    expect(paragraph).toBeTruthy();

    // 1. Selection visible inside [data-reading-scroll-body] -> SelectionFloatingBar appears
    const selMock = mockBrowserSelectionWithMutableRect(
      paragraph,
      "启动阈值",
      makeRect(240, 262, 640, 760),
    );
    fireEvent.mouseUp(paragraph);
    await waitFor(() => {
      expect(document.querySelector(".selection-bar")).toBeTruthy();
    });

    // 2. Scroll selection ABOVE the scroll viewport (negative top) -> scroll clears bar
    selMock.setRect(makeRect(-48, -26, 640, 760));
    fireEvent.scroll(scrollBody);
    await waitFor(() => {
      expect(document.querySelector(".selection-bar")).toBeNull();
    });

    // Clicking a ReadingPanel header button triggers document mouseup -> MUST NOT re-pop at y=120!
    const locateBtn = screen.getByRole("button", { name: "定位原卡片" });
    fireEvent.mouseUp(locateBtn);
    await new Promise((r) => setTimeout(r, 180));
    expect(document.querySelector(".selection-bar")).toBeNull();

    // 3. Also test selection hidden behind header (positive top=12, bottom=34 < scrollRect.top=64)
    selMock.setRect(makeRect(12, 34, 640, 760));
    fireEvent.mouseUp(locateBtn);
    await new Promise((r) => setTimeout(r, 180));
    expect(document.querySelector(".selection-bar")).toBeNull();

    // 4. Also test selection scrolled BELOW scroll viewport (top=680 > scrollRect.bottom=640)
    selMock.setRect(makeRect(680, 702, 640, 760));
    fireEvent.mouseUp(locateBtn);
    await new Promise((r) => setTimeout(r, 180));
    expect(document.querySelector(".selection-bar")).toBeNull();

    // 5. Scrolling selection back into view restores SelectionFloatingBar on mouseup
    selMock.setRect(makeRect(220, 242, 640, 760));
    fireEvent.mouseUp(paragraph);
    await waitFor(() => {
      expect(document.querySelector(".selection-bar")).toBeTruthy();
    });
  });
});
