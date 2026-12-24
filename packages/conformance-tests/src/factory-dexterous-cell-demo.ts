/**
 * Simulator-only factory/dexterous-cell demo runner.
 *
 * Links demonstration lineage, a software-only effect simulator,
 * PolicyGateway.intercept(), ExecutionBroker dispatch, VLA safe-stop, and
 * part-trace export. The adapter records commands in memory and never talks
 * to a robot, PLC, or vendor simulator.
 */

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ApprovalTier,
  canonicalJsonStringify,
  err,
  ok,
  type PolicyDecision,
  type SimulationWorldSnapshot,
  type SintEventType,
  type SintRequest,
} from "@pshkv/core";
import {
  generateKeypair,
  generateUUIDv7,
  hashSha256,
  issueCapabilityToken,
  nowISO8601,
  sign,
  verify,
} from "@pshkv/gate-capability-tokens";
import {
  DefaultSimulationEvidencePolicy,
  PolicyGateway,
} from "@pshkv/gate-policy-gateway";
import {
  BoundedMotionEffectModel,
  DeterministicEffectSimulator,
  InMemorySimulationArtifactStore,
  SoftwareOnlySimulatorAdapter,
} from "@pshkv/engine-effect-simulator";
import {
  ExecutionBroker,
  InMemorySimulationReceiptNonceStore,
} from "@pshkv/execution-broker";
import {
  EvidenceLedgerSimulationReceiptRecorder,
  LedgerWriter,
  buildPartTraceBundle,
  verifyPartTraceBundle,
} from "@pshkv/gate-evidence-ledger";
import {
  createLedgerEvidenceSink,
  DemonstrationProvenanceOrchestrator,
  type DemonstrationManifest,
} from "@pshkv/demonstration-provenance";
import { OpenPiBridge, type OpenPiInferenceRequest } from "@pshkv/bridge-openpi";

const FIXTURE_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../fixtures/industrial/factory-dexterous-cell-demo.v1.json",
);

type DigestPair = `${string}${string}`;

export interface FactoryDexterousCellDemoFixture {
  readonly fixtureId: string;
  readonly scopeNote: string;
  readonly cell: {
    readonly cellId: string;
    readonly robotId: string;
    readonly controllerId: string;
    readonly resource: string;
    readonly action: string;
    readonly embodimentId: string;
    readonly partNumber: string;
    readonly revision: string;
    readonly materialLotId: string;
    readonly routeId: string;
  };
  readonly motion: Record<string, unknown>;
  readonly unsafeMotion: Record<string, unknown>;
  readonly envelope: {
    readonly maxVelocityMps: number;
    readonly maxForceNewtons: number;
    readonly minClearanceMeters: number;
    readonly jointLimits: Record<string, { min: number; max: number }>;
    readonly workspace: {
      readonly x: { min: number; max: number };
      readonly y: { min: number; max: number };
      readonly z: { min: number; max: number };
    };
  };
  readonly vla: {
    readonly streamId: string;
    readonly horizonMs: number;
    readonly controlHz: number;
    readonly actionCount: number;
    readonly prompt: string;
  };
  readonly lineageDigests: Record<string, DigestPair>;
  readonly successCriteria: {
    readonly denyWithoutSimulation: boolean;
    readonly escalateAfterSimulation: boolean;
    readonly dispatchOnlyAfterApproval: boolean;
    readonly safeStopOnWorldDrift: boolean;
    readonly denySubstitutedLineage: boolean;
    readonly denyUnsafeSimulation: boolean;
    readonly exportVerifiedPartTrace: boolean;
    readonly claimsRemainSimulationOnly: boolean;
  };
}

