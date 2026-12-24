import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ApprovalTier,
  RiskTier,
  err,
  ok,
  type HumanAuthorityProof,
  type SintCapabilityToken,
  type SintLedgerEvent,
  type SintRequest,
} from "@pshkv/core";
import {
  generateKeypair,
  generateUUIDv7,
  issueCapabilityToken,
} from "@pshkv/gate-capability-tokens";
import {
  ApprovalQueue,
  DefaultHumanAuthorityPolicy,
  PolicyGateway,
} from "@pshkv/gate-policy-gateway";
import { findForbiddenRawIdentityFields } from "@pshkv/gate-evidence-ledger";

interface DenialCase {
  readonly id: string;
  readonly expectedCode: string;
  readonly proof?: null;
  readonly proofOverrides?: Record<string, unknown>;
  readonly omitFields?: readonly string[];
  readonly ageMs?: number;
}

interface AuthorityFixture {
  readonly resource: string;
  readonly action: string;
  readonly allowedProofProviders: readonly string[];
  readonly requiredBinding: NonNullable<HumanAuthorityProof["binding"]>;
  readonly validProof: HumanAuthorityProof;
  readonly denialCases: readonly DenialCase[];
}

const fixturePath = resolve(
  import.meta.dirname,
  "../fixtures/authority/human-agent-authority.v1.json",
);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as AuthorityFixture;

function isoWithOffset(offsetMs: number): string {
  return new Date(Date.now() + offsetMs)
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");
}

function buildTokenAndGateway(registeredProof?: HumanAuthorityProof) {
  const issuer = generateKeypair();
  const agent = generateKeypair();
  const events: Partial<SintLedgerEvent>[] = [];

  const issued = issueCapabilityToken(
    {
      issuer: issuer.publicKey,
      subject: agent.publicKey,
      resource: fixture.resource,
      actions: [fixture.action],
      constraints: {},
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      revocable: true,
      expiresAt: isoWithOffset(3_600_000),
      humanAuthorityRequirements: {
        requiredAssuranceLevel: "contextual_binding",
        allowedProofProviders: fixture.allowedProofProviders,
        maxProofAgeMs: 60_000,
        allowedDelegationDepth: 1,
        requireUniquePrincipal: true,
        requiredBinding: fixture.requiredBinding,
      },
    },
    issuer.privateKey,
  );
  if (!issued.ok) {
    throw new Error(`Failed to issue test token: ${issued.error}`);
  }
  const token: SintCapabilityToken = issued.value;

  const gateway = new PolicyGateway({
    resolveToken: (id) => (id === token.tokenId ? token : undefined),
    trustedIssuers: [issuer.publicKey],
    ...(registeredProof
      ? {
          humanAuthorityPolicy: new DefaultHumanAuthorityPolicy((proofRef) =>
            proofRef === registeredProof.proofRef
              ? ok(registeredProof)
              : err({ message: "Unknown proof reference" }),
          ),
        }
      : {}),
    emitLedgerEvent: (event) => {
      events.push(event);
    },
  });

  return { token, agent, gateway, events };
}

function buildRequest(
  agentPublicKey: string,
  tokenId: string,
  proof?: HumanAuthorityProof,
): SintRequest {
  return {
    requestId: generateUUIDv7(),
    agentId: agentPublicKey,
    tokenId,
    resource: fixture.resource,
    action: fixture.action,
    params: { command: "weld_seam_1", amount: 250, currency: "USD" },
    timestamp: isoWithOffset(0),
    executionContext: {
      siteId: fixture.requiredBinding.siteId,
      executor: { nodeId: fixture.requiredBinding.robotId },
      ...(proof ? { humanAuthority: proof } : {}),
    },
  };
}

