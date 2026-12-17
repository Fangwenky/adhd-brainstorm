import {
  type CanvasNode,
  type CanvasNodeKind,
  isNoteLikeKind,
  type Workspace,
} from "../schema/domain.js";

export type SearchTargetKind = "workspace" | CanvasNodeKind;

export type SearchMatchedField =
  | "title"
  | "summary"
  | "prompt"
  | "content"
  | "keyPoints"
  | "table"
  | "timeline";

export interface TextMatchRange {
  readonly start: number;
  readonly end: number;
}

export interface SearchDocumentHit {
  readonly id: string;
  readonly entity: "workspace" | "node";
  readonly kind: SearchTargetKind;
  readonly workspaceId: string;
  readonly workspaceTitle: string;
  readonly title: string;
  readonly titleRanges: readonly TextMatchRange[];
  readonly snippet: string;
  readonly snippetRanges: readonly TextMatchRange[];
  readonly matchedField: SearchMatchedField;
  readonly snippetField?: SearchMatchedField;
  readonly score: number;
  readonly updatedAt: number;
}

export interface SearchIndexInput {
  readonly workspaces: readonly Workspace[];
  readonly nodes: readonly CanvasNode[];
}

export interface SearchQueryOptions {
  /** Maximum number of results to return (default 20). */
  readonly limit?: number;
  /** Restrict results to a single workspace (and exclude other workspaces). */
  readonly workspaceId?: string;
  /** Prioritize hits in the active workspace without excluding cross-workspace hits. */
  readonly activeWorkspaceId?: string;
  /** Filter by target kinds (`"workspace"` or specific `CanvasNodeKind` values). */
  readonly kinds?: readonly SearchTargetKind[];
  /** Maximum snippet character budget (default 96). */
  readonly snippetMaxChars?: number;
}

export interface SearchIndex {
  readonly size: number;
  search(query: string, options?: SearchQueryOptions): SearchDocumentHit[];
}

interface IndexedField {
  readonly name: SearchMatchedField;
  readonly raw: string;
  readonly lower: string;
  readonly weight: number;
}

interface IndexedDocument {
  readonly id: string;
  readonly entity: "workspace" | "node";
  readonly kind: SearchTargetKind;
  readonly workspaceId: string;
  readonly workspaceTitle: string;
  readonly title: string;
  readonly titleLower: string;
  readonly fallbackSnippet: string;
  readonly fallbackSnippetField: SearchMatchedField | null;
  readonly fields: readonly IndexedField[];
  readonly combinedLower: string;
  readonly updatedAt: number;
}

interface ScoredCandidate {
  readonly doc: IndexedDocument;
  readonly inActiveWorkspace: boolean;
  readonly score: number;
  readonly bestField: IndexedField;
  readonly bestNonTitleField: IndexedField | null;
}

const DEFAULT_SEARCH_LIMIT = 20;
const DEFAULT_SNIPPET_MAX_CHARS = 96;

const FIELD_WEIGHTS: Readonly<Record<SearchMatchedField, number>> = {
  title: 100,
  prompt: 85,
  keyPoints: 75,
  summary: 70,
  table: 60,
  timeline: 60,
  content: 50,
};

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function sliceUtf16Safe(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  if (text.length <= maxChars) {
    return text;
  }
  let end = maxChars;
  if (
    end > 0 &&
    isHighSurrogate(text.charCodeAt(end - 1)) &&
    isLowSurrogate(text.charCodeAt(end))
  ) {
    end -= 1;
  }
  return text.slice(0, end);
}

function tokenizeQuery(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) {
    return [];
  }
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const part of normalized.split(/\s+/)) {
    if (part.length > 0 && !seen.has(part)) {
      seen.add(part);
      unique.push(part);
    }
  }
  return unique;
}

/**
 * Builds an exact `lower -> original` UTF-16 index mapping when case-folding changes string length
 * (e.g. Turkish `İ` `\u0130` lowercasing to 2 UTF-16 code units `i\u0307`).
 */
