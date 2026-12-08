import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type MarkdownAnchorInput,
  parseSafeMarkdown,
  type ResolvedAnchorSpan,
  resolveMarkdownAnchorSpans,
  type SafeMarkdownBlock,
  type SafeMarkdownInline,
  type SafeMarkdownListBlock,
} from "../markdown/safeMarkdown.js";

export interface SafeMarkdownProps {
  readonly content: string;
  readonly anchors?: readonly MarkdownAnchorInput[];
  readonly showCaret?: boolean;
  readonly onJumpToNode?: (nodeId: string) => void;
  readonly onHighlightEdge?: (targetNodeId: string | null) => void;
}

interface RenderContext {
  readonly spans: readonly ResolvedAnchorSpan[];
  readonly unresolvedAnchors: readonly MarkdownAnchorInput[];
  readonly matchedUnresolvedIds: Set<string>;
  readonly onJumpToNode?: (nodeId: string) => void;
  readonly onHighlightEdge?: (targetNodeId: string | null) => void;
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

  interface LeafMatch {
    readonly start: number; // absolute offset in raw source
    readonly end: number; // absolute offset in raw source
    readonly anchor: MarkdownAnchorInput;
    readonly showSup: boolean;
  }

  const matches: LeafMatch[] = [];
  for (const span of ctx.spans) {
    if (span.start < srcEnd && span.end > srcStart) {
      const clippedStart = Math.max(srcStart, span.start);
      const clippedEnd = Math.min(srcEnd, span.end);
      if (clippedEnd > clippedStart) {
        matches.push({
          start: clippedStart,
          end: clippedEnd,
          anchor: span.anchor,
          showSup: clippedEnd >= span.end,
        });
      }
    }
  }

  // Fallback for anchors whose quote could not be found contiguously in raw source
  if (ctx.unresolvedAnchors.length > 0) {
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

  if (matches.length === 0) {
    return (
      <span key={keyPrefix} data-src-start={srcStart} data-src-end={srcEnd}>
        {text}
      </span>
    );
  }

  matches.sort((a, b) => a.start - b.start || a.end - b.end);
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
      <button
        key={`${keyPrefix}-a-${match.anchor.targetNodeId}-${match.start}`}
        type="button"
        className="card__anchor"
        data-anchor-to={match.anchor.targetNodeId}
        data-src-start={match.start}
        data-src-end={match.end}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseEnter={() => ctx.onHighlightEdge?.(match.anchor.targetNodeId)}
        onMouseLeave={() => ctx.onHighlightEdge?.(null)}
        onClick={(e) => {
          e.stopPropagation();
          ctx.onJumpToNode?.(match.anchor.targetNodeId);
        }}
      >
        {anchorText}
        {match.showSup ? <sup>{match.anchor.anchorIndex}</sup> : null}
      </button>,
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
  codeStart,
  codeEnd,
  ctx,
  keyPrefix,
  trailingCaret,
}: {
  readonly language: string;
  readonly code: string;
  readonly codeStart: number;
  readonly codeEnd: number;
  readonly ctx: RenderContext;
  readonly keyPrefix: string;
  readonly trailingCaret: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const handleCopy = useCallback(() => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(code);
    }
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopied(false);
    }, 1200);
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
            handleCopy();
          }}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="md__code-pre">
        <code>
          {renderAnchoredLeaf(code, codeStart, codeEnd, ctx, `${keyPrefix}-code`)}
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
): ReactNode {
  return blocks.map((block, idx) => {
    const key = `${keyPrefix}-b-${idx}`;
    const isLast = idx === blocks.length - 1;
    const caretHere = showTrailingCaret && isLast;

    switch (block.type) {
      case "heading": {
        const content = (
          <>
            {renderInlines(block.children, ctx, key)}
            {caretHere ? <span className="card__caret" aria-hidden="true" /> : null}
          </>
        );
        if (block.level === 1)
          return (
            <h1 key={key} className="md__h1">
              {content}
            </h1>
          );
        if (block.level === 2)
          return (
            <h2 key={key} className="md__h2">
              {content}
            </h2>
          );
        if (block.level === 3)
          return (
            <h3 key={key} className="md__h3">
              {content}
            </h3>
          );
        return (
          <h4 key={key} className="md__h4">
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
            codeStart={block.codeStart}
            codeEnd={block.codeEnd}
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
                    const thKey = `${key}-th-${cell.srcStart}-${cell.srcEnd}`;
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
                {block.rows.map((row) => {
                  const rowKey = `${key}-tr-${row[0]?.srcStart ?? 0}-${row[row.length - 1]?.srcEnd ?? 0}`;
                  return (
                    <tr key={rowKey}>
                      {row.map((cell, cIdx) => {
                        const tdKey = `${rowKey}-td-${cell.srcStart}-${cell.srcEnd}`;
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
  onJumpToNode,
  onHighlightEdge,
}: SafeMarkdownProps) {
  const doc = useMemo(() => parseSafeMarkdown(content), [content]);
  const resolvedAnchors = useMemo(
    () => resolveMarkdownAnchorSpans(content, anchors),
    [anchors, content],
  );

  if (doc.blocks.length === 0) {
    return <p>{showCaret ? <span className="card__caret" aria-hidden="true" /> : null}</p>;
  }

  const ctx: RenderContext = {
    spans: resolvedAnchors.spans,
    unresolvedAnchors: resolvedAnchors.unresolvedAnchors,
    matchedUnresolvedIds: new Set<string>(),
    onJumpToNode,
    onHighlightEdge,
  };

  return <div className="md">{renderBlocks(doc.blocks, ctx, "md", showCaret)}</div>;
});
