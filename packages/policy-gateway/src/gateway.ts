/**
 * SINT Protocol — Policy Gateway.
 *
 * THE SINGLE CHOKE POINT. Every agent action — tool call, ROS 2 topic
 * publish, actuator command, capsule execution — flows through here.
 *
 * No action ever bypasses the Policy Gateway.
 *
 * @module @sint/gate-policy-gateway/gateway
 */

import {
  ApprovalTier,
  RiskTier,
  type PolicyDecision,
  type RateLimitStore,
  type Result,
  type SimulationPreflight,
  type SintCapabilityToken,
  type SintAttestationContext,
  type SintRequest,
  type TierAssignmentRule,
  sintRequestSchema,
  canonicalJsonStringify,
  DEFAULT_APPROVAL_TIMEOUT_MS,
  DEFAULT_FORBIDDEN_COMBOS,
  KINETIC_CAPACITY_EXCEEDED,
  normalizeComboAction,
  parseMcpResource,
  err,
  ok,
  isPointInCorridorPolygon,
  type KineticEnvelopePlugin,
  type KineticTightenedConstraints,
  type SupervisionLevel,
  type SpatialDecisionReceipt,
} from "@pshkv/core";
import {
  hashSha256,
  validateCapabilityToken,
  type CryptoProfileVerifierRegistry,
  type RevocationStore,
} from "@pshkv/gate-capability-tokens";
import { nowISO8601 } from "@pshkv/gate-capability-tokens";
import { PluginFailureScope, type PluginFailureOptions } from "./plugin-failures.js";
import {
  draftSpatialDecisionReceipt,
  freezeSpatialDecisionReceipt,
  mapAdapterSourceFromVerifierRef,
  shouldRecordSpatialReceipt,
  type SpatialReceiptDraft,
} from "./spatial-decision-receipt.js";
import {
  evaluateSpatialCorridorOccupancy,
  findNoGoViolation,
  isFinitePoint,
  resolveSpatialCorridorPolygon,
  staticCorridorVerifierFromCatalog,
} from "./spatial-corridor.js";
import { assignTier, type TierAssignment } from "./tier-assigner.js";
import { checkConstraints, type EnvelopeOverrides } from "./constraint-checker.js";
import { checkForbiddenCombos, type TimedComboAction } from "./forbidden-combos.js";
import type { CircuitBreakerPlugin, CircuitState } from "./circuit-breaker.js";
import type { AgentTrustLevel } from "@pshkv/core";
import type { GoalHijackPlugin } from "./goal-hijack.js";
import type { MemoryIntegrityPlugin } from "./memory-integrity.js";
import type { SupplyChainVerifierPlugin } from "./supply-chain.js";
import type { SafetyPermitPlugin } from "./safety-permit.js";
import {
  MAX_HARDWARE_SAFETY_FUTURE_SKEW_MS,
  MAX_HARDWARE_SAFETY_STALENESS_MS,
  buildSafetyControllerHandshakeEvidence,
  buildSafetyControllerPermitRequest,
  hardwareSafetyDisagreementFields,
  iso8601FromMs,
  type SafetyControllerHandshakeOutcome,
  type SafetyControllerPermitResponse,
} from "./safety-controller-contract.js";
import type { ArgInjectionDetector } from "./arg-injection-detector.js";
import type { RegulatedDataPolicyPlugin } from "./regulated-data-policy.js";
import type { SpatialIntegrityPolicyPlugin } from "./spatial-integrity-policy.js";
import type { HumanAuthorityPolicyPlugin, HumanAuthorityProofResolver } from "./human-authority-policy.js";
import { DefaultHumanAuthorityPolicy } from "./human-authority-policy.js";
import type { DeploymentEnvelopePolicyPlugin, DeploymentEvidenceResolver } from "./deployment-envelope-policy.js";
import { DefaultDeploymentEnvelopePolicy } from "./deployment-envelope-policy.js";
import type { ManufacturingExecutionPolicyPlugin, InspectionReceiptResolver } from "./manufacturing-execution-policy.js";
import { DefaultManufacturingExecutionPolicy } from "./manufacturing-execution-policy.js";
import type { SimulationEvidencePolicyPlugin } from "./simulation-evidence-policy.js";
import { createSimulationPreflight } from "./simulation-evidence-policy.js";
import { verifyTokenTrustChain } from "./token-trust.js";
import {
  decisionForCodeAsPolicyViolation,
  type CodeAsPolicyGuardPlugin,
} from "./code-as-policy-guard.js";

const INDUSTRIAL_DEPLOYMENT_PROFILES = new Set(["warehouse-amr", "industrial-cell"]);

function minDefined(a: number | undefined, b: number | undefined): number | undefined {
  if (a !== undefined && b !== undefined) return Math.min(a, b);
  return a ?? b;
}

/** Tightening-only merge: min of each defined limit. */
function mergeEnvelopeOverrides(
  current: EnvelopeOverrides | undefined,
  next: EnvelopeOverrides,
): EnvelopeOverrides {
  const maxTorqueNm = minDefined(current?.maxTorqueNm, next.maxTorqueNm);
  const maxJerkMps3 = minDefined(current?.maxJerkMps3, next.maxJerkMps3);
  const maxAngularVelocityRps = minDefined(current?.maxAngularVelocityRps, next.maxAngularVelocityRps);
  return {
    maxVelocityMps: minDefined(current?.maxVelocityMps, next.maxVelocityMps),
    maxForceNewtons: minDefined(current?.maxForceNewtons, next.maxForceNewtons),
    ...(maxTorqueNm !== undefined ? { maxTorqueNm } : {}),
    ...(maxJerkMps3 !== undefined ? { maxJerkMps3 } : {}),
    ...(maxAngularVelocityRps !== undefined ? { maxAngularVelocityRps } : {}),
  };
}

function buildEnvelopeBinding(
  token: SintCapabilityToken,
  overrides: EnvelopeOverrides | undefined,
  meta: {
    source: EnvelopeBinding["source"];
    envelopeId?: string;
    evidenceDigest?: string;
    evidenceRefs?: readonly string[];
  },
): EnvelopeBinding | undefined {
  const effective = {
    maxVelocityMps: minDefined(token.constraints.maxVelocityMps, overrides?.maxVelocityMps),
    maxForceNewtons: minDefined(token.constraints.maxForceNewtons, overrides?.maxForceNewtons),
  };
  if (effective.maxVelocityMps === undefined && effective.maxForceNewtons === undefined) {
    return undefined;
  }
  const body = {
    envelopeId: meta.envelopeId ?? (meta.source === "token" ? "token" : meta.source),
    source: meta.source,
    effective,
    evidenceDigest: meta.evidenceDigest,
    evidenceRefs: meta.evidenceRefs ? [...meta.evidenceRefs] : undefined,
  };
  return { ...body, envelopeDigest: hashSha256(canonicalJsonStringify(body)) };
}

function attachEnvelopeBinding(
  decision: PolicyDecision,
  binding: EnvelopeBinding | undefined,
): PolicyDecision {
  if (!binding) return decision;
  return {
    ...decision,
    transformations: {
      ...decision.transformations,
      additionalAuditFields: {
        ...decision.transformations?.additionalAuditFields,
        envelopeBinding: binding,
      },
    },
  };
}
/** Token resolver — looks up a capability token by ID (sync or async). */
export type TokenResolver = (tokenId: string) => SintCapabilityToken | undefined | Promise<SintCapabilityToken | undefined>;

/** Event emitter for ledger integration. */
export type LedgerEmitter = (event: {
  eventType: string;
  agentId: string;
  tokenId?: string;
  payload: Record<string, unknown>;
}) => unknown;

/**
 * Economy plugin hooks for PolicyGateway integration.
 *
 * preIntercept runs before tier assignment — can short-circuit with a deny.
 * postIntercept runs after an allow decision — bills the action.
 */
export interface EconomyPluginHooks {
  /** Called before tier assignment. Return PolicyDecision to short-circuit, undefined to proceed. */
  preIntercept(request: SintRequest): Promise<PolicyDecision | undefined>;
  /** Called after final decision. Used for billing on allow. */
  postIntercept(request: SintRequest, decision: PolicyDecision): Promise<void | import("@pshkv/core").Result<void, string>>;
}

/**
 * Managed-autonomy authority pre-gate.
 *
 * Runs after token resolution/validation but before tier assignment. Returning
 * a decision short-circuits the normal policy pipeline; returning undefined
 * means authority is retained and permission evaluation can proceed.
 */
export interface AutonomySupervisorPlugin {
  preIntercept(
    request: SintRequest,
    token: SintCapabilityToken,
  ): Promise<PolicyDecision | undefined>;
}

/** Policy Gateway configuration. */
/**
 * CSML escalation hook — called after tier assignment to optionally bump the tier.
 * Provided by @sint/avatar's CsmlEscalator. Decoupled via interface to avoid circular dep.
 */
/**
 * Dynamic envelope plugin — environment-adaptive safety constraint tightening.
 *
 * Solves the ROSClaw static-envelope gap: token constraints are fixed at issuance
 * time, but physical safety depends on real-time sensor state (obstacle distance,
 * human proximity, environmental hazards).
 *
 * The plugin receives the request + any physical context and returns tighter limits.
 * Effective limit = min(token.constraint, envelope.limit).
 * Plugin errors deny and are recorded. A configured fallback envelope can
 * bound the action. Explicit fail-open does not widen T2/T3. Static token
 * limits are not an outage fallback.
 *
 * @example
 * // Obstacle at 0.8m → cap velocity to 0.2 m/s regardless of token's 2.0 m/s limit
 * const envelope: DynamicEnvelopePlugin = {
 *   computeEnvelope(request) {
 *     const dist = lidar.nearestObstacleM();
 *     return { maxVelocityMps: dist * REACTION_FACTOR, reason: `obstacle at ${dist}m` };
 *   }
 * };
 */
export interface DynamicEnvelopeResult {
  maxVelocityMps?: number;
  maxForceNewtons?: number;
  reason?: string;
  /** Identifier of the envelope the plugin selected (e.g. "cell-a/fenced"). */
  envelopeId?: string;
  /** Digest over the condition evidence the selection relied on. */
  evidenceDigest?: string;
  /** Ids of the evidence items the selection relied on. */
  evidenceRefs?: readonly string[];
}

export interface DynamicEnvelopePlugin {
  /**
   * Compute environment-aware constraint overrides for this request.
   * All returned limits MUST be ≤ the corresponding token constraint.
   * The gateway enforces min(token, override) — returning a looser value is a no-op.
   */
  computeEnvelope(request: SintRequest): Promise<DynamicEnvelopeResult>;
}

/**
 * What the gateway does when the dynamic envelope plugin throws.
 *
 * - `fail-open`: discard the plugin and use token limits for T0/T1 only.
 *   T2/T3 remains fail-closed because losing a tightening is an effective
 *   widening at the physical execution boundary.
 * - `fallback`: apply `fallback` as a tightening override (safe envelope) and
 *   emit `policy.envelope.fallback`. A physical demotion, not an error.
 * - `deny`: deny with `DYNAMIC_ENVELOPE_UNAVAILABLE`. `fallback` mode without
 *   a `fallback` envelope behaves as `deny`.
 */
export interface DynamicEnvelopeFailurePolicy {
  readonly mode: "fail-open" | "fallback" | "deny";
  readonly fallback?: {
    readonly maxVelocityMps?: number;
    readonly maxForceNewtons?: number;
  };
}

/**
 * Binding between an execution authorization and the exact envelope (and
 * evidence) it was evaluated under. Attached to decisions as
 * `transformations.additionalAuditFields.envelopeBinding` and echoed on the
 * `policy.evaluated` event as `envelopeDigest`.
 */
export interface EnvelopeBinding {
  readonly envelopeId: string;
  /** "token" | "dynamic" | "fallback" — which layer produced the tightest input. */
  readonly source: "token" | "dynamic" | "fallback";
  readonly effective: {
    readonly maxVelocityMps?: number;
    readonly maxForceNewtons?: number;
  };
  readonly evidenceDigest?: string;
  readonly evidenceRefs?: readonly string[];
  /** SHA-256 over canonical {envelopeId, source, effective, evidenceDigest, evidenceRefs}. */
  readonly envelopeDigest: string;
}

export type DynamicEnvelopeFailureMode = "fail-open" | "deny";

/**
 * Corridor verifier hook for spatial mission envelopes.
 *
 * Deployments can bind corridor IDs to signed geometry, route reservations, or
 * map-server lookups outside the gateway. The gateway consumes only measured
 * facts and compares them against the token execution envelope.
 */
export interface SpatialCorridorVerifierPlugin {
  verifyCorridor(
    request: SintRequest,
    token: SintCapabilityToken,
  ): Promise<{
    readonly verified: boolean;
    readonly insideCorridor?: boolean;
    readonly lateralDeviationMeters?: number;
    readonly headingDeviationDeg?: number;
    readonly verifierRef?: string;
    readonly reason?: string;
  }>;
}

export interface CsmlEscalationPlugin {
  /**
   * Evaluate whether this agent's CSML score warrants tier escalation.
   * Returns a decision including the (possibly bumped) resultTier.
   */
  evaluateAgent(agentId: string, assignedTier: ApprovalTier): Promise<{
    readonly escalated: boolean;
    readonly resultTier: ApprovalTier;
    readonly csmlScore: number | null;
    readonly reason: string;
  }>;
}

/**
 * Edge-mode control-plane hooks for split deployments.
 *
 * T0/T1 can be handled locally. T2/T3 escalations must verify central
 * authority availability before continuing.
 */
export interface EdgeControlPlanePlugin {
  /**
   * Gate T2/T3 escalations in edge deployments.
   * Return `allowed: false` to fail-closed while central authority is unavailable.
   */
  checkCentralEscalation(
    request: SintRequest,
    decision: PolicyDecision,
  ): Promise<{ readonly allowed: boolean; readonly reason?: string }> | { readonly allowed: boolean; readonly reason?: string };

  /**
   * Best-effort revocation relay hook used by edge gateways to fan out or
   * reconcile revocations across disconnected peers.
   */
  relayRevocation?(
    event: {
      readonly requestId: string;
      readonly agentId: string;
      readonly tokenId: string;
      readonly reason?: string;
      readonly revokedBy?: string;
    },
  ): Promise<void> | void;

  /**
   * Best-effort evidence replication hook for edge-to-central ledger sync.
   */
  replicateEvidenceEvent?(
    event: {
      readonly eventType: string;
      readonly agentId: string;
      readonly tokenId?: string;
      readonly payload: Record<string, unknown>;
    },
  ): Promise<void> | void;
}

/**
 * Optional verifier hook for verifiable-compute proof metadata.
 *
 * The gateway enforces structural proof requirements itself (presence, type,
 * freshness, hash fields). This hook allows deployments to run backend-specific
 * verification logic (e.g., zkVM receipt verification).
 */
export interface VerifiableComputePlugin {
  verify(
    request: SintRequest,
    token: SintCapabilityToken,
    assignedTier: ApprovalTier,
  ): Promise<{
    readonly verified: boolean;
    readonly reason?: string;
    readonly verifierRef?: string;
  }>;
}

