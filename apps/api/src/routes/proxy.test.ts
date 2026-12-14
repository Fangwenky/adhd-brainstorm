import { afterEach, describe, expect, it, vi } from "vitest";
import { type Bindings, createApp } from "../app.js";
import { validateProxyTargetUrl } from "../ssrf.js";
import { createTestD1Database, type TestD1Handle } from "../test/sqlite-d1.js";

describe("SSRF validator & stateless streaming proxy (/api/proxy/stream)", () => {
  const handles: TestD1Handle[] = [];

  async function setupProxyApi(fetchImpl: typeof fetch) {
    const handle = createTestD1Database();
    handles.push(handle);
    const app = createApp({ fetchImpl });
    const env: Bindings = {
      DB: handle.db,
      ALLOWED_ORIGINS: "tauri://localhost",
    };

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "proxy-owner-password", client: "desktop" }),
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

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.close();
    }
  });

  const BLOCKED_SSRF_URLS: readonly string[] = [
    "http://api.openai.com/v1/chat/completions",
    "https://user:pass@api.openai.com/v1/chat/completions",
    "https://localhost/v1/chat/completions",
    "https://localhost./v1/chat/completions",
    "https://sub.localhost/v1/chat/completions",
    "https://svc.local/v1/chat/completions",
    "https://svc.internal/v1/chat/completions",
    "https://metadata/computeMetadata/v1/",
    "https://127.0.0.1/v1",
    "https://127.1/v1",
    "https://0177.0.0.1/v1",
    "https://0x7f000001/v1",
    "https://2130706433/v1",
    "https://169.254.169.254/latest/meta-data/",
    "https://10.0.0.1/v1",
    "https://172.16.0.1/v1",
    "https://192.168.1.1/v1",
    "https://100.64.0.1/v1",
    "https://0.0.0.0/v1",
    "https://192.0.0.1/v1",
    "https://192.88.99.1/v1",
    "https://198.18.0.1/v1",
    "https://224.0.0.1/v1",
    "https://240.0.0.1/v1",
    "https://[::1]/v1",
    "https://[::]/v1",
    "https://[::1.1.1.1]/v1",
    "https://[fc00::1]/v1",
    "https://[fd12:3456::1]/v1",
    "https://[fe80::1]/v1",
    "https://[ff02::1]/v1",
    "https://[::ffff:127.0.0.1]/v1",
    "https://[::ffff:169.254.169.254]/v1",
    "https://[::ffff:7f00:1]/v1",
    "https://[::ffff:a9fe:a9fe]/v1",
    "https://[::ffff:0:127.0.0.1]/v1",
    "https://[::ffff:0:1.2.3.4]/v1",
    "https://[::127.0.0.1]/v1",
    "https://[64:ff9b::127.0.0.1]/v1",
    "https://[2001::1]/v1",
    "https://[2001:2::1]/v1",
    "https://[2001:db8::1]/v1",
    "https://[2002:7f00:0001::]/v1",
    "https://127.0.0.1../v1",
    "https://.example.com/v1",
    "https://a..b.com/v1",
    "https://@api.openai.com/v1",
    "https:/@api.openai.com/v1",
    "https:api.openai.com/v1",
    "https:///@api.openai.com/v1",
    "https://\\@api.openai.com/v1",
    "https://api.openai.com:0/v1",
    "https://metadata.goog/computeMetadata/v1/",
    "https://sub.metadata.goog/computeMetadata/v1/",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://api.openai.com/v1\r\nX-Injected: 1",
    "https://api.openai.com/v1\n",
    "https://api.openai.com/v1\0",
  ];

  it("blocks every URL in the SSRF matrix both in unit validation and in /api/proxy/stream", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { app, env, authHeaders } = await setupProxyApi(fetchMock);

    for (const targetUrl of BLOCKED_SSRF_URLS) {
      const check = validateProxyTargetUrl(targetUrl);
      expect(check.ok, `Expected SSRF block for ${targetUrl}`).toBe(false);

      const res = await app.request(
        "https://worker.example/api/proxy/stream",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            targetUrl,
            method: "POST",
            headers: { "content-type": "application/json" },
            body: { ping: true },
          }),
        },
        env,
      );
      expect(res.status, `Expected HTTP 403 for ${targetUrl}`).toBe(403);
    }

    // Upstream fetch must NEVER be invoked for any blocked SSRF target
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires owner authentication and rejects non-POST or malformed payloads", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { app, env, authHeaders } = await setupProxyApi(fetchMock);

    const unauth = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
        }),
      },
      env,
    );
    expect(unauth.status).toBe(401);

    const badMethod = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "GET",
        }),
      },
      env,
    );
    expect(badMethod.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks upstream 302 redirects to internal metadata services via redirect: manual", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 302,
        headers: { location: "http://169.254.169.254/latest/meta-data/" },
      });
    });

    const { app, env, authHeaders } = await setupProxyApi(fetchMock);

    const res = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: { authorization: "Bearer sk-ephemeral-test" },
          body: { model: "gpt-4o", stream: true },
        }),
      },
      env,
    );

    expect(res.status).toBe(403);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("strips disallowed headers and streams SSE frames directly through ReadableStream", async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const capturedHeaders: Record<string, string> = {};

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe("https://api.openai.com/v1/chat/completions");
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("manual");

      const hdrs = new Headers(init?.headers);
      hdrs.forEach((value, key) => {
        capturedHeaders[key.toLowerCase()] = value;
      });

      const sseStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n'),
          );
          controller.enqueue(
            encoder.encode('data: {"choices":[{"delta":{"content":" world"}}]}\n\n'),
          );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });

      return new Response(sseStream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8" },
      });
    });

    const { app, env, authHeaders } = await setupProxyApi(fetchMock);

    const res = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer sk-ephemeral-memory-only",
            Accept: "text/event-stream",
            Host: "evil-spoofed-host.internal",
            Cookie: "ab_session=stolen",
            "CF-Connecting-IP": "127.0.0.1",
            "X-Forwarded-For": "10.0.0.1",
            "X-Disallowed-Header": "must-be-stripped",
          },
          body: { model: "gpt-4o-mini", stream: true, messages: [{ role: "user", content: "hi" }] },
        }),
      },
      env,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");

    // Verify allowlist headers forwarded and dangerous headers stripped
    expect(capturedHeaders.authorization).toBe("Bearer sk-ephemeral-memory-only");
    expect(capturedHeaders["content-type"]).toBe("application/json");
    expect(capturedHeaders.accept).toBe("text/event-stream");
    expect(capturedHeaders.host).toBeUndefined();
    expect(capturedHeaders.cookie).toBeUndefined();
    expect(capturedHeaders["cf-connecting-ip"]).toBeUndefined();
    expect(capturedHeaders["x-forwarded-for"]).toBeUndefined();
    expect(capturedHeaders["x-disallowed-header"]).toBeUndefined();

    // Read chunked SSE frames directly from ReadableStream
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    const chunks: string[] = [];
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        chunks.push(decoder.decode(value, { stream: true }));
      }
    }
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    const fullSse = chunks.join("");
    expect(fullSse).toContain('"content":"Hello"');
    expect(fullSse).toContain('"content":" world"');
    expect(fullSse).toContain("data: [DONE]");
  });

  it("allows valid public HTTPS hosts and public IPv6 addresses outside blocked ranges", () => {
    expect(validateProxyTargetUrl("https://api.openai.com/v1/chat/completions").ok).toBe(true);
    expect(validateProxyTargetUrl("https://[2606:4700:4700::1111]/v1").ok).toBe(true);
    expect(validateProxyTargetUrl("https://[2001:4860:4860::8888]/v1").ok).toBe(true);
  });

  it("returns 400 for non-ASCII/control header values, >32 headers, >8 KiB headers, and 413 for >2 MiB bodies", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const { app, env, authHeaders } = await setupProxyApi(fetchMock);

    // Non-ASCII header value must return 400 (never uncaught 500)
    const nonAsciiRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: { Authorization: "Bearer 你好" },
        }),
      },
      env,
    );
    expect(nonAsciiRes.status).toBe(400);

    // C0/DEL control character in header value must return 400
    for (const badChar of ["\x07", "\x1b", "\x7f", "\r", "\n"]) {
      const ctrlRes = await app.request(
        "https://worker.example/api/proxy/stream",
        {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            targetUrl: "https://api.openai.com/v1/chat/completions",
            method: "POST",
            headers: { authorization: `Bearer ok${badChar}tail` },
          }),
        },
        env,
      );
      expect(ctrlRes.status).toBe(400);
    }

    // > 32 headers rejected with 400
    const tooManyHeaders: Record<string, string> = {};
    for (let i = 0; i < 33; i += 1) {
      tooManyHeaders[`x-custom-${i}`] = "ok";
    }
    const countRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: tooManyHeaders,
        }),
      },
      env,
    );
    expect(countRes.status).toBe(400);

    // > 8 KiB single header value rejected with 400
    const hugeHeaderRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: { authorization: `Bearer ${"a".repeat(8192)}` },
        }),
      },
      env,
    );
    expect(hugeHeaderRes.status).toBe(400);

    // > 2 MiB body rejected with 413 (even when Content-Length header is omitted/streamed)
    const oversizedPayload = JSON.stringify({
      targetUrl: "https://api.openai.com/v1/chat/completions",
      method: "POST",
      body: "x".repeat(2 * 1024 * 1024 + 64),
    });
    const encoder = new TextEncoder();
    const oversizedBytes = encoder.encode(oversizedPayload);
    const streamedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunkSize = 256 * 1024;
        for (let offset = 0; offset < oversizedBytes.byteLength; offset += chunkSize) {
          controller.enqueue(oversizedBytes.subarray(offset, offset + chunkSize));
        }
        controller.close();
      },
    });
    const streamReq = new Request("https://worker.example/api/proxy/stream", {
      method: "POST",
      headers: authHeaders,
      body: streamedBody,
      // @ts-expect-error Node fetch requires duplex for ReadableStream request bodies
      duplex: "half",
    });
    const oversizedStreamRes = await app.request(streamReq, undefined, env);
    expect(oversizedStreamRes.status).toBe(413);

    // Non-JSON Content-Type rejected with 415
    const wrongContentType = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: {
          authorization: authHeaders.authorization,
          "content-type": "text/plain",
        },
        body: "{}",
      },
      env,
    );
    expect(wrongContentType.status).toBe(415);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("handles opaqueredirect, abnormal statuses, and 204 null-body upstream responses cleanly", async () => {
    const cancelSpy = vi.fn(async () => {});
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce({
        type: "opaqueredirect",
        status: 0,
        headers: new Headers(),
        body: { cancel: cancelSpy } as unknown as ReadableStream<Uint8Array>,
      } as unknown as Response)
      .mockResolvedValueOnce({
        type: "basic",
        status: 101,
        headers: new Headers(),
        body: null,
      } as unknown as Response)
      .mockResolvedValueOnce(
        new Response(null, {
          status: 204,
          headers: { "x-request-id": "req-204" },
        }),
      );

    const { app, env, authHeaders } = await setupProxyApi(fetchMock);

    const opaqueRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
        }),
      },
      env,
    );
    expect(opaqueRes.status).toBe(403);
    expect(cancelSpy).toHaveBeenCalledTimes(1);

    const abnormalRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
        }),
      },
      env,
    );
    expect(abnormalRes.status).toBe(502);

    const noContentRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
        }),
      },
      env,
    );
    expect(noContentRes.status).toBe(204);
    expect(noContentRes.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(noContentRes.headers.get("x-request-id")).toBe("req-204");
  });

  it("sets default User-Agent when caller omits it and preserves caller-supplied User-Agent", async () => {
    const seenUserAgents: Array<string | null> = [];
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenUserAgents.push(headers.get("user-agent"));
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const { app, env, authHeaders } = await setupProxyApi(fetchMock);

    // 1. Omitted User-Agent -> defaults to adhd-brainstorm/0.3.2
    const defaultUaRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: { authorization: "Bearer sk-test" },
          body: { ping: true },
        }),
      },
      env,
    );
    expect(defaultUaRes.status).toBe(200);

    // 2. Caller-provided User-Agent -> preserved verbatim
    const customUaRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: {
            authorization: "Bearer sk-test",
            "User-Agent": "custom-client/9.9",
          },
          body: { ping: true },
        }),
      },
      env,
    );
    expect(customUaRes.status).toBe(200);

    // 3. Whitespace-only User-Agent -> falls back to default adhd-brainstorm/0.3.2
    const blankUaRes = await app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: {
            authorization: "Bearer sk-test",
            "User-Agent": "   \t  ",
          },
          body: { ping: true },
        }),
      },
      env,
    );
    expect(blankUaRes.status).toBe(200);

    expect(seenUserAgents).toEqual([
      "adhd-brainstorm/0.3.2",
      "custom-client/9.9",
      "adhd-brainstorm/0.3.2",
    ]);
  });

  it("retries upstream HTTP 520 at most once, cancels first body, respects abort, and still blocks 3xx on retry", async () => {
    // Case 1: 520 followed by 200 -> cancels first body and returns 200 after 1 retry
    const firstCancel = vi.fn(async () => {});
    const fetchRecover = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce({
        type: "basic",
        status: 520,
        headers: new Headers({ "content-type": "text/plain" }),
        body: { cancel: firstCancel } as unknown as ReadableStream<Uint8Array>,
      } as unknown as Response)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: "recovered" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const api1 = await setupProxyApi(fetchRecover);
    const recoverRes = await api1.app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: api1.authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          headers: { authorization: "Bearer sk-test" },
          body: { ping: true },
        }),
      },
      api1.env,
    );
    expect(recoverRes.status).toBe(200);
    expect(await recoverRes.json()).toEqual({ ok: "recovered" });
    expect(fetchRecover).toHaveBeenCalledTimes(2);
    expect(firstCancel).toHaveBeenCalledTimes(1);

    // Case 2: 520 followed by 520 -> stops after at most 1 retry and returns 520
    const fetchDouble520 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("cf-520-first", { status: 520 }))
      .mockResolvedValueOnce(new Response("cf-520-second", { status: 520 }));
    const api2 = await setupProxyApi(fetchDouble520);
    const double520Res = await api2.app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: api2.authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          body: { ping: true },
        }),
      },
      api2.env,
    );
    expect(double520Res.status).toBe(520);
    expect(await double520Res.text()).toBe("cf-520-second");
    expect(fetchDouble520).toHaveBeenCalledTimes(2);

    // Case 3: 520 when request signal becomes aborted -> does NOT retry
    const abortController = new AbortController();
    const fetchAborted = vi.fn<typeof fetch>(async () => {
      abortController.abort();
      return new Response("cf-520-aborted", { status: 520 });
    });
    const api3 = await setupProxyApi(fetchAborted);
    const abortedReq = new Request("https://worker.example/api/proxy/stream", {
      method: "POST",
      headers: api3.authHeaders,
      body: JSON.stringify({
        targetUrl: "https://api.openai.com/v1/chat/completions",
        method: "POST",
        body: { ping: true },
      }),
      signal: abortController.signal,
    });
    const abortedRes = await api3.app.request(abortedReq, undefined, api3.env);
    expect(abortedRes.status).toBe(520);
    expect(fetchAborted).toHaveBeenCalledTimes(1);

    // Case 4: 520 followed by 302 redirect -> still blocked with 403
    const fetch520Then302 = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("cf-520", { status: 520 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: "http://169.254.169.254/latest/meta-data/" },
        }),
      );
    const api4 = await setupProxyApi(fetch520Then302);
    const redirectAfterRetryRes = await api4.app.request(
      "https://worker.example/api/proxy/stream",
      {
        method: "POST",
        headers: api4.authHeaders,
        body: JSON.stringify({
          targetUrl: "https://api.openai.com/v1/chat/completions",
          method: "POST",
          body: { ping: true },
        }),
      },
      api4.env,
    );
    expect(redirectAfterRetryRes.status).toBe(403);
    expect(fetch520Then302).toHaveBeenCalledTimes(2);
  });
});
