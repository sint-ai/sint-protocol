import { describe, expect, it } from "vitest";
import type { SintCapabilityTokenRequest } from "@pshkv/core";
import { generateKeypair } from "./crypto.js";
import {
  issueCapabilityToken,
  issueCapabilityTokenWithSigner,
} from "./issuer.js";
import { createLocalTokenSigner } from "./token-signer.js";
import { validateTokenSignature } from "./validator.js";
import { delegateCapabilityTokenWithSigner } from "./delegator.js";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3_600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function requestFor(
  issuer: string,
  subject: string,
): SintCapabilityTokenRequest {
  return {
    issuer,
    subject,
    resource: "mcp://filesystem/readFile",
    actions: ["call"],
    constraints: {},
    delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
    expiresAt: futureISO(12),
    revocable: true,
  };
}

describe("TokenSigner issuance", () => {
  it("issues a verifiable token through the local signer adapter", async () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const signer = createLocalTokenSigner(issuer.privateKey, "local-1");
    const issued = await issueCapabilityTokenWithSigner(
      requestFor(issuer.publicKey, subject.publicKey),
      signer,
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(validateTokenSignature(issued.value)).toEqual({ ok: true, value: true });
  });

  it("fails closed when the signer public key does not match the issuer", async () => {
    const issuer = generateKeypair();
    const other = generateKeypair();
    const subject = generateKeypair();
    const issued = await issueCapabilityTokenWithSigner(
      requestFor(issuer.publicKey, subject.publicKey),
      createLocalTokenSigner(other.privateKey),
    );
    expect(issued).toEqual({ ok: false, error: "UNKNOWN_ISSUER" });
  });

  it("fails closed when the signer throws or returns an invalid signature", async () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const throwing = {
      algorithm: "Ed25519" as const,
      publicKey: issuer.publicKey,
      async sign() {
        throw new Error("HSM unavailable");
      },
    };
    const thrown = await issueCapabilityTokenWithSigner(
      requestFor(issuer.publicKey, subject.publicKey),
      throwing,
    );
    expect(thrown).toEqual({ ok: false, error: "INVALID_SIGNATURE" });

    const tampered = {
      algorithm: "Ed25519" as const,
      publicKey: issuer.publicKey,
      async sign() {
        return "00".repeat(64);
      },
    };
    const invalid = await issueCapabilityTokenWithSigner(
      requestFor(issuer.publicKey, subject.publicKey),
      tampered,
    );
    expect(invalid).toEqual({ ok: false, error: "INVALID_SIGNATURE" });
  });

  it("keeps the synchronous private-key issuance API unchanged", () => {
    const issuer = generateKeypair();
    const subject = generateKeypair();
    const issued = issueCapabilityToken(
      requestFor(issuer.publicKey, subject.publicKey),
      issuer.privateKey,
    );
    expect(issued.ok).toBe(true);
  });

  it("delegates through a TokenSigner", async () => {
    const root = generateKeypair();
    const agent = generateKeypair();
    const child = generateKeypair();
    const parent = issueCapabilityToken(
      {
        ...requestFor(root.publicKey, agent.publicKey),
        resource: "ros2:///cmd_vel",
        actions: ["publish", "subscribe"],
      },
      root.privateKey,
    );
    expect(parent.ok).toBe(true);
    if (!parent.ok) return;

    const delegated = await delegateCapabilityTokenWithSigner(
      parent.value,
      { newSubject: child.publicKey, restrictActions: ["subscribe"] },
      createLocalTokenSigner(agent.privateKey),
    );
    expect(delegated.ok).toBe(true);
    if (!delegated.ok) return;
    expect(delegated.value.issuer).toBe(agent.publicKey);
    expect(delegated.value.actions).toEqual(["subscribe"]);
    expect(validateTokenSignature(delegated.value).ok).toBe(true);
  });
});
