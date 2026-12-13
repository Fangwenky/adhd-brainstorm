import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  collectRenderedTextLeaves,
  type MarkdownAnchorInput,
  parseSafeMarkdown,
  type ResolvedAnchorSpan,
  resolveMarkdownAnchorSpans,
  type SafeMarkdownBlock,
  type SafeMarkdownCodeLine,
  type SafeMarkdownDocument,
  type SafeMarkdownInline,
  type SafeMarkdownListBlock,
} from "../markdown/safeMarkdown.js";

export interface SafeMarkdownProps {
  readonly content: string;
  readonly anchors?: readonly MarkdownAnchorInput[];
  readonly showCaret?: boolean;
  readonly firstLineAsTitle?: boolean;
  readonly contentOffset?: number;
  readonly titlePrefix?: ReactNode;
  readonly onJumpToNode?: (nodeId: string) => void;
  readonly onHighlightEdge?: (targetNodeId: string | null) => void;
}

interface RenderContext {
  readonly spans: readonly ResolvedAnchorSpan[];
  readonly spanSupOffset: ReadonlyMap<ResolvedAnchorSpan, number>;
  readonly unresolvedAnchors: readonly MarkdownAnchorInput[];
  readonly matchedUnresolvedIds: Set<string>;
  readonly minAnchorOffset: number;
  readonly onJumpToNode?: (nodeId: string) => void;
  readonly onHighlightEdge?: (targetNodeId: string | null) => void;
}

function computeSpanSupOffsets(
  doc: SafeMarkdownDocument,
  spans: readonly ResolvedAnchorSpan[],
): Map<ResolvedAnchorSpan, number> {
  const supOffsets = new Map<ResolvedAnchorSpan, number>();
  if (spans.length === 0) {
    return supOffsets;
  }
  const leaves = collectRenderedTextLeaves(doc);
  for (const span of spans) {
    let lastEnd = -1;
    for (const leaf of leaves) {
      if (leaf.srcEnd <= span.start) {
        continue;
      }
      if (leaf.srcStart >= span.end) {
        break;
      }
      const clippedEnd = Math.min(leaf.srcEnd, span.end);
      if (clippedEnd > Math.max(leaf.srcStart, span.start) && clippedEnd > lastEnd) {
        lastEnd = clippedEnd;
      }
    }
    supOffsets.set(span, lastEnd > 0 ? lastEnd : span.end);
  }
  return supOffsets;
}

interface LeafMatch {
  readonly start: number; // absolute offset in raw source
  readonly end: number; // absolute offset in raw source
  readonly anchor: MarkdownAnchorInput;
  readonly showSup: boolean;
}

function collectLeafMatches(
  text: string,
  srcStart: number,
  srcEnd: number,
  ctx: RenderContext,
): LeafMatch[] {
  const matches: LeafMatch[] = [];
  if (srcEnd <= ctx.minAnchorOffset) {
    return matches;
  }
  const effectiveSrcStart = Math.max(srcStart, ctx.minAnchorOffset);
  for (const span of ctx.spans) {
    if (span.start < srcEnd && span.end > effectiveSrcStart) {
      const clippedStart = Math.max(effectiveSrcStart, span.start);
      const clippedEnd = Math.min(srcEnd, span.end);
      if (clippedEnd > clippedStart) {
        const supOffset = ctx.spanSupOffset.get(span) ?? span.end;
        matches.push({
          start: clippedStart,
          end: clippedEnd,
          anchor: span.anchor,
          showSup: clippedEnd >= supOffset,
        });
      }
    }
  }

  // Fallback for anchors whose quote could not be found contiguously in raw source
  if (ctx.unresolvedAnchors.length > 0 && srcStart >= ctx.minAnchorOffset) {
    for (const anchor of ctx.unresolvedAnchors) {
      if (ctx.matchedUnresolvedIds.has(anchor.targetNodeId) || anchor.quote.length === 0) {
        continue;
      }
      const localIdx = text.indexOf(anchor.quote);
      if (localIdx >= 0) {
        const absStart = srcStart + localIdx;
        const absEnd = Math.min(srcEnd, absStart + anchor.quote.length);
        matches.push({
          start: absStart,
          end: absEnd,
          anchor,
          showSup: true,
        });
        ctx.matchedUnresolvedIds.add(anchor.targetNodeId);
      }
    }
  }

  matches.sort((a, b) => a.start - b.start || a.end - b.end);
  return matches;
}

