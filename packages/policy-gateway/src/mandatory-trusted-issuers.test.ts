import { describe, expect, it } from "vitest";
import type { SintRequest } from "@pshkv/core";
import {
  generateKeypair,
  generateUUIDv7,
  issueCapabilityToken,
} from "@pshkv/gate-capability-tokens";
import { PolicyGateway } from "./gateway.js";

function isoWithOffset(offsetMs: number): string {
  return new Date(Date.now() + offsetMs)
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");
}

describe("PolicyGateway mandatory trusted issuers option", () => {
  it("throws on construction when requireTrustedIssuers is true and trustedIssuers is missing or empty", () => {
    expect(
      () =>
        new PolicyGateway({
          resolveToken: () => undefined,
          requireTrustedIssuers: true,
        }),
    ).toThrow(/requireTrustedIssuers/i);

    expect(
      () =>
        new PolicyGateway({
          resolveToken: () => undefined,
          requireTrustedIssuers: true,
          trustedIssuers: [],
        }),
    ).toThrow(/requireTrustedIssuers/i);
  });

  it("enforces trusted issuer roots in intercept() and preflightSimulation() when requireTrustedIssuers is true", async () => {
    const trustedIssuer = generateKeypair();
    const rogueIssuer = generateKeypair();
    const agent = generateKeypair();

    const makeToken = (issuerKp: typeof trustedIssuer) => {
      const res = issueCapabilityToken(
        {
          issuer: issuerKp.publicKey,
          subject: agent.publicKey,
          resource: "mcp://docs/read",
          actions: ["read"],
          constraints: {},
          delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
          revocable: true,
          expiresAt: isoWithOffset(3_600_000),
        },
        issuerKp.privateKey,
      );
      if (!res.ok) throw new Error(res.error);
      return res.value;
    };

    const trustedToken = makeToken(trustedIssuer);
    const rogueToken = makeToken(rogueIssuer);
    const tokens = new Map([
      [trustedToken.tokenId, trustedToken],
      [rogueToken.tokenId, rogueToken],
    ]);

    const gateway = new PolicyGateway({
      resolveToken: (id) => tokens.get(id),
      requireTrustedIssuers: true,
      trustedIssuers: [trustedIssuer.publicKey],
    });

    const makeReq = (tokenId: string): SintRequest => ({
      requestId: generateUUIDv7(),
      agentId: agent.publicKey,
      tokenId,
      resource: "mcp://docs/read",
      action: "read",
      params: { path: "README.md" },
      timestamp: isoWithOffset(0),
    });

    const okDecision = await gateway.intercept(makeReq(trustedToken.tokenId));
    expect(okDecision.action).toBe("allow");

    const rogueDecision = await gateway.intercept(makeReq(rogueToken.tokenId));
    expect(rogueDecision.action).toBe("deny");
    expect(rogueDecision.denial?.policyViolated).toBe("UNKNOWN_ISSUER");

    const roguePreflight = await gateway.preflightSimulation(makeReq(rogueToken.tokenId));
    expect(roguePreflight.ok).toBe(false);
    if (!roguePreflight.ok) {
      expect(roguePreflight.error.code).toBe("TOKEN_INVALID");
    }
  });
});
