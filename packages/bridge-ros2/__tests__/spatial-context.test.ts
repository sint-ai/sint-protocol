/**
 * ROS 2 odometry / TF / pose spatial context parsing tests.
 */

import { describe, it, expect } from "vitest";
import {
  quaternionToHeadingDeg,
  ros2StampToIso8601,
  parseOdometrySpatialContext,
  parsePoseStampedSpatialContext,
  parseTransformSpatialContext,
  parseTfMessageSpatialContext,
  extractSpatialContextFromRos2Message,
  validateRos2SpatialContext,
} from "../src/ros2-spatial-context.js";
import { ROS2Interceptor } from "../src/ros2-interceptor.js";
import { PolicyGateway } from "@pshkv/gate-policy-gateway";
import {
  generateKeypair,
  issueCapabilityToken,
  RevocationStore,
} from "@pshkv/gate-capability-tokens";
import type { SintCapabilityToken, SintCapabilityTokenRequest, SintRequest } from "@pshkv/core";

const IDENTITY = { x: 0, y: 0, z: 0, w: 1 };
const YAW_90 = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
const OBSERVED_AT = "2026-06-04T12:00:00.000000Z";

function futureISO(hoursFromNow: number): string {
  const d = new Date(Date.now() + hoursFromNow * 3600_000);
  return d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}