function renderAnchorButton(
  anchorText: string,
  match: LeafMatch,
  ctx: RenderContext,
  key: string,
): ReactNode {
  return (
    <button
      key={key}
      type="button"
      className="card__anchor"
      data-anchor-to={match.anchor.targetNodeId}
      data-src-start={match.start}
      data-src-end={match.end}
      onPointerDown={(e) => e.stopPropagation()}
      onMouseEnter={() => ctx.onHighlightEdge?.(match.anchor.targetNodeId)}
      onMouseLeave={() => ctx.onHighlightEdge?.(null)}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        ctx.onJumpToNode?.(match.anchor.targetNodeId);
      }}
    >
      {anchorText}
      {match.showSup ? <sup>{match.anchor.anchorIndex}</sup> : null}
    </button>
  );
}

interface LinkSplitPiece {
  readonly anchored: boolean;
  readonly key: string;
  readonly node: ReactNode;
}

function splitLeafForLink(
  text: string,
  srcStart: number,
  srcEnd: number,
  ctx: RenderContext,
  keyPrefix: string,
): LinkSplitPiece[] {
  if (text.length === 0) {
    return [];
  }
  const matches = collectLeafMatches(text, srcStart, srcEnd, ctx);
  if (matches.length === 0) {
    return [
      {
        anchored: false,
        key: keyPrefix,
        node: (
          <span key={keyPrefix} data-src-start={srcStart} data-src-end={srcEnd}>
            {text}
          </span>
        ),
      },
    ];
  }

  const pieces: LinkSplitPiece[] = [];
  let cursor = srcStart;

  for (let mIdx = 0; mIdx < matches.length; mIdx += 1) {
    const match = matches[mIdx];
    if (!match || match.start < cursor) {
      continue;
    }
    if (match.start > cursor) {
      const plainText = text.slice(cursor - srcStart, match.start - srcStart);
      const plainKey = `${keyPrefix}-p-${cursor}`;
      pieces.push({
        anchored: false,
        key: plainKey,
        node: (
          <span key={plainKey} data-src-start={cursor} data-src-end={match.start}>
            {plainText}
          </span>
        ),
      });
    }
    const anchorText = text.slice(match.start - srcStart, match.end - srcStart);
    const anchorKey = `${keyPrefix}-a-${match.anchor.targetNodeId}-${match.start}`;
    pieces.push({
      anchored: true,
      key: anchorKey,
      node: renderAnchorButton(anchorText, match, ctx, anchorKey),
    });
    cursor = match.end;
  }

  if (cursor < srcEnd) {
    const tailText = text.slice(cursor - srcStart);
    const tailKey = `${keyPrefix}-t-${cursor}`;
    pieces.push({
      anchored: false,
      key: tailKey,
      node: (
        <span key={tailKey} data-src-start={cursor} data-src-end={srcEnd}>
          {tailText}
        </span>
      ),
    });
  }

  return pieces;
}

