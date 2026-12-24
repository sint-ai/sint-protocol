/**
 * SINT Protocol — Public schema catalog.
 *
 * Machine-readable JSON Schema documents for public artifacts.
 *
 * @module @sint/core/constants/schema-catalog
 */

/**
 * Shape of a JSON Schema document carried by `SINT_SCHEMA_CATALOG`.
 * A plain string-keyed record is used rather than a strict JSON Schema
 * type so that draft-2020-12 features (such as `$dynamicRef`) remain
 * representable as the spec evolves.
 */
export type JsonSchemaDoc = Record<string, unknown>;

const CAPABILITY_TOKEN_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/capability-token.schema.json",
  title: "SINT CapabilityToken",
  type: "object",
  required: [
    "tokenId",
    "issuer",
    "subject",
    "resource",
    "actions",
    "constraints",
    "delegationChain",
    "issuedAt",
    "expiresAt",
    "revocable",
    "signature",
  ],
  properties: {
    tokenId: { type: "string" },
    issuer: { type: "string" },
    subject: { type: "string" },
    resource: { type: "string" },
    actions: { type: "array", items: { type: "string" } },
    constraints: { type: "object" },
    modelConstraints: { type: "object" },
    regulatedDataPolicy: { type: "object" },
    attestationRequirements: { type: "object" },
    verifiableComputeRequirements: { type: "object" },
    executionEnvelope: { type: "object" },
    humanAuthorityRequirements: { type: "object" },
    deploymentEnvelope: { type: "object" },
    manufacturingEnvelope: { type: "object" },
    delegationChain: { type: "object" },
    issuedAt: { type: "string", format: "date-time" },
    expiresAt: { type: "string", format: "date-time" },
    revocable: { type: "boolean" },
    revocationEndpoint: { type: "string" },
    signature: { type: "string" },
  },
  additionalProperties: false,
};

