import type { CanvasNode } from "@adhd-brainstorm/shared";
import { EDGE_CONNECT_METRICS, findEdgeHotspot } from "./edgeConnect.js";
import type { BorderContact, RectBox } from "./edgeRouting.js";

/**
 * Frozen v0.2-M3 child workspace 4-way anti-conflict interaction constants
 * (Designer spec §3.1, §3.2, §3.3, §9).
 */
export const INTERACTION_METRICS = {
  dragThresholdMousePx: 4,
  dragThresholdTouchPx: 8,
  doubleClickMaxMs: 300,
  doubleClickMaxDistPx: 6,
  blankDoubleClickMaxDistPx: 8,
  edgeBandOutPx: EDGE_CONNECT_METRICS.bandOutPx,
  edgeBandInPx: EDGE_CONNECT_METRICS.bandInPx,
  edgeBandInEditingPx: 0,
  blankSpawnOffsetX: 24,
  blankSpawnOffsetY: 20,
} as const;

export type PointerHitLayer =
  | "overlay"
  | "edge_disconnect"
  | "edge_hotspot"
  | "control"
  | "editing_content"
  | "card_body"
  | "blank_canvas";

export type CardInteractionPhase =
  | "idle"
  | "pressed"
  | "dragging"
  | "selected"
  | "editing"
  | "linking"
  | "panning";

export interface PointerHitInput {
  readonly px: number;
  readonly py: number;
  /** Pointer button bitmask (`0` when hovering without held buttons). */
  readonly buttons: number;
  readonly isOverlayTarget: boolean;
  readonly isEdgeDisconnectTarget: boolean;
  readonly isNonDraggableControlTarget: boolean;
  readonly isDragHandleTarget?: boolean;
  readonly hitCardId: string | null;
  readonly editingNodeId: string | null;
  readonly cardRects: readonly RectBox[];
  readonly hotspotSuppressed?: boolean;
  readonly farMode?: boolean;
}

export interface PointerHitResult {
  readonly layer: PointerHitLayer;
  readonly cardId: string | null;
  readonly edgeContact?: BorderContact;
}

/**
 * Strict 7-tier hit-priority classifier (Designer spec §3.1):
 * 1. Menu / Dialog / Search Dropdown / Selection Bar / HUD (`overlay`)
 * 2. Edge midpoint `×` disconnect button (`edge_disconnect`)
 * 3. Card edge magnetic hotspot (`outer 8px / inner 4px`; inner shrinks to `0px` when `card === editingNodeId`)
 * 4. Non-draggable interactive controls (buttons, links, inputs while editing, checkboxes, anchors, table `+`, `[data-no-drag]`)
 * 5. Editing card content (`editing_content`: native text selection, input editing, quote branching)
 * 6. Non-editing card body (`card_body`: whole-card drag including body text, click select, double-click edit)
 * 7. Blank canvas (`blank_canvas`: pan or double-click spawn)
 */
export function classifyPointerHit(input: PointerHitInput): PointerHitResult {
  if (input.isOverlayTarget) {
    return { layer: "overlay", cardId: null };
  }

  if (input.isEdgeDisconnectTarget) {
    return { layer: "edge_disconnect", cardId: null };
  }

  const editingIds = new Set<string>();
  if (input.editingNodeId !== null) {
    editingIds.add(input.editingNodeId);
  }

  // Evaluate edge hotspot using `buttons: 0` because classification runs on pointerdown/hover intent.
  const hotspot = findEdgeHotspot(input.cardRects, input.px, input.py, {
    buttons: 0,
    editingCardIds: editingIds,
    suppressed: input.hotspotSuppressed,
    farMode: input.farMode,
  });
  if (hotspot) {
    return {
      layer: "edge_hotspot",
      cardId: hotspot.cardId,
      edgeContact: hotspot.contact,
    };
  }

  if (input.isNonDraggableControlTarget) {
    return { layer: "control", cardId: input.hitCardId };
  }

  if (input.hitCardId !== null) {
    if (input.editingNodeId === input.hitCardId && !input.isDragHandleTarget) {
      return { layer: "editing_content", cardId: input.hitCardId };
    }
    return { layer: "card_body", cardId: input.hitCardId };
  }

  return { layer: "blank_canvas", cardId: null };
}

