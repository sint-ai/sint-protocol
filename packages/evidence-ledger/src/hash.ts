/**
 * SINT Protocol — Evidence Ledger hash agility.
 *
 * Uses Node's built-in crypto for SHA-256, SHA-384, and SHA-512.
 * Legacy events without `hashAlgorithm` remain SHA-256 and keep the
 * historical hash payload so existing chains continue to verify.
 *
 * @module @sint/gate-evidence-ledger/hash
 */

import { createHash } from "node:crypto";
import {
  canonicalJsonStringify,
  type SHA256,
  type SintHashAlgorithm,
  type SintLedgerEvent,
} from "@pshkv/core";

export const LEDGER_HASH_ALGORITHMS = ["sha256", "sha384", "sha512"] as const;

export const DEFAULT_LEDGER_HASH_ALGORITHM: SintHashAlgorithm = "sha256";

/** Genesis hash — 64 zero hex chars for every algorithm, including mixed chains. */
export const LEDGER_GENESIS_HASH: SHA256 =
  "0000000000000000000000000000000000000000000000000000000000000000";

const HASH_HEX_LENGTH: Record<SintHashAlgorithm, number> = {
  sha256: 64,
  sha384: 96,
  sha512: 128,
};

const HASH_ALGORITHM_STRENGTH: Record<SintHashAlgorithm, number> = {
  sha256: 256,
  sha384: 384,
  sha512: 512,
};

export function isLedgerHashAlgorithm(value: unknown): value is SintHashAlgorithm {
  return (
    value === "sha256" ||
    value === "sha384" ||
    value === "sha512"
  );
}

export function ledgerHashHexLength(algorithm: SintHashAlgorithm): number {
  return HASH_HEX_LENGTH[algorithm];
}

export function ledgerHashAlgorithmStrength(algorithm: SintHashAlgorithm): number {
  return HASH_ALGORITHM_STRENGTH[algorithm];
}

/**
 * Resolve the algorithm used to verify an event.
 * Missing `hashAlgorithm` means the legacy SHA-256 profile.
 * Unsupported values fail closed.
 */
export function resolveLedgerEventHashAlgorithm(
  event: Pick<SintLedgerEvent, "hashAlgorithm">,
): SintHashAlgorithm | undefined {
  if (event.hashAlgorithm === undefined) {
    return DEFAULT_LEDGER_HASH_ALGORITHM;
  }
  return isLedgerHashAlgorithm(event.hashAlgorithm) ? event.hashAlgorithm : undefined;
}

/** Hash a UTF-8 string with a supported ledger algorithm. */
export function hashLedgerDigest(algorithm: SintHashAlgorithm, data: string): string {
  return createHash(algorithm).update(data, "utf8").digest("hex");
}

function hashableEventFields(
  event: Omit<SintLedgerEvent, "hash">,
  includeAlgorithm: boolean,
): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    eventId: event.eventId,
    sequenceNumber: event.sequenceNumber.toString(),
    timestamp: event.timestamp,
    eventType: event.eventType,
    agentId: event.agentId,
    tokenId: event.tokenId,
    payload: event.payload,
    previousHash: event.previousHash,
  };
  if (includeAlgorithm) {
    fields["hashAlgorithm"] = event.hashAlgorithm;
  }
  return fields;
}

/**
 * Recompute a ledger event hash.
 * Returns undefined when the declared algorithm is unsupported or the digest
 * length does not match the algorithm (fail-closed).
 */
export function computeLedgerEventHash(
  event: Omit<SintLedgerEvent, "hash"> & { readonly hash?: string },
): string | undefined {
  const algorithm = resolveLedgerEventHashAlgorithm(event);
  if (!algorithm) return undefined;

  const includeAlgorithm = event.hashAlgorithm !== undefined;
  const canonical = canonicalJsonStringify(hashableEventFields(event, includeAlgorithm));
  const digest = hashLedgerDigest(algorithm, canonical);

  if (event.hash !== undefined && event.hash.length !== ledgerHashHexLength(algorithm)) {
    return undefined;
  }
  return digest;
}

/** True when the stored hash matches a recomputation under the event's algorithm. */
export function verifyLedgerEventHash(event: SintLedgerEvent): boolean {
  const recomputed = computeLedgerEventHash(event);
  return recomputed !== undefined && recomputed === event.hash;
}
