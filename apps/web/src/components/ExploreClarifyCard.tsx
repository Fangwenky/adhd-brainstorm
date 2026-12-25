import type {
  ExploreClarifyAnswer,
  ExploreClarifyOption,
  ExploreClarifyQuestion,
  ExploreClarifySubmission,
} from "@adhd-brainstorm/shared";
import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

export interface ExploreClarifyCardProps {
  readonly requestId?: string;
  readonly questions: readonly ExploreClarifyQuestion[];
  readonly summary?: string;
  readonly submission?: ExploreClarifySubmission | null;
  readonly summaryLine?: string | null;
  readonly submitting?: boolean;
  readonly disabled?: boolean;
  readonly className?: string;
  readonly onSubmit: (submission: ExploreClarifySubmission) => void;
  readonly onSkip: (submission: ExploreClarifySubmission) => void;
}

const MAX_DISPLAY_QUESTIONS = 3;

function isImeComposingEvent(e: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
}): boolean {
  return Boolean(
    e.isComposing ||
      e.nativeEvent?.isComposing ||
      e.keyCode === 229 ||
      e.nativeEvent?.keyCode === 229,
  );
}

function normalizeSingleLine(value: string): string {
  return value
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function dedupeAndOrderOptionsRecommendedFirst(
  options: readonly ExploreClarifyOption[],
): readonly ExploreClarifyOption[] {
  const seenValues = new Set<string>();
  const recommended: ExploreClarifyOption[] = [];
  const rest: ExploreClarifyOption[] = [];
  for (const opt of options) {
    if (seenValues.has(opt.value)) {
      continue;
    }
    seenValues.add(opt.value);
    if (opt.recommended) {
      recommended.push(opt);
    } else {
      rest.push(opt);
    }
  }
  return [...recommended, ...rest];
}

function buildInitialSelections(
  questions: readonly ExploreClarifyQuestion[],
): Record<string, readonly string[]> {
  const initial: Record<string, readonly string[]> = {};
  for (const q of questions) {
    const ordered = dedupeAndOrderOptionsRecommendedFirst(q.options);
    const recommendedValues = ordered.filter((opt) => opt.recommended).map((opt) => opt.value);
    if (q.multiSelect) {
      initial[q.id] = recommendedValues;
    } else {
      initial[q.id] =
        recommendedValues.length > 0 && recommendedValues[0] !== undefined
          ? [recommendedValues[0]]
          : [];
    }
  }
  return initial;
}

function resolveAnswerDisplayParts(
  question: ExploreClarifyQuestion | undefined,
  answer: ExploreClarifyAnswer | undefined,
): readonly string[] {
  if (!answer) {
    return [];
  }
  const labelMap = new Map<string, string>();
  if (question) {
    for (const opt of question.options) {
      labelMap.set(opt.value, opt.label);
    }
  }
  const parts: string[] = [];
  for (const val of answer.selectedValues) {
    const label = normalizeSingleLine(labelMap.get(val) ?? val);
    if (label.length > 0) {
      parts.push(label);
    }
  }
  const custom = normalizeSingleLine(answer.customText ?? "");
  if (custom.length > 0) {
    parts.push(custom);
  }
  return parts;
}

function formatCollapsedSummary(
  questions: readonly ExploreClarifyQuestion[],
  submission: ExploreClarifySubmission,
  explicitSummaryLine?: string | null,
): string {
  if (explicitSummaryLine && normalizeSingleLine(explicitSummaryLine).length > 0) {
    return normalizeSingleLine(explicitSummaryLine);
  }
  if (submission.skipped) {
    return "已跳过澄清 · 按全维度默认探索";
  }
  const byId = new Map<string, ExploreClarifyQuestion>();
  for (const q of questions) {
    byId.set(q.id, q);
  }
  const parts: string[] = [];
  for (const ans of submission.answers) {
    const resolved = resolveAnswerDisplayParts(byId.get(ans.questionId), ans);
    if (resolved.length > 0) {
      parts.push(resolved.join(" / "));
    }
  }
  const note = normalizeSingleLine(submission.customNote ?? "");
  if (note.length > 0) {
    parts.push(note);
  }
  return parts.length > 0 ? `已确认：${parts.join(" · ")}` : "已确认 · 按默认方向开始探索";
}

const CARD_STYLE: CSSProperties = {
  background: "var(--surface-canvas)",
  border: "1px solid var(--line-4)",
  borderRadius: "10px",
  color: "var(--ink-1)",
};

const COLLAPSED_BAR_STYLE: CSSProperties = {
  minHeight: "28px",
  background: "var(--surface-canvas)",
  border: "1px solid var(--line-2)",
  borderRadius: "7px",
  color: "var(--ink-2)",
};

const CHIP_UNSELECTED_STYLE: CSSProperties = {
  background: "var(--surface-card)",
  border: "1px solid var(--line-3)",
  color: "var(--ink-2)",
  borderRadius: "var(--r-pill)",
};

const CHIP_SELECTED_STYLE: CSSProperties = {
  background: "var(--ink-1)",
  border: "1px solid var(--ink-1)",
  color: "var(--on-ink)",
  borderRadius: "var(--r-pill)",
};

const PRIMARY_BTN_STYLE: CSSProperties = {
  background: "var(--ink-1)",
  color: "var(--on-ink)",
  border: "1px solid var(--ink-1)",
  borderRadius: "7px",
};

const GHOST_BTN_STYLE: CSSProperties = {
  background: "transparent",
  color: "var(--ink-3)",
  border: "0",
};

const INPUT_STYLE: CSSProperties = {
  background: "var(--surface-card)",
  border: "1px solid var(--line-2)",
  color: "var(--ink-1)",
  borderRadius: "7px",
};

/**
 * Pure monochrome Explore Mode clarification card (Designer spec §2).
 * Displays 1–3 high-leverage questions with recommended-first clickable pill options,
 * an optional single-line supplement input, and primary/skip actions.
 * Once answered or skipped, collapses into a compact 28px single-line summary bar
 * with click-to-expand read-only review.
 */
export const ExploreClarifyCard = memo(function ExploreClarifyCard({
  requestId,
  questions,
  summary,
  submission,
  summaryLine,
  submitting = false,
  disabled = false,
  className,
  onSubmit,
  onSkip,
}: ExploreClarifyCardProps) {
  const idPrefix = useId();

  const visibleQuestions = useMemo(
    () =>
      questions
        .slice(0, MAX_DISPLAY_QUESTIONS)
        .map((q) => ({ ...q, options: dedupeAndOrderOptionsRecommendedFirst(q.options) })),
    [questions],
  );

  const questionsKey = useMemo(
    () =>
      JSON.stringify([
        requestId ?? "",
        visibleQuestions.map((q) => [
          q.id,
          q.question,
          Boolean(q.multiSelect),
          q.options.map((o) => [o.value, o.label, Boolean(o.recommended)]),
        ]),
      ]),
    [requestId, visibleQuestions],
  );

  const visibleQuestionsRef = useRef(visibleQuestions);
  visibleQuestionsRef.current = visibleQuestions;
  const prevQuestionsKeyRef = useRef(questionsKey);

  const [selections, setSelections] = useState<Record<string, readonly string[]>>(() =>
    buildInitialSelections(visibleQuestions),
  );
  const [customNote, setCustomNote] = useState("");
  const [localSubmission, setLocalSubmission] = useState<ExploreClarifySubmission | null>(null);
  const [pendingSubmit, setPendingSubmit] = useState(false);
  const [reviewExpanded, setReviewExpanded] = useState(false);
  const chipRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());

  const isControlled = submission !== undefined;

  useEffect(() => {
    if (prevQuestionsKeyRef.current === questionsKey) {
      return;
    }
    prevQuestionsKeyRef.current = questionsKey;
    setSelections(buildInitialSelections(visibleQuestionsRef.current));
    setCustomNote("");
    setLocalSubmission(null);
    setPendingSubmit(false);
    setReviewExpanded(false);
  }, [questionsKey]);

  // Reset controlled submission lock whenever `submitting` settles back to false or submission updates.
  useEffect(() => {
    if (isControlled && pendingSubmit && !submitting) {
      setPendingSubmit(false);
    }
  }, [isControlled, pendingSubmit, submitting]);

  const effectiveSubmission = isControlled ? submission : localSubmission;

  if (effectiveSubmission === null && visibleQuestions.length === 0) {
    return null;
  }

  const isLocked = submitting || disabled || pendingSubmit;

  const toggleOption = (question: ExploreClarifyQuestion, optionValue: string) => {
    if (isLocked) {
      return;
    }
    setSelections((prev) => {
      const current = prev[question.id] ?? [];
      const exists = current.includes(optionValue);
      if (question.multiSelect) {
        const next = exists
          ? current.filter((val) => val !== optionValue)
          : [...current, optionValue];
        return { ...prev, [question.id]: next };
      }
      return {
        ...prev,
        [question.id]: exists ? [] : [optionValue],
      };
    });
  };

  const handleChipKeyDown = (
    e: KeyboardEvent<HTMLButtonElement>,
    question: ExploreClarifyQuestion,
    optionIndex: number,
  ) => {
    const count = question.options.length;
    if (count <= 1) {
      return;
    }
    let nextIndex = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      nextIndex = (optionIndex + 1) % count;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      nextIndex = (optionIndex - 1 + count) % count;
    }
    if (nextIndex >= 0) {
      e.preventDefault();
      const targetOpt = question.options[nextIndex];
      if (targetOpt) {
        chipRefs.current.get(`${question.id}::${targetOpt.value}`)?.focus();
      }
    }
  };

  const handleConfirm = () => {
    if (isLocked) {
      return;
    }
    setPendingSubmit(true);
    const answers: ExploreClarifyAnswer[] = visibleQuestions.map((q) => ({
      questionId: q.id,
      selectedValues: [...(selections[q.id] ?? [])],
    }));
    const trimmedNote = customNote.trim();
    const payload: ExploreClarifySubmission = {
      skipped: false,
      answers,
      ...(trimmedNote.length > 0 ? { customNote: trimmedNote } : {}),
      submittedAt: Date.now(),
    };
    if (!isControlled) {
      setLocalSubmission(payload);
    }
    onSubmit(payload);
  };

  const handleSkip = () => {
    if (isLocked) {
      return;
    }
    setPendingSubmit(true);
    const payload: ExploreClarifySubmission = {
      skipped: true,
      answers: [],
      submittedAt: Date.now(),
    };
    if (!isControlled) {
      setLocalSubmission(payload);
    }
    onSkip(payload);
  };

  if (effectiveSubmission !== null) {
    const line = formatCollapsedSummary(visibleQuestions, effectiveSubmission, summaryLine);
    const answerByQuestionId = new Map<string, ExploreClarifyAnswer>();
    for (const ans of effectiveSubmission.answers) {
      answerByQuestionId.set(ans.questionId, ans);
    }
    const hasCustomNote = Boolean(
      effectiveSubmission.customNote && effectiveSubmission.customNote.trim().length > 0,
    );
    const hasReviewContent = visibleQuestions.length > 0 || hasCustomNote;

    return (
      <section
        className={["explore-clarify-card", "explore-clarify-card--collapsed", className ?? ""]
          .filter(Boolean)
          .join(" ")}
        data-explore-clarify="collapsed"
        data-explore-clarify-skipped={effectiveSubmission.skipped ? "true" : "false"}
        aria-label="已确认探索方向"
        style={COLLAPSED_BAR_STYLE}
      >
        <div className="explore-clarify-card__summary-row">
          <span className="explore-clarify-card__summary-text">
            {!effectiveSubmission.skipped && (
              <span className="explore-clarify-card__summary-check" aria-hidden="true">
                ✓{" "}
              </span>
            )}
            {line}
          </span>
          {hasReviewContent && (
            <button
              type="button"
              className="explore-clarify-card__toggle-review"
              aria-expanded={reviewExpanded}
              onClick={() => setReviewExpanded((prev) => !prev)}
              style={GHOST_BTN_STYLE}
            >
              {reviewExpanded ? "收起" : "展开"}
            </button>
          )}
        </div>

        {hasReviewContent && reviewExpanded && (
          <div className="explore-clarify-card__review" data-explore-clarify-review="true">
            {visibleQuestions.map((q) => {
              const ans = answerByQuestionId.get(q.id);
              const displayParts = resolveAnswerDisplayParts(q, ans);
              return (
                <div key={q.id} className="explore-clarify-card__review-item">
                  <span className="explore-clarify-card__review-q">{q.question}</span>
                  <span className="explore-clarify-card__review-a">
                    {effectiveSubmission.skipped
                      ? "已跳过"
                      : displayParts.length > 0
                        ? displayParts.join(" / ")
                        : "默认"}
                  </span>
                </div>
              );
            })}
            {hasCustomNote && (
              <div className="explore-clarify-card__review-note">
                补充：{effectiveSubmission.customNote?.trim()}
              </div>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <section
      className={["explore-clarify-card", className ?? ""].filter(Boolean).join(" ")}
      data-explore-clarify="open"
      aria-label={`开始前确认 ${visibleQuestions.length} 个方向`}
      style={CARD_STYLE}
    >
      <header className="explore-clarify-card__head">
        <span className="explore-clarify-card__title-wrap">
          <span className="explore-clarify-card__star" aria-hidden="true">
            ✦
          </span>
          <span className="explore-clarify-card__title">
            开始前确认 {visibleQuestions.length} 个方向
          </span>
        </span>
        <span
          className="explore-clarify-card__badge"
          style={{ background: "var(--tint-1)", color: "var(--ink-3)" }}
        >
          探索模式
        </span>
      </header>

      {summary && summary.trim().length > 0 && (
        <p className="explore-clarify-card__subtitle" style={{ color: "var(--ink-2)" }}>
          {summary.trim()}
        </p>
      )}

      <div className="explore-clarify-card__questions">
        {visibleQuestions.map((q) => {
          const selectedValues = selections[q.id] ?? [];
          const isMulti = Boolean(q.multiSelect);
          const groupLabelId = `${idPrefix}-q-${q.id}`;
          return (
            <div key={q.id} className="explore-clarify-card__question" data-question-id={q.id}>
              <div className="explore-clarify-card__prompt" id={groupLabelId}>
                <span>{q.question}</span>
                {isMulti && (
                  <span
                    className="explore-clarify-card__multi-tag"
                    style={{ color: "var(--ink-3)" }}
                  >
                    多选
                  </span>
                )}
              </div>
              <fieldset
                className="explore-clarify-card__chips"
                aria-labelledby={groupLabelId}
                style={{ border: 0, margin: 0, padding: 0 }}
              >
                {q.options.map((opt, optIdx) => {
                  const selected = selectedValues.includes(opt.value);
                  return (
                    <button
                      key={opt.value}
                      ref={(el) => {
                        chipRefs.current.set(`${q.id}::${opt.value}`, el);
                      }}
                      type="button"
                      aria-pressed={selected}
                      disabled={isLocked}
                      className={[
                        "explore-clarify-card__chip",
                        selected ? "is-selected" : "",
                        opt.recommended ? "is-recommended" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")}
                      data-option-value={opt.value}
                      data-recommended={opt.recommended ? "true" : "false"}
                      style={selected ? CHIP_SELECTED_STYLE : CHIP_UNSELECTED_STYLE}
                      onClick={() => toggleOption(q, opt.value)}
                      onKeyDown={(e) => handleChipKeyDown(e, q, optIdx)}
                    >
                      {selected && (
                        <span className="explore-clarify-card__chip-mark" aria-hidden="true">
                          {isMulti ? "✓" : "●"}
                        </span>
                      )}
                      <span className="explore-clarify-card__chip-label">{opt.label}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          );
        })}
      </div>

      <div className="explore-clarify-card__custom-row">
        <input
          type="text"
          className="explore-clarify-card__input"
          aria-label="补充限定或偏好"
          placeholder="还有其他限定或偏好？（选填）"
          value={customNote}
          disabled={isLocked}
          style={INPUT_STYLE}
          onChange={(e) => setCustomNote(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposingEvent(e)) {
              return;
            }
            if (e.key === "Enter") {
              e.preventDefault();
              handleConfirm();
            }
          }}
        />
      </div>

      <footer
        className="explore-clarify-card__actions"
        style={{ borderTop: "1px solid var(--line-2)" }}
      >
        <button
          type="button"
          className="explore-clarify-card__primary-btn"
          disabled={isLocked}
          style={PRIMARY_BTN_STYLE}
          onClick={handleConfirm}
        >
          {submitting ? "准备探索…" : "开始探索"}
        </button>
        <button
          type="button"
          className="explore-clarify-card__skip-btn"
          disabled={isLocked}
          style={GHOST_BTN_STYLE}
          onClick={handleSkip}
        >
          跳过，直接探索
        </button>
      </footer>
    </section>
  );
});
