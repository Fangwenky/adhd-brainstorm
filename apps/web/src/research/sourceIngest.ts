import {
  type ExploreAttachedSource,
  escapePromptControlTags,
  validatePublicResearchUrl,
} from "@adhd-brainstorm/shared";

export const LONG_TEXT_ATTACHMENT_THRESHOLD_CHARS = 1_500;
export const MAX_EXTRACTED_URLS = 8;
export const MAX_INGEST_FILE_BYTES = 2 * 1024 * 1024; // 2 MiB pre-read gate
export const MAX_INGEST_FILE_CHARS = 100_000;
export const DEFAULT_MAX_PROMPT_SOURCE_CHARS = 24_000;
export const MAX_ATTACHMENT_TITLE_CHARS = 128;

const BINARY_PROBE_BYTES = 8_192;
const MAX_STRING_SCAN_WINDOW_CHARS = 256 * 1024;

export const ALLOWED_INGEST_FILE_EXTENSIONS = [".md", ".markdown", ".txt"] as const;

const ALLOWED_INGEST_BLOB_MIMES: ReadonlySet<string> = new Set([
  "",
  "text/plain",
  "text/markdown",
  "text/x-markdown",
  "application/octet-stream",
]);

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

export interface IngestBlobOptions {
  readonly name?: string;
  readonly maxBytes?: number;
  readonly maxChars?: number;
}

export type IngestFileResult =
  | { readonly ok: true; readonly attachment: AttachedSourceItem }
  | { readonly ok: false; readonly error: string };

export interface FormatAttachedSourcesOptions {
  readonly maxCharsPerSource?: number;
}

// Stop URL matching on whitespace, ASCII delimiters, CJK punctuation, and curly quotes / ellipsis.
const URL_CANDIDATE_REGEX =
  /\bhttps?:\/\/[^\s<>"{}|\\^`\u2018-\u201F\u2026\u3000-\u303F\uFF00-\uFFEF]+/gi;
const TRAILING_PUNCTUATION_REGEX = /[.,;:!?'"\u2018-\u201F\u2026，。；：！？、】）》」』]+$/;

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

function normalizePositiveInt(
  raw: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(raw)));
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

function hasBinaryMagicHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength >= 4) {
    // PNG: 89 50 4E 47
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return true;
    }
    // PDF: %PDF
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return true;
    }
    // ZIP/DOCX/JAR: PK\x03\x04
    if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
      return true;
    }
    // ELF: \x7FELF
    if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
      return true;
    }
    // GIF8
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return true;
    }
  }
  if (bytes.byteLength >= 3) {
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return true;
    }
  }
  return false;
}

function looksLikeBinaryBytes(sample: Uint8Array): boolean {
  if (sample.byteLength === 0) {
    return false;
  }
  if (hasBinaryMagicHeader(sample)) {
    return true;
  }
  const inspectLen = Math.min(sample.byteLength, BINARY_PROBE_BYTES);
  let nulCount = 0;
  let controlCount = 0;
  for (let i = 0; i < inspectLen; i += 1) {
    const b = sample[i] ?? 0;
    if (b === 0) {
      nulCount += 1;
      controlCount += 1;
    } else if (b < 0x09 || (b > 0x0d && b < 0x20) || b === 0x7f) {
      controlCount += 1;
    }
  }
  if (nulCount >= 2) {
    return true;
  }
  if (inspectLen >= 32 && controlCount / inspectLen > 0.1) {
    return true;
  }
  return false;
}

