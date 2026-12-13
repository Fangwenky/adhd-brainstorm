import {
  createAiBranchNode,
  createNoteNode,
  createTableNode,
  createTimelineTaskItem,
  createTimelineTaskNode,
} from "@adhd-brainstorm/shared";
import { describe, expect, it } from "vitest";
import type { RectBox } from "./edgeRouting.js";
import {
  classifyPointerHit,
  findWordBoundsAtOffset,
  getDragThresholdPx,
  hasExceededDragThreshold,
  isDoubleClickMatch,
  isNodeBlankForCleanup,
  WorkspaceInteractionController,
} from "./interactionStateMachine.js";

describe("interactionStateMachine: 7-tier hit priority, 4-way anti-conflict & word segmentation", () => {
  const cardA: RectBox = { id: "A", x: 100, y: 100, w: 300, h: 200, r: 12 };

  it("enforces strict 7-tier hit priority: Overlay > × > Edge Hotspot > Controls > Editing Content > Non-Editing Drag > Blank Canvas", () => {
    // 1. Overlay always beats ×, edge hotspot, controls, and card body
    expect(
      classifyPointerHit({
        px: 96,
        py: 200,
        buttons: 0,
        isOverlayTarget: true,
        isEdgeDisconnectTarget: true,
        isNonDraggableControlTarget: true,
        hitCardId: "A",
        editingNodeId: null,
        cardRects: [cardA],
      }).layer,
    ).toBe("overlay");

    // 2. Edge × beats edge hotspot & card body
    expect(
      classifyPointerHit({
        px: 96,
        py: 200,
        buttons: 0,
        isOverlayTarget: false,
        isEdgeDisconnectTarget: true,
        isNonDraggableControlTarget: true,
        hitCardId: "A",
        editingNodeId: null,
        cardRects: [cardA],
      }).layer,
    ).toBe("edge_disconnect");

    // 3. Edge hotspot (outer 8px / inner 4px) beats controls & card body
    const hotHit = classifyPointerHit({
      px: 103, // 3px inside left border
      py: 200,
      buttons: 0,
      isOverlayTarget: false,
      isEdgeDisconnectTarget: false,
      isNonDraggableControlTarget: true,
      hitCardId: "A",
      editingNodeId: null,
      cardRects: [cardA],
    });
    expect(hotHit.layer).toBe("edge_hotspot");
    expect(hotHit.cardId).toBe("A");

    // 4. Editing card shrinks inner edge hotspot to 0px while keeping outer 8px active!
    const innerWhileEditing = classifyPointerHit({
      px: 103, // 3px inside left border while editing A -> NOT edge_hotspot!
      py: 200,
      buttons: 0,
      isOverlayTarget: false,
      isEdgeDisconnectTarget: false,
      isNonDraggableControlTarget: false,
      hitCardId: "A",
      editingNodeId: "A",
      cardRects: [cardA],
    });
    expect(innerWhileEditing.layer).toBe("editing_content");

    const outerWhileEditing = classifyPointerHit({
      px: 95, // 5px outside left border while editing A -> STILL edge_hotspot!
      py: 200,
      buttons: 0,
      isOverlayTarget: false,
      isEdgeDisconnectTarget: false,
      isNonDraggableControlTarget: false,
      hitCardId: "A",
      editingNodeId: "A",
      cardRects: [cardA],
    });
    expect(outerWhileEditing.layer).toBe("edge_hotspot");

    // 5. Non-draggable controls beat editing content & card body
    expect(
      classifyPointerHit({
        px: 200,
        py: 200,
        buttons: 0,
        isOverlayTarget: false,
        isEdgeDisconnectTarget: false,
        isNonDraggableControlTarget: true,
        hitCardId: "A",
        editingNodeId: null,
        cardRects: [cardA],
      }).layer,
    ).toBe("control");

    // 6. Non-editing card body (including text area) -> card_body (whole-card drag)
    expect(
      classifyPointerHit({
        px: 200,
        py: 200,
        buttons: 0,
        isOverlayTarget: false,
        isEdgeDisconnectTarget: false,
        isNonDraggableControlTarget: false,
        hitCardId: "A",
        editingNodeId: null,
        cardRects: [cardA],
      }).layer,
    ).toBe("card_body");

    // 6b. Editing card's top drag handle still routes to card_body for dragging
    expect(
      classifyPointerHit({
        px: 200,
        py: 112,
        buttons: 0,
        isOverlayTarget: false,
        isEdgeDisconnectTarget: false,
        isNonDraggableControlTarget: false,
        isDragHandleTarget: true,
        hitCardId: "A",
        editingNodeId: "A",
        cardRects: [cardA],
      }).layer,
    ).toBe("card_body");

    // 7. Blank canvas
    expect(
      classifyPointerHit({
        px: 600,
        py: 600,
        buttons: 0,
        isOverlayTarget: false,
        isEdgeDisconnectTarget: false,
        isNonDraggableControlTarget: false,
        hitCardId: null,
        editingNodeId: null,
        cardRects: [cardA],
      }).layer,
    ).toBe("blank_canvas");
  });

  it("governs mouse (4px) & touch (8px) drag thresholds, 300ms/6px double-click, and Escape layering", () => {
    expect(getDragThresholdPx("mouse")).toBe(4);
    expect(getDragThresholdPx("touch")).toBe(8);
    expect(hasExceededDragThreshold(0, 0, 3, 2, "mouse")).toBe(false);
    expect(hasExceededDragThreshold(0, 0, 5, 0, "mouse")).toBe(true);
    expect(hasExceededDragThreshold(0, 0, 6, 0, "touch")).toBe(false);
    expect(hasExceededDragThreshold(0, 0, 9, 0, "touch")).toBe(true);

    expect(
      isDoubleClickMatch(
        { cardId: "A", clientX: 100, clientY: 100, timeMs: 1000 },
        { cardId: "A", clientX: 104, clientY: 103, timeMs: 1250 },
      ),
    ).toBe(true);
    expect(
      isDoubleClickMatch(
        { cardId: "A", clientX: 100, clientY: 100, timeMs: 1000 },
        { cardId: "A", clientX: 100, clientY: 100, timeMs: 1350 },
      ),
    ).toBe(false);

    const ctrl = new WorkspaceInteractionController();
    // Single click -> selected; second click within 300ms & 6px -> editing
    ctrl.pointerDown({ layer: "card_body", cardId: "A" }, 200, 200, 1000);
    expect(ctrl.pointerUp(200, 200, 1040)).toEqual({ action: "select_card", cardId: "A" });
    ctrl.pointerDown({ layer: "card_body", cardId: "A" }, 202, 201, 1180);
    expect(ctrl.pointerUp(202, 201, 1210)).toEqual({ action: "enter_edit", cardId: "A" });
    expect(ctrl.getSnapshot().editingNodeId).toBe("A");

    // First Escape exits editing mode (NEVER exits workspace!), second Escape exits workspace
    expect(ctrl.handleEscape()).toBe("exit_edit");
    expect(ctrl.getSnapshot().editingNodeId).toBeNull();
    expect(ctrl.handleEscape()).toBe("exit_workspace");

    // Drag > 4px commits drag & cancels cleanly on pointerCancel
    ctrl.pointerDown({ layer: "card_body", cardId: "A" }, 200, 200, 2000, "mouse");
    expect(ctrl.pointerMove(203, 200)).toEqual({ startedDrag: false, draggingCardId: null });
    expect(ctrl.pointerMove(210, 200)).toEqual({ startedDrag: true, draggingCardId: "A" });
    expect(ctrl.pointerCancel()).toEqual({ cancelledDragCardId: "A" });

    // Double-click blank canvas spawns blank card
    ctrl.pointerDown({ layer: "blank_canvas", cardId: null }, 600, 500, 3000);
    expect(ctrl.pointerUp(600, 500, 3020)).toEqual({ action: "none" });
    ctrl.pointerDown({ layer: "blank_canvas", cardId: null }, 602, 501, 3180);
    expect(ctrl.pointerUp(602, 501, 3200)).toEqual({ action: "spawn_blank", x: 602, y: 501 });
  });

  it("segments CJK & Latin words via Intl.Segmenter AND falls back cleanly when Intl.Segmenter is unavailable", () => {
    const zhText = "新奇刺激会触发多巴胺奖赏预测误差，帮助注意力聚焦。";
    const idx = zhText.indexOf("注意力");
    const segResult = findWordBoundsAtOffset(zhText, idx + 1, "zh", false);
    expect(segResult).not.toBeNull();
    expect(segResult?.word).toBe("注意力");
    expect(zhText.slice(segResult?.start ?? 0, segResult?.end ?? 0)).toBe("注意力");

    const enText = "Dopamine prediction-error drives attention.";
    const enIdx = enText.indexOf("prediction");
    const enSeg = findWordBoundsAtOffset(enText, enIdx + 3, "en", false);
    expect(enSeg?.word).toBe("prediction");

    // Deterministic fallback when Intl.Segmenter is unavailable
    const fallbackEn = findWordBoundsAtOffset("Dopamine drives attention cleanly", 18, "en", true);
    expect(fallbackEn?.word).toBe("attention");

    const fallbackZh = findWordBoundsAtOffset("多巴胺，注意力聚焦。", 5, "zh", true);
    expect(fallbackZh?.word).toBe("注意力聚焦");
  });

  it("detects untouched blank cards across all 4 card types for zero-junk auto-cleanup", () => {
    const blankDraft = createAiBranchNode({
      id: "d1",
      workspaceId: "ws",
      prompt: "",
      content: "",
      aiMeta: { status: "draft" },
    });
    expect(isNodeBlankForCleanup(blankDraft)).toBe(true);
    expect(isNodeBlankForCleanup({ ...blankDraft, prompt: "已输入" })).toBe(false);

    const blankNote = createNoteNode({ id: "n1", workspaceId: "ws", title: "", content: "" });
    expect(isNodeBlankForCleanup(blankNote)).toBe(true);
    expect(isNodeBlankForCleanup({ ...blankNote, content: "正文" })).toBe(false);

    const blankTable = createTableNode({
      id: "t1",
      workspaceId: "ws",
      title: "",
      table: {
        columns: [
          { id: "col-1", label: "列 1" },
          { id: "col-2", label: "列 2" },
        ],
        rows: [{ id: "row-1", cells: { "col-1": "", "col-2": "" } }],
      },
    });
    expect(isNodeBlankForCleanup(blankTable)).toBe(true);
    expect(
      isNodeBlankForCleanup({
        ...blankTable,
        table: {
          ...blankTable.table,
          rows: [{ id: "row-1", cells: { "col-1": "数据", "col-2": "" } }],
        },
      }),
    ).toBe(false);

    const blankTl = createTimelineTaskNode({
      id: "tl1",
      workspaceId: "ws",
      title: "",
      timeline: { lane: "", items: [] },
    });
    expect(isNodeBlankForCleanup(blankTl)).toBe(true);
    expect(
      isNodeBlankForCleanup({
        ...blankTl,
        timeline: {
          ...blankTl.timeline,
          items: [createTimelineTaskItem({ id: "k1", title: "任务 1" })],
        },
      }),
    ).toBe(false);
  });
});