const REQUEST_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/request.schema.json",
  title: "SINT Request",
  type: "object",
  required: ["requestId", "timestamp", "agentId", "tokenId", "resource", "action", "params"],
  properties: {
    requestId: { type: "string" },
    timestamp: { type: "string", format: "date-time" },
    agentId: { type: "string" },
    tokenId: { type: "string" },
    resource: { type: "string" },
    action: { type: "string" },
    params: { type: "object" },
    physicalContext: {
      type: "object",
      properties: {
        humanDetected: { type: "boolean" },
        currentForceNewtons: { type: "number", minimum: 0 },
        currentVelocityMps: { type: "number", minimum: 0 },
        currentPosition: {
          type: "object",
          properties: {
            x: { type: "number" },
            y: { type: "number" },
            z: { type: "number" },
          },
          additionalProperties: false,
        },
        currentHeadingDeg: { type: "number", minimum: -360, maximum: 360 },
        localizationConfidence: { type: "number", minimum: 0, maximum: 1 },
        localizationObservedAt: { type: "string", format: "date-time" },
        frameId: { type: "string" },
        localizationSource: { type: "string" },
      },
      additionalProperties: false,
    },
    recentActions: { type: "array", items: { type: "string" } },
    executionContext: {
      type: "object",
      properties: {
        deploymentProfile: { type: "string" },
        siteId: { type: "string" },
        bridgeId: { type: "string" },
        bridgeProtocol: { type: "string" },
        executor: {
          type: "object",
          properties: {
            runtimeId: { type: "string" },
            nodeId: { type: "string" },
            did: { type: "string" },
            host: { type: "string" },
          },
          additionalProperties: false,
        },
        model: {
          type: "object",
          properties: {
            modelId: { type: "string" },
            modelVersion: { type: "string" },
            modelFingerprintHash: { type: "string" },
          },
          additionalProperties: false,
        },
        attestation: {
          type: "object",
          properties: {
            grade: { type: "integer", minimum: 0, maximum: 3 },
            teeBackend: {
              type: "string",
              enum: ["intel-sgx", "arm-trustzone", "amd-sev", "tpm2", "none"],
            },
            quoteRef: { type: "string" },
          },
          additionalProperties: false,
        },
        verifiableCompute: {
          type: "object",
          properties: {
            proofType: {
              type: "string",
              enum: ["risc0-groth16", "sp1-groth16", "snark", "stark", "tee-attested"],
            },
            proofRef: { type: "string" },
            proofHash: { type: "string" },
            publicInputsHash: { type: "string" },
            generatedAt: { type: "string", format: "date-time" },
            verifierRef: { type: "string" },
          },
          additionalProperties: false,
        },
        hardwareSafety: {
          type: "object",
          properties: {
            permitState: { type: "string", enum: ["granted", "denied", "unknown", "stale"] },
            interlockState: { type: "string", enum: ["closed", "open", "fault", "unknown"] },
            estopState: { type: "string", enum: ["clear", "triggered", "unknown"] },
            observedAt: { type: "string", format: "date-time" },
            controllerId: { type: "string" },
          },
          additionalProperties: false,
        },
        preapprovedCorridor: {
          type: "object",
          properties: {
            corridorId: { type: "string" },
            missionType: {
              type: "string",
              enum: ["logistics", "casualty_evac", "civilian_rescue", "inspection", "security", "combat"],
            },
            expiresAt: { type: "string", format: "date-time" },
            maxDeviationMeters: { type: "number", minimum: 0 },
            maxHeadingDeviationDeg: { type: "number", minimum: 0, maximum: 180 },
          },
          additionalProperties: false,
        },
        corridorOccupants: {
          type: "array",
          items: {
            type: "object",
            properties: {
              robotId: { type: "string" },
              corridorId: { type: "string" },
              position: {
                type: "object",
                properties: {
                  x: { type: "number" },
                  y: { type: "number" },
                },
                additionalProperties: false,
              },
            },
            additionalProperties: false,
          },
        },
        humanAuthority: {
          type: "object",
          properties: {
            principalRef: { type: "string" },
            assuranceLevel: {
              type: "string",
              enum: ["humanhood", "uniqueness", "delegation", "contextual_binding"],
            },
            proofRef: { type: "string" },
            proofHash: { type: "string" },
            verifierRef: { type: "string" },
            observedAt: { type: "string", format: "date-time" },
            revokedAt: { type: "string", format: "date-time" },
            binding: { type: "object" },
            delegationChain: { type: "object" },
          },
          additionalProperties: false,
        },
        deploymentEvidence: {
          type: "array",
          items: {
            type: "object",
            properties: {
              evidenceType: { type: "string" },
              evidenceRef: { type: "string" },
              proofHash: { type: "string" },
              verifierRef: { type: "string" },
              observedAt: { type: "string", format: "date-time" },
              maxAgeMs: { type: "integer", minimum: 1 },
            },
            additionalProperties: false,
          },
        },
        manufacturingExecution: {
          type: "object",
          properties: {
            partNumber: { type: "string" },
            revision: { type: "string" },
            drawingDigest: { type: "string" },
            modelDigest: { type: "string" },
            camProgramDigest: { type: "string" },
            machineId: { type: "string" },
            cellId: { type: "string" },
            fixtureSet: { type: "array", items: { type: "string" } },
            toolingSet: { type: "array", items: { type: "string" } },
            materialLotId: { type: "string" },
            materialSubstitution: { type: "string" },
            allowedMaterialSubstitutions: { type: "array", items: { type: "string" } },
            routeId: { type: "string" },
            routeStep: { type: "integer", minimum: 0 },
            qualityPlanDigest: { type: "string" },
            inspectionReceiptRef: { type: "string" },
            inspectionStatus: { type: "string", enum: ["pass", "conditional", "fail"] },
            inspectedAt: { type: "string", format: "date-time" },
            inspectionReceipt: {
              type: "object",
              properties: {
                receiptId: { type: "string" },
                receiptRef: { type: "string" },
                partNumber: { type: "string" },
                revision: { type: "string" },
                inspectionPlanDigest: { type: "string" },
                machineId: { type: "string" },
                cellId: { type: "string" },
                instrumentId: { type: "string" },
                calibrationState: {
                  type: "string",
                  enum: ["fresh", "stale", "expired", "unknown"],
                },
                calibrationValidUntil: { type: "string", format: "date-time" },
                measuredFeatureResults: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      featureName: { type: "string" },
                      measuredValue: { type: "number" },
                      nominalValue: { type: "number" },
                      lowerTolerance: { type: "number" },
                      upperTolerance: { type: "number" },
                      unit: { type: "string" },
                      withinTolerance: { type: "boolean" },
                    },
                    additionalProperties: false,
                  },
                },
                disposition: {
                  type: "string",
                  enum: ["pass", "conditional", "fail"],
                },
                approverRef: { type: "string" },
                nonconformanceRef: { type: "string" },
                reworkRef: { type: "string" },
                inspectedAt: { type: "string", format: "date-time" },
                evidenceRef: { type: "string" },
              },
              additionalProperties: false,
            },
            flowdownTags: { type: "array", items: { type: "string" } },
          },
          additionalProperties: false,
        },
        simulationEvidence: { type: "object" },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
};

