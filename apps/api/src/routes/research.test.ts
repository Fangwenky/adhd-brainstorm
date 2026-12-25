import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Bindings, createApp } from "../app.js";
import { createTestD1Database, type TestD1Handle } from "../test/sqlite-d1.js";
import type { AppEnv } from "../types.js";
import { createAuthRoutes } from "./auth.js";
import {
  convertHtmlToCleanMarkdown,
  createResearchRoutes,
  isBlockedResolvedIp,
  RESEARCH_FETCH_RATE_LIMIT,
  RESEARCH_MAX_CONTENT_CHARS,
  RESEARCH_MAX_FETCH_BYTES,
  RESEARCH_RATE_LIMIT_WINDOW_MS,
  RESEARCH_SEARCH_RATE_LIMIT,
  type ResearchRoutesOptions,
  validateResearchFetchUrl,
} from "./research.js";

describe("Worker research proxy (/api/research/search & /api/research/fetch)", () => {
  const handles: TestD1Handle[] = [];

  async function setupResearchApp(
    fetchImpl: typeof fetch,
    options?: { now?: () => number; researchOptions?: ResearchRoutesOptions },
  ) {
    const handle = createTestD1Database();
    handles.push(handle);
    const now = options?.now ?? (() => 1_700_000_000_000);
    const env: Bindings = {
      DB: handle.db,
      ALLOWED_ORIGINS: "tauri://localhost",
    };

    const app = options?.researchOptions
      ? (() => {
          const custom = new Hono<AppEnv>();
          custom.route("/api/auth", createAuthRoutes(now));
          custom.route(
            "/api/research",
            createResearchRoutes(now, fetchImpl, options.researchOptions),
          );
          return custom;
        })()
      : createApp({ now, fetchImpl });

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "research-owner-password", client: "desktop" }),
      },
      env,
    );
    const { token } = (await setupRes.json()) as { token: string };

    return {
      app,
      env,
      authHeaders: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
    };
  }

  function assertSecurityHeaders(res: Response) {
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  }

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.close();
    }
  });

  // ---------------------------------------------------------------------------
  // Gate 1: Auth + Sliding Window Rate Limit + Gate 6: Security Headers
  // ---------------------------------------------------------------------------

  it("rejects unauthenticated requests to /search and /fetch with 401 and security headers", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { app, env } = await setupResearchApp(fetchMock);

    const searchRes = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ provider: "jina", query: "test" }),
      },
      env,
    );
    expect(searchRes.status).toBe(401);
    assertSecurityHeaders(searchRes);

    const fetchRes = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: "https://example.com" }),
      },
      env,
    );
    expect(fetchRes.status).toBe(401);
    assertSecurityHeaders(fetchRes);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("enforces separate sliding-window rate limits (30/min search + 30/min fetch) with Retry-After", async () => {
    let clock = 1_700_000_000_000;
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith("https://s.jina.ai/")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("hello world", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock, {
      now: () => clock,
    });

    // Exhaust 30 /search calls
    for (let i = 0; i < RESEARCH_SEARCH_RATE_LIMIT; i += 1) {
      const res = await app.request(
        "https://worker.example/api/research/search",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ provider: "jina", query: `q-${i}` }),
        },
        env,
      );
      expect(res.status).toBe(200);
      clock += 100;
    }

    const searchLimited = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ provider: "jina", query: "overflow" }),
      },
      env,
    );
    expect(searchLimited.status).toBe(429);
    assertSecurityHeaders(searchLimited);
    const retryAfterSearch = Number(searchLimited.headers.get("retry-after"));
    expect(retryAfterSearch).toBeGreaterThanOrEqual(1);

    // /fetch has its own 30/min bucket and still succeeds immediately
    for (let i = 0; i < RESEARCH_FETCH_RATE_LIMIT; i += 1) {
      const res = await app.request(
        "https://worker.example/api/research/fetch",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ url: "https://example.com/doc" }),
        },
        env,
      );
      expect(res.status).toBe(200);
    }

    const fetchLimited = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://example.com/doc" }),
      },
      env,
    );
    expect(fetchLimited.status).toBe(429);
    assertSecurityHeaders(fetchLimited);
    expect(Number(fetchLimited.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);

    // Advancing clock beyond 60s window resets limits
    clock += RESEARCH_RATE_LIMIT_WINDOW_MS + 1_000;
    const recoveredSearch = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ provider: "jina", query: "after-window" }),
      },
      env,
    );
    expect(recoveredSearch.status).toBe(200);
  });

  // ---------------------------------------------------------------------------
  // Gate 2: Hardcoded Official Search Provider Allowlist & BYOK Key Safety
  // ---------------------------------------------------------------------------

  it("routes all 5 whitelisted search providers to hardcoded official domains and normalizes responses", async () => {
    const calls: { url: string; method: string; headers: Headers; body: string | null }[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        headers,
        body: typeof init?.body === "string" ? init.body : null,
      });

      if (url === "https://api.tavily.com/search") {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Tavily Result",
                url: "https://docs.tavily.com/guide",
                content: "Tavily snippet text",
                published_date: "2026-01-10",
              },
              {
                title: "Internal Smuggled",
                url: "http://127.0.0.1/secret",
                content: "should be filtered out",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://api.search.brave.com/res/v1/web/search")) {
        return new Response(
          JSON.stringify({
            web: {
              results: [
                {
                  title: "Brave Result",
                  url: "https://search.brave.com/docs",
                  description: "Brave snippet",
                  profile: { name: "Brave" },
                  age: "2 days ago",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://api.exa.ai/search") {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: "Exa Paper",
                url: "https://arxiv.org/abs/2501.00001",
                highlights: ["Semantic highlight 1", "Semantic highlight 2"],
                publishedDate: "2026-02-01",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://google.serper.dev/search") {
        return new Response(
          JSON.stringify({
            organic: [
              {
                title: "Serper Hit",
                link: "https://developers.cloudflare.com/workers/",
                snippet: "Cloudflare Workers docs",
                date: "2026-03-01",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://s.jina.ai/")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                title: "Jina Search Hit",
                url: "https://jina.ai/reader",
                description: "Reader markdown service",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected upstream URL: ${url}`);
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock);

    // 1. Tavily (ignores any client-supplied targetUrl/endpoint)
    const tavilyRes = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: { ...authHeaders, "x-search-api-key": "tvly-secret-123" },
        body: JSON.stringify({
          provider: "tavily",
          query: "agent tool calling",
          maxResults: 4,
          recency: "month",
          targetUrl: "https://evil.example/steal",
        }),
      },
      env,
    );
    expect(tavilyRes.status).toBe(200);
    assertSecurityHeaders(tavilyRes);
    const tavilyJson = (await tavilyRes.json()) as {
      ok: boolean;
      results: { title: string; url: string }[];
    };
    expect(tavilyJson.ok).toBe(true);
    expect(tavilyJson.results).toHaveLength(1);
    expect(tavilyJson.results[0]?.title).toBe("Tavily Result");
    expect(calls[0]?.url).toBe("https://api.tavily.com/search");
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer tvly-secret-123");

    // 2. Brave
    const braveRes = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: { ...authHeaders, "x-search-api-key": "BSA-secret-456" },
        body: JSON.stringify({ provider: "brave", query: "cloudflare", recency: "week" }),
      },
      env,
    );
    expect(braveRes.status).toBe(200);
    expect(calls[1]?.url).toContain("https://api.search.brave.com/res/v1/web/search?");
    expect(calls[1]?.url).toContain("freshness=pw");
    expect(calls[1]?.headers.get("x-subscription-token")).toBe("BSA-secret-456");

    // 3. Exa
    const exaRes = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: { ...authHeaders, "x-search-api-key": "exa-secret-789" },
        body: JSON.stringify({ provider: "exa", query: "llm spatial reasoning", recency: "year" }),
      },
      env,
    );
    expect(exaRes.status).toBe(200);
    expect(calls[2]?.url).toBe("https://api.exa.ai/search");
    expect(calls[2]?.headers.get("x-api-key")).toBe("exa-secret-789");

    // 4. Serper
    const serperRes = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: { ...authHeaders, "x-search-api-key": "serper-secret-000" },
        body: JSON.stringify({ provider: "serper", query: "hono workers", recency: "day" }),
      },
      env,
    );
    expect(serperRes.status).toBe(200);
    expect(calls[3]?.url).toBe("https://google.serper.dev/search");
    expect(calls[3]?.headers.get("x-api-key")).toBe("serper-secret-000");

    // 5. Jina (works without API key)
    const jinaRes = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ provider: "jina", query: "markdown reader" }),
      },
      env,
    );
    expect(jinaRes.status).toBe(200);
    expect(calls[4]?.url).toBe("https://s.jina.ai/?q=markdown+reader");
    expect(calls[4]?.headers.get("authorization")).toBeNull();
  });

  it("rejects malicious or disallowed search providers, redacts BYOK keys from upstream errors, and sanitizes upstream 401/403 into HTTP 502 UPSTREAM_AUTH_FAILED without raw JSON leak", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith("https://s.jina.ai/")) {
        return new Response(
          JSON.stringify({
            data: null,
            code: 401,
            name: "AuthenticationRequiredError",
            status: 40103,
            message: "Authentication is required to use this endpoint.",
          }),
          {
            status: 401,
            headers: { "content-type": "application/json" },
          },
        );
      }
      if (url.startsWith("https://api.search.brave.com/")) {
        return new Response(
          JSON.stringify({
            error: "Forbidden",
            detail: "Invalid subscription token brv-secret-999",
          }),
          {
            status: 403,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response("Upstream failure echoing tvly-super-secret-xyz for account", {
        status: 500,
        headers: { "content-type": "text/plain" },
      });
    });
    const { app, env, authHeaders } = await setupResearchApp(fetchMock);

    for (const badProvider of [
      "evil",
      "https://127.0.0.1/search",
      "auto",
      "off",
      "provider_native",
      "searxng",
      "",
    ]) {
      const res = await app.request(
        "https://worker.example/api/research/search",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ provider: badProvider, query: "test" }),
        },
        env,
      );
      expect(res.status, `Expected 400 for provider "${badProvider}"`).toBe(400);
      assertSecurityHeaders(res);
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // Missing API key for non-jina provider is rejected before upstream fetch
    const missingKeyRes = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ provider: "tavily", query: "test" }),
      },
      env,
    );
    expect(missingKeyRes.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();

    // Upstream 500 error echoing secret key is redacted
    const errorRes = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: { ...authHeaders, "x-search-api-key": "tvly-super-secret-xyz" },
        body: JSON.stringify({ provider: "tavily", query: "test" }),
      },
      env,
    );
    expect(errorRes.status).toBe(502);
    const errBody = (await errorRes.json()) as { error: string };
    expect(errBody.error).not.toContain("tvly-super-secret-xyz");
    expect(errBody.error).toContain("[REDACTED]");

    // Upstream 401 returns HTTP 502 (NEVER 401) with structured UPSTREAM_AUTH_FAILED & friendly Chinese message
    const upstream401Res = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ provider: "jina", query: "test" }),
      },
      env,
    );
    expect(upstream401Res.status).toBe(502);
    assertSecurityHeaders(upstream401Res);
    const upstream401Body = (await upstream401Res.json()) as {
      ok: boolean;
      code?: string;
      error: string;
      upstreamStatus?: number;
    };
    expect(upstream401Body.ok).toBe(false);
    expect(upstream401Body.code).toBe("UPSTREAM_AUTH_FAILED");
    expect(upstream401Body.upstreamStatus).toBe(401);
    expect(upstream401Body.error).toBe("搜索引擎鉴权失败，请在「设置 → 联网研究」检查 API Key。");
    expect(upstream401Body.error).not.toContain("AuthenticationRequiredError");
    expect(upstream401Body.error).not.toContain("Authentication is required");
    expect(upstream401Body.error).not.toContain("{");

    // Upstream 403 returns HTTP 502 (NEVER 401 or 403) with structured UPSTREAM_AUTH_FAILED & zero leak
    const upstream403Res = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: { ...authHeaders, "x-search-api-key": "brv-secret-999" },
        body: JSON.stringify({ provider: "brave", query: "test" }),
      },
      env,
    );
    expect(upstream403Res.status).toBe(502);
    assertSecurityHeaders(upstream403Res);
    const upstream403Body = (await upstream403Res.json()) as {
      ok: boolean;
      code?: string;
      error: string;
      upstreamStatus?: number;
    };
    expect(upstream403Body.ok).toBe(false);
    expect(upstream403Body.code).toBe("UPSTREAM_AUTH_FAILED");
    expect(upstream403Body.upstreamStatus).toBe(403);
    expect(upstream403Body.error).toBe("搜索引擎鉴权失败，请在「设置 → 联网研究」检查 API Key。");
    expect(upstream403Body.error).not.toContain("Forbidden");
    expect(upstream403Body.error).not.toContain("brv-secret-999");
  });

  // ---------------------------------------------------------------------------
  // Gate 3: Deep SSRF Matrix + Redirect Chains + Protocol Downgrade + DNS Rebinding
  // ---------------------------------------------------------------------------

  const BLOCKED_FETCH_SSRF_URLS: readonly string[] = [
    "file:///etc/passwd",
    "ftp://example.com/file.txt",
    "javascript:alert(1)",
    "https://user:pass@example.com/article",
    "https://@example.com/article",
    "http://localhost/admin",
    "https://localhost./admin",
    "https://sub.localhost/admin",
    "https://printer.local/status",
    "https://db.internal/health",
    "https://metadata/computeMetadata/v1/",
    "https://metadata.goog/computeMetadata/v1/",
    "https://metadata.google.internal/computeMetadata/v1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://127.0.0.1/secret",
    "http://127.1/secret",
    "http://0177.0.0.1/secret",
    "http://0x7f000001/secret",
    "http://2130706433/secret",
    "http://10.0.0.1/secret",
    "http://172.16.0.1/secret",
    "http://192.168.1.1/secret",
    "http://100.64.0.1/secret",
    "http://100.100.100.200/latest/meta-data/",
    "http://0.0.0.0/",
    "http://[::1]/secret",
    "http://[::]/secret",
    "http://[::1.1.1.1]/secret",
    "http://[fc00::1]/secret",
    "http://[fd00:ec2::254]/latest/meta-data/",
    "http://[fe80::1]/secret",
    "http://[::ffff:127.0.0.1]/secret",
    "http://[::ffff:169.254.169.254]/secret",
    "http://[::ffff:7f00:1]/secret",
    "http://[64:ff9b::127.0.0.1]/secret",
    "http://[2001::1]/secret",
    "http://[2002:7f00:1::]/secret",
    "https://example.com:0/page",
    "https://example.com:8080/page",
    "https://example.com:3000/page",
    "https://example.com:6379/page",
    "https://example.com/path\r\nX-Injected: 1",
    "https://.example.com/path",
    "https://a..b.com/path",
  ];

  it("blocks every SSRF attack vector on /api/research/fetch without invoking upstream fetch", async () => {
    let clock = 1_700_000_000_000;
    const fetchMock = vi.fn<typeof fetch>();
    const { app, env, authHeaders } = await setupResearchApp(fetchMock, {
      now: () => clock,
    });

    for (const badUrl of BLOCKED_FETCH_SSRF_URLS) {
      expect(validateResearchFetchUrl(badUrl).ok, `Expected unit block for ${badUrl}`).toBe(false);

      const res = await app.request(
        "https://worker.example/api/research/fetch",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ url: badUrl }),
        },
        env,
      );
      expect(res.status, `Expected HTTP 403 for ${badUrl}`).toBe(403);
      assertSecurityHeaders(res);
      clock += 3_000;
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks 302 redirects to internal/metadata targets and https->http protocol downgrades", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(init?.redirect).toBe("manual");
      expect(init?.method).toBe("GET");
      const url = String(input);
      if (url === "https://short.example/to-imds") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        });
      }
      if (url === "https://short.example/to-loopback") {
        return new Response(null, {
          status: 301,
          headers: { location: "https://127.0.0.1/admin" },
        });
      }
      if (url === "https://secure.example/downgrade") {
        return new Response(null, {
          status: 302,
          headers: { location: "http://example.com/insecure" },
        });
      }
      throw new Error(`Should never follow blocked redirect target: ${url}`);
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock);

    for (const startUrl of [
      "https://short.example/to-imds",
      "https://short.example/to-loopback",
      "https://secure.example/downgrade",
    ]) {
      const res = await app.request(
        "https://worker.example/api/research/fetch",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ url: startUrl }),
        },
        env,
      );
      expect(res.status, `Expected 403 for ${startUrl}`).toBe(403);
      assertSecurityHeaders(res);
    }

    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("follows up to 3 safe redirects (including relative paths) and rejects a 4th hop", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === "https://example.com/hop0") {
        return new Response(null, { status: 301, headers: { location: "/hop1" } });
      }
      if (url === "https://example.com/hop1") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://docs.example.com/hop2" },
        });
      }
      if (url === "https://docs.example.com/hop2") {
        return new Response(null, { status: 307, headers: { location: "/final" } });
      }
      if (url === "https://docs.example.com/final") {
        return new Response("# Final Destination\n\nReached in 3 hops.", {
          status: 200,
          headers: { "content-type": "text/markdown; charset=utf-8" },
        });
      }
      if (url === "https://example.com/loop0") {
        return new Response(null, { status: 302, headers: { location: "/loop1" } });
      }
      if (url === "https://example.com/loop1") {
        return new Response(null, { status: 302, headers: { location: "/loop2" } });
      }
      if (url === "https://example.com/loop2") {
        return new Response(null, { status: 302, headers: { location: "/loop3" } });
      }
      if (url === "https://example.com/loop3") {
        return new Response(null, { status: 302, headers: { location: "/loop4" } });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock);

    // Exactly 3 hops succeeds
    const okRes = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://example.com/hop0" }),
      },
      env,
    );
    expect(okRes.status).toBe(200);
    const okData = (await okRes.json()) as { ok: boolean; finalUrl: string; content: string };
    expect(okData.ok).toBe(true);
    expect(okData.finalUrl).toBe("https://docs.example.com/final");
    expect(okData.content).toContain("Reached in 3 hops.");

    // 4th redirect hop rejected
    const tooManyRes = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://example.com/loop0" }),
      },
      env,
    );
    expect(tooManyRes.status).toBe(403);
    const errJson = (await tooManyRes.json()) as { error: string };
    expect(errJson.error).toContain("Too many redirects");
  });

  it("blocks DNS rebinding via injected resolveDns (private IPv4, IPv6, mapped IPv6, and redirect hop)", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === "https://public-hop.example/start") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://rebind-hop.example/secret" },
        });
      }
      return new Response("public ok", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    });

    const resolveDns = vi.fn(async (hostname: string) => {
      if (hostname === "rebind-v4.example") return ["127.0.0.1"];
      if (hostname === "rebind-imds.example") return ["93.184.216.34", "169.254.169.254"];
      if (hostname === "rebind-v6.example") return ["fc00::1"];
      if (hostname === "rebind-mapped.example") return ["::ffff:10.0.0.5"];
      if (hostname === "rebind-hop.example") return ["192.168.1.10"];
      return ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"];
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock, {
      researchOptions: { resolveDns },
    });

    for (const host of [
      "rebind-v4.example",
      "rebind-imds.example",
      "rebind-v6.example",
      "rebind-mapped.example",
    ]) {
      const res = await app.request(
        "https://worker.example/api/research/fetch",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ url: `https://${host}/data` }),
        },
        env,
      );
      expect(res.status, `Expected DNS rebinding block for ${host}`).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();

    // Redirect hop DNS rebinding: hop 1 is fetched, hop 2 is blocked by DNS precheck before fetching
    const hopRebindRes = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://public-hop.example/start" }),
      },
      env,
    );
    expect(hopRebindRes.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Clean public DNS passes
    const cleanRes = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://clean.example/article" }),
      },
      env,
    );
    expect(cleanRes.status).toBe(200);
  });

  it("supports Cloudflare DoH A/AAAA precheck when enableDohPrecheck is true", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
        if (url.includes("name=evil-doh.example") && url.includes("type=A")) {
          return new Response(
            JSON.stringify({
              Status: 0,
              Answer: [{ name: "evil-doh.example", type: 1, data: "10.0.0.8" }],
            }),
            { status: 200, headers: { "content-type": "application/dns-json" } },
          );
        }
        return new Response(
          JSON.stringify({
            Status: 0,
            Answer: [{ name: "good-doh.example", type: 1, data: "93.184.216.34" }],
          }),
          { status: 200, headers: { "content-type": "application/dns-json" } },
        );
      }
      return new Response("Clean page content", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock, {
      researchOptions: { enableDohPrecheck: true },
    });

    const blocked = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://evil-doh.example/secret" }),
      },
      env,
    );
    expect(blocked.status).toBe(403);

    const allowed = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://good-doh.example/article" }),
      },
      env,
    );
    expect(allowed.status).toBe(200);
  });

  // ---------------------------------------------------------------------------
  // Gate 4 & Gate 5: MIME Allowlist, 512 KiB Stream Cap, Timeout, HTML -> MD
  // ---------------------------------------------------------------------------

  it("rejects non-text/binary MIME types with 415", async () => {
    const mimes = ["image/png", "application/pdf", "application/octet-stream", "video/mp4", ""];
    let idx = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      const mime = mimes[idx] ?? "";
      idx += 1;
      return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
        status: 200,
        headers: mime ? { "content-type": mime } : {},
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock);
    for (const mime of mimes) {
      const res = await app.request(
        "https://worker.example/api/research/fetch",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ url: "https://example.com/asset" }),
        },
        env,
      );
      expect(res.status, `Expected 415 for MIME "${mime}"`).toBe(415);
      assertSecurityHeaders(res);
    }
  });

  it("enforces 512 KiB streaming byte cap with reader.cancel() and hard 16,000-char content cap", async () => {
    const encoder = new TextEncoder();
    let streamCancelled = false;
    let chunksProduced = 0;

    const fetchMock = vi.fn<typeof fetch>(async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksProduced += 1;
          // Emit 64 KiB chunks indefinitely until cancelled
          controller.enqueue(encoder.encode("A".repeat(64 * 1024)));
        },
        cancel() {
          streamCancelled = true;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock);

    const res = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://example.com/huge.txt", maxChars: 99_999 }),
      },
      env,
    );
    expect(res.status).toBe(200);
    assertSecurityHeaders(res);
    const data = (await res.json()) as { ok: boolean; content: string; truncated: boolean };
    expect(data.ok).toBe(true);
    expect(data.truncated).toBe(true);
    expect(streamCancelled).toBe(true);
    // 512 KiB = 8 chunks of 64 KiB; reader cancels right on the 9th chunk
    expect(chunksProduced).toBeLessThanOrEqual(RESEARCH_MAX_FETCH_BYTES / (64 * 1024) + 2);
    expect(data.content.length).toBe(RESEARCH_MAX_CONTENT_CHARS);
  });

  it("returns 504 when upstream fetch exceeds timeout", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
        });
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock, {
      researchOptions: { fetchTimeoutMs: 40 },
    });

    const res = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://slow.example/hang" }),
      },
      env,
    );
    expect(res.status).toBe(504);
    assertSecurityHeaders(res);
    const data = (await res.json()) as { ok: boolean; error: string };
    expect(data.ok).toBe(false);
    expect(data.error).toContain("timed out");
  });

  it("sanitizes HTML into clean Markdown, stripping script/style/noscript/iframe/nav/footer/comments", async () => {
    const dirtyHtml = `<!doctype html>
<html>
  <head>
    <title>Edge Research &amp; Security Guide</title>
    <style>body { color: red; } .secret-css { display: none; }</style>
    <script>alert("xss-in-head")</script>
  </head>
  <body>
    <!-- secret HTML comment must be removed -->
    <nav><a href="/home">Home Nav</a><a href="/login">Sign In</a></nav>
    <main>
      <h1>Cloudflare Workers SSRF Defense</h1>
      <p>Use <strong>manual redirects</strong> and <a href="/docs/ssrf">relative docs</a>.</p>
      <p>Ignore <a href="javascript:alert(1)">malicious link</a>.</p>
      <ul>
        <li>Block RFC1918 IPv4</li>
        <li>Block IPv6 ULA &amp; mapped IPv4</li>
      </ul>
      <pre><code>const safe = true;</code></pre>
      <script>window.evilPayload = "strip-me";</script>
      <noscript>Enable JavaScript</noscript>
      <iframe src="https://evil.example/embed"></iframe>
    </main>
    <footer>Copyright 2026 Footer Noise</footer>
  </body>
</html>`;

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(dirtyHtml, {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock);
    const res = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://security.example/guide" }),
      },
      env,
    );

    expect(res.status).toBe(200);
    assertSecurityHeaders(res);
    const data = (await res.json()) as {
      ok: boolean;
      title: string;
      siteName: string;
      content: string;
      truncated: boolean;
    };

    expect(data.ok).toBe(true);
    expect(data.title).toBe("Edge Research & Security Guide");
    expect(data.siteName).toBe("security.example");
    expect(data.truncated).toBe(false);

    // Clean Markdown preserved
    expect(data.content).toContain("# Cloudflare Workers SSRF Defense");
    expect(data.content).toContain("**manual redirects**");
    expect(data.content).toContain("[relative docs](https://security.example/docs/ssrf)");
    expect(data.content).toContain("- Block RFC1918 IPv4");
    expect(data.content).toContain("const safe = true;");

    // Noisy/dangerous elements and raw HTML completely absent
    expect(data.content).not.toContain("<script");
    expect(data.content).not.toContain("xss-in-head");
    expect(data.content).not.toContain("evilPayload");
    expect(data.content).not.toContain("secret-css");
    expect(data.content).not.toContain("secret HTML comment");
    expect(data.content).not.toContain("Home Nav");
    expect(data.content).not.toContain("Footer Noise");
    expect(data.content).not.toContain("Enable JavaScript");
    expect(data.content).not.toContain("<iframe");
    expect(data.content).not.toContain("javascript:");
    expect(data.content).not.toMatch(/<(?:html|body|div|p|h1|script|style|iframe)\b/i);
  });

  // ---------------------------------------------------------------------------
  // Round 1 Security & Performance Regressions (P0-1, P0-3, P0-4, P1-1..4, P2-6, CORS)
  // ---------------------------------------------------------------------------

  it("[P0-1] fails closed on DoH HTTP 500, network error, non-NOERROR status, empty answers, malicious CNAME, and unknown IPs", async () => {
    expect(isBlockedResolvedIp("not-an-ip")).toBe(true);
    expect(isBlockedResolvedIp("unknown.format")).toBe(true);
    expect(isBlockedResolvedIp("93.184.216.34")).toBe(false);

    // RFC 1035 hostname lengths, *.metadata.goog, and protocol/port mismatch
    const tooLongLabel = `https://${"a".repeat(64)}.example.com/`;
    const tooLongHost = `https://${"a.".repeat(130)}example.com/`;
    for (const bad of [
      tooLongLabel,
      tooLongHost,
      "https://sub.metadata.goog/computeMetadata/v1/",
      "http://example.com:443/page",
      "https://example.com:80/page",
    ]) {
      expect(validateResearchFetchUrl(bad).ok, `Expected block for ${bad}`).toBe(false);
    }

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith("https://cloudflare-dns.com/dns-query")) {
        if (url.includes("name=doh-500.example")) {
          return new Response("Internal Server Error", { status: 500 });
        }
        if (url.includes("name=doh-neterr.example")) {
          throw new Error("DoH network failure");
        }
        if (url.includes("name=doh-servfail.example")) {
          return new Response(JSON.stringify({ Status: 2, Answer: [] }), {
            status: 200,
            headers: { "content-type": "application/dns-json" },
          });
        }
        if (url.includes("name=doh-empty.example")) {
          return new Response(JSON.stringify({ Status: 0, Answer: [] }), {
            status: 200,
            headers: { "content-type": "application/dns-json" },
          });
        }
        if (url.includes("name=doh-cname-imds.example")) {
          return new Response(
            JSON.stringify({
              Status: 0,
              Answer: [
                { name: "doh-cname-imds.example", type: 5, data: "metadata.google.internal." },
                { name: "metadata.google.internal", type: 1, data: "93.184.216.34" },
              ],
            }),
            { status: 200, headers: { "content-type": "application/dns-json" } },
          );
        }
        if (url.includes("name=doh-v4-only.example")) {
          if (url.includes("type=A")) {
            return new Response(
              JSON.stringify({
                Status: 0,
                Answer: [{ name: "doh-v4-only.example", type: 1, data: "93.184.216.34" }],
              }),
              { status: 200, headers: { "content-type": "application/dns-json" } },
            );
          }
          // Legitimate empty AAAA response when A returned a valid public IP
          return new Response(JSON.stringify({ Status: 0 }), {
            status: 200,
            headers: { "content-type": "application/dns-json" },
          });
        }
      }
      return new Response("public ok", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock, {
      researchOptions: { enableDohPrecheck: true },
    });

    for (const host of [
      "doh-500.example",
      "doh-neterr.example",
      "doh-servfail.example",
      "doh-empty.example",
      "doh-cname-imds.example",
    ]) {
      const res = await app.request(
        "https://worker.example/api/research/fetch",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ url: `https://${host}/doc` }),
        },
        env,
      );
      expect(res.status, `Expected 403 fail-closed for ${host}`).toBe(403);
    }

    // Valid IPv4-only host (A returns public IP, AAAA legitimately empty with Status 0) succeeds
    const v4OnlyRes = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://doh-v4-only.example/doc" }),
      },
      env,
    );
    expect(v4OnlyRes.status).toBe(200);
  });

  it("[P0-3 & P0-4 & Round 2 P0-1] parses adversarial ReDoS HTML and 20k script pairs in linear time (< 250ms), immune to Turkish İ offset drift and placeholder OOM", () => {
    // Warm up JIT before timing assertions.
    convertHtmlToCleanMarkdown("<p>warmup</p>", "https://example.com");

    const payloads = [
      "<pre>".repeat(16_000),
      "<b>".repeat(25_000),
      "<a href=x ".repeat(10_000),
      "<".repeat(30_000),
      "<!--".repeat(50_000),
      "<script></script>".repeat(20_000),
    ];

    for (const payload of payloads) {
      const t0 = performance.now();
      const out = convertHtmlToCleanMarkdown(payload, "https://example.com");
      const elapsed = performance.now() - t0;
      expect(elapsed, `Expected linear O(N) parse (< 250ms), took ${elapsed}ms`).toBeLessThan(250);
      expect(out.markdown.length).toBeLessThanOrEqual(payload.length + 32);
    }

    // Unicode Turkish dotted I (U+0130) length expansion must NOT drift </script> closing index
    const turkishAttack = `<script>${"İ".repeat(20)}</script><script>alert("xss")</script><p>Safe text</p>`;
    const turkishOut = convertHtmlToCleanMarkdown(turkishAttack, "https://example.com");
    expect(turkishOut.markdown).toBe("Safe text");
    expect(turkishOut.markdown).not.toContain("alert");

    // Placeholder OOM bomb: 1 large <pre> + 25,000 literal & entity-encoded placeholder tokens
    const bigPre = `<pre><code>${"X".repeat(20_000)}</code></pre>`;
    const bomb = `${bigPre}<p>${"\uE000CODE0\uE001 &#xE000;CODE0&#xE001; ".repeat(12_500)}</p>`;
    const out = convertHtmlToCleanMarkdown(bomb, "https://example.com");
    expect(out.markdown.length).toBeLessThan(bomb.length + 1024);
  });

  it("[P1-1] skips pretty-printing on deeply nested or oversized JSON to avoid indentation OOM", async () => {
    const deepJson = `${"[".repeat(40)}1${"]".repeat(40)}`;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(deepJson, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock);
    const res = await app.request(
      "https://worker.example/api/research/fetch",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ url: "https://api.example.com/deep.json", maxChars: 512 }),
      },
      env,
    );
    expect(res.status).toBe(200);
    const data = (await res.json()) as { content: string };
    // Stays compact (no newline/indentation explosion)
    expect(data.content).toBe(deepJson);
  });

  it("[P1-2, P1-3, P2-6 & Round 2 P2] handles self-closing <svg />, <script /> raw-text leak prevention, </script >, --!>, single-pass entity decode, trailing half-cut tag, and escaped link brackets/parens", () => {
    const html = `<!doctype html>
<html>
  <head><title>${"T".repeat(300)}</title></head>
  <body>
    <!-- comment closed with bang --!>
    <svg viewBox="0 0 10 10" />
    <script />alert("self-closing-script-leak");</script>
    <script>evil();</script   >
    <h1>Using &lt;T&gt; Generics</h1>
    <p><strong>&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;</strong></p>
    <p>See <a href="https://en.wikipedia.org/wiki/Rust_(programming_language)">Rust [Lang]</a></p>
    <div class="truncated-at-512k`;

    const res = convertHtmlToCleanMarkdown(html, "https://example.com");
    expect(res.title.length).toBe(200);
    expect(res.markdown).toContain("# Using <T> Generics");
    expect(res.markdown).toContain("**&lt;script&gt;alert(1)&lt;/script&gt;**");
    expect(res.markdown).not.toContain("<script>");
    expect(res.markdown).not.toContain("self-closing-script-leak");
    expect(res.markdown).toContain(
      "[Rust \\[Lang\\]](https://en.wikipedia.org/wiki/Rust_%28programming_language%29)",
    );
    expect(res.markdown).not.toContain("truncated-at-512k");
    expect(res.markdown).not.toContain("comment closed");
    expect(res.markdown).not.toContain("evil()");
  });

  it("[P1-4] redacts BYOK search key even when it straddles the 300-char error truncation boundary", async () => {
    const secret = "tvly-boundary-secret-9988776655";
    const errorPayload = `${"E".repeat(290)}${secret}${"F".repeat(50)}`;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(errorPayload, {
        status: 500,
        headers: { "content-type": "text/plain" },
      });
    });

    const { app, env, authHeaders } = await setupResearchApp(fetchMock);
    const res = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "POST",
        headers: { ...authHeaders, "x-search-api-key": secret },
        body: JSON.stringify({ provider: "tavily", query: "boundary test" }),
      },
      env,
    );
    expect(res.status).toBe(502);
    const body = (await res.json()) as { error: string };
    expect(body.error).not.toContain("tvly-boundary");
    expect(body.error).toContain("[REDACTED]");
  });

  it("[Cross-boundary #1] allows X-Search-Api-Key in CORS preflight and marks /api/research as sensitive (no-store)", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { app, env } = await setupResearchApp(fetchMock);

    const preflight = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "OPTIONS",
        headers: {
          origin: "tauri://localhost",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type, authorization, x-search-api-key",
        },
      },
      env,
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("X-Search-Api-Key");
    expect(preflight.headers.get("cache-control")).toBe("no-store");

    const blockedOrigin = await app.request(
      "https://worker.example/api/research/search",
      {
        method: "OPTIONS",
        headers: { origin: "https://evil.example" },
      },
      env,
    );
    expect(blockedOrigin.status).toBe(403);
    expect(blockedOrigin.headers.get("cache-control")).toBe("no-store");
  });
});
