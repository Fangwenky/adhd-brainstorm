import type { StorageAdapter, VaultKeyRecord } from "../adapters/storage.js";
import {
  decryptSecret,
  decryptSecretWithMasterKey,
  deriveMasterKey,
  encryptSecretWithMasterKey,
  generateVaultSaltBase64,
  getEncryptedSecretVersion,
  SecretVaultError,
} from "./secretVault.js";

export const OWNER_MASTER_KEY_ID = "owner_master_key" as const;

export interface EncryptedProfileLike {
  readonly id: string;
  readonly encryptedSecret?: string | null;
  readonly encrypted_secret?: string | null;
  readonly deletedAt?: number | null;
  readonly deleted_at?: number | null;
}

export interface UpgradedSecretEntry {
  readonly profileId: string;
  readonly encryptedSecret: string;
  readonly plaintext: string;
}

export interface ReencryptedSecretEntry {
  readonly profileId: string;
  readonly encryptedSecret: string;
}

function getProfileEncryptedSecret(profile: EncryptedProfileLike): string | null {
  if ("encryptedSecret" in profile && profile.encryptedSecret !== undefined) {
    return profile.encryptedSecret;
  }
  if ("encrypted_secret" in profile && profile.encrypted_secret !== undefined) {
    return profile.encrypted_secret;
  }
  return null;
}

function isProfileDeleted(profile: EncryptedProfileLike): boolean {
  const deletedAt =
    "deletedAt" in profile && profile.deletedAt !== undefined
      ? profile.deletedAt
      : "deleted_at" in profile && profile.deleted_at !== undefined
        ? profile.deleted_at
        : null;
  return deletedAt !== null;
}

/**
 * Manages persistence of the non-extractable (`extractable: false`) AES-256-GCM owner master
 * `CryptoKey` inside the local `vault_keys` store (`IndexedDBStorage` / `MemoryStorage`).
 */
export class MasterKeyStore {
  readonly #storage: StorageAdapter;
  readonly #now: () => number;
  #memoryRecord: VaultKeyRecord | null = null;
  #usingMemoryFallback = false;

  constructor(storage: StorageAdapter, now: () => number = () => Date.now()) {
    this.#storage = storage;
    this.#now = now;
  }

  async saveMasterKey(
    key: CryptoKey,
    vaultSalt: string,
    updatedAt?: number,
  ): Promise<VaultKeyRecord> {
    if (key.extractable !== false) {
      throw new SecretVaultError(
        "INVALID_KEY",
        "Refusing to persist extractable CryptoKey in vault_keys.",
      );
    }
    const record: VaultKeyRecord = {
      id: OWNER_MASTER_KEY_ID,
      vaultSalt,
      key,
      updatedAt: updatedAt ?? this.#now(),
    };
    this.#memoryRecord = record;
    try {
      await this.#storage.putVaultKey(record);
      this.#usingMemoryFallback = false;
    } catch (err) {
      this.#usingMemoryFallback = true;
      console.warn(
        "[MasterKeyStore] IndexedDB vault_keys write failed; retaining non-extractable key in memory for this session:",
        err,
      );
    }
    return record;
  }

