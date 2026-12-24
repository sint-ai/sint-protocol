/**
 * SINT Protocol — Physical Constraint Checker.
 *
 * Validates that a request's parameters don't violate the
 * physical constraints in the agent's capability token.
 *
 * This is called BEFORE every physical action. Skipping
 * this check is a safety hazard.
 *
 * @module @sint/gate-policy-gateway/constraint-checker
 */

import type {
  KineticTightenedConstraints,
  Result,
  SintCapabilityToken,
  SintRequest,
} from "@pshkv/core";
import { ok, err } from "@pshkv/core";
import {
  validatePhysicalConstraints,
  type PhysicalActionContext,
} from "@pshkv/gate-capability-tokens";

/** Constraint check failure details. */
export interface ConstraintViolation {
  readonly constraint: string;
  readonly limit: number | string;
  readonly actual: number | string;
  readonly message: string;
}

function magnitude(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.abs(value) : Number.NaN;
}

function vectorMagnitude(value: unknown): number {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return Number.NaN;
  const vector = value as Record<string, unknown>;
  const coordinates = [vector["x"], vector["y"], vector["z"]];
  if (coordinates.every((coordinate) => coordinate === undefined)) return Number.NaN;
  if (coordinates.some((coordinate) => coordinate !== undefined
    && (typeof coordinate !== "number" || !Number.isFinite(coordinate)))) return Number.NaN;
  return Math.hypot(...coordinates.map((coordinate) => (coordinate as number | undefined) ?? 0));
}

/**
 * Extract physical action context from a SINT request.
 * Maps request params and physical context to the format
 * expected by the constraint validator.
 */
export function extractPhysicalContext(
  request: SintRequest,
): PhysicalActionContext {
  const params = request.params;
  const scalarVelocity = params["velocity"] ?? params["linear_velocity"];
  const scalarAngularVelocity = params["angular_velocity"];
  return {
    commandedForceNewtons:
      params["force"] !== undefined ? magnitude(params["force"])
        : request.physicalContext?.currentForceNewtons,
    commandedVelocityMps:
      scalarVelocity !== undefined ? magnitude(scalarVelocity)
        : params["linear"] !== undefined ? vectorMagnitude(params["linear"])
          : request.physicalContext?.currentVelocityMps,
    commandedTorqueNm: params["torque"] !== undefined ? magnitude(params["torque"])
      : request.physicalContext?.currentTorqueNm,
    commandedJerkMps3: params["jerk"] !== undefined ? magnitude(params["jerk"])
      : request.physicalContext?.currentJerkMps3,
    commandedAngularVelocityRps: scalarAngularVelocity !== undefined ? magnitude(scalarAngularVelocity)
      : params["angular"] !== undefined ? vectorMagnitude(params["angular"])
        : request.physicalContext?.currentAngularVelocityRps,
    currentContactForceNewtons: request.physicalContext?.currentContactForceNewtons,
    position: request.physicalContext?.currentPosition
      ? {
          x: request.physicalContext.currentPosition.x,
          y: request.physicalContext.currentPosition.y,
        }
      : undefined,
    humanPresenceDetected: request.physicalContext?.humanDetected,
  };
}

/**
 * Dynamic envelope overrides from environment-aware sensors.
 * These tighten (never loosen) the effective constraint limits from the token.
 * Used by the DynamicEnvelopePlugin to enforce distance-adaptive velocity caps.
 */
export interface EnvelopeOverrides {
  readonly jointLimits?: KineticTightenedConstraints["jointLimits"];
  readonly proximityMinMeters?: number;
  /** Tighter velocity limit (m/s) derived from obstacle proximity or safety zone. */
  readonly maxVelocityMps?: number;
  /** Tighter force limit (N) derived from proximity to fragile objects or humans. */
  readonly maxForceNewtons?: number;
  /** Tighter torque limit (Nm). A kinetic envelope can only lower this. */
  readonly maxTorqueNm?: number;
  /** Tighter jerk limit (m/s³). A kinetic envelope can only lower this. */
  readonly maxJerkMps3?: number;
  /** Tighter angular velocity limit (rad/s). A kinetic envelope can only lower this. */
  readonly maxAngularVelocityRps?: number;
}

/** Effective limit is the tighter of the token and an optional override. */
function tighter(tokenLimit: number | undefined, override: number | undefined): number | undefined {
  if (tokenLimit !== undefined && override !== undefined) return Math.min(tokenLimit, override);
  return override ?? tokenLimit;
}

