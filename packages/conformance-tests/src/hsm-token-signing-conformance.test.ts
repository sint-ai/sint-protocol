/**
 * HSM token-signing conformance.
 *
 * Validates the TokenSigner contract, software/in-memory HSM harness,
 * PKCS#11 and KMS adapters, key rotation, fail-closed behavior, and
 * secret redaction. This suite does not claim physical HSM hardware
 * validation.
 */

import { describe, expect, it } from "vitest";
import type { SintCapabilityTokenRequest } from "@pshkv/core";
import {
  generateKeypair,
  issueCapabilityTokenWithSigner,
  validateCapabilityToken,
  validateTokenSignature,
} from "@pshkv/gate-capability-tokens";
import {
  generateProofReceiptAsync,
  LedgerWriter,
  verifyProofReceipt,
} from "@pshkv/gate-evidence-ledger";
import { verify } from "@pshkv/gate-capability-tokens";
import {
  SoftwareKmsClient,
  SoftwarePkcs11Session,
  createHsmTokenSigner,
  createKmsHsmProvider,
  createPkcs11HsmProvider,
  createSoftwareHsm,
  serializeHsmError,
} from "@pshkv/hsm-signer";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3_600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function requestFor(issuer: string, subject: string): SintCapabilityTokenRequest {
  return {
    issuer,
    subject,
    resource: "ros2:///cmd_vel",
    actions: ["publish"],
    constraints: { maxVelocityMps: 0.4 },
    delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
    expiresAt: futureISO(8),
    revocable: true,
  };
}