describe("Human-Agent Authority conformance", () => {
  it("accepts a fresh, context-bound, provider-verified human authority proof and records no raw identity data", async () => {
    const freshProof: HumanAuthorityProof = {
      ...fixture.validProof,
      observedAt: isoWithOffset(-1_000),
    };
    const { token, agent, gateway, events } = buildTokenAndGateway(freshProof);

    const decision = await gateway.intercept(
      buildRequest(agent.publicKey, token.tokenId, freshProof),
    );

    expect(decision.action).not.toBe("deny");
    expect(events.length).toBeGreaterThan(0);
    for (const ev of events) {
      expect(findForbiddenRawIdentityFields(ev.payload)).toEqual([]);
    }
  });

  it("denies fail-closed with HUMAN_AUTHORITY_UNVERIFIED when no trusted proof resolver is configured", async () => {
    const freshProof: HumanAuthorityProof = {
      ...fixture.validProof,
      observedAt: isoWithOffset(-1_000),
    };
    const { token, agent, gateway } = buildTokenAndGateway();

    const decision = await gateway.intercept(
      buildRequest(agent.publicKey, token.tokenId, freshProof),
    );

    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("HUMAN_AUTHORITY_UNVERIFIED");
  });

  for (const testCase of fixture.denialCases) {
    it(`denies fail-closed for ${testCase.id} (${testCase.expectedCode})`, async () => {
      const { token, agent, gateway } = buildTokenAndGateway();

      let proof: HumanAuthorityProof | undefined;
      if (testCase.proof !== null) {
        const base: Record<string, unknown> = {
          ...fixture.validProof,
          observedAt: isoWithOffset(-(testCase.ageMs ?? 1_000)),
          ...(testCase.proofOverrides ?? {}),
        };
        for (const field of testCase.omitFields ?? []) {
          delete base[field];
        }
        proof = base as unknown as HumanAuthorityProof;
      }

      const decision = await gateway.intercept(
        buildRequest(agent.publicKey, token.tokenId, proof),
      );

      expect(decision.action).toBe("deny");
      expect(decision.denial?.policyViolated).toBe(testCase.expectedCode);
    });
  }

  it("prevents duplicate credentials from the same human principal from satisfying M-of-N quorum", () => {
    const queue = new ApprovalQueue({ defaultTimeoutMs: 60_000 });
    const agent = generateKeypair();
    const req = buildRequest(agent.publicKey, generateUUIDv7());

    queue.enqueue(
      req,
      {
        requestId: req.requestId,
        action: "escalate",
        assignedTier: ApprovalTier.T3_COMMIT,
        assignedRisk: RiskTier.T3_IRREVERSIBLE,
        escalation: {
          reason: "Requires 2 unique human approvals",
          timeoutMs: 60_000,
          fallbackAction: "deny",
        },
        timestamp: isoWithOffset(0),
      },
      {
        required: 2,
        authorized: ["op-alice-laptop", "op-alice-mobile", "op-bob-badge"],
        requireUniqueHumanPrincipal: true,
      },
    );

    // Vote without principalRef fails closed
    expect(
      queue.resolve(req.requestId, { status: "approved", by: "op-alice-laptop" }),
    ).toBeUndefined();
    expect(queue.getApprovalCount(req.requestId)).toBe(0);

    // First human principal votes
    expect(
      queue.resolve(req.requestId, {
        status: "approved",
        by: "op-alice-laptop",
        principalRef: "human:sha256:alice",
      }),
    ).toBeUndefined();
    expect(queue.getApprovalCount(req.requestId)).toBe(1);

    // Second credential belonging to the SAME human principal must NOT satisfy quorum
    expect(
      queue.resolve(req.requestId, {
        status: "approved",
        by: "op-alice-mobile",
        principalRef: "human:sha256:alice",
      }),
    ).toBeUndefined();
    expect(queue.getApprovalCount(req.requestId)).toBe(1);

    // Distinct second human principal satisfies 2-of-3 quorum
    const resolved = queue.resolve(req.requestId, {
      status: "approved",
      by: "op-bob-badge",
      principalRef: "human:sha256:bob",
    });
    expect(resolved?.status).toBe("approved");
    if (resolved?.status === "approved") {
      expect(resolved.approvers).toEqual(["op-alice-laptop", "op-bob-badge"]);
      expect(resolved.principalRefs).toEqual([
        "human:sha256:alice",
        "human:sha256:bob",
      ]);
    }

    queue.dispose();
  });
});
