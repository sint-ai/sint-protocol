/**
 * SINT Protocol — Ed25519 cryptographic utilities.
 *
 * Uses Node.js native Ed25519 (OpenSSL) for sign/verify on the authorization
 * hot path. Hex key and signature encoding stays identical to the previous
 * @noble/ed25519 helpers so existing tokens remain valid.
 *
 * SHA-256 hashing continues to use @noble/hashes.
 *
 * @module @sint/gate-capability-tokens/crypto
 */

import {
  createPrivateKey,
  createPublicKey,
  sign as nodeSign,
  verify as nodeVerify,
  randomBytes,
  type KeyObject,
} from "node:crypto";
import { sha256 } from "@noble/hashes/sha2";
import { bytesToHex } from "@noble/hashes/utils";
import type { Ed25519PublicKey, Ed25519Signature, SHA256 } from "@pshkv/core";

const PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const HEX_RE = /^[0-9a-fA-F]+$/;
const PUBLIC_KEY_CACHE_LIMIT = 1024;
const publicKeyCache = new Map<string, KeyObject>();

function decodeFixedHex(hex: string, byteLength: number): Buffer | undefined {
  if (hex.length !== byteLength * 2 || !HEX_RE.test(hex)) return undefined;
  return Buffer.from(hex, "hex");
}

function privateKeyFromSeed(seed: Buffer): KeyObject {
  return createPrivateKey({
    key: Buffer.concat([PKCS8_PREFIX, seed]),
    format: "der",
    type: "pkcs8",
  });
}

function publicKeyFromRaw(raw: Buffer): KeyObject {
  const cacheKey = raw.toString("hex");
  const cached = publicKeyCache.get(cacheKey);
  if (cached) return cached;
  const key = createPublicKey({
    key: Buffer.concat([SPKI_PREFIX, raw]),
    format: "der",
    type: "spki",
  });
  if (publicKeyCache.size >= PUBLIC_KEY_CACHE_LIMIT) {
    const oldest = publicKeyCache.keys().next().value;
    if (oldest !== undefined) publicKeyCache.delete(oldest);
  }
  publicKeyCache.set(cacheKey, key);
  return key;
}

function rawPublicKeyFromPrivate(privateKey: KeyObject): Buffer {
  const spki = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  return spki.subarray(spki.length - 32);
}

/**
 * Generate a new Ed25519 keypair.
 *
 * Private keys are 32-byte seeds encoded as hex, matching the historical
 * @noble/ed25519 `randomPrivateKey()` format.
 *
 * @example
 * ```ts
 * const { publicKey, privateKey } = generateKeypair();
 * ```
 */
export function generateKeypair(): {
  publicKey: Ed25519PublicKey;
  privateKey: string;
} {
  const seed = randomBytes(32);
  const publicKeyBytes = rawPublicKeyFromPrivate(privateKeyFromSeed(seed));
  return {
    publicKey: publicKeyBytes.toString("hex"),
    privateKey: seed.toString("hex"),
  };
}

/**
 * Sign a message with an Ed25519 private key.
 * This is a pure function — deterministic output for the same inputs.
 *
 * @example
 * ```ts
 * const signature = sign("deadbeef...", "Hello, SINT!");
 * ```
 */
export function sign(privateKeyHex: string, message: string): Ed25519Signature {
  const seed = decodeFixedHex(privateKeyHex, 32);
  if (!seed) {
    throw new Error("Invalid Ed25519 private key");
  }
  const signatureBytes = nodeSign(null, Buffer.from(message, "utf8"), privateKeyFromSeed(seed));
  return signatureBytes.toString("hex");
}

/**
 * Verify an Ed25519 signature.
 * Pure function — no side effects, deterministic.
 *
 * @example
 * ```ts
 * const valid = verify("a1b2c3...", "sig...", "Hello, SINT!");
 * ```
 */
export function verify(
  publicKeyHex: Ed25519PublicKey,
  signatureHex: Ed25519Signature,
  message: string,
): boolean {
  try {
    const publicKeyBytes = decodeFixedHex(publicKeyHex, 32);
    const signatureBytes = decodeFixedHex(signatureHex, 64);
    if (!publicKeyBytes || !signatureBytes) return false;
    return nodeVerify(
      null,
      Buffer.from(message, "utf8"),
      publicKeyFromRaw(publicKeyBytes),
      signatureBytes,
    );
  } catch {
    return false;
  }
}

/**
 * Compute SHA-256 hash of a string.
 *
 * @example
 * ```ts
 * const hash = hashSha256("Hello, SINT!");
 * ```
 */
export function hashSha256(data: string): SHA256 {
  const bytes = new TextEncoder().encode(data);
  return bytesToHex(sha256(bytes));
}

/**
 * Derive the public key from a private key.
 */
export function getPublicKey(privateKeyHex: string): Ed25519PublicKey {
  const seed = decodeFixedHex(privateKeyHex, 32);
  if (!seed) {
    throw new Error("Invalid Ed25519 private key");
  }
  return rawPublicKeyFromPrivate(privateKeyFromSeed(seed)).toString("hex");
}
