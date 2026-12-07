import { type EncryptedSecretEnvelope, isEncryptedSecretEnvelope } from "@adhd-brainstorm/shared";

export const SECRET_VAULT_VERSION = 1 as const;
export const SECRET_VAULT_PBKDF2_ITERATIONS = 100_000;
export const SECRET_VAULT_SALT_BYTES = 16;
export const SECRET_VAULT_IV_BYTES = 12;
export const SECRET_VAULT_GCM_TAG_BYTES = 16;
export const SECRET_VAULT_MAX_PASSPHRASE_LENGTH = 512;

export type SecretVaultErrorCode =
  | "INVALID_PASSPHRASE"
  | "INVALID_PLAINTEXT"
  | "INVALID_ENVELOPE"
  | "UNSUPPORTED_VERSION"
  | "DECRYPTION_FAILED"
  | "CRYPTO_UNAVAILABLE";

export class SecretVaultError extends Error {
  readonly code: SecretVaultErrorCode;

  constructor(code: SecretVaultErrorCode, message: string) {
    super(message);
    this.name = "SecretVaultError";
    this.code = code;
  }
}

const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function requireWebCrypto(): Crypto {
  const webCrypto = globalThis.crypto;
  if (!webCrypto?.subtle || typeof webCrypto.getRandomValues !== "function") {
    throw new SecretVaultError("CRYPTO_UNAVAILABLE", "Web Crypto API is unavailable.");
  }
  return webCrypto;
}

function toArrayBufferView(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buffer);
  view.set(bytes);
  return view;
}

function encodeUtf8(value: string): Uint8Array<ArrayBuffer> {
  return toArrayBufferView(textEncoder.encode(value));
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function decodeBase64(value: string, fieldName: string): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || value.length === 0 || !BASE64_PATTERN.test(value)) {
    throw new SecretVaultError(
      "INVALID_ENVELOPE",
      `Encrypted secret envelope field "${fieldName}" is not valid base64.`,
    );
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    throw new SecretVaultError(
      "INVALID_ENVELOPE",
      `Encrypted secret envelope field "${fieldName}" could not be base64-decoded.`,
    );
  }
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function validatePassphrase(passphrase: unknown): string {
  if (typeof passphrase !== "string" || passphrase.trim().length === 0) {
    throw new SecretVaultError(
      "INVALID_PASSPHRASE",
      "Passphrase must be a non-empty string containing non-whitespace characters.",
    );
  }
  if (passphrase.length > SECRET_VAULT_MAX_PASSPHRASE_LENGTH) {
    throw new SecretVaultError(
      "INVALID_PASSPHRASE",
      `Passphrase must not exceed ${SECRET_VAULT_MAX_PASSPHRASE_LENGTH} characters.`,
    );
  }
  return passphrase;
}

function validatePlaintext(plaintext: unknown): string {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new SecretVaultError("INVALID_PLAINTEXT", "Secret plaintext must be a non-empty string.");
  }
  return plaintext;
}

async function deriveAesGcmKey(
  webCrypto: Crypto,
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  const baseKey = await webCrypto.subtle.importKey("raw", encodeUtf8(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);

  return webCrypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt,
      iterations: SECRET_VAULT_PBKDF2_ITERATIONS,
      hash: "SHA-256",
    },
    baseKey,
    {
      name: "AES-GCM",
      length: 256,
    },
    false,
    [usage],
  );
}

interface DecodedSecretEnvelope {
  readonly envelope: EncryptedSecretEnvelope;
  readonly salt: Uint8Array<ArrayBuffer>;
  readonly iv: Uint8Array<ArrayBuffer>;
  readonly ciphertext: Uint8Array<ArrayBuffer>;
}

