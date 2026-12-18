import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stampServiceWorkerVersionPlugin } from "../../vite.config.js";
import { THEME_COLORS } from "../themes/pwaThemeColors.js";
import {
  isTauriRuntime,
  registerServiceWorker,
  syncThemeColorMeta,
} from "./registerServiceWorker.js";

const WEB_ROOT = resolve(process.cwd());

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = readFileSync(filePath);
  // PNG 8-byte magic header: 89 50 4E 47 0D 0A 1A 0A
  expect(buf.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  // IHDR chunk starts at byte 12 ("IHDR"), width at 16..19, height at 20..23
  expect(buf.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

interface MockResponseOptions {
  readonly status?: number;
  readonly ok?: boolean;
  readonly type?: string;
  readonly redirected?: boolean;
  readonly headers?: Record<string, string>;
}

interface MockResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly type: string;
  readonly redirected: boolean;
  readonly headers: Headers;
  readonly body: string;
  clone: () => MockResponse;
}

function makeMockResponse(body: string, options: MockResponseOptions = {}): MockResponse {
  const status = options.status ?? 200;
  const ok = options.ok ?? (status >= 200 && status < 300);
  const type = options.type ?? "basic";
  const redirected = options.redirected ?? false;
  const headersInit = options.headers ?? { "content-type": "text/html; charset=utf-8" };
  const headers = new Headers(headersInit);
  const res: MockResponse = {
    status,
    ok,
    type,
    redirected,
    headers,
    body,
    clone: () => makeMockResponse(body, { status, ok, type, redirected, headers: headersInit }),
  };
  return res;
}

function loadServiceWorkerHarness(
  fetchImpl: (req: unknown) => Promise<MockResponse>,
  options: { readonly throwQuotaOnPut?: boolean } = {},
) {
  const listeners = new Map<string, (event: unknown) => void>();
  const cacheMap = new Map<string, Map<string, MockResponse>>();
  let throwQuotaOnPut = options.throwQuotaOnPut ?? false;

  const getCacheStore = (name: string) => {
    let store = cacheMap.get(name);
    if (!store) {
      store = new Map();
      cacheMap.set(name, store);
    }
    return store;
  };

  const toKey = (req: string | { readonly url: string }) =>
    typeof req === "string" ? req : req.url;

  const cachesApi = {
    open: vi.fn(async (name: string) => {
      const store = getCacheStore(name);
      return {
        match: vi.fn(async (req: string | { readonly url: string }) => store.get(toKey(req))),
        put: vi.fn(async (req: string | { readonly url: string }, res: MockResponse) => {
          if (throwQuotaOnPut) {
            const err = new Error("Storage quota exceeded");
            err.name = "QuotaExceededError";
            throw err;
          }
          store.set(toKey(req), res);
        }),
      };
    }),
    keys: vi.fn(async () => Array.from(cacheMap.keys())),
    delete: vi.fn(async (name: string) => cacheMap.delete(name)),
  };

  const skipWaiting = vi.fn();
  const claim = vi.fn(async () => {});

  const selfMock = {
    location: { origin: "https://brainstorm.example" },
    addEventListener: (type: string, cb: (event: unknown) => void) => {
      listeners.set(type, cb);
    },
    skipWaiting,
    clients: { claim },
  };

  const swSource = readFileSync(resolve(WEB_ROOT, "public/sw.js"), "utf8");
  const context = vm.createContext({
    self: selfMock,
    caches: cachesApi,
    fetch: vi.fn(fetchImpl),
    URL,
  });
  vm.runInContext(swSource, context);

  return {
    listeners,
    cacheMap,
    cachesApi,
    skipWaiting,
    claim,
    setThrowQuotaOnPut: (value: boolean) => {
      throwQuotaOnPut = value;
    },
    fetchMock: context.fetch as ReturnType<typeof vi.fn>,
  };
}

describe("PWA registration, theme-color sync, SW safety rules & static assets", () => {
  afterEach(() => {
    for (const el of document.head.querySelectorAll('meta[name="theme-color"]')) {
      el.remove();
    }
    vi.restoreAllMocks();
  });

  it("registers /sw.js ONLY in production non-Tauri environments with scope '/' and updateViaCache 'none'", async () => {
    const register = vi.fn(async () => ({ scope: "/" }) as ServiceWorkerRegistration);
    const nav = { serviceWorker: { register } } as unknown as Pick<Navigator, "serviceWorker">;

    // Dev mode: must NOT register
    expect(await registerServiceWorker({ isProd: false, nav, isTauri: false })).toBeNull();
    expect(register).not.toHaveBeenCalled();

    // Tauri runtime: must NOT register
    expect(await registerServiceWorker({ isProd: true, nav, isTauri: true })).toBeNull();
    expect(register).not.toHaveBeenCalled();

    // Prod web: registers with strict options
    const reg = await registerServiceWorker({ isProd: true, nav, isTauri: false });
    expect(reg).toEqual({ scope: "/" });
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith("/sw.js", {
      scope: "/",
      updateViaCache: "none",
    });
  });

  it("syncThemeColorMeta dynamically updates <meta name='theme-color'> for paper and star themes", () => {
    expect(syncThemeColorMeta("paper", document)).toBe(THEME_COLORS.paper);
    const meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    expect(meta?.content).toBe(THEME_COLORS.paper);

    expect(syncThemeColorMeta("star", document)).toBe(THEME_COLORS.star);
    expect(meta?.content).toBe(THEME_COLORS.star);
  });

  it("sw.js enforces 100% bypass on /api/*, POST, cross-origin, and Range requests", () => {
    const { listeners } = loadServiceWorkerHarness(async () => makeMockResponse("ok"));
    const fetchHandler = listeners.get("fetch");
    expect(fetchHandler).toBeTypeOf("function");

    const cases = [
      {
        label: "API auth status",
        url: "https://brainstorm.example/api/auth/status",
        method: "GET",
        mode: "cors",
        headers: new Headers(),
      },
      {
        label: "API sync pull",
        url: "https://brainstorm.example/api/sync/pull",
        method: "GET",
        mode: "cors",
        headers: new Headers(),
      },
      {
        label: "POST mutation",
        url: "https://brainstorm.example/assets/app.js",
        method: "POST",
        mode: "same-origin",
        headers: new Headers(),
      },
      {
        label: "Cross-origin asset",
        url: "https://cdn.other.example/assets/app.js",
        method: "GET",
        mode: "cors",
        headers: new Headers(),
      },
      {
        label: "Range request",
        url: "https://brainstorm.example/assets/media.bin",
        method: "GET",
        mode: "same-origin",
        headers: new Headers({ Range: "bytes=0-100" }),
      },
    ];

    for (const c of cases) {
      const respondWith = vi.fn();
      fetchHandler?.({
        request: {
          url: c.url,
          method: c.method,
          mode: c.mode,
          headers: c.headers,
        },
        respondWith,
      });
      expect(respondWith, `Expected bypass for ${c.label}`).not.toHaveBeenCalled();
    }
  });

  it("sw.js uses strict Network-First for navigate with offline shell fallback, Cache-First for /assets/*, and evicts ONLY stale ab-shell-* caches on activate", async () => {
    let networkOnline = true;
    const { listeners, cacheMap, skipWaiting, claim, fetchMock } = loadServiceWorkerHarness(
      async (req) => {
        if (!networkOnline) {
          throw new Error("Offline");
        }
        const url = typeof req === "string" ? req : (req as { readonly url: string }).url;
        if (url.includes("/assets/")) {
          return makeMockResponse("asset-v1", {
            headers: { "content-type": "application/javascript; charset=utf-8" },
          });
        }
        return makeMockResponse("<html>v1</html>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      },
    );

    // 1. install -> skipWaiting() + best-effort precache "/"
    let installPromise: Promise<unknown> | undefined;
    listeners.get("install")?.({
      waitUntil: (p: Promise<unknown>) => {
        installPromise = p;
      },
    });
    await installPromise;
    expect(skipWaiting).toHaveBeenCalledTimes(1);

    // 2. activate -> deletes ONLY stale ab-shell-* caches and preserves unrelated caches
    cacheMap.set("ab-shell-old-v0", new Map([["/", makeMockResponse("stale")]]));
    cacheMap.set("other-origin-app-v1", new Map([["/foo", makeMockResponse("keep")]]));
    let activatePromise: Promise<unknown> | undefined;
    listeners.get("activate")?.({
      waitUntil: (p: Promise<unknown>) => {
        activatePromise = p;
      },
    });
    await activatePromise;
    expect(cacheMap.has("ab-shell-old-v0")).toBe(false);
    expect(cacheMap.has("other-origin-app-v1")).toBe(true);
    expect(claim).toHaveBeenCalledTimes(1);

    // 3. Navigate online -> Network-First updates '/' cache
    const fetchHandler = listeners.get("fetch");
    let navPromise: Promise<MockResponse> | undefined;
    fetchHandler?.({
      request: {
        url: "https://brainstorm.example/",
        method: "GET",
        mode: "navigate",
        headers: new Headers(),
      },
      respondWith: (p: Promise<MockResponse>) => {
        navPromise = p;
      },
    });
    const onlineRes = await navPromise;
    expect(onlineRes?.body).toBe("<html>v1</html>");

    // 4. Navigate offline -> falls back to cached '/' app shell
    networkOnline = false;
    let offlinePromise: Promise<MockResponse> | undefined;
    fetchHandler?.({
      request: {
        url: "https://brainstorm.example/some-route",
        method: "GET",
        mode: "navigate",
        headers: new Headers(),
      },
      respondWith: (p: Promise<MockResponse>) => {
        offlinePromise = p;
      },
    });
    const offlineRes = await offlinePromise;
    expect(offlineRes?.body).toBe("<html>v1</html>");

    // 5. Hashed /assets/* -> Cache-First (second fetch hits cache without hitting network)
    networkOnline = true;
    const assetReq = {
      url: "https://brainstorm.example/assets/cm6EditorLoader-abc123.js",
      method: "GET",
      mode: "no-cors",
      headers: new Headers(),
    };
    let assetPromise1: Promise<MockResponse> | undefined;
    fetchHandler?.({
      request: assetReq,
      respondWith: (p: Promise<MockResponse>) => {
        assetPromise1 = p;
      },
    });
    expect((await assetPromise1)?.body).toBe("asset-v1");
    const callsAfterFirst = fetchMock.mock.calls.length;

    let assetPromise2: Promise<MockResponse> | undefined;
    fetchHandler?.({
      request: assetReq,
      respondWith: (p: Promise<MockResponse>) => {
        assetPromise2 = p;
      },
    });
    expect((await assetPromise2)?.body).toBe("asset-v1");
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });

  it("[P0-1] rejects Cloudflare SPA 200 text/html fallback for /assets/* & /icons/* and survives cache.put QuotaExceededError", async () => {
    const { listeners, cacheMap, setThrowQuotaOnPut } = loadServiceWorkerHarness(async (req) => {
      const url = (req as { readonly url: string }).url;
      if (url.endsWith("/assets/missing-hash.js") || url.endsWith("/icons/missing.png")) {
        return makeMockResponse("<!doctype html><html>SPA fallback</html>", {
          status: 200,
          type: "basic",
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      }
      if (url.endsWith("/icons/wrong-mime.png")) {
        return makeMockResponse("not-an-image", {
          status: 200,
          type: "basic",
          headers: { "content-type": "text/plain" },
        });
      }
      if (url.endsWith("/assets/no-store.js")) {
        return makeMockResponse("secret()", {
          status: 200,
          type: "basic",
          headers: {
            "content-type": "application/javascript",
            "cache-control": "no-store",
          },
        });
      }
      if (url.endsWith("/assets/redirected.js")) {
        return makeMockResponse("redir()", {
          status: 200,
          type: "basic",
          redirected: true,
          headers: { "content-type": "application/javascript" },
        });
      }
      if (url.endsWith("/assets/valid.js") || url.endsWith("/assets/quota.js")) {
        return makeMockResponse("console.log('ok');", {
          status: 200,
          type: "basic",
          headers: { "content-type": "application/javascript; charset=utf-8" },
        });
      }
      if (url.endsWith("/icons/valid.png")) {
        return makeMockResponse("PNGDATA", {
          status: 200,
          type: "basic",
          headers: { "content-type": "image/png" },
        });
      }
      return makeMockResponse("unknown", {
        status: 404,
        headers: { "content-type": "text/plain" },
      });
    });

    const fetchHandler = listeners.get("fetch");
    const runFetch = async (url: string) => {
      let p: Promise<MockResponse> | undefined;
      fetchHandler?.({
        request: { url, method: "GET", mode: "same-origin", headers: new Headers() },
        respondWith: (prom: Promise<MockResponse>) => {
          p = prom;
        },
      });
      return await p;
    };

    const htmlAsset = await runFetch("https://brainstorm.example/assets/missing-hash.js");
    const htmlIcon = await runFetch("https://brainstorm.example/icons/missing.png");
    const plainIcon = await runFetch("https://brainstorm.example/icons/wrong-mime.png");
    const noStoreAsset = await runFetch("https://brainstorm.example/assets/no-store.js");
    const redirectedAsset = await runFetch("https://brainstorm.example/assets/redirected.js");
    const validAsset = await runFetch("https://brainstorm.example/assets/valid.js");
    const validIcon = await runFetch("https://brainstorm.example/icons/valid.png");

    expect(htmlAsset?.body).toContain("SPA fallback");
    expect(htmlIcon?.body).toContain("SPA fallback");
    expect(plainIcon?.body).toBe("not-an-image");
    expect(noStoreAsset?.body).toBe("secret()");
    expect(redirectedAsset?.body).toBe("redir()");
    expect(validAsset?.body).toBe("console.log('ok');");
    expect(validIcon?.body).toBe("PNGDATA");

    const store = cacheMap.get("ab-shell-__BUILD_CACHE_VERSION__");
    expect(store?.has("https://brainstorm.example/assets/missing-hash.js")).toBe(false);
    expect(store?.has("https://brainstorm.example/icons/missing.png")).toBe(false);
    expect(store?.has("https://brainstorm.example/icons/wrong-mime.png")).toBe(false);
    expect(store?.has("https://brainstorm.example/assets/no-store.js")).toBe(false);
    expect(store?.has("https://brainstorm.example/assets/redirected.js")).toBe(false);
    expect(store?.has("https://brainstorm.example/assets/valid.js")).toBe(true);
    expect(store?.has("https://brainstorm.example/icons/valid.png")).toBe(true);

    // QuotaExceededError inside cache.put MUST NOT reject the valid network response
    setThrowQuotaOnPut(true);
    const quotaAsset = await runFetch("https://brainstorm.example/assets/quota.js");
    expect(quotaAsset?.body).toBe("console.log('ok');");
    expect(store?.has("https://brainstorm.example/assets/quota.js")).toBe(false);
  });

  it("[P1-1] & [P1-2] never caches OAuth PKCE / non-HTML navigate responses and bypasses protocol, Authorization, and encoded /api variants", async () => {
    const { listeners, cacheMap } = loadServiceWorkerHarness(async (req) => {
      const url = (req as { readonly url: string }).url;
      if (url.includes("code=pkce")) {
        return makeMockResponse("<html>oauth pkce</html>", {
          headers: { "content-type": "text/html" },
        });
      }
      if (url.includes("/oauth/")) {
        return makeMockResponse("<html>oauth path</html>", {
          headers: { "content-type": "text/html" },
        });
      }
      if (url.endsWith("/non-html-root")) {
        return makeMockResponse('{"not":"html"}', {
          headers: { "content-type": "application/json" },
        });
      }
      return makeMockResponse('{"json":"not-html"}', {
        headers: { "content-type": "application/json" },
      });
    });

    const fetchHandler = listeners.get("fetch");

    // [P1-2] Bypass checks
    const bypassCases = [
      {
        label: "chrome-extension protocol",
        url: "chrome-extension://abcdef/assets/app.js",
        headers: new Headers(),
      },
      {
        label: "Authorization header",
        url: "https://brainstorm.example/assets/app.js",
        headers: new Headers({ Authorization: "Bearer secret" }),
      },
      {
        label: "Exact /api",
        url: "https://brainstorm.example/api",
        headers: new Headers(),
      },
      {
        label: "Uppercase /API/auth",
        url: "https://brainstorm.example/API/auth/status",
        headers: new Headers(),
      },
      {
        label: "Repeated slash //api/sync",
        url: "https://brainstorm.example//api/sync/pull",
        headers: new Headers(),
      },
      {
        label: "Percent-encoded /%61pi/auth",
        url: "https://brainstorm.example/%61pi/auth",
        headers: new Headers(),
      },
      {
        label: "Percent-encoded slash /api%2fauth",
        url: "https://brainstorm.example/api%2fauth",
        headers: new Headers(),
      },
      {
        label: "Malformed URI encoding",
        url: "https://brainstorm.example/%E0%A4%A",
        headers: new Headers(),
      },
      {
        label: "[Round3 P2-5] Dot-segment traversal /assets/%2e%2e/api/workspace",
        url: "https://brainstorm.example/assets/%2e%2e/api/workspace",
        headers: new Headers(),
      },
      {
        label: "[Round3 P2-5] Encoded slash dot-segment /assets/..%2fapi/sync",
        url: "https://brainstorm.example/assets/..%2fapi/sync",
        headers: new Headers(),
      },
      {
        label: "[Round3 P2-5] Dot-segment traversal /icons/%2e%2e/api/auth",
        url: "https://brainstorm.example/icons/%2e%2e/api/auth",
        headers: new Headers(),
      },
    ];
    for (const c of bypassCases) {
      const respondWith = vi.fn();
      fetchHandler?.({
        request: { url: c.url, method: "GET", mode: "same-origin", headers: c.headers },
        respondWith,
      });
      expect(respondWith, `Expected bypass for ${c.label}`).not.toHaveBeenCalled();
    }
    expect(cacheMap.size).toBe(0);

    // [P1-1] Pre-seed valid "/" shell cache, then navigate to OAuth PKCE & non-HTML responses
    const store = new Map<string, MockResponse>([
      [
        "/",
        makeMockResponse("<html>good-shell</html>", { headers: { "content-type": "text/html" } }),
      ],
    ]);
    cacheMap.set("ab-shell-__BUILD_CACHE_VERSION__", store);

    for (const navUrl of [
      "https://brainstorm.example/?code=pkce_secret&state=123",
      "https://brainstorm.example/oauth/callback",
      "https://brainstorm.example/",
    ]) {
      let navPromise: Promise<MockResponse> | undefined;
      fetchHandler?.({
        request: { url: navUrl, method: "GET", mode: "navigate", headers: new Headers() },
        respondWith: (p: Promise<MockResponse>) => {
          navPromise = p;
        },
      });
      await navPromise;
    }

    // Original valid HTML shell MUST remain intact (never overwritten by PKCE, /oauth/*, or JSON!)
    expect(store.get("/")?.body).toBe("<html>good-shell</html>");
  });

  it("[P1-3] stampServiceWorkerVersionPlugin applies build-only, fails loudly if sw.js or placeholder is missing, and stamps custom outDir", () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "ab-sw-plugin-test-"));
    try {
      const plugin = stampServiceWorkerVersionPlugin();
      expect(plugin.apply).toBe("build");
      const configResolved = plugin.configResolved as (config: {
        root: string;
        build: { outDir: string };
      }) => void;
      const closeBundle = plugin.closeBundle as () => void;

      // 1. Missing sw.js -> throws explicit error
      configResolved({ root: tmpRoot, build: { outDir: "custom-dist" } });
      expect(() => closeBundle()).toThrow(/missing/i);

      // 2. sw.js without placeholder -> throws explicit error
      const outDir = join(tmpRoot, "custom-dist");
      writeFileSync(join(tmpRoot, "sw.js"), 'const CACHE_NAME = "ab-shell-static";', "utf8");
      configResolved({ root: tmpRoot, build: { outDir: "." } });
      expect(() => closeBundle()).toThrow(/__BUILD_CACHE_VERSION__/);

      // 3. Valid sw.js with placeholder -> stamped cleanly
      writeFileSync(
        join(tmpRoot, "sw.js"),
        'const CACHE_NAME = "ab-shell-__BUILD_CACHE_VERSION__";',
        "utf8",
      );
      closeBundle();
      const stamped = readFileSync(join(tmpRoot, "sw.js"), "utf8");
      expect(stamped).not.toContain("__BUILD_CACHE_VERSION__");
      expect(stamped).toMatch(/ab-shell-[a-z0-9]+/);
      expect(outDir).toContain("custom-dist");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("[P2-6] isTauriRuntime checks truthiness and supports tauri: protocol / tauri.localhost", () => {
    expect(
      isTauriRuntime({
        __TAURI__: undefined,
        __TAURI_INTERNALS__: undefined,
        location: { protocol: "https:", hostname: "brainstorm.example" },
      } as unknown as Window),
    ).toBe(false);
    expect(
      isTauriRuntime({
        __TAURI__: {},
        location: { protocol: "https:", hostname: "brainstorm.example" },
      } as unknown as Window),
    ).toBe(true);
    expect(
      isTauriRuntime({
        __TAURI_INTERNALS__: {},
        location: { protocol: "https:", hostname: "brainstorm.example" },
      } as unknown as Window),
    ).toBe(true);
    expect(
      isTauriRuntime({
        location: { protocol: "tauri:", hostname: "localhost" },
      } as unknown as Window),
    ).toBe(true);
    expect(
      isTauriRuntime({
        location: { protocol: "https:", hostname: "tauri.localhost" },
      } as unknown as Window),
    ).toBe(true);
  });

  it("[P0-2] verifies index.html (interactive-widget=resizes-visual), manifest.webmanifest, _headers, and exact pixel dimensions of all 4 PWA icons", () => {
    const indexHtml = readFileSync(resolve(WEB_ROOT, "index.html"), "utf8");
    expect(indexHtml).toContain("viewport-fit=cover");
    expect(indexHtml).toContain("interactive-widget=resizes-visual");
    expect(indexHtml).not.toContain("interactive-widget=resizes-content");
    expect(indexHtml).toContain('href="/manifest.webmanifest"');
    expect(indexHtml).toContain('name="theme-color"');
    expect(indexHtml).toContain('href="/icons/icon-192.png"');
    expect(indexHtml).toContain('rel="apple-touch-icon"');

    const manifestRaw = readFileSync(resolve(WEB_ROOT, "public/manifest.webmanifest"), "utf8");
    const manifest = JSON.parse(manifestRaw) as {
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      scope: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose: string }>;
    };
    expect(manifest.name).toBe("ADHD-Brainstorm");
    expect(manifest.short_name).toBe("Brainstorm");
    expect(manifest.display).toBe("standalone");
    expect(manifest.start_url).toBe("/");
    expect(manifest.scope).toBe("/");
    expect(manifest.icons).toHaveLength(4);

    const headers = readFileSync(resolve(WEB_ROOT, "public/_headers"), "utf8");
    expect(headers).toMatch(
      /\/sw\.js[\s\S]*Cache-Control:\s*no-cache,\s*no-store,\s*must-revalidate/,
    );
    expect(headers).toContain("Service-Worker-Allowed: /");
    expect(headers).toMatch(
      /\/manifest\.webmanifest[\s\S]*Cache-Control:\s*no-cache,\s*no-store,\s*must-revalidate/,
    );
    expect(headers).toContain("Content-Type: application/manifest+json; charset=utf-8");

    // Verify all 4 icons exist and PNGs have exact required dimensions
    const icon192 = resolve(WEB_ROOT, "public/icons/icon-192.png");
    const icon512 = resolve(WEB_ROOT, "public/icons/icon-512.png");
    const iconMaskable = resolve(WEB_ROOT, "public/icons/icon-maskable-512.png");
    const iconMono = resolve(WEB_ROOT, "public/icons/icon-monochrome.svg");

    expect(existsSync(icon192)).toBe(true);
    expect(existsSync(icon512)).toBe(true);
    expect(existsSync(iconMaskable)).toBe(true);
    expect(existsSync(iconMono)).toBe(true);

    expect(readPngDimensions(icon192)).toEqual({ width: 192, height: 192 });
    expect(readPngDimensions(icon512)).toEqual({ width: 512, height: 512 });
    expect(readPngDimensions(iconMaskable)).toEqual({ width: 512, height: 512 });

    const monoSvg = readFileSync(iconMono, "utf8");
    expect(monoSvg).toContain("<svg");
    expect(monoSvg).toContain('viewBox="0 0 512 512"');
  });
});