function splitInlinesForLink(
  inlines: readonly SafeMarkdownInline[],
  ctx: RenderContext,
  keyPrefix: string,
): LinkSplitPiece[] {
  const pieces: LinkSplitPiece[] = [];

  const wrapPieces = (
    childPieces: readonly LinkSplitPiece[],
    wrapper: (child: ReactNode, wrapKey: string) => ReactNode,
    wrapPrefix: string,
  ): void => {
    for (let i = 0; i < childPieces.length; i += 1) {
      const piece = childPieces[i];
      if (!piece) continue;
      const wrapKey = `${wrapPrefix}-w-${i}`;
      pieces.push({
        anchored: piece.anchored,
        key: wrapKey,
        node: wrapper(piece.node, wrapKey),
      });
    }
  };

  for (let idx = 0; idx < inlines.length; idx += 1) {
    const node = inlines[idx];
    if (!node) continue;
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        pieces.push(...splitLeafForLink(node.text, node.srcStart, node.srcEnd, ctx, key));
        break;
      case "code":
        wrapPieces(
          splitLeafForLink(node.code, node.codeStart, node.codeEnd, ctx, `${key}-c`),
          (child, wrapKey) => (
            <code key={wrapKey} className="md__inline-code">
              {child}
            </code>
          ),
          key,
        );
        break;
      case "strong":
        wrapPieces(
          splitInlinesForLink(node.children, ctx, key),
          (child, wrapKey) => <strong key={wrapKey}>{child}</strong>,
          key,
        );
        break;
      case "em":
        wrapPieces(
          splitInlinesForLink(node.children, ctx, key),
          (child, wrapKey) => <em key={wrapKey}>{child}</em>,
          key,
        );
        break;
      case "del":
        wrapPieces(
          splitInlinesForLink(node.children, ctx, key),
          (child, wrapKey) => <del key={wrapKey}>{child}</del>,
          key,
        );
        break;
      case "link":
        pieces.push(...splitInlinesForLink(node.children, ctx, key));
        break;
      case "break":
        pieces.push({ anchored: false, key, node: <br key={key} /> });
        break;
    }
  }

  return pieces;
}

function renderAnchoredLeaf(
  text: string,
  srcStart: number,
  srcEnd: number,
  ctx: RenderContext,
  keyPrefix: string,
): ReactNode {
  if (text.length === 0) {
    return null;
  }

  const matches = collectLeafMatches(text, srcStart, srcEnd, ctx);

  if (matches.length === 0) {
    return (
      <span key={keyPrefix} data-src-start={srcStart} data-src-end={srcEnd}>
        {text}
      </span>
    );
  }

  const parts: ReactNode[] = [];
  let cursor = srcStart;

  for (let mIdx = 0; mIdx < matches.length; mIdx += 1) {
    const match = matches[mIdx];
    if (!match || match.start < cursor) {
      continue;
    }
    if (match.start > cursor) {
      const plainText = text.slice(cursor - srcStart, match.start - srcStart);
      parts.push(
        <span key={`${keyPrefix}-p-${cursor}`} data-src-start={cursor} data-src-end={match.start}>
          {plainText}
        </span>,
      );
    }
    const anchorText = text.slice(match.start - srcStart, match.end - srcStart);
    parts.push(
      renderAnchorButton(
        anchorText,
        match,
        ctx,
        `${keyPrefix}-a-${match.anchor.targetNodeId}-${match.start}`,
      ),
    );
    cursor = match.end;
  }

  if (cursor < srcEnd) {
    const tailText = text.slice(cursor - srcStart);
    parts.push(
      <span key={`${keyPrefix}-t-${cursor}`} data-src-start={cursor} data-src-end={srcEnd}>
        {tailText}
      </span>,
    );
  }

  return parts;
}

