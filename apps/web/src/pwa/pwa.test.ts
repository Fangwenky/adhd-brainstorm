import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { THEME_COLORS } from "../themes/pwaThemeColors.js";
import { registerServiceWorker, syncThemeColorMeta } from "./registerServiceWorker.js";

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

interface MockResponse {
  readonly ok: boolean;
  readonly type: string;
  readonly body: string;
  clone: () => MockResponse;
}

function makeMockResponse(body: string, ok = true, type = "basic"): MockResponse {
  const res: MockResponse = {
    ok,
    type,
    body,
    clone: () => makeMockResponse(body, ok, type),
  };
  return res;
}

function loadServiceWorkerHarness(fetchImpl: (req: unknown) => Promise<MockResponse>) {
  const listeners = new Map<string, (event: unknown) => void>();
  const cacheMap = new Map<string, Map<string, MockResponse>>();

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

  it("sw.js uses strict Network-First for navigate with offline shell fallback, Cache-First for /assets/*, and evicts stale caches on activate", async () => {
    let networkOnline = true;
    const { listeners, cacheMap, skipWaiting, claim, fetchMock } = loadServiceWorkerHarness(
      async (req) => {
        if (!networkOnline) {
          throw new Error("Offline");
        }
        const url = (req as { readonly url: string }).url;
        if (url.includes("/assets/")) {
          return makeMockResponse("asset-v1", true, "basic");
        }
        return makeMockResponse("<html>v1</html>", true, "basic");
      },
    );

    // 1. install -> skipWaiting()
    listeners.get("install")?.({});
    expect(skipWaiting).toHaveBeenCalledTimes(1);

    // 2. activate -> deletes stale caches and calls clients.claim()
    cacheMap.set("ab-shell-old-v0", new Map([["/", makeMockResponse("stale")]]));
    let activatePromise: Promise<unknown> | undefined;
    listeners.get("activate")?.({
      waitUntil: (p: Promise<unknown>) => {
        activatePromise = p;
      },
    });
    await activatePromise;
    expect(cacheMap.has("ab-shell-old-v0")).toBe(false);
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

  it("verifies index.html, manifest.webmanifest, _headers, and exact pixel dimensions of all 4 PWA icons", () => {
    const indexHtml = readFileSync(resolve(WEB_ROOT, "index.html"), "utf8");
    expect(indexHtml).toContain("viewport-fit=cover");
    expect(indexHtml).toContain("interactive-widget=resizes-content");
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
