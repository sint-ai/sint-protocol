import { describe, expect, it } from "vitest";
import { generateKeypair, sign, verify } from "@pshkv/gate-capability-tokens";
import {
  buildDeploymentEvidenceBundle,
  createDeploymentEvidenceRecord,
  findForbiddenRawIdentityFields,
  verifyDeploymentEvidenceBundle,
} from "./deployment-evidence.js";

const PROOF_HASH = "a".repeat(64);
const NOW = "2026-12-23T23:50:00.000000Z";

describe("deployment-evidence", () => {
  it("builds and verifies a signed deployment evidence bundle", () => {
    const kp = generateKeypair();
    const record = createDeploymentEvidenceRecord({
      recordId: "rec-001",
      eventName: "deployment.proof.verified",
      recordedAt: NOW,
      envelopeId: "env-factory-cell-1",
      contextualBinding: {
        deploymentProfile: "factory",
        siteId: "plant-alpha",
        robotId: "arm-07",
      },
      evidenceRefs: [
        {
          evidenceType: "human_authority",
          evidenceRef: "proof:passkey:001",
          proofHash: PROOF_HASH,
          verifierRef: "verifier://passkey-prod",
          observedAt: "2026-12-23T23:49:30.000000Z",
        },
      ],
      humanAuthorityProof: {
        principalRef: "human:sha256:op-1",
        assuranceLevel: "contextual_binding",
        proofRef: "proof:passkey:001",
        proofHash: PROOF_HASH,
        verifierRef: "verifier://passkey-prod",
        observedAt: "2026-12-23T23:49:30.000000Z",
      },
    });

    const bundle = buildDeploymentEvidenceBundle({
      bundle: {
        bundleId: "bundle-001",
        schemaVersion: "1.0.0",
        deploymentProfile: "factory",
        generatedAt: NOW,
        envelope: {
          envelopeId: "env-factory-cell-1",
          proofFreshness: { maxProofAgeMs: 60_000 },
          requiredEvidenceRefs: [
            {
              evidenceType: "human_authority",
              evidenceRef: "proof:passkey:001",
              proofHash: PROOF_HASH,
            },
          ],
        },
        records: [record],
      },
      signerPublicKey: kp.publicKey,
      signFn: (data) => sign(kp.privateKey, data),
    });

    const result = verifyDeploymentEvidenceBundle(bundle, {
      verifySignatureFn: verify,
      requireSignature: true,
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it("rejects raw identity or biometric fields in metadata", () => {
    expect(
      findForbiddenRawIdentityFields({ nested: { biometricTemplate: "raw-bytes" } }),
    ).toEqual(["nested.biometricTemplate"]);

    expect(() =>
      createDeploymentEvidenceRecord({
        recordId: "rec-bad",
        eventName: "deployment.proof.verified",
        recordedAt: NOW,
        evidenceRefs: [],
        metadata: { email: "operator@example.com" },
      }),
    ).toThrow(/prohibited/i);
  });

  it("fails verification on tampered hash, invalid signature, or stale evidence", () => {
    const kp = generateKeypair();
    const record = createDeploymentEvidenceRecord({
      recordId: "rec-stale",
      eventName: "deployment.proof.verified",
      recordedAt: NOW,
      evidenceRefs: [
        {
          evidenceType: "human_authority",
          evidenceRef: "proof:stale:001",
          proofHash: PROOF_HASH,
          observedAt: "2026-12-23T23:00:00.000000Z",
        },
      ],
    });

    const bundle = buildDeploymentEvidenceBundle({
      bundle: {
        bundleId: "bundle-stale",
        schemaVersion: "1.0.0",
        deploymentProfile: "humanoid",
        generatedAt: NOW,
        envelope: {
          proofFreshness: { maxProofAgeMs: 60_000 },
          requiredEvidenceRefs: [
            {
              evidenceType: "human_authority",
              evidenceRef: "proof:stale:001",
            },
          ],
        },
        records: [record],
      },
      signerPublicKey: kp.publicKey,
      signFn: (data) => sign(kp.privateKey, data),
    });

    const staleRes = verifyDeploymentEvidenceBundle(bundle, {
      verifySignatureFn: verify,
    });
    expect(staleRes.valid).toBe(false);
    expect(staleRes.errors.some((e) => e.includes("exceeded maxAgeMs"))).toBe(true);

    const tampered = { ...bundle, deploymentProfile: "tampered" };
    const tamperedRes = verifyDeploymentEvidenceBundle(tampered, {
      verifySignatureFn: verify,
    });
    expect(tamperedRes.valid).toBe(false);
    expect(tamperedRes.errors).toContain("Bundle hash mismatch");
  });
});