const DEPLOYMENT_ENVELOPE_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/deployment-envelope.schema.json",
  title: "SINT DeploymentEnvelopeBase",
  type: "object",
  properties: {
    envelopeId: { type: "string" },
    contextualBinding: {
      type: "object",
      properties: {
        deploymentProfile: { type: "string" },
        siteId: { type: "string" },
        bridgeId: { type: "string" },
        bridgeProtocol: { type: "string" },
        robotId: { type: "string" },
        fleetId: { type: "string" },
        controllerId: { type: "string" },
        zoneId: { type: "string" },
        resource: { type: "string" },
        action: { type: "string" },
      },
      additionalProperties: false,
    },
    proofFreshness: {
      type: "object",
      properties: {
        maxProofAgeMs: { type: "integer", minimum: 1 },
        requireObservedAt: { type: "boolean" },
      },
      additionalProperties: false,
    },
    requiredEvidenceRefs: {
      type: "array",
      items: {
        type: "object",
        properties: {
          evidenceType: { type: "string" },
          evidenceRef: { type: "string" },
          proofHash: { type: "string" },
          verifierRef: { type: "string" },
          observedAt: { type: "string", format: "date-time" },
          maxAgeMs: { type: "integer", minimum: 1 },
        },
        additionalProperties: false,
      },
    },
    allowedVerifiers: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

const MANUFACTURING_EXECUTION_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/manufacturing-execution-envelope.schema.json",
  title: "SINT ManufacturingExecutionEnvelope",
  type: "object",
  properties: {
    envelopeId: { type: "string" },
    contextualBinding: { type: "object" },
    proofFreshness: { type: "object" },
    requiredEvidenceRefs: { type: "array", items: { type: "object" } },
    allowedVerifiers: { type: "array", items: { type: "string" } },
    partNumber: { type: "string" },
    revision: { type: "string" },
    drawingDigest: { type: "string" },
    modelDigest: { type: "string" },
    camProgramDigest: { type: "string" },
    machineId: { type: "string" },
    cellId: { type: "string" },
    fixtureSet: { type: "array", items: { type: "string" } },
    toolingSet: { type: "array", items: { type: "string" } },
    materialLotId: { type: "string" },
    allowedMaterialSubstitutions: { type: "array", items: { type: "string" } },
    routeId: { type: "string" },
    maxRouteStep: { type: "integer", minimum: 0 },
    qualityPlanDigest: { type: "string" },
    inspectionRequired: { type: "boolean" },
    flowdownTags: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

const INSPECTION_RECEIPT_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/inspection-receipt.schema.json",
  title: "SINT InspectionReceipt",
  type: "object",
  required: ["receiptId", "calibrationState", "measuredFeatureResults", "disposition", "inspectedAt"],
  properties: {
    receiptId: { type: "string" },
    receiptRef: { type: "string" },
    partNumber: { type: "string" },
    revision: { type: "string" },
    inspectionPlanDigest: { type: "string" },
    machineId: { type: "string" },
    cellId: { type: "string" },
    instrumentId: { type: "string" },
    calibrationState: {
      type: "string",
      enum: ["fresh", "stale", "expired", "unknown"],
    },
    calibrationValidUntil: { type: "string", format: "date-time" },
    measuredFeatureResults: {
      type: "array",
      items: {
        type: "object",
        properties: {
          featureName: { type: "string" },
          measuredValue: { type: "number" },
          nominalValue: { type: "number" },
          lowerTolerance: { type: "number" },
          upperTolerance: { type: "number" },
          unit: { type: "string" },
          withinTolerance: { type: "boolean" },
        },
        additionalProperties: false,
      },
    },
    disposition: {
      type: "string",
      enum: ["pass", "conditional", "fail"],
    },
    approverRef: { type: "string" },
    nonconformanceRef: { type: "string" },
    reworkRef: { type: "string" },
    inspectedAt: { type: "string", format: "date-time" },
    evidenceRef: { type: "string" },
  },
  additionalProperties: false,
};

const POLICY_DECISION_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/policy-decision.schema.json",
  title: "SINT PolicyDecision",
  type: "object",
  required: ["requestId", "timestamp", "action", "assignedTier", "assignedRisk"],
  properties: {
    requestId: { type: "string" },
    timestamp: { type: "string", format: "date-time" },
    action: { type: "string", enum: ["allow", "deny", "escalate", "transform"] },
    escalation: {
      type: "object",
      properties: {
        requiredTier: { type: "string" },
        reason: { type: "string" },
        timeoutMs: { type: "number" },
        fallbackAction: { type: "string", enum: ["deny", "safe-stop"] },
        approvalQuorum: { $ref: "#/definitions/ApprovalQuorum" },
      },
      additionalProperties: true,
    },
    denial: { type: "object" },
    transformations: { type: "object" },
    assignedTier: { type: "string" },
    assignedRisk: { type: "string" },
  },
  additionalProperties: false,
  definitions: {
    ApprovalQuorum: {
      type: "object",
      required: ["required", "authorized"],
      properties: {
        required: { type: "integer", minimum: 1 },
        authorized: { type: "array", items: { type: "string" } },
      },
      additionalProperties: false,
    },
  },
};

