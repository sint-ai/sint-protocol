/**
 * Post-quantum crypto-agility conformance.
 *
 * Default issuance and validation remain fail-closed for mandatory hybrid/PQ
 * profiles. Hybrid issuance is available only when an explicit ML-DSA-65
 * signer and verifier are supplied. This suite does not claim a bundled
 * post-quantum implementation or external certification.
 */

import { describe, expect, it } from "vitest";
import {
  createPostQuantumVerifierRegistry,
  generateKeypair,
  hashSha256,
  issueCapabilityToken,
  sign,
  validateCapabilityToken,
  verify,
  type PostQuantumSignatureSignerProvider,
  type PostQuantumSignatureVerifierProvider,
} from "@pshkv/gate-capability-tokens";
import type { SintCapabilityToken, SintCapabilityTokenRequest } from "@pshkv/core";
import { computeSigningPayload } from "@pshkv/gate-capability-tokens";
import {
  generateProofReceipt,
  LedgerWriter,
  verifyProofReceipt,
} from "@pshkv/gate-evidence-ledger";
import { loadPostQuantumCryptoAgilityFixture } from "./fixture-loader.js";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3_600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

describe("Post-quantum crypto agility fixture v1", () => {
  const fixture = loadPostQuantumCryptoAgilityFixture();

  function baseRequest(): {
    request: SintCapabilityTokenRequest;
    issuerPrivateKey: string;
  } {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    return {
      issuerPrivateKey: issuer.privateKey,
      request: {
        issuer: issuer.publicKey,
        subject: subject.publicKey,
        resource: "mcp://filesystem/readFile",
        actions: ["call"],
        constraints: {},
        delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
        expiresAt: futureISO(4),
        revocable: true,
      },
    };
  }

  it("declares the migration contract", () => {
    expect(fixture.fixtureId).toBe("post-quantum-crypto-agility-v1");
    expect(fixture.requirements).toEqual({
      signingPayloadBindsCryptoProfile: true,
      unsupportedMandatoryProfilesFailClosed: true,
      postQuantumSignatureMetadataPreserved: true,
      preferredFirstProductionProfile: "hybrid-ed25519-mldsa65",
    });
  });

  it("keeps classic Ed25519 tokens valid", () => {
    const { request, issuerPrivateKey } = baseRequest();
    const result = issueCapabilityToken(request, issuerPrivateKey);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const validation = validateCapabilityToken(result.value, {
      resource: request.resource,
      action: "call",
    });
    expect(validation.ok).toBe(true);
  });

  it("fails closed for mandatory hybrid/PQ profiles until verifier support is wired", () => {
    for (const profile of fixture.profiles.filter((p) => p.expectedValidation === "deny")) {
      const { request, issuerPrivateKey } = baseRequest();
      const result = issueCapabilityToken(
        {
          ...request,
          cryptoProfile: profile.cryptoProfile,
          postQuantumSignatures: [
            {
              algorithm: profile.signatureFamilies.includes("ML-DSA-65")
                ? "ML-DSA-65"
                : "SLH-DSA-SHA2-128s",
              publicKeyRef: `pq://issuer/${profile.cryptoProfile}/2026-05`,
              signature: "pq-signature-placeholder",
            },
          ],
        },
        issuerPrivateKey,
      );
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.error).toBe(profile.expectedError);
    }
  });

  it("allows explicit verifier providers to handle reserved profiles", () => {
    const { request, issuerPrivateKey } = baseRequest();
    const result = issueCapabilityToken(request, issuerPrivateKey);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const unsignedHybrid = {
      ...result.value,
      cryptoProfile: "hybrid-ed25519-mldsa65",
      postQuantumSignatures: [
        {
          algorithm: "ML-DSA-65",
          publicKeyRef: "pq://issuer/ml-dsa-65/2026-05",
          signature: "pq-signature-placeholder",
        },
      ],
    } as Omit<SintCapabilityToken, "signature">;
    const hybrid = {
      ...unsignedHybrid,
      signature: sign(issuerPrivateKey, computeSigningPayload(unsignedHybrid)),
    } as SintCapabilityToken;

    const validation = validateCapabilityToken(hybrid, {
      resource: request.resource,
      action: "call",
      cryptoProfileVerifiers: {
        "hybrid-ed25519-mldsa65": ({ signingPayload }) => {
          expect(signingPayload).toContain("hybrid-ed25519-mldsa65");
          return { ok: true, value: true };
        },
      },
    });
    expect(validation.ok).toBe(true);
  });

  it("binds crypto profile fields into the signing payload", () => {
    const { request, issuerPrivateKey } = baseRequest();
    const result = issueCapabilityToken(request, issuerPrivateKey);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const classicPayload = computeSigningPayload(result.value);
    const hybridPayload = computeSigningPayload({
      ...result.value,
      cryptoProfile: "hybrid-ed25519-mldsa65",
      postQuantumSignatures: [
        {
          algorithm: "ML-DSA-65",
          publicKeyRef: "pq://issuer/ml-dsa-65/2026-05",
          signature: "pq-signature-placeholder",
        },
      ],
    });

    expect(hybridPayload).not.toBe(classicPayload);
    expect(hybridPayload).toContain("hybrid-ed25519-mldsa65");
    expect(hybridPayload).toContain("ML-DSA-65");
  });

  it("mints and validates hybrid tokens only when signer and verifier providers are wired", () => {
    const { request, issuerPrivateKey } = baseRequest();
    const publicKeyRef = "pq://issuer/ml-dsa-65/2026-05";
    const signer: PostQuantumSignatureSignerProvider = {
      algorithm: "ML-DSA-65",
      publicKeyRef,
      sign({ canonicalPayload, publicKeyRef: keyRef }) {
        return keyRef === publicKeyRef
          ? hashSha256(`${publicKeyRef}:${canonicalPayload}`)
          : "";
      },
    };
    const verifier: PostQuantumSignatureVerifierProvider = {
      algorithm: "ML-DSA-65",
      verify({ canonicalPayload, publicKeyRef: keyRef, signature }) {
        return (
          keyRef === publicKeyRef &&
          signature === hashSha256(`${publicKeyRef}:${canonicalPayload}`)
        );
      },
    };

    const issued = issueCapabilityToken(
      {
        ...request,
        cryptoProfile: "hybrid-ed25519-mldsa65",
      },
      issuerPrivateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const closed = validateCapabilityToken(issued.value, {
      resource: request.resource,
      action: "call",
    });
    expect(closed).toEqual({ ok: false, error: "UNSUPPORTED_CRYPTO_PROFILE" });

    const opened = validateCapabilityToken(issued.value, {
      resource: request.resource,
      action: "call",
      cryptoProfileVerifiers: createPostQuantumVerifierRegistry({
        mlDsa65Provider: verifier,
      }),
    });
    expect(opened.ok).toBe(true);
  });
});

