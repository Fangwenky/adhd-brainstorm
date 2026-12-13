import { fitTableDataToByteCap, parseMarkdownTable, type TableData } from "@adhd-brainstorm/shared";

export { fitTableDataToByteCap };

/**
 * Strips an outer Markdown fenced code block wrapper (e.g. ```` ```markdown ... ``` ```` or
 * `~~~ ... ~~~`, including incomplete/unclosed fences during live streaming) around an AI table.
 */
export function stripOuterCodeFence(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");

  let startIdx = 0;
  while (startIdx < lines.length && (lines[startIdx] ?? "").trim().length === 0) {
    startIdx += 1;
  }
  if (startIdx >= lines.length) {
    return normalized;
  }

  const firstTrimmed = (lines[startIdx] ?? "").trim();
  const openMatch = firstTrimmed.match(/^(`{3,}|~{3,})([^\n]*)$/);
  if (!openMatch?.[1]) {
    return normalized;
  }
  const fenceMarker = openMatch[1];
  const fenceChar = fenceMarker[0];
  const fenceLen = fenceMarker.length;
  const info = openMatch[2] ?? "";
  // CommonMark: backtick fence info string cannot contain backticks (excludes inline ```code```).
  if (fenceChar === "`" && info.includes("`")) {
    return normalized;
  }

  // Find optional matching closing fence line scanning from the end.
  let endIdx = lines.length;
  for (let i = lines.length - 1; i > startIdx; i -= 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.length === 0) {
      continue;
    }
    const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/);
    if (
      closeMatch &&
      closeMatch[1] !== undefined &&
      closeMatch[1][0] === fenceChar &&
      closeMatch[1].length >= fenceLen
    ) {
      endIdx = i;
    }
    break;
  }

  return lines.slice(startIdx + 1, endIdx).join("\n");
}

/**
 * Extracts inner text of fenced code blocks when an LLM includes explanatory prose around a fenced table.
 */
function extractFencedCodeBlocks(raw: string): string[] {
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;
  let current: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (fenceChar !== null) {
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/);
      if (
        closeMatch &&
        closeMatch[1] !== undefined &&
        closeMatch[1][0] === fenceChar &&
        closeMatch[1].length >= fenceLen
      ) {
        blocks.push(current.join("\n"));
        current = [];
        fenceChar = null;
        fenceLen = 0;
      } else {
        current.push(line);
      }
      continue;
    }

    const openMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (openMatch && openMatch[1] !== undefined) {
      const marker = openMatch[1];
      const ch = marker[0] as "`" | "~";
      const info = openMatch[2] ?? "";
      if (!(ch === "`" && info.includes("`"))) {
        fenceChar = ch;
        fenceLen = marker.length;
        current = [];
      }
    }
  }

  // Include an unclosed trailing fence block (common during incremental streaming).
  if (fenceChar !== null && current.length > 0) {
    blocks.push(current.join("\n"));
  }

  return blocks;
}

/**
 * Parses an AI-generated Markdown pipe table (stripping outer/inline code fences like
 * ```` ```markdown ... ``` ````) and enforces the strict 256 KiB UTF-8 `table_json` byte cap.
 */
export function parseAiTableMarkdown(raw: string): TableData | null {
  const unwrapped = stripOuterCodeFence(raw);
  const direct = parseMarkdownTable(unwrapped);
  if (direct && direct.columns.length > 0) {
    return fitTableDataToByteCap(direct);
  }

  for (const block of extractFencedCodeBlocks(raw)) {
    const parsed = parseMarkdownTable(block);
    if (parsed && parsed.columns.length > 0) {
      return fitTableDataToByteCap(parsed);
    }
  }

  return null;
}
