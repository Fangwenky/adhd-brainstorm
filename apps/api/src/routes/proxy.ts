import { Hono } from "hono";
import { requireOwnerAuth } from "../auth.js";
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
  "x-api-key",
  "x-goog-api-key",
  "x-title",
]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function containsHeaderControlChars(value: string): boolean {
  return /[\r\n\0]/.test(value);
}

export function createProxyRoutes(now: () => number, fetchImpl: typeof fetch) {
  const proxy = new Hono<AppEnv>();
  proxy.use("*", requireOwnerAuth(now));

  proxy.post("/stream", async (c) => {
    let parsed: unknown;
    try {
      parsed = await c.req.json();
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
      for (const [rawKey, rawValue] of Object.entries(parsed.headers)) {
        if (typeof rawValue !== "string" || containsHeaderControlChars(rawValue)) {
          return c.json({ error: "Header values must be valid single-line strings" }, 400);
        }
        const normalizedKey = rawKey.trim().toLowerCase();
        if (ALLOWED_PROXY_REQUEST_HEADERS.has(normalizedKey)) {
          sanitizedHeaders.set(normalizedKey, rawValue);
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

    let upstream: Response;
    try {
      upstream = await fetchImpl(validation.url.toString(), {
        method: "POST",
        headers: sanitizedHeaders,
        ...(serializedBody !== undefined ? { body: serializedBody } : {}),
        redirect: "manual",
        signal: c.req.raw.signal,
      });
    } catch {
      return c.json({ error: "Upstream request failed" }, 502);
    }

    // Block all 3xx redirects to prevent redirect-based SSRF into internal networks.
    if (upstream.status >= 300 && upstream.status < 400) {
      if (upstream.body) {
        try {
          await upstream.body.cancel();
        } catch {
          // Ignore cancellation errors on aborted redirect body.
        }
      }
      return c.json({ error: "Upstream redirects are blocked by SSRF policy" }, 403);
    }

    const responseHeaders = new Headers();
    const contentType = upstream.headers.get("content-type");
    responseHeaders.set("Content-Type", contentType ?? "text/event-stream; charset=utf-8");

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

    // Pass ReadableStream directly through in memory without buffering the full response.
    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  });

  return proxy;
}
