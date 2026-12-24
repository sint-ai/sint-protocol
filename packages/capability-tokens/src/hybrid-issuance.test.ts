import { describe, expect, it } from "vitest";
import type { SintCapabilityToken, SintCapabilityTokenRequest } from "@pshkv/core";
import { generateKeypair, hashSha256 } from "./crypto.js";
import {
  HYBRID_ED25519_MLDSA65_PROFILE,
  createPostQuantumVerifierRegistry,
  type PostQuantumSignatureSignerProvider,
  type PostQuantumSignatureVerifierProvider,
} from "./crypto-profile.js";
import {
  computePostQuantumSigningPayload,
  computeSigningPayload,
  issueCapabilityToken,
} from "./issuer.js";
import { delegateCapabilityToken } from "./delegator.js";
import { RevocationStore } from "./revocation.js";
import { validateCapabilityToken, validateTokenSignature } from "./validator.js";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3_600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function makeProviders(publicKeyRef: string): {
  signer: PostQuantumSignatureSignerProvider;
  verifier: PostQuantumSignatureVerifierProvider;
} {
  const signer: PostQuantumSignatureSignerProvider = {
    algorithm: "ML-DSA-65",
    publicKeyRef,
    sign({ canonicalPayload, algorithm, publicKeyRef: keyRef }) {
      if (algorithm !== "ML-DSA-65" || keyRef !== publicKeyRef) {
        return "";
      }
      return hashSha256(`${publicKeyRef}:${canonicalPayload}`);
    },
  };
  const verifier: PostQuantumSignatureVerifierProvider = {
    algorithm: "ML-DSA-65",
    verify({ canonicalPayload, algorithm, publicKeyRef: keyRef, signature }) {
      if (algorithm !== "ML-DSA-65" || keyRef !== publicKeyRef) {
        return false;
      }
      return signature === hashSha256(`${publicKeyRef}:${canonicalPayload}`);
    },
  };
  return { signer, verifier };
}

function hybridRequest(
  issuerPub: string,
  subjectPub: string,
): SintCapabilityTokenRequest {
  return {
    issuer: issuerPub,
    subject: subjectPub,
    resource: "ros2:///cmd_vel",
    actions: ["publish", "subscribe"],
    constraints: { maxVelocityMps: 1 },
    delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
    expiresAt: futureISO(12),
    revocable: true,
    cryptoProfile: HYBRID_ED25519_MLDSA65_PROFILE,
  };
}

