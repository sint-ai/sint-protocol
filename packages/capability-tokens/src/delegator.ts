/**
 * SINT Protocol — Capability Token Delegator.
 *
 * Manages delegation chains — creating child tokens that are
 * attenuated (reduced) versions of parent tokens. Enforces
 * maximum delegation depth (default: 3 hops).
 *
 * Key invariant: A delegated token can NEVER have more permissions
 * than its parent. Delegation can only attenuate (reduce), never amplify.
 *
 * @module @sint/gate-capability-tokens/delegator
 */

import {
  canonicalJsonStringify,
  type CapabilityTokenError,
  type Ed25519PublicKey,
  type ISO8601,
  MAX_DELEGATION_DEPTH,
  type Result,
  type SintCapabilityToken,
  type SintPhysicalConstraints,
  type SintRegulatedDataPolicy,
  err,
} from "@pshkv/core";
import {
  HYBRID_ED25519_MLDSA65_PROFILE,
  type CryptoProfileVerifierRegistry,
  type PostQuantumSignatureSignerProvider,
  type PostQuantumSignatureVerifierProvider,
} from "./crypto-profile.js";
import { issueCapabilityToken } from "./issuer.js";
import { validateCapabilityToken } from "./validator.js";

/**
 * Optional hybrid crypto providers for delegation. A hybrid parent cannot be
 * delegated onto a classic child, and hybrid children require a PQ signer.
 */
export interface DelegationCryptoOptions {
  readonly mlDsa65Signer?: PostQuantumSignatureSignerProvider;
  readonly mlDsa65Verifier?: PostQuantumSignatureVerifierProvider;
  readonly cryptoProfileVerifiers?: CryptoProfileVerifierRegistry;
}

/**
 * Parameters for delegating a capability token.
 */
export interface DelegationParams {
  /** The new agent receiving the delegated capability. */
  readonly newSubject: Ed25519PublicKey;

  /** Optional: Restrict to a subset of the parent's actions. */
  readonly restrictActions?: readonly string[];

  /** Optional: Tighten physical constraints (can only reduce, never increase). */
  readonly tightenConstraints?: Partial<SintPhysicalConstraints>;

  /** Optional: Tighten regulated-data policy (subset only, never expand). */
  readonly tightenRegulatedDataPolicy?: Partial<SintRegulatedDataPolicy>;

  /** Optional: Override expiry (must be <= parent's expiry). */
  readonly expiresAt?: ISO8601;
}

/**
 * Compute attenuated constraints — takes the minimum (most restrictive)
 * of the parent's and the requested constraints.
 * Pure function.
 */
function attenuateConstraints(
  parent: SintPhysicalConstraints,
  tighten?: Partial<SintPhysicalConstraints>,
): SintPhysicalConstraints {
  if (!tighten) return { ...parent };

  return {
    maxForceNewtons: minOptional(parent.maxForceNewtons, tighten.maxForceNewtons),
    maxVelocityMps: minOptional(parent.maxVelocityMps, tighten.maxVelocityMps),
    maxTorqueNm: minOptional(parent.maxTorqueNm, tighten.maxTorqueNm),
    maxJerkMps3: minOptional(parent.maxJerkMps3, tighten.maxJerkMps3),
    maxAngularVelocityRps: minOptional(parent.maxAngularVelocityRps, tighten.maxAngularVelocityRps),
    contactForceThresholdN: minOptional(parent.contactForceThresholdN, tighten.contactForceThresholdN),
    geofence: parent.geofence ?? tighten.geofence,
    timeWindow: parent.timeWindow, // Cannot widen time window
    maxRepetitions: minOptional(parent.maxRepetitions, tighten.maxRepetitions),
    requiresHumanPresence:
      parent.requiresHumanPresence === true ? true : tighten.requiresHumanPresence,
    rateLimit: parent.rateLimit,
    quorum: parent.quorum,
    consequenceConstraints: attenuateConsequenceConstraints(
      parent.consequenceConstraints,
      tighten.consequenceConstraints,
    ),
    // Scene binding is an identity, not a numeric limit. Tightening other
    // constraints must not drop or replace the parent's contract.
    sceneContractDigest: parent.sceneContractDigest,
  };
}

