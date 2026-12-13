import type { CanvasNodeKind } from "@adhd-brainstorm/shared";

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
  ai_branch: { label: "AI 问答", shortLabel: "AI" },
  note: { label: "笔记", shortLabel: "笔记" },
  table: { label: "表格", shortLabel: "表格" },
  timeline_task: { label: "时间线", shortLabel: "时间线" },
};

export const ORDERED_CARD_KINDS: readonly CanvasNodeKind[] = [
  "ai_branch",
  "note",
  "table",
  "timeline_task",
];

export function CardKindGlyph({
  kind,
  size = 11,
  className,
}: {
  readonly kind: CardGlyphKind;
  readonly size?: number;
  readonly className?: string;
}) {
  return (
    <svg
      className={className ? `kind-glyph ${className}` : "kind-glyph"}
      viewBox="0 0 10 10"
      width={size}
      height={size}
      aria-hidden="true"
    >
      {kind === "ai_branch" ? (
        <circle cx="5" cy="5" r="3.6" fill="currentColor" />
      ) : kind === "note" ? (
        <circle cx="5" cy="5" r="3.1" fill="none" stroke="currentColor" strokeWidth="1.4" />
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
