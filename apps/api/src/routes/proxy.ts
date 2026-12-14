import { Hono } from "hono";
import { requireOwnerAuth } from "../auth.js";
import { hasJsonContentType } from "../middleware/security.js";
import { validateProxyTargetUrl } from "../ssrf.js";
import type { AppEnv } from "../types.js";

export const ALLOWED_PROXY_REQUEST_HEADERS: ReadonlySet<string> = new Set([
  "accept",
  "anthropic-beta",
  "anthropic-version",
  "authorization",
  "content-type",
  "http-referer",
  "openai-beta",
  "openai-organization",
  "openai-project",
  "user-agent",
  "x-api-key",
  "x-goog-api-key",
  "x-title",
]);

export const DEFAULT_PROXY_USER_AGENT = "adhd-brainstorm/0.3.2";

export const MAX_PROXY_HEADER_COUNT = 32;
export const MAX_PROXY_HEADER_VALUE_LENGTH = 8192;
export const MAX_PROXY_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

const VALID_HEADER_VALUE_REGEX = /^[\t\x20-\x7e]*$/;
const PROXY_CSP_HEADER = "default-src 'none'; sandbox";
const utf8Decoder = new TextDecoder();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type BodyReadResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

async function readRequestTextWithLimit(
  request: Request,
  maxBytes: number,
): Promise<BodyReadResult> {
  const rawContentLength = request.headers.get("content-length");
  if (rawContentLength !== null) {
    const trimmed = rawContentLength.trim();
    if (/^\d+$/.test(trimmed)) {
      const declaredBytes = Number.parseInt(trimmed, 10);
      if (!Number.isSafeInteger(declaredBytes) || declaredBytes > maxBytes) {
        return {
          ok: false,
          status: 413,
          error: `Request body exceeds maximum size of ${maxBytes} bytes`,
        };
      }
    }
  }

  if (!request.body) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value) {
        continue;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // Ignore stream cancellation error when rejecting oversized payload.
        }
        return {
          ok: false,
          status: 413,
          error: `Request body exceeds maximum size of ${maxBytes} bytes`,
        };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "Failed to read request body" };
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: utf8Decoder.decode(combined) };
}

async function cancelBodySafely(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (!body) {
    return;
  }
  try {
    await body.cancel();
  } catch {
    // Ignore cancellation errors on aborted upstream bodies.
  }
}