const HUMAN_AUTHORITY_PROOF_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/human-authority-proof.schema.json",
  title: "SINT HumanAuthorityProof",
  type: "object",
  required: ["principalRef", "assuranceLevel"],
  properties: {
    principalRef: { type: "string" },
    assuranceLevel: {
      type: "string",
      enum: ["humanhood", "uniqueness", "delegation", "contextual_binding"],
    },
    proofRef: { type: "string" },
    proofHash: { type: "string" },
    verifierRef: { type: "string" },
    observedAt: { type: "string", format: "date-time" },
    revokedAt: { type: "string", format: "date-time" },
    binding: { type: "object" },
    delegationChain: { type: "object" },
  },
  additionalProperties: false,
};

const HUMAN_AUTHORITY_REQUIREMENTS_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/human-authority-requirements.schema.json",
  title: "SINT HumanAuthorityRequirements",
  type: "object",
  required: ["requiredAssuranceLevel"],
  properties: {
    requiredAssuranceLevel: {
      type: "string",
      enum: ["humanhood", "uniqueness", "delegation", "contextual_binding"],
    },
    allowedProofProviders: { type: "array", items: { type: "string" } },
    maxProofAgeMs: { type: "integer", minimum: 1 },
    requiredBinding: { type: "object" },
    allowedDelegationDepth: { type: "integer", minimum: 0 },
    requireUniquePrincipal: { type: "boolean" },
  },
  additionalProperties: false,
};

const EVIDENCE_EVENT_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/evidence-event.schema.json",
  title: "SINT EvidenceEvent",
  type: "object",
  required: [
    "eventId",
    "sequenceNumber",
    "timestamp",
    "eventType",
    "agentId",
    "payload",
    "previousHash",
    "hash",
  ],
  properties: {
    eventId: { type: "string" },
    sequenceNumber: { type: "string" },
    timestamp: { type: "string", format: "date-time" },
    eventType: { type: "string" },
    agentId: { type: "string" },
    tokenId: { type: "string" },
    payload: { type: "object" },
    hashAlgorithm: { type: "string", enum: ["sha256", "sha384", "sha512"] },
    previousHash: { type: "string" },
    hash: { type: "string" },
  },
  additionalProperties: false,
};

const APPROVAL_RESOLUTION_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/approval-resolution.schema.json",
  title: "SINT ApprovalResolution",
  type: "object",
  required: ["status", "by"],
  properties: {
    status: { type: "string", enum: ["approved", "denied"] },
    by: { type: "string" },
    reason: { type: "string" },
  },
  additionalProperties: false,
};

const BRIDGE_PROFILE_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/bridge-profile.schema.json",
  title: "SINT BridgeProfile",
  type: "object",
  required: ["bridgeId", "protocol", "version", "resourcePattern", "defaultTierByAction"],
  properties: {
    bridgeId: { type: "string" },
    protocol: { type: "string" },
    version: { type: "string" },
    resourcePattern: { type: "string" },
    defaultTierByAction: { type: "object" },
    notes: { type: "string" },
  },
  additionalProperties: false,
};

