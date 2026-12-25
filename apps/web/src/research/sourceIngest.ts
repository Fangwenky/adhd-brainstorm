import {
  type ExploreAttachedSource,
  escapePromptControlTags,
  validatePublicResearchUrl,
} from "@adhd-brainstorm/shared";

export const LONG_TEXT_ATTACHMENT_THRESHOLD_CHARS = 1_500;
export const MAX_EXTRACTED_URLS = 8;
export const MAX_INGEST_FILE_CHARS = 100_000;
export const DEFAULT_MAX_PROMPT_SOURCE_CHARS = 24_000;

export const ALLOWED_INGEST_FILE_EXTENSIONS = [".md", ".markdown", ".txt"] as const;

export type IngestedSourceKind = "url" | "long_text" | "file";

export interface ExtractedUrlCapsule {
  readonly id: string;
  readonly kind: "url";
  readonly url: string;
  readonly hostname: string;
  readonly label: string;
}

export interface AttachedSourceItem {
  readonly id: string;
  readonly kind: IngestedSourceKind;
  readonly title: string;
  readonly label: string;
  readonly content: string;
  readonly url?: string;
  readonly charCount: number;
  readonly truncated: boolean;
}

export interface BuildLongTextAttachmentOptions {
  readonly thresholdChars?: number;
  readonly maxChars?: number;
  readonly title?: string;
}

export interface IngestFileInput {
  readonly name: string;
  readonly text: string;
}

export type IngestFileResult =
  | { readonly ok: true; readonly attachment: AttachedSourceItem }
  | { readonly ok: false; readonly error: string };

export interface FormatAttachedSourcesOptions {
  readonly maxCharsPerSource?: number;
}

