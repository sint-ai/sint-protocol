import {
  generateKeypair,
  generateUUIDv7,
  issueCapabilityToken,
  RevocationStore,
  validateCapabilityToken,
} from "../../packages/capability-tokens/dist/index.js";
import { PolicyGateway } from "../../packages/policy-gateway/dist/index.js";
import { InMemoryRateLimitStore } from "../../packages/persistence/dist/index.js";

function futureISO(hoursFromNow) {
  return new Date(Date.now() + hoursFromNow * 3_600_000)
    .toISOString()
    .replace(/\.(\d{3})Z$/, ".$1000Z");
}

function issueToken(root, agent, overrides) {
  const result = issueCapabilityToken(
    {
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///camera/front",
      actions: ["subscribe"],
      constraints: {},
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(24),
      revocable: true,
      ...overrides,
    },
    root.privateKey,
  );
  if (!result.ok) {
    throw new Error(`token issuance failed: ${result.error}`);
  }
  return result.value;
}

export const WORKLOAD_KINDS = [
  "allow",
  "deny",
  "verify",
  "revoke",
  "rate-limit",
  "budget",
];

export const DEFAULT_WORKLOAD_MIX = {
  allow: 0.45,
  deny: 0.1,
  verify: 0.15,
  revoke: 0.1,
  "rate-limit": 0.1,
  budget: 0.1,
};

export function parseWorkloadMix(raw) {
  if (!raw) return { ...DEFAULT_WORKLOAD_MIX };
  const mix = {};
  for (const part of raw.split(",")) {
    const [kind, weightText] = part.split("=");
    if (!WORKLOAD_KINDS.includes(kind)) {
      throw new Error(`unknown workload kind: ${kind}`);
    }
    const weight = Number(weightText);
    if (!Number.isFinite(weight) || weight < 0) {
      throw new Error(`invalid workload weight for ${kind}`);
    }
    mix[kind] = weight;
  }
  const total = Object.values(mix).reduce((sum, value) => sum + value, 0);
  if (total <= 0) throw new Error("workload mix weights must sum to > 0");
  return mix;
}

export function pickWorkload(mix, random = Math.random) {
  const entries = Object.entries(mix);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let ticket = random() * total;
  for (const [kind, weight] of entries) {
    ticket -= weight;
    if (ticket <= 0) return kind;
  }
  return entries[entries.length - 1][0];
}

export function createDecisionFixture() {
  const root = generateKeypair();
  const agent = generateKeypair();
  const allowToken = issueToken(root, agent, {});
  const verifyToken = issueToken(root, agent, {
    resource: "ros2:///sensor/lidar",
    actions: ["subscribe"],
  });
  const denyToken = issueToken(root, agent, {});
  const revokedToken = issueToken(root, agent, {});
  const rateLimitToken = issueToken(root, agent, {
    resource: "ros2:///diagnostics",
    actions: ["subscribe"],
    constraints: { rateLimit: { maxCalls: 50_000_000, windowMs: 60_000 } },
  });
  const budgetToken = issueToken(root, agent, {
    resource: "ros2:///battery/main",
    actions: ["subscribe"],
  });

  const revocationStore = new RevocationStore();
  revocationStore.revoke(revokedToken.tokenId, "load-test fixture", root.publicKey);

  const tokenStore = new Map([
    [allowToken.tokenId, allowToken],
    [verifyToken.tokenId, verifyToken],
    [denyToken.tokenId, denyToken],
    [revokedToken.tokenId, revokedToken],
    [rateLimitToken.tokenId, rateLimitToken],
    [budgetToken.tokenId, budgetToken],
  ]);

  let remainingBudget = 50_000_000;
  const gateway = new PolicyGateway({
    resolveToken: (id) => tokenStore.get(id),
    revocationStore,
    rateLimitStore: new InMemoryRateLimitStore(),
    economyPlugin: {
      async preIntercept(request) {
        if (request.params?.sintBudgetCheck !== true) return undefined;
        remainingBudget -= 1;
        if (remainingBudget < 0) {
          return {
            requestId: request.requestId,
            timestamp: request.timestamp,
            action: "deny",
            assignedTier: "T3_commit",
            assignedRisk: "T3_irreversible",
            denial: {
              reason: "Budget exhausted",
              policyViolated: "BUDGET_EXCEEDED",
            },
          };
        }
        return undefined;
      },
      async postIntercept() {},
    },
  });

  function makeRequest(token, resource, action, params = {}) {
    return {
      requestId: generateUUIDv7(),
      timestamp: new Date().toISOString().replace(/\.(\d{3})Z$/, ".$1000Z"),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource,
      action,
      params,
    };
  }

  const requests = {
    allow: () => makeRequest(allowToken, "ros2:///camera/front", "subscribe"),
    deny: () => makeRequest(denyToken, "ros2:///camera/front", "publish"),
    verify: () => makeRequest(verifyToken, "ros2:///sensor/lidar", "subscribe"),
    revoke: () => makeRequest(revokedToken, "ros2:///camera/front", "subscribe"),
    "rate-limit": () => makeRequest(rateLimitToken, "ros2:///diagnostics", "subscribe"),
    budget: () =>
      makeRequest(budgetToken, "ros2:///battery/main", "subscribe", {
        sintBudgetCheck: true,
      }),
  };

  const expectedAction = {
    allow: "allow",
    deny: "deny",
    verify: "allow",
    revoke: "deny",
    "rate-limit": "allow",
    budget: "allow",
  };

  return {
    gateway,
    tokens: {
      allowToken,
      verifyToken,
      denyToken,
      revokedToken,
      rateLimitToken,
      budgetToken,
    },
    requests,
    expectedAction,
    verifyAllowToken() {
      return validateCapabilityToken(allowToken, {
        resource: "ros2:///camera/front",
        action: "subscribe",
      });
    },
  };
}

export async function executeWorkload(fixture, kind) {
  const request = fixture.requests[kind]();
  const decision = await fixture.gateway.intercept(request);
  return { kind, decision, request };
}