export interface PolicyGatewayConfig extends PluginFailureOptions {
  readonly resolveToken: TokenResolver;
  /**
   * Optional clock in milliseconds since epoch.
   * Hardware safety freshness uses this clock so tests can inject time.
   */
  readonly now?: () => number;
  /** Trusted root issuer keys. Configure this at every deployable gateway boundary. */
  readonly trustedIssuers?: readonly string[];
  /**
   * Fail closed at construction and runtime unless at least one trusted root
   * issuer key is configured in `trustedIssuers`.
   */
  readonly requireTrustedIssuers?: boolean;
  readonly revocationStore?: RevocationStore;
  /**
   * Optional crypto-profile verifiers for hybrid/PQ tokens. Unconfigured
   * mandatory profiles remain fail-closed with UNSUPPORTED_CRYPTO_PROFILE.
   */
  readonly cryptoProfileVerifiers?: CryptoProfileVerifierRegistry;
  /** Trusted, pure quote resolver. Raw request attestation fields are never authority. */
  readonly resolveVerifiedAttestation?: (
    request: SintRequest,
    token: SintCapabilityToken,
  ) => Result<SintAttestationContext, string>;
  readonly emitLedgerEvent?: LedgerEmitter;
  /** Custom resource rules cannot lower built-in MCP or physical-command floors. */
  readonly tierRules?: readonly TierAssignmentRule[];
  readonly getAgentTrustLevel?: (agentId: string) => AgentTrustLevel;
  /** Optional economy plugin for budget/balance/trust enforcement. */
  readonly economyPlugin?: EconomyPluginHooks;
  /**
   * Optional rate-limit store for per-token sliding-window enforcement.
   * When a token carries a `constraints.rateLimit`, calls are counted here.
   */
  readonly rateLimitStore?: RateLimitStore;
  /**
   * Optional CSML escalation plugin (Avatar Layer 5).
   * When provided, called after tier assignment. If the agent's CSML score
   * exceeds θ, the tier is bumped up by 1. Failures deny unless explicitly advisory at T0/T1.
   */
  readonly csmlEscalation?: CsmlEscalationPlugin;
  /**
   * Optional managed-autonomy authority supervisor.
   * When provided, it gates whether the agent still has authority to produce
   * external output before the normal permission pipeline assigns tiers.
   * Fail-closed: supervisor errors deny the request.
   */
  readonly autonomySupervisor?: AutonomySupervisorPlugin;
  /**
   * Optional circuit breaker plugin (ASI10 / EU AI Act Article 14(4)(e)).
   * Provides the operator "stop button" and automatic rogue-agent containment.
   *
   * State machine: CLOSED → OPEN (N denials) → HALF_OPEN (after timeout) → CLOSED
   * Operators can force OPEN via trip() or force CLOSED via reset().
   * CSML anomalous persona auto-trips the circuit.
   * Failures deny and are recorded on the decision and evidence ledger.
   */
  readonly circuitBreaker?: CircuitBreakerPlugin;
  /**
   * Optional dynamic envelope plugin (ROSClaw gap mitigation).
   * When provided, called just before physical constraint checking.
   * Returns environment-adaptive limits that tighten (never loosen) the token's
   * static constraints. Plugin errors deny. A configured fallback envelope is
   * the only outage substitute, and fail-open cannot widen T2/T3.
   */
  readonly dynamicEnvelope?: DynamicEnvelopePlugin;
  /**
   * What to do when `dynamicEnvelope.computeEnvelope()` throws.
   * Unset denies and records the plugin failure. `fallback` applies the
   * configured limits. `deny`, a fallback without limits, and `fail-open`
   * on T2/T3 deny with DYNAMIC_ENVELOPE_UNAVAILABLE.
   */
  readonly dynamicEnvelopeFailurePolicy?: DynamicEnvelopeFailurePolicy;
  /**
   * @deprecated Retained for source compatibility. Prefer dynamicEnvelopeFailurePolicy.
   */
  readonly dynamicEnvelopeFailureMode?: DynamicEnvelopeFailureMode;
  /**
   * Optional spatial corridor verifier for mission envelopes.
   * When a token requires spatial proof and declares deviation/heading limits,
   * absence or failure of this verifier denies the request fail-closed.
   */
  readonly spatialCorridorVerifier?: SpatialCorridorVerifierPlugin;
  /**
   * Optional GeoJSON/local-frame corridor catalog used to resolve occupancy
   * polygons and, when no custom verifier is configured, corridor geometry.
   */
  readonly spatialCorridorCatalog?: Readonly<Record<string, unknown>>;
  /**
   * Optional goal hijack detector (ASI01).
   * Scans request params for prompt injection, role override, escalation
   * attempts, exfil probes, and cross-agent injection. Failures deny by default.
   */
  readonly goalHijackDetector?: GoalHijackPlugin;
  /**
   * Optional memory integrity checker (ASI06).
   * Checks recentActions history for repetition, privilege claims, and
   * history overflow anomalies. High severity → deny; others → warn.
   * Failures deny by default.
   */
  readonly memoryIntegrity?: MemoryIntegrityPlugin;
  /**
   * Optional supply chain verifier (ASI04).
   * Checks model fingerprint, model ID allowlist, and bridge protocol
   * consistency at runtime. High severity → deny. Medium → warn and continue.
   * Failures deny and are recorded on the decision and evidence ledger.
   */
  readonly supplyChainVerifier?: SupplyChainVerifierPlugin;
  /**
   * Optional verifiable-compute proof verifier.
   * Used to validate runtime proof material for high-consequence actions.
   */
  readonly verifiableCompute?: VerifiableComputePlugin;
  /**
   * Optional edge-mode control-plane hooks.
   */
  readonly edgeControlPlane?: EdgeControlPlanePlugin;
  /**
   * Optional async hardware safety permit resolver (Phase 9.3).
   * Resolves hardware safety state from an external source (OPC-UA, PLC REST API,
   * MQTT) before the built-in hardware safety handshake check.
   * Configured plugin state is authoritative; a caller cannot override it.
   * Failures deny and are recorded on the decision and evidence ledger.
   */
  readonly safetyPermit?: SafetyPermitPlugin | undefined;
  /**
   * Optional argument injection detector (ASI05).
   * Recursively scans request.params for shell metacharacters, path traversal,
   * environment variable injection, and code execution patterns.
   * High severity + confidence > 0.5 → deny with ARG_INJECTION_DETECTED.
   * Failures deny and are recorded on the decision and evidence ledger.
   */
  readonly argInjectionDetector?: ArgInjectionDetector;
  /**
   * Optional regulated-data runtime policy hook.
   * Runs after token validation and before tier assignment. Intended for
   * processor, residency, model, and context-minimization checks on requests
   * carrying regulated data metadata. Fail-closed on plugin errors.
   */
  readonly regulatedDataPolicy?: RegulatedDataPolicyPlugin;
  /**
   * Optional human authority policy hook.
   * When omitted, the gateway uses the built-in default policy evaluator.
   */
  readonly humanAuthorityPolicy?: HumanAuthorityPolicyPlugin;
  /** Required by the default gate for tokens carrying human authority requirements. */
  readonly resolveHumanAuthorityProof?: HumanAuthorityProofResolver;
  /**
   * Optional shared deployment-envelope policy hook.
   * When omitted, the gateway uses the built-in default policy evaluator.
   */
  readonly deploymentEnvelopePolicy?: DeploymentEnvelopePolicyPlugin;
  /** Authenticated deployment evidence lookup; required by the default evidence gate. */
  readonly resolveDeploymentEvidence?: DeploymentEvidenceResolver;
  /** Authenticated quality-system lookup; required when inspectionRequired is true. */
  readonly resolveInspectionReceipt?: InspectionReceiptResolver;
  /**
   * Optional manufacturing execution-envelope policy hook.
   * When omitted, the gateway uses the built-in default policy evaluator.
   */
  readonly manufacturingExecutionPolicy?: ManufacturingExecutionPolicyPlugin;
  /**
   * Optional signed predictive-simulation evidence gate.
   * When configured, it runs after token/deployment checks and fails closed.
   */
  readonly simulationEvidencePolicy?: SimulationEvidencePolicyPlugin;
  /**
   * Optional deployment-profile spatial integrity policy.
   * Enforces fresh localization evidence for GPS-denied, underground, or other
   * degraded physical deployments before normal tier assignment.
   * Fail-closed on plugin errors.
   */
  readonly spatialIntegrityPolicy?: SpatialIntegrityPolicyPlugin;
  /**
   * Optional code-as-policy robot-agent guard.
   * Enforces generated-program/skill digest binding, fixed primitive
   * vocabulary, robot identity shape, and trial-loop budgets for agents that
   * write robot control programs. Fail-closed on plugin errors.
   */
  readonly codeAsPolicyGuard?: CodeAsPolicyGuardPlugin;
  /**
   * Optional kinetic-envelope plugin.
   * Omitted means tier assignment is unchanged. `silent_veto` denies with
   * KINETIC_CAPACITY_EXCEEDED. A thrown compute denies with
   * KINETIC_ENVELOPE_UNAVAILABLE. Other supervision levels floor the tier
   * and never lower it.
   */
  readonly kineticEnvelope?: KineticEnvelopePlugin;
}

export interface SimulationPreflightError {
  readonly code:
    | "MALFORMED_REQUEST"
    | "TOKEN_NOT_FOUND"
    | "TOKEN_SUBJECT_MISMATCH"
    | "TOKEN_REVOKED"
    | "TOKEN_INVALID"
    | "SIMULATION_PREFLIGHT_POLICY_ERROR";
  readonly reason: string;
}

/**
 * The Policy Gateway — core interception logic.
 *
 * Every request flows through `intercept()`. The gateway:
 * 1. Validates the request schema
 * 2. Resolves and validates the capability token
 * 3. Checks revocation status
 * 4. Assigns an approval tier
 * 5. Checks forbidden tool combinations
 * 6. Checks physical constraints
 * 7. Returns a PolicyDecision (allow/deny/escalate/transform)
 *
 * @example
 * ```ts
 * const gateway = new PolicyGateway({
 *   resolveToken: (id) => tokenStore.get(id),
 *   revocationStore: revocationStore,
 *   emitLedgerEvent: (event) => ledger.write(event),
 * });
 *
 * const decision = gateway.intercept(request);
 * ```
 */
export class PolicyGateway {
  private readonly config: PolicyGatewayConfig;
  /** Per-agent history spans MCP sessions and tokens, using the gateway clock. */
  private readonly mcpComboHistory = new Map<string, TimedComboAction[]>();
  private readonly comboRetentionMs = Math.max(...DEFAULT_FORBIDDEN_COMBOS.map(combo => combo.windowMs));

  private readonly defaultHumanAuthorityPolicy: DefaultHumanAuthorityPolicy;
  private readonly defaultDeploymentEnvelopePolicy: DefaultDeploymentEnvelopePolicy;
  private readonly defaultManufacturingExecutionPolicy: DefaultManufacturingExecutionPolicy;

  constructor(config: PolicyGatewayConfig) {
    if (config.requireTrustedIssuers && (!config.trustedIssuers || config.trustedIssuers.length === 0)) {
      throw new Error("PolicyGateway: requireTrustedIssuers is enabled but trustedIssuers is missing or empty");
    }
    this.config = config.spatialCorridorCatalog && !config.spatialCorridorVerifier
      ? {
          ...config,
          spatialCorridorVerifier: staticCorridorVerifierFromCatalog(config.spatialCorridorCatalog),
        }
      : config;
    this.defaultHumanAuthorityPolicy = new DefaultHumanAuthorityPolicy(this.config.resolveHumanAuthorityProof);
    this.defaultDeploymentEnvelopePolicy = new DefaultDeploymentEnvelopePolicy(this.config.resolveDeploymentEvidence);
    this.defaultManufacturingExecutionPolicy = new DefaultManufacturingExecutionPolicy(
      this.config.resolveDeploymentEvidence,
      this.config.resolveInspectionReceipt,
    );
  }

  /**
   * Describe the exact effect plan and tier-selected simulation requirement.
   *
   * This method is advisory and can never authorize execution. Clients submit
   * the returned effect plan to an EffectSimulator, attach the signed receipt,
   * and call intercept() for the actual policy decision.
   */
  async preflightSimulation(
    request: SintRequest,
  ): Promise<Result<SimulationPreflight, SimulationPreflightError>> {
    const parsed = sintRequestSchema.safeParse(request);
    if (!parsed.success) {
      return err({ code: "MALFORMED_REQUEST", reason: "Request failed schema validation" });
    }

    const token = await this.config.resolveToken(request.tokenId);
    if (!token) {
      return err({ code: "TOKEN_NOT_FOUND", reason: "Capability token not found" });
    }
    if (token.subject !== request.agentId) {
      return err({
        code: "TOKEN_SUBJECT_MISMATCH",
        reason: "Capability token subject does not match requesting agent identity",
      });
    }
    if (this.config.revocationStore && !this.config.revocationStore.checkRevocation(token.tokenId).ok) {
      return err({ code: "TOKEN_REVOKED", reason: "Capability token has been revoked" });
    }

    if (this.config.trustedIssuers || this.config.requireTrustedIssuers) {
      const trust = await verifyTokenTrustChain(token, this.config.resolveToken,
        this.config.trustedIssuers ?? [], this.config.revocationStore,
        this.config.cryptoProfileVerifiers);
      if (!trust.ok) return err({ code: "TOKEN_INVALID", reason: `Token trust chain failed: ${trust.error}` });
    }

    const tokenValidation = this.validateTokenForRequest(token, request);
    if (!tokenValidation.ok) {
      return err({
        code: "TOKEN_INVALID",
        reason: `Token validation failed: ${tokenValidation.error}`,
      });
    }

    const agentTrustLevel = this.config.getAgentTrustLevel?.(request.agentId);
    let tierAssignment = assignTier(request, { agentTrustLevel, rules: this.config.tierRules });
    if (this.config.csmlEscalation) {
      try {
        const csmlDecision = await this.config.csmlEscalation.evaluateAgent(
          request.agentId,
          tierAssignment.approvalTier,
        );
        if (csmlDecision.escalated) {
          tierAssignment = {
            ...tierAssignment,
            approvalTier: csmlDecision.resultTier,
            escalationReasons: [...tierAssignment.escalationReasons, csmlDecision.reason],
          };
        }
      } catch {
        // Match intercept(): CSML is an additive, fail-open escalation signal.
      }
    }

    try {
      const requirement = this.config.simulationEvidencePolicy?.getRequirement?.(
        request,
        token,
        tierAssignment.approvalTier,
      );
      return ok(createSimulationPreflight(
        request,
        token,
        tierAssignment.approvalTier,
        requirement,
      ));
    } catch {
      return err({
        code: "SIMULATION_PREFLIGHT_POLICY_ERROR",
        reason: "Simulation requirement policy failed during advisory preflight",
      });
    }
  }

