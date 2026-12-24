import { fireEvent } from "@testing-library/react";

/**
 * v0.8-M2 desktop interaction helper for integration tests:
 * Single-clicking a collapsed canvas card float-expands it in-place; clicking the expanded card's
 * "在侧栏打开" button opens `UnifiedRightPanel` in Card view (if the panel is already open in Card
 * view, clicking the card syncs it directly).
 */
export function openCardInSidebar(cardEl: HTMLElement): void {
  const nodeId = cardEl.getAttribute("data-node-id");
  const alreadyExpanded = cardEl.getAttribute("data-expanded") === "true";
  if (!alreadyExpanded) {
    fireEvent.click(cardEl);
  }
  const panel = document.querySelector<HTMLElement>('[data-unified-panel="true"]');
  if (
    panel &&
    panel.getAttribute("data-panel-mode") === "card" &&
    panel.getAttribute("data-panel-node-id") === nodeId
  ) {
    return;
  }
  const openBtn = nodeId
    ? cardEl.querySelector<HTMLButtonElement>(`[data-open-in-sidebar-btn="${nodeId}"]`)
    : cardEl.querySelector<HTMLButtonElement>("[data-open-in-sidebar-btn]");
  if (openBtn) {
    fireEvent.click(openBtn);
  }
}

/**
 * Ensures a collapsed canvas card is float-expanded so its inner controls (table cells, timeline
 * checkboxes, `+ 任务`, etc.) are visible on the canvas.
 */
export function expandCardOnCanvas(cardEl: HTMLElement): void {
  if (cardEl.getAttribute("data-expanded") !== "true") {
    fireEvent.click(cardEl);
  }
}