export interface FactoryDexterousCellDemoReport {
  readonly fixtureId: string;
  readonly claimsRemainSimulationOnly: true;
  readonly simulatorBackend: string;
  readonly softwareOnlyOutcomes: readonly string[];
  readonly denyWithoutSimulation: PolicyDecision["action"];
  readonly denyWithoutSimulationReason: string | undefined;
  readonly escalateAfterSimulation: PolicyDecision["action"];
  readonly assignedTier: PolicyDecision["assignedTier"];
  readonly brokerWithoutApproval: string | undefined;
  readonly dispatched: boolean;
  readonly softwareAdapterDispatches: number;
  readonly substitutedLineage: PolicyDecision["action"];
  readonly substitutedLineageReason: string | undefined;
  readonly unsafeSimulation: PolicyDecision["action"];
  readonly unsafeSimulationReason: string | undefined;
  readonly worldDriftCode: string | undefined;
  readonly safeStopCount: number;
  readonly openPiDecision: PolicyDecision["action"] | undefined;
  readonly openPiDenialReason: string | undefined;
  readonly openPiSafeStopOnDisconnect: boolean;
  readonly ledgerVerified: boolean;
  readonly ledgerEventTypes: readonly string[];
  readonly partTraceVerified: boolean;
  readonly partTraceHash: string;
}

export function loadFactoryDexterousCellDemoFixture(): FactoryDexterousCellDemoFixture {
  return JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as FactoryDexterousCellDemoFixture;
}

function digestFromPair(pair: string): string {
  return pair.repeat(32);
}

function isoFromNow(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString();
}

function worldSnapshot(cellId: string, epoch: string): SimulationWorldSnapshot {
  const observedAt = isoFromNow(-50);
  const validUntil = isoFromNow(10_000);
  return {
    digest: hashSha256(canonicalJsonStringify({
      cellId,
      epoch,
      safetyZoneClear: true,
    })),
    observedAt,
    validUntil,
    stateEpoch: epoch,
    uncertainty: 0,
  };
}