  /**
   * Intercept a request and produce a policy decision.
   *
   * This is the ONLY entry point for all agent actions.
   * NOTHING bypasses this method.
   */
  async intercept(request: SintRequest): Promise<PolicyDecision> {
    const parsed = sintRequestSchema.safeParse(request);
    const baseline = parsed.success ? assignTier(parsed.data as SintRequest).approvalTier : ApprovalTier.T3_COMMIT;
    const failures = new PluginFailureScope(request, this.config, baseline);
    const decision = await Promise.resolve().then(() => this.evaluateRequest(request, failures, parsed.success)).then(
      value => value,
      () => failures.unexpected(),
    );
    return failures.finalize(decision,
      this.config.emitLedgerEvent ? event => this.config.emitLedgerEvent!(event) : undefined,
      this.config.edgeControlPlane?.replicateEvidenceEvent
        ? event => this.config.edgeControlPlane!.replicateEvidenceEvent!(event) : undefined,
      this.config.economyPlugin ? async audited => {
        if (audited.action !== "allow") return undefined;
        return failures.check("economy.postIntercept",
          () => this.config.economyPlugin!.postIntercept(request, audited), () => {});
      } : undefined,
    );
  }

  private async evaluateRequest(
    request: SintRequest,
    failures: PluginFailureScope,
    alreadyParsed = false,
  ): Promise<PolicyDecision> {
    const timestamp = nowISO8601();
    const requestId = request.requestId;

    // 1. Validate request schema
    if (!alreadyParsed) {
      const parsed = sintRequestSchema.safeParse(request);
      if (!parsed.success) {
        return this.deny(requestId, timestamp, "MALFORMED_REQUEST", "Request failed schema validation");
      }
    }

    if (request.executionContext?.hardwareSafety?.estopState === "triggered") {
      return this.evaluateHardwareSafetyHandshake(request, ApprovalTier.T3_COMMIT,
        requestId, timestamp, request.agentId, request.tokenId, failures)!;
    }

    // 1a. ASI01 Goal Hijack detection — scan params for prompt injection / semantic override
    if (this.config.goalHijackDetector) {
      const goalHijackFailure = await failures.check("goalHijack.analyze", () => this.config.goalHijackDetector!.analyze(
          request.params,
          request.resource,
          request.action,
        ), hijackResult => {
        if (hijackResult.hijackDetected && hijackResult.confidence >= 0.6) {
          failures.emit("agent.goal.hijack_detected", request.agentId, request.tokenId, {
            confidence: hijackResult.confidence,
            patterns: hijackResult.patterns,
            reason: hijackResult.reason,
          });
          return this.deny(requestId, timestamp, "GOAL_HIJACK",
            hijackResult.reason ?? "Goal hijack attempt detected in request params");
        }
      });
      if (goalHijackFailure) return goalHijackFailure;
    }

    // 1b-pre. ASI06 Memory Integrity check — detect poisoned history
    if (this.config.memoryIntegrity) {
      const memoryFailure = await failures.check("memoryIntegrity.check", () => this.config.memoryIntegrity!.check(request), memResult => {
        if (memResult.poisoned) {
          if (memResult.severity === "high") {
            failures.emit("agent.memory.integrity_violation", request.agentId, request.tokenId, {
              anomalies: memResult.anomalies,
              severity: memResult.severity,
            });
            return this.deny(requestId, timestamp, "MEMORY_POISONING",
              `Memory integrity violation (high severity): ${memResult.anomalies.join("; ")}`);
          } else {
            // Medium / low: warn but allow
            failures.emit("agent.memory.integrity_warning", request.agentId, request.tokenId, {
              anomalies: memResult.anomalies,
              severity: memResult.severity,
            });
          }
        }
      });
      if (memoryFailure) return memoryFailure;
    }

    // 1b. Circuit breaker check (ASI10 / EU AI Act Art. 14(4)(e) stop button)
    // Checked after schema validation (so we have agentId) but before any other work.
    // OPEN → instant deny. HALF_OPEN → allow probe through, record result.
    let circuitState: CircuitState = "CLOSED";
    if (this.config.circuitBreaker) {
      const circuitStateFailure = await failures.check("circuitBreaker.getState", () => this.config.circuitBreaker!.getState(request.agentId), value => {
        circuitState = value;
        if (circuitState === "OPEN") {
          failures.emit("agent.circuit.blocked", request.agentId, request.tokenId, {
            circuitState,
          });
          return this.deny(requestId, timestamp, "CIRCUIT_OPEN",
            "Agent circuit is OPEN — all actions blocked. Operator reset required.");
        }
      });
      if (circuitStateFailure) return circuitStateFailure;
    }

    // 2. Resolve the capability token
    const resolvedToken = await failures.run("token.resolve", () => this.config.resolveToken(request.tokenId));
    if (!resolvedToken.ok) return failures.deny(resolvedToken.error);
    const token = resolvedToken.value;
    if (!token) {
      return this.deny(requestId, timestamp, "TOKEN_NOT_FOUND", "Capability token not found");
    }

    // 2a. Bind token subject to the requesting agent identity.
    // Prevents cross-agent token replay when a valid token ID is leaked.
    if (token.subject !== request.agentId) {
      return this.deny(
        requestId,
        timestamp,
        "TOKEN_SUBJECT_MISMATCH",
        "Capability token subject does not match requesting agent identity",
      );
    }

    if (this.config.trustedIssuers || this.config.requireTrustedIssuers) {
      const trustCheck = await failures.run("token.trustChain", async () => ({ trust:
        await verifyTokenTrustChain(token, this.config.resolveToken,
          this.config.trustedIssuers ?? [], this.config.revocationStore,
          this.config.cryptoProfileVerifiers) }));
      if (!trustCheck.ok) return failures.deny(trustCheck.error);
      if (!trustCheck.value.trust.ok) {
        return this.deny(requestId, timestamp, trustCheck.value.trust.error,
          `Token trust chain failed: ${trustCheck.value.trust.error}`);
      }
    }

    // 3. Check revocation status
    if (this.config.revocationStore) {
      const revocationCheck = await failures.run("revocation.check", () => this.config.revocationStore!.checkRevocation(token.tokenId));
      if (!revocationCheck.ok) return failures.deny(revocationCheck.error);
      const revocationResult = revocationCheck.value;
      if (!revocationResult.ok) {
        const record = await failures.run("revocation.record", () => this.config.revocationStore!.getRevocationRecord(token.tokenId));
        // Revocation remains authoritative even if optional explanatory metadata is unavailable.
        const revocationRecord = record.ok ? record.value : undefined;
        if (this.config.edgeControlPlane?.relayRevocation) {
          await failures.run("edge.relayRevocation", () => this.config.edgeControlPlane!.relayRevocation!({
            requestId, agentId: request.agentId, tokenId: token.tokenId,
            reason: revocationRecord?.reason, revokedBy: revocationRecord?.revokedBy,
          }));
        }
        const decision = this.deny(
          requestId,
          timestamp,
          "TOKEN_REVOKED",
          "Capability token has been revoked",
        );
        failures.emit("policy.evaluated", request.agentId, request.tokenId, {
          decision: decision.action,
          tier: decision.assignedTier,
          risk: decision.assignedRisk,
          policyViolated: "TOKEN_REVOKED",
        });
        return decision;
      }
    }

    // 3b. Verify the requesting agent is the token's subject (ASI03: identity abuse)
    if (token.subject !== request.agentId) {
      return this.deny(
        requestId,
        timestamp,
        "TOKEN_SUBJECT_MISMATCH",
        `Token subject does not match requesting agent — possible stolen-token attack`,
      );
    }

    // 4. Validate the capability token (signature, expiry, permissions, constraints)
    const tokenValidation = this.validateTokenForRequest(token, request);
    if (!tokenValidation.ok) {
      const decision = this.deny(
        requestId,
        timestamp,
        tokenValidation.error,
        `Token validation failed: ${tokenValidation.error}`,
      );
      failures.emit("policy.evaluated", request.agentId, request.tokenId, {
        decision: decision.action,
        tier: decision.assignedTier,
        risk: decision.assignedRisk,
        policyViolated: tokenValidation.error,
      });
      return decision;
    }

    // These signed contracts are schema foundations only in this release.
    // Never silently ignore an authority restriction without an enforcement path.
    if (token.hazardousEnergyEnvelope !== undefined) {
      return this.deny(requestId, timestamp, "HAZARDOUS_ENERGY_ENFORCEMENT_UNAVAILABLE",
        "Hazardous-energy execution requires an enforcement integration that is not supported in this release");
    }
    if (token.adaptationPermit !== undefined) {
      return this.deny(requestId, timestamp, "VLA_ADAPTATION_ENFORCEMENT_UNAVAILABLE",
        "Online adaptation requires an enforcement integration that is not supported in this release");
    }

    // A token may bind execution authority to an approved training lineage.
    // Record only immutable digests; raw demonstrations and biometric data stay
    // in the customer-controlled data plane.
    if (token.modelConstraints?.datasetDigest !== undefined) {
      failures.emit("vla.lineage.verified", request.agentId, request.tokenId, {
        datasetDigest: token.modelConstraints.datasetDigest,
        trainingRecipeDigest: token.modelConstraints.trainingRecipeDigest,
        checkpointDigest: token.modelConstraints.checkpointDigest,
        promotionEvidenceDigest: token.modelConstraints.promotionEvidenceDigest,
        rollbackCheckpointDigest: token.modelConstraints.rollbackCheckpointDigest,
      });
    }

    // 4a-human. Human authority proof gate.
    // Tokens can require a bound human proof before any other policy logic runs.
    // This gate is fail-closed and uses the built-in policy evaluator by default.
    // Skip the default evaluator when the token carries no human-authority
    // requirements; a configured plugin still runs on every request.
    if (this.config.humanAuthorityPolicy || token.humanAuthorityRequirements) {
      const humanAuthorityPolicy = this.config.humanAuthorityPolicy ?? this.defaultHumanAuthorityPolicy;
      const humanAuthorityFailure = await failures.check("humanAuthority.evaluate", () => humanAuthorityPolicy.evaluate(
          request,
          token,
          { requestId, timestamp },
        ), humanDecision => {
        if (humanDecision) {
          failures.emit("policy.evaluated", request.agentId, request.tokenId, {
            decision: humanDecision.action,
            tier: humanDecision.assignedTier,
            risk: humanDecision.assignedRisk,
            source: "human_authority_policy",
            policyViolated: humanDecision.denial?.policyViolated,
          });
          return humanDecision;
        }
      });
      if (humanAuthorityFailure) return humanAuthorityFailure;
    }

    // 4a-deploy. Shared deployment envelope checks.
    // This layer enforces freshness and context-binding for deployment packs
    // before vertical-specific policies run.
    if (this.config.deploymentEnvelopePolicy || token.deploymentEnvelope) {
      const deploymentEnvelopePolicy =
        this.config.deploymentEnvelopePolicy ?? this.defaultDeploymentEnvelopePolicy;
      const deploymentFailure = await failures.check("deploymentEnvelope.evaluate", () =>
        deploymentEnvelopePolicy.evaluate(request, token, { requestId, timestamp }), decision => decision);
      if (deploymentFailure) return deploymentFailure;
    }

    // Shared evidence requirements also apply to manufacturing envelopes.
    if (this.config.manufacturingExecutionPolicy || token.manufacturingEnvelope) {
      const manufacturingExecutionPolicy = this.config.manufacturingExecutionPolicy
        ?? this.defaultManufacturingExecutionPolicy;
      const manufacturingFailure = await failures.check("manufacturingExecution.evaluate", () =>
        manufacturingExecutionPolicy.evaluate(request, token, { requestId, timestamp }), decision => decision);
      if (manufacturingFailure) return manufacturingFailure;
    }

    // 4a-spatial. Deployment-profile spatial integrity policy.
    // Token execution envelopes handle per-token spatial proof. This hook
    // handles deployment-wide GPS-denied/degraded-perception requirements.
    if (this.config.spatialIntegrityPolicy) {
      const spatialIntegrityFailure = await failures.check("spatialIntegrity.evaluate", () => this.config.spatialIntegrityPolicy!.evaluate(
          request,
          token,
          { requestId, timestamp },
        ), spatialDecision => {
        if (spatialDecision) {
          this.recordSpatialReceipt(failures, request, token, undefined, true);
          failures.emit("policy.evaluated", request.agentId, request.tokenId, {
            decision: spatialDecision.action,
            tier: spatialDecision.assignedTier,
            risk: spatialDecision.assignedRisk,
            source: "spatial_integrity_policy",
            policyViolated: spatialDecision.denial?.policyViolated,
            escalationReason: spatialDecision.escalation?.reason,
          });
          return spatialDecision;
        }
      });
      if (spatialIntegrityFailure) return spatialIntegrityFailure;
    }

    // 4a-code. Code-as-policy robot-agent guard.
    // Generated robot programs and learned skill-library updates must be bound
    // to stable digests and fixed primitive contracts before actuation.
    if (this.config.codeAsPolicyGuard) {
      const codeGuardFailure = await failures.check("codeAsPolicy.verify", () => this.config.codeAsPolicyGuard!.verify(request, token), guardResult => {
        if (!guardResult.verified) {
          failures.emit("robot.code_policy.guard_violation", request.agentId, request.tokenId, {
            violations: guardResult.violations,
            severity: guardResult.severity,
            programRef: guardResult.metadata?.programRef,
            skillRef: guardResult.metadata?.skillRef,
            primitiveSetRef: guardResult.metadata?.primitiveSetRef,
          });
          return decisionForCodeAsPolicyViolation(request, guardResult);
        }
      });
      if (codeGuardFailure) return codeGuardFailure;
    }

    // 4a-pre. Regulated-data runtime policy.
    // Evaluates processor/model/region/context metadata after token validation
    // but before tier assignment so unsafe data paths never execute.
    if (this.config.regulatedDataPolicy) {
      const regulatedDataFailure = await failures.check("regulatedData.evaluate", () => this.config.regulatedDataPolicy!.evaluate(
          request,
          token,
          { requestId, timestamp },
        ), regulatedDecision => {
        if (regulatedDecision) {
          failures.emit("policy.evaluated", request.agentId, request.tokenId, {
            decision: regulatedDecision.action,
            tier: regulatedDecision.assignedTier,
            risk: regulatedDecision.assignedRisk,
            source: "regulated_data_policy",
            policyViolated: regulatedDecision.denial?.policyViolated,
            transformations: regulatedDecision.transformations,
          });
          return regulatedDecision;
        }
      });
      if (regulatedDataFailure) return regulatedDataFailure;
    }

    // 4a. Managed-autonomy authority pre-gate.
    // This is orthogonal to permission: first check whether the agent still has
    // authority to emit external output, then let the normal tier/token pipeline
    // decide whether the specific action is permitted.
    if (this.config.autonomySupervisor) {
      const autonomyFailure = await failures.check("autonomy.preIntercept", () => this.config.autonomySupervisor!.preIntercept(
          request,
          token,
        ), autonomyDecision => {
        if (autonomyDecision) {
          failures.emit("policy.evaluated", request.agentId, request.tokenId, {
            decision: autonomyDecision.action,
            tier: autonomyDecision.assignedTier,
            risk: autonomyDecision.assignedRisk,
            source: "autonomy_supervisor",
          });
          return autonomyDecision;
        }
      });
      if (autonomyFailure) return autonomyFailure;
    }

    // 4d. Execution envelope corridor checks (optional, additive guardrail).
    if (token.executionEnvelope?.corridorId) {
      const reqCorridor = request.executionContext?.preapprovedCorridor;
      if (!reqCorridor || reqCorridor.corridorId !== token.executionEnvelope.corridorId) {
        this.recordSpatialReceipt(failures, request, token);
        return this.deny(
          requestId,
          timestamp,
          "CONSTRAINT_VIOLATION",
          `Missing or mismatched preapproved corridor (expected ${token.executionEnvelope.corridorId})`,
        );
      }
      const tokenExp = token.executionEnvelope.expiresAt
        ? new Date(token.executionEnvelope.expiresAt).getTime()
        : undefined;
      const reqExp = new Date(reqCorridor.expiresAt).getTime();
      if (Number.isFinite(reqExp) && reqExp <= Date.now()) {
        this.recordSpatialReceipt(failures, request, token);
        return this.deny(
          requestId,
          timestamp,
          "CONSTRAINT_VIOLATION",
          "Preapproved corridor has expired",
        );
      }
      if (tokenExp !== undefined && Number.isFinite(tokenExp) && reqExp > tokenExp) {
        this.recordSpatialReceipt(failures, request, token);
        return this.deny(
          requestId,
          timestamp,
          "CONSTRAINT_VIOLATION",
          "Preapproved corridor exceeds token execution envelope expiry",
        );
      }
    }

    const spatialMissionDecision = await this.evaluateSpatialMissionEnvelope(
      request,
      token,
      requestId,
      timestamp,
      failures,
    );
    if (shouldRecordSpatialReceipt(request, token) && !failures.getSpatialReceipt()) {
      this.recordSpatialReceipt(failures, request, token);
    }
    if (spatialMissionDecision) {
      return spatialMissionDecision;
    }

    const vlaDecision = this.evaluateVlaEnvelope(request, token, requestId, timestamp);
    if (vlaDecision) {
      return vlaDecision;
    }

    if (token.constraints.rateLimit && !this.config.rateLimitStore) {
      return failures.missing("rateLimit.increment");
    }

    // 4b. Rate-limit check (per-token sliding window)
    if (this.config.rateLimitStore && token.constraints.rateLimit) {
      const { maxCalls, windowMs } = token.constraints.rateLimit;
      const bucket = Math.floor(Date.now() / windowMs);
      const key = `sint:rate:${token.tokenId}:${bucket}`;
      const rateLimitFailure = await failures.check("rateLimit.increment", () => this.config.rateLimitStore!.increment(key, windowMs), async count => {
        if (count > maxCalls) {
          if (this.config.circuitBreaker) {
            await failures.check("circuitBreaker.recordDenial", () => this.config.circuitBreaker!.recordDenial(
                request.agentId, "RATE_LIMIT_EXCEEDED",
              ), newState => {
              if (newState === "OPEN") {
                failures.emit("agent.circuit.opened", request.agentId, request.tokenId, {
                  triggeredBy: "RATE_LIMIT_EXCEEDED",
                  previousState: circuitState as string,
                });
              }
            });
          }
          return this.deny(requestId, timestamp, "RATE_LIMIT_EXCEEDED",
            `Token rate limit exceeded: ${count}/${maxCalls} calls in ${windowMs}ms window`);
        }
      });
      if (rateLimitFailure) return rateLimitFailure;
    }

    // 4c. Economy pre-intercept (budget, balance, trust checks)
    if (this.config.economyPlugin) {
      const economyFailure = await failures.check("economy.preIntercept", () => this.config.economyPlugin!.preIntercept(request), economyDecision => {
        if (economyDecision) {
          // Economy plugin short-circuits — emit and return
          failures.emit("policy.evaluated", request.agentId, request.tokenId, {
            decision: economyDecision.action,
            tier: economyDecision.assignedTier,
            risk: economyDecision.assignedRisk,
            source: "economy_plugin",
          });
          return economyDecision;
        }
      });
      if (economyFailure) return economyFailure;
    }

    // 4e. ASI04 Supply chain verification — model fingerprint, ID allowlist, bridge protocol
    if (this.config.supplyChainVerifier) {
      const supplyChainFailure = await failures.check("supplyChain.verify", () => this.config.supplyChainVerifier!.verify(request, token), scResult => {
        if (!scResult.verified) {
          if (scResult.severity === "high") {
            failures.emit("agent.supply_chain.violation", request.agentId, request.tokenId, {
              violations: scResult.violations,
              severity: scResult.severity,
            });
            return this.deny(requestId, timestamp, "SUPPLY_CHAIN_VIOLATION",
              `Supply chain violation: ${scResult.violations.join("; ")}`);
          } else if (scResult.severity === "medium") {
            // Medium: emit warning but continue
            failures.emit("agent.supply_chain.warning", request.agentId, request.tokenId, {
              violations: scResult.violations,
              severity: scResult.severity,
            });
          }
          // Low: no action needed
        }
      });
      if (supplyChainFailure) return supplyChainFailure;
    }

    // 5. Assign approval tier
    let agentTrustLevel: AgentTrustLevel | undefined;
    if (this.config.getAgentTrustLevel) {
      const trust = await failures.run("agentTrust.get", () => this.config.getAgentTrustLevel!(request.agentId));
      if (!trust.ok) return failures.deny(trust.error);
      agentTrustLevel = trust.value;
    }
    let supervision: SupervisionLevel | undefined;
    let kineticTightened: KineticTightenedConstraints | undefined;
    if (this.config.kineticEnvelope) {
      const kineticFailure = await failures.check(
        "kineticEnvelope.compute",
        () => this.config.kineticEnvelope!.computeEnvelope(request),
        envelope => {
          if (envelope.supervision === "silent_veto") {
            return this.deny(
              requestId,
              timestamp,
              KINETIC_CAPACITY_EXCEEDED,
              "Kinetic envelope capacity exceeded",
            );
          }
          supervision = envelope.supervision;
          kineticTightened = envelope.tightenedConstraints;
        },
      );
      if (kineticFailure) return kineticFailure;
    }
    let tierAssignment = assignTier(request, {
      agentTrustLevel,
      rules: this.config.tierRules,
      supervision,
    });

    // 5b. CSML escalation (Avatar Layer 5) — bump tier if agent's safety score exceeds θ
    if (this.config.csmlEscalation) {
      const csmlFailure = await failures.check("csml.evaluateAgent", () => this.config.csmlEscalation!.evaluateAgent(
          request.agentId,
          tierAssignment.approvalTier,
        ), async csmlDecision => {
        const orderedTiers = [ApprovalTier.T0_OBSERVE, ApprovalTier.T1_PREPARE, ApprovalTier.T2_ACT, ApprovalTier.T3_COMMIT];
        if (orderedTiers.indexOf(csmlDecision.resultTier) < orderedTiers.indexOf(tierAssignment.approvalTier)) {
          return failures.invalid("csml.evaluateAgent");
        }
        if (csmlDecision.escalated && csmlDecision.resultTier !== tierAssignment.approvalTier) {
          // Emit escalation event before mutating tier
          failures.emit("avatar.csml.escalated", request.agentId, request.tokenId, {
            baseTier: tierAssignment.approvalTier,
            resultTier: csmlDecision.resultTier,
            csmlScore: csmlDecision.csmlScore,
            reason: csmlDecision.reason,
          });
          tierAssignment = {
            ...tierAssignment,
            approvalTier: csmlDecision.resultTier,
            escalationReasons: [
              ...tierAssignment.escalationReasons,
              `CSML escalation: ${csmlDecision.reason}`,
            ],
          };
        }

        // 5c. CSML anomalous persona → auto-trip circuit breaker (ASI10)
        // If CSML reports "anomalous" (safety events detected), trip immediately.
        if (
          this.config.circuitBreaker &&
          csmlDecision.reason.toLowerCase().includes("anomalous")
        ) {
          const tripFailure = await failures.check("circuitBreaker.trip", () => this.config.circuitBreaker!.trip(
              request.agentId,
              `CSML anomalous persona: ${csmlDecision.reason}`,
            ), () => {
            failures.emit("agent.circuit.opened", request.agentId, request.tokenId, {
              triggeredBy: "CSML_ANOMALOUS",
              csmlScore: csmlDecision.csmlScore,
              reason: csmlDecision.reason,
            });
            return this.deny(requestId, timestamp, "CIRCUIT_OPEN", "CSML anomaly tripped the circuit; current execution is blocked");
          });
          if (tripFailure) return tripFailure;
        }
      });
      if (csmlFailure) return csmlFailure;
    }

    // 5c-sim. Tier-aware signed predictive-simulation evidence gate.
    // This runs after base assignment and CSML escalation so evidence depth is
    // selected from the final consequence tier. A valid receipt is evidence
    // only; normal gateway authorization and approval still continue.
    if (this.config.simulationEvidencePolicy) {
      let simulationEnforcementMode: "enforce" | "shadow" = "enforce";
      try {
        const requestedSimulationEnforcementMode = this.config.simulationEvidencePolicy.getEnforcementMode?.(
          request,
          token,
          tierAssignment.approvalTier,
        ) ?? "enforce";
        // Shadow is a calibration state for T1 only. The gateway clamps this
        // invariant even when a custom policy plugin is misconfigured.
        simulationEnforcementMode = requestedSimulationEnforcementMode === "shadow"
          && tierAssignment.approvalTier === ApprovalTier.T1_PREPARE
          ? "shadow"
          : "enforce";
        const simulationDecision = await this.config.simulationEvidencePolicy.evaluate(
          request,
          token,
          tierAssignment.approvalTier,
          { requestId, timestamp },
        );
        if (simulationDecision) {
          failures.emit("simulation.receipt.rejected", request.agentId, request.tokenId, {
            receiptId: request.executionContext?.simulationEvidence?.receiptId,
            evidenceGrade: request.executionContext?.simulationEvidence?.evidenceGrade,
            assignedTier: tierAssignment.approvalTier,
            policyViolated: simulationDecision.denial?.policyViolated,
            enforcementMode: simulationEnforcementMode,
          });
          if (simulationEnforcementMode === "enforce") {
            failures.emit("policy.evaluated", request.agentId, request.tokenId, {
              decision: simulationDecision.action,
              tier: simulationDecision.assignedTier,
              risk: simulationDecision.assignedRisk,
              source: "simulation_evidence_policy",
              assignedTier: tierAssignment.approvalTier,
              policyViolated: simulationDecision.denial?.policyViolated,
            });
            return simulationDecision;
          }
          if (simulationDecision.denial?.policyViolated === "SIMULATION_MODEL_GAP") {
            return {
              requestId,
              timestamp,
              action: "escalate",
              escalation: {
                requiredTier: tierAssignment.approvalTier,
                reason: "Unsupported phenomena require human review",
                timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
                fallbackAction: "deny",
              },
              assignedTier: tierAssignment.approvalTier,
              assignedRisk: tierAssignment.riskTier,
            };
          }
        }
        if (!simulationDecision && request.executionContext?.simulationEvidence) {
          failures.emit("simulation.receipt.verified", request.agentId, request.tokenId, {
            receiptId: request.executionContext.simulationEvidence.receiptId,
            evidenceGrade: request.executionContext.simulationEvidence.evidenceGrade,
            requestDigest: request.executionContext.simulationEvidence.requestDigest,
            effectPlanDigest: request.executionContext.simulationEvidence.effectPlanDigest,
            artifactDigest: request.executionContext.simulationEvidence.artifactDigest,
            assignedTier: tierAssignment.approvalTier,
            enforcementMode: simulationEnforcementMode,
          });
        }
        if (simulationEnforcementMode === "shadow") {
          const uncertainty = request.executionContext?.simulationEvidence?.worldSnapshot?.uncertainty;
          if (typeof uncertainty === "number" && Number.isFinite(uncertainty) && uncertainty > 0) {
            return {
              requestId,
              timestamp,
              action: "escalate",
              escalation: {
                requiredTier: tierAssignment.approvalTier,
                reason: "Uncertainty requires human review",
                timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
                fallbackAction: "deny",
              },
              assignedTier: tierAssignment.approvalTier,
              assignedRisk: tierAssignment.riskTier,
            };
          }
          const predictedClearance = request.executionContext?.simulationEvidence?.result?.minClearanceMeters;
          const observedClearance = request.physicalContext?.nearestObstacleMeters;
          if (
            typeof predictedClearance === "number"
            && Number.isFinite(predictedClearance)
            && typeof observedClearance === "number"
            && Number.isFinite(observedClearance)
            && observedClearance < predictedClearance
          ) {
            failures.emit("simulation.execution.drift_detected", request.agentId, request.tokenId, {
              receiptId: request.executionContext?.simulationEvidence?.receiptId,
              measurement: "clearance",
              predictedClearanceMeters: predictedClearance,
              observedClearanceMeters: observedClearance,
              enforcementMode: simulationEnforcementMode,
            });
            return {
              requestId,
              timestamp,
              action: "escalate",
              escalation: {
                requiredTier: tierAssignment.approvalTier,
                reason: "Observed clearance is below predicted clearance",
                timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
                fallbackAction: "deny",
              },
              assignedTier: tierAssignment.approvalTier,
              assignedRisk: tierAssignment.riskTier,
            };
          }
          const predictedForce = request.executionContext?.simulationEvidence?.result?.maxForceNewtons;
          const observedForce = request.physicalContext?.currentContactForceNewtons;
          if (
            typeof predictedForce === "number"
            && Number.isFinite(predictedForce)
            && typeof observedForce === "number"
            && Number.isFinite(observedForce)
            && observedForce > predictedForce
          ) {
            failures.emit("simulation.execution.drift_detected", request.agentId, request.tokenId, {
              receiptId: request.executionContext?.simulationEvidence?.receiptId,
              measurement: "force",
              predictedForceNewtons: predictedForce,
              observedForceNewtons: observedForce,
              enforcementMode: simulationEnforcementMode,
            });
            return {
              requestId,
              timestamp,
              action: "escalate",
              escalation: {
                requiredTier: tierAssignment.approvalTier,
                reason: "Observed force exceeds predicted force",
                timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
                fallbackAction: "deny",
              },
              assignedTier: tierAssignment.approvalTier,
              assignedRisk: tierAssignment.riskTier,
            };
          }
          const predictedDuration = request.executionContext?.simulationEvidence?.result?.maxDurationMs;
          const observedDuration = request.consequenceContext?.operationalDurationMs;
          if (
            typeof predictedDuration === "number"
            && Number.isFinite(predictedDuration)
            && typeof observedDuration === "number"
            && Number.isFinite(observedDuration)
            && observedDuration > predictedDuration
          ) {
            failures.emit("simulation.execution.drift_detected", request.agentId, request.tokenId, {
              receiptId: request.executionContext?.simulationEvidence?.receiptId,
              measurement: "duration",
              predictedDurationMs: predictedDuration,
              observedDurationMs: observedDuration,
              enforcementMode: simulationEnforcementMode,
            });
            return {
              requestId,
              timestamp,
              action: "escalate",
              escalation: {
                requiredTier: tierAssignment.approvalTier,
                reason: "Observed duration exceeds predicted duration",
                timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
                fallbackAction: "deny",
              },
              assignedTier: tierAssignment.approvalTier,
              assignedRisk: tierAssignment.riskTier,
            };
          }
          const predictedCollisions = request.executionContext?.simulationEvidence?.result?.collisions;
          const observedCollisions = request.physicalContext?.observedCollisions;
          if (
            typeof predictedCollisions === "number"
            && Number.isFinite(predictedCollisions)
            && typeof observedCollisions === "number"
            && Number.isFinite(observedCollisions)
            && observedCollisions > predictedCollisions
          ) {
            failures.emit("simulation.execution.drift_detected", request.agentId, request.tokenId, {
              receiptId: request.executionContext?.simulationEvidence?.receiptId,
              measurement: "collisions",
              predictedCollisions,
              observedCollisions,
              enforcementMode: simulationEnforcementMode,
            });
            return {
              requestId,
              timestamp,
              action: "escalate",
              escalation: {
                requiredTier: tierAssignment.approvalTier,
                reason: "Observed collisions exceed predicted collisions",
                timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
                fallbackAction: "deny",
              },
              assignedTier: tierAssignment.approvalTier,
              assignedRisk: tierAssignment.riskTier,
            };
          }
          const predictedControllerPermitsMotion = request.executionContext?.simulationEvidence?.result?.controllerPermitsMotion;
          const observedPermit = request.executionContext?.hardwareSafety?.permitState;
          const observedControllerPermitsMotion = observedPermit === "granted"
            ? true
            : observedPermit === "denied" || observedPermit === "unknown" || observedPermit === "stale"
              ? false
              : undefined;
          if (
            typeof predictedControllerPermitsMotion === "boolean"
            && typeof observedControllerPermitsMotion === "boolean"
            && observedControllerPermitsMotion !== predictedControllerPermitsMotion
          ) {
            failures.emit("simulation.execution.drift_detected", request.agentId, request.tokenId, {
              receiptId: request.executionContext?.simulationEvidence?.receiptId,
              measurement: "controller",
              predictedControllerPermitsMotion,
              observedControllerPermitsMotion,
              enforcementMode: simulationEnforcementMode,
            });
            return {
              requestId,
              timestamp,
              action: "escalate",
              escalation: {
                requiredTier: tierAssignment.approvalTier,
                reason: "Observed controller outcome disagrees with predicted controller outcome",
                timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
                fallbackAction: "deny",
              },
              assignedTier: tierAssignment.approvalTier,
              assignedRisk: tierAssignment.riskTier,
            };
          }
          const calibrationError = request.executionContext?.simulationEvidence?.simulator?.calibrationError;
          const confidenceThreshold = request.executionContext?.simulationEvidence?.simulator?.confidenceThreshold;
          if (
            typeof calibrationError === "number"
            && Number.isFinite(calibrationError)
            && typeof confidenceThreshold === "number"
            && Number.isFinite(confidenceThreshold)
            && calibrationError > confidenceThreshold
          ) {
            return {
              requestId,
              timestamp,
              action: "escalate",
              escalation: {
                requiredTier: tierAssignment.approvalTier,
                reason: "Calibration error exceeds confidence threshold",
                timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
                fallbackAction: "deny",
              },
              assignedTier: tierAssignment.approvalTier,
              assignedRisk: tierAssignment.riskTier,
            };
          }
        }
      } catch {
        if (simulationEnforcementMode === "shadow") {
          failures.emit("simulation.receipt.rejected", request.agentId, request.tokenId, {
            receiptId: request.executionContext?.simulationEvidence?.receiptId,
            evidenceGrade: request.executionContext?.simulationEvidence?.evidenceGrade,
            assignedTier: tierAssignment.approvalTier,
            policyViolated: "SIMULATION_EVIDENCE_POLICY_ERROR",
            enforcementMode: simulationEnforcementMode,
          });
        } else {
          return this.deny(
            requestId,
            timestamp,
            "SIMULATION_EVIDENCE_POLICY_ERROR",
            "Simulation evidence policy failed closed after tier assignment",
          );
        }
      }
    }

    // 5f-pre. SafetyPermitPlugin — resolve external hardware safety state before built-in check
    let currentRequest = request; // mutable local for SafetyPermitPlugin merge
    const assertedHardwareSafety = request.executionContext?.hardwareSafety;
    const permitRequestedAt = iso8601FromMs(this.nowMs());
    let permitResponse: SafetyControllerPermitResponse | undefined;
    if (this.config.safetyPermit) {
      buildSafetyControllerPermitRequest(
        currentRequest,
        tierAssignment.approvalTier,
        permitRequestedAt,
      );
      const permitFailure = await failures.check("safetyPermit.resolve", () => this.config.safetyPermit!.resolvePermit(currentRequest), permitResult => {
        if (!permitResult) return;
        permitResponse = permitResult;
        if (permitResult.requestId !== undefined && permitResult.requestId !== currentRequest.requestId) {
          failures.setHardwareSafetyHandshake(buildSafetyControllerHandshakeEvidence({
            requestId: currentRequest.requestId,
            assignedTier: tierAssignment.approvalTier,
            outcome: "malformed",
            response: permitResult,
            requestedAt: permitRequestedAt,
            nowMs: this.nowMs(),
            policyViolated: "HARDWARE_PERMIT_MALFORMED",
          }));
          return this.deny(
            requestId,
            timestamp,
            "HARDWARE_PERMIT_MALFORMED",
            "Safety-controller response requestId does not match the intercepted request",
          );
        }
        const disagreementFields = hardwareSafetyDisagreementFields(assertedHardwareSafety, permitResult);
        currentRequest = {
          ...currentRequest,
          executionContext: {
            ...currentRequest.executionContext,
            hardwareSafety: {
              permitState: permitResult.permitState,
              ...(permitResult.interlockState !== undefined && { interlockState: permitResult.interlockState }),
              ...(permitResult.estopState !== undefined && { estopState: permitResult.estopState }),
              ...(permitResult.controllerId !== undefined && { controllerId: permitResult.controllerId }),
              observedAt: permitResult.observedAt,
            },
          },
        };
        const pluginEstop = permitResult.estopState === "triggered";
        if (disagreementFields.length > 0 && !pluginEstop) {
          failures.emit("safety.hardware.permit.denied", currentRequest.agentId, currentRequest.tokenId, {
            anomalyType: "hardware_permit_disagreement",
            severity: "high",
            disagreementFields,
            assertedPermitState: assertedHardwareSafety?.permitState,
            controllerPermitState: permitResult.permitState,
          });
          failures.setHardwareSafetyHandshake(buildSafetyControllerHandshakeEvidence({
            requestId: currentRequest.requestId,
            assignedTier: tierAssignment.approvalTier,
            outcome: "disagreement",
            ...(assertedHardwareSafety !== undefined ? { safety: assertedHardwareSafety } : {}),
            response: permitResult,
            requestedAt: permitRequestedAt,
            nowMs: this.nowMs(),
            policyViolated: "HARDWARE_PERMIT_DISAGREEMENT",
            disagreementFields,
          }));
          return this.deny(
            requestId,
            timestamp,
            "HARDWARE_PERMIT_DISAGREEMENT",
            `Caller-asserted hardware safety disagrees with the controller response (${disagreementFields.join(", ")})`,
          );
        }
      });
      if (permitFailure) {
        if (!failures.getHardwareSafetyHandshake()) {
          const failure = failures.failures.find(entry => entry.seat === "safetyPermit.resolve");
          const outcome: SafetyControllerHandshakeOutcome =
            failure?.kind === "timeout" ? "timeout"
              : failure?.kind === "invalid_result" ? "malformed"
                : "unavailable";
          failures.setHardwareSafetyHandshake(buildSafetyControllerHandshakeEvidence({
            requestId: currentRequest.requestId,
            assignedTier: tierAssignment.approvalTier,
            outcome,
            ...(assertedHardwareSafety !== undefined ? { safety: assertedHardwareSafety } : {}),
            requestedAt: permitRequestedAt,
            nowMs: this.nowMs(),
            policyViolated: permitFailure.denial?.policyViolated ?? "POLICY_PLUGIN_UNAVAILABLE",
          }));
        }
        return permitFailure;
      }
    }

    // 5f. Hardware safety-controller handshake checks.
    const hardwareSafetyDecision = this.evaluateHardwareSafetyHandshake(
      currentRequest,
      tierAssignment.approvalTier,
      requestId,
      timestamp,
      currentRequest.agentId,
      currentRequest.tokenId,
      failures,
      permitRequestedAt,
      permitResponse,
    );
    if (hardwareSafetyDecision) {
      return hardwareSafetyDecision;
    }

    // 5d. Tier-gated attestation requirement checks.
    const requiredTiers = token.attestationRequirements?.requireForTiers;
    if (requiredTiers && requiredTiers.includes(tierAssignment.approvalTier)) {
      const verified = this.config.resolveVerifiedAttestation?.(request, token);
      if (!verified?.ok || verified.value.grade === undefined) {
        return this.deny(
          requestId,
          timestamp,
          "CONSTRAINT_VIOLATION",
          `Verified attestation is required for tier ${tierAssignment.approvalTier}`,
        );
      }
    }

    // 5e. Tier-gated verifiable compute proof checks.
    const vc = token.verifiableComputeRequirements;
    if (vc) {
      const shouldEnforce =
        vc.requireForTiers === undefined
        || vc.requireForTiers.length === 0
        || vc.requireForTiers.includes(tierAssignment.approvalTier);

      if (shouldEnforce) {
        const proof = request.executionContext?.verifiableCompute;
        if (!proof?.proofType || !proof.proofRef || !proof.proofHash) {
          return this.deny(
            requestId,
            timestamp,
            "CONSTRAINT_VIOLATION",
            `Verifiable compute proof metadata is required for tier ${tierAssignment.approvalTier}`,
          );
        }
        if (vc.allowedProofTypes?.length && !vc.allowedProofTypes.includes(proof.proofType)) {
          return this.deny(
            requestId,
            timestamp,
            "CONSTRAINT_VIOLATION",
            `Proof type ${proof.proofType} is not allowed for this token`,
          );
        }
        if (vc.verifierRefs?.length && (!proof.verifierRef || !vc.verifierRefs.includes(proof.verifierRef))) {
          return this.deny(
            requestId,
            timestamp,
            "CONSTRAINT_VIOLATION",
            "Verifier reference is missing or not allowlisted for this token",
          );
        }
        if (vc.requirePublicInputsHash && !proof.publicInputsHash) {
          return this.deny(
            requestId,
            timestamp,
            "CONSTRAINT_VIOLATION",
            "Verifiable compute proof is missing required publicInputsHash",
          );
        }
        if (vc.maxProofAgeMs !== undefined) {
          if (!proof.generatedAt) {
            return this.deny(
              requestId,
              timestamp,
              "CONSTRAINT_VIOLATION",
              "Verifiable compute proof is missing generatedAt for freshness checks",
            );
          }
          const generatedAt = new Date(proof.generatedAt).getTime();
          if (!Number.isFinite(generatedAt) || Date.now() - generatedAt > vc.maxProofAgeMs) {
            return this.deny(
              requestId,
              timestamp,
              "CONSTRAINT_VIOLATION",
              "Verifiable compute proof exceeded maxProofAgeMs",
            );
          }
        }
        if (this.config.verifiableCompute) {
          const computeProofFailure = await failures.check("verifiableCompute.verify", () => this.config.verifiableCompute!.verify(
              request,
              token,
              tierAssignment.approvalTier,
            ), verification => {
            if (!verification.verified) {
              return this.deny(
                requestId,
                timestamp,
                "CONSTRAINT_VIOLATION",
                verification.reason ?? "Verifiable compute proof verification failed",
              );
            }
            failures.emit("verifiable.compute.verified", request.agentId, request.tokenId, {
              tier: tierAssignment.approvalTier,
              proofType: proof.proofType,
              proofRef: proof.proofRef,
              verifierRef: verification.verifierRef ?? proof.verifierRef,
            });
          });
          if (computeProofFailure) return computeProofFailure;
        } else {
          return this.deny(
            requestId,
            timestamp,
            "VERIFIABLE_COMPUTE_VERIFIER_REQUIRED",
            "Verifiable compute proof required but no verifier plugin configured",
          );
        }
      }
    }

    // 6b. Argument injection detection (ASI05: code execution via parameter injection)
    if (this.config.argInjectionDetector) {
      const argumentFailure = await failures.check("argInjection.analyze", () => this.config.argInjectionDetector!.analyze(request.params, request.resource), injResult => {
        if (injResult.detected && injResult.severity === "high") {
          failures.emit("agent.arg.injection_detected", request.agentId, request.tokenId, {
            patterns: injResult.patterns,
            confidence: injResult.confidence,
          });
          return this.deny(requestId, timestamp, "ARG_INJECTION_DETECTED",
            `Argument injection pattern detected: ${injResult.patterns.join(", ")}`);
        }
      });
      if (argumentFailure) return argumentFailure;
    }

    // 6c. Compute effective safety envelope (token execution envelope + dynamic envelope).
    let envelopeOverrides: EnvelopeOverrides | undefined =
      token.executionEnvelope?.maxVelocityMps !== undefined
      || token.executionEnvelope?.maxForceNewtons !== undefined
        ? {
            maxVelocityMps: token.executionEnvelope.maxVelocityMps,
            maxForceNewtons: token.executionEnvelope.maxForceNewtons,
          }
        : undefined;

    // 6d. Dynamic envelope can tighten the existing envelope further.
    let envelopeSource: EnvelopeBinding["source"] = "token";
    let envelopeId: string | undefined;
    let envelopeEvidenceDigest: string | undefined;
    let envelopeEvidenceRefs: readonly string[] | undefined;
    if (this.config.dynamicEnvelope) {
      let thrown: string | undefined;
      const computed = await failures.run("dynamicEnvelope.compute", async () => {
        try {
          return await this.config.dynamicEnvelope!.computeEnvelope(request);
        } catch (cause) {
          thrown = cause instanceof Error ? cause.message : String(cause);
          throw cause;
        }
      });
      if (computed.ok) {
      const envelope = computed.value;
        if (envelope.maxVelocityMps !== undefined || envelope.maxForceNewtons !== undefined) {
          envelopeOverrides = mergeEnvelopeOverrides(envelopeOverrides, envelope);
          envelopeSource = "dynamic";
          envelopeId = envelope.envelopeId;
          envelopeEvidenceDigest = envelope.evidenceDigest;
          envelopeEvidenceRefs = envelope.evidenceRefs;
          if (envelope.reason) {
            failures.emit("policy.envelope.applied", request.agentId, request.tokenId, {
              maxVelocityMps: envelope.maxVelocityMps,
              maxForceNewtons: envelope.maxForceNewtons,
              reason: envelope.reason,
              envelopeId: envelope.envelopeId,
              evidenceDigest: envelope.evidenceDigest,
              evidenceRefs: envelope.evidenceRefs,
            });
          }
        }
      } else {
        const tier = tierAssignment.approvalTier;
        const highConsequence = tier === "T2_act" || tier === "T3_commit";
        const configuredPolicy = this.config.dynamicEnvelopeFailurePolicy;
        const fault = thrown ?? computed.error.kind;
        if (configuredPolicy?.mode === "fallback" && configuredPolicy.fallback) {
          envelopeOverrides = mergeEnvelopeOverrides(envelopeOverrides, configuredPolicy.fallback);
          envelopeSource = "fallback";
          envelopeId = "fallback";
          failures.emit("policy.envelope.fallback", request.agentId, request.tokenId, {
            mode: "fallback",
            error: fault,
            maxVelocityMps: configuredPolicy.fallback.maxVelocityMps,
            maxForceNewtons: configuredPolicy.fallback.maxForceNewtons,
          });
        } else if (
          configuredPolicy?.mode === "deny"
          || (configuredPolicy?.mode === "fallback" && !configuredPolicy.fallback)
          || (configuredPolicy?.mode === "fail-open" && highConsequence)
          || (configuredPolicy === undefined && highConsequence)
        ) {
          failures.emit("policy.envelope.fallback", request.agentId, request.tokenId, {
            mode: "deny",
            error: computed.error.kind,
          });
          return this.deny(
            requestId,
            timestamp,
            "DYNAMIC_ENVELOPE_UNAVAILABLE",
            `Dynamic envelope unavailable (${computed.error.kind}); fail-closed`,
          );
        } else if (configuredPolicy?.mode === "fail-open") {
          // Explicit fail-open is limited to T0/T1. The fault stays on the decision.
        } else {
          return failures.deny(computed.error);
        }
      }

    }

    const tightened = kineticTightened;
    if (
      tightened !== undefined
      && (tightened.maxVelocityMps !== undefined
        || tightened.maxForceNewtons !== undefined
        || tightened.maxTorqueNm !== undefined
        || tightened.maxJerkMps3 !== undefined
        || tightened.maxAngularVelocityRps !== undefined)
    ) {
      envelopeOverrides = mergeEnvelopeOverrides(envelopeOverrides, {
        maxVelocityMps: tightened.maxVelocityMps,
        maxForceNewtons: tightened.maxForceNewtons,
        maxTorqueNm: tightened.maxTorqueNm,
        maxJerkMps3: tightened.maxJerkMps3,
        maxAngularVelocityRps: tightened.maxAngularVelocityRps,
      });
    }

    if (tightened?.jointLimits || tightened?.proximityMinMeters !== undefined) {
      envelopeOverrides = {
        ...envelopeOverrides,
        jointLimits: tightened.jointLimits,
        proximityMinMeters: tightened.proximityMinMeters,
      };
    }

    // 6e. Bind the effective envelope (min of token constraints and overrides)
    // so the authorization names exactly what it was evaluated under.
    const envelopeBinding = buildEnvelopeBinding(token, envelopeOverrides, {
      source: envelopeSource,
      envelopeId,
      evidenceDigest: envelopeEvidenceDigest,
      evidenceRefs: envelopeEvidenceRefs,
    });

    // 7. Enforce physical limits and both sets of consequence ceilings.
    const constraintResult = checkConstraints(token, request, envelopeOverrides, tightened?.consequenceConstraints);
    if (!constraintResult.ok) {
      const violations = constraintResult.error;
      return attachEnvelopeBinding(
        this.deny(
          requestId,
          timestamp,
          "CONSTRAINT_VIOLATION",
          violations.map((v) => v.message).join("; "),
        ),
        envelopeBinding,
      );
    }

    // 7b. Canonical tool semantics and gateway-owned history prevent MCP naming
    // mismatches and client omission of recentActions from bypassing combinations.
    const comboNow = Date.now();
    const isMcp = parseMcpResource(request.resource) !== undefined;
    const comboAction = normalizeComboAction(request.action, isMcp ? request.resource : undefined);
    const recordedHistory = isMcp
      ? (this.mcpComboHistory.get(request.agentId) ?? []).filter(event => comboNow - event.timestampMs <= this.comboRetentionMs)
      : [];
    if (isMcp) {
      // Sweep expired agents as well as the active agent to bound idle retention.
      for (const [agentId, events] of this.mcpComboHistory) {
        if (!events.length || comboNow - events[events.length - 1]!.timestampMs > this.comboRetentionMs) {
          this.mcpComboHistory.delete(agentId);
        }
      }
      this.mcpComboHistory.set(request.agentId, recordedHistory);
      if (recordedHistory.length >= 1024) {
        return this.deny(requestId, timestamp, "COMBO_HISTORY_CAPACITY", "MCP action history capacity reached; wait for the sequence window to expire");
      }
    }
    const comboCheck = checkForbiddenCombos(
      [...recordedHistory, ...(request.recentActions ?? [])], comboAction, DEFAULT_FORBIDDEN_COMBOS, comboNow,
    );
    const recordComboAction = () => {
      if (isMcp && DEFAULT_FORBIDDEN_COMBOS.some(combo => combo.sequence.includes(comboAction))) {
        recordedHistory.push({ action: comboAction, timestampMs: comboNow });
        this.mcpComboHistory.set(request.agentId, recordedHistory);
      }
    };
    if (comboCheck.triggered && comboCheck.requiredTier) {
      const tiers = [ApprovalTier.T0_OBSERVE, ApprovalTier.T1_PREPARE, ApprovalTier.T2_ACT, ApprovalTier.T3_COMMIT];
      const risks = [RiskTier.T0_READ, RiskTier.T1_WRITE_LOW, RiskTier.T2_STATEFUL, RiskTier.T3_IRREVERSIBLE];
      const index = Math.max(tiers.indexOf(comboCheck.requiredTier), tiers.indexOf(tierAssignment.approvalTier));
      tierAssignment = {
        approvalTier: tiers[index]!,
        riskTier: risks[index]!,
        escalationReasons: [...tierAssignment.escalationReasons, `Forbidden combination detected: ${comboCheck.matchedCombo?.reason}`],
      };
    }

    // Server restrictions can only narrow gateway authorization. Check the
    // consequence ceiling even when a call would otherwise require approval.
    if (isMcp && request.mcpPolicy) {
      const tiers = [ApprovalTier.T0_OBSERVE, ApprovalTier.T1_PREPARE, ApprovalTier.T2_ACT, ApprovalTier.T3_COMMIT];
      const maxTier = request.mcpPolicy.maxTier;
      if (maxTier && tiers.indexOf(tierAssignment.approvalTier) > tiers.indexOf(maxTier)) {
        return this.deny(requestId, timestamp, "MCP_SERVER_TIER_CEILING", `MCP server policy restricts to ${maxTier}; tool requires ${tierAssignment.approvalTier}`);
      }
    }

    // 8. Determine action based on tier
    let decision = this.decideBytier(
      requestId,
      timestamp,
      tierAssignment,
    );

    // Approval policy changes the decision, not the operation's consequence tier.
    if (isMcp && request.mcpPolicy?.requireApproval && decision.action === "allow"
      && decision.assignedTier !== ApprovalTier.T0_OBSERVE) {
      decision = {
        ...decision,
        action: "escalate",
        escalation: {
          requiredTier: decision.assignedTier,
          reason: "MCP server requires human approval for non-observe actions",
          timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
          fallbackAction: "deny",
        },
      };
    }

    // Include escalated attempts: they may execute after human approval outside
    // this call. Requests rejected before tier evaluation never enter history.
    if (decision.action === "allow" || decision.action === "escalate") recordComboAction();

    // 8a. Attach token-defined approval quorum to escalations.
    decision = this.attachApprovalQuorum(decision, token);

    // 8ab. Bind the authorization to the exact envelope it was evaluated under.
    decision = attachEnvelopeBinding(decision, envelopeBinding);

    // 8aa. Edge mode: T2/T3 escalations fail-closed when central approval is unavailable.
    if (decision.action === "escalate" && this.config.edgeControlPlane) {
      const edgeFailure = await failures.check("edge.checkCentralEscalation", () => this.config.edgeControlPlane!.checkCentralEscalation(request, decision), gate => {
        if (!gate.allowed) {
          return this.deny(
            requestId,
            timestamp,
            "EDGE_CENTRAL_UNAVAILABLE",
            gate.reason ?? "Edge mode requires central approval plane for T2/T3 escalation",
          );
        }
      });
      if (edgeFailure) return edgeFailure;
    }

    // A failed state transition cannot silently authorize execution.
    if (this.config.circuitBreaker && decision.action === "allow") {
      const failed = await failures.check("circuitBreaker.recordSuccess",
        () => this.config.circuitBreaker!.recordSuccess(request.agentId), newState => {
          if (newState === "OPEN") return this.deny(requestId, timestamp, "CIRCUIT_OPEN", "Circuit opened before authorization completed");
          if (circuitState === "HALF_OPEN" && newState === "CLOSED") {
            failures.emit("agent.circuit.closed", request.agentId, request.tokenId, { recoveredFrom: "HALF_OPEN" });
          }
        });
      if (failed) return failed;
    } else if (this.config.circuitBreaker && decision.action === "deny") {
      await failures.check("circuitBreaker.recordDenial",
        () => this.config.circuitBreaker!.recordDenial(request.agentId, decision.denial?.policyViolated ?? "POLICY_VIOLATION"),
        newState => { if (newState === "OPEN") failures.emit("agent.circuit.opened", request.agentId, request.tokenId, { previousState: circuitState }); });
    }

    // 9. Emit ledger event
    failures.emit("policy.evaluated", request.agentId, request.tokenId, {
      decision: decision.action,
      tier: decision.assignedTier,
      risk: decision.assignedRisk,
      ...(envelopeBinding ? { envelopeDigest: envelopeBinding.envelopeDigest } : {}),
    });

    // Billing runs only after primary audit acknowledgement in finalize().

    return decision;
  }