function attenuateConsequenceConstraints(
  parent: SintPhysicalConstraints["consequenceConstraints"],
  tighten: SintPhysicalConstraints["consequenceConstraints"],
): SintPhysicalConstraints["consequenceConstraints"] {
  if (!parent) return tighten;
  if (!tighten) return parent;
  const order = { reversible: 0, compensatable: 1, irreversible: 2 } as const;
  const parentReversibility = parent.maxReversibility;
  const childReversibility = tighten.maxReversibility;
  const maxReversibility = parentReversibility && childReversibility
    ? (order[parentReversibility] <= order[childReversibility] ? parentReversibility : childReversibility)
    : (childReversibility ?? parentReversibility);
  const parentMoney = parent.maxMonetaryValue;
  const childMoney = tighten.maxMonetaryValue;
  const maxMonetaryValue = parentMoney && childMoney
    ? (parentMoney.currency === childMoney.currency
        ? { amount: Math.min(parentMoney.amount, childMoney.amount), currency: parentMoney.currency }
        : parentMoney)
    : (childMoney ?? parentMoney);
  return {
    maxReversibility,
    maxAffectedEntities: minOptional(parent.maxAffectedEntities, tighten.maxAffectedEntities),
    maxMonetaryValue,
    maxOperationalDurationMs: minOptional(parent.maxOperationalDurationMs, tighten.maxOperationalDurationMs),
    maxPropagationDepth: minOptional(parent.maxPropagationDepth, tighten.maxPropagationDepth),
  };
}

/** Return the smaller of two optional numbers. */
function minOptional(a?: number, b?: number): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function attenuateRegulatedDataPolicy(
  parent: SintRegulatedDataPolicy | undefined,
  tighten: Partial<SintRegulatedDataPolicy> | undefined,
): Result<SintRegulatedDataPolicy | undefined, CapabilityTokenError> {
  if (!tighten) {
    return { ok: true, value: parent ? { ...parent } : undefined };
  }
  if (!parent) {
    return err("INSUFFICIENT_PERMISSIONS");
  }

  const allowedDataClasses = attenuateStringList(
    parent.allowedDataClasses,
    tighten.allowedDataClasses,
  );
  const allowedPurposes = attenuateStringList(
    parent.allowedPurposes,
    tighten.allowedPurposes,
  );
  const approvedProcessors = attenuateStringList(
    parent.approvedProcessors,
    tighten.approvedProcessors,
  );
  const approvedRegions = attenuateStringList(
    parent.approvedRegions,
    tighten.approvedRegions,
  );
  const approvedModels = attenuateStringList(
    parent.approvedModels,
    tighten.approvedModels,
  );
  const allowedContextFields = attenuateStringList(
    parent.allowedContextFields,
    tighten.allowedContextFields,
  );

  if (
    !allowedDataClasses.ok ||
    !allowedPurposes.ok ||
    !approvedProcessors.ok ||
    !approvedRegions.ok ||
    !approvedModels.ok ||
    !allowedContextFields.ok
  ) {
    return err("INSUFFICIENT_PERMISSIONS");
  }

  if (parent.allowFallback === false && tighten.allowFallback === true) {
    return err("INSUFFICIENT_PERMISSIONS");
  }

  return {
    ok: true,
    value: {
      ...parent,
      allowedDataClasses: allowedDataClasses.value,
      allowedPurposes: allowedPurposes.value,
      approvedProcessors: approvedProcessors.value,
      approvedRegions: approvedRegions.value,
      approvedModels: approvedModels.value,
      allowedContextFields: allowedContextFields.value,
      allowFallback: tighten.allowFallback ?? parent.allowFallback,
    },
  };
}

function attenuateStringList(
  parent: readonly string[] | undefined,
  requested: readonly string[] | undefined,
): Result<readonly string[] | undefined, CapabilityTokenError> {
  if (!requested) {
    return { ok: true, value: parent };
  }
  if (!parent) {
    return err("INSUFFICIENT_PERMISSIONS");
  }
  const parentSet = new Set(parent);
  if (!requested.every((value) => parentSet.has(value))) {
    return err("INSUFFICIENT_PERMISSIONS");
  }
  return { ok: true, value: [...requested] };
}

/**
 * Delegate a capability token — create a child token with attenuated permissions.
 *
 * The delegated token:
 * - Can only have a subset of the parent's actions
 * - Can only have tighter (never looser) physical constraints
 * - Must expire at or before the parent's expiry
 * - Increments the delegation depth by 1
 * - Fails if delegation depth would exceed MAX_DELEGATION_DEPTH
 *
 * @param parentToken - The parent token being delegated
 * @param params - Delegation parameters
 * @param delegatorPrivateKey - The delegator's (parent subject's) private key
 * @returns Result containing the new delegated token or an error
 *
 * @example
 * ```ts
 * const result = delegateCapabilityToken(
 *   parentToken,
 *   {
 *     newSubject: "newAgentPubKey...",
 *     restrictActions: ["subscribe"],  // Reduce from ["publish", "subscribe"]
 *     tightenConstraints: { maxVelocityMps: 0.3 },  // Reduce from 0.5
 *   },
 *   delegatorPrivateKey
 * );
 * ```
 */
