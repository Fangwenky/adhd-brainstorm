import {
  type CanvasNodeKind,
  isNoteLikeKind,
  USER_VISIBLE_NODE_KINDS,
  type UserVisibleNodeKind,
} from "@adhd-brainstorm/shared";

export type CardGlyphKind = CanvasNodeKind | "workspace";

export const CARD_KIND_META: Readonly<
  Record<
    CanvasNodeKind,
    {
      readonly label: string;
      readonly shortLabel: string;
    }
  >
> = {
  ai_branch: { label: "笔记", shortLabel: "笔记" },
  note: { label: "笔记", shortLabel: "笔记" },
  table: { label: "表格", shortLabel: "表格" },
  timeline_task: { label: "时间线", shortLabel: "时间线" },
};

/** v0.4: Strictly 3 user-visible card kinds (AI is a capability on `note`). */
export const ORDERED_CARD_KINDS: readonly UserVisibleNodeKind[] = USER_VISIBLE_NODE_KINDS;

export function CardKindGlyph({
  kind,
  hasAiAnswer,
  streaming = false,
  size = 11,
  className,
}: {
  readonly kind: CardGlyphKind;
  readonly hasAiAnswer?: boolean;
  readonly streaming?: boolean;
  readonly size?: number;
  readonly className?: string;
}) {
  const isNoteLike = kind !== "workspace" && isNoteLikeKind(kind);
  const showAiDot = isNoteLike && (hasAiAnswer ?? kind === "ai_branch");
  const variant =
    kind === "workspace" ? "workspace" : isNoteLike ? (showAiDot ? "note-ai" : "note") : kind;

  return (
    <svg
      className={className ? `kind-glyph ${className}` : "kind-glyph"}
      viewBox="0 0 10 10"
      width={size}
      height={size}
      aria-hidden="true"
      data-glyph-variant={variant}
      data-glyph-streaming={streaming ? "true" : "false"}
    >
      {isNoteLike ? (
        <>
          <circle cx="5" cy="5" r="3.3" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {showAiDot ? (
            <circle
              cx="5"
              cy="5"
              r="1.26"
              fill="currentColor"
              className={streaming ? "kind-glyph__ai-dot is-streaming" : "kind-glyph__ai-dot"}
            />
          ) : null}
        </>
      ) : kind === "table" ? (
        <>
          <rect
            x="1.5"
            y="1.5"
            width="7"
            height="7"
            rx="1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.35"
          />
          <path d="M5 1.5V8.5M1.5 5H8.5" stroke="currentColor" strokeWidth="1.25" />
        </>
      ) : kind === "timeline_task" ? (
        <rect x="1.5" y="1.5" width="7" height="7" rx="1.4" fill="currentColor" />
      ) : (
        <rect
          x="1.2"
          y="2.1"
          width="7.6"
          height="5.8"
          rx="1.3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.35"
        />
      )}
    </svg>
  );
}