  /**
   * Back-compat alias for older bridge code.
   * Prefer `intercept()` in new code.
   */
  async evaluatePolicy(request: SintRequest): Promise<PolicyDecision> {
    return this.intercept(request);
  }

  /** Shared capability validation used by advisory preflight and interception. */
  private validateTokenForRequest(
    token: SintCapabilityToken,
    request: SintRequest,
  ): ReturnType<typeof validateCapabilityToken> {
    const attestation = token.attestationRequirements && this.config.resolveVerifiedAttestation
      ? this.config.resolveVerifiedAttestation(request, token)
      : undefined;
    if (attestation && !attestation.ok) return err("CONSTRAINT_VIOLATION");
    return validateCapabilityToken(token, {
      resource: request.resource,
      action: request.action,
      cryptoProfileVerifiers: this.config.cryptoProfileVerifiers,
      modelContext: {
        modelId: request.executionContext?.model?.modelId,
        modelVersion: request.executionContext?.model?.modelVersion,
        modelFingerprintHash: request.executionContext?.model?.modelFingerprintHash,
        checkpointDigest: request.executionContext?.model?.checkpointDigest,
        policyConfigDigest: request.executionContext?.model?.policyConfigDigest,
        normalizationDigest: request.executionContext?.model?.normalizationDigest,
        actionTransformDigest: request.executionContext?.model?.actionTransformDigest,
        actionSpaceDigest: request.executionContext?.model?.actionSpaceDigest,
        embodimentId: request.executionContext?.model?.embodimentId,
        calibrationDigest: request.executionContext?.model?.calibrationDigest,
        sensorLayoutDigest: request.executionContext?.model?.sensorLayoutDigest,
        datasetDigest: request.executionContext?.model?.datasetDigest,
        trainingRecipeDigest: request.executionContext?.model?.trainingRecipeDigest,
        promotionEvidenceDigest: request.executionContext?.model?.promotionEvidenceDigest,
        rollbackCheckpointDigest: request.executionContext?.model?.rollbackCheckpointDigest,
        attestationGrade: attestation?.ok ? attestation.value.grade : undefined,
        teeBackend: attestation?.ok ? attestation.value.teeBackend : undefined,
        verifiableComputeProofType: request.executionContext?.verifiableCompute?.proofType,
        verifiableComputeProofRef: request.executionContext?.verifiableCompute?.proofRef,
        verifiableComputeProofHash: request.executionContext?.verifiableCompute?.proofHash,
        verifiableComputePublicInputsHash: request.executionContext?.verifiableCompute?.publicInputsHash,
        verifiableComputeGeneratedAt: request.executionContext?.verifiableCompute?.generatedAt,
        verifiableComputeVerifierRef: request.executionContext?.verifiableCompute?.verifierRef,
      },
      physicalContext: request.physicalContext
        ? {
            commandedForceNewtons: request.physicalContext.currentForceNewtons,
            commandedVelocityMps: request.physicalContext.currentVelocityMps,
            humanPresenceDetected: request.physicalContext.humanDetected,
            position: request.physicalContext.currentPosition
              ? {
                  x: request.physicalContext.currentPosition.x,
                  y: request.physicalContext.currentPosition.y,
                }
              : undefined,
          }
        : undefined,
    });
  }