describe("HSM token signing conformance", () => {
  it("issues and validates a capability token through the software HSM harness", async () => {
    const hsm = createSoftwareHsm({ seed: "sint-hsm-conformance", kid: "issuer-1" });
    const signer = await createHsmTokenSigner(hsm);
    expect(signer.ok).toBe(true);
    if (!signer.ok) return;

    const subject = generateKeypair();
    const issued = await issueCapabilityTokenWithSigner(
      requestFor(signer.value.publicKey, subject.publicKey),
      signer.value,
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;

    expect(validateTokenSignature(issued.value).ok).toBe(true);
    expect(
      validateCapabilityToken(issued.value, {
        resource: "ros2:///cmd_vel",
        action: "publish",
      }).ok,
    ).toBe(true);
  });

  it("rotates kid so newly issued tokens use the successor public key", async () => {
    const hsm = createSoftwareHsm({ seed: "sint-hsm-conformance", kid: "issuer-1" });
    const signer = await createHsmTokenSigner(hsm);
    expect(signer.ok).toBe(true);
    if (!signer.ok) return;
    const originalIssuer = signer.value.publicKey;

    hsm.installKey("issuer-2");
    const rotated = await signer.value.rotate("issuer-2");
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(signer.value.kid).toBe("issuer-2");
    expect(signer.value.publicKey).not.toBe(originalIssuer);

    const subject = generateKeypair();
    const issued = await issueCapabilityTokenWithSigner(
      requestFor(signer.value.publicKey, subject.publicKey),
      signer.value,
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(issued.value.issuer).toBe(signer.value.publicKey);
    expect(validateTokenSignature(issued.value).ok).toBe(true);
  });

  it("fails closed when the HSM times out, is locked, is unreachable, or returns a tampered signature", async () => {
    const subject = generateKeypair();

    const timeoutHsm = createSoftwareHsm({ seed: "sint-hsm-conformance", kid: "issuer-1" });
    const timeoutSigner = await createHsmTokenSigner(timeoutHsm, { timeoutMs: 15 });
    expect(timeoutSigner.ok).toBe(true);
    if (!timeoutSigner.ok) return;
    timeoutHsm.setFaults({ delayMs: 40 });
    expect(
      await issueCapabilityTokenWithSigner(
        requestFor(timeoutSigner.value.publicKey, subject.publicKey),
        timeoutSigner.value,
      ),
    ).toEqual({ ok: false, error: "INVALID_SIGNATURE" });

    const lockedHsm = createSoftwareHsm({ seed: "sint-hsm-conformance", kid: "issuer-1" });
    const lockedSigner = await createHsmTokenSigner(lockedHsm);
    expect(lockedSigner.ok).toBe(true);
    if (!lockedSigner.ok) return;
    lockedHsm.setFaults({ locked: true });
    expect(
      await issueCapabilityTokenWithSigner(
        requestFor(lockedSigner.value.publicKey, subject.publicKey),
        lockedSigner.value,
      ),
    ).toEqual({ ok: false, error: "INVALID_SIGNATURE" });

    const downHsm = createSoftwareHsm({ seed: "sint-hsm-conformance", kid: "issuer-1" });
    const downSigner = await createHsmTokenSigner(downHsm);
    expect(downSigner.ok).toBe(true);
    if (!downSigner.ok) return;
    downHsm.setFaults({ unreachable: true });
    expect(
      await issueCapabilityTokenWithSigner(
        requestFor(downSigner.value.publicKey, subject.publicKey),
        downSigner.value,
      ),
    ).toEqual({ ok: false, error: "INVALID_SIGNATURE" });

    const tamperHsm = createSoftwareHsm({ seed: "sint-hsm-conformance", kid: "issuer-1" });
    const tamperSigner = await createHsmTokenSigner(tamperHsm);
    expect(tamperSigner.ok).toBe(true);
    if (!tamperSigner.ok) return;
    tamperHsm.setFaults({ tamperSignatures: true });
    expect(
      await issueCapabilityTokenWithSigner(
        requestFor(tamperSigner.value.publicKey, subject.publicKey),
        tamperSigner.value,
      ),
    ).toEqual({ ok: false, error: "INVALID_SIGNATURE" });
  });

  it("signs a proof receipt through the HSM TokenSigner", async () => {
    const hsm = createSoftwareHsm({ seed: "sint-hsm-conformance", kid: "ledger-1" });
    const signer = await createHsmTokenSigner(hsm);
    expect(signer.ok).toBe(true);
    if (!signer.ok) return;

    const writer = new LedgerWriter();
    const event = writer.append({
      eventType: "policy.evaluated",
      agentId: "a".repeat(64),
      payload: { decision: "allow" },
    });
    const receipt = await generateProofReceiptAsync(
      event,
      writer.getAll(),
      signer.value.publicKey,
      (data) => signer.value.sign(data),
    );
    expect(
      verifyProofReceipt(receipt, (publicKey, signature, data) =>
        verify(publicKey, signature, data),
      ),
    ).toBe(true);
  });

  it("issues through software PKCS#11 and KMS adapters", async () => {
    const pin = "conformance-pkcs11-pin";
    const session = new SoftwarePkcs11Session({
      seed: "sint-hsm-conformance-pkcs11",
      pin,
      keyLabel: "sint-issuer",
      kid: "sint-issuer",
    });
    const pkcs11 = createPkcs11HsmProvider(
      {
        libraryPath: "/usr/lib/softhsm/libsofthsm2.so",
        keyLabel: "sint-issuer",
        pinEnv: "SINT_HSM_PKCS11_PIN",
        kid: "sint-issuer",
      },
      session,
      { SINT_HSM_PKCS11_PIN: pin },
    );
    const pkcs11Signer = await createHsmTokenSigner(pkcs11);
    expect(pkcs11Signer.ok).toBe(true);
    if (!pkcs11Signer.ok) return;

    const kmsClient = new SoftwareKmsClient(
      "sint-hsm-conformance-kms",
      "alias/sint-issuer",
      "kms-issuer",
    );
    const kms = createKmsHsmProvider(
      { provider: "generic", keyId: "alias/sint-issuer", kid: "kms-issuer" },
      kmsClient,
    );
    const kmsSigner = await createHsmTokenSigner(kms);
    expect(kmsSigner.ok).toBe(true);
    if (!kmsSigner.ok) return;

    const subject = generateKeypair();
    const pkcs11Token = await issueCapabilityTokenWithSigner(
      requestFor(pkcs11Signer.value.publicKey, subject.publicKey),
      pkcs11Signer.value,
    );
    const kmsToken = await issueCapabilityTokenWithSigner(
      requestFor(kmsSigner.value.publicKey, subject.publicKey),
      kmsSigner.value,
    );
    expect(pkcs11Token.ok).toBe(true);
    expect(kmsToken.ok).toBe(true);
  });

  it("does not leak PKCS#11 PIN material in serialized HSM errors", async () => {
    const pin = "conformance-secret-pin";
    const session = new SoftwarePkcs11Session({
      seed: "sint-hsm-conformance-pkcs11",
      pin,
      keyLabel: "sint-issuer",
    });
    const failed = await session.login("wrong-pin");
    expect(failed.ok).toBe(false);
    if (failed.ok) return;
    const serialized = serializeHsmError(failed.error);
    expect(serialized).not.toContain(pin);
    expect(serialized).not.toContain("wrong-pin");
  });
});
