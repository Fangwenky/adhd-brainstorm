import { type NodeSourceCitation, sanitizeNodeSourceCitations } from "@adhd-brainstorm/shared";
import { type CSSProperties, memo, useEffect, useMemo, useRef, useState } from "react";

export type SourceCitationListVariant = "compact" | "detailed";

export interface SourceCitationListProps {
  readonly sources: readonly NodeSourceCitation[];
  readonly variant?: SourceCitationListVariant;
  readonly maxVisible?: number;
  readonly heading?: string;
  readonly className?: string;
  readonly onOpenUrl?: (url: string, citation: NodeSourceCitation) => void;
  readonly onViewAll?: () => void;
  readonly onRemoveSource?: (url: string) => void;
}

const DEFAULT_COMPACT_OVERFLOW_THRESHOLD = 3;
const DEFAULT_COMPACT_COLLAPSED_COUNT = 2;

function resolveDisplayDomain(citation: NodeSourceCitation): string {
  if (citation.siteName && citation.siteName.trim().length > 0) {
    return citation.siteName.trim().replace(/^www\./i, "");
  }
  try {
    return new URL(citation.url).hostname.replace(/^www\./i, "");
  } catch {
    return citation.url;
  }
}

function formatFetchedTimestamp(fetchedAt: number | undefined): string | null {
  if (fetchedAt === undefined || !Number.isFinite(fetchedAt) || fetchedAt <= 0) {
    return null;
  }
  const date = new Date(fetchedAt);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(date.getUTCDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

const SECTION_STYLE: CSSProperties = {
  borderTop: "1px solid var(--line-2)",
  color: "var(--ink-1)",
};

const HEAD_STYLE: CSSProperties = {
  color: "var(--ink-3)",
};

const LINK_STYLE: CSSProperties = {
  color: "var(--ink-1)",
  textDecoration: "none",
};

const MUTED_STYLE: CSSProperties = {
  color: "var(--ink-3)",
};

const SNIPPET_STYLE: CSSProperties = {
  color: "var(--ink-2)",
};

const GHOST_BUTTON_STYLE: CSSProperties = {
  background: "transparent",
  border: "0",
  color: "var(--ink-3)",
};

/**
 * Pure monochrome structured web source citation list (Designer spec §3.3).
 * Re-sanitizes all incoming citations via `sanitizeNodeSourceCitations` so only verified
 * `http://` and `https://` links are ever rendered as plain React nodes.
 */
export const SourceCitationList = memo(function SourceCitationList({
  sources,
  variant = "compact",
  maxVisible,
  heading = "参考来源",
  className,
  onOpenUrl,
  onViewAll,
  onRemoveSource,
}: SourceCitationListProps) {
  const safeSources = useMemo(() => sanitizeNodeSourceCitations(sources), [sources]);
  const sourcesKey = useMemo(() => safeSources.map((s) => s.url).join("\n"), [safeSources]);
  const prevSourcesKeyRef = useRef(sourcesKey);
  const [expandedAll, setExpandedAll] = useState(false);

  useEffect(() => {
    if (prevSourcesKeyRef.current === sourcesKey) {
      return;
    }
    prevSourcesKeyRef.current = sourcesKey;
    setExpandedAll(false);
  }, [sourcesKey]);

  if (safeSources.length === 0) {
    return null;
  }

  let collapsedLimit = safeSources.length;
  if (maxVisible !== undefined && Number.isFinite(maxVisible)) {
    collapsedLimit = Math.min(safeSources.length, Math.max(1, Math.floor(maxVisible)));
  } else if (variant === "compact" && safeSources.length > DEFAULT_COMPACT_OVERFLOW_THRESHOLD) {
    collapsedLimit = DEFAULT_COMPACT_COLLAPSED_COUNT;
  }

  const canToggleOverflow = safeSources.length > collapsedLimit;
  const visibleCount = expandedAll && !onViewAll ? safeSources.length : collapsedLimit;
  const visibleSources = safeSources.slice(0, visibleCount);
  const hasOverflow = safeSources.length > visibleCount;

  const stopCardGesture = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
  };

  return (
    <section
      className={["source-citation-list", `source-citation-list--${variant}`, className ?? ""]
        .filter(Boolean)
        .join(" ")}
      data-source-citations="true"
      data-source-citation-count={String(safeSources.length)}
      data-no-drag="true"
      aria-label={`${heading}，共 ${safeSources.length} 条`}
      style={SECTION_STYLE}
      onPointerDown={stopCardGesture}
      onDoubleClick={stopCardGesture}
    >
      <div className="source-citation-list__head" style={HEAD_STYLE}>
        <span className="source-citation-list__heading">
          {heading} · {safeSources.length}
        </span>
      </div>

      <ol className="source-citation-list__items">
        {visibleSources.map((citation, index) => {
          const domain = resolveDisplayDomain(citation);
          const fetchedLabel =
            variant === "detailed" ? formatFetchedTimestamp(citation.fetchedAt) : null;
          return (
            <li key={citation.url} className="source-citation-list__item">
              <div className="source-citation-list__row">
                <a
                  href={citation.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="source-citation-list__link"
                  style={LINK_STYLE}
                  title={`${citation.title} (${domain})`}
                  data-no-drag="true"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onOpenUrl) {
                      e.preventDefault();
                      onOpenUrl(citation.url, citation);
                    }
                  }}
                >
                  <span className="source-citation-list__index" style={MUTED_STYLE}>
                    [{index + 1}]
                  </span>
                  <span className="source-citation-list__title">{citation.title}</span>
                  <span className="source-citation-list__domain" style={MUTED_STYLE}>
                    {domain}
                    <span className="source-citation-list__arrow" aria-hidden="true">
                      {" "}
                      ↗
                    </span>
                  </span>
                </a>
                {variant === "detailed" && onRemoveSource && (
                  <button
                    type="button"
                    className="source-citation-list__remove"
                    aria-label={`移除来源 ${citation.title}`}
                    title="移除来源"
                    style={GHOST_BUTTON_STYLE}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveSource(citation.url);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>

              {variant === "detailed" && citation.snippet && (
                <p className="source-citation-list__snippet" style={SNIPPET_STYLE}>
                  {citation.snippet}
                </p>
              )}

              {variant === "detailed" && fetchedLabel && (
                <div className="source-citation-list__meta" style={MUTED_STYLE}>
                  抓取于 {fetchedLabel}
                </div>
              )}
            </li>
          );
        })}
      </ol>

      {canToggleOverflow && (onViewAll ? hasOverflow : true) && (
        <button
          type="button"
          className="source-citation-list__more"
          aria-expanded={!onViewAll ? expandedAll : false}
          style={GHOST_BUTTON_STYLE}
          onClick={(e) => {
            e.stopPropagation();
            if (onViewAll) {
              onViewAll();
            } else {
              setExpandedAll((prev) => !prev);
            }
          }}
        >
          {!onViewAll && expandedAll ? "收起来源" : `查看全部 ${safeSources.length} 篇来源`}
        </button>
      )}
    </section>
  );
});
