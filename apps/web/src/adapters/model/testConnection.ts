import type { AdapterKind } from "@adhd-brainstorm/shared";
import { isNativeRuntime } from "../../platform/index.js";
import { ANTHROPIC_API_VERSION, DEFAULT_ANTHROPIC_BASE_URL } from "./anthropicAdapter.js";
import {
  DEFAULT_WORKER_PROXY_PATH,
  executeNativeStreamHttpAsResponse,
  isRemoteHttpsProxyEligible,
  NATIVE_PROXY_UNCONNECTED_ERROR_MESSAGE,
  normalizeBaseUrl,
  type ProxyStreamEnvelope,
} from "./common.js";
import { DEFAULT_GEMINI_BASE_URL } from "./geminiAdapter.js";
import { DEFAULT_OPENAI_BASE_URL } from "./openaiCompatAdapter.js";
import { OPENROUTER_API_BASE_URL } from "./openRouterOAuth.js";

export type ModelTestAdapterKind = Exclude<AdapterKind, "local_cli">;

export type ModelConnectionPath = "direct" | "proxy" | "direct_fallback_proxy";

export const MODEL_TEST_TIMEOUT_MS = 15_000;
const MAX_TEST_RESPONSE_SUMMARY_CHARS = 240;

export interface TestModelConnectionInput {
  readonly adapterKind: ModelTestAdapterKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly useProxy: boolean;
  readonly proxyUrl?: string | null;
  readonly fallbackProxyUrl?: string | null;
  readonly authToken?: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export type ModelConnectionTestResult =
  | {
      readonly status: "connected";
      readonly latencyMs: number;
      readonly model: string;
      readonly targetUrl: string;
      readonly hostname: string;
      readonly path: ModelConnectionPath;
      readonly pathLabel: string;
    }
  | {
      readonly status: "failed";
      readonly httpStatus?: number;
      readonly targetUrl: string;
      readonly hostname: string;
      readonly path: ModelConnectionPath;
      readonly pathLabel: string;
      readonly responseSummary: string;
      readonly detailsText: string;
    }
  | {
      readonly status: "timeout";
      readonly timeoutSec: number;
      readonly targetUrl: string;
      readonly hostname: string;
      readonly path: ModelConnectionPath;
      readonly pathLabel: string;
      readonly hint: string;
      readonly detailsText: string;
    }
  | {
      readonly status: "aborted";
    };

function maskSingleSecretValue(secret: string): string {
  const trimmed = secret.trim();
  if (/^sk-/i.test(trimmed) && trimmed.length >= 11) {
    return `sk-…${trimmed.slice(-4)}`;
  }
  return "[REDACTED]";
}

const GENERIC_SK_KEY_RE = /\bsk-[A-Za-z0-9_-]{4,}\b/gi;
const SENSITIVE_QUERY_PARAM_RE =
  /^(?:api[_-]?key|key|token|access[_-]?token|auth|secret|password|passwd|pwd)$/i;
const URL_WITH_AUTHORITY_RE = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;
const RAW_URL_AUTHORITY_CREDENTIALS_RE = /((?:[a-z][a-z0-9+.-]*:)?\/\/)[^/\r\n?#]+@/gi;
const RAW_URL_AUTHORITY_CREDENTIALS_EXTRACT_RE = /^((?:[a-z][a-z0-9+.-]*:)?\/\/)([^/\r\n?#]+)@/i;
const RAW_URL_SCHEMELESS_CREDENTIALS_RE = /^[^/\s?#]+@/;
const RAW_URL_SCHEMELESS_CREDENTIALS_EXTRACT_RE = /^([^/\s?#]+)@/;
const RAW_URL_SENSITIVE_QUERY_RE =
  /([?&])(api[_-]?key|key|token|access[_-]?token|auth|secret|password|passwd|pwd)=([^&#\s]*)/gi;

/**
 * Masks all known API keys and any echoed `sk-*` keys in error payloads / clipboard details:
 * - `sk-*` secrets become `sk-…<last4>`
 * - arbitrary non-`sk-` tokens (and URL-encoded forms) become `[REDACTED]`
 */
export function maskApiKeyInText(
  text: string,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  let out = text;

  const replacementPairs: Array<{ readonly token: string; readonly masked: string }> = [];
  const seen = new Set<string>();

  for (const rawSecret of secrets) {
    if (!rawSecret || rawSecret.length === 0) {
      continue;
    }
    const trimmed = rawSecret.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const masked = maskSingleSecretValue(trimmed);
    const variants = [
      rawSecret,
      trimmed,
      encodeURIComponent(rawSecret),
      encodeURIComponent(trimmed),
    ];
    for (const variant of variants) {
      if (variant.length > 0 && !seen.has(variant)) {
        seen.add(variant);
        replacementPairs.push({ token: variant, masked });
      }
    }
  }

  // Replace longest tokens first so partial fragments never survive.
  replacementPairs.sort((a, b) => b.token.length - a.token.length);
  for (const { token, masked } of replacementPairs) {
    out = out.split(token).join(masked);
  }

  // Catch any echoed `sk-*` key variants (case-insensitive) that differ from the exact raw input.
  out = out.replace(GENERIC_SK_KEY_RE, (match) => {
    if (match.length >= 11) {
      return `sk-…${match.slice(-4)}`;
    }
    return "[REDACTED]";
  });

  return out;
}

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function pushSecretCandidate(out: string[], raw: string): void {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return;
  }
  out.push(trimmed);
  const decoded = safeDecodeUriComponent(trimmed);
  if (decoded !== trimmed && decoded.trim().length > 0) {
    out.push(decoded);
  }
}

function extractUrlEmbeddedSecrets(rawUrl: string): string[] {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return [];
  }
  const extracted: string[] = [];
  let parsedHandled = false;

  if (URL_WITH_AUTHORITY_RE.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== "null") {
        parsedHandled = true;
        if (parsed.username && parsed.password) {
          pushSecretCandidate(extracted, `${parsed.username}:${parsed.password}`);
        }
        if (parsed.username) {
          pushSecretCandidate(extracted, parsed.username);
        }
        if (parsed.password) {
          pushSecretCandidate(extracted, parsed.password);
        }
        for (const [k, v] of parsed.searchParams.entries()) {
          if (SENSITIVE_QUERY_PARAM_RE.test(k) && v.trim().length > 0) {
            pushSecretCandidate(extracted, v);
          }
        }
      }
    } catch {
      // Fall through to raw regex extraction below.
    }
  }

  if (!parsedHandled) {
    const authorityMatch = RAW_URL_AUTHORITY_CREDENTIALS_EXTRACT_RE.exec(trimmed);
    const schemelessMatch = authorityMatch
      ? null
      : RAW_URL_SCHEMELESS_CREDENTIALS_EXTRACT_RE.exec(trimmed);
    const userinfo = authorityMatch?.[2] ?? schemelessMatch?.[1] ?? "";
    if (userinfo.length > 0) {
      pushSecretCandidate(extracted, userinfo);
      const colonIdx = userinfo.indexOf(":");
      if (colonIdx !== -1) {
        pushSecretCandidate(extracted, userinfo.slice(0, colonIdx));
        pushSecretCandidate(extracted, userinfo.slice(colonIdx + 1));
      }
    }
    const queryRe = new RegExp(RAW_URL_SENSITIVE_QUERY_RE.source, "gi");
    let queryMatch: RegExpExecArray | null = queryRe.exec(trimmed);
    while (queryMatch !== null) {
      const val = queryMatch[3] ?? "";
      if (val.length > 0) {
        pushSecretCandidate(extracted, val);
      }
      queryMatch = queryRe.exec(trimmed);
    }
  }

  return extracted;
}

/**
 * Strips `user:pass@` URL credentials, redacts sensitive query parameters (`key`, `api_key`, etc.),
 * and masks any known or `sk-*` secrets across both valid and malformed/scheme-less URL strings.
 */
export function sanitizeDisplayUrl(
  rawUrl: string,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  const trimmed = rawUrl.trim();
  let sanitized: string | null = null;

  if (URL_WITH_AUTHORITY_RE.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin !== "null") {
        parsed.username = "";
        parsed.password = "";
        const entries = Array.from(parsed.searchParams.entries());
        const hasSensitiveParam = entries.some(([k]) => SENSITIVE_QUERY_PARAM_RE.test(k));
        if (hasSensitiveParam) {
          const query = entries
            .map(([k, v]) =>
              SENSITIVE_QUERY_PARAM_RE.test(k)
                ? `${encodeURIComponent(k)}=[REDACTED]`
                : `${encodeURIComponent(k)}=${encodeURIComponent(v)}`,
            )
            .join("&");
          sanitized = `${parsed.origin}${parsed.pathname}${query ? `?${query}` : ""}${parsed.hash}`;
        } else {
          sanitized = parsed.toString();
        }
      }
    } catch {
      // Fall through to raw fallback below.
    }
  }

  if (sanitized === null) {
    sanitized = trimmed
      .replace(RAW_URL_AUTHORITY_CREDENTIALS_RE, "$1")
      .replace(RAW_URL_SCHEMELESS_CREDENTIALS_RE, "")
      .replace(RAW_URL_SENSITIVE_QUERY_RE, "$1$2=[REDACTED]");
  }
  return maskApiKeyInText(sanitized, secrets);
}

function truncateUtf16Safe(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  let end = maxChars;
  const lastCode = text.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return `${text.slice(0, end)}…`;
}

export function extractTargetHostname(
  adapterKind: ModelTestAdapterKind,
  rawBaseUrl: string,
): string {
  const fallback =
    adapterKind === "anthropic"
      ? DEFAULT_ANTHROPIC_BASE_URL
      : adapterKind === "gemini"
        ? DEFAULT_GEMINI_BASE_URL
        : adapterKind === "openrouter_oauth"
          ? OPENROUTER_API_BASE_URL
          : DEFAULT_OPENAI_BASE_URL;
  const normalized = normalizeBaseUrl(rawBaseUrl, fallback);
  if (URL_WITH_AUTHORITY_RE.test(normalized)) {
    try {
      const parsed = new URL(normalized);
      if (parsed.origin !== "null" && parsed.host) {
        return parsed.host;
      }
    } catch {
      // Fall through to sanitized URL fallback below.
    }
  }
  return sanitizeDisplayUrl(normalized);
}

export function buildModelProbeRequest(input: {
  readonly adapterKind: ModelTestAdapterKind;
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
}): {
  readonly targetUrl: string;
  readonly hostname: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown>;
} {
  const trimmedKey = input.apiKey.trim();
  const model = input.model.trim();

  if (input.adapterKind === "anthropic") {
    const normalized = normalizeBaseUrl(input.baseUrl, DEFAULT_ANTHROPIC_BASE_URL);
    const targetUrl = normalized.endsWith("/v1/messages")
      ? normalized
      : normalized.endsWith("/v1")
        ? `${normalized}/messages`
        : `${normalized}/v1/messages`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "anthropic-version": ANTHROPIC_API_VERSION,
    };
    if (trimmedKey.length > 0) {
      headers["x-api-key"] = trimmedKey;
    }
    return {
      targetUrl,
      hostname: extractTargetHostname("anthropic", targetUrl),
      headers,
      body: {
        model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
        stream: false,
      },
    };
  }

  if (input.adapterKind === "gemini") {
    const normalized = normalizeBaseUrl(input.baseUrl, DEFAULT_GEMINI_BASE_URL);
    const encodedModel = encodeURIComponent(model);
    const suffix = `/models/${encodedModel}:generateContent`;
    const targetUrl = normalized.endsWith("/v1beta")
      ? `${normalized}${suffix}`
      : `${normalized}/v1beta${suffix}`;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (trimmedKey.length > 0) {
      headers["x-goog-api-key"] = trimmedKey;
    }
    return {
      targetUrl,
      hostname: extractTargetHostname("gemini", targetUrl),
      headers,
      body: {
        contents: [{ role: "user", parts: [{ text: "ping" }] }],
        generationConfig: { maxOutputTokens: 1 },
      },
    };
  }

  const defaultBase =
    input.adapterKind === "openrouter_oauth" ? OPENROUTER_API_BASE_URL : DEFAULT_OPENAI_BASE_URL;
  const normalized = normalizeBaseUrl(input.baseUrl, defaultBase);
  const targetUrl = normalized.endsWith("/chat/completions")
    ? normalized
    : `${normalized}/chat/completions`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (trimmedKey.length > 0) {
    headers.Authorization = `Bearer ${trimmedKey}`;
  }
  return {
    targetUrl,
    hostname: extractTargetHostname(input.adapterKind, targetUrl),
    headers,
    body: {
      model,
      messages: [{ role: "user", content: "ping" }],
      max_tokens: 1,
      stream: false,
    },
  };
}

function formatFailurePathLabel(path: ModelConnectionPath): string {
  switch (path) {
    case "direct":
      return "浏览器直连";
    case "proxy":
      return `Worker 代理 ${DEFAULT_WORKER_PROXY_PATH}`;
    case "direct_fallback_proxy":
      return `浏览器直连失败 → Worker 代理 ${DEFAULT_WORKER_PROXY_PATH}`;
  }
}

function formatSuccessPathLabel(path: ModelConnectionPath): string {
  return path === "direct" ? "浏览器直连" : "经 Worker 代理";
}

function isCrossOriginUrl(url: string): boolean {
  if (url.startsWith("/") && !url.startsWith("//")) {
    return false;
  }
  if (
    typeof window === "undefined" ||
    typeof window.location?.origin !== "string" ||
    window.location.origin === "null" ||
    window.location.origin.trim().length === 0
  ) {
    return /^https?:\/\//i.test(url) || url.startsWith("//");
  }
  try {
    return new URL(url, window.location.origin).origin !== window.location.origin;
  } catch {
    return false;
  }
}

async function fetchProbeViaProxy(
  proxyUrl: string,
  targetUrl: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
  authToken: string | null | undefined,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
): Promise<Response> {
  const proxyHeaders: Record<string, string> = {
    "Content-Type": "application/json",
  };
  const trimmedAuth = authToken?.trim() ?? "";
  if (trimmedAuth.length > 0) {
    proxyHeaders.Authorization = `Bearer ${trimmedAuth}`;
  }
  const envelope: ProxyStreamEnvelope = {
    targetUrl,
    method: "POST",
    headers,
    body,
  };
  return fetchImpl(proxyUrl, {
    method: "POST",
    headers: proxyHeaders,
    body: JSON.stringify(envelope),
    credentials: trimmedAuth.length > 0 || isCrossOriginUrl(proxyUrl) ? "omit" : "include",
    signal,
  });
}

function isAbortLikeError(err: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

/**
 * Executes a real minimal model connectivity probe using the exact same direct / Worker proxy
 * transport and transparent CORS fallback as live streaming inference, with a strict 15s timeout
 * and fail-closed API key masking across all displayed text and clipboard details.
 */
export async function testModelConnection(
  input: TestModelConnectionInput,
): Promise<ModelConnectionTestResult> {
  const fetchImpl =
    input.fetchImpl ?? ((resource: RequestInfo | URL, init?: RequestInit) => fetch(resource, init));
  const timeoutMs = input.timeoutMs ?? MODEL_TEST_TIMEOUT_MS;
  const timeoutSec = Math.max(1, Math.round(timeoutMs / 1000));
  const probe = buildModelProbeRequest(input);
  const secrets = [
    input.apiKey,
    input.authToken,
    ...extractUrlEmbeddedSecrets(input.baseUrl),
    ...extractUrlEmbeddedSecrets(probe.targetUrl),
  ];
  const maskedTargetUrl = sanitizeDisplayUrl(probe.targetUrl, secrets);

  if (input.signal?.aborted) {
    return { status: "aborted" };
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort();
  };
  input.signal?.addEventListener("abort", onExternalAbort, { once: true });

  const timeoutHandle = setTimeout(() => {
    if (!input.signal?.aborted) {
      timedOut = true;
      controller.abort();
    }
  }, timeoutMs);

  const startedAt = performance.now();
  const explicitProxyUrl = input.useProxy
    ? input.proxyUrl?.trim() || (isNativeRuntime() ? null : DEFAULT_WORKER_PROXY_PATH)
    : null;
  const useNativeDirectStream =
    !input.useProxy && input.fetchImpl === undefined && isNativeRuntime();
  let path: ModelConnectionPath = input.useProxy ? "proxy" : "direct";

  const makeTimeoutResult = (): ModelConnectionTestResult => {
    const pathLabel = formatFailurePathLabel(path);
    const hint = "检查 Base URL 或网络";
    const detailsText = maskApiKeyInText(
      [
        `超时 · ${timeoutSec} 秒没有响应`,
        `请求  POST ${maskedTargetUrl}`,
        `路径  ${pathLabel}`,
        `提示  ${hint}`,
      ].join("\n"),
      secrets,
    );
    return {
      status: "timeout",
      timeoutSec,
      targetUrl: maskedTargetUrl,
      hostname: probe.hostname,
      path,
      pathLabel,
      hint,
      detailsText,
    };
  };

  const makeFailedResult = (rawSummary: string, httpStatus?: number): ModelConnectionTestResult => {
    const pathLabel = formatFailurePathLabel(path);
    const maskedRaw = maskApiKeyInText(rawSummary.trim(), secrets);
    const responseSummary =
      maskedRaw.length > 0
        ? truncateUtf16Safe(maskedRaw, MAX_TEST_RESPONSE_SUMMARY_CHARS)
        : httpStatus !== undefined
          ? `HTTP ${httpStatus}`
          : "网络请求失败";
    const headline = httpStatus !== undefined ? `连接失败 · HTTP ${httpStatus}` : "连接失败";
    const detailsText = maskApiKeyInText(
      [
        headline,
        `请求  POST ${maskedTargetUrl}`,
        `路径  ${pathLabel}`,
        `响应  ${responseSummary}`,
      ].join("\n"),
      secrets,
    );
    return {
      status: "failed",
      ...(httpStatus !== undefined ? { httpStatus } : {}),
      targetUrl: maskedTargetUrl,
      hostname: probe.hostname,
      path,
      pathLabel,
      responseSummary,
      detailsText,
    };
  };

  try {
    if (input.useProxy && explicitProxyUrl === null) {
      return makeFailedResult(NATIVE_PROXY_UNCONNECTED_ERROR_MESSAGE);
    }

    let response: Response;
    try {
      if (explicitProxyUrl) {
        response = await fetchProbeViaProxy(
          explicitProxyUrl,
          probe.targetUrl,
          probe.headers,
          probe.body,
          input.authToken,
          controller.signal,
          fetchImpl,
        );
      } else if (useNativeDirectStream) {
        response = await executeNativeStreamHttpAsResponse(probe.targetUrl, {
          method: "POST",
          headers: probe.headers,
          body: JSON.stringify(probe.body),
          signal: controller.signal,
        });
      } else {
        response = await fetchImpl(probe.targetUrl, {
          method: "POST",
          headers: probe.headers,
          body: JSON.stringify(probe.body),
          signal: controller.signal,
        });
      }
    } catch (err) {
      if (input.signal?.aborted) {
        return { status: "aborted" };
      }
      if (timedOut) {
        return makeTimeoutResult();
      }
      if (isAbortLikeError(err, controller.signal)) {
        return { status: "aborted" };
      }

      if (explicitProxyUrl || useNativeDirectStream || isNativeRuntime()) {
        const msg = err instanceof Error ? err.message : String(err);
        return makeFailedResult(msg);
      }

      const fallbackProxyUrl =
        typeof input.fallbackProxyUrl === "string" && input.fallbackProxyUrl.trim().length > 0
          ? input.fallbackProxyUrl.trim()
          : null;
      const isOnline = typeof navigator === "undefined" || navigator.onLine !== false;
      const canFallback =
        fallbackProxyUrl !== null &&
        isRemoteHttpsProxyEligible(probe.targetUrl) &&
        isOnline &&
        !controller.signal.aborted;

      if (!canFallback) {
        const msg = err instanceof Error ? err.message : String(err);
        return makeFailedResult(msg);
      }

      path = "direct_fallback_proxy";
      try {
        response = await fetchProbeViaProxy(
          fallbackProxyUrl,
          probe.targetUrl,
          probe.headers,
          probe.body,
          input.authToken,
          controller.signal,
          fetchImpl,
        );
      } catch (fallbackErr) {
        if (input.signal?.aborted) {
          return { status: "aborted" };
        }
        if (timedOut) {
          return makeTimeoutResult();
        }
        if (isAbortLikeError(fallbackErr, controller.signal)) {
          return { status: "aborted" };
        }
        const msg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
        return makeFailedResult(msg);
      }
    }

    if (input.signal?.aborted) {
      await response.body?.cancel().catch(() => {});
      return { status: "aborted" };
    }
    if (timedOut) {
      await response.body?.cancel().catch(() => {});
      return makeTimeoutResult();
    }

    const usedProxy = path !== "direct";
    if (!response.ok) {
      let rawText = "";
      try {
        rawText = await response.text();
      } catch {
        rawText = "";
      }
      if (input.signal?.aborted) {
        return { status: "aborted" };
      }
      if (timedOut) {
        return makeTimeoutResult();
      }
      return makeFailedResult(rawText, response.status);
    }

    const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
    if (contentType.includes("text/html") || contentType.includes("application/xhtml+xml")) {
      await response.body?.cancel().catch(() => {});
      return makeFailedResult(
        usedProxy
          ? "代理返回了 HTML 页面，请检查代理地址配置"
          : "接口返回了 HTML 页面，请检查 Base URL 配置",
        response.status,
      );
    }

    await response.body?.cancel().catch(() => {});
    const latencyMs = Math.max(1, Math.round(performance.now() - startedAt));
    return {
      status: "connected",
      latencyMs,
      model: input.model.trim(),
      targetUrl: maskedTargetUrl,
      hostname: probe.hostname,
      path,
      pathLabel: formatSuccessPathLabel(path),
    };
  } finally {
    clearTimeout(timeoutHandle);
    input.signal?.removeEventListener("abort", onExternalAbort);
  }
}
