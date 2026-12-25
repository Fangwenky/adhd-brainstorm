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

  it("[P1-3] preserves user selections and custom note when parent re-renders with new identical questions array reference", () => {
    const onSubmit = vi.fn();
    const onSkip = vi.fn();
    const makeQuestions = (): ExploreClarifyQuestion[] => [
      {
        id: "q1",
        question: "你的目标团队规模是？",
        options: [
          { label: "小团队协作", value: "team" },
          { label: "独立开发者", value: "solo", recommended: true },
        ],
      },
    ];

    const { rerender } = render(
      <ExploreClarifyCard
        requestId="req-1"
        questions={makeQuestions()}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );

    const teamBtn = screen.getByRole("button", { name: "小团队协作" });
    fireEvent.click(teamBtn);
    const input = screen.getByLabelText("补充限定或偏好") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "保持输入不丢失" } });

    // Parent re-renders with a fresh array reference holding the same content
    rerender(
      <ExploreClarifyCard
        requestId="req-1"
        questions={makeQuestions()}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );

    expect(screen.getByRole("button", { name: /小团队协作/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect((screen.getByLabelText("补充限定或偏好") as HTMLInputElement).value).toBe(
      "保持输入不丢失",
    );

    // Changing requestId cleanly resets the form for a new clarification prompt
    rerender(
      <ExploreClarifyCard
        requestId="req-2"
        questions={makeQuestions()}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );
    expect((screen.getByLabelText("补充限定或偏好") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("button", { name: /独立开发者/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("[P1-4 & P2-5] renders collapsed summary bar even with empty questions, conditionally hides toggle, dedupes options, shows customText/non-preset values, and uses unique useId", () => {
    const skippedOnly: ExploreClarifySubmission = {
      skipped: true,
      answers: [],
      submittedAt: 1,
    };
    const { rerender } = render(
      <ExploreClarifyCard
        questions={[]}
        submission={skippedOnly}
        onSubmit={vi.fn()}
        onSkip={vi.fn()}
      />,
    );

    // Must NOT return null when submission exists even with empty questions
    expect(screen.getByLabelText("已确认探索方向")).toBeTruthy();
    expect(screen.getByText(/已跳过澄清 · 按全维度默认探索/)).toBeTruthy();
    // No reviewable questions or customNote -> hide "展开" button
    expect(screen.queryByRole("button", { name: "展开" })).toBeNull();

    // With customNote only, "展开" button appears and shows customNote
    rerender(
      <ExploreClarifyCard
        questions={[]}
        submission={{ skipped: false, answers: [], customNote: "聚焦 Rust 生态", submittedAt: 2 }}
        onSubmit={vi.fn()}
        onSkip={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    expect(screen.getByText("补充：聚焦 Rust 生态")).toBeTruthy();

    // P2-5: review displays ans.customText and non-preset selectedValues; duplicate opt.value deduped
    rerender(
      <ExploreClarifyCard
        questions={[
          {
            id: "q-dup",
            question: "选择语言",
            options: [
              { label: "TypeScript", value: "ts", recommended: true },
              { label: "TypeScript Duplicate", value: "ts" },
            ],
          },
        ]}
        submission={{
          skipped: false,
          answers: [
            {
              questionId: "q-dup",
              selectedValues: ["ts", "rust_custom"],
              customText: "偏好严格类型",
            },
          ],
          submittedAt: 3,
        }}
        onSubmit={vi.fn()}
        onSkip={vi.fn()}
      />,
    );
    const review = screen.getByLabelText("已确认探索方向");
    expect(review.textContent).toContain("TypeScript / rust_custom / 偏好严格类型");

    // Two mounted cards generate distinct prompt IDs via useId
    cleanup();
    const { container } = render(
      <div>
        <ExploreClarifyCard
          questions={[
            {
              id: "same-q",
              question: "问题 A",
              options: [
                { label: "选项1", value: "dup" },
                { label: "选项1重复", value: "dup" },
              ],
            },
          ]}
          onSubmit={vi.fn()}
          onSkip={vi.fn()}
        />
        <ExploreClarifyCard
          questions={[
            { id: "same-q", question: "问题 B", options: [{ label: "选项2", value: "b" }] },
          ]}
          onSubmit={vi.fn()}
          onSkip={vi.fn()}
        />
      </div>,
    );
    const promptEls = container.querySelectorAll(".explore-clarify-card__prompt");
    expect(promptEls).toHaveLength(2);
    expect(promptEls[0]?.id).not.toBe(promptEls[1]?.id);
    // Duplicate option value deduped to 1 chip in first card
    const firstCardChips = container
      .querySelectorAll(".explore-clarify-card")[0]
      ?.querySelectorAll(".explore-clarify-card__chip");
    expect(firstCardChips).toHaveLength(1);
  });

  it("[P1-5] keeps controlled submitting state reachable and unlocks for retry when submission fails", () => {
    const onSubmit = vi.fn();
    const onSkip = vi.fn();

    const { rerender } = render(
      <ExploreClarifyCard
        questions={SAMPLE_QUESTIONS}
        submission={null}
        submitting={false}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );

    // Click submit in controlled mode -> does NOT collapse locally
    fireEvent.click(screen.getByRole("button", { name: "开始探索" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("已确认探索方向")).toBeNull();

    // Parent sets submitting=true -> shows "准备探索…" and disables buttons
    rerender(
      <ExploreClarifyCard
        questions={SAMPLE_QUESTIONS}
        submission={null}
        submitting={true}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );
    const submittingBtn = screen.getByRole("button", { name: "准备探索…" }) as HTMLButtonElement;
    expect(submittingBtn.disabled).toBe(true);

    // Submission fails -> parent resets submitting=false -> user can retry!
    rerender(
      <ExploreClarifyCard
        questions={SAMPLE_QUESTIONS}
        submission={null}
        submitting={false}
        onSubmit={onSubmit}
        onSkip={onSkip}
      />,
    );
    const retryBtn = screen.getByRole("button", { name: "开始探索" }) as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(false);
    fireEvent.click(retryBtn);
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});
