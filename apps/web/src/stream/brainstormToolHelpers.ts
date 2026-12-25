import {
  type CanvasNode,
  clampUtf16Safe,
  type ExploreClarifyOption,
  type ExploreClarifyQuestion,
  type ExploreProgressSourceDomain,
  type FetchUrlArgs,
  type GraphOp,
  normalizeNodeIdAlias,
  type ResearchSearchResultItem,
  validateAndNormalizeGraphOp,
  validatePublicResearchUrl,
  type WebSearchArgs,
} from "@adhd-brainstorm/shared";
import type {
  ResearchFetchClientResult,
  ResearchSearchResponse,
} from "../research/researchClient.js";

const SPATIAL_INTENT_PATTERN =
  /布局|排版|排布|重排|整理|对齐|并排|横排|竖排|网格|宫格|左边|左侧|右边|右侧|上方|下方|顶部|底部|左上|右上|左下|右下|紧凑|宽松|间距|分区|挪到|移到|放到|归拢|平衡|layout|arrange|align|grid|row|column|left|right|above|below|compact|spacious|organize|rearrange|move/i;

const FORBIDDEN_IDS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Returns `true` when the user prompt expresses spatial arrangement or layout intent,
 * enabling compact `<spatial_summary>` injection on the initial turn without wasting tokens
 * on ordinary non-spatial turns.
 */
export function isSpatialIntentPrompt(userMessage: string): boolean {
  return SPATIAL_INTENT_PATTERN.test(userMessage);
}

/**
 * Executes `worker` over `items` with strict concurrency `<= maxConcurrency` while preserving
 * the exact original input ordering in the returned array.
 */
export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  maxConcurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return [];
  }
  const safeConcurrency =
    typeof maxConcurrency === "number" && Number.isFinite(maxConcurrency) && maxConcurrency >= 1
      ? Math.floor(maxConcurrency)
      : 1;
  const limit = Math.max(1, Math.min(items.length, safeConcurrency));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      const current = nextIndex;
      if (current >= items.length) {
        return;
      }
      nextIndex += 1;
      results[current] = await worker(items[current] as T, current);
    }
  };

  const runners: Promise<void>[] = [];
  for (let i = 0; i < limit; i += 1) {
    runners.push(runWorker());
  }
  await Promise.all(runners);
  return results;
}

/**
 * Converts a native tool call (`create_node`, `update_node`, `delete_node`, `reparent_node`,
 * `connect_nodes`, `convert_node_kind`) into a validated `GraphOp`.
 */
export function convertGraphToolArgsToOp(
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): { readonly ok: true; readonly op: GraphOp } | { readonly ok: false; readonly error: string } {
  const payload: Record<string, unknown> = {
    ...args,
    op: toolName,
  };
  const validated = validateAndNormalizeGraphOp(payload);
  if (!validated.ok) {
    return { ok: false, error: validated.detail };
  }
  return { ok: true, op: validated.op };
}

/**
 * Safely parses and validates `ask_user` tool arguments into 1–3 structured `ExploreClarifyQuestion`s.
 */
export function parseAskUserToolArgs(
  args: Readonly<Record<string, unknown>>,
): { readonly summary?: string; readonly questions: readonly ExploreClarifyQuestion[] } | null {
  if (!Array.isArray(args.questions)) {
    return null;
  }
  const questions: ExploreClarifyQuestion[] = [];
  const seenIds = new Set<string>();

  for (const rawQuestion of args.questions) {
    if (questions.length >= 3) {
      break;
    }
    if (!isPlainRecord(rawQuestion)) {
      continue;
    }
    const id = typeof rawQuestion.id === "string" ? rawQuestion.id.trim() : "";
    const questionText =
      typeof rawQuestion.question === "string" ? rawQuestion.question.trim() : "";
    if (id.length === 0 || FORBIDDEN_IDS.has(id) || questionText.length === 0 || seenIds.has(id)) {
      continue;
    }
    if (!Array.isArray(rawQuestion.options)) {
      continue;
    }
    const options: ExploreClarifyOption[] = [];
    const seenValues = new Set<string>();
    for (const rawOpt of rawQuestion.options) {
      if (options.length >= 6) {
        break;
      }
      if (!isPlainRecord(rawOpt)) {
        continue;
      }
      const label = typeof rawOpt.label === "string" ? rawOpt.label.trim() : "";
      const value = typeof rawOpt.value === "string" ? rawOpt.value.trim() : "";
      if (label.length === 0 || value.length === 0 || seenValues.has(value)) {
        continue;
      }
      seenValues.add(value);
      options.push({
        label,
        value,
        ...(rawOpt.recommended === true ? { recommended: true } : {}),
      });
    }
    if (options.length === 0) {
      continue;
    }
    seenIds.add(id);
    questions.push({
      id,
      question: questionText,
      options,
      ...(typeof rawQuestion.allowCustom === "boolean"
        ? { allowCustom: rawQuestion.allowCustom }
        : {}),
      ...(typeof rawQuestion.multiSelect === "boolean"
        ? { multiSelect: rawQuestion.multiSelect }
        : {}),
    });
  }

  if (questions.length === 0) {
    return null;
  }

  const summary =
    typeof args.summary === "string" && args.summary.trim().length > 0
      ? args.summary.trim()
      : undefined;
  return {
    ...(summary !== undefined ? { summary } : {}),
    questions,
  };
}

/**
 * Resolves a node identifier (alias `N1`, same-turn `tempId`, real node ID, or unique title)
 * against the active non-deleted canvas nodes.
 */
