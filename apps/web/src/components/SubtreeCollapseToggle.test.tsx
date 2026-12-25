import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubtreeCollapseToggle } from "./SubtreeCollapseToggle.js";

afterEach(() => {
  cleanup();
});

describe("SubtreeCollapseToggle", () => {
  it("returns null for leaf nodes (childCount <= 0)", () => {
    const onToggle = vi.fn();
    const { container, rerender } = render(
      <SubtreeCollapseToggle
        nodeId="leaf-1"
        childCount={0}
        collapsed={false}
        hiddenDescendantCount={0}
        onToggle={onToggle}
      />,
    );
    expect(container.firstChild).toBeNull();

    rerender(
      <SubtreeCollapseToggle
        nodeId="leaf-1"
        childCount={-2}
        collapsed={true}
        hiddenDescendantCount={0}
        onToggle={onToggle}
      />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders expanded state with minus glyph, right-side default class, and Chinese ARIA attributes", () => {
    const onToggle = vi.fn();
    render(
      <SubtreeCollapseToggle
        nodeId="node-a"
        childCount={4}
        collapsed={false}
        hiddenDescendantCount={0}
        onToggle={onToggle}
      />,
    );

    const btn = screen.getByRole("button", { name: "收起 4 个子节点" });
    expect(btn.getAttribute("type")).toBe("button");
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(btn.getAttribute("title")).toBe("收起 4 个子节点");
    expect(btn.textContent).toBe("−");
    expect(btn.className).toContain("subtree-toggle");
    expect(btn.className).toContain("subtree-toggle--expanded");
    expect(btn.className).toContain("subtree-toggle--side-right");
    expect(btn.className).not.toContain("subtree-toggle--collapsed");
    expect(btn.getAttribute("style")).toBeNull();
    expect(btn.dataset.noDrag).toBe("true");
    expect(btn.dataset.nodeControl).toBe("true");
    expect(btn.dataset.subtreeToggle).toBe("true");
    expect(btn.dataset.subtreeNodeId).toBe("node-a");
    expect(btn.dataset.subtreeCollapsed).toBe("false");
    expect(btn.dataset.subtreeSide).toBe("right");
  });

  it("renders collapsed state with +N descendant capsule and left-side class for bidirectional trees", () => {
    const onToggle = vi.fn();
    render(
      <SubtreeCollapseToggle
        nodeId="node-left"
        childCount={2}
        collapsed={true}
        hiddenDescendantCount={7}
        side="left"
        className="custom-extra"
        onToggle={onToggle}
      />,
    );

    const btn = screen.getByRole("button", { name: "展开 7 个隐藏子节点" });
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.getAttribute("title")).toBe("展开 7 个隐藏子节点");
    expect(btn.textContent).toBe("+7");
    expect(btn.className).toContain("subtree-toggle");
    expect(btn.className).toContain("subtree-toggle--collapsed");
    expect(btn.className).toContain("subtree-toggle--side-left");
    expect(btn.className).toContain("custom-extra");
    expect(btn.dataset.subtreeCollapsed).toBe("true");
    expect(btn.dataset.subtreeSide).toBe("left");
  });

  it("falls back to childCount in collapsed state when hiddenDescendantCount is 0", () => {
    render(
      <SubtreeCollapseToggle
        nodeId="node-fallback"
        childCount={3}
        collapsed={true}
        hiddenDescendantCount={0}
        onToggle={vi.fn()}
      />,
    );

    const btn = screen.getByRole("button", { name: "展开 3 个隐藏子节点" });
    expect(btn.textContent).toBe("+3");
  });

  it("uses descendantCount consistently across expanded and collapsed states without jumping from childCount", () => {
    const { rerender } = render(
      <SubtreeCollapseToggle
        nodeId="node-deep"
        childCount={2}
        descendantCount={5}
        collapsed={false}
        hiddenDescendantCount={0}
        onToggle={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "收起 5 个子节点" })).toBeTruthy();

    rerender(
      <SubtreeCollapseToggle
        nodeId="node-deep"
        childCount={2}
        descendantCount={5}
        collapsed={true}
        hiddenDescendantCount={5}
        onToggle={vi.fn()}
      />,
    );

    const collapsedBtn = screen.getByRole("button", { name: "展开 5 个隐藏子节点" });
    expect(collapsedBtn.textContent).toBe("+5");
  });

  it("strictly stops event propagation on pointer, mouse, click, double-click, and keydown to prevent card drag or edit", () => {
    const parentPointerDown = vi.fn();
    const parentMouseDown = vi.fn();
    const parentClick = vi.fn();
    const parentDoubleClick = vi.fn();
    const parentKeyDown = vi.fn();
    const onBeforeInteract = vi.fn();
    const onToggle = vi.fn();

    render(
      // biome-ignore lint/a11y/noStaticElementInteractions: test harness simulating parent card wrapper
      <div
        onPointerDown={parentPointerDown}
        onMouseDown={parentMouseDown}
        onClick={parentClick}
        onDoubleClick={parentDoubleClick}
        onKeyDown={parentKeyDown}
      >
        <SubtreeCollapseToggle
          nodeId="node-guard"
          childCount={3}
          collapsed={false}
          hiddenDescendantCount={0}
          onBeforeInteract={onBeforeInteract}
          onToggle={onToggle}
        />
      </div>,
    );

    const btn = screen.getByRole("button", { name: "收起 3 个子节点" });

    fireEvent.pointerDown(btn);
    fireEvent.mouseDown(btn);
    fireEvent.click(btn);
    fireEvent.doubleClick(btn);
    fireEvent.keyDown(btn, { key: "Enter" });
    fireEvent.keyDown(btn, { key: " " });

    expect(parentPointerDown).not.toHaveBeenCalled();
    expect(parentMouseDown).not.toHaveBeenCalled();
    expect(parentClick).not.toHaveBeenCalled();
    expect(parentDoubleClick).not.toHaveBeenCalled();
    expect(parentKeyDown).not.toHaveBeenCalled();

    // onBeforeInteract converges to a single call on click (not repeated on pointerDown/mouseDown)
    expect(onBeforeInteract).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(onToggle).toHaveBeenCalledWith("node-guard");

    // pointerDown must NOT preventDefault (preserves mobile blur/click semantics)
    const pointerDownEvent = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    btn.dispatchEvent(pointerDownEvent);
    expect(pointerDownEvent.defaultPrevented).toBe(false);

    // Non-activation keys (Escape, Tab, shortcuts) MUST bubble to parent/canvas listeners
    fireEvent.keyDown(btn, { key: "Escape" });
    fireEvent.keyDown(btn, { key: "Tab" });
    fireEvent.keyDown(btn, { key: ".", ctrlKey: true });
    expect(parentKeyDown).toHaveBeenCalledTimes(3);
  });
});
