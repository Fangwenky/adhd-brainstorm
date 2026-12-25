import {
  containsPlaintextSecretField,
  type EncryptedSecretEnvelope,
  isEncryptedSecretJson,
} from "@adhd-brainstorm/shared";
import { Hono } from "hono";
import {
  buildAtomicIncrementTokenVersionStatement,
  buildClearSessionCookie,
  buildSessionCookie,
  generateVaultSalt,
  getEffectiveUsername,
  getLoginAttemptsState,
  getMetaValue,
  getOrCreateVaultSalt,
  hashPassword,
  issueSessionToken,
  isValidVaultSalt,
  MAX_PASSWORD_INPUT_LENGTH,
  META_KEY_LOGIN_ATTEMPTS,
  META_KEY_PASSWORD_HASH,
  META_KEY_TOKEN_VERSION,
  META_KEY_USERNAME,
  META_KEY_VAULT_SALT,
  normalizeUsername,
  recordFailedLoginAttempt,
  requireOwnerAuth,
  resetLoginAttemptsState,
  timingSafeEqualString,
  validateUsername,
  verifyOwnerRequest,
  verifyPassword,
} from "../auth.js";
import { hasJsonContentType } from "../middleware/security.js";
import type { AppEnv } from "../types.js";

const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 256;
const NATIVE_TOKEN_CLIENTS: ReadonlySet<string> = new Set(["desktop", "native", "mobile"]);

function isNativeTokenClient(client: unknown): boolean {
  return typeof client === "string" && NATIVE_TOKEN_CLIENTS.has(client);
}

interface ReencryptedSecretItem {
  readonly profileId: string;
  readonly encryptedSecret: string;
}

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

function isAtomicConstraintConflict(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return /NOT NULL constraint failed|UNIQUE constraint failed|PRIMARY KEY constraint failed|SQLITE_CONSTRAINT/i.test(
    message,
  );
}

function parseEncryptedEnvelope(raw: string): EncryptedSecretEnvelope | null {
  if (!isEncryptedSecretJson(raw)) {
    return null;
  }
  try {
    return JSON.parse(raw) as EncryptedSecretEnvelope;
  } catch {
    return null;
  }
}

function parseChangePasswordReencryptionInput(body: Record<string, unknown>):
  | {
      readonly ok: true;
      readonly newVaultSalt: string | null;
      readonly items: readonly ReencryptedSecretItem[];
    }
  | { readonly ok: false; readonly error: string } {
  const hasNewVaultSalt = body.newVaultSalt !== undefined;
  const hasNextVaultSalt = body.nextVaultSalt !== undefined;
  if (hasNewVaultSalt && hasNextVaultSalt && body.newVaultSalt !== body.nextVaultSalt) {
    return { ok: false, error: "Conflicting newVaultSalt and nextVaultSalt values" };
  }
  const rawSalt = hasNewVaultSalt ? body.newVaultSalt : body.nextVaultSalt;
  let newVaultSalt: string | null = null;
  if (rawSalt !== undefined) {
    if (!isValidVaultSalt(rawSalt)) {
      return {
        ok: false,
        error: "newVaultSalt must be valid base64 encoding 16 to 64 bytes",
      };
    }
    newVaultSalt = rawSalt;
  }

  const hasReencryptedSecrets = body.reencryptedSecrets !== undefined;
  const hasReencryptedProfiles = body.reencryptedProfiles !== undefined;
  if (hasReencryptedSecrets && hasReencryptedProfiles) {
    return {
      ok: false,
      error: "Specify only one of reencryptedSecrets or reencryptedProfiles",
    };
  }
  const rawList = hasReencryptedSecrets ? body.reencryptedSecrets : body.reencryptedProfiles;
  if (rawList === undefined) {
    return { ok: true, newVaultSalt, items: [] };
  }
  if (!Array.isArray(rawList)) {
    return { ok: false, error: "reencryptedSecrets must be an array" };
  }
  if (rawList.length > 0 && newVaultSalt === null) {
    return {
      ok: false,
      error: "newVaultSalt is required when submitting reencryptedSecrets",
    };
  }

  const items: ReencryptedSecretItem[] = [];
  const seenProfileIds = new Set<string>();

  for (const rawItem of rawList) {
    if (!isPlainRecord(rawItem) || containsPlaintextSecretField(rawItem)) {
      return { ok: false, error: "Invalid reencrypted secret entry" };
    }
    const rawId = rawItem.profileId !== undefined ? rawItem.profileId : rawItem.id;
    if (typeof rawId !== "string" || rawId.trim().length === 0) {
      return { ok: false, error: "Each reencrypted secret entry requires a non-empty profileId" };
    }
    if (seenProfileIds.has(rawId)) {
      return { ok: false, error: `Duplicate profileId in reencryptedSecrets: ${rawId}` };
    }
    seenProfileIds.add(rawId);

    const rawEncrypted = rawItem.encryptedSecret;
    if (typeof rawEncrypted !== "string") {
      return { ok: false, error: "encryptedSecret must be a valid v2 encrypted envelope JSON" };
    }
    const envelope = parseEncryptedEnvelope(rawEncrypted);
    if (envelope?.v !== 2) {
      return {
        ok: false,
        error: "Each reencrypted encryptedSecret must be a valid v2 encrypted envelope",
      };
    }
    if (envelope.salt !== newVaultSalt) {
      return {
        ok: false,
        error: "Each reencrypted encryptedSecret salt must match newVaultSalt",
      };
    }

    items.push({ profileId: rawId, encryptedSecret: rawEncrypted });
  }

  return { ok: true, newVaultSalt, items };
}

