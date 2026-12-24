/**
 * SINT Bridge-ROS2 — Spatial context parsing and validation.
 *
 * Normalizes ROS 2 localization facts (odometry, PoseStamped, TF) into the
 * SintRequest.physicalContext fields used by spatial mission envelopes.
 * Bridges populate evidence; PolicyGateway decides. Malformed localization
 * is rejected here so callers never attach fabricated proof.
 *
 * @module @sint/bridge-ros2/ros2-spatial-context
 */

import { err, ok, type ISO8601, type Result } from "@pshkv/core";
import type { Pose } from "./ros2-message-types.js";

const ISO8601_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const UNIT_QUATERNION_TOLERANCE = 1e-6;
const FRAME_ID_MAX = 128;

export interface ROS2SpatialContextError {
  readonly code:
    | "INVALID_LOCALIZATION"
    | "INVALID_QUATERNION"
    | "INVALID_FRAME"
    | "INVALID_TIMESTAMP"
    | "INVALID_COVARIANCE"
    | "UNSUPPORTED_MESSAGE";
  readonly message: string;
}

/** Spatial facts ready to merge into SintRequest.physicalContext. */
export interface ROS2SpatialPhysicalContext {
  readonly currentPosition: { readonly x: number; readonly y: number; readonly z: number };
  readonly currentHeadingDeg: number;
  readonly localizationObservedAt: ISO8601;
  readonly frameId: string;
  readonly localizationConfidence?: number;
  readonly localizationSource?: string;
}

export interface ROS2SpatialParseOptions {
  /** Used when the ROS message has no header.stamp. Must be ISO 8601 UTC. */
  readonly fallbackObservedAt?: string;
  /** Used when the ROS message has no header.frame_id. */
  readonly fallbackFrameId?: string;
  /**
   * Explicit localization confidence in [0, 1]. When omitted, confidence is
   * derived from pose covariance when a valid 6×6 covariance is present.
   */
  readonly localizationConfidence?: number;
  /** When set, TF lookups require this child frame. */
  readonly childFrameId?: string;
}

