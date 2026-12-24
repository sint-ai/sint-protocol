/**
 * SINT Bridge-ROS2 — Interceptor.
 *
 * Intercepts ROS 2 topic publishes, subscriptions, service calls,
 * and action goals through the SINT Policy Gateway.
 *
 * @module @sint/bridge-ros2/ros2-interceptor
 */

import type { SintRequest } from "@pshkv/core";
import type { PolicyGateway } from "@pshkv/gate-policy-gateway";
import { generateUUIDv7, nowISO8601 } from "@pshkv/gate-capability-tokens";
import type {
  ROS2TopicMessage,
  ROS2ServiceCall,
  ROS2ActionGoal,
  ROS2InterceptResult,
} from "./types.js";
import {
  topicToResourceUri,
  serviceToResourceUri,
  actionToResourceUri,
  extractPhysicalContext,
} from "./ros2-resource-mapper.js";
import {
  extractSpatialContextFromRos2Message,
  isRos2LocalizationMessageType,
  validateRos2SpatialContext,
  type ROS2SpatialPhysicalContext,
} from "./ros2-spatial-context.js";

/** Configuration for the ROS 2 interceptor. */
export interface ROS2InterceptorConfig {
  /** The SINT Policy Gateway instance. */
  readonly gateway: PolicyGateway;
  /** Agent ID (Ed25519 public key). */
  readonly agentId: string;
  /** Capability token ID bound to this interceptor. */
  readonly tokenId: string;
  /** Robot mass in kg (for force estimation from velocity). */
  readonly robotMassKg?: number;
  /** Normalize Gazebo-scoped control topics into canonical ROS2 resources. */
  readonly gazeboNormalize?: boolean;
  /** Normalize Isaac/Sim namespaced control topics into canonical ROS2 resources. */
  readonly isaacNormalize?: boolean;
  /**
   * Normalize namespaced differential-drive wheel topics such as
   * `/robot/cmd_wheels` into canonical ROS2 resources.
   */
  readonly differentialDriveNormalize?: boolean;
  /**
   * Wheel radius in meters for differential-drive wheel commands.
   * When set, SINT can estimate linear speed from custom wheel messages.
   */
  readonly differentialDriveWheelRadiusM?: number;
  /**
   * Latest validated localization snapshot. Used when the intercepted command
   * itself is not a pose source (for example `/cmd_vel`). Invalid snapshots
   * are omitted so the gateway can fail closed when spatial proof is required.
   */
  readonly localization?:
    | ROS2SpatialPhysicalContext
    | (() => ROS2SpatialPhysicalContext | undefined);
  /** Optional child frame required when parsing TF localization messages. */
  readonly localizationChildFrameId?: string;
}

/**
 * ROS 2 Interceptor — routes all robot operations through the SINT security gate.
 *
 * @example
 * ```ts
 * const interceptor = new ROS2Interceptor({
 *   gateway,
 *   agentId: agent.publicKey,
 *   tokenId: token.tokenId,
 *   robotMassKg: 25,
 * });
 *
 * const result = interceptor.interceptPublish({
 *   topicName: "/cmd_vel",
 *   messageType: "geometry_msgs/Twist",
 *   data: { linear: { x: 0.5, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0.1 } },
 *   timestamp: new Date().toISOString(),
 * });
 * ```
 */
export class ROS2Interceptor {
  private readonly gateway: PolicyGateway;
  private readonly agentId: string;
  private readonly tokenId: string;
  private readonly robotMassKg?: number;
  private readonly gazeboNormalize: boolean;
  private readonly isaacNormalize: boolean;
  private readonly differentialDriveNormalize: boolean;
  private readonly differentialDriveWheelRadiusM?: number;
  private readonly localization?:
    | ROS2SpatialPhysicalContext
    | (() => ROS2SpatialPhysicalContext | undefined);
  private readonly localizationChildFrameId?: string;

  constructor(config: ROS2InterceptorConfig) {
    this.gateway = config.gateway;
    this.agentId = config.agentId;
    this.tokenId = config.tokenId;
    this.robotMassKg = config.robotMassKg;
    this.gazeboNormalize = config.gazeboNormalize ?? false;
    this.isaacNormalize = config.isaacNormalize ?? false;
    this.differentialDriveNormalize = config.differentialDriveNormalize ?? false;
    this.differentialDriveWheelRadiusM = config.differentialDriveWheelRadiusM;
    this.localization = config.localization;
    this.localizationChildFrameId = config.localizationChildFrameId;
  }