  async loadMasterKey(expectedVaultSalt: string): Promise<CryptoKey | null> {
    let record: VaultKeyRecord | null = null;
    let idbReadFailed = false;
    try {
      record = await this.#storage.getVaultKey(OWNER_MASTER_KEY_ID);
    } catch (err) {
      idbReadFailed = true;
      console.warn(
        "[MasterKeyStore] IndexedDB vault_keys read failed; falling back to in-memory session key:",
        err,
      );
    }

    if (
      this.#usingMemoryFallback &&
      this.#memoryRecord !== null &&
      this.#memoryRecord.vaultSalt === expectedVaultSalt &&
      this.#memoryRecord.key.extractable === false
    ) {
      if (
        record !== null &&
        (record.vaultSalt !== expectedVaultSalt || record.key.extractable !== false)
      ) {
        try {
          await this.#storage.clearVaultKeys();
        } catch (err) {
          console.warn("[MasterKeyStore] Failed to clear mismatched vault_keys in IndexedDB:", err);
        }
      }
      return this.#memoryRecord.key;
    }

    if (record !== null) {
      if (record.vaultSalt !== expectedVaultSalt || record.key.extractable !== false) {
        this.#memoryRecord = null;
        this.#usingMemoryFallback = false;
        try {
          await this.#storage.clearVaultKeys();
        } catch (err) {
          console.warn("[MasterKeyStore] Failed to clear mismatched vault_keys in IndexedDB:", err);
        }
        return null;
      }
      this.#memoryRecord = record;
      this.#usingMemoryFallback = false;
      return record.key;
    }

    if (!idbReadFailed && !this.#usingMemoryFallback) {
      this.#memoryRecord = null;
      return null;
    }

    if ((idbReadFailed || this.#usingMemoryFallback) && this.#memoryRecord !== null) {
      if (
        this.#memoryRecord.vaultSalt !== expectedVaultSalt ||
        this.#memoryRecord.key.extractable !== false
      ) {
        this.#memoryRecord = null;
        this.#usingMemoryFallback = false;
        return null;
      }
      return this.#memoryRecord.key;
    }

    return null;
  }

  async clear(): Promise<void> {
    this.#memoryRecord = null;
    this.#usingMemoryFallback = false;
    try {
      await this.#storage.clearVaultKeys();
    } catch (err) {
      console.warn("[MasterKeyStore] Failed to clear vault_keys in IndexedDB:", err);
    }
  }
}

/**
 * Silently upgrades any active `v: 1` encrypted profiles that were encrypted with the same
 * password as the login password to `v: 2` envelopes bound to `masterKey` + `vaultSalt`.
 * Profiles that fail decryption (different legacy vault passphrase) are returned in
 * `failedProfileIds` for one-time migration UI.
 */
export async function upgradeSamePasswordLegacySecrets(options: {
  readonly password: string;
  readonly masterKey: CryptoKey;
  readonly vaultSalt: string;
  readonly profiles: readonly EncryptedProfileLike[];
}): Promise<{
  readonly upgraded: UpgradedSecretEntry[];
  readonly failedProfileIds: string[];
}> {
  const upgraded: UpgradedSecretEntry[] = [];
  const failedProfileIds: string[] = [];

  for (const profile of options.profiles) {
    if (isProfileDeleted(profile)) {
      continue;
    }
    const rawSecret = getProfileEncryptedSecret(profile);
    if (!rawSecret || getEncryptedSecretVersion(rawSecret) !== 1) {
      continue;
    }
    try {
      const plaintext = await decryptSecret(rawSecret, options.password);
      const encryptedSecret = await encryptSecretWithMasterKey(
        plaintext,
        options.masterKey,
        options.vaultSalt,
      );
      upgraded.push({ profileId: profile.id, encryptedSecret, plaintext });
    } catch (err) {
      if (err instanceof SecretVaultError && err.code === "DECRYPTION_FAILED") {
        failedProfileIds.push(profile.id);
      } else {
        throw err;
      }
    }
  }

  return { upgraded, failedProfileIds };
}

/**
 * Migrates remaining legacy `v: 1` profiles using a user-supplied legacy vault passphrase
 * and re-encrypts them as `v: 2` envelopes with `masterKey` + `vaultSalt`.
 */
export async function migrateLegacyVaultSecretsWithPassphrase(options: {
  readonly legacyPassphrase: string;
  readonly masterKey: CryptoKey;
  readonly vaultSalt: string;
  readonly profiles: readonly EncryptedProfileLike[];
}): Promise<{
  readonly migrated: UpgradedSecretEntry[];
  readonly failedProfileIds: string[];
}> {
  const migrated: UpgradedSecretEntry[] = [];
  const failedProfileIds: string[] = [];

  for (const profile of options.profiles) {
    if (isProfileDeleted(profile)) {
      continue;
    }
    const rawSecret = getProfileEncryptedSecret(profile);
    if (!rawSecret || getEncryptedSecretVersion(rawSecret) !== 1) {
      continue;
    }
    try {
      const plaintext = await decryptSecret(rawSecret, options.legacyPassphrase);
      const encryptedSecret = await encryptSecretWithMasterKey(
        plaintext,
        options.masterKey,
        options.vaultSalt,
      );
      migrated.push({ profileId: profile.id, encryptedSecret, plaintext });
    } catch (err) {
      if (err instanceof SecretVaultError && err.code === "DECRYPTION_FAILED") {
        failedProfileIds.push(profile.id);
      } else {
        throw err;
      }
    }
  }

  return { migrated, failedProfileIds };
}

/**
 * Prepares an atomic password-change re-encryption payload:
 * 1. Decrypts EVERY active `v: 2` profile with `currentMasterKey` (fail-closed if ANY fails).
 * 2. Generates a fresh 32-byte Base64 `newVaultSalt` (unless provided).
 * 3. Derives a fresh non-extractable `nextMasterKey` from `(newPassword, newVaultSalt)`.
 * 4. Re-encrypts every decrypted secret as a `v: 2` envelope bound to `newVaultSalt`.
 */
export async function prepareAtomicPasswordChangeReencryption(options: {
  readonly currentMasterKey: CryptoKey | null;
  readonly currentVaultSalt?: string;
  readonly newPassword: string;
  readonly profiles: readonly EncryptedProfileLike[];
  readonly newVaultSalt?: string;
}): Promise<{
  readonly newVaultSalt: string;
  readonly nextMasterKey: CryptoKey;
  readonly reencryptedSecrets: ReencryptedSecretEntry[];
}> {
  const activeV2Profiles: Array<{ readonly id: string; readonly encryptedSecret: string }> = [];
  for (const profile of options.profiles) {
    if (isProfileDeleted(profile)) {
      continue;
    }
    const rawSecret = getProfileEncryptedSecret(profile);
    if (rawSecret && getEncryptedSecretVersion(rawSecret) === 2) {
      activeV2Profiles.push({ id: profile.id, encryptedSecret: rawSecret });
    }
  }

  if (activeV2Profiles.length > 0 && !options.currentMasterKey) {
    throw new SecretVaultError(
      "INVALID_KEY",
      "Cannot re-encrypt v2 provider secrets without an active master key.",
    );
  }

  const decryptedPairs: Array<{ readonly profileId: string; readonly plaintext: string }> = [];
  for (const item of activeV2Profiles) {
    // Fail-closed: if ANY v2 secret cannot be decrypted, throw immediately so we never brick keys.
    const plaintext = await decryptSecretWithMasterKey(
      item.encryptedSecret,
      options.currentMasterKey as CryptoKey,
      options.currentVaultSalt,
    );
    decryptedPairs.push({ profileId: item.id, plaintext });
  }

  let newVaultSalt = options.newVaultSalt ?? generateVaultSaltBase64();
  if (options.currentVaultSalt !== undefined) {
    if (options.newVaultSalt !== undefined && options.newVaultSalt === options.currentVaultSalt) {
      throw new SecretVaultError(
        "INVALID_SALT",
        "New vault salt must differ from the current vault salt.",
      );
    }
    while (newVaultSalt === options.currentVaultSalt) {
      newVaultSalt = generateVaultSaltBase64();
    }
  }
  const nextMasterKey = await deriveMasterKey(options.newPassword, newVaultSalt);

  const reencryptedSecrets: ReencryptedSecretEntry[] = [];
  for (const pair of decryptedPairs) {
    const encryptedSecret = await encryptSecretWithMasterKey(
      pair.plaintext,
      nextMasterKey,
      newVaultSalt,
    );
    reencryptedSecrets.push({ profileId: pair.profileId, encryptedSecret });
  }

  return {
    newVaultSalt,
    nextMasterKey,
    reencryptedSecrets,
  };
}
