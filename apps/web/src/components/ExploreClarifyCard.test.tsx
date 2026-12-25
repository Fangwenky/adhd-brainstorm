import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExploreClarifyQuestion, ExploreClarifySubmission } from "@adhd-brainstorm/shared";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExploreClarifyCard } from "./ExploreClarifyCard.js";

afterEach(() => {
  cleanup();
});

const SAMPLE_QUESTIONS: readonly ExploreClarifyQuestion[] = [
  {
    id: "q1",
    question: "你的目标团队规模是？",
    options: [
      { label: "小团队协作", value: "team" },
      { label: "独立开发者", value: "solo", recommended: true },
    ],
  },
  {
    id: "q2",
    question: "重点关注哪些维度？",
    multiSelect: true,
    options: [
      { label: "离线存储", value: "storage" },
      { label: "同步引擎", value: "sync", recommended: true },
      { label: "避坑清单", value: "pitfalls", recommended: true },
    ],
  },
];

describe("ExploreClarifyCard", () => {
  it("orders recommended options first, pre-selects them, handles single/multi toggles, and collapses to a 28px summary bar on submit", () => {
    const onSubmit = vi.fn();
    const onSkip = vi.fn();

    render(
      <ExploreClarifyCard
        questions={SAMPLE_QUESTIONS}
        summary="确认两个关键方向后立即联网调研"
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );

    expect(screen.getByText("开始前确认 2 个方向")).toBeTruthy();
    expect(screen.getByText("探索模式")).toBeTruthy();
    expect(screen.getByText("确认两个关键方向后立即联网调研")).toBeTruthy();

    // Recommended option in q1 must be ordered first and pre-selected
    const q1Group = screen.getByRole("group", { name: "你的目标团队规模是？" });
    const q1Buttons = within(q1Group).getAllByRole("button");
    expect(q1Buttons[0]?.textContent).toContain("独立开发者");
    expect(q1Buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(q1Buttons[1]?.textContent).toContain("小团队协作");
    expect(q1Buttons[1]?.getAttribute("aria-pressed")).toBe("false");

    // Keyboard arrow moves focus between chips
    q1Buttons[0]?.focus();
    fireEvent.keyDown(q1Buttons[0] as HTMLElement, { key: "ArrowRight" });
    expect(document.activeElement).toBe(q1Buttons[1]);

    // Switch single-select to team
    fireEvent.click(q1Buttons[1] as HTMLElement);
    expect(q1Buttons[1]?.getAttribute("aria-pressed")).toBe("true");
    expect(q1Buttons[0]?.getAttribute("aria-pressed")).toBe("false");

    // Multi-select toggles options independently
    const q2Group = screen.getByRole("group", { name: /重点关注哪些维度/ });
    const q2Buttons = within(q2Group).getAllByRole("button");
    expect(q2Buttons[0]?.textContent).toContain("同步引擎");
    expect(q2Buttons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(q2Buttons[1]?.textContent).toContain("避坑清单");
    expect(q2Buttons[1]?.getAttribute("aria-pressed")).toBe("true");
    // Uncheck 避坑清单 and check 离线存储
    fireEvent.click(q2Buttons[1] as HTMLElement);
    fireEvent.click(q2Buttons[2] as HTMLElement);
    expect(q2Buttons[1]?.getAttribute("aria-pressed")).toBe("false");
    expect(q2Buttons[2]?.getAttribute("aria-pressed")).toBe("true");

    // Type custom note; IME Enter must not submit, regular Enter submits
    const input = screen.getByLabelText("补充限定或偏好");
    fireEvent.change(input, { target: { value: "优先开源零依赖方案" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const submitted = onSubmit.mock.calls[0]?.[0] as ExploreClarifySubmission;
    expect(submitted.skipped).toBe(false);
    expect(submitted.customNote).toBe("优先开源零依赖方案");
    expect(submitted.answers).toEqual([
      { questionId: "q1", selectedValues: ["team"] },
      { questionId: "q2", selectedValues: ["sync", "storage"] },
    ]);

    // Collapsed 28px summary bar is displayed and expandable for read-only review
    const collapsed = screen.getByLabelText("已确认探索方向");
    expect(collapsed.getAttribute("data-explore-clarify")).toBe("collapsed");
    expect(collapsed.textContent).toContain(
      "已确认：小团队协作 · 同步引擎 / 离线存储 · 优先开源零依赖方案",
    );

    const toggleBtn = screen.getByRole("button", { name: "展开" });
    expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggleBtn);
    expect(screen.getByRole("button", { name: "收起" }).getAttribute("aria-expanded")).toBe("true");
    expect(collapsed.textContent).toContain("补充：优先开源零依赖方案");
  });

  it("supports skipping directly and clamps displayed questions to 3", () => {
    const onSubmit = vi.fn();
    const onSkip = vi.fn();
    const fourQuestions: ExploreClarifyQuestion[] = [
      ...SAMPLE_QUESTIONS,
      { id: "q3", question: "问题 3", options: [{ label: "A", value: "a" }] },
      { id: "q4", question: "问题 4 不应显示", options: [{ label: "B", value: "b" }] },
    ];

    render(<ExploreClarifyCard questions={fourQuestions} onSubmit={onSubmit} onSkip={onSkip} />);

    expect(screen.getByText("开始前确认 3 个方向")).toBeTruthy();
    expect(screen.queryByText("问题 4 不应显示")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "跳过，直接探索" }));
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(onSkip.mock.calls[0]?.[0]?.skipped).toBe(true);
    expect(screen.getByText(/已跳过澄清 · 按全维度默认探索/)).toBeTruthy();
  });

  it("enforces zero hardcoded colors and zero raw HTML injection in source", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(join(here, "ExploreClarifyCard.tsx"), "utf8");
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(src).not.toMatch(/\brgba?\s*\(/i);
    expect(src).not.toMatch(/\bhsla?\s*\(/i);
    expect(src).not.toContain("dangerouslySetInnerHTML");
  });
});