describe("Post-Quantum Gate 3 — hybrid token issuance", () => {
  it("fails closed when hybrid issuance is requested without an ML-DSA-65 signer", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const result = issueCapabilityToken(
      hybridRequest(issuer.publicKey, subject.publicKey),
      issuer.privateKey,
    );
    expect(result).toEqual({ ok: false, error: "UNSUPPORTED_CRYPTO_PROFILE" });
  });

  it("mints hybrid tokens only when both Ed25519 and ML-DSA-65 can be produced", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const keyRef = "kms://pq/mldsa65/root-1";
    const { signer, verifier } = makeProviders(keyRef);
    const registry = createPostQuantumVerifierRegistry({ mlDsa65Provider: verifier });

    const issued = issueCapabilityToken(
      hybridRequest(issuer.publicKey, subject.publicKey),
      issuer.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    expect(issued.value.cryptoProfile).toBe(HYBRID_ED25519_MLDSA65_PROFILE);
    expect(issued.value.postQuantumSignatures).toHaveLength(1);
    expect(issued.value.postQuantumSignatures?.[0]?.algorithm).toBe("ML-DSA-65");
    expect(issued.value.postQuantumSignatures?.[0]?.publicKeyRef).toBe(keyRef);
    expect(computePostQuantumSigningPayload(issued.value)).not.toContain(
      issued.value.postQuantumSignatures![0]!.signature,
    );
    expect(computeSigningPayload(issued.value)).toContain(
      issued.value.postQuantumSignatures![0]!.signature,
    );

    expect(validateTokenSignature(issued.value)).toEqual({
      ok: false,
      error: "UNSUPPORTED_CRYPTO_PROFILE",
    });
    expect(validateTokenSignature(issued.value, registry)).toEqual({
      ok: true,
      value: true,
    });
    expect(
      validateCapabilityToken(issued.value, {
        resource: "ros2:///cmd_vel",
        action: "publish",
        cryptoProfileVerifiers: registry,
      }),
    ).toEqual({ ok: true, value: true });
  });

  it("fails closed when either hybrid signature family is tampered", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const { signer, verifier } = makeProviders("kms://pq/mldsa65/root-1");
    const registry = createPostQuantumVerifierRegistry({ mlDsa65Provider: verifier });
    const issued = issueCapabilityToken(
      hybridRequest(issuer.publicKey, subject.publicKey),
      issuer.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const badClassic = {
      ...issued.value,
      signature: "0".repeat(128),
    };
    expect(validateTokenSignature(badClassic, registry)).toEqual({
      ok: false,
      error: "INVALID_SIGNATURE",
    });

    const badPq: SintCapabilityToken = {
      ...issued.value,
      postQuantumSignatures: [
        {
          ...issued.value.postQuantumSignatures![0]!,
          signature: "deadbeef",
        },
      ],
    };
    expect(validateTokenSignature(badPq, registry)).toEqual({
      ok: false,
      error: "INVALID_SIGNATURE",
    });
  });

  it("preserves hybrid signatures through JSON persistence and revocation checks", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const { signer, verifier } = makeProviders("kms://pq/mldsa65/root-1");
    const registry = createPostQuantumVerifierRegistry({ mlDsa65Provider: verifier });
    const issued = issueCapabilityToken(
      hybridRequest(issuer.publicKey, subject.publicKey),
      issuer.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const restored = JSON.parse(JSON.stringify(issued.value)) as SintCapabilityToken;
    expect(restored.cryptoProfile).toBe(HYBRID_ED25519_MLDSA65_PROFILE);
    expect(restored.postQuantumSignatures).toEqual(issued.value.postQuantumSignatures);
    expect(validateTokenSignature(restored, registry)).toEqual({
      ok: true,
      value: true,
    });

    const store = new RevocationStore();
    expect(store.checkRevocation(issued.value.tokenId)).toEqual({
      ok: true,
      value: true,
    });
    store.revoke(issued.value.tokenId, "hybrid compromise", issuer.publicKey);
    expect(store.checkRevocation(issued.value.tokenId)).toEqual({
      ok: false,
      error: "TOKEN_REVOKED",
    });
  });

  it("delegates hybrid tokens without allowing a classic attenuation escape", () => {
    const root = generateKeypair();
    const agent = generateKeypair();
    const child = generateKeypair();
    const { signer, verifier } = makeProviders("kms://pq/mldsa65/agent-1");
    const registry = createPostQuantumVerifierRegistry({ mlDsa65Provider: verifier });
    const issued = issueCapabilityToken(
      hybridRequest(root.publicKey, agent.publicKey),
      root.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const escaped = delegateCapabilityToken(
      issued.value,
      { newSubject: child.publicKey, restrictActions: ["publish"] },
      agent.privateKey,
    );
    expect(escaped.ok).toBe(false);

    const delegated = delegateCapabilityToken(
      issued.value,
      {
        newSubject: child.publicKey,
        restrictActions: ["publish"],
        tightenConstraints: { maxVelocityMps: 0.4 },
      },
      agent.privateKey,
      {
        mlDsa65Signer: signer,
        mlDsa65Verifier: verifier,
        cryptoProfileVerifiers: registry,
      },
    );
    expect(delegated.ok).toBe(true);
    if (!delegated.ok) return;
    expect(delegated.value.cryptoProfile).toBe(HYBRID_ED25519_MLDSA65_PROFILE);
    expect(delegated.value.postQuantumSignatures?.[0]?.algorithm).toBe("ML-DSA-65");
    expect(delegated.value.actions).toEqual(["publish"]);
    expect(validateTokenSignature(delegated.value, registry)).toEqual({
      ok: true,
      value: true,
    });
  });

  it("still rejects PQ-only issuance", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const { signer, verifier } = makeProviders("kms://pq/mldsa65/root-1");
    const result = issueCapabilityToken(
      {
        ...hybridRequest(issuer.publicKey, subject.publicKey),
        cryptoProfile: "pq-mldsa65",
      },
      issuer.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(result).toEqual({ ok: false, error: "UNSUPPORTED_CRYPTO_PROFILE" });
  });

  it("does not mint hybrid tokens when the signer public-key reference mismatches", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const { signer, verifier } = makeProviders("kms://pq/mldsa65/root-1");
    const result = issueCapabilityToken(
      {
        ...hybridRequest(issuer.publicKey, subject.publicKey),
        postQuantumSignatures: [
          {
            algorithm: "ML-DSA-65",
            publicKeyRef: "kms://pq/mldsa65/other",
            signature: "placeholder",
          },
        ],
      },
      issuer.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(result).toEqual({ ok: false, error: "MALFORMED_TOKEN" });
  });

  it("keeps classic issuance unchanged when hybrid providers are supplied", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const { signer, verifier } = makeProviders("kms://pq/mldsa65/root-1");
    const issued = issueCapabilityToken(
      {
        issuer: issuer.publicKey,
        subject: subject.publicKey,
        resource: "mcp://filesystem/readFile",
        actions: ["call"],
        constraints: {},
        delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
        expiresAt: futureISO(4),
        revocable: true,
      },
      issuer.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(issued.value.cryptoProfile).toBeUndefined();
    expect(issued.value.postQuantumSignatures).toBeUndefined();
    expect(validateTokenSignature(issued.value)).toEqual({ ok: true, value: true });
  });
});