function parseAndDecodeSecretEnvelope(serializedEnvelope: string): DecodedSecretEnvelope {
  if (typeof serializedEnvelope !== "string" || serializedEnvelope.trim().length === 0) {
    throw new SecretVaultError(
      "INVALID_ENVELOPE",
      "Encrypted secret envelope must be a non-empty JSON string.",
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(serializedEnvelope);
  } catch {
    throw new SecretVaultError("INVALID_ENVELOPE", "Encrypted secret envelope is malformed JSON.");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new SecretVaultError(
      "INVALID_ENVELOPE",
      "Encrypted secret envelope must be a JSON object.",
    );
  }

  const record = parsed as Record<string, unknown>;
  if ("v" in record && record.v !== SECRET_VAULT_VERSION) {
    throw new SecretVaultError(
      "UNSUPPORTED_VERSION",
      `Unsupported secret envelope version: expected ${SECRET_VAULT_VERSION}.`,
    );
  }

  if (!isEncryptedSecretEnvelope(parsed)) {
    throw new SecretVaultError(
      "INVALID_ENVELOPE",
      "Encrypted secret envelope failed schema validation.",
    );
  }

  const salt = decodeBase64(parsed.salt, "salt");
  if (salt.byteLength !== SECRET_VAULT_SALT_BYTES) {
    throw new SecretVaultError(
      "INVALID_ENVELOPE",
      `Encrypted secret envelope salt must be exactly ${SECRET_VAULT_SALT_BYTES} bytes.`,
    );
  }

  const iv = decodeBase64(parsed.iv, "iv");
  if (iv.byteLength !== SECRET_VAULT_IV_BYTES) {
    throw new SecretVaultError(
      "INVALID_ENVELOPE",
      `Encrypted secret envelope IV must be exactly ${SECRET_VAULT_IV_BYTES} bytes.`,
    );
  }

  const ciphertext = decodeBase64(parsed.ct, "ct");
  if (ciphertext.byteLength < SECRET_VAULT_GCM_TAG_BYTES) {
    throw new SecretVaultError(
      "INVALID_ENVELOPE",
      "Encrypted secret envelope ciphertext is truncated.",
    );
  }

  return { envelope: parsed, salt, iv, ciphertext };
}

export function parseSecretEnvelope(serializedEnvelope: string): EncryptedSecretEnvelope {
  return parseAndDecodeSecretEnvelope(serializedEnvelope).envelope;
}

/**
 * Encrypts a plaintext API key using PBKDF2-SHA256 (100,000 iterations, 16-byte random salt)
 * and AES-256-GCM (12-byte random IV), returning a serialized JSON envelope `{ v: 1, salt, iv, ct }`.
 *
 * Security invariant: neither plaintext secrets nor passphrases are ever included in thrown errors.
 */
export async function encryptSecret(plaintext: string, passphrase: string): Promise<string> {
  const validPlaintext = validatePlaintext(plaintext);
  const validPassphrase = validatePassphrase(passphrase);
  const webCrypto = requireWebCrypto();

  const salt = new Uint8Array(new ArrayBuffer(SECRET_VAULT_SALT_BYTES));
  const iv = new Uint8Array(new ArrayBuffer(SECRET_VAULT_IV_BYTES));
  webCrypto.getRandomValues(salt);
  webCrypto.getRandomValues(iv);

  const key = await deriveAesGcmKey(webCrypto, validPassphrase, salt, "encrypt");
  const encryptedBuffer = await webCrypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    encodeUtf8(validPlaintext),
  );

  const envelope: EncryptedSecretEnvelope = {
    v: SECRET_VAULT_VERSION,
    salt: encodeBase64(salt),
    iv: encodeBase64(iv),
    ct: encodeBase64(new Uint8Array(encryptedBuffer)),
  };

  return JSON.stringify(envelope);
}

/**
 * Decrypts a serialized `{ v: 1, salt, iv, ct }` AES-256-GCM envelope using the owner passphrase.
 *
 * Security invariant: neither plaintext secrets nor passphrases are ever included in thrown errors.
 */
export async function decryptSecret(
  serializedEnvelope: string,
  passphrase: string,
): Promise<string> {
  const validPassphrase = validatePassphrase(passphrase);
  const { salt, iv, ciphertext } = parseAndDecodeSecretEnvelope(serializedEnvelope);
  const webCrypto = requireWebCrypto();

  const key = await deriveAesGcmKey(webCrypto, validPassphrase, salt, "decrypt");

  let decryptedBuffer: ArrayBuffer;
  try {
    decryptedBuffer = await webCrypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
  } catch {
    throw new SecretVaultError(
      "DECRYPTION_FAILED",
      "Failed to decrypt secret: invalid passphrase or tampered ciphertext.",
    );
  }

  try {
    return textDecoder.decode(new Uint8Array(decryptedBuffer));
  } catch {
    throw new SecretVaultError("DECRYPTION_FAILED", "Decrypted secret payload is not valid UTF-8.");
  }
}
