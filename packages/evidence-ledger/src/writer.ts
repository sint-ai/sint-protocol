/**
 * SINT Protocol — Evidence Ledger Writer.
 *
 * Appends events to the immutable audit log with hash chaining.
 * NO UPDATE or DELETE operations are permitted.
 *
 * Each event includes a hash of the previous event, forming a
 * tamper-evident chain. Any modification to a past event breaks
 * the chain and is detectable. The default profile remains SHA-256.
 *
 * @module @sint/gate-evidence-ledger/writer
 */

import type {
  Ed25519PublicKey,
  ISO8601,
  Result,
  SHA256,
  SintEventType,
  SintHashAlgorithm,
  SintLedgerEvent,
  UUIDv7,
} from "@pshkv/core";
import { ok, err } from "@pshkv/core";
import { randomBytes } from "node:crypto";
import {
  DEFAULT_LEDGER_HASH_ALGORITHM,
  LEDGER_GENESIS_HASH,
  computeLedgerEventHash,
  isLedgerHashAlgorithm,
  ledgerHashAlgorithmStrength,
  resolveLedgerEventHashAlgorithm,
  verifyLedgerEventHash,
} from "./hash.js";

export interface LedgerWriterOptions {
  /** Hash algorithm for newly appended events. Default: sha256. */
  readonly hashAlgorithm?: SintHashAlgorithm;
}

/** Generate a UUID v7. */
function generateUUIDv7(): UUIDv7 {
  const timestamp = Date.now();
  const timestampBytes = new Uint8Array(6);
  let ts = timestamp;
  for (let i = 5; i >= 0; i--) {
    timestampBytes[i] = ts & 0xff;
    ts = Math.floor(ts / 256);
  }
  const rand = randomBytes(10);
  const bytes = new Uint8Array(16);
  bytes.set(timestampBytes, 0);
  bytes.set(rand, 6);
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Get ISO 8601 timestamp with microsecond precision. */
function nowISO8601(): ISO8601 {
  return new Date().toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function requireHashAlgorithm(algorithm: SintHashAlgorithm | undefined): SintHashAlgorithm {
  const resolved = algorithm ?? DEFAULT_LEDGER_HASH_ALGORITHM;
  if (!isLedgerHashAlgorithm(resolved)) {
    throw new Error("UNSUPPORTED_HASH_ALGORITHM");
  }
  return resolved;
}

/**
 * In-memory Evidence Ledger Writer.
 *
 * Maintains an append-only log with hash chaining.
 * In production, this backs to PostgreSQL with immutable row constraints.
 *
 * @example
 * ```ts
 * const writer = new LedgerWriter();
 *
 * const event = writer.append({
 *   eventType: "policy.evaluated",
 *   agentId: "a1b2c3...",
 *   payload: { decision: "allow", tier: "T0_observe" },
 * });
 *
 * console.log(event.sequenceNumber); // 1n
 * console.log(event.hash);           // SHA-256 hash
 * ```
 */
export class LedgerWriter {
  private events: SintLedgerEvent[] = [];
  private sequenceCounter = 0n;
  private lastHash: SHA256 = LEDGER_GENESIS_HASH;
  private readonly hashAlgorithm: SintHashAlgorithm;

  constructor(options?: LedgerWriterOptions) {
    this.hashAlgorithm = requireHashAlgorithm(options?.hashAlgorithm);
  }

  /** Resume only a complete, verified persisted chain; never rewrite its events. */
  static restore(
    events: readonly SintLedgerEvent[],
    options?: LedgerWriterOptions,
  ): Result<LedgerWriter, number> {
    const head = events.at(-1);
    const headAlgorithm = head
      ? resolveLedgerEventHashAlgorithm(head)
      : DEFAULT_LEDGER_HASH_ALGORITHM;
    if (!headAlgorithm) return err(events.length - 1);

    let writeAlgorithm: SintHashAlgorithm;
    try {
      writeAlgorithm = requireHashAlgorithm(options?.hashAlgorithm ?? headAlgorithm);
    } catch {
      return err(-1);
    }

    if (
      options?.hashAlgorithm !== undefined &&
      ledgerHashAlgorithmStrength(writeAlgorithm) < ledgerHashAlgorithmStrength(headAlgorithm)
    ) {
      return err(-1);
    }

    const writer = new LedgerWriter({ hashAlgorithm: writeAlgorithm });
    writer.events = structuredClone([...events]);
    const verified = writer.verifyChain();
    if (!verified.ok) return err(verified.error);
    writer.sequenceCounter = head?.sequenceNumber ?? 0n;
    writer.lastHash = head?.hash ?? LEDGER_GENESIS_HASH;
    return ok(writer);
  }

  /**
   * Append an event to the ledger.
   * This is the ONLY write operation. There is no update or delete.
   *
   * @returns The complete event with computed hash and sequence number
   */
  append(input: {
    eventType: SintEventType;
    agentId: Ed25519PublicKey;
    tokenId?: UUIDv7;
    payload: Record<string, unknown>;
  }): SintLedgerEvent {
    this.sequenceCounter += 1n;

    const partialEvent: Omit<SintLedgerEvent, "hash"> = {
      eventId: generateUUIDv7(),
      sequenceNumber: this.sequenceCounter,
      timestamp: nowISO8601(),
      eventType: input.eventType,
      agentId: input.agentId,
      tokenId: input.tokenId,
      payload: input.payload,
      hashAlgorithm: this.hashAlgorithm,
      previousHash: this.lastHash,
    };

    const hash = computeLedgerEventHash(partialEvent);
    if (!hash) {
      throw new Error("UNSUPPORTED_HASH_ALGORITHM");
    }
    const event: SintLedgerEvent = { ...partialEvent, hash };

    this.events.push(event);
    this.lastHash = hash;

    return event;
  }

  /**
   * Verify the integrity of the hash chain.
   * Returns ok(true) if the entire chain is valid,
   * or err with the index of the first broken link.
   *
   * @example
   * ```ts
   * const result = writer.verifyChain();
   * if (!result.ok) console.error("Chain broken at index:", result.error);
   * ```
   */
  verifyChain(): Result<true, number> {
    let expectedPreviousHash = LEDGER_GENESIS_HASH;

    for (let i = 0; i < this.events.length; i++) {
      const event = this.events[i]!;

      // Check previousHash pointer
      if (event.previousHash !== expectedPreviousHash) {
        return err(i);
      }

      // Recompute and verify hash under the event's declared algorithm
      if (!verifyLedgerEventHash(event)) {
        return err(i);
      }

      // Check monotonic sequence
      if (event.sequenceNumber !== BigInt(i + 1)) {
        return err(i);
      }

      expectedPreviousHash = event.hash;
    }

    return ok(true);
  }

  /** Get the total number of events. */
  get length(): number {
    return this.events.length;
  }

  /** Get the last hash in the chain (head of chain). */
  get headHash(): SHA256 {
    return this.lastHash;
  }

  /** Hash algorithm used for newly appended events. */
  get writeHashAlgorithm(): SintHashAlgorithm {
    return this.hashAlgorithm;
  }

  /** Get all events (read-only copy). */
  getAll(): readonly SintLedgerEvent[] {
    return [...this.events];
  }

  /** Get a specific event by sequence number. */
  getBySequence(seq: bigint): SintLedgerEvent | undefined {
    return this.events.find((e) => e.sequenceNumber === seq);
  }
}
