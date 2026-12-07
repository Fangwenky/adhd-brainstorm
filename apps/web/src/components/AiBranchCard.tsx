import { type AiBranchNode, staggeredPhaseDelaySec } from "@adhd-brainstorm/shared";
import { type CSSProperties, type PointerEvent, type ReactNode, useState } from "react";

export interface AnchorLinkTarget {
  readonly targetNodeId: string;
  readonly quote: string;
  readonly anchorIndex: number;
}

export interface AiBranchCardProps {
  readonly node: AiBranchNode;
  readonly childCount: number;
  readonly anchors: readonly AnchorLinkTarget[];
  readonly selected: boolean;
  readonly flashing: boolean;
  readonly dragging: boolean;
  readonly onSelect: (nodeId: string) => void;
  readonly onHoverChange: (nodeId: string, hovered: boolean) => void;
  readonly onDragStart: (nodeId: string, event: PointerEvent<HTMLElement>) => void;
  readonly onJumpToNode: (nodeId: string) => void;
  readonly onHighlightEdge: (targetNodeId: string | null) => void;
  readonly onSpawnFollowUps: (parentNodeId: string, prompts: string[]) => void;
  readonly onAbortStream: (nodeId: string) => void;
  readonly onRegisterElement: (nodeId: string, element: HTMLDivElement | null) => void;
}

function renderParagraphWithAnchors(
  text: string,
  anchors: readonly AnchorLinkTarget[],
  onJumpToNode: (nodeId: string) => void,
  onHighlightEdge: (targetNodeId: string | null) => void,
): ReactNode {
  if (anchors.length === 0 || text.length === 0) {
    return text;
  }

  interface MatchSpan {
    start: number;
    end: number;
    anchor: AnchorLinkTarget;
  }

  const matches: MatchSpan[] = [];
  for (const anchor of anchors) {
    const idx = text.indexOf(anchor.quote);
    if (idx >= 0) {
      matches.push({ start: idx, end: idx + anchor.quote.length, anchor });
    }
  }

  if (matches.length === 0) {
    return text;
  }

  matches.sort((a, b) => a.start - b.start);
  const segments: ReactNode[] = [];
  let cursor = 0;

  for (const match of matches) {
    if (match.start < cursor) {
      continue;
    }
    if (match.start > cursor) {
      segments.push(text.slice(cursor, match.start));
    }
    segments.push(
      <button
        key={`${match.anchor.targetNodeId}-${match.start}`}
        type="button"
        className="card__anchor"
        data-anchor-to={match.anchor.targetNodeId}
        onMouseEnter={() => onHighlightEdge(match.anchor.targetNodeId)}
        onMouseLeave={() => onHighlightEdge(null)}
        onClick={(e) => {
          e.stopPropagation();
          onJumpToNode(match.anchor.targetNodeId);
        }}
      >
        {match.anchor.quote}
        <sup>{match.anchor.anchorIndex}</sup>
      </button>,
    );
    cursor = match.end;
  }

  if (cursor < text.length) {
    segments.push(text.slice(cursor));
  }
  return segments;
}

