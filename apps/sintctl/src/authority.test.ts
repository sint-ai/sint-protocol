import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateKeypair } from "@pshkv/gate-capability-tokens";
import { runAuthorityReceiptExport, runAuthorityVerify } from "./authority.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("sintctl authority commands", () => {
  it("exports a signed authority receipt bundle and verifies it offline", () => {
    const dir = mkdtempSync(join(tmpdir(), "sintctl-authority-"));
    tempDirs.push(dir);

    const kp = generateKeypair();
    const inputPath = join(dir, "input.json");
    const outputPath = join(dir, "bundle.json");

    writeFileSync(
      inputPath,
      JSON.stringify({
        bundleId: "auth-bundle-1",
        deploymentProfile: "factory",
        proof: {
          principalRef: "human:sha256:op-42",
          assuranceLevel: "contextual_binding",
          proofRef: "proof:passkey:42",
          proofHash: "b".repeat(64),
          verifierRef: "verifier://passkey-prod",
          observedAt: "2026-12-23T23:55:00.000000Z",
        },
      }),
      "utf8",
    );

    const exported = runAuthorityReceiptExport({
      rootDir: dir,
      inputPath,
      outputPath,
      privateKey: kp.privateKey,
    });

    expect(exported.signed).toBe(true);
    expect(exported.bundleId).toBe("auth-bundle-1");

    const verified = runAuthorityVerify({
      rootDir: dir,
      inputPath: outputPath,
      requireSignature: true,
    });

    expect(verified.valid).toBe(true);
    expect(verified.signed).toBe(true);
    expect(verified.recordCount).toBe(1);
    expect(verified.errors).toEqual([]);
  });

  it("rejects raw identity material during export", () => {
    const dir = mkdtempSync(join(tmpdir(), "sintctl-authority-bad-"));
    tempDirs.push(dir);

    const inputPath = join(dir, "bad.json");
    writeFileSync(
      inputPath,
      JSON.stringify({
        proof: {
          principalRef: "human:sha256:op-42",
          assuranceLevel: "uniqueness",
          proofRef: "proof:passkey:42",
          proofHash: "c".repeat(64),
        },
        metadata: { ssn: "123-45-6789" },
      }),
      "utf8",
    );

    expect(() =>
      runAuthorityReceiptExport({
        rootDir: dir,
        inputPath,
        outputPath: join(dir, "out.json"),
      }),
    ).toThrow(/prohibited/i);
  });
});