const URL_CANDIDATE_REGEX = /\bhttps?:\/\/[^\s<>"{}|\\^`\u3000-\u303F\uFF00-\uFFEF]+/gi;
const TRAILING_PUNCTUATION_REGEX = /[.,;:!?'"，。；：！？、】）》」』]+$/;

function clampUtf16Safe(value: string, maxChars: number): string {
  if (value.length <= maxChars) {
    return value;
  }
  if (maxChars <= 0) {
    return "";
  }
  let end = maxChars;
  const lastCode = value.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return value.slice(0, end);
}

function stableShortHash(input: string): string {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function stripTrailingPunctuationPreservingBalancedParens(raw: string): string {
  let candidate = raw.trim();
  while (candidate.length > 0) {
    const stripped = candidate.replace(TRAILING_PUNCTUATION_REGEX, "");
    if (stripped !== candidate) {
      candidate = stripped;
      continue;
    }
    if (candidate.endsWith(")")) {
      const openCount = (candidate.match(/\(/g) ?? []).length;
      const closeCount = (candidate.match(/\)/g) ?? []).length;
      if (closeCount > openCount) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }
    if (candidate.endsWith("]")) {
      const openCount = (candidate.match(/\[/g) ?? []).length;
      const closeCount = (candidate.match(/\]/g) ?? []).length;
      if (closeCount > openCount) {
        candidate = candidate.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return candidate;
}

function sanitizeControlCharsKeepingWhitespace(raw: string): string {
  // Strip UTF-8 BOM and NUL / non-whitespace C0 control chars, keeping \t, \n, \r.
  let text = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional input sanitization
  text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

function deriveTitleFromText(text: string, fallback: string): string {
  for (const rawLine of text.split("\n")) {
    const cleaned = rawLine
      .replace(/^#+\s*/, "")
      .replace(/^[-*+]\s+/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (cleaned.length >= 2) {
      return clampUtf16Safe(cleaned, 48);
    }
  }
  return fallback;
}

function escapePromptAttributeValue(value: string): string {
  let cleaned = "";
  let prevWasControl = false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      if (!prevWasControl) {
        cleaned += " ";
        prevWasControl = true;
      }
    } else {
      cleaned += value[i];
      prevWasControl = false;
    }
  }
  return cleaned
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Extracts public http(s) URLs from pasted text, filtering out invalid, internal, loopback,
 * and cloud metadata URLs via `validatePublicResearchUrl`, and generates removable
 *「网页资料」capsules.
 */
export function extractUrlsFromText(
  text: string,
  maxUrls: number = MAX_EXTRACTED_URLS,
): readonly ExtractedUrlCapsule[] {
  if (typeof text !== "string" || text.trim().length === 0 || maxUrls <= 0) {
    return [];
  }

  const seenUrls = new Set<string>();
  const capsules: ExtractedUrlCapsule[] = [];
  const matches = text.match(URL_CANDIDATE_REGEX) ?? [];

  for (const rawMatch of matches) {
    if (capsules.length >= maxUrls) {
      break;
    }
    const candidate = stripTrailingPunctuationPreservingBalancedParens(rawMatch);
    if (candidate.length === 0) {
      continue;
    }
    const check = validatePublicResearchUrl(candidate);
    if (!check.ok || seenUrls.has(check.url)) {
      continue;
    }
    seenUrls.add(check.url);

    const displayHost = check.hostname.replace(/^www\./, "");
    capsules.push({
      id: `url-${stableShortHash(check.url)}`,
      kind: "url",
      url: check.url,
      hostname: displayHost,
      label: `网页资料 · ${displayHost}`,
    });
  }

  return capsules;
}

/**
 * Auto-collapses pasted long text exceeding `1_500` characters into an 「已附资料 · N 字」
 * attachment summary so chat bubbles stay clean and compact.
 */
export function buildLongTextAttachment(
  text: string,
  options: BuildLongTextAttachmentOptions = {},
): AttachedSourceItem | null {
  if (typeof text !== "string") {
    return null;
  }
  const threshold = options.thresholdChars ?? LONG_TEXT_ATTACHMENT_THRESHOLD_CHARS;
  const maxChars = options.maxChars ?? MAX_INGEST_FILE_CHARS;
  const cleaned = sanitizeControlCharsKeepingWhitespace(text);

  if (cleaned.length <= threshold) {
    return null;
  }

  const originalCharCount = cleaned.length;
  const truncated = originalCharCount > maxChars;
  const content = truncated ? clampUtf16Safe(cleaned, maxChars) : cleaned;
  const title = options.title?.trim() || deriveTitleFromText(content, "粘贴的长文资料");

  return {
    id: `text-${stableShortHash(`${title}:${originalCharCount}:${content.slice(0, 64)}`)}`,
    kind: "long_text",
    title,
    label: `已附资料 · ${originalCharCount} 字`,
    content,
    charCount: originalCharCount,
    truncated,
  };
}

/**
 * Validates, normalizes, and size-caps a dragged/selected `.md` / `.markdown` / `.txt` file
 * to prevent memory spikes while preserving clean Markdown structure.
 */
export function ingestMarkdownOrTextFile(
  file: IngestFileInput,
  options: { readonly maxChars?: number } = {},
): IngestFileResult {
  const rawName = typeof file.name === "string" ? file.name.trim() : "";
  if (rawName.length === 0) {
    return { ok: false, error: "文件名不能为空" };
  }

  // Strip directory path segments if present.
  const baseName = rawName.split(/[\\/]/).pop()?.trim() ?? rawName;
  const lowerName = baseName.toLowerCase();
  const hasAllowedExtension = ALLOWED_INGEST_FILE_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  if (!hasAllowedExtension) {
    return {
      ok: false,
      error: `不支持的文件类型 "${baseName}"，仅支持 .md、.markdown 或 .txt 文本资料`,
    };
  }

  if (typeof file.text !== "string") {
    return { ok: false, error: "文件内容必须是文本字符串" };
  }

  const maxChars = Math.max(256, Math.floor(options.maxChars ?? MAX_INGEST_FILE_CHARS));
  const cleaned = sanitizeControlCharsKeepingWhitespace(file.text);
  if (cleaned.length === 0) {
    return { ok: false, error: `文件 "${baseName}" 内容为空` };
  }

  const originalCharCount = cleaned.length;
  const truncated = originalCharCount > maxChars;
  const content = truncated ? clampUtf16Safe(cleaned, maxChars) : cleaned;

  const headingMatch = lowerName.endsWith(".txt") ? null : content.match(/^#\s+(.+)$/m);
  const nameWithoutExt = baseName.replace(/\.(?:md|markdown|txt)$/i, "") || baseName;
  const title = headingMatch?.[1]?.trim()
    ? clampUtf16Safe(headingMatch[1].trim(), 64)
    : clampUtf16Safe(nameWithoutExt, 64);

  return {
    ok: true,
    attachment: {
      id: `file-${stableShortHash(`${baseName}:${originalCharCount}:${content.slice(0, 64)}`)}`,
      kind: "file",
      title,
      label: `${baseName} · ${originalCharCount} 字`,
      content,
      charCount: originalCharCount,
      truncated,
    },
  };
}

/**
 * Safely wraps attached sources inside `<attached_source>` tags with full attribute escaping
 * and `escapePromptControlTags` protection against Prompt Injection.
 */
export function formatAttachedSourcesForPrompt(
  attachments: readonly (AttachedSourceItem | ExploreAttachedSource)[],
  options: FormatAttachedSourcesOptions = {},
): string {
  if (attachments.length === 0) {
    return "";
  }
  const maxCharsPerSource = Math.max(
    256,
    Math.floor(options.maxCharsPerSource ?? DEFAULT_MAX_PROMPT_SOURCE_CHARS),
  );

  const blocks: string[] = [];
  for (const item of attachments) {
    const safeTitle = escapePromptAttributeValue(item.title || "Attached Source");
    const safeUrlAttr = item.url ? ` url="${escapePromptAttributeValue(item.url)}"` : "";
    const kindAttr =
      "kind" in item && typeof item.kind === "string"
        ? ` kind="${escapePromptAttributeValue(item.kind)}"`
        : "";

    const rawContent = item.content ?? "";
    const needsTruncate = rawContent.length > maxCharsPerSource;
    const bounded = needsTruncate ? clampUtf16Safe(rawContent, maxCharsPerSource) : rawContent;
    const escapedBody = escapePromptControlTags(bounded);
    const suffix = needsTruncate ? "\n[Note: attached source truncated to prompt budget]" : "";

    blocks.push(
      `<attached_source title="${safeTitle}"${kindAttr}${safeUrlAttr}>\n${escapedBody}${suffix}\n</attached_source>`,
    );
  }

  return blocks.join("\n\n");
}
