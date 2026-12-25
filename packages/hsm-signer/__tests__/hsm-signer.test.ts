import { describe, expect, it, vi } from "vitest";
import { generateKeypair, issueCapabilityTokenWithSigner, validateTokenSignature } from "@pshkv/gate-capability-tokens";
import type { SintCapabilityTokenRequest } from "@pshkv/core";
import {
  SoftwareKmsClient,
  SoftwarePkcs11Session,
  createHsmTokenSigner,
  createKmsHsmProvider,
  createPkcs11HsmProvider,
  createSoftwareHsm,
  loadHsmConfigFromEnv,
  resolvePkcs11Pin,
  serializeHsmError,
} from "../src/index.js";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3_600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

function requestFor(issuer: string, subject: string): SintCapabilityTokenRequest {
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

describe("software HSM token signing", () => {
  it("issues and verifies a capability token", async () => {
    const hsm = createSoftwareHsm({ seed: "conformance-hsm-v1", kid: "issuer-a" });
    const created = await createHsmTokenSigner(hsm);
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const subject = generateKeypair();
    const issued = await issueCapabilityTokenWithSigner(
      requestFor(created.value.publicKey, subject.publicKey),
      created.value,
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(validateTokenSignature(issued.value).ok).toBe(true);
  });

  it("rotates kid and issues under the new public key", async () => {
    const hsm = createSoftwareHsm({ seed: "conformance-hsm-v1", kid: "issuer-a" });
    const created = await createHsmTokenSigner(hsm);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const firstKey = created.value.publicKey;

    hsm.installKey("issuer-b");
    const rotated = await created.value.rotate("issuer-b");
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.value.kid).toBe("issuer-b");
    expect(created.value.publicKey).not.toBe(firstKey);

    const subject = generateKeypair();
    const issued = await issueCapabilityTokenWithSigner(
      requestFor(created.value.publicKey, subject.publicKey),
      created.value,
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(issued.value.issuer).toBe(created.value.publicKey);
    expect(validateTokenSignature(issued.value).ok).toBe(true);
  });

  it("fails closed on timeout, lock, unreachable HSM, and tampered signatures", async () => {
    const hsm = createSoftwareHsm({
      seed: "conformance-hsm-v1",
      kid: "issuer-a",
    });
    const created = await createHsmTokenSigner(hsm, {
      timeoutMs: 20,
      circuitBreaker: { failureThreshold: 3, halfOpenAfterMs: 60_000 },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const subject = generateKeypair();
    const request = requestFor(created.value.publicKey, subject.publicKey);

    hsm.setFaults({ delayMs: 50 });
    const timedOut = await issueCapabilityTokenWithSigner(request, created.value);
    expect(timedOut).toEqual({ ok: false, error: "INVALID_SIGNATURE" });

    hsm.setFaults({ locked: true });
    const locked = await issueCapabilityTokenWithSigner(request, created.value);
    expect(locked).toEqual({ ok: false, error: "INVALID_SIGNATURE" });

    hsm.setFaults({ unreachable: true });
    const unreachable = await issueCapabilityTokenWithSigner(request, created.value);
    expect(unreachable).toEqual({ ok: false, error: "INVALID_SIGNATURE" });

    const health = await created.value.health();
    expect(health.circuit).toBe("OPEN");
    const blocked = await created.value.signResult("payload");
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.error.code).toBe("HSM_CIRCUIT_OPEN");

    const fresh = createSoftwareHsm({ seed: "conformance-hsm-v1", kid: "issuer-a" });
    const tamperSigner = await createHsmTokenSigner(fresh);
    expect(tamperSigner.ok).toBe(true);
    if (!tamperSigner.ok) return;
    fresh.setFaults({ tamperSignatures: true });
    const tampered = await issueCapabilityTokenWithSigner(
      requestFor(tamperSigner.value.publicKey, subject.publicKey),
      tamperSigner.value,
    );
    expect(tampered).toEqual({ ok: false, error: "INVALID_SIGNATURE" });
  });
});

describe("PKCS#11 and KMS adapters", () => {
  it("issues through a software PKCS#11 session", async () => {
    const pin = "pkcs11-test-pin-do-not-leak";
    const session = new SoftwarePkcs11Session({
      seed: "pkcs11-harness",
      pin,
      keyLabel: "sint-issuer",
      kid: "sint-issuer",
      slot: 0,
      tokenLabel: "sint",
    });
    const provider = createPkcs11HsmProvider(
      {
        libraryPath: "/usr/lib/softhsm/libsofthsm2.so",
        keyLabel: "sint-issuer",
        pinEnv: "SINT_HSM_PKCS11_PIN",
        slot: 0,
        tokenLabel: "sint",
        kid: "sint-issuer",
      },
      session,
      { SINT_HSM_PKCS11_PIN: pin },
    );
    const created = await createHsmTokenSigner(provider);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const subject = generateKeypair();
    const issued = await issueCapabilityTokenWithSigner(
      requestFor(created.value.publicKey, subject.publicKey),
      created.value,
    );
    expect(issued.ok).toBe(true);
  });

  it("issues through a software KMS client and rotates kid", async () => {
    const client = new SoftwareKmsClient("kms-harness", "alias/sint-a", "kid-a");
    client.installKey("alias/sint-b", "kid-b");
    const provider = createKmsHsmProvider(
      {
        provider: "aws",
        keyId: "alias/sint-a",
        kid: "kid-a",
        region: "us-east-1",
        credentialsEnv: "AWS_SECRET_ACCESS_KEY",
      },
      client,
    );
    const created = await createHsmTokenSigner(provider);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    provider.registerKey("kid-b", "alias/sint-b");
    const rotated = await created.value.rotate("kid-b");
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) return;
    expect(rotated.value.kmsKeyId).toBe("alias/sint-b");

    const subject = generateKeypair();
    const issued = await issueCapabilityTokenWithSigner(
      requestFor(created.value.publicKey, subject.publicKey),
      created.value,
    );
    expect(issued.ok).toBe(true);
    if (!issued.ok) return;
    expect(validateTokenSignature(issued.value).ok).toBe(true);
  });
});

describe("secret handling", () => {
  it("never includes PIN or credential values in errors, config, or logs", async () => {
    const pin = "super-secret-pin-xyz";
    const credential = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
    const logs: string[] = [];
    const spies = [
      vi.spyOn(console, "log").mockImplementation((...args) => {
        logs.push(args.map(String).join(" "));
      }),
      vi.spyOn(console, "error").mockImplementation((...args) => {
        logs.push(args.map(String).join(" "));
      }),
      vi.spyOn(console, "warn").mockImplementation((...args) => {
        logs.push(args.map(String).join(" "));
      }),
    ];

    try {
      const missing = resolvePkcs11Pin(
        {
          libraryPath: "/usr/lib/softhsm/libsofthsm2.so",
          keyLabel: "sint-issuer",
          pinEnv: "SINT_HSM_PKCS11_PIN",
        },
        {},
      );
      expect(missing.ok).toBe(false);
      if (!missing.ok) {
        expect(serializeHsmError(missing.error)).not.toContain(pin);
      }

      const session = new SoftwarePkcs11Session({
        seed: "pkcs11-harness",
        pin,
        keyLabel: "sint-issuer",
      });
      const failedLogin = await session.login("wrong-pin-value");
      expect(failedLogin.ok).toBe(false);
      if (!failedLogin.ok) {
        const serialized = serializeHsmError(failedLogin.error);
        expect(serialized).not.toContain(pin);
        expect(serialized).not.toContain("wrong-pin-value");
      }

      const loaded = loadHsmConfigFromEnv({
        SINT_HSM_PROVIDER: "pkcs11",
        SINT_HSM_PKCS11_LIBRARY: "/usr/lib/softhsm/libsofthsm2.so",
        SINT_HSM_PKCS11_KEY_LABEL: "sint-issuer",
        SINT_HSM_PKCS11_PIN: pin,
        AWS_SECRET_ACCESS_KEY: credential,
      });
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) return;
      const serializedConfig = JSON.stringify(loaded.value);
      expect(serializedConfig).not.toContain(pin);
      expect(serializedConfig).not.toContain(credential);
      expect(logs.join("\n")).not.toContain(pin);
      expect(logs.join("\n")).not.toContain(credential);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});