function looksLikeBinaryString(text: string): boolean {
  const inspectLen = Math.min(text.length, BINARY_PROBE_BYTES);
  if (inspectLen === 0) {
    return false;
  }
  if (text.startsWith("%PDF-") || text.startsWith("\x7fELF") || text.startsWith("PK\x03\x04")) {
    return true;
  }
  let nulCount = 0;
  let controlCount = 0;
  for (let i = 0; i < inspectLen; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0) {
      nulCount += 1;
      controlCount += 1;
    } else if (code < 0x09 || (code > 0x0d && code < 0x20) || code === 0x7f) {
      controlCount += 1;
    }
  }
  if (nulCount >= 2) {
    return true;
  }
  if (inspectLen >= 32 && controlCount / inspectLen > 0.1) {
    return true;
  }
  return false;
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
  if (typeof text !== "string" || text.trim().length === 0) {
    return [];
  }
  const safeMaxUrls =
    typeof maxUrls === "number" && Number.isFinite(maxUrls)
      ? Math.min(32, Math.max(0, Math.floor(maxUrls)))
      : MAX_EXTRACTED_URLS;
  if (safeMaxUrls <= 0) {
    return [];
  }

  // Bound scan window before running global regex so multi-megabyte pastes stay fast.
  const scanSlice =
    text.length > MAX_STRING_SCAN_WINDOW_CHARS ? text.slice(0, MAX_STRING_SCAN_WINDOW_CHARS) : text;

  const seenUrls = new Set<string>();
  const capsules: ExtractedUrlCapsule[] = [];
  const matches = scanSlice.match(URL_CANDIDATE_REGEX) ?? [];

  for (const rawMatch of matches) {
    if (capsules.length >= safeMaxUrls) {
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
  const threshold = normalizePositiveInt(
    options.thresholdChars,
    LONG_TEXT_ATTACHMENT_THRESHOLD_CHARS,
    1,
    MAX_INGEST_FILE_CHARS,
  );
  const maxChars = normalizePositiveInt(
    options.maxChars,
    MAX_INGEST_FILE_CHARS,
    256,
    MAX_INGEST_FILE_CHARS,
  );

  // Bounded window slice BEFORE running global regex sanitization.
  const scanWindowCap = Math.max(maxChars * 2, MAX_STRING_SCAN_WINDOW_CHARS);
  const wasPreSliced = text.length > scanWindowCap;
  const rawWindow = wasPreSliced ? text.slice(0, scanWindowCap) : text;
  const cleaned = sanitizeControlCharsKeepingWhitespace(rawWindow);
  const originalCharCount = wasPreSliced ? text.trim().length : cleaned.length;

  if (originalCharCount <= threshold) {
    return null;
  }

  const truncated = wasPreSliced || cleaned.length > maxChars;
  const content = cleaned.length > maxChars ? clampUtf16Safe(cleaned, maxChars) : cleaned;
  const rawTitle = options.title?.trim() || deriveTitleFromText(content, "粘贴的长文资料");
  const title = clampUtf16Safe(rawTitle, MAX_ATTACHMENT_TITLE_CHARS);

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
 * Validates, normalizes, and size-caps a `.md` / `.markdown` / `.txt` text payload,
 * rejecting binary payloads disguised with text extensions and slicing huge inputs before regexes.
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

  if (looksLikeBinaryString(file.text)) {
    return {
      ok: false,
      error: `文件 "${baseName}" 包含二进制内容，不支持作为纯文本资料导入`,
    };
  }

  const maxChars = normalizePositiveInt(
    options.maxChars,
    MAX_INGEST_FILE_CHARS,
    256,
    MAX_INGEST_FILE_CHARS,
  );
  const scanWindowCap = Math.max(maxChars * 2, MAX_STRING_SCAN_WINDOW_CHARS);
  const wasPreSliced = file.text.length > scanWindowCap;
  const rawWindow = wasPreSliced ? file.text.slice(0, scanWindowCap) : file.text;

  const cleaned = sanitizeControlCharsKeepingWhitespace(rawWindow);
  if (cleaned.length === 0) {
    return { ok: false, error: `文件 "${baseName}" 内容为空` };
  }

  const originalCharCount = wasPreSliced ? file.text.trim().length : cleaned.length;
  const truncated = wasPreSliced || cleaned.length > maxChars;
  const content = cleaned.length > maxChars ? clampUtf16Safe(cleaned, maxChars) : cleaned;

  const headingMatch = lowerName.endsWith(".txt") ? null : content.match(/^#\s+(.+)$/m);
  const nameWithoutExt = baseName.replace(/\.(?:md|markdown|txt)$/i, "") || baseName;
  const title = headingMatch?.[1]?.trim()
    ? clampUtf16Safe(headingMatch[1].trim(), MAX_ATTACHMENT_TITLE_CHARS)
    : clampUtf16Safe(nameWithoutExt, MAX_ATTACHMENT_TITLE_CHARS);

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
 * Pre-read `Blob`/`File` ingestion gate: checks filename extension, `file.size <= 2 MiB`,
 * MIME type allowlist, and first-8 KiB binary/NUL density BEFORE decoding the entire file
 * into memory, preventing OOM from giant or disguised binary uploads.
 */
export async function ingestMarkdownOrTextBlob(
  file: Blob & { readonly name?: string },
  options: IngestBlobOptions = {},
): Promise<IngestFileResult> {
  const rawName = (options.name ?? file.name ?? "").trim();
  if (rawName.length === 0) {
    return { ok: false, error: "文件名不能为空" };
  }
  const baseName = rawName.split(/[\\/]/).pop()?.trim() ?? rawName;
  const lowerName = baseName.toLowerCase();
  const hasAllowedExtension = ALLOWED_INGEST_FILE_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  if (!hasAllowedExtension) {
    return {
      ok: false,
      error: `不支持的文件类型 "${baseName}"，仅支持 .md、.markdown 或 .txt 文本资料`,
    };
  }

  const maxBytes = normalizePositiveInt(
    options.maxBytes,
    MAX_INGEST_FILE_BYTES,
    1_024,
    MAX_INGEST_FILE_BYTES,
  );
  if (typeof file.size !== "number" || !Number.isFinite(file.size) || file.size < 0) {
    return {
      ok: false,
      error: `文件 "${baseName}" 体积元数据无效，已拒绝导入`,
    };
  }
  if (file.size > maxBytes) {
    const limitLabel =
      maxBytes >= 512 * 1024
        ? `${Number((maxBytes / (1024 * 1024)).toFixed(1)).toString()} MiB`
        : maxBytes >= 1_024
          ? `${Math.round(maxBytes / 1_024)} KiB`
          : `${maxBytes} B`;
    return {
      ok: false,
      error: `文件 "${baseName}" 体积超过上限（最大 ${limitLabel}）`,
    };
  }

  const rawMime =
    typeof file.type === "string" ? (file.type.split(";")[0]?.trim().toLowerCase() ?? "") : "";
  if (rawMime.length > 0 && !ALLOWED_INGEST_BLOB_MIMES.has(rawMime)) {
    return {
      ok: false,
      error: `不支持的文件 MIME 类型 "${rawMime}"，仅支持纯文本或 Markdown 文件`,
    };
  }

  const probeBuf = await file.slice(0, BINARY_PROBE_BYTES).arrayBuffer();
  const probeBytes = new Uint8Array(probeBuf);
  if (looksLikeBinaryBytes(probeBytes)) {
    return {
      ok: false,
      error: `文件 "${baseName}" 检测到二进制特征，已拒绝导入`,
    };
  }

  const text = await file.text();
  return ingestMarkdownOrTextFile(
    { name: baseName, text },
    options.maxChars !== undefined ? { maxChars: options.maxChars } : {},
  );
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
  const maxCharsPerSource = normalizePositiveInt(
    options.maxCharsPerSource,
    DEFAULT_MAX_PROMPT_SOURCE_CHARS,
    256,
    MAX_INGEST_FILE_CHARS,
  );

  const blocks: string[] = [];
  for (const item of attachments) {
    const safeTitle = escapePromptAttributeValue(
      clampUtf16Safe(item.title || "Attached Source", MAX_ATTACHMENT_TITLE_CHARS),
    );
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