/**
 * Check physical constraints and declared consequences for a request.
 *
 * @param overrides - Optional dynamic envelope overrides that further tighten
 *   the effective constraint limits. The effective limit is min(token, override).
 * @param kineticLimits - Additional consequence ceilings supplied by the kinetic provider.
 *
 * @example
 * ```ts
 * const result = checkConstraints(token, request);
 * if (!result.ok) {
 *   console.error("Constraint violated:", result.error);
 * }
 * ```
 */
export function checkConstraints(
  token: SintCapabilityToken,
  request: SintRequest,
  overrides?: EnvelopeOverrides,
  kineticLimits?: SintCapabilityToken["constraints"]["consequenceConstraints"],
): Result<true, ConstraintViolation[]> {
  const context = extractPhysicalContext(request);
  const violations: ConstraintViolation[] = [];

  // Effective limits: envelope overrides can only tighten token limits
  const effectiveMaxForce = tighter(token.constraints.maxForceNewtons, overrides?.maxForceNewtons);
  const effectiveMaxVelocity = tighter(token.constraints.maxVelocityMps, overrides?.maxVelocityMps);
  const effectiveMaxTorque = tighter(token.constraints.maxTorqueNm, overrides?.maxTorqueNm);
  const effectiveMaxJerk = tighter(token.constraints.maxJerkMps3, overrides?.maxJerkMps3);
  const effectiveMaxAngular = tighter(token.constraints.maxAngularVelocityRps, overrides?.maxAngularVelocityRps);

  const checkLimit = (
    constraint: string,
    limit: number | undefined,
    actual: number | undefined,
    unit: string,
    suffix = "",
  ): void => {
    if (limit === undefined || actual === undefined) return;
    if (!Number.isFinite(actual) || Math.abs(actual) > limit) {
      violations.push({
        constraint,
        limit,
        actual: Number.isFinite(actual) ? actual : "invalid",
        message: Number.isFinite(actual)
          ? `${constraint} ${actual}${unit} exceeds limit ${limit}${unit}${suffix}`
          : `${constraint} requires a finite numeric value`,
      });
    }
  };

  checkLimit("maxForceNewtons", effectiveMaxForce, context.commandedForceNewtons, "N",
    overrides?.maxForceNewtons !== undefined ? " (dynamic envelope)" : "");
  checkLimit("maxVelocityMps", effectiveMaxVelocity, context.commandedVelocityMps, "m/s",
    overrides?.maxVelocityMps !== undefined ? " (dynamic envelope)" : "");
  checkLimit("maxTorqueNm", effectiveMaxTorque, context.commandedTorqueNm, "Nm",
    overrides?.maxTorqueNm !== undefined ? " (dynamic envelope)" : "");
  checkLimit("maxJerkMps3", effectiveMaxJerk, context.commandedJerkMps3, "m/s³",
    overrides?.maxJerkMps3 !== undefined ? " (dynamic envelope)" : "");
  checkLimit("maxAngularVelocityRps", effectiveMaxAngular,
    context.commandedAngularVelocityRps, "rad/s",
    overrides?.maxAngularVelocityRps !== undefined ? " (dynamic envelope)" : "");
  checkLimit("contactForceThresholdN", token.constraints.contactForceThresholdN,
    context.currentContactForceNewtons, "N");

  const floor = overrides?.proximityMinMeters;
  const distance = request.physicalContext?.nearestObstacleMeters;
  if (floor !== undefined && (distance === undefined || !Number.isFinite(distance) || distance < floor)) {
    violations.push({
      constraint: "proximityMinMeters", limit: floor, actual: distance ?? "missing",
      message: `proximityMinMeters requires an observed clearance of at least ${floor}m`,
    });
  }

  // Every bound must be supported by one unambiguous live observation.
  if (overrides?.jointLimits?.length) {
    const observations = request.physicalContext?.jointStates ?? [];
    const states = new Map<string, typeof observations[number] | undefined>();
    for (const state of observations) {
      states.set(state.joint, states.has(state.joint) ? undefined : state);
    }
    for (const limit of overrides.jointLimits) {
      const state = states.get(limit.joint);
      for (const [field, bound, actual] of [
        ["positionRad", limit.maxPositionRad, state?.positionRad],
        ["velocityRps", limit.maxVelocityRps, state?.velocityRps],
        ["effortNm", limit.maxEffortNm, state?.effortNm],
      ] as const) {
        if (bound === undefined) continue;
        const constraint = `jointLimits.${limit.joint}.${field}`;
        // Position is a signed upper bound. Speed and effort limit either direction.
        if (actual === undefined || !Number.isFinite(actual)
          || (field === "positionRad" ? actual : Math.abs(actual)) > bound) {
          violations.push({
            constraint, limit: bound, actual: actual ?? "missing or duplicate",
            message: `${constraint} requires one observation within limit ${bound}`,
          });
        }
      }
    }
  }

  // Geofence check
  if (token.constraints.geofence && context.position) {
    const result = validatePhysicalConstraints(
      { geofence: token.constraints.geofence },
      { position: context.position },
    );
    if (!result.ok) {
      violations.push({
        constraint: "geofence",
        limit: "within polygon",
        actual: `(${context.position.x}, ${context.position.y})`,
        message: `Position outside geofence boundary`,
      });
    }
  }

  // Human presence check
  if (
    token.constraints.requiresHumanPresence === true &&
    context.humanPresenceDetected !== true
  ) {
    violations.push({
      constraint: "requiresHumanPresence",
      limit: "true",
      actual: String(context.humanPresenceDetected ?? false),
      message: "Human presence required but not detected",
    });
  }

  const signedLimits = token.constraints.consequenceConstraints;
  const consequence = request.consequenceContext;
  if ((signedLimits || kineticLimits) && !consequence) {
    violations.push({
      constraint: "consequenceContext",
      limit: "required",
      actual: "missing",
      message: signedLimits
        ? "Signed consequence constraints require an explicit consequence declaration"
        : "Kinetic consequence constraints require an explicit consequence declaration",
    });
  }

  // Intersect the two policies by requiring both to pass. This also rejects
  // disjoint currencies without conversion or rewriting the signed token.
  for (const [source, consequenceLimits] of [["token", signedLimits], ["kinetic", kineticLimits]] as const) {
    if (!consequenceLimits || !consequence) continue;
    const reversibilityOrder = { reversible: 0, compensatable: 1, irreversible: 2 } as const;
    if (
      consequenceLimits.maxReversibility !== undefined &&
      reversibilityOrder[consequence.reversibility] > reversibilityOrder[consequenceLimits.maxReversibility]
    ) {
      violations.push({
        constraint: "maxReversibility",
        limit: consequenceLimits.maxReversibility,
        actual: consequence.reversibility,
        message: `Action reversibility ${consequence.reversibility} exceeds ${source} limit ${consequenceLimits.maxReversibility}`,
      });
    }

    const numericLimits = [
      ["maxAffectedEntities", consequenceLimits.maxAffectedEntities, consequence.affectedEntities],
      ["maxOperationalDurationMs", consequenceLimits.maxOperationalDurationMs, consequence.operationalDurationMs],
      ["maxPropagationDepth", consequenceLimits.maxPropagationDepth, consequence.propagationDepth],
    ] as const;
    for (const [constraint, limit, actual] of numericLimits) {
      if (limit !== undefined && actual === undefined) {
        violations.push({ constraint, limit, actual: "missing", message: `${constraint} requires a declared consequence value` });
      } else if (limit !== undefined && actual !== undefined && actual > limit) {
        violations.push({ constraint, limit, actual, message: `${constraint} limit ${limit} exceeded by ${actual}` });
      }
    }

    const monetaryLimit = consequenceLimits.maxMonetaryValue;
    const monetaryValue = consequence.monetaryValue;
    if (monetaryLimit && monetaryValue) {
      if (monetaryLimit.currency !== monetaryValue.currency || monetaryValue.amount > monetaryLimit.amount) {
        violations.push({
          constraint: "maxMonetaryValue",
          limit: `${monetaryLimit.amount} ${monetaryLimit.currency}`,
          actual: `${monetaryValue.amount} ${monetaryValue.currency}`,
          message: `Monetary exposure exceeds the ${source === "token" ? "signed token" : source} limit or uses a different currency`,
        });
      }
    } else if (monetaryLimit) {
      violations.push({
        constraint: "maxMonetaryValue",
        limit: `${monetaryLimit.amount} ${monetaryLimit.currency}`,
        actual: "missing",
        message: "maxMonetaryValue requires a declared monetary consequence",
      });
    }
  }

  if (violations.length > 0) {
    return err(violations);
  }

  return ok(true);
}