function buildLowerToOriginalMap(text: string): {
  readonly lower: string;
  readonly startMap: Int32Array;
  readonly endMap: Int32Array;
} {
  const lowerParts: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];

  for (let i = 0; i < text.length; ) {
    const code = text.charCodeAt(i);
    const step =
      isHighSurrogate(code) && i + 1 < text.length && isLowSurrogate(text.charCodeAt(i + 1))
        ? 2
        : 1;
    const origStart = i;
    const origEnd = i + step;
    const lowered = text.slice(origStart, origEnd).toLowerCase();
    lowerParts.push(lowered);
    for (let j = 0; j < lowered.length; j += 1) {
      starts.push(origStart);
      ends.push(origEnd);
    }
    i = origEnd;
  }

  return {
    lower: lowerParts.join(""),
    startMap: Int32Array.from(starts),
    endMap: Int32Array.from(ends),
  };
}

function findMatchRanges(
  text: string,
  tokens: readonly string[],
  preLower?: string,
): TextMatchRange[] {
  if (text.length === 0 || tokens.length === 0) {
    return [];
  }

  const fastLower = preLower ?? text.toLowerCase();
  const hasLengthDrift = fastLower.length !== text.length;
  let lower = fastLower;
  let startMap: Int32Array | null = null;
  let endMap: Int32Array | null = null;

  if (hasLengthDrift) {
    const mapped = buildLowerToOriginalMap(text);
    lower = mapped.lower;
    startMap = mapped.startMap;
    endMap = mapped.endMap;
  }

  const rawRanges: Array<{ start: number; end: number }> = [];

  for (const token of tokens) {
    if (token.length === 0) {
      continue;
    }
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(token, from);
      if (idx === -1) {
        break;
      }
      const lowerEnd = idx + token.length;
      if (startMap !== null && endMap !== null) {
        const origStart = startMap[idx];
        const origEnd = endMap[lowerEnd - 1];
        if (origStart !== undefined && origEnd !== undefined) {
          rawRanges.push({ start: origStart, end: origEnd });
        }
      } else {
        rawRanges.push({ start: idx, end: lowerEnd });
      }
      from = lowerEnd;
    }
  }

  if (rawRanges.length === 0) {
    return [];
  }

  rawRanges.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: TextMatchRange[] = [];
  let current = rawRanges[0];
  if (!current) {
    return [];
  }
  for (let i = 1; i < rawRanges.length; i += 1) {
    const next = rawRanges[i];
    if (!next) {
      continue;
    }
    if (next.start <= current.end) {
      current = { start: current.start, end: Math.max(current.end, next.end) };
    } else {
      merged.push(current);
      current = next;
    }
  }
  merged.push(current);
  return merged;
}

function buildHighlightedSnippet(
  clean: string,
  tokens: readonly string[],
  maxChars: number,
  preLower?: string,
): { readonly snippet: string; readonly ranges: readonly TextMatchRange[] } {
  if (clean.length === 0) {
    return { snippet: "", ranges: [] };
  }
  const budget = Number.isFinite(maxChars)
    ? Math.max(16, Math.floor(maxChars))
    : DEFAULT_SNIPPET_MAX_CHARS;
  if (clean.length <= budget) {
    return { snippet: clean, ranges: findMatchRanges(clean, tokens, preLower) };
  }

  const allRanges = findMatchRanges(clean, tokens, preLower);
  const firstMatch = allRanges[0];
  if (!firstMatch) {
    return { snippet: `${sliceUtf16Safe(clean, budget - 1)}…`, ranges: [] };
  }

  const matchLen = firstMatch.end - firstMatch.start;
  const worstCaseSliceMax = Math.max(1, budget - 2);
  const rawContextBefore = Math.max(12, Math.floor((budget - matchLen) * 0.35));
  const contextBefore = Math.max(0, Math.min(rawContextBefore, worstCaseSliceMax - matchLen));

  let start = Math.max(0, firstMatch.start - contextBefore);
  let end = Math.min(clean.length, start + budget);
  if (end - start < budget && start > 0) {
    start = Math.max(0, end - budget);
  }

  let prefix = start > 0 ? "…" : "";
  let suffix = end < clean.length ? "…" : "";
  let sliceMax = Math.max(1, budget - prefix.length - suffix.length);

  if (end - start > sliceMax) {
    if (suffix === "") {
      // Match is near/at end of text: advance `start` instead of chopping off the trailing match,
      // while clamping `start <= firstMatch.start` so the first match is never pushed off the left edge.
      const candidateStart = Math.max(0, end - sliceMax);
      if (candidateStart <= firstMatch.start) {
        start = candidateStart;
      } else {
        start = Math.min(start, firstMatch.start);
        prefix = start > 0 ? "…" : "";
        suffix = "…";
        sliceMax = Math.max(1, budget - prefix.length - suffix.length);
        end = Math.min(clean.length, start + sliceMax);
        if (end >= clean.length) {
          suffix = "";
        }
      }
    } else {
      end = Math.min(clean.length, start + sliceMax);
    }
  }

  // Never slice in the middle of a UTF-16 surrogate pair at either snippet boundary.
  if (
    start > 0 &&
    isLowSurrogate(clean.charCodeAt(start)) &&
    isHighSurrogate(clean.charCodeAt(start - 1))
  ) {
    start += 1;
  }
  if (
    end > start &&
    end < clean.length &&
    isHighSurrogate(clean.charCodeAt(end - 1)) &&
    isLowSurrogate(clean.charCodeAt(end))
  ) {
    end -= 1;
  }

  const snippet = `${prefix}${clean.slice(start, end)}${suffix}`;
  return {
    snippet,
    ranges: findMatchRanges(snippet, tokens),
  };
}

