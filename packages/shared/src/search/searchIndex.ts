import type { CanvasNode, CanvasNodeKind, Workspace } from "../schema/domain.js";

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
  readonly fields: readonly IndexedField[];
  readonly combinedLower: string;
  readonly updatedAt: number;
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

function findMatchRanges(text: string, tokens: readonly string[]): TextMatchRange[] {
  if (text.length === 0 || tokens.length === 0) {
    return [];
  }
  const lower = text.toLowerCase();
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
      rawRanges.push({ start: idx, end: idx + token.length });
      from = idx + token.length;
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
  text: string,
  tokens: readonly string[],
  maxChars: number,
): { readonly snippet: string; readonly ranges: readonly TextMatchRange[] } {
  const clean = normalizeWhitespace(text);
  if (clean.length === 0) {
    return { snippet: "", ranges: [] };
  }
  const budget = Math.max(16, Math.floor(maxChars));
  if (clean.length <= budget) {
    return { snippet: clean, ranges: findMatchRanges(clean, tokens) };
  }

  const allRanges = findMatchRanges(clean, tokens);
  const firstMatch = allRanges[0];
  if (!firstMatch) {
    return { snippet: `${clean.slice(0, budget - 1)}…`, ranges: [] };
  }

  const matchLen = firstMatch.end - firstMatch.start;
  const contextBefore = Math.max(12, Math.floor((budget - matchLen) * 0.35));
  let start = Math.max(0, firstMatch.start - contextBefore);
  let end = Math.min(clean.length, start + budget);
  if (end - start < budget && start > 0) {
    start = Math.max(0, end - budget);
  }

  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  const sliceMax = Math.max(1, budget - prefix.length - suffix.length);
  if (end - start > sliceMax) {
    end = start + sliceMax;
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
      const cell = (row.cells[col.id] ?? "").trim();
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
    const title = normalizeWhitespace(ws.title) || ws.id;
    documents.push({
      id: ws.id,
      entity: "workspace",
      kind: "workspace",
      workspaceId: ws.id,
      workspaceTitle: title,
      title,
      titleLower: title.toLowerCase(),
      fallbackSnippet: summaryField?.raw ?? "",
      fields,
      combinedLower: fields.map((f) => f.lower).join("\n"),
      updatedAt: ws.updatedAt,
    });
  }

  for (const node of input.nodes) {
    if (node.deletedAt !== null || deletedWorkspaceIds.has(node.workspaceId)) {
      continue;
    }
    const workspaceTitle = activeWorkspacesById.get(node.workspaceId)?.title ?? node.workspaceId;
    const displayTitle =
      normalizeWhitespace(node.title) ||
      (node.kind === "ai_branch" ? normalizeWhitespace(node.prompt) : "") ||
      node.id;

    const fields: IndexedField[] = [];
    const pushField = (name: SearchMatchedField, value: string | undefined) => {
      if (!value) {
        return;
      }
      const field = makeField(name, value);
      if (field) {
        fields.push(field);
      }
    };

    pushField("title", node.title);
    if (node.kind === "ai_branch") {
      pushField("prompt", node.prompt);
      if (node.aiMeta.keyPoints && node.aiMeta.keyPoints.length > 0) {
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

    const fallbackSnippet =
      fields.find((f) => f.name !== "title")?.raw ?? normalizeWhitespace(node.summary);

    documents.push({
      id: node.id,
      entity: "node",
      kind: node.kind,
      workspaceId: node.workspaceId,
      workspaceTitle: normalizeWhitespace(workspaceTitle) || node.workspaceId,
      title: displayTitle,
      titleLower: displayTitle.toLowerCase(),
      fallbackSnippet,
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
        options.limit !== undefined && Number.isFinite(options.limit) && options.limit >= 0
          ? Math.floor(options.limit)
          : DEFAULT_SEARCH_LIMIT;
      if (limit === 0) {
        return [];
      }

      const snippetMaxChars = options.snippetMaxChars ?? DEFAULT_SNIPPET_MAX_CHARS;
      const allowedKinds =
        options.kinds && options.kinds.length > 0 ? new Set<SearchTargetKind>(options.kinds) : null;

      const hits: SearchDocumentHit[] = [];

      for (const doc of documents) {
        if (options.workspaceId !== undefined && doc.workspaceId !== options.workspaceId) {
          continue;
        }
        if (allowedKinds !== null && !allowedKinds.has(doc.kind)) {
          continue;
        }

        // Fast reject: every token must appear somewhere in the indexed document text.
        let allTokensPresent = true;
        for (const token of tokens) {
          if (!doc.combinedLower.includes(token)) {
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

        for (const field of doc.fields) {
          let fieldMatchCount = 0;
          let earliestIdx = Number.POSITIVE_INFINITY;
          for (const token of tokens) {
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

          let fieldScore = field.weight * (fieldMatchCount / tokens.length);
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

        // Prioritize active workspace hits when requested (Designer spec §2).
        if (
          options.activeWorkspaceId !== undefined &&
          doc.workspaceId === options.activeWorkspaceId
        ) {
          score += 500;
        }

        const highlightTerms = tokens.length > 1 ? [fullLower, ...tokens] : tokens;
        const titleRanges = findMatchRanges(doc.title, highlightTerms);
        const snippetSourceField = bestNonTitleField ?? bestField;
        const snippetSourceText =
          snippetSourceField.name === "title" && doc.fallbackSnippet.length > 0
            ? doc.fallbackSnippet
            : snippetSourceField.raw;
        const { snippet, ranges: snippetRanges } = buildHighlightedSnippet(
          snippetSourceText,
          highlightTerms,
          snippetMaxChars,
        );

        hits.push({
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
          score,
          updatedAt: doc.updatedAt,
        });
      }

      hits.sort((a, b) => {
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        if (b.updatedAt !== a.updatedAt) {
          return b.updatedAt - a.updatedAt;
        }
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

      return hits.slice(0, limit);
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
