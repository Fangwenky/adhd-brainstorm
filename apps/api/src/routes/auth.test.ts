import { afterEach, describe, expect, it } from "vitest";
import { type Bindings, createApp } from "../app.js";
import { createTestD1Database, type TestD1Handle } from "../test/sqlite-d1.js";

function extractCookieValue(setCookieHeader: string | null, name: string): string | null {
  if (!setCookieHeader) {
    return null;
  }
  const match = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(setCookieHeader);
  return match?.[1] ?? null;
}

describe("single-owner auth, CORS allowlist & security headers", () => {
  const handles: TestD1Handle[] = [];

  function setupTestEnv(overrides: Partial<Bindings> = {}, initialTimeMs = 1_700_000_000_000) {
    const handle = createTestD1Database();
    handles.push(handle);
    let currentTime = initialTimeMs;
    const app = createApp({ now: () => currentTime });
    const env: Bindings = {
      DB: handle.db,
      ALLOWED_ORIGINS: "tauri://localhost,http://tauri.localhost",
      ...overrides,
    };
    return {
      app,
      env,
      handle,
      advanceMs: (delta: number) => {
        currentTime += delta;
      },
    };
  }

  afterEach(() => {
    while (handles.length > 0) {
      handles.pop()?.close();
    }
  });

  it("reports status before and after setup without leaking secrets and blocks second setup", async () => {
    const { app, env, handle } = setupTestEnv();

    const beforeRes = await app.request("https://worker.example/api/auth/status", {}, env);
    expect(beforeRes.status).toBe(200);
    expect(await beforeRes.json()).toEqual({
      initialized: false,
      authenticated: false,
      hasEnvPassword: false,
      hasUsername: false,
      username: null,
      vaultSalt: null,
    });
    expect(beforeRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(beforeRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(beforeRes.headers.get("cache-control")).toBe("no-store");

    // Atomic first-time setup (Web cookie mode)
    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "my-strong-owner-password" }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const setCookie = setupRes.headers.get("set-cookie");
    expect(setCookie).toContain("ab_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("Secure");
    expect(setCookie).toContain("SameSite=Lax");
    expect(setCookie).toContain("Path=/");

    // Verify stored PBKDF2-SHA256 hash format in D1 meta
    const storedHashRow = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_password_hash'")
      .get() as { value: string } | undefined;
    expect(storedHashRow?.value).toMatch(
      /^pbkdf2_sha256\$100000\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/,
    );

    // Authenticated status via returned cookie
    const cookieToken = extractCookieValue(setCookie, "ab_session");
    expect(cookieToken).toBeTruthy();
    const afterRes = await app.request(
      "https://worker.example/api/auth/status",
      { headers: { cookie: `ab_session=${cookieToken}` } },
      env,
    );
    expect(afterRes.status).toBe(200);
    const afterBody = (await afterRes.json()) as Record<string, unknown>;
    expect(afterBody).toMatchObject({
      initialized: true,
      authenticated: true,
      hasEnvPassword: false,
      hasUsername: false,
      username: null,
    });
    expect(typeof afterBody.vaultSalt).toBe("string");
    expect((afterBody.vaultSalt as string).length).toBeGreaterThan(20);

    // Second setup attempt must be atomically rejected with 409
    const secondSetup = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "attacker-override-password" }),
      },
      env,
    );
    expect(secondSetup.status).toBe(409);
  });

  it("rejects /setup when OWNER_PASSWORD is set and auto-hashes OWNER_PASSWORD on first login", async () => {
    const { app, env, handle } = setupTestEnv({ OWNER_PASSWORD: "env-bootstrap-password" });

    const statusRes = await app.request("https://worker.example/api/auth/status", {}, env);
    expect(statusRes.status).toBe(200);
    expect(await statusRes.json()).toEqual({
      initialized: true,
      authenticated: false,
      hasEnvPassword: true,
      hasUsername: false,
      username: null,
      vaultSalt: null,
    });

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "cannot-overwrite-env" }),
      },
      env,
    );
    expect(setupRes.status).toBe(409);

    // Desktop login bootstraps and auto-hashes OWNER_PASSWORD into D1
    const loginRes = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "env-bootstrap-password", client: "desktop" }),
      },
      env,
    );
    expect(loginRes.status).toBe(200);
    const body = (await loginRes.json()) as { ok: boolean; token: string; expiresAt: number };
    expect(body.ok).toBe(true);
    expect(typeof body.token).toBe("string");
    expect(body.expiresAt).toBeGreaterThan(1_700_000_000_000);

    // Confirm hash persisted to D1 meta
    const storedHashRow = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_password_hash'")
      .get() as { value: string } | undefined;
    expect(storedHashRow?.value).toMatch(/^pbkdf2_sha256\$100000\$/);

    // Confirm Bearer token authenticates protected endpoints
    const authStatus = await app.request(
      "https://worker.example/api/auth/status",
      { headers: { authorization: `Bearer ${body.token}` } },
      env,
    );
    const authStatusBody = (await authStatus.json()) as Record<string, unknown>;
    expect(authStatusBody).toMatchObject({
      initialized: true,
      authenticated: true,
      hasEnvPassword: true,
      hasUsername: false,
      username: null,
    });
    expect(typeof authStatusBody.vaultSalt).toBe("string");

    // Env-managed OWNER_PASSWORD rejects /change-password
    const envChangeRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${body.token}`,
        },
        body: JSON.stringify({
          currentPassword: "env-bootstrap-password",
          newPassword: "cannot-rotate-env-pass",
        }),
      },
      env,
    );
    expect(envChangeRes.status).toBe(409);
  });

  it("enforces 5-attempt 60s brute-force lockout persisted in D1 and resets on valid login", async () => {
    const { app, env, advanceMs } = setupTestEnv();

    await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "correct-horse-battery" }),
      },
      env,
    );

    // Attempts 1-4 fail with 401
    for (let i = 0; i < 4; i += 1) {
      const res = await app.request(
        "https://worker.example/api/auth/login",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ password: "wrong-password" }),
        },
        env,
      );
      expect(res.status).toBe(401);
    }

    // 5th consecutive failure triggers 60s 429 lockout
    const fifth = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "wrong-password" }),
      },
      env,
    );
    expect(fifth.status).toBe(429);
    expect(fifth.headers.get("retry-after")).toBe("60");

    // Even the correct password is rejected during the 60s lockout window
    advanceMs(30_000);
    const duringLockout = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "correct-horse-battery" }),
      },
      env,
    );
    expect(duringLockout.status).toBe(429);
    expect(Number(duringLockout.headers.get("retry-after"))).toBe(30);

    // After 60s window expires, valid login succeeds and resets the failure counter
    advanceMs(31_000);
    const unlockedLogin = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "correct-horse-battery" }),
      },
      env,
    );
    expect(unlockedLogin.status).toBe(200);

    // Counter was reset: a single wrong password returns 401, not 429
    const freshWrong = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "wrong-password" }),
      },
      env,
    );
    expect(freshWrong.status).toBe(401);
  });

  it("increments token version on change-password and immediately revokes all older tokens", async () => {
    const { app, env } = setupTestEnv();

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "initial-owner-pass", client: "desktop" }),
      },
      env,
    );
    const { token: oldToken1 } = (await setupRes.json()) as { token: string };

    const loginRes = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "initial-owner-pass", client: "desktop" }),
      },
      env,
    );
    const { token: oldToken2 } = (await loginRes.json()) as { token: string };

    // Both old tokens work before password change
    const beforeSync = await app.request(
      "https://worker.example/api/sync/snapshot",
      { headers: { authorization: `Bearer ${oldToken2}` } },
      env,
    );
    expect(beforeSync.status).toBe(200);

    // Wrong current password rejected
    const badChange = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${oldToken1}`,
        },
        body: JSON.stringify({ currentPassword: "wrong", newPassword: "rotated-owner-pass" }),
      },
      env,
    );
    expect(badChange.status).toBe(401);

    // Valid password change issues new token with incremented ver
    const changeRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${oldToken1}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-owner-pass",
          newPassword: "rotated-owner-pass",
          client: "desktop",
        }),
      },
      env,
    );
    expect(changeRes.status).toBe(200);
    const { token: newToken } = (await changeRes.json()) as { token: string };

    // All previously issued tokens immediately fail with 401
    for (const staleToken of [oldToken1, oldToken2]) {
      const staleRes = await app.request(
        "https://worker.example/api/sync/snapshot",
        { headers: { authorization: `Bearer ${staleToken}` } },
        env,
      );
      expect(staleRes.status).toBe(401);
    }

    // New token works immediately
    const newRes = await app.request(
      "https://worker.example/api/sync/snapshot",
      { headers: { authorization: `Bearer ${newToken}` } },
      env,
    );
    expect(newRes.status).toBe(200);

    // Logout clears session cookie
    const logoutRes = await app.request(
      "https://worker.example/api/auth/logout",
      { method: "POST" },
      env,
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("enforces exact CORS origin allowlist and never emits wildcard with credentials", async () => {
    const { app, env } = setupTestEnv({
      ALLOWED_ORIGINS: "tauri://localhost, http://tauri.localhost, *",
    });

    // Allowed Tauri preflight
    const preflightAllowed = await app.request(
      "https://worker.example/api/sync/pull",
      {
        method: "OPTIONS",
        headers: { origin: "tauri://localhost" },
      },
      env,
    );
    expect(preflightAllowed.status).toBe(204);
    expect(preflightAllowed.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
    expect(preflightAllowed.headers.get("access-control-allow-credentials")).toBe("true");
    expect(preflightAllowed.headers.get("vary")).toContain("Origin");

    // Allowed actual request
    const actualAllowed = await app.request(
      "https://worker.example/api/auth/status",
      { headers: { origin: "http://tauri.localhost" } },
      env,
    );
    expect(actualAllowed.status).toBe(200);
    expect(actualAllowed.headers.get("access-control-allow-origin")).toBe("http://tauri.localhost");
    expect(actualAllowed.headers.get("access-control-allow-credentials")).toBe("true");

    // Disallowed cross-origin rejected even though "*" was present in ALLOWED_ORIGINS
    const disallowedPreflight = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "OPTIONS",
        headers: { origin: "https://evil.example" },
      },
      env,
    );
    expect(disallowedPreflight.status).toBe(403);
    expect(disallowedPreflight.headers.get("access-control-allow-origin")).toBeNull();

    const disallowedRequest = await app.request(
      "https://worker.example/api/auth/status",
      { headers: { origin: "https://evil.example" } },
      env,
    );
    expect(disallowedRequest.status).toBe(403);
    expect(disallowedRequest.headers.get("access-control-allow-origin")).toBeNull();
    expect(disallowedRequest.headers.get("vary")).toContain("Origin");

    // [R2 P2-8] Reject http/https origins containing path, query, hash, or trailing slash
    for (const malformedOrigin of [
      "http://tauri.localhost/path",
      "http://tauri.localhost/",
      "http://tauri.localhost?foo=1",
      "http://tauri.localhost#frag",
      "tauri://localhost/extra",
    ]) {
      const malformedRes = await app.request(
        "https://worker.example/api/auth/status",
        { headers: { origin: malformedOrigin } },
        env,
      );
      expect(malformedRes.status).toBe(403);
      expect(malformedRes.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  it("atomically increments failed login attempts under concurrency without dropping increments", async () => {
    const { app, env, advanceMs } = setupTestEnv();

    await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ password: "concurrent-owner-pass" }),
      },
      env,
    );

    // Fire 6 wrong-password logins concurrently: atomic SQL must never drop increments
    const responses = await Promise.all(
      Array.from({ length: 6 }, () =>
        app.request(
          "https://worker.example/api/auth/login",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ password: "wrong-concurrent-password" }),
          },
          env,
        ),
      ),
    );

    const statuses = responses.map((r) => r.status).sort((a, b) => a - b);
    expect(statuses.filter((s) => s === 401)).toHaveLength(4);
    expect(statuses.filter((s) => s === 429)).toHaveLength(2);

    // Next attempt (even with correct password) is locked out with 429
    const locked = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "concurrent-owner-pass" }),
      },
      env,
    );
    expect(locked.status).toBe(429);

    // After 60s lockout window expires, a wrong attempt cleanly resets count to 1 (401, not 429)
    advanceMs(61_000);
    const postWindowWrong = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "still-wrong-password" }),
      },
      env,
    );
    expect(postWindowWrong.status).toBe(401);
  });

  it("enforces brute-force lockout on change-password and atomically increments auth_token_version", async () => {
    const { app, env, handle, advanceMs } = setupTestEnv();

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "owner-pass-v1", client: "desktop" }),
      },
      env,
    );
    const { token } = (await setupRes.json()) as { token: string };

    // 5 failed change-password attempts trigger 429 lockout
    for (let i = 0; i < 4; i += 1) {
      const res = await app.request(
        "https://worker.example/api/auth/change-password",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ currentPassword: "wrong-pass", newPassword: "owner-pass-v2" }),
        },
        env,
      );
      expect(res.status).toBe(401);
    }

    const fifth = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ currentPassword: "wrong-pass", newPassword: "owner-pass-v2" }),
      },
      env,
    );
    expect(fifth.status).toBe(429);
    expect(fifth.headers.get("retry-after")).toBe("60");

    // Even valid currentPassword is blocked during lockout
    const duringLockout = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "owner-pass-v1",
          newPassword: "owner-pass-v2",
          client: "desktop",
        }),
      },
      env,
    );
    expect(duringLockout.status).toBe(429);

    // After lockout expires, two successive rotations atomically increment auth_token_version 1 -> 2 -> 3
    advanceMs(61_000);
    const rot1 = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "owner-pass-v1",
          newPassword: "owner-pass-v2",
          client: "desktop",
        }),
      },
      env,
    );
    expect(rot1.status).toBe(200);
    const { token: token2 } = (await rot1.json()) as { token: string };

    const rot2 = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token2}`,
        },
        body: JSON.stringify({
          currentPassword: "owner-pass-v2",
          newPassword: "owner-pass-v3",
          client: "desktop",
        }),
      },
      env,
    );
    expect(rot2.status).toBe(200);

    const verRow = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_token_version'")
      .get() as { value: string } | undefined;
    expect(verRow?.value).toBe("3");
  });

  it("enforces Content-Type, Sec-Fetch-Site CSRF guard, max password length, and Vary: Origin", async () => {
    const { app, env } = setupTestEnv();

    // Vary: Origin present even without Origin header
    const healthRes = await app.request("https://worker.example/api/health", {}, env);
    expect(healthRes.headers.get("vary")).toContain("Origin");

    // Missing or wrong Content-Type on JSON POST rejected with 415
    const missingCt = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        body: JSON.stringify({ password: "valid-owner-password" }),
      },
      env,
    );
    expect(missingCt.status).toBe(415);

    const wrongCt = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: JSON.stringify({ password: "valid-owner-password" }),
      },
      env,
    );
    expect(wrongCt.status).toBe(415);

    // Setup with cookie session
    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json; charset=utf-8" },
        body: JSON.stringify({ password: "valid-owner-password" }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const cookieToken = extractCookieValue(setupRes.headers.get("set-cookie"), "ab_session");
    expect(cookieToken).toBeTruthy();

    // Oversized password (> 1024 chars) rejected with 400 before PBKDF2
    const hugePasswordRes = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "x".repeat(1025) }),
      },
      env,
    );
    expect(hugePasswordRes.status).toBe(400);

    // Cookie-bearing state-changing request missing Origin with Sec-Fetch-Site: cross-site / same-site rejected
    for (const forbiddenFetchSite of ["cross-site", "same-site"]) {
      const csrfRes = await app.request(
        "https://worker.example/api/auth/logout",
        {
          method: "POST",
          headers: {
            cookie: `ab_session=${cookieToken}`,
            "sec-fetch-site": forbiddenFetchSite,
          },
        },
        env,
      );
      expect(csrfRes.status).toBe(403);
      expect(csrfRes.headers.get("vary")).toContain("Origin");
    }

    // Sec-Fetch-Site: same-origin or none allowed
    for (const allowedFetchSite of ["same-origin", "none"]) {
      const okRes = await app.request(
        "https://worker.example/api/auth/logout",
        {
          method: "POST",
          headers: {
            cookie: `ab_session=${cookieToken}`,
            "sec-fetch-site": allowedFetchSite,
          },
        },
        env,
      );
      expect(okRes.status).toBe(200);
    }
  });

  it("[PR17 R2 P1-2, P2-1, P2-4] rejects same-salt rotation, rolls back atomically on concurrent v2 profile insert (409), avoids bumping last_seq on 0-row updates, and returns 409 for env-managed username", async () => {
    const { app, env, handle } = setupTestEnv();

    // 1. Atomic /setup consolidates all meta writes in one batch
    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          password: "initial-owner-pass",
          username: "owner_one",
          client: "desktop",
        }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const { token, vaultSalt: initialSalt } = (await setupRes.json()) as {
      token: string;
      vaultSalt: string;
    };
    expect(initialSalt).toBeTruthy();

    // Duplicate /setup returns 409
    const dupSetup = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "another-owner-pass" }),
      },
      env,
    );
    expect(dupSetup.status).toBe(409);

    // 2. Env-managed OWNER_USERNAME rejects /set-username with 409 Conflict
    const envUsernameRes = await app.request(
      "https://worker.example/api/auth/set-username",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ username: "other_user", currentPassword: "initial-owner-pass" }),
      },
      { ...env, OWNER_USERNAME: "env_locked_user" },
    );
    expect(envUsernameRes.status).toBe(409);

    // Seed an active v2 provider_profile bound to initialSalt
    const v2SecretInitial = JSON.stringify({
      v: 2,
      salt: initialSalt,
      iv: "MTIzNDU2Nzg5MDEy",
      ct: "Y2lwaGVydGV4dC1pbmktMQ==",
    });
    handle.sqlite
      .prepare(
        `INSERT INTO provider_profiles (
          id, name, adapter_kind, base_url, default_model, config_json,
          encrypted_secret, sync_scope, created_at, updated_at, deleted_at,
          client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "prof-rot-1",
        "Primary Cloud",
        "openai_compat",
        "https://api.openai.com/v1",
        "gpt-4o-mini",
        "{}",
        v2SecretInitial,
        "cloud",
        1000,
        1000,
        null,
        1,
        "client-a",
        1,
      );
    handle.sqlite.exec("UPDATE sync_state SET last_seq = 1 WHERE id = 1");

    // 3. Reject same-salt rotation with HTTP 400
    const sameSaltRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-owner-pass",
          newPassword: "rotated-owner-pass",
          newVaultSalt: initialSalt,
          reencryptedSecrets: [{ profileId: "prof-rot-1", encryptedSecret: v2SecretInitial }],
          client: "desktop",
        }),
      },
      env,
    );
    expect(sameSaltRes.status).toBe(400);

    // 4. Simulate TOCTOU race: a concurrent sync/push inserts a NEW active v2 profile (with old salt)
    // right before db.batch() executes -> atomic SQL assertion MUST roll back the entire batch and return 409!
    const nextSalt = btoa("brand-new-rotated-salt-32-bytes!");
    const v2SecretRotated = JSON.stringify({
      v: 2,
      salt: nextSalt,
      iv: "MTIzNDU2Nzg5MDEy",
      ct: "Y2lwaGVydGV4dC1yb3RhdGVk",
    });

    const originalBatch = env.DB.batch.bind(env.DB);
    let injectedRace = false;
    const racingDb = Object.create(env.DB) as D1Database;
    racingDb.batch = async <T = unknown>(statements: D1PreparedStatement[]) => {
      if (!injectedRace) {
        injectedRace = true;
        handle.sqlite
          .prepare(
            `INSERT INTO provider_profiles (
              id, name, adapter_kind, base_url, default_model, config_json,
              encrypted_secret, sync_scope, created_at, updated_at, deleted_at,
              client_rev, client_id, seq
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "prof-raced-in",
            "Raced Profile",
            "openai_compat",
            "https://api.openai.com/v1",
            "gpt-4o-mini",
            "{}",
            v2SecretInitial,
            "cloud",
            1500,
            1500,
            null,
            1,
            "client-b",
            2,
          );
        handle.sqlite.exec("UPDATE sync_state SET last_seq = 2 WHERE id = 1");
      }
      return originalBatch<T>(statements);
    };

    const raceRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-owner-pass",
          newPassword: "rotated-owner-pass",
          newVaultSalt: nextSalt,
          reencryptedSecrets: [{ profileId: "prof-rot-1", encryptedSecret: v2SecretRotated }],
          client: "desktop",
        }),
      },
      { ...env, DB: racingDb },
    );
    expect(raceRes.status).toBe(409);

    // Verify full rollback: auth_vault_salt, token_version, prof-rot-1 secret, and last_seq are untouched!
    const saltAfterRollback = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_vault_salt'")
      .get() as { value: string };
    expect(saltAfterRollback.value).toBe(initialSalt);
    const prof1AfterRollback = handle.sqlite
      .prepare("SELECT encrypted_secret FROM provider_profiles WHERE id = 'prof-rot-1'")
      .get() as { encrypted_secret: string };
    expect(prof1AfterRollback.encrypted_secret).toBe(v2SecretInitial);
    const seqAfterRollback = handle.sqlite
      .prepare("SELECT last_seq FROM sync_state WHERE id = 1")
      .get() as { last_seq: number };
    expect(seqAfterRollback.last_seq).toBe(2);

    // 5. Concurrent deletion of prof-raced-in right before batch -> 0-row update does NOT bump last_seq!
    let injectedDelete = false;
    const deletingRaceDb = Object.create(env.DB) as D1Database;
    deletingRaceDb.batch = async <T = unknown>(statements: D1PreparedStatement[]) => {
      if (!injectedDelete) {
        injectedDelete = true;
        handle.sqlite
          .prepare("UPDATE provider_profiles SET deleted_at = 2000 WHERE id = 'prof-raced-in'")
          .run();
      }
      return originalBatch<T>(statements);
    };

    const successRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-owner-pass",
          newPassword: "rotated-owner-pass",
          newVaultSalt: nextSalt,
          reencryptedSecrets: [
            { profileId: "prof-rot-1", encryptedSecret: v2SecretRotated },
            { profileId: "prof-raced-in", encryptedSecret: v2SecretRotated },
          ],
          client: "desktop",
        }),
      },
      { ...env, DB: deletingRaceDb },
    );
    expect(successRes.status).toBe(200);
    const successBody = (await successRes.json()) as {
      reencryptedCount: number;
      serverSeq: number;
      vaultSalt: string;
    };
    // Only prof-rot-1 was active and updated; prof-raced-in was 0-row so last_seq advanced by 1 (2 -> 3), NOT 2!
    expect(successBody.reencryptedCount).toBe(1);
    expect(successBody.serverSeq).toBe(3);
    expect(successBody.vaultSalt).toBe(nextSalt);
  });

  it("[PR17 R3 P2-5] rejects password rotation when an active v2 provider_profile has malformed salt: null (IS NOT ? guard)", async () => {
    const { app, env, handle } = setupTestEnv();
    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          password: "initial-owner-pass",
          client: "desktop",
        }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const { token, vaultSalt: initialSalt } = (await setupRes.json()) as {
      token: string;
      vaultSalt: string;
    };

    // Insert a malformed v2 provider_profile where $.salt is JSON null (NULL != ? would bypass in SQLite!)
    const malformedNullSaltSecret = JSON.stringify({
      v: 2,
      alg: "AES-256-GCM",
      salt: null,
      iv: "aXZudWxs",
      ct: "Y3RudWxs",
    });
    handle.sqlite
      .prepare(
        `INSERT INTO provider_profiles (
          id, name, adapter_kind, base_url, default_model, config_json,
          encrypted_secret, sync_scope, created_at, updated_at, deleted_at,
          client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "prof-null-salt",
        "Malformed Null Salt",
        "openai_compat",
        "https://api.openai.com/v1",
        "gpt-4o-mini",
        "{}",
        malformedNullSaltSecret,
        "cloud",
        1_000,
        1_000,
        null,
        1,
        "client-a",
        1,
      );
    handle.sqlite.exec("UPDATE sync_state SET last_seq = 1 WHERE id = 1");

    const nextSalt = btoa("rotated-salt-null-guard-32bytes!");
    const rotateRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-owner-pass",
          newPassword: "new-owner-pass-123",
          newVaultSalt: nextSalt,
          reencryptedSecrets: [],
          client: "desktop",
        }),
      },
      env,
    );
    expect(rotateRes.status).toBe(409);
    const rotateBody = (await rotateRes.json()) as { code?: string };
    expect(rotateBody.code).toBe("PASSWORD_ROTATION_CONFLICT");

    // Atomic rollback preserved initial auth_vault_salt and sync_state.last_seq
    const saltRow = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_vault_salt'")
      .get() as { value: string };
    expect(saltRow.value).toBe(initialSalt);
    const seqRow = handle.sqlite.prepare("SELECT last_seq FROM sync_state WHERE id = 1").get() as {
      last_seq: number;
    };
    expect(seqRow.last_seq).toBe(1);
  });

  it("supports native/mobile/desktop Bearer token clients and exact https://tauri.localhost CORS without regressing Web cookie auth", async () => {
    const { app, env } = setupTestEnv({
      ALLOWED_ORIGINS: "tauri://localhost,http://tauri.localhost,https://tauri.localhost",
    });

    // 1. Exact https://tauri.localhost preflight & actual CORS allowed
    const httpsTauriPreflight = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "OPTIONS",
        headers: { origin: "https://tauri.localhost" },
      },
      env,
    );
    expect(httpsTauriPreflight.status).toBe(204);
    expect(httpsTauriPreflight.headers.get("access-control-allow-origin")).toBe(
      "https://tauri.localhost",
    );
    expect(httpsTauriPreflight.headers.get("access-control-allow-credentials")).toBe("true");
    expect(httpsTauriPreflight.headers.get("vary")).toContain("Origin");

    // 2. Forged/non-exact tauri origins & wildcard-like origins rejected with 403
    for (const badOrigin of ["tauri://evil.example", "https://tauri.localhost.evil.com", "*"]) {
      const rejected = await app.request(
        "https://worker.example/api/auth/status",
        { headers: { origin: badOrigin } },
        env,
      );
      expect(rejected.status).toBe(403);
      expect(rejected.headers.get("access-control-allow-origin")).toBeNull();
    }

    // 3. client: "native" on /setup returns Bearer token (no Set-Cookie)
    const nativeSetup = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "https://tauri.localhost",
        },
        body: JSON.stringify({
          username: "fang",
          password: "native-strong-password",
          client: "native",
        }),
      },
      env,
    );
    expect(nativeSetup.status).toBe(201);
    expect(nativeSetup.headers.get("set-cookie")).toBeNull();
    expect(nativeSetup.headers.get("access-control-allow-origin")).toBe("https://tauri.localhost");
    const setupBody = (await nativeSetup.json()) as {
      ok: boolean;
      token?: string;
      username?: string;
    };
    expect(setupBody.ok).toBe(true);
    expect(typeof setupBody.token).toBe("string");
    expect(setupBody.username).toBe("fang");

    // 4. client: "mobile" and client: "desktop" on /login return Bearer tokens
    for (const clientKind of ["mobile", "desktop", "native"] as const) {
      const loginRes = await app.request(
        "https://worker.example/api/auth/login",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://tauri.localhost",
          },
          body: JSON.stringify({
            username: "fang",
            password: "native-strong-password",
            client: clientKind,
          }),
        },
        env,
      );
      expect(loginRes.status).toBe(200);
      expect(loginRes.headers.get("set-cookie")).toBeNull();
      const body = (await loginRes.json()) as { ok: boolean; token?: string };
      expect(body.ok).toBe(true);
      expect(typeof body.token).toBe("string");

      const statusRes = await app.request(
        "https://worker.example/api/auth/status",
        {
          headers: {
            authorization: `Bearer ${body.token}`,
            origin: "https://tauri.localhost",
          },
        },
        env,
      );
      expect(statusRes.status).toBe(200);
      expect(((await statusRes.json()) as { authenticated: boolean }).authenticated).toBe(true);
    }

    // 5. client: "mobile" on /change-password issues rotated Bearer token
    const rotateRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${setupBody.token}`,
          origin: "https://tauri.localhost",
        },
        body: JSON.stringify({
          currentPassword: "native-strong-password",
          newPassword: "rotated-native-password",
          client: "mobile",
        }),
      },
      env,
    );
    expect(rotateRes.status).toBe(200);
    const rotateBody = (await rotateRes.json()) as { ok: boolean; token?: string };
    expect(rotateBody.ok).toBe(true);
    expect(typeof rotateBody.token).toBe("string");

    // 6. Web cookie flow (no client field) still sets HttpOnly cookie and never exposes token in JSON
    const webLogin = await app.request(
      "https://worker.example/api/auth/login",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "fang", password: "rotated-native-password" }),
      },
      env,
    );
    expect(webLogin.status).toBe(200);
    expect(webLogin.headers.get("set-cookie")).toContain("HttpOnly");
    const webBody = (await webLogin.json()) as Record<string, unknown>;
    expect(webBody.ok).toBe(true);
    expect("token" in webBody).toBe(false);
  });

  it("[v1.2-M2b P1-4] atomically re-encrypts user_settings.research.encryptedProviderVault on change-password and blocks stale-salt or missing reencryptedSettings", async () => {
    const { app, env, handle } = setupTestEnv();

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "initial-research-pass", client: "desktop" }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const setupBody = (await setupRes.json()) as { token: string; vaultSalt: string };
    const initialSalt = setupBody.vaultSalt;
    const token = setupBody.token;

    const buildSettingsJson = (salt: string, ct: string) =>
      JSON.stringify({
        theme: "paper",
        enablePromptCache: true,
        defaultNewWorkspaceCardKind: "note",
        motionPreference: "system",
        atlasFloatEnabled: true,
        defaultProfileId: null,
        fontScale: "standard",
        research: {
          defaultSearchProvider: "tavily",
          defaultAgentMode: "explore",
          encryptedProviderVault: {
            tavily: {
              v: 2,
              salt,
              iv: "MTIzNDU2Nzg5MDEy",
              ct,
            },
          },
        },
      });

    // Seed active user_settings row with v2 research encryptedProviderVault
    handle.sqlite
      .prepare(
        `INSERT INTO user_settings (
          id, settings_json, created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "default",
        buildSettingsJson(initialSalt, "Y2lwaGVydGV4dC1pbml0aWFs"),
        1000,
        1000,
        null,
        1,
        "client-a",
        1,
      );
    handle.sqlite.exec("UPDATE sync_state SET last_seq = 1 WHERE id = 1");

    const nextSalt = btoa("rotated-research-vault-salt-32b!");

    // 1. Omitting reencryptedSettings when active v2 research vault exists MUST fail closed (400)
    const missingRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-research-pass",
          newPassword: "rotated-research-pass",
          newVaultSalt: nextSalt,
          client: "desktop",
        }),
      },
      env,
    );
    expect(missingRes.status).toBe(400);

    // 2. Submitting reencryptedSettings with mismatched salt MUST fail (400)
    const wrongSaltRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-research-pass",
          newPassword: "rotated-research-pass",
          newVaultSalt: nextSalt,
          reencryptedSettings: [
            {
              id: "default",
              settingsJson: buildSettingsJson(initialSalt, "Y2lwaGVydGV4dC1zdGFsZQ=="),
            },
          ],
          client: "desktop",
        }),
      },
      env,
    );
    expect(wrongSaltRes.status).toBe(400);

    // 3. Valid reencryptedSettings atomically rotates vaultSalt and user_settings in D1
    const rotatedJson = buildSettingsJson(nextSalt, "Y2lwaGVydGV4dC1yb3RhdGVk");
    const okRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-research-pass",
          newPassword: "rotated-research-pass",
          newVaultSalt: nextSalt,
          reencryptedSettings: [{ id: "default", settingsJson: rotatedJson }],
          client: "desktop",
        }),
      },
      env,
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      ok: boolean;
      vaultSalt: string;
      reencryptedSettingsCount?: number;
      serverSeq: number;
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.vaultSalt).toBe(nextSalt);
    expect(okBody.reencryptedSettingsCount).toBe(1);
    expect(okBody.serverSeq).toBe(2);

    const updatedSettingsRow = handle.sqlite
      .prepare("SELECT settings_json, seq FROM user_settings WHERE id = 'default'")
      .get() as { settings_json: string; seq: number };
    expect(updatedSettingsRow.settings_json).toContain(nextSalt);
    expect(updatedSettingsRow.settings_json).toContain("Y2lwaGVydGV4dC1yb3RhdGVk");
    expect(updatedSettingsRow.seq).toBe(2);
  });

  it("[v1.2-M2b R2 P1-3 & P2-2] returns 409 PASSWORD_ROTATION_CONFLICT on concurrent user_settings mutation, tolerates non-object vault JSON, and rejects v1 envelopes", async () => {
    const { app, env, handle } = setupTestEnv();

    const setupRes = await app.request(
      "https://worker.example/api/auth/setup",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: "initial-r2-pass-123", client: "desktop" }),
      },
      env,
    );
    expect(setupRes.status).toBe(201);
    const { token, vaultSalt: initialSalt } = (await setupRes.json()) as {
      token: string;
      vaultSalt: string;
    };

    const buildSettings = (salt: string, theme: "paper" | "star", ct: string) =>
      JSON.stringify({
        theme,
        enablePromptCache: true,
        defaultNewWorkspaceCardKind: "note",
        motionPreference: "system",
        atlasFloatEnabled: true,
        defaultProfileId: null,
        fontScale: "standard",
        research: {
          defaultSearchProvider: "tavily",
          defaultAgentMode: "explore",
          encryptedProviderVault: {
            tavily: {
              v: 2,
              salt,
              iv: "MTIzNDU2Nzg5MDEy",
              ct,
            },
          },
        },
      });

    handle.sqlite
      .prepare(
        `INSERT INTO user_settings (
          id, settings_json, created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "default",
        buildSettings(initialSalt, "paper", "Y2lwaGVydGV4dC1pbml0aWFs"),
        1000,
        1000,
        null,
        1,
        "client-a",
        1,
      );
    handle.sqlite.exec("UPDATE sync_state SET last_seq = 1 WHERE id = 1");

    const nextSalt = btoa("rotated-r2-optimistic-salt-32by!");

    // 1. P2-2: Submitting a v1 envelope inside reencryptedSettings.research.encryptedProviderVault -> 400
    const v1SettingsJson = JSON.stringify({
      theme: "paper",
      enablePromptCache: true,
      defaultNewWorkspaceCardKind: "note",
      motionPreference: "system",
      atlasFloatEnabled: true,
      defaultProfileId: null,
      fontScale: "standard",
      research: {
        defaultSearchProvider: "tavily",
        defaultAgentMode: "explore",
        encryptedProviderVault: {
          tavily: {
            v: 1,
            salt: nextSalt,
            iv: "MTIzNDU2Nzg5MDEy",
            ct: "Y2lwaGVydGV4dC12MQ==",
          },
        },
      },
    });
    const v1Res = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-r2-pass-123",
          newPassword: "rotated-r2-pass-456",
          newVaultSalt: nextSalt,
          reencryptedSettings: [{ id: "default", settingsJson: v1SettingsJson }],
          client: "desktop",
        }),
      },
      env,
    );
    expect(v1Res.status).toBe(400);

    // 2. P1-3: Concurrent user_settings mutation (e.g. theme updated from paper -> star & seq bumped 1 -> 2)
    // right before db.batch() executes -> optimistic lock MUST roll back the entire batch and return 409 PASSWORD_ROTATION_CONFLICT!
    const originalBatch = env.DB.batch.bind(env.DB);
    let injectedRace = false;
    const racingDb = Object.create(env.DB) as D1Database;
    racingDb.batch = async <T = unknown>(statements: D1PreparedStatement[]) => {
      if (!injectedRace) {
        injectedRace = true;
        handle.sqlite
          .prepare(
            "UPDATE user_settings SET settings_json = ?, seq = 2, updated_at = 2000 WHERE id = 'default'",
          )
          .run(buildSettings(initialSalt, "star", "Y2lwaGVydGV4dC1pbml0aWFs"));
        handle.sqlite.exec("UPDATE sync_state SET last_seq = 2 WHERE id = 1");
      }
      return originalBatch<T>(statements);
    };

    const conflictRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-r2-pass-123",
          newPassword: "rotated-r2-pass-456",
          newVaultSalt: nextSalt,
          reencryptedSettings: [
            {
              id: "default",
              settingsJson: buildSettings(nextSalt, "paper", "Y2lwaGVydGV4dC1yb3RhdGVk"),
            },
          ],
          client: "desktop",
        }),
      },
      { ...env, DB: racingDb },
    );
    expect(conflictRes.status).toBe(409);
    const conflictBody = (await conflictRes.json()) as { code?: string };
    expect(conflictBody.code).toBe("PASSWORD_ROTATION_CONFLICT");

    // Verify full atomic rollback: auth_vault_salt unchanged and concurrent theme="star" preserved!
    const saltAfterConflict = handle.sqlite
      .prepare("SELECT value FROM meta WHERE key = 'auth_vault_salt'")
      .get() as { value: string };
    expect(saltAfterConflict.value).toBe(initialSalt);
    const settingsAfterConflict = handle.sqlite
      .prepare("SELECT settings_json, seq FROM user_settings WHERE id = 'default'")
      .get() as { settings_json: string; seq: number };
    expect(settingsAfterConflict.settings_json).toContain('"theme":"star"');
    expect(settingsAfterConflict.seq).toBe(2);

    // 3. P1-3: Non-object JSON value in encryptedProviderVault (e.g. corrupt/legacy row) does NOT crash json_each SQL check
    handle.sqlite
      .prepare(
        `INSERT INTO user_settings (
          id, settings_json, created_at, updated_at, deleted_at, client_rev, client_id, seq
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "corrupt-non-object",
        JSON.stringify({
          research: {
            encryptedProviderVault: {
              corrupt: "not-a-json-object",
            },
          },
        }),
        1000,
        1000,
        null,
        1,
        "client-legacy",
        2,
      );

    const retryOkRes = await app.request(
      "https://worker.example/api/auth/change-password",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          currentPassword: "initial-r2-pass-123",
          newPassword: "rotated-r2-pass-456",
          newVaultSalt: nextSalt,
          reencryptedSettings: [
            {
              id: "default",
              settingsJson: buildSettings(nextSalt, "star", "Y2lwaGVydGV4dC1yb3RhdGVk"),
            },
          ],
          client: "desktop",
        }),
      },
      env,
    );
    expect(retryOkRes.status).toBe(200);
  });
});