const CONSTRAINT_ENVELOPE_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/constraint-envelope.schema.json",
  title: "SINT ConstraintEnvelope",
  type: "object",
  description:
    "Canonical SINT constraint language envelope for physical, behavioral, model, attestation, and corridor controls.",
  properties: {
    version: {
      type: "string",
      enum: ["cl-1.0"],
      description: "Constraint language schema version.",
    },
    mode: {
      type: "string",
      enum: ["static-token", "dynamic-runtime", "corridor-preapproved"],
      description: "Operational enforcement mode for this envelope.",
    },
    physical: {
      type: "object",
      properties: {
        maxForceNewtons: { type: "number", minimum: 0 },
        maxVelocityMps: { type: "number", minimum: 0 },
        maxTorqueNm: { type: "number", minimum: 0 },
        maxJerkMps3: { type: "number", minimum: 0 },
        maxAngularVelocityRps: { type: "number", minimum: 0 },
        contactForceThresholdN: { type: "number", minimum: 0 },
        requiresHumanPresence: { type: "boolean" },
        maxRepetitions: { type: "integer", minimum: 1 },
        rateLimit: {
          type: "object",
          properties: {
            maxCalls: { type: "integer", minimum: 1 },
            windowMs: { type: "integer", minimum: 1 },
          },
          required: ["maxCalls", "windowMs"],
          additionalProperties: false,
        },
        geofence: {
          type: "object",
          properties: {
            coordinates: {
              type: "array",
              minItems: 3,
              items: {
                type: "array",
                minItems: 2,
                maxItems: 2,
                items: { type: "number" },
              },
            },
          },
          required: ["coordinates"],
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    behavioral: {
      type: "object",
      properties: {
        maxCallsPerMinute: { type: "integer", minimum: 1 },
        allowedPatterns: { type: "array", items: { type: "string" } },
        deniedPatterns: { type: "array", items: { type: "string" } },
        maxPayloadBytes: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
    model: {
      type: "object",
      properties: {
        allowedModelIds: { type: "array", items: { type: "string" } },
        maxModelVersion: { type: "string" },
        modelFingerprintHash: { type: "string" },
      },
      additionalProperties: false,
    },
    attestation: {
      type: "object",
      properties: {
        minAttestationGrade: { type: "integer", minimum: 0, maximum: 3 },
        allowedTeeBackends: {
          type: "array",
          items: {
            type: "string",
            enum: ["intel-sgx", "arm-trustzone", "amd-sev", "tpm2", "none"],
          },
        },
        requireForTiers: {
          type: "array",
          items: {
            type: "string",
            enum: ["T0_observe", "T1_prepare", "T2_act", "T3_commit"],
          },
        },
      },
      additionalProperties: false,
    },
    dynamic: {
      type: "object",
      properties: {
        tightenOnly: { type: "boolean" },
        pluginRef: { type: "string" },
        observedAt: { type: "string", format: "date-time" },
        evidenceRequired: { type: "boolean" },
      },
      additionalProperties: false,
    },
    execution: {
      type: "object",
      properties: {
        corridorId: { type: "string" },
        missionType: {
          type: "string",
          enum: ["logistics", "casualty_evac", "civilian_rescue", "inspection", "security", "combat"],
        },
        expiresAt: { type: "string", format: "date-time" },
        maxDeviationMeters: { type: "number", minimum: 0 },
        maxHeadingDeviationDeg: { type: "number", minimum: 0, maximum: 180 },
        maxVelocityMps: { type: "number", minimum: 0 },
        maxForceNewtons: { type: "number", minimum: 0 },
        requiresSpatialProof: { type: "boolean" },
        maxLocalizationAgeMs: { type: "number", minimum: 0 },
        minLocalizationConfidence: { type: "number", minimum: 0, maximum: 1 },
        frameId: { type: "string" },
        maxRobotsPerZone: { type: "integer", minimum: 1 },
        minConvoySpacingMeters: { type: "number", minimum: 0 },
        noGoZones: { type: "array" },
      },
      additionalProperties: false,
    },
    /**
     * Backward-compatible aliases for pre-v1 envelope fields.
     * Deprecated: use execution.{...} instead.
     */
    corridorId: { type: "string" },
    expiresAt: { type: "string", format: "date-time" },
    maxDeviationMeters: { type: "number", minimum: 0 },
    maxHeadingDeviationDeg: { type: "number", minimum: 0, maximum: 180 },
    maxVelocityMps: { type: "number", minimum: 0 },
    maxForceNewtons: { type: "number", minimum: 0 },
    extensions: {
      type: "object",
      description: "Vendor-specific additive extensions that do not alter core semantics.",
      additionalProperties: true,
    },
  },
  additionalProperties: false,
};

const SITE_PROFILE_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/site-profile.schema.json",
  title: "SINT SiteProfile",
  type: "object",
  required: ["siteId", "deploymentProfile", "bridges"],
  properties: {
    siteId: { type: "string" },
    deploymentProfile: { type: "string" },
    bridges: { type: "array", items: { type: "string" } },
    defaultEscalationTheta: { type: "number", minimum: 0 },
    notes: { type: "string" },
  },
  additionalProperties: false,
};

const APPROVAL_QUORUM_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/approval-quorum.schema.json",
  title: "SINT ApprovalQuorum",
  type: "object",
  required: ["required", "authorized"],
  properties: {
    required: { type: "integer", minimum: 1 },
    authorized: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

const REVOCATION_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/revocation.schema.json",
  title: "SINT Revocation",
  type: "object",
  required: ["tokenId", "reason", "revokedBy", "timestamp"],
  properties: {
    tokenId: { type: "string" },
    reason: { type: "string" },
    revokedBy: { type: "string" },
    timestamp: { type: "string", format: "date-time" },
  },
  additionalProperties: false,
};

const TIER_COMPLIANCE_CROSSWALK_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/tier-compliance-crosswalk.schema.json",
  title: "SINT Tier Compliance Crosswalk",
  type: "object",
  required: ["tier", "consequenceClass", "mappings"],
  properties: {
    tier: { type: "string", enum: ["T0_observe", "T1_prepare", "T2_act", "T3_commit"] },
    consequenceClass: {
      type: "string",
      enum: ["monitoring", "bounded-write", "physical-state-change", "irreversible-commit"],
    },
    mappings: {
      type: "array",
      items: {
        type: "object",
        required: ["framework", "reference", "requirement", "sintEnforcement"],
        properties: {
          framework: {
            type: "string",
            enum: ["nist-ai-rmf-1.0", "iso-iec-42001-2023", "eu-ai-act-2024-1689"],
          },
          reference: { type: "string" },
          requirement: { type: "string" },
          sintEnforcement: { type: "string" },
        },
        additionalProperties: false,
      },
      minItems: 1,
    },
  },
  additionalProperties: false,
};

const MISSION_MANIFEST_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/mission-manifest.schema.json",
  title: "SINT MissionManifest",
  type: "object",
  required: [
    "manifestId",
    "protocolVersion",
    "manifestVersion",
    "issuer",
    "platformId",
    "platformIdentity",
    "missionClass",
    "validFrom",
    "validUntil",
    "resources",
    "actions",
    "effectConstraints",
    "approvalPolicy",
    "abortConditions",
    "maxDelegationDepth",
    "delegationDepth",
    "policyHash",
    "signature",
  ],
  properties: {
    manifestId: { type: "string" },
    protocolVersion: { type: "string" },
    manifestVersion: { type: "integer", minimum: 1 },
    issuer: { type: "string" },
    platformId: { type: "string" },
    platformIdentity: { type: "string" },
    missionClass: {
      type: "string",
      enum: [
        "logistics",
        "casualty_evac",
        "civilian_rescue",
        "inspection",
        "isr",
        "force_protection",
        "counter_uas",
        "operator_supervised_effects",
      ],
    },
    validFrom: { type: "string", format: "date-time" },
    validUntil: { type: "string", format: "date-time" },
    resources: { type: "array", items: { type: "string" }, minItems: 1 },
    actions: { type: "array", items: { type: "string" }, minItems: 1 },
    geographicBounds: { type: "object" },
    effectConstraints: { type: "array", items: { type: "object" } },
    approvalPolicy: { type: "object" },
    abortConditions: { type: "array", items: { type: "object" }, minItems: 1 },
    maxDelegationDepth: { type: "integer", minimum: 0 },
    parentManifestId: { type: "string" },
    delegationDepth: { type: "integer", minimum: 0 },
    policyHash: { type: "string" },
    signature: { type: "string" },
  },
  additionalProperties: false,
};

const AUTHORITY_DECISION_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/authority-decision.schema.json",
  title: "SINT AuthorityDecision",
  type: "object",
  required: ["actionRef", "manifestId", "action", "evaluatedAt"],
  properties: {
    actionRef: { type: "string" },
    manifestId: { type: "string" },
    action: { type: "string", enum: ["allow", "deny", "escalate"] },
    evaluatedAt: { type: "string", format: "date-time" },
    reasonCode: {
      type: "string",
      enum: [
        "MANIFEST_NOT_YET_VALID",
        "MANIFEST_EXPIRED",
        "MANIFEST_SUPERSEDED",
        "WRONG_PLATFORM",
        "RESOURCE_OUT_OF_SCOPE",
        "ACTION_OUT_OF_SCOPE",
        "OUTSIDE_GEOGRAPHIC_BOUNDS",
        "EFFECT_NOT_AUTHORIZED",
        "EFFECT_USE_LIMIT_EXCEEDED",
        "ACTION_REPLAY_DETECTED",
        "OPERATOR_AUTHORIZATION_REQUIRED",
        "OPERATOR_DENIED",
        "APPROVAL_QUORUM_NOT_MET",
        "AUTHORIZATION_STALE",
        "AUTHORITY_REVOKED",
        "AUTONOMY_COMPROMISED",
        "COMMUNICATIONS_POLICY_VIOLATION",
        "ABORT_REQUIRED",
      ],
    },
    reason: { type: "string" },
    requiredApprovalQuorum: { type: "integer", minimum: 0 },
    observedApprovalCount: { type: "integer", minimum: 0 },
    abortResponse: {
      type: "string",
      enum: ["terminate", "hold", "return_to_safe_state"],
    },
  },
  additionalProperties: false,
};