describe("Post-quantum Gate 4 ledger hash agility", () => {
  it("keeps default ledger writes on SHA-256 and binds the algorithm into proof receipts", () => {
    const writer = new LedgerWriter();
    const event = writer.append({
      eventType: "policy.evaluated",
      agentId: "a".repeat(64),
      payload: { decision: "allow" },
    });
    const authority = generateKeypair();
    const receipt = generateProofReceipt(
      event,
      writer.getAll(),
      authority.publicKey,
      (data) => sign(authority.privateKey, data),
    );

    expect(event.hashAlgorithm).toBe("sha256");
    expect(event.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(receipt.hashAlgorithm).toBe("sha256");
    expect(verifyProofReceipt(receipt, (pub, sig, data) => verify(pub, sig, data))).toBe(true);
    expect(writer.verifyChain().ok).toBe(true);
  });

  it("migrates a SHA-256 ledger to SHA-512 without rewriting historical events", () => {
    const classic = new LedgerWriter();
    const historical = classic.append({
      eventType: "agent.registered",
      agentId: "b".repeat(64),
      payload: {},
    });
    const restored = LedgerWriter.restore(classic.getAll(), { hashAlgorithm: "sha512" });
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;

    const migrated = restored.value.append({
      eventType: "policy.evaluated",
      agentId: "b".repeat(64),
      payload: { decision: "allow" },
    });

    expect(historical.hashAlgorithm).toBe("sha256");
    expect(migrated.hashAlgorithm).toBe("sha512");
    expect(migrated.previousHash).toBe(historical.hash);
    expect(restored.value.verifyChain().ok).toBe(true);
  });
});

describe("Post-quantum Gate 5 transport independence", () => {
  it("keeps unconfigured hybrid/PQ token profiles fail-closed independently of TLS", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const result = issueCapabilityToken(
      {
        issuer: issuer.publicKey,
        subject: subject.publicKey,
        resource: "mcp://filesystem/readFile",
        actions: ["call"],
        constraints: {},
        delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
        expiresAt: futureISO(4),
        revocable: true,
        cryptoProfile: "hybrid-ed25519-mldsa65",
      },
      issuer.privateKey,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toBe("UNSUPPORTED_CRYPTO_PROFILE");
  });
});