export function delegateCapabilityToken(
  parentToken: SintCapabilityToken,
  params: DelegationParams,
  delegatorPrivateKey: string,
  crypto?: DelegationCryptoOptions,
): Result<SintCapabilityToken, CapabilityTokenError> {
  // Check delegation depth limit
  const newDepth = parentToken.delegationChain.depth + 1;
  if (newDepth > MAX_DELEGATION_DEPTH) {
    return err("DELEGATION_DEPTH_EXCEEDED");
  }

  // Validate parent token is still valid (signature + expiry)
  const parentValidation = validateCapabilityToken(parentToken, {
    resource: parentToken.resource,
    action: parentToken.actions[0]!,
    cryptoProfileVerifiers: crypto?.cryptoProfileVerifiers,
  });
  if (!parentValidation.ok) {
    return parentValidation;
  }

  const parentProfile = parentToken.cryptoProfile ?? "classic-ed25519";
  if (parentProfile === HYBRID_ED25519_MLDSA65_PROFILE) {
    if (!crypto?.mlDsa65Signer || !crypto.cryptoProfileVerifiers) {
      return err("UNSUPPORTED_CRYPTO_PROFILE");
    }
  } else if (parentProfile !== "classic-ed25519") {
    return err("UNSUPPORTED_CRYPTO_PROFILE");
  }

  // Determine actions — can only be a subset
  const delegatedActions = params.restrictActions
    ? params.restrictActions.filter((a) => parentToken.actions.includes(a))
    : [...parentToken.actions];

  if (delegatedActions.length === 0) {
    return err("INSUFFICIENT_PERMISSIONS");
  }

  // Determine expiry — must be <= parent's expiry
  let expiresAt = parentToken.expiresAt;
  if (params.expiresAt) {
    const requestedExpiry = new Date(params.expiresAt);
    const parentExpiry = new Date(parentToken.expiresAt);
    if (requestedExpiry > parentExpiry) {
      // Cannot extend expiry beyond parent — use parent's expiry
      expiresAt = parentToken.expiresAt;
    } else {
      expiresAt = params.expiresAt;
    }
  }

  // Match trust-chain verification. Without a polygon containment proof,
  // only a first geofence or the unchanged parent boundary is supported.
  const parentFence = parentToken.constraints.geofence;
  const requestedFence = params.tightenConstraints?.geofence;
  if (parentFence && requestedFence && canonicalJsonStringify(parentFence) !== canonicalJsonStringify(requestedFence)) {
    return err("INSUFFICIENT_PERMISSIONS");
  }

  // Attenuate constraints
  const constraints = attenuateConstraints(
    parentToken.constraints,
    params.tightenConstraints,
  );
  const regulatedDataPolicy = attenuateRegulatedDataPolicy(
    parentToken.regulatedDataPolicy,
    params.tightenRegulatedDataPolicy,
  );
  if (!regulatedDataPolicy.ok) {
    return regulatedDataPolicy;
  }

  // Issue the delegated token. Hybrid parents keep the hybrid profile so a
  // child cannot escape the dual-signature requirement.
  return issueCapabilityToken(
    {
      issuer: parentToken.subject, // The delegator becomes the issuer
      subject: params.newSubject,
      resource: parentToken.resource,
      actions: delegatedActions,
      constraints,
      modelConstraints: parentToken.modelConstraints,
      regulatedDataPolicy: regulatedDataPolicy.value,
      attestationRequirements: parentToken.attestationRequirements,
      verifiableComputeRequirements: parentToken.verifiableComputeRequirements,
      executionEnvelope: parentToken.executionEnvelope,
      adaptationPermit: parentToken.adaptationPermit,
      behavioralConstraints: parentToken.behavioralConstraints,
      autonomyPolicy: parentToken.autonomyPolicy,
      humanAuthorityRequirements: parentToken.humanAuthorityRequirements,
      deploymentEnvelope: parentToken.deploymentEnvelope,
      manufacturingEnvelope: parentToken.manufacturingEnvelope,
      hazardousEnergyEnvelope: parentToken.hazardousEnergyEnvelope,
      delegationChain: {
        parentTokenId: parentToken.tokenId,
        depth: newDepth,
        attenuated: true,
      },
      expiresAt,
      revocable: parentToken.revocable,
      revocationEndpoint: parentToken.revocationEndpoint,
      ...(parentProfile === HYBRID_ED25519_MLDSA65_PROFILE
        ? { cryptoProfile: HYBRID_ED25519_MLDSA65_PROFILE }
        : {}),
    },
    delegatorPrivateKey,
    parentProfile === HYBRID_ED25519_MLDSA65_PROFILE
      ? {
          mlDsa65Signer: crypto!.mlDsa65Signer,
          mlDsa65Verifier: crypto!.mlDsa65Verifier,
        }
      : undefined,
  );
}
