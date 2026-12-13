import type { MiddlewareHandler } from "hono";
import type { AppEnv, Bindings } from "./types.js";

export const PBKDF2_ITERATIONS = 100_000;
const SALT_BYTES = 16;
const HASH_BITS = 256;
export const SESSION_COOKIE_NAME = "ab_session";
export const SESSION_TTL_SECONDS = 2_592_000; // 30 days
export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 60_000;
export const MAX_PASSWORD_INPUT_LENGTH = 1024;

export const META_KEY_PASSWORD_HASH = "auth_password_hash";
export const META_KEY_USERNAME = "auth_username";
export const META_KEY_VAULT_SALT = "auth_vault_salt";
export const META_KEY_SESSION_SECRET = "auth_session_secret";
export const META_KEY_TOKEN_VERSION = "auth_token_version";
export const META_KEY_LOGIN_ATTEMPTS = "auth_login_attempts";

export const MIN_USERNAME_LENGTH = 2;
export const MAX_USERNAME_LENGTH = 64;
export const VAULT_SALT_DEFAULT_BYTES = 32;
export const MIN_VAULT_SALT_BYTES = 16;
export const MAX_VAULT_SALT_BYTES = 64;

export interface SessionTokenPayload {
  sub: "owner";
  iat: number;
  exp: number;
  ver: number;
}

export interface LoginAttemptsState {
  count: number;
  lockedUntil: number;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(b64url: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(b64url)) {
    return null;
  }
  const padded = b64url.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  if (mod === 1) {
    return null;
  }
  const padLen = mod === 0 ? 0 : 4 - mod;
  return base64ToBytes(`${padded}${"=".repeat(padLen)}`);
}

/**
 * Constant-time byte slice comparison.
 */
export function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false;
  }
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (
      a: ArrayBufferView | ArrayBuffer,
      b: ArrayBufferView | ArrayBuffer,
    ) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Constant-time string comparison via SHA-256 digest equality (avoids length side-channels).
 */
export async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return timingSafeEqualBytes(new Uint8Array(digestA), new Uint8Array(digestB));
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: salt as BufferSource,
      iterations,
      hash: "SHA-256",
    },
    keyMaterial,
    HASH_BITS,
  );
  return new Uint8Array(derived);
}