export function AiBranchCard({
  node,
  childCount,
  anchors,
  selected,
  flashing,
  dragging,
  onSelect,
  onHoverChange,
  onDragStart,
  onJumpToNode,
  onHighlightEdge,
  onSpawnFollowUps,
  onAbortStream,
  onRegisterElement,
}: AiBranchCardProps) {
  const [composerMode, setComposerMode] = useState<"closed" | "single" | "fork">("closed");
  const [draftText, setDraftText] = useState("");
  const [copied, setCopied] = useState(false);

  const isStreaming = node.aiMeta.status === "streaming";
  const isError = node.aiMeta.status === "error";
  const phaseDelay = staggeredPhaseDelaySec(node.id, 2.4);

  const style: CSSProperties = {
    left: `${node.x}px`,
    top: `${node.y}px`,
    width: `${node.width}px`,
    ["--phase" as string]: `${phaseDelay.toFixed(3)}s`,
  };

  const rawParagraphs = node.content.length > 0 ? node.content.split(/\n{2,}/) : [""];
  const paragraphs: Array<{ key: string; text: string; isLast: boolean }> = [];
  let charOffset = 0;
  for (let i = 0; i < rawParagraphs.length; i += 1) {
    const text = rawParagraphs[i] ?? "";
    paragraphs.push({
      key: `${node.id}-offset-${charOffset}`,
      text,
      isLast: i === rawParagraphs.length - 1,
    });
    charOffset += text.length + 2;
  }

  const handleSubmitComposer = () => {
    const lines = draftText
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      return;
    }
    const prompts = composerMode === "single" ? [lines.join(" ")] : lines;
    onSpawnFollowUps(node.id, prompts);
    setDraftText("");
    setComposerMode("closed");
  };

  const handleCopy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(`${node.prompt}\n\n${node.content}`);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  return (
    <article
      ref={(el) => onRegisterElement(node.id, el as HTMLDivElement | null)}
      data-node-id={node.id}
      data-node-kind="ai_branch"
      className={[
        "card",
        "card--ai",
        isStreaming ? "is-streaming" : "",
        isError ? "is-error" : "",
        selected ? "is-selected" : "",
        flashing ? "is-flashing" : "",
        dragging ? "is-dragging" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={style}
      onMouseEnter={() => onHoverChange(node.id, true)}
      onMouseLeave={() => onHoverChange(node.id, false)}
      onPointerDown={() => onSelect(node.id)}
      onFocus={() => onSelect(node.id)}
    >
      <div className="card__full">
        <div className="card__meta" onPointerDown={(e) => onDragStart(node.id, e)} title="拖动卡片">
          <span className="card__meta-left">
            <span className="card__dot" aria-hidden="true" />
            <span>
              {node.aiMeta.model} · {isStreaming ? "生成中" : node.aiMeta.timestampLabel}
            </span>
          </span>
          {isStreaming ? (
            <button
              type="button"
              className="card__action-btn"
              onClick={(e) => {
                e.stopPropagation();
                onAbortStream(node.id);
              }}
            >
              停止
            </button>
          ) : null}
        </div>

        {node.sourceSelection ? (
          <button
            type="button"
            className="card__source-quote"
            onClick={(e) => {
              e.stopPropagation();
              if (node.sourceSelection) {
                onJumpToNode(node.sourceSelection.sourceNodeId);
              }
            }}
          >
            ↳ “{node.sourceSelection.quote}”
          </button>
        ) : null}

        <div className="card__question">{node.prompt}</div>

        <div className="card__body" data-card-body-id={node.id}>
          {paragraphs.map((para) => (
            <p key={para.key}>
              {renderParagraphWithAnchors(para.text, anchors, onJumpToNode, onHighlightEdge)}
              {para.isLast && isStreaming ? (
                <span className="card__caret" aria-hidden="true" />
              ) : null}
            </p>
          ))}
        </div>

        <div className="card__foot">
          <button
            type="button"
            className="card__action-btn"
            onClick={(e) => {
              e.stopPropagation();
              setComposerMode((prev) => (prev === "single" ? "closed" : "single"));
            }}
          >
            追问
          </button>
          <button
            type="button"
            className="card__action-btn"
            onClick={(e) => {
              e.stopPropagation();
              setComposerMode((prev) => (prev === "fork" ? "closed" : "fork"));
            }}
          >
            分叉 ×N
          </button>
          <button
            type="button"
            className="card__action-btn"
            onClick={(e) => {
              e.stopPropagation();
              handleCopy();
            }}
          >
            {copied ? "已复制" : "复制"}
          </button>
        </div>

        {composerMode !== "closed" ? (
          <div className="card__composer" onPointerDown={(e) => e.stopPropagation()}>
            <textarea
              className="card__composer-input"
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              placeholder={
                composerMode === "fork"
                  ? "每行输入一个并行问题，⌘/Ctrl + Enter 同时并发生成…"
                  : "输入追问问题…"
              }
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSubmitComposer();
                } else if (e.key === "Escape") {
                  setComposerMode("closed");
                }
              }}
            />
            <div className="card__composer-actions">
              <span>{composerMode === "fork" ? "每行一条并行分支" : "单条追问"}</span>
              <div>
                <button
                  type="button"
                  className="card__action-btn"
                  onClick={() => setComposerMode("closed")}
                >
                  取消
                </button>
                <button type="button" className="card__action-btn" onClick={handleSubmitComposer}>
                  {composerMode === "fork" ? "并发发出" : "发送"}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="card__mid" aria-hidden="true">
        <div className="card__mid-title">{node.prompt}</div>
        <div className="card__mid-summary">
          {node.summary}
          {childCount > 0 ? ` · ${childCount} 分支` : ""}
        </div>
        <div className="card__skeleton">
          <i className="card__skeleton-line" style={{ width: "92%" }} />
          <i className="card__skeleton-line" style={{ width: "78%" }} />
          <i className="card__skeleton-line" style={{ width: "86%" }} />
          <i className="card__skeleton-line" style={{ width: "60%" }} />
        </div>
      </div>
    </article>
  );
}
