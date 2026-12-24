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
import { UnifiedRightPanel } from "./components/UnifiedRightPanel.js";
import { openCardInSidebar } from "./test/panelHelpers.js";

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
  // [P2-3] UnifiedRightPanel guards against auto-deleted transient blank cards on card switch
  // =========================================================================
  it("[P2-3] auto-deletes transient blank cards cleanly and switches UnifiedRightPanel to clicked card without corrupting state", async () => {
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

    const transientCard = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('.card[data-editing="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    const transientNodeId = transientCard.getAttribute("data-node-id");
    expect(transientNodeId).toBeTruthy();

    // Opening existing card A exits editing, auto-deletes the transient blank card, and opens UnifiedRightPanel cleanly on A
    const cardA = document.querySelector<HTMLElement>('[data-node-id="A"]') as HTMLElement;
    openCardInSidebar(cardA);
    await waitFor(() => {
      expect(document.querySelector(`[data-node-id="${transientNodeId}"]`)).toBeNull();
      expect(
        document
          .querySelector<HTMLElement>('[data-unified-panel="true"]')
          ?.getAttribute("data-panel-node-id"),
      ).toBe("A");
    });
  });

  // =========================================================================
  // [P2-4] UnifiedRightPanel disables follow-up send while streaming (while keeping draft editable)
  // =========================================================================
  it("[P2-4] disables follow-up send button while streaming in UnifiedRightPanel", () => {
    const onSubmitFollowUp = vi.fn();
    const streamingNode = createAiBranchNode({
      id: "ai-streaming-rp",
      workspaceId: "ws-0",
      x: 0,
      y: 0,
      prompt: "正在生成的问题",
      content: "生成中…",
      aiMeta: {
        providerId: "p-1",
        model: "gpt-4o-mini",
        status: "streaming",
      },
    });

    render(
      <UnifiedRightPanel
        node={streamingNode}
        activeTab="detail"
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
        onSelectTab={() => {}}
        onChangeDetailEditing={() => {}}
        onSwitchFromCanvasToPanelEdit={() => {}}
        onClose={() => {}}
        onLocateCard={() => {}}
        onEnterCanvasEdit={() => {}}
        onToggleRoot={() => {}}
        onConvertKind={() => {}}
        onSwitchAiModel={() => {}}
        onUpdateNote={() => {}}
        onUpdateUserPrompt={() => {}}
        onUpdateAiAnswer={() => {}}
        onUpdateKeyPoints={() => {}}
        onExtractKeyPoints={() => {}}
        onAskAi={() => {}}
        onAbortStream={() => {}}
        onRetryAi={() => {}}
        onForkWithModel={() => {}}
        onRestorePreviousAiVersion={() => {}}
        onDeleteAiAnswer={() => {}}
        onSubmitFollowUp={onSubmitFollowUp}
        onUpdateTable={() => {}}
        onGenerateTableWithAi={() => {}}
        onAbortTableStream={() => {}}
        onUpdateTimelineHeader={() => {}}
        onUpdateTimelineRange={() => {}}
        onUpdateTimelineLane={() => {}}
        onToggleTaskStatus={() => {}}
        onAddTimelineTask={() => {}}
        onJumpToNode={() => {}}
        onHighlightEdge={() => {}}
        onDeleteNode={() => {}}
      />,
    );

    const input = screen.getByLabelText("追问输入框") as HTMLTextAreaElement;
    const sendBtn = document.querySelector<HTMLButtonElement>(
      '[data-followup-send-btn="true"]',
    ) as HTMLButtonElement;

    expect(sendBtn.disabled).toBe(true);
    expect(sendBtn.textContent).toContain("生成中");

    fireEvent.change(input, { target: { value: "草稿内容可以输入但不能发送" } });
    expect(input.value).toBe("草稿内容可以输入但不能发送");
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    fireEvent.click(sendBtn);
    expect(onSubmitFollowUp).not.toHaveBeenCalled();
  });

  // =========================================================================
  // [P2-5] evaluateSelection requires range rect to intersect [data-reading-scroll-body] viewport
  // =========================================================================
  it("[P2-5] prevents an out-of-view scrolled UnifiedRightPanel selection from re-popping SelectionFloatingBar when clicking a header button", async () => {
    const storage = new MemoryStorage();
    render(
      <App storage={storage} initialWorkspaceId="ws-hub-0" fetchImpl={createOfflineFetch()} />,
    );

    const cardA = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-node-id="A"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    openCardInSidebar(cardA);

    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });

    const scrollBody = panel.querySelector<HTMLElement>(
      '[data-reading-scroll-body="true"]',
    ) as HTMLElement;
    expect(scrollBody).toBeTruthy();

    // Give the scroll container realistic measured viewport bounds (64px below header to 640px)
    vi.spyOn(scrollBody, "getBoundingClientRect").mockReturnValue(makeRect(64, 640, 600, 1120));

    const paragraph = panel.querySelector<HTMLElement>(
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
