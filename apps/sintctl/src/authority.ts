import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  type DeploymentEvidenceBundle,
  type DeploymentEvidenceRecord,
  buildDeploymentEvidenceBundle,
  createDeploymentEvidenceRecord,
  verifyDeploymentEvidenceBundle,
} from "@pshkv/gate-evidence-ledger";
import { getPublicKey, sign, verify } from "@pshkv/gate-capability-tokens";
import type { ContextualBinding, HumanAuthorityProof, ISO8601 } from "@pshkv/core";

export interface AuthorityReceiptExportInput {
  readonly bundleId?: string;
  readonly deploymentProfile?: string;
  readonly envelopeId?: string;
  readonly contextualBinding?: ContextualBinding;
  readonly proof: HumanAuthorityProof;
  readonly metadata?: Record<string, unknown>;
}

export interface AuthorityReceiptExportOptions {
  readonly rootDir: string;
  readonly inputPath: string;
  readonly outputPath?: string;
  readonly privateKey?: string;
  readonly generatedAt?: ISO8601;
}

export interface AuthorityReceiptExportSummary {
  readonly tool: "sintctl";
  readonly mode: "authority-receipt-export";
  readonly generatedAt: string;
  readonly inputPath: string;
  readonly outputPath: string;
  readonly bundleId: string;
  readonly bundleHash: string;
  readonly signed: boolean;
  readonly principalRef: string;
  readonly proofRef: string;
}

export interface AuthorityVerifySummary {
  readonly tool: "sintctl";
  readonly mode: "authority-verify";
  readonly inputPath: string;
  readonly valid: boolean;
  readonly signed: boolean;
  readonly bundleId?: string;
  readonly bundleHash?: string;
  readonly recordCount: number;
  readonly errors: readonly string[];
}

function nowMicroIso(): ISO8601 {
  return new Date().toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

export function runAuthorityReceiptExport(
  options: AuthorityReceiptExportOptions,
): AuthorityReceiptExportSummary {
  const inputPath = resolve(options.rootDir, options.inputPath);
  const outputPath = resolve(
    options.rootDir,
    options.outputPath ?? "docs/reports/human-authority-receipt-bundle.json",
  );
  const raw = JSON.parse(readFileSync(inputPath, "utf8")) as AuthorityReceiptExportInput;
  if (!raw || typeof raw !== "object" || !raw.proof) {
    throw new Error("Authority receipt input must be a JSON object with a 'proof' field");
  }

  const generatedAt = options.generatedAt ?? nowMicroIso();
  const bundleId = raw.bundleId ?? `authority-receipt-${Date.now()}`;
  const deploymentProfile = raw.deploymentProfile ?? "human-agent-authority";

  const record: DeploymentEvidenceRecord = createDeploymentEvidenceRecord({
    recordId: `${bundleId}-rec-1`,
    eventName: "deployment.proof.verified",
    recordedAt: generatedAt,
    envelopeId: raw.envelopeId,
    contextualBinding: raw.contextualBinding,
    evidenceRefs: raw.proof.proofRef
      ? [
          {
            evidenceType: "human_authority",
            evidenceRef: raw.proof.proofRef,
            proofHash: raw.proof.proofHash,
            verifierRef: raw.proof.verifierRef,
            observedAt: raw.proof.observedAt ?? generatedAt,
          },
        ]
      : [],
    humanAuthorityProof: raw.proof,
    metadata: raw.metadata,
  });

  const bundle = buildDeploymentEvidenceBundle({
    bundle: {
      bundleId,
      schemaVersion: "1.0.0",
      deploymentProfile,
      generatedAt,
      records: [record],
    },
    ...(options.privateKey
      ? {
          signerPublicKey: getPublicKey(options.privateKey),
          signFn: (data: string) => sign(options.privateKey!, data),
        }
      : {}),
  });

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(bundle, null, 2)}\n`, "utf8");

  return {
    tool: "sintctl",
    mode: "authority-receipt-export",
    generatedAt,
    inputPath,
    outputPath,
    bundleId: bundle.bundleId,
    bundleHash: bundle.bundleHash,
    signed: Boolean(bundle.signature && bundle.signerPublicKey),
    principalRef: raw.proof.principalRef,
    proofRef: raw.proof.proofRef ?? "",
  };
}

export function runAuthorityVerify(options: {
  readonly rootDir: string;
  readonly inputPath: string;
  readonly requireSignature?: boolean;
}): AuthorityVerifySummary {
  const inputPath = resolve(options.rootDir, options.inputPath);
  const parsed = JSON.parse(readFileSync(inputPath, "utf8")) as DeploymentEvidenceBundle;
  const result = verifyDeploymentEvidenceBundle(parsed, {
    verifySignatureFn: verify,
    requireSignature: options.requireSignature,
  });

  return {
    tool: "sintctl",
    mode: "authority-verify",
    inputPath,
    valid: result.valid,
    signed: Boolean(parsed.signature && parsed.signerPublicKey),
    bundleId: parsed.bundleId,
    bundleHash: parsed.bundleHash,
    recordCount: Array.isArray(parsed.records) ? parsed.records.length : 0,
    errors: result.errors,
  };
}