describe("quaternionToHeadingDeg", () => {
  it("maps the identity quaternion to 0 degrees", () => {
    const result = quaternionToHeadingDeg(IDENTITY);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBeCloseTo(0, 6);
  });

  it("maps a 90 degree yaw quaternion to 90 degrees", () => {
    const result = quaternionToHeadingDeg(YAW_90);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toBeCloseTo(90, 5);
  });

  it("rejects a non-unit quaternion", () => {
    const result = quaternionToHeadingDeg({ x: 0, y: 0, z: 0, w: 2 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_QUATERNION");
  });
});

describe("ros2StampToIso8601", () => {
  it("converts sec/nanosec into microsecond ISO 8601 UTC", () => {
    const result = ros2StampToIso8601({ sec: 1_717_502_400, nanosec: 123_456_000 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
      expect(result.value.endsWith(".123456Z")).toBe(true);
    }
  });

  it("rejects a nanosec value outside ROS 2 bounds", () => {
    const result = ros2StampToIso8601({ sec: 1, nanosec: 1_000_000_000 });
    expect(result.ok).toBe(false);
  });
});

describe("parseOdometrySpatialContext", () => {
  it("extracts position, heading, frame, and stamp from nav_msgs/Odometry", () => {
    const result = parseOdometrySpatialContext({
      header: {
        stamp: { sec: 1_717_502_400, nanosec: 0 },
        frame_id: "odom",
      },
      child_frame_id: "base_link",
      pose: {
        pose: {
          position: { x: 1.5, y: -2, z: 0 },
          orientation: YAW_90,
        },
        covariance: Array.from({ length: 36 }, (_, i) => (i === 0 || i === 7 ? 0.01 : 0)),
      },
      twist: {
        twist: {
          linear: { x: 0.2, y: 0, z: 0 },
          angular: { x: 0, y: 0, z: 0 },
        },
      },
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.currentPosition).toEqual({ x: 1.5, y: -2, z: 0 });
    expect(result.value.currentHeadingDeg).toBeCloseTo(90, 5);
    expect(result.value.frameId).toBe("odom");
    expect(result.value.localizationConfidence).toBeCloseTo(1 / (1 + Math.sqrt(0.02)), 6);
  });

  it("accepts the simplified pose/twist odometry shape with fallbacks", () => {
    const result = parseOdometrySpatialContext(
      {
        pose: {
          position: { x: 3, y: 4, z: 0 },
          orientation: IDENTITY,
        },
        twist: {
          linear: { x: 0, y: 0, z: 0 },
          angular: { x: 0, y: 0, z: 0 },
        },
      },
      { fallbackObservedAt: OBSERVED_AT, fallbackFrameId: "map" },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.currentPosition).toEqual({ x: 3, y: 4, z: 0 });
    expect(result.value.frameId).toBe("map");
    expect(result.value.localizationObservedAt).toBe(OBSERVED_AT);
    expect(result.value.localizationSource).toBe("ros2-odometry");
    expect(result.value.localizationConfidence).toBeUndefined();
  });

  it("does not invent confidence from unknown or zero covariance", () => {
    const unknown = parseOdometrySpatialContext(
      {
        pose: {
          pose: { position: { x: 0, y: 0, z: 0 }, orientation: IDENTITY },
          covariance: Array.from({ length: 36 }, () => -1),
        },
      },
      { fallbackObservedAt: OBSERVED_AT, fallbackFrameId: "odom" },
    );
    expect(unknown.ok).toBe(true);
    if (unknown.ok) expect(unknown.value.localizationConfidence).toBeUndefined();
  });

  it("rejects odometry with a missing frame", () => {
    const result = parseOdometrySpatialContext({
      pose: { position: { x: 0, y: 0, z: 0 }, orientation: IDENTITY },
    }, { fallbackObservedAt: OBSERVED_AT });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_FRAME");
  });
});

describe("parsePoseStampedSpatialContext", () => {
  it("extracts spatial context from geometry_msgs/PoseStamped", () => {
    const result = parsePoseStampedSpatialContext({
      header: { stamp: { sec: 10, nanosec: 0 }, frame_id: "map" },
      pose: { position: { x: 8, y: 1, z: 0 }, orientation: IDENTITY },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.currentPosition).toEqual({ x: 8, y: 1, z: 0 });
    expect(result.value.frameId).toBe("map");
    expect(result.value.localizationSource).toBe("ros2-pose-stamped");
  });
});

describe("parseTransformSpatialContext", () => {
  const transform = {
    header: { stamp: { sec: 10, nanosec: 500_000_000 }, frame_id: "map" },
    child_frame_id: "base_link",
    transform: {
      translation: { x: 2, y: 3, z: 0 },
      rotation: IDENTITY,
    },
  };

  it("extracts the child origin in the parent frame", () => {
    const result = parseTransformSpatialContext(transform, { childFrameId: "base_link" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.currentPosition).toEqual({ x: 2, y: 3, z: 0 });
    expect(result.value.frameId).toBe("map");
    expect(result.value.localizationObservedAt.endsWith(".500000Z")).toBe(true);
    expect(result.value.localizationSource).toBe("ros2-tf");
  });

  it("rejects a TF child frame mismatch", () => {
    const result = parseTransformSpatialContext(transform, { childFrameId: "laser" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("INVALID_FRAME");
  });
});

describe("parseTfMessageSpatialContext", () => {
  it("requires exactly one matching transform", () => {
    const result = parseTfMessageSpatialContext({
      transforms: [
        {
          header: { stamp: { sec: 10, nanosec: 0 }, frame_id: "map" },
          child_frame_id: "base_link",
          transform: { translation: { x: 1, y: 0, z: 0 }, rotation: IDENTITY },
        },
        {
          header: { stamp: { sec: 10, nanosec: 0 }, frame_id: "map" },
          child_frame_id: "laser",
          transform: { translation: { x: 1.1, y: 0, z: 0 }, rotation: IDENTITY },
        },
      ],
    }, { childFrameId: "base_link" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.currentPosition.x).toBe(1);
  });
});

describe("extractSpatialContextFromRos2Message", () => {
  it("does not treat Twist commands as localization proof", () => {
    const result = extractSpatialContextFromRos2Message("geometry_msgs/Twist", {
      linear: { x: 0.4, y: 0, z: 0 },
      angular: { x: 0, y: 0, z: 0 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("UNSUPPORTED_MESSAGE");
  });

  it("accepts ROS 2 msg-style type names", () => {
    const result = extractSpatialContextFromRos2Message("nav_msgs/msg/Odometry", {
      header: { stamp: { sec: 10, nanosec: 0 }, frame_id: "odom" },
      pose: { pose: { position: { x: 0, y: 0, z: 0 }, orientation: IDENTITY } },
    });
    expect(result.ok).toBe(true);
  });
});

describe("validateRos2SpatialContext", () => {
  it("rejects headings outside [-180, 180]", () => {
    const result = validateRos2SpatialContext({
      currentPosition: { x: 0, y: 0, z: 0 },
      currentHeadingDeg: 270,
      localizationObservedAt: OBSERVED_AT,
      frameId: "map",
    });
    expect(result.ok).toBe(false);
  });
});

describe("ROS2Interceptor spatial context population", () => {
  const root = generateKeypair();
  const agent = generateKeypair();

  function issueCmdVelToken(tokenStore: Map<string, SintCapabilityToken>): SintCapabilityToken {
    const request: SintCapabilityTokenRequest = {
      issuer: root.publicKey,
      subject: agent.publicKey,
      resource: "ros2:///cmd_vel",
      actions: ["publish"],
      constraints: { maxVelocityMps: 2 },
      delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
      expiresAt: futureISO(12),
      revocable: true,
    };
    const issued = issueCapabilityToken(request, root.privateKey);
    if (!issued.ok) throw new Error(`Token issuance failed: ${issued.error}`);
    tokenStore.set(issued.value.tokenId, issued.value);
    return issued.value;
  }

  it("attaches a localization snapshot to cmd_vel without treating Twist as pose", async () => {
    const tokenStore = new Map<string, SintCapabilityToken>();
    const gateway = new PolicyGateway({
      resolveToken: (id) => tokenStore.get(id),
      revocationStore: new RevocationStore(),
    });
    const captured: SintRequest[] = [];
    const original = gateway.intercept.bind(gateway);
    gateway.intercept = async (request) => {
      captured.push(request);
      return original(request);
    };

    const token = issueCmdVelToken(tokenStore);
    const interceptor = new ROS2Interceptor({
      gateway,
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      localization: {
        currentPosition: { x: 4, y: 1, z: 0 },
        currentHeadingDeg: 15,
        localizationObservedAt: OBSERVED_AT,
        frameId: "map",
        localizationConfidence: 0.92,
      },
    });

    await interceptor.interceptPublish({
      topicName: "/cmd_vel",
      messageType: "geometry_msgs/Twist",
      data: { linear: { x: 0.3, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } },
      timestamp: OBSERVED_AT,
    });

    expect(captured).toHaveLength(1);
    expect(captured[0]?.physicalContext?.currentVelocityMps).toBeCloseTo(0.3, 5);
    expect(captured[0]?.physicalContext?.currentPosition).toEqual({ x: 4, y: 1, z: 0 });
    expect(captured[0]?.physicalContext?.currentHeadingDeg).toBe(15);
    expect(captured[0]?.physicalContext?.frameId).toBe("map");
    expect(captured[0]?.physicalContext?.localizationConfidence).toBe(0.92);
    expect(captured[0]?.physicalContext?.localizationObservedAt).toBe(OBSERVED_AT);
  });

  it("does not claim position proof from velocity-only cmd_vel", async () => {
    const tokenStore = new Map<string, SintCapabilityToken>();
    const gateway = new PolicyGateway({
      resolveToken: (id) => tokenStore.get(id),
      revocationStore: new RevocationStore(),
    });
    const captured: SintRequest[] = [];
    const original = gateway.intercept.bind(gateway);
    gateway.intercept = async (request) => {
      captured.push(request);
      return original(request);
    };

    const token = issueCmdVelToken(tokenStore);
    const interceptor = new ROS2Interceptor({
      gateway,
      agentId: agent.publicKey,
      tokenId: token.tokenId,
    });

    await interceptor.interceptPublish({
      topicName: "/cmd_vel",
      messageType: "geometry_msgs/Twist",
      data: { linear: { x: 0.3, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } },
      timestamp: OBSERVED_AT,
    });

    expect(captured[0]?.physicalContext?.currentVelocityMps).toBeCloseTo(0.3, 5);
    expect(captured[0]?.physicalContext?.currentPosition).toBeUndefined();
    expect(captured[0]?.physicalContext?.frameId).toBeUndefined();
  });

  it("omits an invalid localization snapshot instead of fabricating proof", async () => {
    const tokenStore = new Map<string, SintCapabilityToken>();
    const gateway = new PolicyGateway({
      resolveToken: (id) => tokenStore.get(id),
      revocationStore: new RevocationStore(),
    });
    const captured: SintRequest[] = [];
    const original = gateway.intercept.bind(gateway);
    gateway.intercept = async (request) => {
      captured.push(request);
      return original(request);
    };

    const token = issueCmdVelToken(tokenStore);
    const interceptor = new ROS2Interceptor({
      gateway,
      agentId: agent.publicKey,
      tokenId: token.tokenId,
      localization: {
        currentPosition: { x: 4, y: 1, z: 0 },
        currentHeadingDeg: 15,
        localizationObservedAt: "not-a-timestamp",
        frameId: "map",
      },
    });

    await interceptor.interceptPublish({
      topicName: "/cmd_vel",
      messageType: "geometry_msgs/Twist",
      data: { linear: { x: 0.3, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } },
      timestamp: OBSERVED_AT,
    });

    expect(captured[0]?.physicalContext?.currentPosition).toBeUndefined();
    expect(captured[0]?.physicalContext?.currentVelocityMps).toBeCloseTo(0.3, 5);
  });
});
