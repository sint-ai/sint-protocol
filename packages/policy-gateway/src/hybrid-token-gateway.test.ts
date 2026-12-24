import { describe, expect, it } from "vitest";
import type { SintCapabilityToken } from "@pshkv/core";
import {
  createPostQuantumVerifierRegistry,
  delegateCapabilityToken,
  generateKeypair,
  generateUUIDv7,
  hashSha256,
  issueCapabilityToken,
  nowISO8601,
  type PostQuantumSignatureSignerProvider,
  type PostQuantumSignatureVerifierProvider,
} from "@pshkv/gate-capability-tokens";
import { PolicyGateway } from "./gateway.js";
import { verifyTokenTrustChain } from "./token-trust.js";

function futureISO(): string {
  return new Date(Date.now() + 3_600_000).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function makeProviders(publicKeyRef: string): {
  signer: PostQuantumSignatureSignerProvider;
  verifier: PostQuantumSignatureVerifierProvider;
} {
  return {
    signer: {
      algorithm: "ML-DSA-65",
      publicKeyRef,
      sign({ canonicalPayload, publicKeyRef: keyRef }) {
        return keyRef === publicKeyRef
          ? hashSha256(`${publicKeyRef}:${canonicalPayload}`)
          : "";
      },
    },
    verifier: {
      algorithm: "ML-DSA-65",
      verify({ canonicalPayload, publicKeyRef: keyRef, signature }) {
        return (
          keyRef === publicKeyRef &&
          signature === hashSha256(`${publicKeyRef}:${canonicalPayload}`)
        );
      },
    },
  };
}

describe("hybrid token gateway enforcement", () => {
  it("denies hybrid tokens unless a verifier registry is configured", async () => {
    const issuer = generateKeypair();
    const { signer, verifier } = makeProviders("kms://pq/mldsa65/root-1");
    const issued = issueCapabilityToken(
      {
        issuer: issuer.publicKey,
        subject: issuer.publicKey,
        resource: "mcp://filesystem/readFile",
        actions: ["call"],
        constraints: {},
        delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
        expiresAt: futureISO(),
        revocable: true,
        cryptoProfile: "hybrid-ed25519-mldsa65",
      },
      issuer.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const request = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: issuer.publicKey,
      tokenId: issued.value.tokenId,
      resource: "mcp://filesystem/readFile",
      action: "call",
      params: {},
    };

    const closed = await new PolicyGateway({
      resolveToken: () => issued.value,
    }).intercept(request);
    expect(closed.action).toBe("deny");
    expect(closed.denial?.reason).toContain("UNSUPPORTED_CRYPTO_PROFILE");

    const open = await new PolicyGateway({
      resolveToken: () => issued.value,
      cryptoProfileVerifiers: createPostQuantumVerifierRegistry({
        mlDsa65Provider: verifier,
      }),
    }).intercept(request);
    expect(open.action).toBe("allow");
  });

  it("accepts a hybrid attenuated chain and rejects a classic escape", async () => {
    const root = generateKeypair();
    const agent = generateKeypair();
    const child = generateKeypair();
    const { signer, verifier } = makeProviders("kms://pq/mldsa65/root-1");
    const registry = createPostQuantumVerifierRegistry({ mlDsa65Provider: verifier });

    const issued = issueCapabilityToken(
      {
        issuer: root.publicKey,
        subject: agent.publicKey,
        resource: "mcp://filesystem/*",
        actions: ["call"],
        constraints: {},
        delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
        expiresAt: futureISO(),
        revocable: true,
        cryptoProfile: "hybrid-ed25519-mldsa65",
      },
      root.privateKey,
      { mlDsa65Signer: signer, mlDsa65Verifier: verifier },
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    const delegated = delegateCapabilityToken(
      issued.value,
      { newSubject: child.publicKey },
      agent.privateKey,
      {
        mlDsa65Signer: signer,
        mlDsa65Verifier: verifier,
        cryptoProfileVerifiers: registry,
      },
    );
    expect(delegated.ok).toBe(true);
    if (!delegated.ok) return;

    const tokens = new Map<string, SintCapabilityToken>([
      [issued.value.tokenId, issued.value],
      [delegated.value.tokenId, delegated.value],
    ]);
    expect(
      (
        await verifyTokenTrustChain(
          delegated.value,
          (id) => tokens.get(id),
          [root.publicKey],
          undefined,
          registry,
        )
      ).ok,
    ).toBe(true);

    const escaped = issueCapabilityToken(
      {
        issuer: agent.publicKey,
        subject: child.publicKey,
        resource: issued.value.resource,
        actions: ["call"],
        constraints: {},
        delegationChain: {
          parentTokenId: issued.value.tokenId,
          depth: 1,
          attenuated: true,
        },
        expiresAt: futureISO(),
        revocable: true,
      },
      agent.privateKey,
    );
    expect(escaped.ok).toBe(true);
    if (!escaped.ok) return;
    tokens.set(escaped.value.tokenId, escaped.value);
    expect(
      await verifyTokenTrustChain(
        escaped.value,
        (id) => tokens.get(id),
        [root.publicKey],
        undefined,
        registry,
      ),
    ).toEqual({ ok: false, error: "INSUFFICIENT_PERMISSIONS" });
  });
});
