import { describe, expect, it } from "vitest";
import * as ed25519Noble from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha512";
import { hexToBytes } from "@noble/hashes/utils";
import { generateKeypair, getPublicKey, sign, verify } from "../src/crypto.js";

ed25519Noble.etc.sha512Sync = (...messages: Uint8Array[]) => {
  const hash = sha512.create();
  for (const message of messages) hash.update(message);
  return hash.digest();
};

describe("native Ed25519 interoperability", () => {
  it("verifies signatures produced by @noble/ed25519 and vice versa", () => {
    const keypair = generateKeypair();
    const message = "sint-capability-token-payload";
    const nativeSignature = sign(keypair.privateKey, message);

    const nobleSignature = Buffer.from(
      ed25519Noble.sign(new TextEncoder().encode(message), hexToBytes(keypair.privateKey)),
    ).toString("hex");

    expect(nativeSignature).toBe(nobleSignature);
    expect(verify(keypair.publicKey, nativeSignature, message)).toBe(true);
    expect(
      ed25519Noble.verify(
        hexToBytes(nativeSignature),
        new TextEncoder().encode(message),
        hexToBytes(keypair.publicKey),
      ),
    ).toBe(true);
    expect(getPublicKey(keypair.privateKey)).toBe(keypair.publicKey);
  });

  it("fails closed on malformed keys and signatures", () => {
    const keypair = generateKeypair();
    const signature = sign(keypair.privateKey, "payload");
    expect(verify("zz", signature, "payload")).toBe(false);
    expect(verify(keypair.publicKey, "abcd", "payload")).toBe(false);
    expect(verify(keypair.publicKey, signature, "tampered")).toBe(false);
  });
});