function renderInlines(
  inlines: readonly SafeMarkdownInline[],
  ctx: RenderContext,
  keyPrefix: string,
): ReactNode {
  return inlines.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return renderAnchoredLeaf(node.text, node.srcStart, node.srcEnd, ctx, key);
      case "code":
        return (
          <code key={key} className="md__inline-code">
            {renderAnchoredLeaf(node.code, node.codeStart, node.codeEnd, ctx, `${key}-c`)}
          </code>
        );
      case "strong":
        return <strong key={key}>{renderInlines(node.children, ctx, key)}</strong>;
      case "em":
        return <em key={key}>{renderInlines(node.children, ctx, key)}</em>;
      case "del":
        return <del key={key}>{renderInlines(node.children, ctx, key)}</del>;
      case "link": {
        const isHttp = /^https?:/i.test(node.href);
        if (ctx.spans.length === 0 && ctx.unresolvedAnchors.length === 0) {
          return (
            <a
              key={key}
              className="md__link"
              href={node.href}
              target={isHttp ? "_blank" : undefined}
              rel={isHttp ? "noopener noreferrer" : undefined}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              {renderInlines(node.children, ctx, key)}
            </a>
          );
        }

        // Split anchored segments out of `<a>` so `<button>` is NEVER nested inside `<a>`.
        const pieces = splitInlinesForLink(node.children, ctx, key);
        const hasAnchored = pieces.some((p) => p.anchored);
        if (!hasAnchored) {
          return (
            <a
              key={key}
              className="md__link"
              href={node.href}
              target={isHttp ? "_blank" : undefined}
              rel={isHttp ? "noopener noreferrer" : undefined}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              {pieces.map((p) => p.node)}
            </a>
          );
        }

        const out: ReactNode[] = [];
        let linkBatch: ReactNode[] = [];
        let segIdx = 0;

        const flushLinkBatch = (): void => {
          if (linkBatch.length === 0) {
            return;
          }
          out.push(
            <a
              key={`${key}-seg-${segIdx}`}
              className="md__link"
              href={node.href}
              target={isHttp ? "_blank" : undefined}
              rel={isHttp ? "noopener noreferrer" : undefined}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              {linkBatch}
            </a>,
          );
          segIdx += 1;
          linkBatch = [];
        };

        for (const piece of pieces) {
          if (piece.anchored) {
            flushLinkBatch();
            out.push(<Fragment key={piece.key}>{piece.node}</Fragment>);
          } else {
            linkBatch.push(piece.node);
          }
        }
        flushLinkBatch();
        return <Fragment key={key}>{out}</Fragment>;
      }
      case "break":
        return <br key={key} />;
      default:
        return null;
    }
  });
}

const CodeBlockView = memo(function CodeBlockView({
  language,
  code,
  codeLines,
  ctx,
  keyPrefix,
  trailingCaret,
}: {
  readonly language: string;
  readonly code: string;
  readonly codeLines: readonly SafeMarkdownCodeLine[];
  readonly ctx: RenderContext;
  readonly keyPrefix: string;
  readonly trailingCaret: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const handleCopy = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(code);
      if (!mountedRef.current) {
        return;
      }
      setCopied(true);
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        if (mountedRef.current) {
          setCopied(false);
        }
      }, 1200);
    } catch {
      if (mountedRef.current) {
        setCopied(false);
      }
    }
  }, [code]);

  return (
    <div className="md__code-block">
      <div className="md__code-head">
        <span className="md__code-lang">{language || "code"}</span>
        <button
          type="button"
          className="md__code-copy"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            void handleCopy();
          }}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="md__code-pre">
        <code>
          {codeLines.map((line, lIdx) => (
            <Fragment key={`${keyPrefix}-cl-${line.srcStart}-${line.srcEnd}`}>
              {lIdx > 0 ? "\n" : null}
              {renderAnchoredLeaf(
                line.text,
                line.srcStart,
                line.srcEnd,
                ctx,
                `${keyPrefix}-code-${line.srcStart}`,
              )}
            </Fragment>
          ))}
          {trailingCaret ? <span className="card__caret" aria-hidden="true" /> : null}
        </code>
      </pre>
    </div>
  );
});