  /**
   * Make a decision based on the assigned tier.
   */
  private decideBytier(
    requestId: string,
    timestamp: string,
    tierAssignment: TierAssignment,
  ): PolicyDecision {
    const { approvalTier, riskTier, escalationReasons } = tierAssignment;

    switch (approvalTier as string) {
      case "T0_observe":
      case "T1_prepare":
        // Auto-approve with audit
        return {
          requestId,
          timestamp,
          action: "allow",
          assignedTier: approvalTier,
          assignedRisk: riskTier,
        };

      case "T2_act":
        // Requires review — escalate
        return {
          requestId,
          timestamp,
          action: "escalate",
          escalation: {
            requiredTier: approvalTier,
            reason: escalationReasons.length > 0
              ? escalationReasons.join("; ")
              : "Action requires human review (T2_act)",
            timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
            fallbackAction: "deny",
          },
          assignedTier: approvalTier,
          assignedRisk: riskTier,
        };

      case "T3_commit":
        // Requires explicit human approval
        return {
          requestId,
          timestamp,
          action: "escalate",
          escalation: {
            requiredTier: approvalTier,
            reason: escalationReasons.length > 0
              ? escalationReasons.join("; ")
              : "Irreversible action requires explicit human approval (T3_commit)",
            timeoutMs: DEFAULT_APPROVAL_TIMEOUT_MS,
            fallbackAction: "safe-stop",
          },
          assignedTier: approvalTier,
          assignedRisk: riskTier,
        };

      default:
        return this.deny(requestId, timestamp, "UNKNOWN_TIER", `Unknown tier: ${approvalTier}`);
    }
  }

