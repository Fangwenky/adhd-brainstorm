import { Hono } from "hono";
import {
  buildClearSessionCookie,
  buildSessionCookie,
  getLoginAttemptsState,
  getMetaValue,
  getTokenVersion,
  hashPassword,
  issueSessionToken,
  LOGIN_LOCKOUT_MS,
  MAX_FAILED_LOGIN_ATTEMPTS,
  META_KEY_LOGIN_ATTEMPTS,
  META_KEY_PASSWORD_HASH,
  META_KEY_TOKEN_VERSION,
  requireOwnerAuth,
  resetLoginAttemptsState,
  saveLoginAttemptsState,
  timingSafeEqualString,
  verifyOwnerRequest,
  verifyPassword,
} from "../auth.js";
import type { AppEnv } from "../types.js";

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidNewPassword(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= MIN_PASSWORD_LENGTH &&
    value.length <= MAX_PASSWORD_LENGTH
  );
}

async function readJsonBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await request.json();
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function createAuthRoutes(now: () => number) {
  const auth = new Hono<AppEnv>();

  auth.get("/status", async (c) => {
    const db = c.env.DB;
    const storedHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
    const hasEnvPassword = Boolean(c.env.OWNER_PASSWORD && c.env.OWNER_PASSWORD.length > 0);
    const initialized = storedHash !== null || hasEnvPassword;
    const session = await verifyOwnerRequest(db, c.env, c.req.raw, now());

    return c.json(
      {
        initialized,
        authenticated: session !== null,
        hasEnvPassword,
      },
      200,
    );
  });

  auth.post("/setup", async (c) => {
    const body = await readJsonBody(c.req.raw);
    if (!body || !isValidNewPassword(body.password)) {
      return c.json(
        {
          error: `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }

    if (c.env.OWNER_PASSWORD && c.env.OWNER_PASSWORD.length > 0) {
      return c.json({ error: "Owner password is managed by environment configuration" }, 409);
    }

    const db = c.env.DB;
    const nowMs = now();
    const passwordHash = await hashPassword(body.password);

    const insertResult = await db
      .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
      .bind(META_KEY_PASSWORD_HASH, passwordHash, nowMs)
      .run();

    const rowsWritten = insertResult.meta?.changes ?? 0;
    if (rowsWritten === 0) {
      return c.json({ error: "Owner password is already initialized" }, 409);
    }

    await db
      .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
      .bind(META_KEY_TOKEN_VERSION, "1", nowMs)
      .run();

    const { token, expiresAt } = await issueSessionToken(db, c.env, nowMs, 1);
    if (body.client === "desktop") {
      return c.json({ ok: true, token, expiresAt }, 201);
    }

    c.header("Set-Cookie", buildSessionCookie(token));
    return c.json({ ok: true, expiresAt }, 201);
  });

  auth.post("/login", async (c) => {
    const body = await readJsonBody(c.req.raw);
    if (!body || typeof body.password !== "string" || body.password.length === 0) {
      return c.json({ error: "Password is required" }, 400);
    }

    const db = c.env.DB;
    const nowMs = now();
    const attempts = await getLoginAttemptsState(db);

    if (attempts.lockedUntil > nowMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((attempts.lockedUntil - nowMs) / 1000));
      c.header("Retry-After", String(retryAfterSeconds));
      return c.json({ error: "Too many failed login attempts", retryAfterSeconds }, 429);
    }

    const effectiveCount =
      attempts.lockedUntil > 0 && attempts.lockedUntil <= nowMs ? 0 : attempts.count;

    const recordFailedAttempt = async () => {
      const nextCount = effectiveCount + 1;
      if (nextCount >= MAX_FAILED_LOGIN_ATTEMPTS) {
        const lockedUntil = nowMs + LOGIN_LOCKOUT_MS;
        await saveLoginAttemptsState(db, { count: nextCount, lockedUntil }, nowMs);
        const retryAfterSeconds = Math.ceil(LOGIN_LOCKOUT_MS / 1000);
        c.header("Retry-After", String(retryAfterSeconds));
        return c.json({ error: "Too many failed login attempts", retryAfterSeconds }, 429);
      }
      await saveLoginAttemptsState(db, { count: nextCount, lockedUntil: 0 }, nowMs);
      return c.json({ error: "Invalid password" }, 401);
    };

    const storedHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
    if (storedHash === null) {
      const envPassword = c.env.OWNER_PASSWORD;
      if (!envPassword || envPassword.length === 0) {
        return c.json({ error: "Owner password is not initialized" }, 409);
      }

      const envMatches = await timingSafeEqualString(body.password, envPassword);
      if (!envMatches) {
        return recordFailedAttempt();
      }

      const migratedHash = await hashPassword(body.password);
      await db.batch([
        db
          .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
          .bind(META_KEY_PASSWORD_HASH, migratedHash, nowMs),
        db
          .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
          .bind(META_KEY_TOKEN_VERSION, "1", nowMs),
      ]);
    } else {
      const matches = await verifyPassword(body.password, storedHash);
      if (!matches) {
        return recordFailedAttempt();
      }
    }

    await resetLoginAttemptsState(db);
    const { token, expiresAt } = await issueSessionToken(db, c.env, nowMs);

    if (body.client === "desktop") {
      return c.json({ ok: true, token, expiresAt }, 200);
    }

    c.header("Set-Cookie", buildSessionCookie(token));
    return c.json({ ok: true, expiresAt }, 200);
  });

  auth.post("/logout", (c) => {
    c.header("Set-Cookie", buildClearSessionCookie());
    return c.json({ ok: true }, 200);
  });

  auth.post("/change-password", requireOwnerAuth(now), async (c) => {
    const body = await readJsonBody(c.req.raw);
    if (
      !body ||
      typeof body.currentPassword !== "string" ||
      body.currentPassword.length === 0 ||
      !isValidNewPassword(body.newPassword)
    ) {
      return c.json(
        {
          error: `currentPassword and newPassword (${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} chars) are required`,
        },
        400,
      );
    }

    const db = c.env.DB;
    const nowMs = now();
    const storedHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
    let currentValid = false;

    if (storedHash !== null) {
      currentValid = await verifyPassword(body.currentPassword, storedHash);
    } else if (c.env.OWNER_PASSWORD && c.env.OWNER_PASSWORD.length > 0) {
      currentValid = await timingSafeEqualString(body.currentPassword, c.env.OWNER_PASSWORD);
    }

    if (!currentValid) {
      return c.json({ error: "Current password is incorrect" }, 401);
    }

    const nextHash = await hashPassword(body.newPassword);
    const nextVersion = (await getTokenVersion(db)) + 1;

    await db.batch([
      db
        .prepare("INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
        .bind(META_KEY_PASSWORD_HASH, nextHash, nowMs),
      db
        .prepare("INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
        .bind(META_KEY_TOKEN_VERSION, String(nextVersion), nowMs),
      db.prepare("DELETE FROM meta WHERE key = ?").bind(META_KEY_LOGIN_ATTEMPTS),
    ]);

    const { token, expiresAt } = await issueSessionToken(db, c.env, nowMs, nextVersion);
    if (body.client === "desktop") {
      return c.json({ ok: true, token, expiresAt }, 200);
    }

    c.header("Set-Cookie", buildSessionCookie(token));
    return c.json({ ok: true, expiresAt }, 200);
  });

  return auth;
}