/**
 * Hashes a password using PBKDF2-SHA256 with 100,000 iterations and a 16-byte random salt.
 * Output format: `pbkdf2_sha256$100000$<salt_b64>$<hash_b64>`.
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(SALT_BYTES);
  crypto.getRandomValues(salt);
  const hash = await derivePbkdf2Bits(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(hash)}`;
}

/**
 * Verifies a plaintext password against a stored `pbkdf2_sha256$...` hash in constant time.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (password.length > MAX_PASSWORD_INPUT_LENGTH) {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") {
    return false;
  }
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < PBKDF2_ITERATIONS || iterations > 1_000_000) {
    return false;
  }
  const salt = base64ToBytes(parts[2] ?? "");
  const expectedHash = base64ToBytes(parts[3] ?? "");
  if (!salt || !expectedHash || salt.byteLength !== SALT_BYTES || expectedHash.byteLength !== 32) {
    return false;
  }
  const derived = await derivePbkdf2Bits(password, salt, iterations);
  return timingSafeEqualBytes(derived, expectedHash);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

export async function signSessionToken(
  payload: SessionTokenPayload,
  secret: string,
): Promise<string> {
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const key = await importHmacKey(secret);
  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64)),
  );
  return `${payloadB64}.${bytesToBase64Url(signature)}`;
}

export async function verifySessionTokenSignature(
  token: string,
  secret: string,
  nowMs: number,
  expectedVersion: number,
): Promise<SessionTokenPayload | null> {
  const dotIndex = token.indexOf(".");
  if (dotIndex <= 0 || dotIndex !== token.lastIndexOf(".")) {
    return null;
  }
  const payloadB64 = token.slice(0, dotIndex);
  const signatureB64 = token.slice(dotIndex + 1);
  if (payloadB64.length === 0 || signatureB64.length === 0) {
    return null;
  }

  const providedSig = base64UrlToBytes(signatureB64);
  if (providedSig?.byteLength !== 32) {
    return null;
  }

  const key = await importHmacKey(secret);
  const expectedSig = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64)),
  );
  if (!timingSafeEqualBytes(providedSig, expectedSig)) {
    return null;
  }

  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!payloadBytes) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (
    record.sub !== "owner" ||
    typeof record.iat !== "number" ||
    !Number.isFinite(record.iat) ||
    typeof record.exp !== "number" ||
    !Number.isFinite(record.exp) ||
    typeof record.ver !== "number" ||
    !Number.isInteger(record.ver)
  ) {
    return null;
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec >= record.exp) {
    return null;
  }
  if (record.ver !== expectedVersion) {
    return null;
  }

  return {
    sub: "owner",
    iat: record.iat,
    exp: record.exp,
    ver: record.ver,
  };
}

const STRICT_BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

function hasControlOrWhitespaceChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return /\s/.test(value);
}

export function validateUsername(
  raw: unknown,
):
  | { readonly ok: true; readonly username: string }
  | { readonly ok: false; readonly error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "Username must be a string" };
  }
  const trimmed = raw.trim();
  if (trimmed.length < MIN_USERNAME_LENGTH || trimmed.length > MAX_USERNAME_LENGTH) {
    return {
      ok: false,
      error: `Username must be between ${MIN_USERNAME_LENGTH} and ${MAX_USERNAME_LENGTH} characters`,
    };
  }
  if (hasControlOrWhitespaceChars(trimmed)) {
    return { ok: false, error: "Username must not contain whitespace or control characters" };
  }
  return { ok: true, username: trimmed };
}

export function generateVaultSalt(): string {
  const bytes = new Uint8Array(VAULT_SALT_DEFAULT_BYTES);
  crypto.getRandomValues(bytes);
  return bytesToBase64(bytes);
}

export function isValidVaultSalt(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !STRICT_BASE64_PATTERN.test(value)
  ) {
    return false;
  }
  const decoded = base64ToBytes(value);
  return (
    decoded !== null &&
    decoded.byteLength >= MIN_VAULT_SALT_BYTES &&
    decoded.byteLength <= MAX_VAULT_SALT_BYTES
  );
}

export async function getEffectiveUsername(
  db: D1Database,
  env: Bindings,
): Promise<{ readonly username: string | null; readonly isEnvManaged: boolean }> {
  const envRaw = env.OWNER_USERNAME?.trim() ?? "";
  if (envRaw.length > 0) {
    return { username: envRaw, isEnvManaged: true };
  }
  const stored = await getMetaValue(db, META_KEY_USERNAME);
  const trimmedStored = stored?.trim() ?? "";
  return {
    username: trimmedStored.length > 0 ? trimmedStored : null,
    isEnvManaged: false,
  };
}

export async function getOrCreateVaultSalt(db: D1Database, nowMs: number): Promise<string> {
  const existing = await getMetaValue(db, META_KEY_VAULT_SALT);
  if (existing !== null && isValidVaultSalt(existing)) {
    return existing;
  }
  const generated = generateVaultSalt();
  await db
    .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
    .bind(META_KEY_VAULT_SALT, generated, nowMs)
    .run();
  const authoritative = await getMetaValue(db, META_KEY_VAULT_SALT);
  if (!authoritative || !isValidVaultSalt(authoritative)) {
    throw new Error("Failed to persist auth vault salt");
  }
  return authoritative;
}

export async function getMetaValue(db: D1Database, key: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT value FROM meta WHERE key = ?")
    .bind(key)
    .first<{ value: string }>();
  return row ? row.value : null;
}

export async function getTokenVersion(db: D1Database): Promise<number> {
  const raw = await getMetaValue(db, META_KEY_TOKEN_VERSION);
  if (raw === null) {
    return 1;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : 1;
}

/**
 * Returns the HMAC signing secret from `env.SESSION_SECRET`, or atomically generates and persists
 * a 32-byte random secret in D1 `meta` (`INSERT OR IGNORE`, then reads back the authoritative value).
 */
export async function getOrCreateSessionSecret(
  db: D1Database,
  env: Bindings,
  nowMs: number,
): Promise<string> {
  if (env.SESSION_SECRET && env.SESSION_SECRET.trim().length > 0) {
    return env.SESSION_SECRET;
  }

  const existing = await getMetaValue(db, META_KEY_SESSION_SECRET);
  if (existing !== null && existing.length > 0) {
    return existing;
  }

  const randomBytes = new Uint8Array(32);
  crypto.getRandomValues(randomBytes);
  const generated = bytesToBase64Url(randomBytes);

  await db
    .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
    .bind(META_KEY_SESSION_SECRET, generated, nowMs)
    .run();

  const authoritative = await getMetaValue(db, META_KEY_SESSION_SECRET);
  if (!authoritative) {
    throw new Error("Failed to persist session signing secret");
  }
  return authoritative;
}

export async function getExistingSessionSecret(
  db: D1Database,
  env: Bindings,
): Promise<string | null> {
  if (env.SESSION_SECRET && env.SESSION_SECRET.trim().length > 0) {
    return env.SESSION_SECRET;
  }
  return getMetaValue(db, META_KEY_SESSION_SECRET);
}

function parseLoginAttemptsValue(raw: string | null): LoginAttemptsState {
  if (!raw) {
    return { count: 0, lockedUntil: 0 };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<LoginAttemptsState>;
    return {
      count: typeof parsed.count === "number" && Number.isFinite(parsed.count) ? parsed.count : 0,
      lockedUntil:
        typeof parsed.lockedUntil === "number" && Number.isFinite(parsed.lockedUntil)
          ? parsed.lockedUntil
          : 0,
    };
  } catch {
    return { count: 0, lockedUntil: 0 };
  }
}

export async function getLoginAttemptsState(db: D1Database): Promise<LoginAttemptsState> {
  const raw = await getMetaValue(db, META_KEY_LOGIN_ATTEMPTS);
  return parseLoginAttemptsValue(raw);
}