  private deny(
    requestId: string,
    timestamp: string,
    policyViolated: string,
    reason: string,
  ): PolicyDecision {
    return {
      requestId,
      timestamp,
      action: "deny",
      denial: { reason, policyViolated },
      assignedTier: "T3_commit" as ApprovalTier,
      assignedRisk: "T3_irreversible" as any,
    };
  }

  private attachApprovalQuorum(
    decision: PolicyDecision,
    token: SintCapabilityToken,
  ): PolicyDecision {
    const quorum = token.constraints.quorum;
    if (!quorum || decision.action !== "escalate" || !decision.escalation) {
      return decision;
    }
    return {
      ...decision,
      escalation: {
        ...decision.escalation,
        approvalQuorum: {
          required: quorum.required,
          authorized: [...quorum.authorized],
        },
      },
    };
  }

  private recordSpatialReceipt(
    failures: PluginFailureScope,
    request: SintRequest,
    token: SintCapabilityToken,
    patch?: (draft: SpatialReceiptDraft) => void,
    force = false,
  ): SpatialDecisionReceipt | undefined {
    if (!force && !shouldRecordSpatialReceipt(request, token) && !failures.getSpatialReceipt()) {
      return undefined;
    }
    const current = failures.getSpatialReceipt();
    const draft: SpatialReceiptDraft = current
      ? {
          missionClass: current.missionClass,
          corridorId: current.corridorId,
          lastVerifiedZone: current.lastVerifiedZone,
          localizationSource: current.localizationSource,
          pose: current.pose ? { ...current.pose } : undefined,
          headingDeg: current.headingDeg,
          localizationObservedAt: current.localizationObservedAt,
          localizationAgeMs: current.localizationAgeMs,
          localizationConfidence: current.localizationConfidence,
          frameId: current.frameId,
          occupancy: current.occupancy,
          noGo: current.noGo,
          spacing: current.spacing,
          corridor: current.corridor,
        }
      : draftSpatialDecisionReceipt(request, token);
    patch?.(draft);
    const receipt = freezeSpatialDecisionReceipt(draft);
    failures.setSpatialReceipt(receipt);
    return receipt;
  }