export async function runFactoryDexterousCellDemo(): Promise<FactoryDexterousCellDemoReport> {
  const fixture = loadFactoryDexterousCellDemoFixture();
  const issuer = generateKeypair();
  const agent = generateKeypair();
  const simulatorSigner = generateKeypair();
  const ledger = new LedgerWriter();

  const actionSpaceDigest = digestFromPair(fixture.lineageDigests.actionSpace ?? "aa");
  const policy = {
    requiredModalities: ["emg", "video", "hand_pose"] as const,
    targetActionSpaceDigest: actionSpaceDigest,
  };
  const capturedAt = nowISO8601();
  const manifest: DemonstrationManifest = {
    manifestVersion: "1",
    demonstrationId: "demo-dexterous-1",
    demonstratorPseudonym: "opaque-worker-cell",
    consentReceiptDigest: digestFromPair(fixture.lineageDigests.consent ?? "22"),
    taskId: "connector-insert",
    approvedTaskIds: ["connector-insert"],
    capturedAt,
    captureStartedAt: capturedAt,
    captureEndedAt: capturedAt,
    calibrationDigest: digestFromPair(fixture.lineageDigests.calibration ?? "33"),
    clockSyncDigest: digestFromPair(fixture.lineageDigests.clockSync ?? "44"),
    streams: [
      {
        modality: "emg",
        digest: digestFromPair(fixture.lineageDigests.emg ?? "55"),
        sampleRateHz: 100,
        sensorLayoutDigest: digestFromPair(fixture.lineageDigests.sensorLayout ?? "88"),
      },
      {
        modality: "video",
        digest: digestFromPair(fixture.lineageDigests.video ?? "66"),
        sampleRateHz: 30,
        sensorLayoutDigest: digestFromPair(fixture.lineageDigests.sensorLayout ?? "88"),
      },
      {
        modality: "hand_pose",
        digest: digestFromPair(fixture.lineageDigests.handPose ?? "77"),
        sampleRateHz: 60,
        sensorLayoutDigest: digestFromPair(fixture.lineageDigests.sensorLayout ?? "88"),
      },
    ],
    retargetingDigest: digestFromPair(fixture.lineageDigests.retargeting ?? "99"),
    targetActionSpaceDigest: actionSpaceDigest,
    trainingEligible: true,
  };

  const orchestrator = new DemonstrationProvenanceOrchestrator(
    createLedgerEvidenceSink(ledger, agent.publicKey),
  );
  const manifestDigest = digestFromPair(fixture.lineageDigests.manifest ?? "11");
  const admitted = await orchestrator.admit(manifestDigest, manifest, policy);
  if (!admitted.ok) {
    throw new Error(`Demonstration admission failed: ${admitted.error.message}`);
  }
  const dataset = await orchestrator.assembleDataset(
    [{ manifestDigest, manifest }],
    policy,
  );
  if (!dataset.ok) {
    throw new Error(`Dataset assembly failed: ${dataset.error.message}`);
  }
  const promotion = {
    datasetDigest: dataset.value.datasetDigest,
    members: dataset.value.members,
    trainingRecipeDigest: digestFromPair(fixture.lineageDigests.trainingRecipe ?? "bb"),
    baseCheckpointDigest: digestFromPair(fixture.lineageDigests.baseCheckpoint ?? "cc"),
    candidateCheckpointDigest: digestFromPair(fixture.lineageDigests.candidateCheckpoint ?? "dd"),
    rollbackCheckpointDigest: digestFromPair(fixture.lineageDigests.rollbackCheckpoint ?? "ee"),
    simulationReportDigest: digestFromPair(fixture.lineageDigests.simulationReport ?? "ff"),
    approvedBy: ["cell-safety-owner"],
  };
  const promoted = await orchestrator.requestPromotion(promotion, policy);
  if (!promoted.ok) {
    throw new Error(`Checkpoint promotion failed: ${promoted.error.message}`);
  }

  const issued = issueCapabilityToken({
    issuer: issuer.publicKey,
    subject: agent.publicKey,
    resource: fixture.cell.resource,
    actions: [fixture.cell.action],
    constraints: {
      maxVelocityMps: fixture.envelope.maxVelocityMps,
      maxForceNewtons: 80,
    },
    modelConstraints: {
      datasetDigest: promotion.datasetDigest,
      trainingRecipeDigest: promotion.trainingRecipeDigest,
      checkpointDigest: promotion.candidateCheckpointDigest,
      rollbackCheckpointDigest: promotion.rollbackCheckpointDigest,
      actionSpaceDigest,
      embodimentId: fixture.cell.embodimentId,
    },
    delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
    expiresAt: isoFromNow(3_600_000).replace(/\.(\d{3})Z$/, ".$1000Z"),
    revocable: true,
  }, issuer.privateKey);
  if (!issued.ok) {
    throw new Error(`Token issuance failed: ${issued.error}`);
  }
  const token = issued.value;

  const simulationPolicy = new DefaultSimulationEvidencePolicy({
    trustedSignerKeys: [simulatorSigner.publicKey],
    allowedBackends: ["sint-deterministic"],
    tierRequirements: {
      [ApprovalTier.T2_ACT]: {
        minEvidenceGrade: "deterministic",
        minScenarioRuns: 1,
        requiredBindings: ["robotId", "controllerId", "cellId"],
        expectedBindings: {
          robotId: fixture.cell.robotId,
          controllerId: fixture.cell.controllerId,
          cellId: fixture.cell.cellId,
        },
      },
    },
    // Deterministic checks stay scoped to static envelope observations.
    denyUnsupportedPhenomena: false,
    now: () => Date.now(),
  });
  const gateway = new PolicyGateway({
    resolveToken: (tokenId) => tokenId === token.tokenId ? token : undefined,
    simulationEvidencePolicy: simulationPolicy,
    emitLedgerEvent: (event) => {
      ledger.append({
        eventType: event.eventType as SintEventType,
        agentId: event.agentId,
        ...(event.tokenId !== undefined && { tokenId: event.tokenId }),
        payload: event.payload,
      });
    },
  });

  const innerSimulator = new DeterministicEffectSimulator({
    signerPublicKey: simulatorSigner.publicKey,
    signerPrivateKey: simulatorSigner.privateKey,
    version: "0.1.0",
    modelDigest: hashSha256("factory-dexterous-bounded-motion-v1"),
    artifactStore: new InMemorySimulationArtifactStore(),
    receiptRecorder: new EvidenceLedgerSimulationReceiptRecorder(ledger),
    bindings: {
      robotId: fixture.cell.robotId,
      controllerId: fixture.cell.controllerId,
      cellId: fixture.cell.cellId,
    },
    receiptTtlMs: 8_000,
    now: () => Date.now(),
    models: [new BoundedMotionEffectModel({
      resources: [fixture.cell.resource],
      actions: [fixture.cell.action],
      envelope: fixture.envelope,
    })],
  });
  const simulator = new SoftwareOnlySimulatorAdapter(innerSimulator);

  const world = worldSnapshot(fixture.cell.cellId, `${fixture.cell.cellId}:1`);
  const modelContext = {
    datasetDigest: promotion.datasetDigest,
    trainingRecipeDigest: promotion.trainingRecipeDigest,
    checkpointDigest: promotion.candidateCheckpointDigest,
    rollbackCheckpointDigest: promotion.rollbackCheckpointDigest,
    actionSpaceDigest,
    embodimentId: fixture.cell.embodimentId,
  };

  function makeRequest(
    params: Record<string, unknown>,
    snapshot: SimulationWorldSnapshot,
    model = modelContext,
  ): SintRequest {
    const issuedAt = isoFromNow(-20);
    return {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      resource: fixture.cell.resource,
      action: fixture.cell.action,
      params,
      physicalContext: {
        currentVelocityMps: Number(params.velocityMps),
        currentForceNewtons: Number(params.forceNewtons),
      },
      executionContext: {
        siteId: fixture.cell.cellId,
        bridgeProtocol: "ros2",
        model,
        vlaTaskIntent: {
          intentDigest: hashSha256(fixture.vla.prompt),
          instructionDigest: hashSha256(`${fixture.vla.prompt}:insert`),
          allowedOperations: ["insert"],
          allowedZones: [fixture.cell.cellId],
          expiresAt: isoFromNow(60_000),
        },
        vlaActionChunk: {
          chunkId: generateUUIDv7(),
          streamId: fixture.vla.streamId,
          sequence: 0,
          issuedAt,
          executeBy: isoFromNow(4_000),
          horizonMs: fixture.vla.horizonMs,
          controlHz: fixture.vla.controlHz,
          actionCount: fixture.vla.actionCount,
          actionSpaceDigest,
          embodimentId: fixture.cell.embodimentId,
          worldSnapshotDigest: snapshot.digest,
          firstState: { positions: [0.1, 0.2], velocities: [0, 0] },
          lastState: { positions: [0.2, 0.35], velocities: [0, 0] },
          safeStopOnFailure: true,
        },
      },
    };
  }

  async function simulateRequest(
    request: SintRequest,
    snapshot: SimulationWorldSnapshot,
  ): Promise<SintRequest> {
    const preflight = await gateway.preflightSimulation(request);
    if (!preflight.ok) {
      throw new Error(`Simulation preflight failed: ${preflight.error.reason}`);
    }
    const simulated = await simulator.simulate(preflight.value, snapshot);
    if (!simulated.ok) {
      throw new Error(`Software-only simulation failed: ${simulated.error.message}`);
    }
    return {
      ...request,
      executionContext: {
        ...request.executionContext,
        simulationEvidence: simulated.value,
      },
    };
  }

  const unsigned = makeRequest(fixture.motion, world);
  const denied = await gateway.intercept(unsigned);
  const simulated = await simulateRequest(unsigned, world);
  const escalated = await gateway.intercept(simulated);

  let softwareAdapterDispatches = 0;
  const adapter = {
    dispatch: async () => {
      softwareAdapterDispatches += 1;
      return ok("software-only-recorded");
    },
  };
  const broker = new ExecutionBroker({
    authorizationVerifier: {
      verify: async (request, authorization) => {
        if (authorization.decision.requestId !== request.requestId) {
          return err({ message: "Decision is not bound to this request" });
        }
        return ok(true as const);
      },
    },
    nonceStore: new InMemorySimulationReceiptNonceStore(),
    worldStateProvider: { readCurrent: async () => world },
    adapter,
    emitEvent: (event) => {
      ledger.append({
        eventType: event.eventType === "execution.dispatched"
          ? "action.completed"
          : event.eventType === "execution.failed"
            ? "action.failed"
            : "action.started",
        agentId: agent.publicKey,
        tokenId: token.tokenId,
        payload: { ...event.payload, brokerEvent: event.eventType, requestId: event.requestId },
      });
    },
    now: () => Date.now(),
  });

  const withoutApproval = await broker.execute(simulated, { decision: escalated });
  const receiptId = simulated.executionContext?.simulationEvidence?.receiptId;
  const approved = await broker.execute(simulated, {
    decision: escalated,
    approval: {
      status: "approved",
      requestId: simulated.requestId,
      approvedAt: nowISO8601(),
      approvers: ["cell-operator-1"],
      ...(receiptId !== undefined && { simulationReceiptId: receiptId }),
    },
  });

  const substituted = makeRequest(fixture.motion, world, {
    ...modelContext,
    datasetDigest: digestFromPair("00"),
  });
  const substitutedDecision = await gateway.intercept(substituted);
  let substitutedDispatches = 0;
  const substitutedBroker = new ExecutionBroker({
    authorizationVerifier: { verify: async () => ok(true as const) },
    nonceStore: new InMemorySimulationReceiptNonceStore(),
    worldStateProvider: {
      readCurrent: async () => {
        throw new Error("must not read world state after lineage denial");
      },
    },
    adapter: {
      dispatch: async () => {
        substitutedDispatches += 1;
        return ok("should-not-dispatch");
      },
    },
  });
  await substitutedBroker.execute(substituted, { decision: substitutedDecision });

  const unsafeUnsigned = makeRequest(fixture.unsafeMotion, world);
  const unsafeSimulated = await simulateRequest(unsafeUnsigned, world);
  const unsafeDecision = await gateway.intercept(unsafeSimulated);

  const driftUnsigned = makeRequest(fixture.motion, world);
  const driftSimulated = await simulateRequest(driftUnsigned, world);
  const driftDecision = await gateway.intercept(driftSimulated);
  let observedWorld = world;
  let safeStopCount = 0;
  let driftDispatches = 0;
  const driftBroker = new ExecutionBroker({
    authorizationVerifier: { verify: async () => ok(true as const) },
    nonceStore: {
      consume: async () => {
        observedWorld = worldSnapshot(fixture.cell.cellId, `${fixture.cell.cellId}:drift`);
        return true;
      },
    },
    worldStateProvider: { readCurrent: async () => observedWorld },
    adapter: {
      dispatch: async () => {
        driftDispatches += 1;
        return ok("should-not-dispatch");
      },
    },
    vlaContinuity: {
      maxPositionDelta: 0.1,
      maxVelocityDelta: 0.1,
      safeStop: async () => {
        safeStopCount += 1;
        ledger.append({
          eventType: "safety.estop.triggered",
          agentId: agent.publicKey,
          tokenId: token.tokenId,
          payload: { reason: "WORLD_STATE_DRIFTED", cellId: fixture.cell.cellId },
        });
      },
    },
    now: () => Date.now(),
  });
  const drifted = await driftBroker.execute(driftSimulated, {
    decision: driftDecision,
    approval: {
      status: "approved",
      requestId: driftSimulated.requestId,
      approvedAt: nowISO8601(),
      approvers: ["cell-operator-1"],
      simulationReceiptId: driftSimulated.executionContext!.simulationEvidence!.receiptId,
    },
  });

  const openPiWorld = worldSnapshot(fixture.cell.cellId, `${fixture.cell.cellId}:openpi`);
  const openPiSafeStops: string[] = [];
  const openPi = new OpenPiBridge({
    agentId: agent.publicKey,
    tokenId: token.tokenId,
    resource: fixture.cell.resource,
    action: fixture.cell.action,
    streamId: `${fixture.vla.streamId}-openpi`,
    controlHz: 2,
    horizonMs: 1_000,
    maxResponseAgeMs: 2_000,
    expectedServerIdentity: "did:key:sint-local-openpi-stub",
    transport: {
      infer: async (request: OpenPiInferenceRequest) => ok({
        requestNonce: request.requestNonce,
        responseId: `openpi-stub-${request.requestNonce}`,
        issuedAt: new Date().toISOString(),
        serverIdentity: "did:key:sint-local-openpi-stub",
        observationDigest: request.observation.digest,
        actionSpaceDigest,
        embodimentId: fixture.cell.embodimentId,
        checkpointDigest: promotion.candidateCheckpointDigest,
        actions: [[0.12, 0.04], [0.18, 0.05]],
        firstState: { positions: [0.1, 0.2], velocities: [0, 0] },
        lastState: { positions: [0.2, 0.35], velocities: [0, 0] },
        signature: "local-stub",
      }),
    },
    responseVerifier: { verify: async () => ok(true as const) },
    gateway,
    simulationProvider: {
      simulate: async (request) => {
        const preflight = await gateway.preflightSimulation(request);
        if (!preflight.ok) {
          return err({ message: preflight.error.reason, retryable: false });
        }
        const simulatedOpenPi = await simulator.simulate(preflight.value, openPiWorld);
        if (!simulatedOpenPi.ok) {
          return err({
            message: simulatedOpenPi.error.message,
            retryable: simulatedOpenPi.error.retryable,
          });
        }
        return simulatedOpenPi;
      },
    },
    runtime: {
      checkpointDigest: promotion.candidateCheckpointDigest,
      actionSpaceDigest,
      embodimentId: fixture.cell.embodimentId,
      datasetDigest: promotion.datasetDigest,
      trainingRecipeDigest: promotion.trainingRecipeDigest,
      rollbackCheckpointDigest: promotion.rollbackCheckpointDigest,
    },
    safeStop: (reason) => {
      openPiSafeStops.push(reason);
    },
    now: () => Date.now(),
  });
  const openPiResult = await openPi.intercept({
    sequence: 0,
    prompt: fixture.vla.prompt,
    observation: {
      digest: hashSha256("dexterous-observation-1"),
      worldSnapshotDigest: openPiWorld.digest,
      payload: { camera: "digest-only" },
    },
    taskIntent: {
      intentDigest: hashSha256(fixture.vla.prompt),
      instructionDigest: hashSha256(`${fixture.vla.prompt}:insert`),
      allowedOperations: ["insert"],
      expiresAt: isoFromNow(60_000),
    },
  });

  const disconnected = new OpenPiBridge({
    agentId: agent.publicKey,
    tokenId: token.tokenId,
    resource: fixture.cell.resource,
    action: fixture.cell.action,
    streamId: `${fixture.vla.streamId}-disconnect`,
    controlHz: 2,
    horizonMs: 1_000,
    maxResponseAgeMs: 2_000,
    expectedServerIdentity: "did:key:sint-local-openpi-stub",
    transport: {
      infer: async () => err({
        code: "DISCONNECTED",
        message: "local OpenPI stub disconnected",
        retryable: true,
      }),
    },
    responseVerifier: { verify: async () => ok(true as const) },
    gateway,
    simulationProvider: {
      simulate: async () => err({ message: "must not simulate after disconnect", retryable: false }),
    },
    runtime: {
      checkpointDigest: promotion.candidateCheckpointDigest,
      actionSpaceDigest,
      embodimentId: fixture.cell.embodimentId,
    },
    safeStop: (reason) => {
      openPiSafeStops.push(reason);
    },
  });
  await disconnected.intercept({
    sequence: 0,
    prompt: fixture.vla.prompt,
    observation: {
      digest: hashSha256("dexterous-observation-disconnect"),
      worldSnapshotDigest: openPiWorld.digest,
      payload: { camera: "digest-only" },
    },
    taskIntent: {
      intentDigest: hashSha256(fixture.vla.prompt),
      instructionDigest: hashSha256(`${fixture.vla.prompt}:insert`),
      allowedOperations: ["insert"],
      expiresAt: isoFromNow(60_000),
    },
  });

  const simulationReceipt = simulated.executionContext?.simulationEvidence;
  const bundle = buildPartTraceBundle({
    bundle: {
      bundleId: generateUUIDv7(),
      traceKind: "factory-part",
      generatedAt: nowISO8601(),
      evidenceArtifacts: [
        {
          evidenceType: "simulation",
          evidenceRef: `simulation://${simulationReceipt?.receiptId ?? "missing"}`,
          proofHash: simulationReceipt?.artifactDigest ?? hashSha256("missing-simulation"),
        },
        {
          evidenceType: "lineage",
          evidenceRef: `vla://dataset/${promotion.datasetDigest}`,
          proofHash: promotion.datasetDigest,
        },
      ],
      partNumber: fixture.cell.partNumber,
      revision: fixture.cell.revision,
      materialLotId: fixture.cell.materialLotId,
      routeId: fixture.cell.routeId,
      routeSteps: [
        {
          stepId: `${fixture.cell.routeId}-insert`,
          operation: "insert",
          machineId: fixture.cell.robotId,
          cellId: fixture.cell.cellId,
          programDigest: promotion.candidateCheckpointDigest,
          simulationReceiptRef: `simulation://${simulationReceipt?.receiptId ?? "missing"}`,
          approvalRef: "approval://dexterous-cell/operator-1",
          completedAt: nowISO8601(),
        },
      ],
      authorityTokenRefs: [`token://${token.tokenId}`],
      inspectionReceiptRefs: [],
      approvalRefs: ["approval://dexterous-cell/operator-1"],
      nonconformanceRefs: [],
      reworkRefs: [],
      shipmentDisposition: "hold",
      customerSafe: false,
    },
    signerPublicKey: issuer.publicKey,
    signFn: (payload) => sign(issuer.privateKey, payload),
  });

  if (driftDispatches !== 0 || substitutedDispatches !== 0) {
    throw new Error("Fail-closed paths dispatched a software adapter command");
  }

  return {
    fixtureId: fixture.fixtureId,
    claimsRemainSimulationOnly: true,
    simulatorBackend: simulator.backend,
    softwareOnlyOutcomes: simulator.records.map((record) => record.outcome),
    denyWithoutSimulation: denied.action,
    denyWithoutSimulationReason: denied.denial?.policyViolated,
    escalateAfterSimulation: escalated.action,
    assignedTier: escalated.assignedTier,
    brokerWithoutApproval: withoutApproval.ok ? undefined : withoutApproval.error.code,
    dispatched: approved.ok,
    softwareAdapterDispatches,
    substitutedLineage: substitutedDecision.action,
    substitutedLineageReason: substitutedDecision.denial?.policyViolated,
    unsafeSimulation: unsafeDecision.action,
    unsafeSimulationReason: unsafeDecision.denial?.policyViolated,
    worldDriftCode: drifted.ok ? undefined : drifted.error.code,
    safeStopCount,
    openPiDecision: openPiResult.ok ? openPiResult.value.decision.action : undefined,
    openPiDenialReason: openPiResult.ok ? openPiResult.value.decision.denial?.policyViolated : openPiResult.error.code,
    openPiSafeStopOnDisconnect: openPiSafeStops.includes("local OpenPI stub disconnected"),
    ledgerVerified: ledger.verifyChain().ok,
    ledgerEventTypes: ledger.getAll().map((event) => event.eventType),
    partTraceVerified: verifyPartTraceBundle(bundle, verify),
    partTraceHash: bundle.bundleHash,
  };
}