function buildTableSearchText(node: Extract<CanvasNode, { kind: "table" }>): string {
  const parts: string[] = [];
  if (node.table.caption && node.table.caption.trim().length > 0) {
    parts.push(node.table.caption.trim());
  }
  const headerLabels = node.table.columns
    .map((col) => col.label.trim())
    .filter((label) => label.length > 0);
  if (headerLabels.length > 0) {
    parts.push(headerLabels.join(" | "));
  }
  for (const row of node.table.rows) {
    const rowCells: string[] = [];
    for (const col of node.table.columns) {
      const cell = (Object.hasOwn(row.cells, col.id) ? (row.cells[col.id] ?? "") : "").trim();
      if (cell.length > 0) {
        rowCells.push(cell);
      }
    }
    if (rowCells.length > 0) {
      parts.push(rowCells.join(" · "));
    }
  }
  return parts.join(" / ");
}

function buildTimelineSearchText(node: Extract<CanvasNode, { kind: "timeline_task" }>): string {
  const parts: string[] = [];
  if (node.timeline.description && node.timeline.description.trim().length > 0) {
    parts.push(node.timeline.description.trim());
  }
  if (node.timeline.lane.trim().length > 0 && node.timeline.lane.trim() !== node.title.trim()) {
    parts.push(node.timeline.lane.trim());
  }
  for (const item of node.timeline.items) {
    if (item.title.trim().length > 0) {
      parts.push(item.title.trim());
    }
  }
  return parts.join(" · ");
}

function makeField(name: SearchMatchedField, rawValue: string): IndexedField | null {
  const raw = normalizeWhitespace(rawValue);
  if (raw.length === 0) {
    return null;
  }
  return {
    name,
    raw,
    lower: raw.toLowerCase(),
    weight: FIELD_WEIGHTS[name],
  };
}

/**
 * Builds a pure in-memory zero-dependency search index across active workspaces and canvas nodes.
 * Covers `Workspace.{title,summary}` and `Node.{title,prompt,content,aiMeta.keyPoints,table,timeline}`.
 */