/**
 * Atomically increments the failed authentication counter in D1 using a single SQL
 * `INSERT ... ON CONFLICT DO UPDATE ... RETURNING` statement so concurrent requests
 * can never drop increments or bypass the 5-failure 60s lockout.
 */
export async function recordFailedLoginAttempt(
  db: D1Database,
  nowMs: number,
): Promise<LoginAttemptsState> {
  const lockoutUntil = nowMs + LOGIN_LOCKOUT_MS;
  const row = await db
    .prepare(
      `INSERT INTO meta (key, value, updated_at)
       VALUES (
         ?,
         json_object(
           'count', 1,
           'lockedUntil', CASE WHEN 1 >= ? THEN ? ELSE 0 END
         ),
         ?
       )
       ON CONFLICT(key) DO UPDATE SET
         value = CASE
           WHEN json_valid(meta.value)
                AND COALESCE(CAST(json_extract(meta.value, '$.lockedUntil') AS INTEGER), 0) > ? THEN
             json_object(
               'count', COALESCE(CAST(json_extract(meta.value, '$.count') AS INTEGER), 0) + 1,
               'lockedUntil', COALESCE(CAST(json_extract(meta.value, '$.lockedUntil') AS INTEGER), 0)
             )
           WHEN json_valid(meta.value)
                AND COALESCE(CAST(json_extract(meta.value, '$.lockedUntil') AS INTEGER), 0) > 0
                AND COALESCE(CAST(json_extract(meta.value, '$.lockedUntil') AS INTEGER), 0) <= ? THEN
             json_object(
               'count', 1,
               'lockedUntil', CASE WHEN 1 >= ? THEN ? ELSE 0 END
             )
           ELSE
             json_object(
               'count',
               (CASE WHEN json_valid(meta.value) THEN COALESCE(CAST(json_extract(meta.value, '$.count') AS INTEGER), 0) ELSE 0 END) + 1,
               'lockedUntil',
               CASE
                 WHEN (CASE WHEN json_valid(meta.value) THEN COALESCE(CAST(json_extract(meta.value, '$.count') AS INTEGER), 0) ELSE 0 END) + 1 >= ?
                 THEN ?
                 ELSE 0
               END
             )
         END,
         updated_at = ?
       RETURNING value`,
    )
    .bind(
      META_KEY_LOGIN_ATTEMPTS,
      MAX_FAILED_LOGIN_ATTEMPTS,
      lockoutUntil,
      nowMs,
      nowMs,
      nowMs,
      MAX_FAILED_LOGIN_ATTEMPTS,
      lockoutUntil,
      MAX_FAILED_LOGIN_ATTEMPTS,
      lockoutUntil,
      nowMs,
    )
    .first<{ value: string }>();

  return parseLoginAttemptsValue(row?.value ?? null);
}

export function buildAtomicIncrementTokenVersionStatement(
  db: D1Database,
  nowMs: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO meta (key, value, updated_at)
       VALUES (?, '2', ?)
       ON CONFLICT(key) DO UPDATE SET
         value = CAST(MAX(1, CAST(meta.value AS INTEGER)) + 1 AS TEXT),
         updated_at = excluded.updated_at
       RETURNING value`,
    )
    .bind(META_KEY_TOKEN_VERSION, nowMs);
}

export async function resetLoginAttemptsState(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM meta WHERE key = ?").bind(META_KEY_LOGIN_ATTEMPTS).run();
}

export function extractSessionToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }

  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) {
    return null;
  }
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    if (name === SESSION_COOKIE_NAME) {
      const value = part.slice(eqIndex + 1).trim();
      return value.length > 0 ? value : null;
    }
  }
  return null;
}

export function buildSessionCookie(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL_SECONDS}`;
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;
}

export async function issueSessionToken(
  db: D1Database,
  env: Bindings,
  nowMs: number,
  versionOverride?: number,
): Promise<{ token: string; expiresAt: number; payload: SessionTokenPayload }> {
  const secret = await getOrCreateSessionSecret(db, env, nowMs);
  const ver = versionOverride ?? (await getTokenVersion(db));
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + SESSION_TTL_SECONDS;
  const payload: SessionTokenPayload = { sub: "owner", iat, exp, ver };
  const token = await signSessionToken(payload, secret);
  return { token, expiresAt: exp * 1000, payload };
}

export async function verifyOwnerRequest(
  db: D1Database,
  env: Bindings,
  request: Request,
  nowMs: number,
): Promise<SessionTokenPayload | null> {
  const token = extractSessionToken(request);
  if (!token) {
    return null;
  }
  const hasEnvPassword = Boolean(env.OWNER_PASSWORD && env.OWNER_PASSWORD.length > 0);
  if (!hasEnvPassword) {
    const storedHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
    if (storedHash === null) {
      return null;
    }
  }
  const secret = await getExistingSessionSecret(db, env);
  if (!secret) {
    return null;
  }
  const currentVersion = await getTokenVersion(db);
  return verifySessionTokenSignature(token, secret, nowMs, currentVersion);
}

export function requireOwnerAuth(now: () => number): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const session = await verifyOwnerRequest(c.env.DB, c.env, c.req.raw, now());
    if (!session) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    c.set("ownerSession", session);
    await next();
  };
}