function renderList(
  block: SafeMarkdownListBlock,
  ctx: RenderContext,
  keyPrefix: string,
  trailingCaret: boolean,
): ReactNode {
  const ListTag = block.ordered ? "ol" : "ul";
  const hasTasks = block.items.some((item) => item.checked !== undefined);
  return (
    <ListTag
      key={keyPrefix}
      className={hasTasks ? "md__list md__list--task" : "md__list"}
      start={block.ordered && block.start !== undefined ? block.start : undefined}
    >
      {block.items.map((item, idx) => {
        const isLastItem = idx === block.items.length - 1;
        const caretOnItemText = trailingCaret && isLastItem && item.nestedLists.length === 0;
        const itemKey = `${keyPrefix}-li-${item.srcStart}-${item.srcEnd}`;
        return (
          <li
            key={itemKey}
            className={
              item.checked !== undefined
                ? `md__task-item ${item.checked ? "is-checked" : ""}`
                : undefined
            }
          >
            {item.checked !== undefined ? (
              <span
                className={`md__task-box ${item.checked ? "is-checked" : ""}`}
                aria-hidden="true"
              />
            ) : null}
            <span className="md__list-content">
              {renderInlines(item.children, ctx, itemKey)}
              {caretOnItemText ? <span className="card__caret" aria-hidden="true" /> : null}
            </span>
            {item.nestedLists.map((nested) =>
              renderList(
                nested,
                ctx,
                `${itemKey}-n-${nested.srcStart}`,
                trailingCaret &&
                  isLastItem &&
                  nested === item.nestedLists[item.nestedLists.length - 1],
              ),
            )}
          </li>
        );
      })}
    </ListTag>
  );
}