export interface ROS2Stamp {
  readonly sec: number;
  readonly nanosec: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function spatialError(
  code: ROS2SpatialContextError["code"],
  message: string,
): Result<never, ROS2SpatialContextError> {
  return err({ code, message });
}

function isIso8601(value: string): boolean {
  return ISO8601_REGEX.test(value) && Number.isFinite(Date.parse(value));
}

function normalizeFrameId(value: unknown): Result<string, ROS2SpatialContextError> {
  if (typeof value !== "string") {
    return spatialError("INVALID_FRAME", "frameId must be a non-empty string");
  }
  if (value !== value.trim() || value.length === 0 || value.length > FRAME_ID_MAX) {
    return spatialError("INVALID_FRAME", "frameId must be 1-128 characters with no surrounding whitespace");
  }
  return ok(value);
}

function isUnitQuaternion(orientation: Pose["orientation"]): boolean {
  const normSquared =
    orientation.x ** 2 + orientation.y ** 2 + orientation.z ** 2 + orientation.w ** 2;
  return Math.abs(normSquared - 1) <= UNIT_QUATERNION_TOLERANCE;
}

function normalizeHeadingDeg(headingDeg: number): number {
  const wrapped = ((((headingDeg + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
}

/**
 * Convert a ROS 2 quaternion into a planar yaw heading in degrees, wrapped to [-180, 180].
 */
export function quaternionToHeadingDeg(
  orientation: Pose["orientation"],
): Result<number, ROS2SpatialContextError> {
  if (
    !isFiniteNumber(orientation?.x)
    || !isFiniteNumber(orientation?.y)
    || !isFiniteNumber(orientation?.z)
    || !isFiniteNumber(orientation?.w)
  ) {
    return spatialError("INVALID_QUATERNION", "orientation components must be finite numbers");
  }
  if (!isUnitQuaternion(orientation)) {
    return spatialError("INVALID_QUATERNION", "orientation must be a unit quaternion");
  }

  const yawRad = Math.atan2(
    2 * (orientation.w * orientation.z + orientation.x * orientation.y),
    1 - 2 * (orientation.y ** 2 + orientation.z ** 2),
  );
  return ok(normalizeHeadingDeg((yawRad * 180) / Math.PI));
}

/**
 * Convert a ROS 2 builtin_interfaces/Time stamp into ISO 8601 UTC with microsecond precision.
 */
export function ros2StampToIso8601(
  stamp: unknown,
): Result<ISO8601, ROS2SpatialContextError> {
  if (!isRecord(stamp) || !isFiniteNumber(stamp["sec"]) || !isFiniteNumber(stamp["nanosec"])) {
    return spatialError("INVALID_TIMESTAMP", "ROS 2 stamp must include finite sec and nanosec");
  }
  const sec = stamp["sec"];
  const nanosec = stamp["nanosec"];
  if (!Number.isInteger(sec) || sec < 0) {
    return spatialError("INVALID_TIMESTAMP", "ROS 2 stamp.sec must be a non-negative integer");
  }
  if (!Number.isInteger(nanosec) || nanosec < 0 || nanosec > 999_999_999) {
    return spatialError("INVALID_TIMESTAMP", "ROS 2 stamp.nanosec must be an integer in [0, 999999999]");
  }

  const millis = sec * 1000 + Math.floor(nanosec / 1_000_000);
  const date = new Date(millis);
  if (!Number.isFinite(date.getTime())) {
    return spatialError("INVALID_TIMESTAMP", "ROS 2 stamp is outside the representable Date range");
  }
  const micros = Math.floor(nanosec / 1_000).toString().padStart(6, "0");
  const iso = date.toISOString().replace(/\.\d{3}Z$/, `.${micros}Z`);
  if (!isIso8601(iso)) {
    return spatialError("INVALID_TIMESTAMP", "ROS 2 stamp could not be converted to ISO 8601 UTC");
  }
  return ok(iso);
}

function parseObservedAt(
  header: Record<string, unknown> | undefined,
  fallbackObservedAt: string | undefined,
): Result<ISO8601, ROS2SpatialContextError> {
  if (header && header["stamp"] !== undefined) {
    return ros2StampToIso8601(header["stamp"]);
  }
  if (typeof fallbackObservedAt === "string" && isIso8601(fallbackObservedAt)) {
    return ok(fallbackObservedAt);
  }
  return spatialError(
    "INVALID_TIMESTAMP",
    "localization requires header.stamp or an ISO 8601 fallbackObservedAt",
  );
}

function parseFrameId(
  header: Record<string, unknown> | undefined,
  fallbackFrameId: string | undefined,
): Result<string, ROS2SpatialContextError> {
  if (header && header["frame_id"] !== undefined) {
    return normalizeFrameId(header["frame_id"]);
  }
  if (fallbackFrameId !== undefined) {
    return normalizeFrameId(fallbackFrameId);
  }
  return spatialError("INVALID_FRAME", "localization requires header.frame_id or fallbackFrameId");
}

function parsePose(value: unknown): Result<Pose, ROS2SpatialContextError> {
  if (!isRecord(value)) {
    return spatialError("INVALID_LOCALIZATION", "pose must be an object");
  }
  const poseValue = isRecord(value["pose"]) && isRecord(value["pose"]["position"])
    ? value["pose"]
    : value;
  if (!isRecord(poseValue) || !isRecord(poseValue["position"]) || !isRecord(poseValue["orientation"])) {
    return spatialError("INVALID_LOCALIZATION", "pose must include position and orientation");
  }
  const position = poseValue["position"];
  const orientation = poseValue["orientation"];
  if (
    !isFiniteNumber(position["x"])
    || !isFiniteNumber(position["y"])
    || !isFiniteNumber(position["z"])
    || !isFiniteNumber(orientation["x"])
    || !isFiniteNumber(orientation["y"])
    || !isFiniteNumber(orientation["z"])
    || !isFiniteNumber(orientation["w"])
  ) {
    return spatialError("INVALID_LOCALIZATION", "pose position and orientation must be finite numbers");
  }
  return ok({
    position: { x: position["x"], y: position["y"], z: position["z"] },
    orientation: {
      x: orientation["x"],
      y: orientation["y"],
      z: orientation["z"],
      w: orientation["w"],
    },
  });
}

function confidenceFromCovariance(
  covariance: unknown,
): Result<number | undefined, ROS2SpatialContextError> {
  if (covariance === undefined) {
    return ok(undefined);
  }
  if (!Array.isArray(covariance) || covariance.length !== 36 || covariance.some((entry) => !isFiniteNumber(entry))) {
    return spatialError("INVALID_COVARIANCE", "pose covariance must be 36 finite numbers");
  }
  const varianceX = covariance[0]!;
  const varianceY = covariance[7]!;
  // ROS 2 uses negative variance to mean "unknown". Zero covariance is treated
  // as unspecified rather than perfect certainty.
  if (varianceX < 0 || varianceY < 0 || (varianceX === 0 && varianceY === 0)) {
    return ok(undefined);
  }
  const confidence = 1 / (1 + Math.sqrt(varianceX + varianceY));
  return ok(Math.min(1, Math.max(0, confidence)));
}

function parseExplicitConfidence(
  value: number | undefined,
): Result<number | undefined, ROS2SpatialContextError> {
  if (value === undefined) {
    return ok(undefined);
  }
  if (!isFiniteNumber(value) || value < 0 || value > 1) {
    return spatialError("INVALID_LOCALIZATION", "localizationConfidence must be in [0, 1]");
  }
  return ok(value);
}

function headerOf(data: Record<string, unknown>): Record<string, unknown> | undefined {
  return isRecord(data["header"]) ? data["header"] : undefined;
}

function buildSpatialContext(
  pose: Pose,
  observedAt: ISO8601,
  frameId: string,
  confidence: number | undefined,
  localizationSource: string,
): Result<ROS2SpatialPhysicalContext, ROS2SpatialContextError> {
  const heading = quaternionToHeadingDeg(pose.orientation);
  if (!heading.ok) {
    return heading;
  }
  return ok({
    currentPosition: {
      x: pose.position.x,
      y: pose.position.y,
      z: pose.position.z,
    },
    currentHeadingDeg: heading.value,
    localizationObservedAt: observedAt,
    frameId,
    localizationSource,
    ...(confidence !== undefined ? { localizationConfidence: confidence } : {}),
  });
}

function normalizeLocalizationSource(
  value: string | undefined,
): Result<string | undefined, ROS2SpatialContextError> {
  if (value === undefined) {
    return ok(undefined);
  }
  if (typeof value !== "string" || value.trim().length === 0 || value !== value.trim() || value.length > 128) {
    return spatialError("INVALID_LOCALIZATION", "localizationSource must be 1-128 characters with no surrounding whitespace");
  }
  return ok(value);
}

/**
 * Validate an already-normalized spatial snapshot before attaching it to a request.
 */
export function validateRos2SpatialContext(
  snapshot: ROS2SpatialPhysicalContext,
): Result<ROS2SpatialPhysicalContext, ROS2SpatialContextError> {
  if (
    !isFiniteNumber(snapshot.currentPosition?.x)
    || !isFiniteNumber(snapshot.currentPosition?.y)
    || !isFiniteNumber(snapshot.currentPosition?.z)
  ) {
    return spatialError("INVALID_LOCALIZATION", "currentPosition must contain finite x, y, and z");
  }
  if (!isFiniteNumber(snapshot.currentHeadingDeg) || snapshot.currentHeadingDeg < -180 || snapshot.currentHeadingDeg > 180) {
    return spatialError("INVALID_LOCALIZATION", "currentHeadingDeg must be a finite heading in [-180, 180]");
  }
  if (typeof snapshot.localizationObservedAt !== "string" || !isIso8601(snapshot.localizationObservedAt)) {
    return spatialError("INVALID_TIMESTAMP", "localizationObservedAt must be ISO 8601 UTC");
  }
  const frame = normalizeFrameId(snapshot.frameId);
  if (!frame.ok) {
    return frame;
  }
  const confidence = parseExplicitConfidence(snapshot.localizationConfidence);
  if (!confidence.ok) {
    return confidence;
  }
  const localizationSource = normalizeLocalizationSource(snapshot.localizationSource);
  if (!localizationSource.ok) {
    return localizationSource;
  }
  return ok({
    currentPosition: {
      x: snapshot.currentPosition.x,
      y: snapshot.currentPosition.y,
      z: snapshot.currentPosition.z,
    },
    currentHeadingDeg: snapshot.currentHeadingDeg,
    localizationObservedAt: snapshot.localizationObservedAt,
    frameId: frame.value,
    ...(confidence.value !== undefined ? { localizationConfidence: confidence.value } : {}),
    ...(localizationSource.value !== undefined ? { localizationSource: localizationSource.value } : {}),
  });
}

/**
 * Parse nav_msgs/Odometry into spatial physical context.
 * Accepts both the simplified `{ pose, twist }` shape and the ROS 2
 * PoseWithCovariance / header layout.
 */
export function parseOdometrySpatialContext(
  data: unknown,
  options: ROS2SpatialParseOptions = {},
): Result<ROS2SpatialPhysicalContext, ROS2SpatialContextError> {
  if (!isRecord(data)) {
    return spatialError("INVALID_LOCALIZATION", "odometry payload must be an object");
  }
  const pose = parsePose(data["pose"]);
  if (!pose.ok) {
    return pose;
  }
  const header = headerOf(data);
  const observedAt = parseObservedAt(header, options.fallbackObservedAt);
  if (!observedAt.ok) {
    return observedAt;
  }
  const frameId = parseFrameId(header, options.fallbackFrameId);
  if (!frameId.ok) {
    return frameId;
  }
  const explicit = parseExplicitConfidence(options.localizationConfidence);
  if (!explicit.ok) {
    return explicit;
  }
  const covariance = isRecord(data["pose"]) ? data["pose"]["covariance"] : undefined;
  const derived = explicit.value === undefined
    ? confidenceFromCovariance(covariance)
    : ok(explicit.value);
  if (!derived.ok) {
    return derived;
  }
  return buildSpatialContext(pose.value, observedAt.value, frameId.value, derived.value, "ros2-odometry");
}

/**
 * Parse geometry_msgs/PoseStamped into spatial physical context.
 */
export function parsePoseStampedSpatialContext(
  data: unknown,
  options: ROS2SpatialParseOptions = {},
): Result<ROS2SpatialPhysicalContext, ROS2SpatialContextError> {
  if (!isRecord(data)) {
    return spatialError("INVALID_LOCALIZATION", "PoseStamped payload must be an object");
  }
  const pose = parsePose(data["pose"] ?? data);
  if (!pose.ok) {
    return pose;
  }
  const header = headerOf(data);
  const observedAt = parseObservedAt(header, options.fallbackObservedAt);
  if (!observedAt.ok) {
    return observedAt;
  }
  const frameId = parseFrameId(header, options.fallbackFrameId);
  if (!frameId.ok) {
    return frameId;
  }
  const confidence = parseExplicitConfidence(options.localizationConfidence);
  if (!confidence.ok) {
    return confidence;
  }
  return buildSpatialContext(pose.value, observedAt.value, frameId.value, confidence.value, "ros2-pose-stamped");
}

function parseTransformPose(data: Record<string, unknown>): Result<Pose, ROS2SpatialContextError> {
  const transform = data["transform"];
  if (!isRecord(transform) || !isRecord(transform["translation"]) || !isRecord(transform["rotation"])) {
    return spatialError("INVALID_LOCALIZATION", "TransformStamped must include translation and rotation");
  }
  return parsePose({
    position: transform["translation"],
    orientation: transform["rotation"],
  });
}

/**
 * Parse geometry_msgs/TransformStamped into spatial physical context.
 * Position is the child origin expressed in the parent header frame.
 */
export function parseTransformSpatialContext(
  data: unknown,
  options: ROS2SpatialParseOptions = {},
): Result<ROS2SpatialPhysicalContext, ROS2SpatialContextError> {
  if (!isRecord(data)) {
    return spatialError("INVALID_LOCALIZATION", "TransformStamped payload must be an object");
  }
  if (options.childFrameId !== undefined) {
    if (typeof data["child_frame_id"] !== "string" || data["child_frame_id"] !== options.childFrameId) {
      return spatialError("INVALID_FRAME", `TF child_frame_id must equal ${options.childFrameId}`);
    }
  }
  const pose = parseTransformPose(data);
  if (!pose.ok) {
    return pose;
  }
  const header = headerOf(data);
  const observedAt = parseObservedAt(header, options.fallbackObservedAt);
  if (!observedAt.ok) {
    return observedAt;
  }
  const frameId = parseFrameId(header, options.fallbackFrameId);
  if (!frameId.ok) {
    return frameId;
  }
  const confidence = parseExplicitConfidence(options.localizationConfidence);
  if (!confidence.ok) {
    return confidence;
  }
  return buildSpatialContext(pose.value, observedAt.value, frameId.value, confidence.value, "ros2-tf");
}

/**
 * Parse tf2_msgs/TFMessage. Requires exactly one matching transform.
 */
export function parseTfMessageSpatialContext(
  data: unknown,
  options: ROS2SpatialParseOptions = {},
): Result<ROS2SpatialPhysicalContext, ROS2SpatialContextError> {
  if (!isRecord(data) || !Array.isArray(data["transforms"])) {
    return spatialError("INVALID_LOCALIZATION", "TFMessage must include a transforms array");
  }
  const transforms = data["transforms"];
  const matches = options.childFrameId === undefined
    ? transforms
    : transforms.filter((entry) => isRecord(entry) && entry["child_frame_id"] === options.childFrameId);
  if (matches.length !== 1) {
    return spatialError(
      "INVALID_LOCALIZATION",
      "TFMessage must contain exactly one matching transform for spatial proof",
    );
  }
  const parsed = parseTransformSpatialContext(matches[0], options);
  if (!parsed.ok) {
    return parsed;
  }
  return ok({ ...parsed.value, localizationSource: "ros2-tf-message" });
}

function normalizeMessageType(messageType: string): string {
  return messageType.replace(/\/msg\//, "/").toLowerCase();
}

export function isRos2LocalizationMessageType(messageType: string): boolean {
  const normalized = normalizeMessageType(messageType);
  return (
    normalized.endsWith("nav_msgs/odometry")
    || normalized.endsWith("geometry_msgs/posestamped")
    || normalized.endsWith("geometry_msgs/transformstamped")
    || normalized.endsWith("tf2_msgs/tfmessage")
  );
}

/**
 * Extract spatial context from a ROS 2 topic payload when the message type is
 * a supported localization source. Unsupported types return UNSUPPORTED_MESSAGE
 * so callers can fall back to an attached snapshot without treating cmd_vel as pose.
 */
export function extractSpatialContextFromRos2Message(
  messageType: string,
  data: unknown,
  options: ROS2SpatialParseOptions = {},
): Result<ROS2SpatialPhysicalContext, ROS2SpatialContextError> {
  const normalized = normalizeMessageType(messageType);
  if (normalized.endsWith("nav_msgs/odometry")) {
    return parseOdometrySpatialContext(data, options);
  }
  if (normalized.endsWith("geometry_msgs/posestamped")) {
    return parsePoseStampedSpatialContext(data, options);
  }
  if (normalized.endsWith("geometry_msgs/transformstamped")) {
    return parseTransformSpatialContext(data, options);
  }
  if (normalized.endsWith("tf2_msgs/tfmessage")) {
    return parseTfMessageSpatialContext(data, options);
  }
  return spatialError("UNSUPPORTED_MESSAGE", `message type ${messageType} is not a localization source`);
}