const MISSION_EVIDENCE_BUNDLE_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/mission-evidence-bundle.schema.json",
  title: "SINT MissionEvidenceBundle",
  type: "object",
  required: [
    "bundleId",
    "manifestId",
    "actionRef",
    "platformId",
    "authorityDecision",
    "operatorAuthorizations",
    "sensorProvenance",
    "softwareVersion",
    "manifestVersion",
    "gateReceiptEventId",
    "outcome",
    "generatedAt",
    "bundleHash",
    "signerPublicKey",
    "signature",
  ],
  properties: {
    bundleId: { type: "string" },
    manifestId: { type: "string" },
    actionRef: { type: "string" },
    platformId: { type: "string" },
    authorityDecision: AUTHORITY_DECISION_SCHEMA,
    operatorAuthorizations: { type: "array", items: { type: "object" } },
    sensorProvenance: { type: "array", items: { type: "object" } },
    softwareVersion: { type: "string" },
    manifestVersion: { type: "integer", minimum: 1 },
    gateReceiptEventId: { type: "string" },
    completionReceiptEventId: { type: "string" },
    outcome: {
      type: "string",
      enum: ["not_executed", "completed", "failed", "aborted"],
    },
    generatedAt: { type: "string", format: "date-time" },
    previousBundleHash: { type: "string" },
    bundleHash: { type: "string" },
    signerPublicKey: { type: "string" },
    signature: { type: "string" },
  },
  additionalProperties: false,
};