  private spatialEventPayload(
    failures: PluginFailureScope,
    payload: Record<string, unknown>,
  ): Record<string, unknown> {
    const receipt = failures.getSpatialReceipt();
    return receipt ? { ...payload, spatialReceipt: receipt } : payload;
  }

  private async evaluateSpatialMissionEnvelope(
    request: SintRequest,
    token: SintCapabilityToken,
    requestId: string,
    timestamp: string,
    failures: PluginFailureScope,
  ): Promise<PolicyDecision | undefined> {
    const envelope = token.executionEnvelope;
    if (!envelope) {
      return undefined;
    }

    if (shouldRecordSpatialReceipt(request, token)) {
      this.recordSpatialReceipt(failures, request, token);
    }

    const corridor = request.executionContext?.preapprovedCorridor;
    if (envelope.missionType && corridor?.missionType !== envelope.missionType) {
      this.recordSpatialReceipt(failures, request, token);
      return this.deny(
        requestId,
        timestamp,
        "CONSTRAINT_VIOLATION",
        `Mission type ${corridor?.missionType ?? "missing"} does not match token envelope mission ${envelope.missionType}`,
      );
    }

    const occupancyRequired =
      envelope.maxRobotsPerZone !== undefined
      || envelope.minConvoySpacingMeters !== undefined;
    const noGoRequired = (envelope.noGoZones?.length ?? 0) > 0;
    const spatialRequired = envelope.requiresSpatialProof === true || occupancyRequired || noGoRequired;

    if (!spatialRequired) {
      return undefined;
    }

    const physical = request.physicalContext;
    if (!physical?.currentPosition) {
      this.recordSpatialReceipt(failures, request, token);
      return this.deny(
        requestId,
        timestamp,
        "SPATIAL_PROOF_REQUIRED",
        "Spatial proof requires currentPosition evidence",
      );
    }

    if (!isFinitePoint(physical.currentPosition)) {
      this.recordSpatialReceipt(failures, request, token);
      return this.deny(
        requestId,
        timestamp,
        "SPATIAL_PROOF_INVALID",
        "Spatial proof currentPosition must contain finite coordinates",
      );
    }

    if (
      physical.currentHeadingDeg !== undefined
      && !Number.isFinite(physical.currentHeadingDeg)
    ) {
      this.recordSpatialReceipt(failures, request, token);
      return this.deny(
        requestId,
        timestamp,
        "SPATIAL_PROOF_INVALID",
        "Spatial proof currentHeadingDeg must be a finite heading",
      );
    }

    if (
      physical.localizationConfidence !== undefined
      && (
        !Number.isFinite(physical.localizationConfidence)
        || physical.localizationConfidence < 0
        || physical.localizationConfidence > 1
      )
    ) {
      this.recordSpatialReceipt(failures, request, token);
      return this.deny(
        requestId,
        timestamp,
        "SPATIAL_PROOF_INVALID",
        "Spatial proof localizationConfidence must be a finite value in [0, 1]",
      );
    }

    if (envelope.frameId && physical.frameId !== envelope.frameId) {
      this.recordSpatialReceipt(failures, request, token);
      return this.deny(
        requestId,
        timestamp,
        "SPATIAL_FRAME_MISMATCH",
        `Spatial proof frame ${physical.frameId ?? "missing"} does not match token envelope frame ${envelope.frameId}`,
      );
    }

    if (envelope.minLocalizationConfidence !== undefined) {
      const confidence = physical.localizationConfidence;
      if (confidence === undefined || confidence < envelope.minLocalizationConfidence) {
        this.recordSpatialReceipt(failures, request, token);
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CONFIDENCE_LOW",
          `Localization confidence ${confidence ?? "missing"} is below required ${envelope.minLocalizationConfidence}`,
        );
      }
    }