export function createAuthRoutes(now: () => number) {
  const auth = new Hono<AppEnv>();

  auth.get("/status", async (c) => {
    const db = c.env.DB;
    const storedHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
    const hasEnvPassword = Boolean(c.env.OWNER_PASSWORD && c.env.OWNER_PASSWORD.length > 0);
    const initialized = storedHash !== null || hasEnvPassword;
    const { username: effectiveUsername } = await getEffectiveUsername(db, c.env);
    const hasUsername = effectiveUsername !== null;
    const session = await verifyOwnerRequest(db, c.env, c.req.raw, now());
    const authenticated = session !== null;

    // Anti-enumeration: ONLY expose username and vaultSalt to authenticated callers.
    const vaultSalt = authenticated ? await getOrCreateVaultSalt(db, now()) : null;

    return c.json(
      {
        initialized,
        authenticated,
        hasEnvPassword,
        hasUsername,
        username: authenticated ? effectiveUsername : null,
        vaultSalt,
      },
      200,
    );
  });

  auth.post("/setup", async (c) => {
    if (!hasJsonContentType(c.req.raw)) {
      return c.json({ error: "Content-Type must be application/json" }, 415);
    }

    const body = await readJsonBody(c.req.raw);
    if (!body || !isValidNewPassword(body.password)) {
      return c.json(
        {
          error: `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters`,
        },
        400,
      );
    }

    let requestedUsername: string | null = null;
    if (body.username !== undefined) {
      const usernameCheck = validateUsername(body.username);
      if (!usernameCheck.ok) {
        return c.json({ error: usernameCheck.error }, 400);
      }
      requestedUsername = usernameCheck.username;
    }

    if (c.env.OWNER_PASSWORD && c.env.OWNER_PASSWORD.length > 0) {
      return c.json({ error: "Owner password is managed by environment configuration" }, 409);
    }

    const db = c.env.DB;
    // Check initialization status BEFORE running PBKDF2 to prevent CPU amplification DoS.
    const existingHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
    if (existingHash !== null) {
      return c.json({ error: "Owner password is already initialized" }, 409);
    }

    const nowMs = now();
    const passwordHash = await hashPassword(body.password);
    const generatedVaultSalt = generateVaultSalt();

    const envUsername = c.env.OWNER_USERNAME?.trim() ?? "";
    const metaStatements: D1PreparedStatement[] = [
      // Non-IGNORE INSERT guarantees single-winner initialization atomicity across the whole batch.
      db
        .prepare("INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
        .bind(META_KEY_PASSWORD_HASH, passwordHash, nowMs),
      db
        .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
        .bind(META_KEY_TOKEN_VERSION, "1", nowMs),
      db
        .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
        .bind(META_KEY_VAULT_SALT, generatedVaultSalt, nowMs),
    ];
    if (requestedUsername !== null && envUsername.length === 0) {
      metaStatements.push(
        db
          .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
          .bind(META_KEY_USERNAME, requestedUsername, nowMs),
      );
    }
    try {
      await db.batch(metaStatements);
    } catch (err) {
      if (isAtomicConstraintConflict(err)) {
        return c.json({ error: "Owner password is already initialized" }, 409);
      }
      throw err;
    }

    const vaultSalt = await getOrCreateVaultSalt(db, nowMs);
    const { username: effectiveUsername } = await getEffectiveUsername(db, c.env);
    const hasUsername = effectiveUsername !== null;
    const { token, expiresAt } = await issueSessionToken(db, c.env, nowMs, 1);

    if (isNativeTokenClient(body.client)) {
      return c.json(
        {
          ok: true,
          token,
          expiresAt,
          hasUsername,
          username: effectiveUsername,
          vaultSalt,
        },
        201,
      );
    }

    c.header("Set-Cookie", buildSessionCookie(token));
    return c.json(
      {
        ok: true,
        expiresAt,
        hasUsername,
        username: effectiveUsername,
        vaultSalt,
      },
      201,
    );
  });

  auth.post("/login", async (c) => {
    if (!hasJsonContentType(c.req.raw)) {
      return c.json({ error: "Content-Type must be application/json" }, 415);
    }

    const body = await readJsonBody(c.req.raw);
    if (!body || typeof body.password !== "string" || body.password.length === 0) {
      return c.json({ error: "Password is required" }, 400);
    }
    if (body.password.length > MAX_PASSWORD_INPUT_LENGTH) {
      return c.json(
        { error: `Password must not exceed ${MAX_PASSWORD_INPUT_LENGTH} characters` },
        400,
      );
    }

    const db = c.env.DB;
    const nowMs = now();
    const attempts = await getLoginAttemptsState(db);

    if (attempts.lockedUntil > nowMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((attempts.lockedUntil - nowMs) / 1000));
      c.header("Retry-After", String(retryAfterSeconds));
      return c.json({ error: "Too many failed login attempts", retryAfterSeconds }, 429);
    }

    const storedHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
    const envPassword = c.env.OWNER_PASSWORD;
    if (storedHash === null && (!envPassword || envPassword.length === 0)) {
      return c.json({ error: "Owner password is not initialized" }, 409);
    }

    const { username: effectiveUsername } = await getEffectiveUsername(db, c.env);
    const hasUsername = effectiveUsername !== null;

    const handleFailedAttempt = async () => {
      const nextState = await recordFailedLoginAttempt(db, nowMs);
      if (nextState.lockedUntil > nowMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((nextState.lockedUntil - nowMs) / 1000));
        c.header("Retry-After", String(retryAfterSeconds));
        return c.json({ error: "Too many failed login attempts", retryAfterSeconds }, 429);
      }
      return c.json(
        { error: hasUsername ? "Invalid username or password" : "Invalid password" },
        401,
      );
    };

    let usernameMatches = true;
    if (hasUsername) {
      const providedUsername = typeof body.username === "string" ? body.username : "";
      usernameMatches =
        providedUsername.trim().length > 0 &&
        (await timingSafeEqualString(
          normalizeUsername(providedUsername),
          normalizeUsername(effectiveUsername),
        ));
    }

    // Always run full password verification even if username mismatched so timing never leaks username.
    let passwordMatches = false;
    if (storedHash === null) {
      passwordMatches = await timingSafeEqualString(body.password, envPassword ?? "");
    } else {
      passwordMatches = await verifyPassword(body.password, storedHash);
    }

    if (!usernameMatches || !passwordMatches) {
      return handleFailedAttempt();
    }

    if (storedHash === null) {
      const migratedHash = await hashPassword(body.password);
      await db.batch([
        db
          .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
          .bind(META_KEY_PASSWORD_HASH, migratedHash, nowMs),
        db
          .prepare("INSERT OR IGNORE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
          .bind(META_KEY_TOKEN_VERSION, "1", nowMs),
      ]);
    }

    const vaultSalt = await getOrCreateVaultSalt(db, nowMs);
    await resetLoginAttemptsState(db);
    const { token, expiresAt } = await issueSessionToken(db, c.env, nowMs);

    if (isNativeTokenClient(body.client)) {
      return c.json(
        {
          ok: true,
          token,
          expiresAt,
          hasUsername,
          username: effectiveUsername,
          vaultSalt,
        },
        200,
      );
    }

    c.header("Set-Cookie", buildSessionCookie(token));
    return c.json(
      {
        ok: true,
        expiresAt,
        hasUsername,
        username: effectiveUsername,
        vaultSalt,
      },
      200,
    );
  });

  auth.post("/set-username", requireOwnerAuth(now), async (c) => {
    if (!hasJsonContentType(c.req.raw)) {
      return c.json({ error: "Content-Type must be application/json" }, 415);
    }

    if (c.env.OWNER_USERNAME && c.env.OWNER_USERNAME.trim().length > 0) {
      return c.json({ error: "Owner username is managed by environment configuration" }, 409);
    }

    const body = await readJsonBody(c.req.raw);
    if (!body) {
      return c.json({ error: "Invalid JSON payload" }, 400);
    }
    const usernameCheck = validateUsername(body.username);
    if (!usernameCheck.ok) {
      return c.json({ error: usernameCheck.error }, 400);
    }

    const db = c.env.DB;
    const nowMs = now();
    const existingUsername = await getMetaValue(db, META_KEY_USERNAME);
    const hasExistingUsername = existingUsername !== null && existingUsername.trim().length > 0;

    if (hasExistingUsername || body.currentPassword !== undefined) {
      if (
        typeof body.currentPassword !== "string" ||
        body.currentPassword.length === 0 ||
        body.currentPassword.length > MAX_PASSWORD_INPUT_LENGTH
      ) {
        return c.json({ error: "currentPassword is required to change an existing username" }, 400);
      }

      const attempts = await getLoginAttemptsState(db);
      if (attempts.lockedUntil > nowMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((attempts.lockedUntil - nowMs) / 1000));
        c.header("Retry-After", String(retryAfterSeconds));
        return c.json({ error: "Too many failed login attempts", retryAfterSeconds }, 429);
      }

      const storedHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
      let currentValid = false;
      if (storedHash !== null) {
        currentValid = await verifyPassword(body.currentPassword, storedHash);
      } else if (c.env.OWNER_PASSWORD && c.env.OWNER_PASSWORD.length > 0) {
        currentValid = await timingSafeEqualString(body.currentPassword, c.env.OWNER_PASSWORD);
      }

      if (!currentValid) {
        const nextState = await recordFailedLoginAttempt(db, nowMs);
        if (nextState.lockedUntil > nowMs) {
          const retryAfterSeconds = Math.max(1, Math.ceil((nextState.lockedUntil - nowMs) / 1000));
          c.header("Retry-After", String(retryAfterSeconds));
          return c.json({ error: "Too many failed login attempts", retryAfterSeconds }, 429);
        }
        return c.json({ error: "Current password is incorrect" }, 401);
      }

      await resetLoginAttemptsState(db);
    }

    await db
      .prepare("INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
      .bind(META_KEY_USERNAME, usernameCheck.username, nowMs)
      .run();

    return c.json(
      {
        ok: true,
        hasUsername: true,
        username: usernameCheck.username,
      },
      200,
    );
  });

  auth.post("/logout", (c) => {
    c.header("Set-Cookie", buildClearSessionCookie());
    return c.json({ ok: true }, 200);
  });

  auth.post("/change-password", requireOwnerAuth(now), async (c) => {
    if (!hasJsonContentType(c.req.raw)) {
      return c.json({ error: "Content-Type must be application/json" }, 415);
    }

    if (c.env.OWNER_PASSWORD && c.env.OWNER_PASSWORD.length > 0) {
      return c.json({ error: "Owner password is managed by environment configuration" }, 409);
    }

    const body = await readJsonBody(c.req.raw);
    if (
      !body ||
      typeof body.currentPassword !== "string" ||
      body.currentPassword.length === 0 ||
      body.currentPassword.length > MAX_PASSWORD_INPUT_LENGTH ||
      !isValidNewPassword(body.newPassword)
    ) {
      return c.json(
        {
          error: `currentPassword (max ${MAX_PASSWORD_INPUT_LENGTH} chars) and newPassword (${MIN_PASSWORD_LENGTH}-${MAX_PASSWORD_LENGTH} chars) are required`,
        },
        400,
      );
    }

    const reencryption = parseChangePasswordReencryptionInput(body);
    if (!reencryption.ok) {
      return c.json({ error: reencryption.error }, 400);
    }

    const db = c.env.DB;
    const nowMs = now();
    const attempts = await getLoginAttemptsState(db);
    if (attempts.lockedUntil > nowMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((attempts.lockedUntil - nowMs) / 1000));
      c.header("Retry-After", String(retryAfterSeconds));
      return c.json({ error: "Too many failed login attempts", retryAfterSeconds }, 429);
    }

    const storedHash = await getMetaValue(db, META_KEY_PASSWORD_HASH);
    let currentValid = false;

    if (storedHash !== null) {
      currentValid = await verifyPassword(body.currentPassword, storedHash);
    }

    if (!currentValid) {
      const nextState = await recordFailedLoginAttempt(db, nowMs);
      if (nextState.lockedUntil > nowMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((nextState.lockedUntil - nowMs) / 1000));
        c.header("Retry-After", String(retryAfterSeconds));
        return c.json({ error: "Too many failed login attempts", retryAfterSeconds }, 429);
      }
      return c.json({ error: "Current password is incorrect" }, 401);
    }

    // Compute 100k PBKDF2 password hash BEFORE querying D1 state to minimize the TOCTOU window.
    const nextHash = await hashPassword(body.newPassword);

    // Verify re-encrypted profile IDs and vault salt rotation against D1 BEFORE mutating anything.
    const [currentVaultSalt, activeProfilesResult] = await Promise.all([
      getMetaValue(db, META_KEY_VAULT_SALT),
      db
        .prepare("SELECT id, encrypted_secret FROM provider_profiles WHERE deleted_at IS NULL")
        .all<{ id: string; encrypted_secret: string | null }>(),
    ]);
    if (
      reencryption.newVaultSalt !== null &&
      currentVaultSalt !== null &&
      reencryption.newVaultSalt === currentVaultSalt
    ) {
      return c.json({ error: "newVaultSalt must differ from the current auth_vault_salt" }, 400);
    }

    const activeRows = activeProfilesResult.results ?? [];
    const activeIdSet = new Set(activeRows.map((row) => row.id));
    const activeV2Ids = new Set<string>();
    for (const row of activeRows) {
      if (row.encrypted_secret !== null) {
        const parsed = parseEncryptedEnvelope(row.encrypted_secret);
        if (parsed?.v === 2) {
          activeV2Ids.add(row.id);
        }
      }
    }

    const suppliedIdSet = new Set<string>();
    for (const item of reencryption.items) {
      if (!activeIdSet.has(item.profileId)) {
        return c.json({ error: `Unknown or deleted provider profile: ${item.profileId}` }, 400);
      }
      suppliedIdSet.add(item.profileId);
    }

    if (activeV2Ids.size > 0) {
      if (reencryption.newVaultSalt === null) {
        return c.json(
          {
            error:
              "newVaultSalt and reencryptedSecrets are required when v2 encrypted profiles exist",
          },
          400,
        );
      }
      for (const requiredId of activeV2Ids) {
        if (!suppliedIdSet.has(requiredId)) {
          return c.json(
            {
              error: `All active v2 encrypted provider profiles must be re-encrypted on password change (missing ${requiredId})`,
            },
            400,
          );
        }
      }
    }

    let resolvedVaultSalt = reencryption.newVaultSalt ?? generateVaultSalt();
    if (currentVaultSalt !== null) {
      while (resolvedVaultSalt === currentVaultSalt) {
        resolvedVaultSalt = generateVaultSalt();
      }
    }

    const statements: D1PreparedStatement[] = [
      db
        .prepare("INSERT OR REPLACE INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
        .bind(META_KEY_PASSWORD_HASH, nextHash, nowMs),
      currentVaultSalt !== null
        ? db
            .prepare(
              `UPDATE meta
               SET value = CASE WHEN value = ? THEN ? ELSE NULL END,
                   updated_at = ?
               WHERE key = ?`,
            )
            .bind(currentVaultSalt, resolvedVaultSalt, nowMs, META_KEY_VAULT_SALT)
        : db
            .prepare("INSERT INTO meta (key, value, updated_at) VALUES (?, ?, ?)")
            .bind(META_KEY_VAULT_SALT, resolvedVaultSalt, nowMs),
      buildAtomicIncrementTokenVersionStatement(db, nowMs),
      db.prepare("DELETE FROM meta WHERE key = ?").bind(META_KEY_LOGIN_ATTEMPTS),
    ];

    const profileUpdateIndices: number[] = [];
    for (const item of reencryption.items) {
      profileUpdateIndices.push(statements.length);
      statements.push(
        db
          .prepare(
            `UPDATE provider_profiles
             SET encrypted_secret = ?,
                 updated_at = MAX(updated_at + 1, ?),
                 client_rev = client_rev + 1,
                 seq = (SELECT last_seq + 1 FROM sync_state WHERE id = 1)
             WHERE id = ? AND deleted_at IS NULL`,
          )
          .bind(item.encryptedSecret, nowMs, item.profileId),
      );
      // Only advance sync_state.last_seq when the profile update actually modified an active row.
      statements.push(
        db
          .prepare(
            `UPDATE sync_state
             SET last_seq = last_seq + 1
             WHERE id = 1
               AND EXISTS (
                 SELECT 1 FROM provider_profiles
                 WHERE id = ? AND deleted_at IS NULL AND seq = last_seq + 1
               )`,
          )
          .bind(item.profileId),
      );
    }

    // Atomic SQL post-condition assertion inside the same transaction:
    // If any active v2 provider_profile still has a mismatched salt (e.g. concurrent sync/push),
    // setting meta.value = NULL triggers a NOT NULL constraint error and rolls back the entire batch.
    statements.push(
      db
        .prepare(
          `UPDATE meta
           SET value = CASE
             WHEN EXISTS (
               SELECT 1
               FROM provider_profiles
               WHERE deleted_at IS NULL
                 AND encrypted_secret IS NOT NULL
                 AND json_valid(encrypted_secret)
                 AND json_extract(encrypted_secret, '$.v') = 2
                 AND json_extract(encrypted_secret, '$.salt') IS NOT ?
             ) THEN NULL
             ELSE value
           END
           WHERE key = ?`,
        )
        .bind(resolvedVaultSalt, META_KEY_VAULT_SALT),
    );

    const seqQueryIndex = statements.length;
    statements.push(db.prepare("SELECT last_seq FROM sync_state WHERE id = 1"));

    let batchResults: D1Result<unknown>[];
    try {
      batchResults = await db.batch(statements);
    } catch (err) {
      if (isAtomicConstraintConflict(err)) {
        return c.json(
          {
            error:
              "Concurrent provider profile or vault salt update detected during password rotation; sync latest state and retry",
            code: "PASSWORD_ROTATION_CONFLICT",
          },
          409,
        );
      }
      throw err;
    }

    const versionResult = batchResults[2] as D1Result<{ value: string }> | undefined;
    const parsedVersion = Number.parseInt(versionResult?.results?.[0]?.value ?? "2", 10);
    const nextVersion = Number.isInteger(parsedVersion) && parsedVersion >= 1 ? parsedVersion : 2;

    const seqResult = batchResults[seqQueryIndex] as D1Result<{ last_seq: number }> | undefined;
    const serverSeq = seqResult?.results?.[0]?.last_seq ?? 0;

    let reencryptedCount = 0;
    for (const idx of profileUpdateIndices) {
      reencryptedCount += batchResults[idx]?.meta?.changes ?? 0;
    }

    const { token, expiresAt } = await issueSessionToken(db, c.env, nowMs, nextVersion);
    if (isNativeTokenClient(body.client)) {
      return c.json(
        {
          ok: true,
          token,
          expiresAt,
          vaultSalt: resolvedVaultSalt,
          reencryptedCount,
          serverSeq,
        },
        200,
      );
    }

    c.header("Set-Cookie", buildSessionCookie(token));
    return c.json(
      {
        ok: true,
        expiresAt,
        vaultSalt: resolvedVaultSalt,
        reencryptedCount,
        serverSeq,
      },
      200,
    );
  });

  return auth;
}