const TRACE_BUNDLE_BASE_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/trace-bundle.schema.json",
  title: "SINT TraceBundleBase",
  type: "object",
  required: [
    "bundleId",
    "traceKind",
    "generatedAt",
    "evidenceArtifacts",
    "bundleHash",
    "signerPublicKey",
    "signature",
  ],
  properties: {
    bundleId: { type: "string" },
    traceKind: { type: "string" },
    generatedAt: { type: "string", format: "date-time" },
    evidenceArtifacts: { type: "array", items: { type: "object" } },
    redactionProfile: { type: "object" },
    correctionEvents: { type: "array", items: { type: "object" } },
    previousBundleHash: { type: "string" },
    bundleHash: { type: "string" },
    signerPublicKey: { type: "string" },
    signature: { type: "string" },
  },
  additionalProperties: false,
};

const PART_TRACE_BUNDLE_SCHEMA: JsonSchemaDoc = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://schemas.sint.ai/factory-part-trace-bundle.schema.json",
  title: "SINT PartTraceBundle",
  type: "object",
  required: [
    "bundleId",
    "traceKind",
    "generatedAt",
    "evidenceArtifacts",
    "bundleHash",
    "signerPublicKey",
    "signature",
    "partNumber",
    "routeSteps",
    "authorityTokenRefs",
    "inspectionReceiptRefs",
    "approvalRefs",
    "nonconformanceRefs",
    "reworkRefs",
    "shipmentDisposition",
  ],
  properties: {
    bundleId: { type: "string" },
    traceKind: { const: "factory-part" },
    generatedAt: { type: "string", format: "date-time" },
    evidenceArtifacts: { type: "array", items: { type: "object" } },
    redactionProfile: { type: "object" },
    correctionEvents: { type: "array", items: { type: "object" } },
    previousBundleHash: { type: "string" },
    bundleHash: { type: "string" },
    signerPublicKey: { type: "string" },
    signature: { type: "string" },
    partNumber: { type: "string" },
    revision: { type: "string" },
    materialLotId: { type: "string" },
    routeId: { type: "string" },
    routeSteps: {
      type: "array",
      items: {
        type: "object",
        properties: {
          stepId: { type: "string" },
          operation: { type: "string" },
          machineId: { type: "string" },
          cellId: { type: "string" },
          programDigest: { type: "string" },
          simulationReceiptRef: { type: "string" },
          inspectionReceiptRef: { type: "string" },
          approvalRef: { type: "string" },
          completedAt: { type: "string", format: "date-time" },
        },
        additionalProperties: false,
      },
    },
    authorityTokenRefs: { type: "array", items: { type: "string" } },
    inspectionReceiptRefs: { type: "array", items: { type: "string" } },
    approvalRefs: { type: "array", items: { type: "string" } },
    nonconformanceRefs: { type: "array", items: { type: "string" } },
    reworkRefs: { type: "array", items: { type: "string" } },
    shipmentDisposition: {
      type: "string",
      enum: ["release", "hold", "quarantine", "ship"],
    },
    customerSafe: { type: "boolean" },
  },
  additionalProperties: false,
};