export function resolveActiveNodeReference(
  rawId: string,
  aliasToRealId: Readonly<Record<string, string>>,
  tempIdMap: Readonly<Record<string, string>>,
  activeNodeById: ReadonlyMap<string, CanvasNode>,
): string | null {
  const trimmed = rawId.trim();
  if (trimmed.length === 0 || FORBIDDEN_IDS.has(trimmed)) {
    return null;
  }
  const isActiveNode = (id: string): boolean => {
    const node = activeNodeById.get(id);
    return node !== undefined && node.deletedAt === null;
  };
  const candidates = [trimmed];
  const normalized = normalizeNodeIdAlias(trimmed);
  if (normalized.length > 0 && normalized !== trimmed && !FORBIDDEN_IDS.has(normalized)) {
    candidates.push(normalized);
  }

  for (const key of candidates) {
    if (Object.hasOwn(tempIdMap, key)) {
      const real = tempIdMap[key];
      if (real && isActiveNode(real)) {
        return real;
      }
    }
    if (Object.hasOwn(aliasToRealId, key)) {
      const real = aliasToRealId[key];
      if (real && isActiveNode(real)) {
        return real;
      }
    }
    if (isActiveNode(key)) {
      return key;
    }
  }

  // Fallback exact unique-title match
  const normalizedTarget = trimmed.replace(/\s+/g, " ").trim();
  let uniqueMatch: string | null = null;
  for (const node of activeNodeById.values()) {
    if (node.deletedAt !== null) {
      continue;
    }
    if (node.title.replace(/\s+/g, " ").trim() === normalizedTarget) {
      if (uniqueMatch !== null) {
        return null;
      }
      uniqueMatch = node.id;
    }
  }
  return uniqueMatch;
}

/**
 * Extracts validated `ExploreProgressSourceDomain` entries from normalized search results.
 */
export function extractDomainsFromSearchResults(
  results: readonly ResearchSearchResultItem[],
): ExploreProgressSourceDomain[] {
  const domains: ExploreProgressSourceDomain[] = [];
  for (const item of results) {
    const check = validatePublicResearchUrl(item.url);
    if (!check.ok) {
      continue;
    }
    const domain = (item.siteName.trim() || check.hostname).replace(/^www\./i, "");
    if (domain.length === 0) {
      continue;
    }
    domains.push({
      domain,
      url: check.url,
      ...(item.title.trim().length > 0 ? { title: item.title.trim() } : {}),
    });
  }
  return domains;
}

/**
 * Deterministic offline Demo web search responder (used ONLY in zero-key Demo mode when no
 * custom `researchRuntime` is injected).
 */
export function buildDemoWebSearchResponse(
  args: WebSearchArgs,
  nowMs: number,
): ResearchSearchResponse {
  const query = args.query.trim() || "knowledge mapping";
  const slug = encodeURIComponent(clampUtf16Safe(query, 48).replace(/\s+/g, "-").toLowerCase());
  const maxResults =
    typeof args.maxResults === "number" && Number.isFinite(args.maxResults)
      ? Math.max(1, Math.min(8, Math.floor(args.maxResults)))
      : 3;

  const catalog: ResearchSearchResultItem[] = [
    {
      title: `${query} · 架构权衡与工程实践指南`,
      url: `https://docs.example.org/guides/${slug}-architecture`,
      siteName: "docs.example.org",
      snippet: `系统对比「${query}」的核心架构模式、一致性边界与性能权衡，总结生产落地最佳实践。`,
      publishedAt: "2026-03-15",
    },
    {
      title: `${query} · 基准评测与选型矩阵`,
      url: `https://research.example.dev/benchmarks/${slug}`,
      siteName: "research.example.dev",
      snippet: `从延迟、复杂度、可维护性与扩展成本四个维度对比主流方案，并标注常见踩坑点。`,
      publishedAt: "2026-02-20",
    },
    {
      title: `${query} · 渐进演进路线与风险清单`,
      url: `https://engineering.example.net/playbooks/${slug}-roadmap`,
      siteName: "engineering.example.net",
      snippet: `提供从轻量原型到生产级演进的分阶段里程碑与回滚验收标准。`,
      publishedAt: "2026-01-18",
    },
  ];

  return {
    ok: true,
    provider: "jina",
    transport: "web_direct",
    query,
    results: catalog.slice(0, maxResults),
    fetchedAt: nowMs,
  };
}

/**
 * Deterministic offline Demo URL fetch responder (used ONLY in zero-key Demo mode when no
 * custom `researchRuntime` is injected).
 */
export function buildDemoFetchUrlResponse(
  args: FetchUrlArgs,
  nowMs: number,
): ResearchFetchClientResult {
  const check = validatePublicResearchUrl(args.url);
  if (!check.ok) {
    return {
      ok: false,
      url: args.url,
      finalUrl: args.url,
      title: "",
      siteName: "",
      content: "",
      truncated: false,
      fetchedAt: nowMs,
      transport: "web_direct",
      code: "SSRF_BLOCKED",
      error: check.error,
    };
  }
  const siteName = check.hostname.replace(/^www\./i, "");
  return {
    ok: true,
    url: check.url,
    finalUrl: check.url,
    title: `参考资料 · ${siteName}`,
    siteName,
    content: [
      `# ${siteName} 精选摘要`,
      "",
      "- 明确核心边界与最小可行架构，先验证关键瓶颈再渐进扩展。",
      "- 对关键决策保持可回滚与可观测指标，避免过早引入运维复杂度。",
    ].join("\n"),
    truncated: false,
    fetchedAt: nowMs,
    transport: "web_direct",
  };
}
