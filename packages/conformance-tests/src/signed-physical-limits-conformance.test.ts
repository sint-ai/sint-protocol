import { assert, describe, expect, it } from "vitest";
import type { SintPhysicalConstraints, SintRequest } from "@pshkv/core";
import { delegateCapabilityToken, generateKeypair, generateUUIDv7, issueCapabilityToken } from "@pshkv/gate-capability-tokens";
import { PolicyGateway } from "@pshkv/gate-policy-gateway";

const issuer = generateKeypair();
const agent = generateKeypair();

function tokenFor(constraints: SintPhysicalConstraints) {
  const issued = issueCapabilityToken({
    issuer: issuer.publicKey,
    subject: agent.publicKey,
    resource: "ros2:///cmd_vel",
    actions: ["publish"],
    constraints,
    delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    revocable: false,
  }, issuer.privateKey);
  assert(issued.ok);
  return issued.value;
}

async function decisionFor(constraints: SintPhysicalConstraints, params: Record<string, unknown>,
  physicalContext?: SintRequest["physicalContext"]) {
  const token = tokenFor(constraints);
  const request: SintRequest = {
    requestId: generateUUIDv7(),
    timestamp: new Date().toISOString(),
    agentId: agent.publicKey,
    tokenId: token.tokenId,
    resource: "ros2:///cmd_vel",
    action: "publish",
    params,
    ...(physicalContext !== undefined && { physicalContext }),
  };
  return new PolicyGateway({ resolveToken: () => token }).intercept(request);
}

describe("signed physical limits at the policy gateway", () => {
  it("denies reverse Twist motion exceeding the signed velocity limit", async () => {
    const decision = await decisionFor({ maxVelocityMps: 0.5 },
      { linear: { x: -0.6, y: 0, z: 0 } });
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("CONSTRAINT_VIOLATION");
  });

  it("denies a malformed Twist component rather than coercing it", async () => {
    const decision = await decisionFor({ maxVelocityMps: 0.5 },
      { linear: { x: "fast", y: 0, z: 0 } });
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("CONSTRAINT_VIOLATION");
  });

  it("denies torque and contact force above signed limits", async () => {
    const decision = await decisionFor({ maxTorqueNm: 5, contactForceThresholdN: 10 },
      { torque: -6 }, { currentContactForceNewtons: 11 });
    expect(decision.action).toBe("deny");
    expect(decision.denial?.policyViolated).toBe("CONSTRAINT_VIOLATION");
  });
});

describe("signed physical limits during delegation", () => {
  const child = generateKeypair();
  const polygon = (size: number) => ({ coordinates: [[0, 0], [size, 0], [0, size]] } as const);
  const delegate = (parent: SintPhysicalConstraints, tightenConstraints: SintPhysicalConstraints) =>
    delegateCapabilityToken(tokenFor(parent), { newSubject: child.publicKey, tightenConstraints }, agent.privateKey);

  it.each([0.5, 2])("rejects replacement of an existing polygon with size %s", size => {
    expect(delegate({ geofence: polygon(1) }, { geofence: polygon(size) }))
      .toEqual({ ok: false, error: "INSUFFICIENT_PERMISSIONS" });
  });

  it("permits a first geofence or identical coordinates", () => {
    for (const parent of [{}, { geofence: polygon(1) }]) {
      const result = delegate(parent, { geofence: polygon(1) });
      assert(result.ok);
      expect(result.value.constraints.geofence).toEqual(polygon(1));
    }
  });

  it("preserves the parent boundary and tightens scalar limits independently", () => {
    const parent = {
      geofence: polygon(1), maxTorqueNm: 5, maxJerkMps3: 3,
      maxAngularVelocityRps: 2, contactForceThresholdN: 10,
    };
    const result = delegate(parent, { maxVelocityMps: 1, maxTorqueNm: 6, maxJerkMps3: 2 });
    assert(result.ok);
    expect(result.value.constraints).toMatchObject({ ...parent, maxVelocityMps: 1, maxJerkMps3: 2 });
  });
});