export function createProxyRoutes(now: () => number, fetchImpl: typeof fetch) {
  const proxy = new Hono<AppEnv>();
  proxy.use("*", requireOwnerAuth(now));

  proxy.post("/stream", async (c) => {
    if (!hasJsonContentType(c.req.raw)) {
      return c.json({ error: "Content-Type must be application/json" }, 415);
    }

    const bodyRead = await readRequestTextWithLimit(c.req.raw, MAX_PROXY_BODY_BYTES);
    if (!bodyRead.ok) {
      return c.json({ error: bodyRead.error }, bodyRead.status);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyRead.text);
    } catch {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }

    if (!isPlainRecord(parsed)) {
      return c.json({ error: "Proxy payload must be a JSON object" }, 400);
    }

    if (parsed.method !== "POST") {
      return c.json({ error: "Only POST method is supported by /api/proxy/stream" }, 400);
    }

    if (typeof parsed.targetUrl !== "string" || parsed.targetUrl.trim().length === 0) {
      return c.json({ error: "targetUrl must be a non-empty string" }, 400);
    }

    const validation = validateProxyTargetUrl(parsed.targetUrl);
    if (!validation.ok) {
      return c.json({ error: validation.reason }, 403);
    }

    const sanitizedHeaders = new Headers();
    if (parsed.headers !== undefined) {
      if (!isPlainRecord(parsed.headers)) {
        return c.json({ error: "headers must be a key-value string map" }, 400);
      }
      const headerEntries = Object.entries(parsed.headers);
      if (headerEntries.length > MAX_PROXY_HEADER_COUNT) {
        return c.json({ error: `Too many headers (maximum ${MAX_PROXY_HEADER_COUNT})` }, 400);
      }
      for (const [rawKey, rawValue] of headerEntries) {
        if (typeof rawValue !== "string") {
          return c.json({ error: "Header values must be strings" }, 400);
        }
        if (rawValue.length > MAX_PROXY_HEADER_VALUE_LENGTH) {
          return c.json(
            { error: `Header value exceeds maximum length of ${MAX_PROXY_HEADER_VALUE_LENGTH}` },
            400,
          );
        }
        if (!VALID_HEADER_VALUE_REGEX.test(rawValue)) {
          return c.json(
            { error: "Header values must contain only printable ASCII or tab characters" },
            400,
          );
        }
        const normalizedKey = rawKey.trim().toLowerCase();
        if (ALLOWED_PROXY_REQUEST_HEADERS.has(normalizedKey)) {
          try {
            sanitizedHeaders.set(normalizedKey, rawValue);
          } catch {
            return c.json({ error: "Invalid header name or value" }, 400);
          }
        }
      }
    }

    let serializedBody: string | undefined;
    if (typeof parsed.body === "string") {
      serializedBody = parsed.body;
    } else if (parsed.body !== undefined && parsed.body !== null) {
      serializedBody = JSON.stringify(parsed.body);
      if (!sanitizedHeaders.has("content-type")) {
        sanitizedHeaders.set("content-type", "application/json");
      }
    }

    if (!sanitizedHeaders.get("user-agent")?.trim()) {
      sanitizedHeaders.set("User-Agent", DEFAULT_PROXY_USER_AGENT);
    }

    const executeUpstreamFetch = (): Promise<Response> =>
      fetchImpl(validation.url.toString(), {
        method: "POST",
        headers: sanitizedHeaders,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        redirect: "manual",
        signal: c.req.raw.signal,
      });

    let upstream: Response;
    try {
      upstream = await executeUpstreamFetch();
      if (upstream.status === 520 && !c.req.raw.signal.aborted) {
        await cancelBodySafely(upstream.body);
        upstream = await executeUpstreamFetch();
      }
    } catch {
      return c.json({ error: "Upstream request failed" }, 502);
    }

    // Block opaqueredirect and all 3xx redirects to prevent redirect-based SSRF into internal networks.
    if (upstream.type === "opaqueredirect" || (upstream.status >= 300 && upstream.status < 400)) {
      await cancelBodySafely(upstream.body);
      return c.json({ error: "Upstream redirects are blocked by SSRF policy" }, 403);
    }

    // Guard abnormal status codes that would throw in `new Response(...)`.
    if (upstream.status < 200 || upstream.status > 599) {
      await cancelBodySafely(upstream.body);
      return c.json({ error: "Invalid upstream response status" }, 502);
    }

    const responseHeaders = new Headers();
    const retryAfter = upstream.headers.get("retry-after");
    if (retryAfter) {
      responseHeaders.set("Retry-After", retryAfter);
    }
    const requestId = upstream.headers.get("x-request-id");
    if (requestId) {
      responseHeaders.set("x-request-id", requestId);
    }

    responseHeaders.set("Cache-Control", "no-store");
    responseHeaders.set("X-Content-Type-Options", "nosniff");
    responseHeaders.set("Referrer-Policy", "no-referrer");
    responseHeaders.set("Content-Security-Policy", PROXY_CSP_HEADER);

    // 204 / 205 responses must carry a null body per Fetch spec.
    if (upstream.status === 204 || upstream.status === 205) {
      await cancelBodySafely(upstream.body);
      return new Response(null, {
        status: upstream.status,
        headers: responseHeaders,
      });
    }

    const contentType = upstream.headers.get("content-type");
    responseHeaders.set("Content-Type", contentType ?? "text/event-stream; charset=utf-8");

    // Pass ReadableStream directly through in memory without buffering the full response.
    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  });

  return proxy;
}