/**
 * Selector for elements that NEVER initiate whole-card drag regardless of editing mode.
 * Note: Read-only `<input>` / `<textarea>` on a NON-editing NoteCard or TableCard are intentionally
 * handled via `isNonDraggableControlTarget(target, cardEditing)` so pressing and dragging over
 * non-editing body text drags the card cleanly with zero text selection!
 */
export const ALWAYS_NON_DRAGGABLE_SELECTOR = [
  "button",
  "a",
  "select",
  "[data-no-drag]",
  ".card__anchor",
  ".timeline__checkbox",
  ".table-card__add-btn",
  ".card__expand-toggle",
].join(", ");

/**
 * Determines whether a DOM event target is a non-draggable interactive control.
 * - Always returns true for buttons, links, selects, checkboxes, anchors, table `+`, `[data-no-drag]`.
 * - Returns true for `<input>`, `<textarea>`, `[contenteditable="true"]` ONLY when the card is
 *   currently in editing mode OR the element is NOT marked `readOnly` (e.g. active composer/draft input).
 */
export function isNonDraggableControlTarget(target: Element | null, cardEditing: boolean): boolean {
  if (!target) {
    return false;
  }
  if (target.closest(ALWAYS_NON_DRAGGABLE_SELECTOR)) {
    return true;
  }
  const editableEl = target.closest<HTMLElement>("input, textarea, [contenteditable='true']");
  if (!editableEl) {
    return false;
  }
  if (cardEditing) {
    return true;
  }
  // Draft AI prompt textarea or open follow-up composer is always editable even before explicit dblclick.
  if (editableEl instanceof HTMLInputElement || editableEl instanceof HTMLTextAreaElement) {
    return !editableEl.readOnly;
  }
  return editableEl.isContentEditable;
}

export function getDragThresholdPx(pointerType?: string): number {
  return pointerType === "touch"
    ? INTERACTION_METRICS.dragThresholdTouchPx
    : INTERACTION_METRICS.dragThresholdMousePx;
}

export function hasExceededDragThreshold(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  pointerType?: string,
): boolean {
  return Math.hypot(currentX - startX, currentY - startY) > getDragThresholdPx(pointerType);
}

export interface ClickStamp {
  readonly cardId: string | null;
  readonly clientX: number;
  readonly clientY: number;
  readonly timeMs: number;
}

export function isDoubleClickMatch(
  previous: ClickStamp | null,
  current: ClickStamp,
  maxDistPx: number = INTERACTION_METRICS.doubleClickMaxDistPx,
): boolean {
  if (!previous) {
    return false;
  }
  if (previous.cardId !== current.cardId) {
    return false;
  }
  const dt = current.timeMs - previous.timeMs;
  if (dt < 0 || dt > INTERACTION_METRICS.doubleClickMaxMs) {
    return false;
  }
  return (
    Math.hypot(current.clientX - previous.clientX, current.clientY - previous.clientY) <= maxDistPx
  );
}

export interface WordBounds {
  readonly start: number;
  readonly end: number;
  readonly word: string;
}

