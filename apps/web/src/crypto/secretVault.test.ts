import { isEncryptedSecretJson } from "@adhd-brainstorm/shared";
import { describe, expect, it, vi } from "vitest";
import { MemoryStorage } from "../adapters/memoryStorage.js";
import {
  MasterKeyStore,
  migrateLegacyVaultSecretsWithPassphrase,
  prepareAtomicPasswordChangeReencryption,
  upgradeSamePasswordLegacySecrets,
} from "./masterKeyStore.js";
import {
  decryptSecret,
  decryptSecretWithMasterKey,
  deriveMasterKey,
  encryptSecret,
  encryptSecretWithMasterKey,
  generateVaultSaltBase64,
  parseSecretEnvelope,
  SECRET_VAULT_MAX_PASSPHRASE_LENGTH,
  SecretVaultError,
} from "./secretVault.js";

function flipFirstBase64Byte(b64: string): string {
  const binary = atob(b64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  bytes[0] = (bytes[0] ?? 0) ^ 0xff;
  return btoa(String.fromCharCode(...bytes));
}

describe("secretVault (PBKDF2-SHA256 + AES-256-GCM)", () => {
  it("encrypts and decrypts ASCII and UTF-8 secrets round-trip", async () => {
    const passphrase = "correct horse battery staple #42";
    const asciiKey = "sk-proj-abc123XYZ_0987654321";
    const utf8Key = "密钥-sk-中文-🔐-emoji-テスト";

    const encAscii = await encryptSecret(asciiKey, passphrase);
    const encUtf8 = await encryptSecret(utf8Key, passphrase);

    expect(isEncryptedSecretJson(encAscii)).toBe(true);
    expect(isEncryptedSecretJson(encUtf8)).toBe(true);
    expect(encAscii).not.toContain(asciiKey);
    expect(encAscii).not.toContain(passphrase);

    expect(await decryptSecret(encAscii, passphrase)).toBe(asciiKey);
    expect(await decryptSecret(encUtf8, passphrase)).toBe(utf8Key);
  });

  it("generates unique random salt, IV, and ciphertext on every call", async () => {
    const passphrase = "unique-passphrase-test";
    const secret = "sk-live-identical-secret-value";

    const first = parseSecretEnvelope(await encryptSecret(secret, passphrase));
    const second = parseSecretEnvelope(await encryptSecret(secret, passphrase));

    expect(first.v).toBe(1);
    expect(second.v).toBe(1);
    expect(first.salt).not.toBe(second.salt);
    expect(first.iv).not.toBe(second.iv);
    expect(first.ct).not.toBe(second.ct);
  });

  it("rejects wrong passphrase without leaking passphrase or secret", async () => {
    const secret = "sk-ant-super-sensitive-9999";
    const correctPass = "owner-master-pass-1";
    const wrongPass = "wrong-master-pass-2";
    const encrypted = await encryptSecret(secret, correctPass);

    let caught: unknown;
    try {
      await decryptSecret(encrypted, wrongPass);
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(SecretVaultError);
    const vaultErr = caught as SecretVaultError;
    expect(vaultErr.code).toBe("DECRYPTION_FAILED");
    expect(vaultErr.message).not.toContain(secret);
    expect(vaultErr.message).not.toContain(correctPass);
    expect(vaultErr.message).not.toContain(wrongPass);
  });

  it("rejects tampered ciphertext, tampered IV, and tampered salt", async () => {
    const passphrase = "tamper-detection-pass";
    const secret = "sk-or-v1-tamper-proof";
    const envelope = parseSecretEnvelope(await encryptSecret(secret, passphrase));

    const tamperedCt = JSON.stringify({ ...envelope, ct: flipFirstBase64Byte(envelope.ct) });
    const tamperedIv = JSON.stringify({ ...envelope, iv: flipFirstBase64Byte(envelope.iv) });
    const tamperedSalt = JSON.stringify({ ...envelope, salt: flipFirstBase64Byte(envelope.salt) });

    await expect(decryptSecret(tamperedCt, passphrase)).rejects.toMatchObject({
      name: "SecretVaultError",
      code: "DECRYPTION_FAILED",
    });
    await expect(decryptSecret(tamperedIv, passphrase)).rejects.toMatchObject({
      name: "SecretVaultError",
      code: "DECRYPTION_FAILED",
    });
    await expect(decryptSecret(tamperedSalt, passphrase)).rejects.toMatchObject({
      name: "SecretVaultError",
      code: "DECRYPTION_FAILED",
    });
  });

  it("rejects unsupported versions, malformed JSON, wrong byte lengths, and invalid passphrases", async () => {
    const valid = parseSecretEnvelope(await encryptSecret("sk-valid-key", "good-pass"));

    const unsupportedV2 = JSON.stringify({ ...valid, v: 2 });
    await expect(decryptSecret(unsupportedV2, "good-pass")).rejects.toMatchObject({
      code: "UNSUPPORTED_VERSION",
    });

    await expect(decryptSecret("{not-json", "good-pass")).rejects.toMatchObject({
      code: "INVALID_ENVELOPE",
    });

    const extraField = JSON.stringify({ ...valid, apiKey: "leaked" });
    await expect(decryptSecret(extraField, "good-pass")).rejects.toMatchObject({
      code: "INVALID_ENVELOPE",
    });

    const shortIv = JSON.stringify({ ...valid, iv: btoa("short") });
    await expect(decryptSecret(shortIv, "good-pass")).rejects.toMatchObject({
      code: "INVALID_ENVELOPE",
    });

    const shortSalt = JSON.stringify({ ...valid, salt: btoa("short") });
    await expect(decryptSecret(shortSalt, "good-pass")).rejects.toMatchObject({
      code: "INVALID_ENVELOPE",
    });

    // parseSecretEnvelope must upfront-validate base64 syntax and decoded byte lengths
    expect(() =>
      parseSecretEnvelope(JSON.stringify({ ...valid, salt: "not!valid@base64" })),
    ).toThrow(SecretVaultError);
    expect(() => parseSecretEnvelope(shortSalt)).toThrow(SecretVaultError);
    expect(() => parseSecretEnvelope(shortIv)).toThrow(SecretVaultError);
    expect(() => parseSecretEnvelope(JSON.stringify({ ...valid, ct: btoa("1234567890") }))).toThrow(
      SecretVaultError,
    );

    await expect(encryptSecret("sk-secret", "")).rejects.toMatchObject({
      code: "INVALID_PASSPHRASE",
    });
    await expect(encryptSecret("sk-secret", "   \t\n  ")).rejects.toMatchObject({
      code: "INVALID_PASSPHRASE",
    });
    await expect(
      encryptSecret("sk-secret", "a".repeat(SECRET_VAULT_MAX_PASSPHRASE_LENGTH + 1)),
    ).rejects.toMatchObject({
      code: "INVALID_PASSPHRASE",
    });
    await expect(encryptSecret("", "good-pass")).rejects.toMatchObject({
      code: "INVALID_PLAINTEXT",
    });
  });

  it("never includes plaintext secret or passphrase in any validation error message", async () => {
    const secret = "sk-never-leak-this-secret-token";
    const oversizedPass = `secret-pass-${"x".repeat(SECRET_VAULT_MAX_PASSPHRASE_LENGTH)}`;

    for (const run of [
      () => encryptSecret(secret, "   "),
      () => encryptSecret(secret, oversizedPass),
      () => decryptSecret("not-json", oversizedPass),
    ]) {
      try {
        await run();
        expect.unreachable("Expected SecretVaultError");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        expect(message).not.toContain(secret);
        expect(message).not.toContain(oversizedPass);
        expect(message).not.toContain("secret-pass-");
      }
    }
  });
});

describe("v2 non-extractable CryptoKey E2EE, MasterKeyStore & legacy migration", () => {
  it("derives an extractable=false AES-256-GCM CryptoKey that rejects exportKey('raw')", async () => {
    const salt = generateVaultSaltBase64(32);
    const key = await deriveMasterKey("owner-login-password-v3", salt);

    expect(key.extractable).toBe(false);
    expect(key.algorithm.name).toBe("AES-GCM");
    expect(key.usages).toEqual(expect.arrayContaining(["encrypt", "decrypt"]));
    await expect(globalThis.crypto.subtle.exportKey("raw", key)).rejects.toThrow();

    const secret = "sk-ant-v2-中文-🔐-secret";
    const enc1 = await encryptSecretWithMasterKey(secret, key, salt);
    const enc2 = await encryptSecretWithMasterKey(secret, key, salt);

    expect(isEncryptedSecretJson(enc1)).toBe(true);
    const env1 = parseSecretEnvelope(enc1);
    const env2 = parseSecretEnvelope(enc2);
    expect(env1.v).toBe(2);
    expect(env1.salt).toBe(salt);
    expect(env1.iv).not.toBe(env2.iv);
    expect(env1.ct).not.toBe(env2.ct);

    expect(await decryptSecretWithMasterKey(enc1, key)).toBe(secret);
    expect(await decryptSecretWithMasterKey(enc2, key)).toBe(secret);

    const otherKey = await deriveMasterKey("wrong-password", salt);
    await expect(decryptSecretWithMasterKey(enc1, otherKey)).rejects.toMatchObject({
      code: "DECRYPTION_FAILED",
    });
  });

  it("persists CryptoKey in vault_keys across simulated reload, evicts on salt mismatch, and wipes on clear", async () => {
    const storage = new MemoryStorage({ clientId: "tab-reload" });
    const salt1 = generateVaultSaltBase64(32);
    const salt2 = generateVaultSaltBase64(32);
    const key1 = await deriveMasterKey("reload-password-123", salt1);
    const encrypted = await encryptSecretWithMasterKey("sk-reload-secret-key", key1, salt1);

    const storeBeforeReload = new MasterKeyStore(storage);
    await storeBeforeReload.saveMasterKey(key1, salt1, 10_000);

    // Simulated reload: fresh MasterKeyStore reading from same storage reuses CryptoKey with 0 prompts
    const storeAfterReload = new MasterKeyStore(storage);
    const reloadedKey = await storeAfterReload.loadMasterKey(salt1);
    expect(reloadedKey).not.toBeNull();
    expect(reloadedKey?.extractable).toBe(false);
    expect(await decryptSecretWithMasterKey(encrypted, reloadedKey as CryptoKey)).toBe(
      "sk-reload-secret-key",
    );

    // Salt mismatch (another device changed password) auto-evicts stale key and returns null
    const mismatched = await storeAfterReload.loadMasterKey(salt2);
    expect(mismatched).toBeNull();
    expect(await storeAfterReload.loadMasterKey(salt1)).toBeNull();

    // Save again and verify explicit logout clear wipes vault_keys
    await storeAfterReload.saveMasterKey(key1, salt1, 20_000);
    await storeAfterReload.clear();
    expect(await storeAfterReload.loadMasterKey(salt1)).toBeNull();
  });

  it("silently upgrades same-password v1 secrets, migrates mismatched v1 via legacy passphrase, and prepares atomic password-change re-encryption fail-closed", async () => {
    const loginPass = "owner-login-pass-v2";
    const separateLegacyPass = "old-separate-vault-pass";
    const salt = generateVaultSaltBase64(32);
    const masterKey = await deriveMasterKey(loginPass, salt);

    const v1SamePass = await encryptSecret("sk-same-pass-key", loginPass);
    const v1DifferentPass = await encryptSecret("sk-diff-pass-key", separateLegacyPass);

    const profiles = [
      { id: "p-same", encryptedSecret: v1SamePass, deletedAt: null },
      { id: "p-diff", encryptedSecret: v1DifferentPass, deletedAt: null },
      { id: "p-deleted", encryptedSecret: v1SamePass, deletedAt: 9_999 },
    ];

    // 1. Silent upgrade for same-password v1 -> v2; different-passphrase returned in failedProfileIds
    const silentRes = await upgradeSamePasswordLegacySecrets({
      password: loginPass,
      masterKey,
      vaultSalt: salt,
      profiles,
    });
    expect(silentRes.upgraded).toHaveLength(1);
    expect(silentRes.upgraded[0]?.profileId).toBe("p-same");
    expect(silentRes.upgraded[0]?.plaintext).toBe("sk-same-pass-key");
    expect(parseSecretEnvelope(silentRes.upgraded[0]?.encryptedSecret ?? "").v).toBe(2);
    expect(
      await decryptSecretWithMasterKey(silentRes.upgraded[0]?.encryptedSecret ?? "", masterKey),
    ).toBe("sk-same-pass-key");
    expect(silentRes.failedProfileIds).toEqual(["p-diff"]);

    // 2. One-time legacy passphrase migration for remaining v1 profile
    const migratedRes = await migrateLegacyVaultSecretsWithPassphrase({
      legacyPassphrase: separateLegacyPass,
      masterKey,
      vaultSalt: salt,
      profiles: [{ id: "p-diff", encryptedSecret: v1DifferentPass, deletedAt: null }],
    });
    expect(migratedRes.failedProfileIds).toEqual([]);
    expect(migratedRes.migrated).toHaveLength(1);
    expect(
      await decryptSecretWithMasterKey(migratedRes.migrated[0]?.encryptedSecret ?? "", masterKey),
    ).toBe("sk-diff-pass-key");

    // 3. Atomic password change re-encryption: succeeds when all v2 decrypt cleanly
    const v2Profiles = [
      {
        id: "p-same",
        encryptedSecret: silentRes.upgraded[0]?.encryptedSecret ?? null,
        deletedAt: null,
      },
      {
        id: "p-diff",
        encryptedSecret: migratedRes.migrated[0]?.encryptedSecret ?? null,
        deletedAt: null,
      },
    ];
    const rotated = await prepareAtomicPasswordChangeReencryption({
      currentMasterKey: masterKey,
      newPassword: "brand-new-owner-password",
      profiles: v2Profiles,
    });
    expect(rotated.newVaultSalt).not.toBe(salt);
    expect(rotated.nextMasterKey.extractable).toBe(false);
    expect(rotated.reencryptedSecrets).toHaveLength(2);
    for (const entry of rotated.reencryptedSecrets) {
      const env = parseSecretEnvelope(entry.encryptedSecret);
      expect(env.v).toBe(2);
      expect(env.salt).toBe(rotated.newVaultSalt);
    }
    expect(
      await decryptSecretWithMasterKey(
        rotated.reencryptedSecrets.find((e) => e.profileId === "p-same")?.encryptedSecret ?? "",
        rotated.nextMasterKey,
      ),
    ).toBe("sk-same-pass-key");
    expect(
      await decryptSecretWithMasterKey(
        rotated.reencryptedSecrets.find((e) => e.profileId === "p-diff")?.encryptedSecret ?? "",
        rotated.nextMasterKey,
      ),
    ).toBe("sk-diff-pass-key");

    // 4. Fail-closed abort: if ANY active v2 profile cannot be decrypted, throw immediately
    const wrongKey = await deriveMasterKey("completely-wrong-key", salt);
    await expect(
      prepareAtomicPasswordChangeReencryption({
        currentMasterKey: wrongKey,
        newPassword: "brand-new-owner-password",
        profiles: v2Profiles,
      }),
    ).rejects.toMatchObject({ code: "DECRYPTION_FAILED" });
  });

  it("[PR17 R2 P2-7] authenticates v2 envelope metadata via AES-GCM AAD and enforces expectedVaultSalt", async () => {
    const saltA = generateVaultSaltBase64(32);
    const saltB = generateVaultSaltBase64(32);
    const key = await deriveMasterKey("aad-protected-pass", saltA);
    const encrypted = await encryptSecretWithMasterKey("sk-aad-verified-key", key, saltA);

    // Succeeds with matching expectedVaultSalt
    expect(await decryptSecretWithMasterKey(encrypted, key, saltA)).toBe("sk-aad-verified-key");

    // Rejects mismatched expectedVaultSalt before decryption
    await expect(decryptSecretWithMasterKey(encrypted, key, saltB)).rejects.toMatchObject({
      code: "DECRYPTION_FAILED",
    });

    // Tampering with envelope.salt breaks AES-GCM AAD tag verification even WITHOUT expectedVaultSalt!
    const parsed = parseSecretEnvelope(encrypted);
    const tampered = JSON.stringify({ ...parsed, salt: saltB });
    await expect(decryptSecretWithMasterKey(tampered, key)).rejects.toMatchObject({
      code: "DECRYPTION_FAILED",
    });
  });

  it("[PR17 R2 P1-7] MasterKeyStore falls back to in-memory session key when IndexedDB vault_keys throws", async () => {
    const salt1 = generateVaultSaltBase64(32);
    const salt2 = generateVaultSaltBase64(32);
    const key = await deriveMasterKey("private-browsing-pass", salt1);

    const brokenStorage = new MemoryStorage({ clientId: "private-mode" });
    brokenStorage.putVaultKey = async () => {
      throw new DOMException("DataCloneError", "DataCloneError");
    };
    brokenStorage.getVaultKey = async () => {
      throw new DOMException("SecurityError", "SecurityError");
    };
    brokenStorage.clearVaultKeys = async () => {
      throw new DOMException("QuotaExceededError", "QuotaExceededError");
    };

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = new MasterKeyStore(brokenStorage);
      // Save must NOT throw when IDB write fails
      const saved = await store.saveMasterKey(key, salt1, 1234);
      expect(saved.key).toBe(key);
      expect(warnSpy).toHaveBeenCalled();

      // Load falls back to in-memory key and enforces salt match
      const loaded = await store.loadMasterKey(salt1);
      expect(loaded).toBe(key);

      // Salt mismatch evicts in-memory fallback cleanly
      expect(await store.loadMasterKey(salt2)).toBeNull();
      expect(await store.loadMasterKey(salt1)).toBeNull();

      // Clear wipes in-memory fallback even when IDB clear throws
      await store.saveMasterKey(key, salt1, 5678);
      await store.clear();
      expect(await store.loadMasterKey(salt1)).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("[PR17 R3 P2-2] MasterKeyStore prioritizes matching memory fallback over stale IDB record and never resurrects a logged-out key from memory", async () => {
    const oldSalt = generateVaultSaltBase64(32);
    const newSalt = generateVaultSaltBase64(32);
    const oldKey = await deriveMasterKey("old-pass-123", oldSalt);
    const newKey = await deriveMasterKey("new-pass-456", newSalt);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // 1. Memory fallback priority: IDB still holds oldSalt while saveMasterKey(newKey, newSalt) fails IDB write
      const fallbackStorage = new MemoryStorage({ clientId: "fallback-priority" });
      await fallbackStorage.putVaultKey({
        id: "owner_master_key",
        vaultSalt: oldSalt,
        key: oldKey,
        updatedAt: 1_000,
      });
      const store1 = new MasterKeyStore(fallbackStorage);
      const originalPut = fallbackStorage.putVaultKey.bind(fallbackStorage);
      fallbackStorage.putVaultKey = async () => {
        throw new DOMException("QuotaExceededError", "QuotaExceededError");
      };
      await store1.saveMasterKey(newKey, newSalt, 2_000);

      // loadMasterKey(newSalt) MUST return newKey from #memoryRecord and clear stale oldSalt in IDB!
      expect(await store1.loadMasterKey(newSalt)).toBe(newKey);
      expect(await fallbackStorage.getVaultKey("owner_master_key")).toBeNull();
      fallbackStorage.putVaultKey = originalPut;

      // 2. Logout non-resurrection: IDB succeeded with null while #usingMemoryFallback === false ->
      // clears #memoryRecord so a subsequent IDB read failure can NEVER resurrect the logged-out key!
      const logoutStorage = new MemoryStorage({ clientId: "logout-non-resurrect" });
      const store2 = new MasterKeyStore(logoutStorage);
      await store2.saveMasterKey(oldKey, oldSalt, 1_000);
      expect(await store2.loadMasterKey(oldSalt)).toBe(oldKey);

      // Another tab clears shared IDB vault_keys
      await logoutStorage.clearVaultKeys();
      expect(await store2.loadMasterKey(oldSalt)).toBeNull();

      // Now simulate a transient IDB read failure -> logged-out key MUST NOT resurrect!
      logoutStorage.getVaultKey = async () => {
        throw new DOMException("UnknownError", "UnknownError");
      };
      expect(await store2.loadMasterKey(oldSalt)).toBeNull();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("[v1.2-M2b P1-4] re-encrypts user_settings.research.encryptedProviderVault v2 envelopes atomically on password change", async () => {
    const salt1 = generateVaultSaltBase64(32);
    const key1 = await deriveMasterKey("old-research-pass", salt1);
    const tavilyEnc = JSON.parse(
      await encryptSecretWithMasterKey("tvly-secret-12345", key1, salt1),
    );
    const exaEnc = JSON.parse(await encryptSecretWithMasterKey("exa-secret-67890", key1, salt1));
    const settingsJson = JSON.stringify({
      theme: "star",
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
          tavily: tavilyEnc,
          exa: exaEnc,
        },
      },
    });

    const rotated = await prepareAtomicPasswordChangeReencryption({
      currentMasterKey: key1,
      currentVaultSalt: salt1,
      newPassword: "new-research-pass",
      profiles: [],
      userSettings: [{ id: "default", settings_json: settingsJson, deleted_at: null }],
    });

    expect(rotated.newVaultSalt).not.toBe(salt1);
    expect(rotated.reencryptedSettings).toHaveLength(1);
    const updated = JSON.parse(rotated.reencryptedSettings[0]?.settingsJson ?? "{}") as {
      research?: { encryptedProviderVault?: Record<string, { v: number; salt: string }> };
    };
    const nextTavily = updated.research?.encryptedProviderVault?.tavily;
    const nextExa = updated.research?.encryptedProviderVault?.exa;
    expect(nextTavily?.v).toBe(2);
    expect(nextTavily?.salt).toBe(rotated.newVaultSalt);
    expect(nextExa?.v).toBe(2);
    expect(nextExa?.salt).toBe(rotated.newVaultSalt);

    expect(
      await decryptSecretWithMasterKey(
        JSON.stringify(nextTavily),
        rotated.nextMasterKey,
        rotated.newVaultSalt,
      ),
    ).toBe("tvly-secret-12345");
    expect(
      await decryptSecretWithMasterKey(
        JSON.stringify(nextExa),
        rotated.nextMasterKey,
        rotated.newVaultSalt,
      ),
    ).toBe("exa-secret-67890");
  });
});
