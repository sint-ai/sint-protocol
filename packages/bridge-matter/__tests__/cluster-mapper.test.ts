/**
 * Matter cluster mapping and URI parsing.
 */

import { describe, expect, it } from "vitest";
import { ApprovalTier } from "@pshkv/core";
import {
  MatterClusterId,
  getClusterName,
  getSafetyTopics,
  isPhysicalActuatorCluster,
  isReadOnlyCluster,
  mapMatterToSint,
  parseMatterUri,
} from "../src/cluster-mapper.js";

describe("Matter cluster mapper", () => {
  it("maps DoorLock unlock to a T2 invoke resource", () => {
    const mapping = mapMatterToSint({
      fabricId: "fabric-home-01",
      nodeId: "node-123",
      endpointId: 1,
      clusterId: MatterClusterId.DoorLock,
      commandOrAttribute: "UnlockDoor",
      commandType: "invoke",
    });

    expect(mapping.resource).toBe(
      "matter://fabric-home-01/node/node-123/ep/1/DoorLock/commands/UnlockDoor",
    );
    expect(mapping.action).toBe("invoke");
    expect(mapping.tier).toBe(ApprovalTier.T2_ACT);
    expect(mapping.isPhysicalActuator).toBe(true);
    expect(getClusterName(MatterClusterId.DoorLock)).toBe("DoorLock");
  });

  it("keeps sensor reads at T0 and classifies actuator versus read-only clusters", () => {
    const mapping = mapMatterToSint({
      fabricId: "fabric-home-01",
      nodeId: "node-9",
      endpointId: 1,
      clusterId: MatterClusterId.TemperatureMeasurement,
      commandOrAttribute: "MeasuredValue",
      commandType: "read",
    });

    expect(mapping.tier).toBe(ApprovalTier.T0_OBSERVE);
    expect(mapping.resource).toContain("/attributes/MeasuredValue");
    expect(isReadOnlyCluster(MatterClusterId.TemperatureMeasurement)).toBe(true);
    expect(isPhysicalActuatorCluster(MatterClusterId.OnOff)).toBe(false);
    expect(getSafetyTopics(MatterClusterId.DoorLock)).toContain("tamper-detected");
    expect(getSafetyTopics(MatterClusterId.OnOff)).toEqual([]);
  });

  it("parses a valid Matter URI and rejects a malformed one", () => {
    expect(parseMatterUri("matter://fabric-01/node/123/ep/1/DoorLock/commands/UnlockDoor")).toEqual({
      fabricId: "fabric-01",
      nodeId: "123",
      endpointId: 1,
      clusterName: "DoorLock",
      resourceType: "commands",
      commandOrAttribute: "UnlockDoor",
    });
    expect(parseMatterUri("matter://broken")).toBeNull();
  });
});