export function createSearchIndex(input: SearchIndexInput): SearchIndex {
  const documents: IndexedDocument[] = [];
  const activeWorkspacesById = new Map<string, Workspace>();
  const deletedWorkspaceIds = new Set<string>();

  for (const ws of input.workspaces) {
    if (ws.deletedAt !== null) {
      deletedWorkspaceIds.add(ws.id);
      continue;
    }
    activeWorkspacesById.set(ws.id, ws);
    const fields: IndexedField[] = [];
    const titleField = makeField("title", ws.title);
    const summaryField = makeField("summary", ws.summary);
    if (titleField) {
      fields.push(titleField);
    }
    if (summaryField) {
      fields.push(summaryField);
    }
    const title = titleField?.raw ?? ws.id;
    documents.push({
      id: ws.id,
      entity: "workspace",
      kind: "workspace",
      workspaceId: ws.id,
      workspaceTitle: title,
      title,
      titleLower: titleField?.lower ?? title.toLowerCase(),
      fallbackSnippet: summaryField?.raw ?? "",
      fallbackSnippetField: summaryField ? "summary" : null,
      fields,
      combinedLower: fields.map((f) => f.lower).join("\n"),
      updatedAt: ws.updatedAt,
    });
  }

  for (const node of input.nodes) {
    if (node.deletedAt !== null || deletedWorkspaceIds.has(node.workspaceId)) {
      continue;
    }
    const activeWs = activeWorkspacesById.get(node.workspaceId);
    const workspaceTitle = activeWs
      ? normalizeWhitespace(activeWs.title) || activeWs.id
      : node.workspaceId;

    const fields: IndexedField[] = [];
    const pushField = (
      name: SearchMatchedField,
      value: string | undefined,
    ): IndexedField | null => {
      if (!value) {
        return null;
      }
      const field = makeField(name, value);
      if (field) {
        fields.push(field);
      }
      return field;
    };

    const titleField = pushField("title", node.title);
    let promptField: IndexedField | null = null;
    if (isNoteLikeKind(node.kind)) {
      promptField = pushField("prompt", node.prompt);
      if (node.aiMeta?.keyPoints && node.aiMeta.keyPoints.length > 0) {
        pushField("keyPoints", node.aiMeta.keyPoints.join(" · "));
      }
    }
    if (node.kind === "table") {
      pushField("table", buildTableSearchText(node));
    }
    if (node.kind === "timeline_task") {
      pushField("timeline", buildTimelineSearchText(node));
    }
    pushField("content", node.content);

    const displayTitle = titleField?.raw ?? promptField?.raw ?? node.id;
    const displayTitleLower = titleField?.lower ?? promptField?.lower ?? displayTitle.toLowerCase();
    const fallbackNonTitleField = fields.find((f) => f.name !== "title") ?? null;
    const normalizedSummary = normalizeWhitespace(node.summary);
    const fallbackSnippet = fallbackNonTitleField?.raw ?? normalizedSummary;
    const fallbackSnippetField: SearchMatchedField | null =
      fallbackNonTitleField?.name ?? (normalizedSummary.length > 0 ? "summary" : null);

    documents.push({
      id: node.id,
      entity: "node",
      kind: node.kind,
      workspaceId: node.workspaceId,
      workspaceTitle,
      title: displayTitle,
      titleLower: displayTitleLower,
      fallbackSnippet,
      fallbackSnippetField,
      fields,
      combinedLower: fields.map((f) => f.lower).join("\n"),
      updatedAt: node.updatedAt,
    });
  }

  return {
    size: documents.length,

    search(query: string, options: SearchQueryOptions = {}): SearchDocumentHit[] {
      const fullLower = normalizeWhitespace(query).toLowerCase();
      const tokens = tokenizeQuery(query);
      if (tokens.length === 0) {
        return [];
      }

      const limit =
        options.limit === undefined || !Number.isFinite(options.limit)
          ? DEFAULT_SEARCH_LIMIT
          : Math.max(0, Math.floor(options.limit));
      if (limit === 0) {
        return [];
      }

      const snippetMaxChars = options.snippetMaxChars ?? DEFAULT_SNIPPET_MAX_CHARS;
      const allowedKinds =
        options.kinds && options.kinds.length > 0 ? new Set<SearchTargetKind>(options.kinds) : null;
      const filterWorkspaceId = options.workspaceId;
      const activeWorkspaceId = options.activeWorkspaceId;
      const tokenCount = tokens.length;

      // Phase 1: Lightweight scan & scoring only — zero snippet building or range generation!
      const candidates: ScoredCandidate[] = [];

      for (let d = 0; d < documents.length; d += 1) {
        const doc = documents[d];
        if (!doc) {
          continue;
        }
        if (filterWorkspaceId !== undefined && doc.workspaceId !== filterWorkspaceId) {
          continue;
        }
        if (allowedKinds !== null && !allowedKinds.has(doc.kind)) {
          continue;
        }

        // Fast reject: every token must appear somewhere in the pre-lowercased document text.
        let allTokensPresent = true;
        for (let t = 0; t < tokenCount; t += 1) {
          const token = tokens[t];
          if (token !== undefined && !doc.combinedLower.includes(token)) {
            allTokensPresent = false;
            break;
          }
        }
        if (!allTokensPresent) {
          continue;
        }

        let score = 0;
        let bestField: IndexedField | null = null;
        let bestFieldScore = -1;
        let bestNonTitleField: IndexedField | null = null;
        let bestNonTitleScore = -1;

        for (let f = 0; f < doc.fields.length; f += 1) {
          const field = doc.fields[f];
          if (!field) {
            continue;
          }
          let fieldMatchCount = 0;
          let earliestIdx = Number.POSITIVE_INFINITY;
          for (let t = 0; t < tokenCount; t += 1) {
            const token = tokens[t];
            if (token === undefined) {
              continue;
            }
            const idx = field.lower.indexOf(token);
            if (idx !== -1) {
              fieldMatchCount += 1;
              if (idx < earliestIdx) {
                earliestIdx = idx;
              }
            }
          }
          if (fieldMatchCount === 0) {
            continue;
          }

          let fieldScore = field.weight * (fieldMatchCount / tokenCount);
          if (field.lower === fullLower) {
            fieldScore += 80;
          } else if (field.lower.startsWith(fullLower)) {
            fieldScore += 40;
          } else if (field.lower.includes(fullLower)) {
            fieldScore += 20;
          }
          // Slight early-position tie-breaker within a field.
          fieldScore += Math.max(0, 10 - Math.min(10, Math.floor(earliestIdx / 12)));

          score += fieldScore;

          if (fieldScore > bestFieldScore) {
            bestFieldScore = fieldScore;
            bestField = field;
          }
          if (field.name !== "title" && fieldScore > bestNonTitleScore) {
            bestNonTitleScore = fieldScore;
            bestNonTitleField = field;
          }
        }

        if (bestField === null) {
          continue;
        }

        const inActiveWorkspace =
          activeWorkspaceId !== undefined && doc.workspaceId === activeWorkspaceId;

        candidates.push({
          doc,
          inActiveWorkspace,
          score,
          bestField,
          bestNonTitleField,
        });
      }

      // Phase 2: Rank with `inActiveWorkspace` as primary sort key, then slice to `limit` BEFORE highlighting!
      candidates.sort((a, b) => {
        if (a.inActiveWorkspace !== b.inActiveWorkspace) {
          return a.inActiveWorkspace ? -1 : 1;
        }
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        if (b.doc.updatedAt !== a.doc.updatedAt) {
          return b.doc.updatedAt - a.doc.updatedAt;
        }
        return a.doc.id < b.doc.id ? -1 : a.doc.id > b.doc.id ? 1 : 0;
      });

      const winners = candidates.length > limit ? candidates.slice(0, limit) : candidates;
      const highlightTerms = tokenCount > 1 ? [fullLower, ...tokens] : tokens;

      // Phase 3: Compute titleRanges and highlighted snippets ONLY for the final `<= limit` winners.
      return winners.map(({ doc, score, bestField, bestNonTitleField }) => {
        const titleRanges = findMatchRanges(doc.title, highlightTerms, doc.titleLower);
        const snippetSourceField = bestNonTitleField ?? bestField;
        const useFallbackSnippet =
          snippetSourceField.name === "title" && doc.fallbackSnippet.length > 0;
        const snippetSourceText = useFallbackSnippet ? doc.fallbackSnippet : snippetSourceField.raw;
        const snippetPreLower = useFallbackSnippet ? undefined : snippetSourceField.lower;
        const snippetField: SearchMatchedField = useFallbackSnippet
          ? (doc.fallbackSnippetField ?? snippetSourceField.name)
          : snippetSourceField.name;
        const { snippet, ranges: snippetRanges } = buildHighlightedSnippet(
          snippetSourceText,
          highlightTerms,
          snippetMaxChars,
          snippetPreLower,
        );

        return {
          id: doc.id,
          entity: doc.entity,
          kind: doc.kind,
          workspaceId: doc.workspaceId,
          workspaceTitle: doc.workspaceTitle,
          title: doc.title,
          titleRanges,
          snippet,
          snippetRanges,
          matchedField: bestField.name,
          snippetField,
          score,
          updatedAt: doc.updatedAt,
        };
      });
    },
  };
}

/**
 * Convenience one-shot search helper over workspaces and canvas nodes.
 */
export function searchWorkspaceGraph(
  input: SearchIndexInput,
  query: string,
  options?: SearchQueryOptions,
): SearchDocumentHit[] {
  return createSearchIndex(input).search(query, options);
}
