# Human-Agent Authority Guide

This guide explains how to require privacy-preserving human authority proofs,
uniqueness-aware M-of-N approval quorums, and signed authority receipts in SINT
deployments.

## Non-Negotiable Invariants

- Every authorization decision flows through `PolicyGateway.intercept()`.
- Missing, stale, revoked, unallowlisted, or context-mismatched human proofs fail closed.
- Duplicate credentials belonging to the same `HumanPrincipalRef` cannot satisfy M-of-N quorum when `requireUniqueHumanPrincipal` is enabled.
- The Evidence Ledger stores only proof references and SHA-256 digests (`proofRef`, `proofHash`, `principalRef`), never raw identity or biometric material.
- Emergency stop (E-stop) remains unconditional and never waits for identity proof.

## 1. Attach Human Authority Requirements to a Capability Token

Issue a capability token with `humanAuthorityRequirements`:

```ts
import { issueCapabilityToken } from "@pshkv/gate-capability-tokens";

const token = issueCapabilityToken(
  {
    issuer: issuerKeypair.publicKey,
    subject: agentKeypair.publicKey,
    resource: "ros2:///manipulator/weld_command",
    actions: ["execute"],
    expiresAt: "2027-01-01T00:00:00.000000Z",
    humanAuthorityRequirements: {
      requiredAssuranceLevel: "contextual_binding",
      allowedProofProviders: ["verifier://passkey-prod"],
      maxProofAgeMs: 60_000,
      allowedDelegationDepth: 1,
      requireUniquePrincipal: true,
      requiredBinding: {
        siteId: "plant-alpha",
        robotId: "arm-07",
        resource: "ros2:///manipulator/weld_command",
        action: "execute",
      },
    },
  },
  issuerKeypair.privateKey,
);
```

## 2. Configure the Verifier Plugin on `PolicyGateway`

`PolicyGateway` runs `DefaultHumanAuthorityPolicy` automatically whenever a token
carries `humanAuthorityRequirements`. For production deployments, pass a custom
`humanAuthorityPolicy` initialized with an operator-controlled
`HumanAuthorityProofResolver` so proofs are verified against your passkey, DID/VC,
hardware-attestation, or IAM backend rather than trusting raw request metadata:

```ts
import {
  DefaultHumanAuthorityPolicy,
  PolicyGateway,
} from "@pshkv/gate-policy-gateway";

const gateway = new PolicyGateway({
  resolveToken: (id) => tokenStore.get(id),
  trustedIssuers: [issuerKeypair.publicKey],
  requireTrustedIssuers: true,
  humanAuthorityPolicy: new DefaultHumanAuthorityPolicy(async (proofRef) => {
    return await verifierClient.resolveProof(proofRef);
  }),
});
```

## 3. Uniqueness-Aware M-of-N Approval Quorum

Enable `requireUniqueHumanPrincipal: true` on `ApprovalQuorum` so two credentials
from the same human principal cannot double-vote:

```ts
queue.enqueue(request, decision, {
  required: 2,
  authorized: ["op-alice-laptop", "op-alice-mobile", "op-bob-badge"],
  requireUniqueHumanPrincipal: true,
});

queue.resolve(request.requestId, {
  status: "approved",
  by: "op-alice-laptop",
  principalRef: "human:sha256:alice",
});
```

## 4. Export and Verify Authority Receipts with `sintctl`

Export a signed, privacy-preserving authority receipt bundle:

```bash
sintctl authority receipt export \
  --input ./authority-receipt-input.json \
  --output ./authority-receipt-bundle.json \
  --private-key <ed25519-private-key-hex>
```

Verify a receipt bundle offline:

```bash
sintctl authority verify --input ./authority-receipt-bundle.json
```

## 5. Run the Conformance Suite

```bash
pnpm --filter @pshkv/conformance-tests exec vitest run src/human-agent-authority-conformance.test.ts
```