  /**
   * Intercept a topic publish operation.
   */
  async interceptPublish(message: ROS2TopicMessage): Promise<ROS2InterceptResult> {
    const physicalCtx = extractPhysicalContext(message, {
      robotMassKg: this.robotMassKg,
      differentialDriveWheelRadiusM: this.differentialDriveWheelRadiusM,
    });

    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: this.agentId,
      tokenId: this.tokenId,
      resource: topicToResourceUri(message.topicName, {
        gazeboNormalize: this.gazeboNormalize,
        isaacNormalize: this.isaacNormalize,
        differentialDriveNormalize: this.differentialDriveNormalize,
      }),
      action: "publish",
      params: message.data,
      physicalContext: mergePhysicalContext(
        physicalCtx,
        this.resolveSpatialContext(message),
      ),
    };

    return this.evaluate(request, message.topicName);
  }

  /**
   * Intercept a topic subscribe operation.
   */
  async interceptSubscribe(topicName: string): Promise<ROS2InterceptResult> {
    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: this.agentId,
      tokenId: this.tokenId,
      resource: topicToResourceUri(topicName, {
        gazeboNormalize: this.gazeboNormalize,
        isaacNormalize: this.isaacNormalize,
        differentialDriveNormalize: this.differentialDriveNormalize,
      }),
      action: "subscribe",
      params: {},
    };

    return this.evaluate(request, topicName);
  }

  /**
   * Intercept a service call.
   */
  async interceptServiceCall(serviceCall: ROS2ServiceCall): Promise<ROS2InterceptResult> {
    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: this.agentId,
      tokenId: this.tokenId,
      resource: serviceToResourceUri(serviceCall.serviceName),
      action: "call",
      params: serviceCall.request,
      physicalContext: mergePhysicalContext(undefined, this.resolveSpatialContext()),
    };

    return this.evaluate(request, serviceCall.serviceName);
  }

  /**
   * Intercept an action goal submission.
   */
  async interceptActionGoal(actionGoal: ROS2ActionGoal): Promise<ROS2InterceptResult> {
    const request: SintRequest = {
      requestId: generateUUIDv7(),
      timestamp: nowISO8601(),
      agentId: this.agentId,
      tokenId: this.tokenId,
      resource: actionToResourceUri(actionGoal.actionName),
      action: "call",
      params: actionGoal.goal,
      physicalContext: mergePhysicalContext(undefined, this.resolveSpatialContext()),
    };

    return this.evaluate(request, actionGoal.actionName);
  }

  private resolveSpatialContext(message?: ROS2TopicMessage): ROS2SpatialPhysicalContext | undefined {
    if (message && isRos2LocalizationMessageType(message.messageType)) {
      const parsed = extractSpatialContextFromRos2Message(message.messageType, message.data, {
        fallbackObservedAt: message.timestamp,
        ...(this.localizationChildFrameId !== undefined
          ? { childFrameId: this.localizationChildFrameId }
          : {}),
      });
      return parsed.ok ? parsed.value : undefined;
    }

    const snapshot = typeof this.localization === "function"
      ? this.localization()
      : this.localization;
    if (!snapshot) {
      return undefined;
    }
    const validated = validateRos2SpatialContext(snapshot);
    return validated.ok ? validated.value : undefined;
  }

  private async evaluate(request: SintRequest, resourceName: string): Promise<ROS2InterceptResult> {
    const decision = await this.gateway.intercept(request);

    const result: ROS2InterceptResult = {
      action: decision.action === "allow" ? "forward" : decision.action === "deny" ? "deny" : "escalate",
      decision,
      resourceName,
    };

    if (decision.action === "deny" && decision.denial) {
      return { ...result, denyReason: decision.denial.reason };
    }

    if (decision.action === "escalate" && decision.escalation) {
      return { ...result, requiredTier: decision.escalation.requiredTier };
    }

    return result;
  }
}

function mergePhysicalContext(
  command:
    | {
        currentVelocityMps?: number;
        currentForceNewtons?: number;
      }
    | undefined,
  spatial: ROS2SpatialPhysicalContext | undefined,
): SintRequest["physicalContext"] | undefined {
  if (!command && !spatial) {
    return undefined;
  }
  return {
    ...(command?.currentVelocityMps !== undefined
      ? { currentVelocityMps: command.currentVelocityMps }
      : {}),
    ...(command?.currentForceNewtons !== undefined
      ? { currentForceNewtons: command.currentForceNewtons }
      : {}),
    ...(spatial
      ? {
          currentPosition: spatial.currentPosition,
          currentHeadingDeg: spatial.currentHeadingDeg,
          localizationObservedAt: spatial.localizationObservedAt,
          frameId: spatial.frameId,
          ...(spatial.localizationConfidence !== undefined
            ? { localizationConfidence: spatial.localizationConfidence }
            : {}),
          ...(spatial.localizationSource !== undefined
            ? { localizationSource: spatial.localizationSource }
            : {}),
        }
      : {}),
  };
}
