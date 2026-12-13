export interface ParsedMarkdownDoc {
  readonly title: string;
  readonly body: string;
  readonly hasHeadingPrefix: boolean;
}

export interface ParseMarkdownDocOptions {
  readonly fallbackTitleWhenEmpty?: string;
}

const FENCED_CODE_LINE_RE = /^(?:`{3,}|~{3,})/;
const GFM_TABLE_ROW_RE = /^\|.+\|$/;
const GFM_TABLE_DELIMITER_RE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?\s*$/;
const LEADING_ATX_HEADING_RE = /^\s*#{1,6}(?:\s+(.*)|\s*)$/;
const LEGACY_H1_PREFIX_RE = /^\s*#\s+(.+?)\s*$/;

function normalizeLineEndings(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

function isBlockSyntaxFirstLine(line0: string, line1?: string): boolean {
  const trimmed = line0.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (FENCED_CODE_LINE_RE.test(trimmed)) {
    return true;
  }
  if (GFM_TABLE_ROW_RE.test(trimmed)) {
    return true;
  }
  if (trimmed.includes("|") && line1 !== undefined && GFM_TABLE_DELIMITER_RE.test(line1)) {
    return true;
  }
  return false;
}

function hasDuplicateLeadingH1(body: string, normalizedTitle: string): boolean {
  if (normalizedTitle.length === 0 || body.length === 0) {
    return false;
  }
  const firstNl = body.indexOf("\n");
  const bodyFirstLine = firstNl === -1 ? body : body.slice(0, firstNl);
  const match = LEGACY_H1_PREFIX_RE.exec(bodyFirstLine);
  return Boolean(match && match[1]?.trim() === normalizedTitle);
}

/**
 * Losslessly composes stored `(title, body)` fields into a single-zone Markdown document
 * where line 0 is the card/workspace title and subsequent lines are the body.
 * Prevents duplicate titles on legacy notes whose body already begins with `# <title>`.
 */
export function composeMarkdownDoc(title: string, body: string): string {
  const normalizedTitle = normalizeLineEndings(title).trim();
  const normalizedBody = normalizeLineEndings(body);

  if (normalizedTitle.length === 0) {
    return normalizedBody;
  }
  if (normalizedBody.length === 0) {
    return normalizedTitle;
  }
  if (hasDuplicateLeadingH1(normalizedBody, normalizedTitle)) {
    return normalizedBody;
  }
  return `${normalizedTitle}\n\n${normalizedBody}`;
}

/**
 * Splits a single-zone Markdown document back into `(title, body)` without adding new DB columns.
 * - Line 0 is always treated as the H1 title (stripping optional leading ATX `#` markers),
 *   EXCEPT when line 0 starts a fenced code block (``` or ~~~) or a GFM table row.
 * - Strips at most one immediately following blank separator line to stay 100% round-trip
 *   symmetric with `composeMarkdownDoc`.
 */
export function parseMarkdownDoc(
  rawDoc: string,
  options?: ParseMarkdownDocOptions,
): ParsedMarkdownDoc {
  const normalized = normalizeLineEndings(rawDoc);
  const fallback = options?.fallbackTitleWhenEmpty ?? "";

  if (normalized.length === 0) {
    return { title: fallback, body: "", hasHeadingPrefix: false };
  }

  const firstNl = normalized.indexOf("\n");
  const line0 = firstNl === -1 ? normalized : normalized.slice(0, firstNl);
  const restRaw = firstNl === -1 ? "" : normalized.slice(firstNl + 1);
  const secondNl = restRaw.indexOf("\n");
  const line1 = secondNl === -1 ? restRaw : restRaw.slice(0, secondNl);

  if (isBlockSyntaxFirstLine(line0, firstNl === -1 ? undefined : line1)) {
    return {
      title: fallback,
      body: normalized,
      hasHeadingPrefix: false,
    };
  }

  const headingMatch = LEADING_ATX_HEADING_RE.exec(line0);
  const hasHeadingPrefix = headingMatch !== null;
  const parsedTitle = hasHeadingPrefix ? (headingMatch[1] ?? "").trim() : line0.trim();
  const body = restRaw.startsWith("\n") ? restRaw.slice(1) : restRaw;

  return {
    title: parsedTitle.length > 0 ? parsedTitle : fallback,
    body,
    hasHeadingPrefix,
  };
}

export interface RenderableNodeMarkdown {
  readonly markdown: string;
  /** UTF-16 offset where `body` starts inside `markdown` (0 when no title prefix was prepended). */
  readonly bodyOffset: number;
}

/**
 * Produces browse-mode Markdown for `SafeMarkdown` along with the exact UTF-16 `bodyOffset`
 * where `body` starts, so anchor highlights & DOM selection mapping stay aligned with `node.content`.
 * - Legacy titles that already start with an ATX heading marker (e.g. `# Old`) are NOT double-prefixed.
 */
export function buildRenderableNodeMarkdownWithOffset(
  title: string,
  body: string,
): RenderableNodeMarkdown {
  const normalizedTitle = normalizeLineEndings(title).trim();
  const normalizedBody = normalizeLineEndings(body);

  if (normalizedTitle.length === 0) {
    return { markdown: normalizedBody, bodyOffset: 0 };
  }

  const titleHeadingMatch = LEADING_ATX_HEADING_RE.exec(normalizedTitle);
  const effectiveTitle = titleHeadingMatch ? (titleHeadingMatch[1] ?? "").trim() : normalizedTitle;
  const headingLine = titleHeadingMatch ? normalizedTitle : `# ${normalizedTitle}`;

  if (normalizedBody.trim().length === 0) {
    return { markdown: headingLine, bodyOffset: headingLine.length };
  }
  if (hasDuplicateLeadingH1(normalizedBody, effectiveTitle)) {
    return { markdown: normalizedBody, bodyOffset: 0 };
  }
  const prefix = `${headingLine}\n\n`;
  return {
    markdown: `${prefix}${normalizedBody}`,
    bodyOffset: prefix.length,
  };
}

/**
 * Produces browse-mode Markdown for `SafeMarkdown` so any non-empty title always renders as
 * the top H1 heading regardless of whether the user typed `# `.
 */
export function buildRenderableNodeMarkdown(title: string, body: string): string {
  return buildRenderableNodeMarkdownWithOffset(title, body).markdown;
}

/**
 * Ensures an exported standalone Markdown document starts with `# ` on its first line
 * whenever the first line is a plain title (and not already an ATX heading or block syntax).
 * Hashtags like `#hashtag` (no space after `#`) are NOT ATX headings and get `# ` prefixed.
 */
export function ensureMarkdownH1Prefix(rawDoc: string): string {
  const normalized = normalizeLineEndings(rawDoc);
  if (normalized.trim().length === 0) {
    return "";
  }
  const firstNl = normalized.indexOf("\n");
  const line0 = firstNl === -1 ? normalized : normalized.slice(0, firstNl);
  const rest = firstNl === -1 ? "" : normalized.slice(firstNl);
  const restBody = firstNl === -1 ? "" : normalized.slice(firstNl + 1);
  const secondNl = restBody.indexOf("\n");
  const line1 = secondNl === -1 ? restBody : restBody.slice(0, secondNl);

  if (
    line0.trim().length === 0 ||
    LEADING_ATX_HEADING_RE.test(line0) ||
    isBlockSyntaxFirstLine(line0, firstNl === -1 ? undefined : line1)
  ) {
    return normalized;
  }
  return `# ${line0.trimStart()}${rest}`;
}
