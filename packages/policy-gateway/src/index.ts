export { PolicyGateway } from "./gateway.js";
export { ContinuousEffectCoordinator } from "./continuous-effect-coordinator.js";
export type {
  ContinuousEffectAdmission,
  ContinuousEffectCoordinatorError,
  ContinuousEffectCoordinatorOptions,
} from "./continuous-effect-coordinator.js";
export type {
  PolicyGatewayConfig,
  TokenResolver,
  LedgerEmitter,
  EconomyPluginHooks,
  AutonomySupervisorPlugin,
  CsmlEscalationPlugin,
  DynamicEnvelopePlugin,
  DynamicEnvelopeFailureMode,
  DynamicEnvelopeResult,
  DynamicEnvelopeFailurePolicy,
  EnvelopeBinding,
  SpatialCorridorVerifierPlugin,
  EdgeControlPlanePlugin,
  VerifiableComputePlugin,
  SimulationPreflightError,
} from "./gateway.js";
export {
  EvidenceGatedEnvelopePlugin,
  Ed25519ConditionEvidenceVerifier,
  InMemoryEvidenceSequenceStore,
  conditionEvidenceSigningPayload,
  conditionEvidenceDigest,
  signConditionEvidence,
} from "./evidence-gated-envelope.js";
export type {
  ActiveEnvelopeSnapshot,
  BaselineEnvelopeSpec,
  ConditionEvidence,
  ConditionEvidenceBody,
  ConditionEvidenceProof,
  ConditionEvidenceVerifier,
  ConditionRequirement,
  EnvelopeLimits,
  EvidenceAcceptance,
  EvidenceGatedEnvelopeConfig,
  EvidenceRejection,
  EvidenceRejectionCode,
  EvidenceSequenceRecord,
  EvidenceSequenceStore,
  PermissiveEnvelopeSpec,
} from "./evidence-gated-envelope.js";
export {
  StaticSpatialCorridorVerifier,
  staticCorridorVerifierFromCatalog,
} from "./spatial-corridor.js";
export type {
  CorridorPoint,
  StaticCorridorGeometry,
  StaticCorridorResolver,
} from "./spatial-corridor.js";
export { DefaultSpatialIntegrityPolicy } from "./spatial-integrity-policy.js";
export type {
  DefaultSpatialIntegrityPolicyOptions,
  SpatialIntegrityPolicyContext,
  SpatialIntegrityPolicyPlugin,
  SpatialIntegrityProfile,
} from "./spatial-integrity-policy.js";
export { DefaultSupplyChainVerifier } from "./supply-chain.js";
export type {
  SupplyChainVerifierPlugin,
  SupplyChainVerificationResult,
} from "./supply-chain.js";
export { DefaultGoalHijackDetector } from "./goal-hijack.js";
export type { GoalHijackPlugin, GoalHijackResult } from "./goal-hijack.js";
export { DefaultMemoryIntegrityChecker } from "./memory-integrity.js";
export type {
  MemoryIntegrityPlugin,
  MemoryIntegrityResult,
} from "./memory-integrity.js";
export { InMemoryCircuitBreaker } from "./circuit-breaker.js";
export type { CircuitBreakerPlugin, CircuitBreakerConfig, CircuitState } from "./circuit-breaker.js";
export { ProactiveEscalationEngine } from "./proactive-escalation.js";
export type { EscalationAlert, EventSource, ProactiveEscalationEngineOptions } from "./proactive-escalation.js";
export { assignTier } from "./tier-assigner.js";
export type { TierAssignment } from "./tier-assigner.js";
export { checkConstraints, extractPhysicalContext } from "./constraint-checker.js";
export { buildReviewerEvidenceBundle } from "./reviewer-evidence.js";
export type { ReviewerEvidenceBundle } from "./reviewer-evidence.js";
export {
  attachSpatialReceiptToDecision,
  draftSpatialDecisionReceipt,
  freezeSpatialDecisionReceipt,
  shouldRecordSpatialReceipt,
  spatialReceiptFromDecision,
  stampSpatialDecisionReceipt,
} from "./spatial-decision-receipt.js";
export type { SpatialReceiptDraft } from "./spatial-decision-receipt.js";
export type { ConstraintViolation } from "./constraint-checker.js";
export { checkForbiddenCombos } from "./forbidden-combos.js";
export type { ComboCheckResult } from "./forbidden-combos.js";
export type { SafetyPermitPlugin, SafetyPermitResult, PermitState, InterlockState, EstopState } from "./safety-permit.js";
export { NoopSafetyPermitPlugin } from "./safety-permit.js";
export {
  MAX_HARDWARE_SAFETY_FUTURE_SKEW_MS,
  MAX_HARDWARE_SAFETY_STALENESS_MS,
  attachHardwareSafetyHandshakeToDecision,
  buildSafetyControllerHandshakeEvidence,
  buildSafetyControllerPermitRequest,
  hardwareSafetyDisagreementFields,
  handshakeLatencyMs,
  iso8601FromMs,
  observationAgeMs,
  parseSafetyControllerPermitResponse,
  safetyControllerPermitResponseSchema,
} from "./safety-controller-contract.js";
export type {
  SafetyControllerHandshakeEvidence,
  SafetyControllerHandshakeOutcome,
  SafetyControllerPermitRequest,
  SafetyControllerPermitResponse,
} from "./safety-controller-contract.js";
export {
  InProcessSafetyController,
  ManualSafetyControllerClock,
} from "./in-process-safety-controller.js";
export type {
  InProcessSafetyControllerOptions,
  SafetyControllerClock,
} from "./in-process-safety-controller.js";
export { DefaultArgInjectionDetector } from "./arg-injection-detector.js";
export type { ArgInjectionDetector, ArgInjectionResult } from "./arg-injection-detector.js";
export { DefaultRegulatedDataPolicyPlugin } from "./regulated-data-policy.js";
export type {
  RegulatedDataClass,
  RegulatedDataFallbackRoute,
  RegulatedDataPolicyConfig,
  RegulatedDataPolicyPlugin,
  RegulatedDataRequestMetadata,
} from "./regulated-data-policy.js";
export { DefaultHumanAuthorityPolicy } from "./human-authority-policy.js";
export type { HumanAuthorityPolicyPlugin, HumanAuthorityProofResolver } from "./human-authority-policy.js";
export { DefaultDeploymentEnvelopePolicy } from "./deployment-envelope-policy.js";
export type { DeploymentEnvelopePolicyPlugin, DeploymentEvidenceResolver } from "./deployment-envelope-policy.js";
export { DefaultManufacturingExecutionPolicy } from "./manufacturing-execution-policy.js";
export type { ManufacturingExecutionPolicyPlugin, InspectionReceiptResolver } from "./manufacturing-execution-policy.js";
export {
  DefaultSimulationEvidencePolicy,
  InMemorySimulationReceiptReplayStore,
  computeSimulationEvidenceSigningPayload,
  computeSimulationRequestDigest,
  computeSimulationEffectPlanDigest,
  computeSimulationTokenDigest,
  createSimulationPreflight,
} from "./simulation-evidence-policy.js";
export type {
  DefaultSimulationEvidencePolicyOptions,
  SimulationEvidenceEnforcementMode,
  SimulationEvidencePolicyPlugin,
  SimulationReceiptReplayStore,
} from "./simulation-evidence-policy.js";
export {
  DefaultCodeAsPolicyGuard,
  decisionForCodeAsPolicyViolation,
} from "./code-as-policy-guard.js";
export type {
  CodeAsPolicyGuardConfig,
  CodeAsPolicyGuardPlugin,
  CodeAsPolicyGuardResult,
  CodeAsPolicyMetadata,
} from "./code-as-policy-guard.js";
export { ApprovalQueue } from "./approval-flow.js";
export type {
  ApprovalRequest,
  ApprovalResolution,
  ApprovalEvent,
  ApprovalEventHandler,
  ApprovalQueueConfig,
  ApprovalQuorum,
} from "./approval-flow.js";
export { EmergencyBypassProtocol } from "./emergency-bypass.js";
export type {
  EmergencyBypassProtocolOptions,
  EmergencyAction,
  EmergencyJustification,
  EmergencyTriggerReason,
  EmergencyContextWindow,
  BypassToken,
  EmergencyAuditEntry,
} from "./emergency-bypass.js";

// Compatibility re-exports for bridge packages (Home Assistant, Matter, etc.).
// The source of truth for these types lives in @pshkv/core, but downstream code
// commonly imports them from the gateway package.
export type { SintRequest as PolicyContext, PolicyDecision } from "@pshkv/core";
export type { TimedComboAction } from "./forbidden-combos.js";
export type { AdvisoryPluginSeat, PluginFailurePolicy, PluginFailureKind, PluginFailure, PluginFailureOptions } from "./plugin-failures.js";