const WORD_SEPARATOR_RE = /[\s,.;:!?'"()[\]{}<>/\\|@#$%^&*+=~`，。；：！？、“”‘’（）【】《》—…·-]/;

interface IntlSegmentData {
  readonly segment: string;
  readonly index: number;
  readonly isWordLike?: boolean;
}

interface IntlSegmenterLike {
  segment(input: string): Iterable<IntlSegmentData>;
}

type IntlWithSegmenter = typeof Intl & {
  Segmenter?: new (
    locales?: string | string[],
    options?: { granularity?: "grapheme" | "word" | "sentence" },
  ) => IntlSegmenterLike;
};

/**
 * Finds full word boundaries around `offset` in `text`:
 * - Uses `Intl.Segmenter(locale, { granularity: "word" })` when available in the runtime
 *   (accurately segments CJK words such as `"多巴胺"`, `"注意力"`, and Latin words!).
 * - Falls back gracefully to whitespace/punctuation boundary scanning when `Intl.Segmenter`
 *   is unavailable (or when `forceFallback` is true for tests).
 */
export function findWordBoundsAtOffset(
  text: string,
  offset: number,
  locale = "zh",
  forceFallback = false,
): WordBounds | null {
  if (text.length === 0) {
    return null;
  }
  const safeOffset = Math.max(0, Math.min(text.length - 1, Math.floor(offset)));

  const SegmenterCtor = !forceFallback ? (Intl as IntlWithSegmenter).Segmenter : undefined;

  if (typeof SegmenterCtor === "function") {
    try {
      const segmenter = new SegmenterCtor(locale, { granularity: "word" });
      let containing: WordBounds | null = null;
      let nearestWord: WordBounds | null = null;
      let nearestDist = Infinity;

      for (const part of segmenter.segment(text)) {
        const start = part.index;
        const end = start + part.segment.length;
        const wordLike = part.isWordLike ?? !WORD_SEPARATOR_RE.test(part.segment);
        if (!wordLike || part.segment.trim().length === 0) {
          continue;
        }
        if (safeOffset >= start && safeOffset < end) {
          containing = { start, end, word: part.segment };
          break;
        }
        const dist = safeOffset < start ? start - safeOffset : safeOffset - (end - 1);
        if (dist < nearestDist) {
          nearestDist = dist;
          nearestWord = { start, end, word: part.segment };
        }
      }

      if (containing) {
        return containing;
      }
      if (nearestWord && nearestDist <= 2) {
        return nearestWord;
      }
    } catch {
      // Fall through to deterministic fallback scanner.
    }
  }

  // Deterministic whitespace/punctuation word-boundary fallback
  let pivot = safeOffset;
  if (WORD_SEPARATOR_RE.test(text[pivot] ?? "")) {
    // Nudge 1 char left or right if user clicked right on punctuation/space
    if (pivot > 0 && !WORD_SEPARATOR_RE.test(text[pivot - 1] ?? "")) {
      pivot -= 1;
    } else if (pivot + 1 < text.length && !WORD_SEPARATOR_RE.test(text[pivot + 1] ?? "")) {
      pivot += 1;
    } else {
      return null;
    }
  }

  let start = pivot;
  while (start > 0 && !WORD_SEPARATOR_RE.test(text[start - 1] ?? "")) {
    start -= 1;
  }
  let end = pivot + 1;
  while (end < text.length && !WORD_SEPARATOR_RE.test(text[end] ?? "")) {
    end += 1;
  }

  const word = text.slice(start, end).trim();
  if (word.length === 0) {
    return null;
  }
  return { start, end, word };
}

/**
 * Returns true if a newly spawned blank card received zero content and should be
 * auto-cleaned cleanly upon exiting editing mode (never leaving junk empty cards in storage or D1!).
 */
export function isNodeBlankForCleanup(node: CanvasNode): boolean {
  if (node.kind === "ai_branch") {
    return (
      node.aiMeta.status === "draft" &&
      node.prompt.trim().length === 0 &&
      node.content.trim().length === 0
    );
  }
  if (node.kind === "note") {
    return node.title.trim().length === 0 && node.content.trim().length === 0;
  }
  if (node.kind === "table") {
    if (node.title.trim().length > 0 || (node.table.caption ?? "").trim().length > 0) {
      return false;
    }
    const defaultHeaders = node.table.columns.every(
      (col, idx) => col.label.trim() === "" || col.label.trim() === `列 ${idx + 1}`,
    );
    const allCellsEmpty = node.table.rows.every((row) =>
      node.table.columns.every((col) => {
        const val = Object.hasOwn(row.cells, col.id) ? (row.cells[col.id] ?? "") : "";
        return val.trim().length === 0;
      }),
    );
    return defaultHeaders && allCellsEmpty;
  }
  return (
    node.title.trim().length === 0 &&
    node.content.trim().length === 0 &&
    (node.timeline.description ?? "").trim().length === 0 &&
    node.timeline.items.length === 0
  );
}

export interface WorkspaceInteractionSnapshot {
  readonly phase: CardInteractionPhase;
  readonly selectedNodeId: string | null;
  readonly editingNodeId: string | null;
  readonly activeCardId: string | null;
}

/**
 * Stateful, pure, framework-free 4-way anti-conflict interaction controller for child workspaces.
 * Models BrowseMode vs EditMode isolation, drag threshold gating, double-click promotion,
 * Escape layering, and blank-canvas double-click detection.
 */
export class WorkspaceInteractionController {
  private phase: CardInteractionPhase = "idle";
  private selectedNodeId: string | null = null;
  private editingNodeId: string | null = null;
  private activeCardId: string | null = null;
  private pressStart: {
    readonly x: number;
    readonly y: number;
    readonly pointerType?: string;
    readonly cardId: string | null;
    readonly timeMs: number;
  } | null = null;
  private lastCardClick: ClickStamp | null = null;
  private lastBlankClick: ClickStamp | null = null;

  getSnapshot(): WorkspaceInteractionSnapshot {
    return {
      phase: this.phase,
      selectedNodeId: this.selectedNodeId,
      editingNodeId: this.editingNodeId,
      activeCardId: this.activeCardId,
    };
  }

  enterEdit(nodeId: string): void {
    this.editingNodeId = nodeId;
    this.selectedNodeId = nodeId;
    this.activeCardId = nodeId;
    this.phase = "editing";
    this.pressStart = null;
  }

  exitEdit(): string | null {
    const prev = this.editingNodeId;
    if (prev === null) {
      return null;
    }
    this.editingNodeId = null;
    this.phase = this.selectedNodeId ? "selected" : "idle";
    return prev;
  }

  pointerDown(
    hit: PointerHitResult,
    x: number,
    y: number,
    timeMs: number,
    pointerType?: string,
  ):
    | { readonly action: "ignore" }
    | { readonly action: "disconnect_edge" }
    | { readonly action: "start_link"; readonly cardId: string }
    | { readonly action: "editing_native"; readonly cardId: string }
    | { readonly action: "press_card"; readonly cardId: string }
    | { readonly action: "press_blank"; readonly exitedEditNodeId: string | null } {
    if (hit.layer === "overlay" || hit.layer === "control") {
      return { action: "ignore" };
    }
    if (hit.layer === "edge_disconnect") {
      return { action: "disconnect_edge" };
    }
    if (hit.layer === "edge_hotspot" && hit.cardId !== null) {
      this.phase = "linking";
      this.activeCardId = hit.cardId;
      this.pressStart = null;
      return { action: "start_link", cardId: hit.cardId };
    }
    if (hit.layer === "editing_content" && hit.cardId !== null) {
      this.phase = "editing";
      this.activeCardId = hit.cardId;
      this.pressStart = null;
      return { action: "editing_native", cardId: hit.cardId };
    }
    if (hit.layer === "card_body" && hit.cardId !== null) {
      if (this.editingNodeId !== null && this.editingNodeId !== hit.cardId) {
        this.editingNodeId = null;
      }
      this.selectedNodeId = hit.cardId;
      this.activeCardId = hit.cardId;
      this.phase = "pressed";
      this.pressStart = { x, y, pointerType, cardId: hit.cardId, timeMs };
      return { action: "press_card", cardId: hit.cardId };
    }

    // Blank canvas press exits editing mode & deselects
    const exited = this.editingNodeId;
    this.editingNodeId = null;
    this.selectedNodeId = null;
    this.activeCardId = null;
    this.phase = "panning";
    this.pressStart = { x, y, pointerType, cardId: null, timeMs };
    return { action: "press_blank", exitedEditNodeId: exited };
  }

  pointerMove(
    x: number,
    y: number,
  ): { readonly startedDrag: boolean; readonly draggingCardId: string | null } {
    if (!this.pressStart || this.pressStart.cardId === null) {
      return { startedDrag: false, draggingCardId: null };
    }
    if (this.phase === "dragging") {
      return { startedDrag: false, draggingCardId: this.pressStart.cardId };
    }
    if (
      this.phase === "pressed" &&
      hasExceededDragThreshold(
        this.pressStart.x,
        this.pressStart.y,
        x,
        y,
        this.pressStart.pointerType,
      )
    ) {
      this.phase = "dragging";
      return { startedDrag: true, draggingCardId: this.pressStart.cardId };
    }
    return { startedDrag: false, draggingCardId: null };
  }

  pointerUp(
    x: number,
    y: number,
    timeMs: number,
  ):
    | { readonly action: "none" }
    | { readonly action: "commit_drag"; readonly cardId: string }
    | { readonly action: "select_card"; readonly cardId: string }
    | { readonly action: "enter_edit"; readonly cardId: string }
    | { readonly action: "spawn_blank"; readonly x: number; readonly y: number } {
    if (this.phase === "linking") {
      this.phase = this.editingNodeId ? "editing" : "idle";
      this.activeCardId = this.editingNodeId;
      return { action: "none" };
    }

    const press = this.pressStart;
    this.pressStart = null;
    if (!press) {
      return { action: "none" };
    }

    if (press.cardId !== null) {
      if (this.phase === "dragging") {
        this.phase = "selected";
        this.lastCardClick = null;
        return { action: "commit_drag", cardId: press.cardId };
      }

      const clickStamp: ClickStamp = {
        cardId: press.cardId,
        clientX: x,
        clientY: y,
        timeMs,
      };
      if (isDoubleClickMatch(this.lastCardClick, clickStamp)) {
        this.lastCardClick = null;
        this.enterEdit(press.cardId);
        return { action: "enter_edit", cardId: press.cardId };
      }
      this.lastCardClick = clickStamp;
      this.phase = "selected";
      this.selectedNodeId = press.cardId;
      return { action: "select_card", cardId: press.cardId };
    }

    // Blank canvas release: check if double-click without pan drag
    const moved = hasExceededDragThreshold(press.x, press.y, x, y, press.pointerType);
    this.phase = "idle";
    if (moved) {
      this.lastBlankClick = null;
      return { action: "none" };
    }
    const blankStamp: ClickStamp = { cardId: null, clientX: x, clientY: y, timeMs };
    if (
      isDoubleClickMatch(
        this.lastBlankClick,
        blankStamp,
        INTERACTION_METRICS.blankDoubleClickMaxDistPx,
      )
    ) {
      this.lastBlankClick = null;
      return { action: "spawn_blank", x, y };
    }
    this.lastBlankClick = blankStamp;
    return { action: "none" };
  }

  pointerCancel(): { readonly cancelledDragCardId: string | null } {
    const cancelledDragCardId =
      this.phase === "dragging" && this.pressStart ? this.pressStart.cardId : null;
    this.pressStart = null;
    this.phase = this.editingNodeId ? "editing" : this.selectedNodeId ? "selected" : "idle";
    return { cancelledDragCardId };
  }

  handleEscape(): "cancel_link" | "exit_edit" | "exit_workspace" {
    if (this.phase === "linking") {
      this.phase = this.editingNodeId ? "editing" : "idle";
      return "cancel_link";
    }
    if (this.editingNodeId !== null) {
      this.exitEdit();
      return "exit_edit";
    }
    return "exit_workspace";
  }
}