function renderBlocks(
  blocks: readonly SafeMarkdownBlock[],
  ctx: RenderContext,
  keyPrefix: string,
  showTrailingCaret: boolean,
  options?: {
    readonly firstLineAsTitle?: boolean;
    readonly titlePrefix?: ReactNode;
  },
): ReactNode {
  const firstLineAsTitle = options?.firstLineAsTitle === true;
  const titlePrefix = options?.titlePrefix;

  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-b-${idx}`;
    const isLast = idx === blocks.length - 1;
    const caretHere = showTrailingCaret && isLast;

    switch (block.type) {
      case "heading": {
        const isCardTitleHeading = firstLineAsTitle && idx === 0 && block.level === 1;
        const bodyHeadingClass = firstLineAsTitle && !isCardTitleHeading ? " md__h-body" : "";
        const content = (
          <>
            {isCardTitleHeading ? titlePrefix : null}
            {renderInlines(block.children, ctx, key)}
            {caretHere ? <span className="card__caret" aria-hidden="true" /> : null}
          </>
        );
        if (block.level === 1)
          return (
            <h1
              key={key}
              className={
                isCardTitleHeading ? "md__h1 md__h1--card-title" : `md__h1${bodyHeadingClass}`
              }
            >
              {content}
            </h1>
          );
        if (block.level === 2)
          return (
            <h2 key={key} className={`md__h2${bodyHeadingClass}`}>
              {content}
            </h2>
          );
        if (block.level === 3)
          return (
            <h3 key={key} className={`md__h3${bodyHeadingClass}`}>
              {content}
            </h3>
          );
        return (
          <h4 key={key} className={`md__h4${bodyHeadingClass}`}>
            {content}
          </h4>
        );
      }

      case "paragraph":
        return (
          <p key={key}>
            {renderInlines(block.children, ctx, key)}
            {caretHere ? <span className="card__caret" aria-hidden="true" /> : null}
          </p>
        );

      case "code_block":
        return (
          <CodeBlockView
            key={key}
            language={block.language}
            code={block.code}
            codeLines={block.codeLines}
            ctx={ctx}
            keyPrefix={key}
            trailingCaret={caretHere}
          />
        );

      case "list":
        return renderList(block, ctx, key, caretHere);

      case "blockquote":
        return (
          <blockquote key={key} className="md__blockquote">
            {renderBlocks(block.children, ctx, key, caretHere)}
          </blockquote>
        );

      case "table":
        return (
          <div key={key} className="md__table-wrap">
            <table className="md__table">
              <thead>
                <tr>
                  {block.headers.map((cell, cIdx) => {
                    const thKey = `${key}-th-${cIdx}-${cell.srcStart}-${cell.srcEnd}`;
                    return (
                      <th
                        key={thKey}
                        style={
                          block.alignments[cIdx] && block.alignments[cIdx] !== "left"
                            ? { textAlign: block.alignments[cIdx] }
                            : undefined
                        }
                      >
                        {renderInlines(cell.children, ctx, thKey)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rIdx) => {
                  const rowKey = `${key}-tr-${rIdx}-${row[0]?.srcStart ?? 0}-${row[row.length - 1]?.srcEnd ?? 0}`;
                  return (
                    <tr key={rowKey}>
                      {row.map((cell, cIdx) => {
                        const tdKey = `${rowKey}-td-${cIdx}-${cell.srcStart}-${cell.srcEnd}`;
                        return (
                          <td
                            key={tdKey}
                            style={
                              block.alignments[cIdx] && block.alignments[cIdx] !== "left"
                                ? { textAlign: block.alignments[cIdx] }
                                : undefined
                            }
                          >
                            {renderInlines(cell.children, ctx, tdKey)}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {caretHere ? <span className="card__caret" aria-hidden="true" /> : null}
          </div>
        );

      case "hr":
        return <hr key={key} className="md__hr" />;
      default:
        return null;
    }
  });
}

/**
 * Pure React zero-dependency safe Markdown renderer with exact source-offset `AnchorLinkTarget`
 * support and pure B&W Theme Token typography (zero raw HTML injection).
 */
export const SafeMarkdown = memo(function SafeMarkdown({
  content,
  anchors = [],
  showCaret = false,
  firstLineAsTitle = false,
  contentOffset = 0,
  titlePrefix,
  onJumpToNode,
  onHighlightEdge,
}: SafeMarkdownProps) {
  const minAnchorOffset = Math.max(0, contentOffset);
  const doc = useMemo(() => parseSafeMarkdown(content), [content]);
  const resolvedAnchors = useMemo(
    () => resolveMarkdownAnchorSpans(content, anchors, doc, { minOffset: minAnchorOffset }),
    [anchors, content, doc, minAnchorOffset],
  );
  const spanSupOffset = useMemo(
    () => computeSpanSupOffsets(doc, resolvedAnchors.spans),
    [doc, resolvedAnchors.spans],
  );

  if (doc.blocks.length === 0) {
    return (
      <div
        className={firstLineAsTitle ? "md md--first-line-title" : "md"}
        data-content-offset={contentOffset > 0 ? contentOffset : undefined}
      >
        {titlePrefix ? <div className="md__title-prefix-standalone">{titlePrefix}</div> : null}
        <p>{showCaret ? <span className="card__caret" aria-hidden="true" /> : null}</p>
      </div>
    );
  }

  const ctx: RenderContext = {
    spans: resolvedAnchors.spans,
    spanSupOffset,
    unresolvedAnchors: resolvedAnchors.unresolvedAnchors,
    matchedUnresolvedIds: new Set<string>(),
    minAnchorOffset,
    onJumpToNode,
    onHighlightEdge,
  };

  const firstBlock = doc.blocks[0];
  const hasLeadingCardTitle =
    firstLineAsTitle && firstBlock?.type === "heading" && firstBlock.level === 1;

  return (
    <div
      className={firstLineAsTitle ? "md md--first-line-title" : "md"}
      data-content-offset={contentOffset > 0 ? contentOffset : undefined}
    >
      {titlePrefix && !hasLeadingCardTitle ? (
        <div className="md__title-prefix-standalone">{titlePrefix}</div>
      ) : null}
      {renderBlocks(doc.blocks, ctx, "md", showCaret, {
        firstLineAsTitle,
        titlePrefix: hasLeadingCardTitle ? titlePrefix : undefined,
      })}
    </div>
  );
});