/**
 * Registry of public JSON Schema documents for every SINT wire type.
 *
 * Keyed by short slug (e.g. `"capability-token"`, `"policy-decision"`).
 * Consumers use this catalog to (a) publish the canonical machine-readable
 * schema set for the protocol, (b) validate wire messages at boundaries
 * where strict typing is unavailable, and (c) generate SDKs in non-TS
 * languages.
 *
 * @example
 * ```ts
 * import Ajv from "ajv";
 * import { SINT_SCHEMA_CATALOG } from "@pshkv/core";
 *
 * const ajv = new Ajv({ strict: false });
 * const validateToken = ajv.compile(SINT_SCHEMA_CATALOG["capability-token"]);
 * if (!validateToken(incoming)) throw new Error("invalid token");
 * ```
 */
export const SINT_SCHEMA_CATALOG: Readonly<Record<string, JsonSchemaDoc>> = {
  "capability-token": CAPABILITY_TOKEN_SCHEMA,
  request: REQUEST_SCHEMA,
  "policy-decision": POLICY_DECISION_SCHEMA,
  "evidence-event": EVIDENCE_EVENT_SCHEMA,
  "constraint-envelope": CONSTRAINT_ENVELOPE_SCHEMA,
  "approval-resolution": APPROVAL_RESOLUTION_SCHEMA,
  "approval-quorum": APPROVAL_QUORUM_SCHEMA,
  "bridge-profile": BRIDGE_PROFILE_SCHEMA,
  "site-profile": SITE_PROFILE_SCHEMA,
  revocation: REVOCATION_SCHEMA,
  "tier-compliance-crosswalk": TIER_COMPLIANCE_CROSSWALK_SCHEMA,
  "mission-manifest": MISSION_MANIFEST_SCHEMA,
  "authority-decision": AUTHORITY_DECISION_SCHEMA,
  "mission-evidence-bundle": MISSION_EVIDENCE_BUNDLE_SCHEMA,
  "trace-bundle": TRACE_BUNDLE_BASE_SCHEMA,
  "factory-part-trace-bundle": PART_TRACE_BUNDLE_SCHEMA,
  "manufacturing-execution-envelope": MANUFACTURING_EXECUTION_SCHEMA,
  "inspection-receipt": INSPECTION_RECEIPT_SCHEMA,
  "human-authority-proof": HUMAN_AUTHORITY_PROOF_SCHEMA,
  "human-authority-requirements": HUMAN_AUTHORITY_REQUIREMENTS_SCHEMA,
  "deployment-envelope": DEPLOYMENT_ENVELOPE_SCHEMA,
} as const;
