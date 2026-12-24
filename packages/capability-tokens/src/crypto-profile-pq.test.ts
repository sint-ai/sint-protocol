import { describe, expect, it } from "vitest";
import type { SintCapabilityToken } from "@pshkv/core";
import { generateKeypair, hashSha256, sign } from "./crypto.js";
import {
  HYBRID_ED25519_MLDSA65_PROFILE,
  PQ_MLDSA65_PROFILE,
  createPostQuantumVerifierRegistry,
  type PostQuantumSignatureVerifierProvider,
} from "./crypto-profile.js";
import { computeSigningPayload } from "./issuer.js";
import { validateTokenSignature } from "./validator.js";
import { generateUUIDv7, nowISO8601 } from "./utils.js";

function makeBaseToken(
  issuerKp: ReturnType<typeof generateKeypair>,
  subjectPub: string,
  overrides: Partial<SintCapabilityToken> = {},
): SintCapabilityToken {
  const unsigned: Omit<SintCapabilityToken, "signature"> = {
    tokenId: generateUUIDv7(),
    issuer: issuerKp.publicKey,
    subject: subjectPub,
    resource: "ros2:///manipulator/cmd",
    actions: ["publish"],
    constraints: {},
    delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
    issuedAt: nowISO8601(),
    expiresAt: new Date(Date.now() + 3_600_000)
      .toISOString()
      .replace(/\.(\d{3})Z$/, ".$1000Z"),
    revocable: true,
    ...overrides,
  };
  const payload = computeSigningPayload(unsigned);
  return {
    ...unsigned,
    signature: sign(issuerKp.privateKey, payload),
  };
}

function makeDeterministicTestProvider(
  expectedKeyRef: string,
): PostQuantumSignatureVerifierProvider {
  return {
    algorithm: "ML-DSA-65",
    verify({ canonicalPayload, algorithm, publicKeyRef, signature }) {
      if (algorithm !== "ML-DSA-65" || publicKeyRef !== expectedKeyRef) {
        return false;
      }
      return signature === hashSha256(`${publicKeyRef}:${canonicalPayload}`);
    },
  };
}

describe("Post-Quantum Gate 2 — ML-DSA-65 verifier adapter", () => {
  it("fails closed with UNSUPPORTED_CRYPTO_PROFILE when no ML-DSA-65 provider is registered", () => {
    const issuer = generateKeypair();
    const agent = generateKeypair();
    const pqToken = makeBaseToken(issuer, agent.publicKey, {
      cryptoProfile: PQ_MLDSA65_PROFILE,
      postQuantumSignatures: [
        {
          algorithm: "ML-DSA-65",
          publicKeyRef: "kms://pq/mldsa65/root-1",
          signature: "deadbeef",
        },
      ],
    });

    const res = validateTokenSignature(pqToken);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe("UNSUPPORTED_CRYPTO_PROFILE");
    }

    const hybridToken = makeBaseToken(issuer, agent.publicKey, {
      cryptoProfile: HYBRID_ED25519_MLDSA65_PROFILE,
      postQuantumSignatures: pqToken.postQuantumSignatures,
    });
    const hybridRes = validateTokenSignature(hybridToken);
    expect(hybridRes.ok).toBe(false);
    if (!hybridRes.ok) {
      expect(hybridRes.error).toBe("UNSUPPORTED_CRYPTO_PROFILE");
    }
  });

  it("verifies hybrid Ed25519 + ML-DSA-65 tokens only when BOTH signatures verify", () => {
    const issuer = generateKeypair();
    const agent = generateKeypair();
    const keyRef = "kms://pq/mldsa65/root-1";
    const provider = makeDeterministicTestProvider(keyRef);
    const registry = createPostQuantumVerifierRegistry({ mlDsa65Provider: provider });

    // First construct unsigned token with placeholder PQ entry? No: signingPayload includes postQuantumSignatures!
    // In hybrid mode, computeSigningPayload covers all token fields except classic signature;
    // the provider verifies canonicalPayload for the token.
    const unsignedNoPq: Omit<SintCapabilityToken, "signature"> = {
      tokenId: generateUUIDv7(),
      issuer: issuer.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///manipulator/cmd",
      actions: ["publish"],
      constraints: {},
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      issuedAt: nowISO8601(),
      expiresAt: new Date(Date.now() + 3_600_000)
        .toISOString()
        .replace(/\.(\d{3})Z$/, ".$1000Z"),
      revocable: true,
      cryptoProfile: HYBRID_ED25519_MLDSA65_PROFILE,
      postQuantumSignatures: [
        {
          algorithm: "ML-DSA-65",
          publicKeyRef: keyRef,
          signature: "valid-pq-sig",
        },
      ],
    };
    const payload = computeSigningPayload(unsignedNoPq);
    const exactProvider: PostQuantumSignatureVerifierProvider = {
      algorithm: "ML-DSA-65",
      verify({ canonicalPayload, publicKeyRef, signature }) {
        return (
          publicKeyRef === keyRef &&
          canonicalPayload === payload &&
          signature === "valid-pq-sig"
        );
      },
    };
    const exactRegistry = createPostQuantumVerifierRegistry({
      mlDsa65Provider: exactProvider,
    });

    const validHybrid: SintCapabilityToken = {
      ...unsignedNoPq,
      signature: sign(issuer.privateKey, payload),
    };
    expect(validateTokenSignature(validHybrid, exactRegistry)).toEqual({
      ok: true,
      value: true,
    });

    // Valid Ed25519 + invalid ML-DSA-65 -> fails closed
    const badPq = validateTokenSignature(validHybrid, registry);
    expect(badPq.ok).toBe(false);
    if (!badPq.ok) expect(badPq.error).toBe("INVALID_SIGNATURE");

    // Invalid Ed25519 + valid ML-DSA-65 -> fails closed
    const badClassic = validateTokenSignature(
      { ...validHybrid, signature: "0".repeat(128) },
      exactRegistry,
    );
    expect(badClassic.ok).toBe(false);
    if (!badClassic.ok) expect(badClassic.error).toBe("INVALID_SIGNATURE");
  });

  it("fails closed when ML-DSA-65 signature is missing or provider throws", () => {
    const issuer = generateKeypair();
    const agent = generateKeypair();
    const throwingProvider: PostQuantumSignatureVerifierProvider = {
      algorithm: "ML-DSA-65",
      verify() {
        throw new Error("HSM unavailable");
      },
    };
    const registry = createPostQuantumVerifierRegistry({
      mlDsa65Provider: throwingProvider,
    });

    const missingPqToken = makeBaseToken(issuer, agent.publicKey, {
      cryptoProfile: PQ_MLDSA65_PROFILE,
    });
    const missingRes = validateTokenSignature(missingPqToken, registry);
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.error).toBe("INVALID_SIGNATURE");

    const presentPqToken = makeBaseToken(issuer, agent.publicKey, {
      cryptoProfile: PQ_MLDSA65_PROFILE,
      postQuantumSignatures: [
        {
          algorithm: "ML-DSA-65",
          publicKeyRef: "kms://pq/mldsa65/root-1",
          signature: "abcd",
        },
      ],
    });
    const throwRes = validateTokenSignature(presentPqToken, registry);
    expect(throwRes.ok).toBe(false);
    if (!throwRes.ok) expect(throwRes.error).toBe("INVALID_SIGNATURE");
  });
});