    if (envelope.maxLocalizationAgeMs !== undefined) {
      if (!physical.localizationObservedAt) {
        this.recordSpatialReceipt(failures, request, token);
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_PROOF_STALE",
          "Spatial proof is missing localizationObservedAt for freshness checks",
        );
      }
      const observedAtMs = new Date(physical.localizationObservedAt).getTime();
      if (!Number.isFinite(observedAtMs) || Date.now() - observedAtMs > envelope.maxLocalizationAgeMs) {
        this.recordSpatialReceipt(failures, request, token);
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_PROOF_STALE",
          `Spatial proof exceeded maxLocalizationAgeMs ${envelope.maxLocalizationAgeMs}`,
        );
      }
    } else if (physical.localizationObservedAt !== undefined) {
      const observedAtMs = new Date(physical.localizationObservedAt).getTime();
      if (!Number.isFinite(observedAtMs)) {
        this.recordSpatialReceipt(failures, request, token);
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_PROOF_INVALID",
          "Spatial proof localizationObservedAt is invalid",
        );
      }
    }

    if (noGoRequired) {
      const violatedZone = findNoGoViolation(
        { x: physical.currentPosition.x, y: physical.currentPosition.y },
        envelope.noGoZones ?? [],
      );
      if (violatedZone) {
        const violatedZoneIndex = (envelope.noGoZones ?? []).indexOf(violatedZone);
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.noGo = {
            outcome: "failed",
            ...(violatedZoneIndex >= 0 ? { violatedZoneIndex } : {}),
          };
          draft.lastVerifiedZone = violatedZoneIndex >= 0 ? `no-go:${violatedZoneIndex}` : "no-go";
        });
        failures.emit("policy.spatial.corridor_violation", request.agentId, request.tokenId, this.spatialEventPayload(failures, {
          corridorId: envelope.corridorId,
          missionType: envelope.missionType,
          reason: "position inside no-go zone",
          noGoZone: violatedZone,
        }));
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_NO_GO_ZONE",
          "Position is inside a token no-go zone",
        );
      }
      this.recordSpatialReceipt(failures, request, token, (draft) => {
        draft.noGo = { outcome: "passed" };
      });
    }

    const needsCorridorVerification =
      envelope.requiresSpatialProof === true
      && (
        envelope.maxDeviationMeters !== undefined
        || envelope.maxHeadingDeviationDeg !== undefined
        || this.config.spatialCorridorVerifier !== undefined
      );

    if (needsCorridorVerification) {
      if (!this.config.spatialCorridorVerifier) {
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.corridor = { outcome: "failed", reason: "Spatial corridor verifier is required" };
        });
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CORRIDOR_VERIFIER_REQUIRED",
          "Spatial corridor verifier is required for this token envelope",
        );
      }

      const checkedCorridor = await failures.run("spatialCorridor.verify", () =>
        this.config.spatialCorridorVerifier!.verifyCorridor(request, token));
      if (!checkedCorridor.ok) {
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.corridor = { outcome: "failed", reason: "Spatial corridor verifier failed" };
        });
        return failures.deny(checkedCorridor.error);
      }
      const corridorResult = checkedCorridor.value;
      const mapAdapterSource = mapAdapterSourceFromVerifierRef(corridorResult.verifierRef);

      if (!corridorResult.verified || corridorResult.insideCorridor === false) {
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.corridor = {
            outcome: "failed",
            ...(corridorResult.verifierRef !== undefined ? { verifierRef: corridorResult.verifierRef } : {}),
            ...(mapAdapterSource !== undefined ? { mapAdapterSource } : {}),
            ...(corridorResult.insideCorridor !== undefined ? { insideCorridor: corridorResult.insideCorridor } : {}),
            ...(corridorResult.lateralDeviationMeters !== undefined
              ? { lateralDeviationMeters: corridorResult.lateralDeviationMeters }
              : {}),
            ...(corridorResult.headingDeviationDeg !== undefined
              ? { headingDeviationDeg: corridorResult.headingDeviationDeg }
              : {}),
            ...(corridorResult.reason !== undefined ? { reason: corridorResult.reason } : {}),
          };
        });
        failures.emit("policy.spatial.corridor_violation", request.agentId, request.tokenId, this.spatialEventPayload(failures, {
          corridorId: envelope.corridorId,
          missionType: envelope.missionType,
          verifierRef: corridorResult.verifierRef,
          reason: corridorResult.reason,
          insideCorridor: corridorResult.insideCorridor,
          lateralDeviationMeters: corridorResult.lateralDeviationMeters,
          headingDeviationDeg: corridorResult.headingDeviationDeg,
        }));
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CORRIDOR_VIOLATION",
          corridorResult.reason ?? "Spatial corridor verification failed",
        );
      }

      if (
        envelope.maxDeviationMeters !== undefined
        && corridorResult.lateralDeviationMeters !== undefined
        && corridorResult.lateralDeviationMeters > envelope.maxDeviationMeters
      ) {
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.corridor = {
            outcome: "failed",
            ...(corridorResult.verifierRef !== undefined ? { verifierRef: corridorResult.verifierRef } : {}),
            ...(mapAdapterSource !== undefined ? { mapAdapterSource } : {}),
            insideCorridor: true,
            lateralDeviationMeters: corridorResult.lateralDeviationMeters,
            reason: `Lateral deviation ${corridorResult.lateralDeviationMeters}m exceeds limit ${envelope.maxDeviationMeters}m`,
          };
        });
        failures.emit("policy.spatial.corridor_violation", request.agentId, request.tokenId, this.spatialEventPayload(failures, {
          corridorId: envelope.corridorId,
          missionType: envelope.missionType,
          verifierRef: corridorResult.verifierRef,
          lateralDeviationMeters: corridorResult.lateralDeviationMeters,
          maxDeviationMeters: envelope.maxDeviationMeters,
        }));
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CORRIDOR_DEVIATION",
          `Lateral deviation ${corridorResult.lateralDeviationMeters}m exceeds limit ${envelope.maxDeviationMeters}m`,
        );
      }

      if (
        envelope.maxHeadingDeviationDeg !== undefined
        && corridorResult.headingDeviationDeg !== undefined
        && corridorResult.headingDeviationDeg > envelope.maxHeadingDeviationDeg
      ) {
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.corridor = {
            outcome: "failed",
            ...(corridorResult.verifierRef !== undefined ? { verifierRef: corridorResult.verifierRef } : {}),
            ...(mapAdapterSource !== undefined ? { mapAdapterSource } : {}),
            insideCorridor: true,
            headingDeviationDeg: corridorResult.headingDeviationDeg,
            reason: `Heading deviation ${corridorResult.headingDeviationDeg}deg exceeds limit ${envelope.maxHeadingDeviationDeg}deg`,
          };
        });
        failures.emit("policy.spatial.corridor_violation", request.agentId, request.tokenId, this.spatialEventPayload(failures, {
          corridorId: envelope.corridorId,
          missionType: envelope.missionType,
          verifierRef: corridorResult.verifierRef,
          headingDeviationDeg: corridorResult.headingDeviationDeg,
          maxHeadingDeviationDeg: envelope.maxHeadingDeviationDeg,
        }));
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CORRIDOR_HEADING",
          `Heading deviation ${corridorResult.headingDeviationDeg}deg exceeds limit ${envelope.maxHeadingDeviationDeg}deg`,
        );
      }

      this.recordSpatialReceipt(failures, request, token, (draft) => {
        draft.corridor = {
          outcome: "passed",
          ...(corridorResult.verifierRef !== undefined ? { verifierRef: corridorResult.verifierRef } : {}),
          ...(mapAdapterSource !== undefined ? { mapAdapterSource } : {}),
          insideCorridor: corridorResult.insideCorridor ?? true,
          ...(corridorResult.lateralDeviationMeters !== undefined
            ? { lateralDeviationMeters: corridorResult.lateralDeviationMeters }
            : {}),
          ...(corridorResult.headingDeviationDeg !== undefined
            ? { headingDeviationDeg: corridorResult.headingDeviationDeg }
            : {}),
        };
        if (envelope.corridorId) draft.lastVerifiedZone = envelope.corridorId;
      });
      failures.emit("policy.spatial.corridor_verified", request.agentId, request.tokenId, this.spatialEventPayload(failures, {
        corridorId: envelope.corridorId,
        missionType: envelope.missionType,
        verifierRef: corridorResult.verifierRef,
        lateralDeviationMeters: corridorResult.lateralDeviationMeters,
        headingDeviationDeg: corridorResult.headingDeviationDeg,
      }));
    }

    if (occupancyRequired) {
      const corridorId = envelope.corridorId ?? corridor?.corridorId;
      if (!corridorId) {
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.occupancy = { outcome: "failed", reason: "Occupancy checks require a corridorId" };
        });
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CORRIDOR_OCCUPANCY",
          "Occupancy checks require a corridorId",
        );
      }
      if (request.executionContext?.corridorOccupants === undefined) {
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.occupancy = {
            outcome: "failed",
            reason: "Corridor occupancy snapshot is required for this token envelope",
            ...(envelope.maxRobotsPerZone !== undefined ? { maxRobotsPerZone: envelope.maxRobotsPerZone } : {}),
            ...(envelope.minConvoySpacingMeters !== undefined
              ? { minConvoySpacingMeters: envelope.minConvoySpacingMeters }
              : {}),
          };
        });
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_OCCUPANCY_REQUIRED",
          "Corridor occupancy snapshot is required for this token envelope",
        );
      }
      const geometry = resolveSpatialCorridorPolygon(
        corridorId,
        this.config.spatialCorridorCatalog,
        token.constraints.geofence,
      );
      if (!geometry.ok) {
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.occupancy = { outcome: "failed", reason: geometry.reason };
          draft.corridor = { outcome: "failed", reason: geometry.reason };
        });
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CORRIDOR_OCCUPANCY",
          geometry.reason,
        );
      }

      if (!isPointInCorridorPolygon(
        { x: physical.currentPosition.x, y: physical.currentPosition.y },
        geometry.polygon,
      )) {
        const mapAdapterSource = mapAdapterSourceFromVerifierRef(geometry.verifierRef);
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.corridor = {
            outcome: "failed",
            verifierRef: geometry.verifierRef,
            ...(mapAdapterSource !== undefined ? { mapAdapterSource } : {}),
            insideCorridor: false,
            reason: "position outside corridor polygon",
          };
        });
        failures.emit("policy.spatial.corridor_violation", request.agentId, request.tokenId, this.spatialEventPayload(failures, {
          corridorId,
          missionType: envelope.missionType,
          reason: "position outside corridor polygon",
          verifierRef: geometry.verifierRef,
        }));
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CORRIDOR_VIOLATION",
          "Position is outside the authorized corridor",
        );
      }

      const occupancy = evaluateSpatialCorridorOccupancy({
        corridorId,
        polygon: geometry.polygon,
        occupants: request.executionContext.corridorOccupants,
        maxRobotsPerZone: envelope.maxRobotsPerZone ?? 256,
        minConvoySpacingMeters: envelope.minConvoySpacingMeters ?? 0,
        requesterId: request.agentId,
        requesterPosition: {
          x: physical.currentPosition.x,
          y: physical.currentPosition.y,
        },
      });
      const spacingFailed = occupancy.allowed === false
        && envelope.minConvoySpacingMeters !== undefined
        && (occupancy.reason ?? "").includes("spacing");
      if (!occupancy.allowed) {
        const mapAdapterSource = mapAdapterSourceFromVerifierRef(geometry.verifierRef);
        this.recordSpatialReceipt(failures, request, token, (draft) => {
          draft.occupancy = {
            outcome: "failed",
            occupancyCount: occupancy.occupancyCount,
            occupantIds: occupancy.occupantIds,
            ...(envelope.maxRobotsPerZone !== undefined ? { maxRobotsPerZone: envelope.maxRobotsPerZone } : {}),
            ...(envelope.minConvoySpacingMeters !== undefined
              ? { minConvoySpacingMeters: envelope.minConvoySpacingMeters }
              : {}),
            ...(occupancy.reason !== undefined ? { reason: occupancy.reason } : {}),
          };
          draft.spacing = {
            outcome: envelope.minConvoySpacingMeters === undefined
              ? "not_required"
              : spacingFailed ? "failed" : "passed",
            ...(envelope.minConvoySpacingMeters !== undefined
              ? { minConvoySpacingMeters: envelope.minConvoySpacingMeters }
              : {}),
            ...(spacingFailed && occupancy.reason !== undefined ? { reason: occupancy.reason } : {}),
          };
          draft.corridor = {
            outcome: draft.corridor?.outcome === "passed" ? "passed" : "passed",
            verifierRef: geometry.verifierRef,
            ...(mapAdapterSource !== undefined ? { mapAdapterSource } : {}),
            insideCorridor: true,
          };
          draft.lastVerifiedZone = corridorId;
        });
        failures.emit("policy.spatial.corridor_violation", request.agentId, request.tokenId, this.spatialEventPayload(failures, {
          corridorId,
          missionType: envelope.missionType,
          reason: occupancy.reason,
          occupancyCount: occupancy.occupancyCount,
          occupantIds: occupancy.occupantIds,
          maxRobotsPerZone: envelope.maxRobotsPerZone,
          minConvoySpacingMeters: envelope.minConvoySpacingMeters,
        }));
        return this.deny(
          requestId,
          timestamp,
          "SPATIAL_CORRIDOR_OCCUPANCY",
          occupancy.reason ?? "Corridor occupancy check failed",
        );
      }

      const mapAdapterSource = mapAdapterSourceFromVerifierRef(geometry.verifierRef);
      this.recordSpatialReceipt(failures, request, token, (draft) => {
        draft.occupancy = {
          outcome: "passed",
          occupancyCount: occupancy.occupancyCount,
          occupantIds: occupancy.occupantIds,
          ...(envelope.maxRobotsPerZone !== undefined ? { maxRobotsPerZone: envelope.maxRobotsPerZone } : {}),
          ...(envelope.minConvoySpacingMeters !== undefined
            ? { minConvoySpacingMeters: envelope.minConvoySpacingMeters }
            : {}),
        };
        draft.spacing = {
          outcome: envelope.minConvoySpacingMeters !== undefined ? "passed" : "not_required",
          ...(envelope.minConvoySpacingMeters !== undefined
            ? { minConvoySpacingMeters: envelope.minConvoySpacingMeters }
            : {}),
        };
        draft.corridor = {
          outcome: "passed",
          verifierRef: geometry.verifierRef,
          ...(mapAdapterSource !== undefined ? { mapAdapterSource } : {}),
          insideCorridor: true,
          ...(draft.corridor?.lateralDeviationMeters !== undefined
            ? { lateralDeviationMeters: draft.corridor.lateralDeviationMeters }
            : {}),
          ...(draft.corridor?.headingDeviationDeg !== undefined
            ? { headingDeviationDeg: draft.corridor.headingDeviationDeg }
            : {}),
        };
        draft.lastVerifiedZone = corridorId;
      });
      failures.emit("policy.spatial.corridor_verified", request.agentId, request.tokenId, this.spatialEventPayload(failures, {
        corridorId,
        missionType: envelope.missionType,
        occupancyCount: occupancy.occupancyCount,
        occupantIds: occupancy.occupantIds,
        verifierRef: geometry.verifierRef,
      }));
    }

    this.recordSpatialReceipt(failures, request, token, (draft) => {
      if (envelope.corridorId && !draft.lastVerifiedZone) {
        draft.lastVerifiedZone = envelope.corridorId;
      }
    });
    return undefined;
  }

  /** Validate token-bound continuous-control, task-intent, and memory boundaries. */
  private evaluateVlaEnvelope(
    request: SintRequest,
    token: SintCapabilityToken,
    requestId: string,
    timestamp: string,
  ): PolicyDecision | undefined {
    const context = request.executionContext;
    const chunk = context?.vlaActionChunk;
    const envelope = token.executionEnvelope;
    const now = Date.now();

    if (context?.vlaTaskIntent && Date.parse(context.vlaTaskIntent.expiresAt) <= now) {
      return this.deny(requestId, timestamp, "VLA_INTENT_EXPIRED", "VLA task-intent envelope has expired");
    }
    for (const memory of context?.vlaMemoryEvidence ?? []) {
      if (Date.parse(memory.expiresAt) <= now) {
        return this.deny(requestId, timestamp, "VLA_MEMORY_EXPIRED", `Embodied memory ${memory.evidenceDigest} has expired`);
      }
    }
    if (!chunk) return undefined;

    if (envelope?.maxTransitionPositionDelta !== undefined || envelope?.maxTransitionVelocityDelta !== undefined) {
      return this.deny(requestId, timestamp, "VLA_TRANSITION_ENFORCEMENT_UNAVAILABLE",
        "Token-bound transition limits require a broker integration that is not supported in this release");
    }

    if (Date.parse(chunk.executeBy) <= now) {
      return this.deny(requestId, timestamp, "VLA_CHUNK_STALE", "VLA action chunk missed its execution deadline");
    }
    if (context?.model?.actionSpaceDigest !== chunk.actionSpaceDigest) {
      return this.deny(requestId, timestamp, "VLA_ACTION_SPACE_MISMATCH", "Chunk action space is not bound to the active model runtime");
    }
    if (context.model.embodimentId !== chunk.embodimentId) {
      return this.deny(requestId, timestamp, "VLA_EMBODIMENT_MISMATCH", "Chunk embodiment is not bound to the active robot runtime");
    }
    if (context.simulationEvidence?.worldSnapshot.digest !== chunk.worldSnapshotDigest) {
      return this.deny(requestId, timestamp, "VLA_WORLD_STATE_MISMATCH", "Chunk is not bound to the simulated world snapshot");
    }
    const violations = [
      envelope?.maxChunkHorizonMs !== undefined && chunk.horizonMs > envelope.maxChunkHorizonMs
        ? `horizon ${chunk.horizonMs}ms exceeds ${envelope.maxChunkHorizonMs}ms` : undefined,
      envelope?.maxControlHz !== undefined && chunk.controlHz > envelope.maxControlHz
        ? `control rate ${chunk.controlHz}Hz exceeds ${envelope.maxControlHz}Hz` : undefined,
      envelope?.maxChunkVelocityMps !== undefined
        && (chunk.maxVelocityMps === undefined || chunk.maxVelocityMps > envelope.maxChunkVelocityMps) ? "velocity is missing or exceeds chunk envelope" : undefined,
      envelope?.maxChunkAccelerationMps2 !== undefined
        && (chunk.maxAccelerationMps2 === undefined || chunk.maxAccelerationMps2 > envelope.maxChunkAccelerationMps2) ? "acceleration is missing or exceeds chunk envelope" : undefined,
      envelope?.maxChunkJerkMps3 !== undefined
        && (chunk.maxJerkMps3 === undefined || chunk.maxJerkMps3 > envelope.maxChunkJerkMps3) ? "jerk is missing or exceeds chunk envelope" : undefined,
      envelope?.requireSafeStopOnFailure === true && !chunk.safeStopOnFailure
        ? "safe-stop behavior is required" : undefined,
    ].filter((value): value is string => value !== undefined);
    if (violations.length > 0) {
      return this.deny(requestId, timestamp, "VLA_CHUNK_CONSTRAINT_VIOLATION", violations.join("; "));
    }
    return undefined;
  }

  private nowMs(): number {
    return this.config.now?.() ?? Date.now();
  }

  private recordHardwareSafetyHandshake(
    failures: PluginFailureScope,
    evidence: ReturnType<typeof buildSafetyControllerHandshakeEvidence>,
  ): void {
    failures.setHardwareSafetyHandshake(evidence);
  }

  private evaluateHardwareSafetyHandshake(
    request: SintRequest,
    assignedTier: ApprovalTier,
    requestId: string,
    timestamp: string,
    agentId: string,
    tokenId: string,
    failures: PluginFailureScope,
    requestedAt?: string,
    response?: SafetyControllerPermitResponse,
  ): PolicyDecision | undefined {
    const safety = request.executionContext?.hardwareSafety;
    const nowMs = this.nowMs();
    const evidenceBase = {
      requestId,
      assignedTier,
      ...(safety !== undefined ? { safety } : {}),
      ...(response !== undefined ? { response } : {}),
      ...(requestedAt !== undefined ? { requestedAt } : {}),
      nowMs,
    };

    // E-stop preempts everything, including low-tier actions.
    if (safety?.estopState === "triggered") {
      failures.emit("safety.estop.triggered", agentId, tokenId, {
        source: "hardware_safety_context",
        controllerId: safety.controllerId,
        observedAt: safety.observedAt,
        deploymentProfile: request.executionContext?.deploymentProfile,
      });
      this.recordHardwareSafetyHandshake(failures, buildSafetyControllerHandshakeEvidence({
        ...evidenceBase,
        outcome: "estop",
        policyViolated: "HARDWARE_ESTOP_ACTIVE",
      }));
      return this.deny(
        requestId,
        timestamp,
        "HARDWARE_ESTOP_ACTIVE",
        "Hardware emergency-stop is active; execution is blocked",
      );
    }

    const isHighConsequenceTier = assignedTier === "T2_act" || assignedTier === "T3_commit";
    if (!isHighConsequenceTier) {
      if (safety || response) {
        this.recordHardwareSafetyHandshake(failures, buildSafetyControllerHandshakeEvidence({
          ...evidenceBase,
          outcome: safety?.permitState === "granted" || response?.permitState === "granted" ? "granted" : "denied",
        }));
      }
      return undefined;
    }

    const deploymentProfile = request.executionContext?.deploymentProfile;
    const requiresIndustrialHandshake =
      typeof deploymentProfile === "string"
      && INDUSTRIAL_DEPLOYMENT_PROFILES.has(deploymentProfile);

    // Keep backward compatibility for older clients unless an industrial profile
    // explicitly declares hardware-safety handshake expectations.
    if (!requiresIndustrialHandshake && !safety) {
      return undefined;
    }

    if (!safety) {
      failures.emit("safety.hardware.permit.denied", agentId, tokenId, {
        anomalyType: "hardware_safety_context_missing",
        severity: "high",
        assignedTier,
        deploymentProfile,
      });
      this.recordHardwareSafetyHandshake(failures, buildSafetyControllerHandshakeEvidence({
        ...evidenceBase,
        outcome: "missing",
        policyViolated: "HARDWARE_PERMIT_REQUIRED",
      }));
      return this.deny(
        requestId,
        timestamp,
        "HARDWARE_PERMIT_REQUIRED",
        `Missing hardware safety context for ${assignedTier} action in profile ${deploymentProfile}`,
      );
    }

    const observedAtMs = safety.observedAt ? new Date(safety.observedAt).getTime() : Number.NaN;
    const observationAge = Number.isFinite(observedAtMs) ? nowMs - observedAtMs : Number.NaN;
    if (
      !safety.observedAt
      || !Number.isFinite(observedAtMs)
      || observationAge > MAX_HARDWARE_SAFETY_STALENESS_MS
      || observedAtMs - nowMs > MAX_HARDWARE_SAFETY_FUTURE_SKEW_MS
    ) {
      failures.emit("safety.hardware.state.stale", agentId, tokenId, {
        anomalyType: "hardware_state_stale",
        severity: "high",
        observedAt: safety.observedAt,
        maxStalenessMs: MAX_HARDWARE_SAFETY_STALENESS_MS,
      });
      this.recordHardwareSafetyHandshake(failures, buildSafetyControllerHandshakeEvidence({
        ...evidenceBase,
        outcome: safety.observedAt ? "stale" : "malformed",
        policyViolated: "HARDWARE_STATE_STALE",
      }));
      return this.deny(
        requestId,
        timestamp,
        "HARDWARE_STATE_STALE",
        "Hardware safety state is stale or invalid; fail-closed for high-consequence action",
      );
    }

    if (requiresIndustrialHandshake && safety.permitState !== "granted") {
      failures.emit("safety.hardware.permit.denied", agentId, tokenId, {
        anomalyType: "hardware_permit_not_granted",
        severity: "high",
        permitState: safety.permitState ?? "missing",
        interlockState: safety.interlockState,
      });
      this.recordHardwareSafetyHandshake(failures, buildSafetyControllerHandshakeEvidence({
        ...evidenceBase,
        outcome: "denied",
        policyViolated: "HARDWARE_PERMIT_REQUIRED",
      }));
      return this.deny(
        requestId,
        timestamp,
        "HARDWARE_PERMIT_REQUIRED",
        `Hardware permit is not granted (${safety.permitState ?? "missing"})`,
      );
    }

    if (safety.permitState && safety.permitState !== "granted") {
      failures.emit("safety.hardware.permit.denied", agentId, tokenId, {
        anomalyType: "hardware_permit_not_granted",
        severity: "high",
        permitState: safety.permitState,
      });
      this.recordHardwareSafetyHandshake(failures, buildSafetyControllerHandshakeEvidence({
        ...evidenceBase,
        outcome: "denied",
        policyViolated: "HARDWARE_PERMIT_REQUIRED",
      }));
      return this.deny(
        requestId,
        timestamp,
        "HARDWARE_PERMIT_REQUIRED",
        `Hardware permit is not granted (${safety.permitState})`,
      );
    }

    if (safety.interlockState && safety.interlockState !== "closed") {
      failures.emit("safety.hardware.interlock.open", agentId, tokenId, {
        anomalyType: "hardware_interlock_not_closed",
        severity: "high",
        interlockState: safety.interlockState,
      });
      this.recordHardwareSafetyHandshake(failures, buildSafetyControllerHandshakeEvidence({
        ...evidenceBase,
        outcome: "denied",
        policyViolated: "HARDWARE_INTERLOCK_OPEN",
      }));
      return this.deny(
        requestId,
        timestamp,
        "HARDWARE_INTERLOCK_OPEN",
        `Hardware interlock state is ${safety.interlockState}; must be closed`,
      );
    }

    this.recordHardwareSafetyHandshake(failures, buildSafetyControllerHandshakeEvidence({
      ...evidenceBase,
      outcome: "granted",
    }));
    return undefined;
  }

}
