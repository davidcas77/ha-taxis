import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import { helperEvidence, helperPurpose } from "./helper-evidence-data.ts";

function house() {
  const raw: RawRegistry = {
    config: {},
    floors: [],
    areas: [],
    devices: [],
    labels: [],
    entities: [
      { entity_id: "binary_sensor.motion", platform: "demo" },
      { entity_id: "binary_sensor.offline", platform: "demo" },
      { entity_id: "binary_sensor.disabled", platform: "demo", disabled_by: "user" },
      { entity_id: "binary_sensor.room_motion", platform: "group" },
      { entity_id: "binary_sensor.floor_motion", platform: "group" },
      { entity_id: "binary_sensor.unreadable", platform: "group" },
      { entity_id: "timer.occupancy", platform: "timer" },
      { entity_id: "automation.hold", platform: "automation" },
    ],
    states: [
      { entity_id: "binary_sensor.motion", state: "off", attributes: {} },
      { entity_id: "binary_sensor.offline", state: "unavailable", attributes: {} },
      {
        entity_id: "binary_sensor.room_motion",
        state: "off",
        attributes: { entity_id: ["binary_sensor.missing", "binary_sensor.offline", "binary_sensor.motion", "binary_sensor.disabled", "binary_sensor.motion"] },
      },
      { entity_id: "binary_sensor.floor_motion", state: "off", attributes: { entity_id: ["binary_sensor.room_motion"] } },
      { entity_id: "binary_sensor.unreadable", state: "unavailable", attributes: {} },
      { entity_id: "timer.occupancy", state: "idle", attributes: {} },
      { entity_id: "automation.hold", state: "on", attributes: { entity_id: ["binary_sensor.room_motion"] } },
    ],
  };
  return buildHierarchy(raw, "2026-12-10T09:00:00Z");
}

describe("Helper evidence", () => {
  it("distinguishes missing from offline or disabled members and proves direct helper membership only", () => {
    const h = house();
    const evidence = helperEvidence(h, h.entities["binary_sensor.room_motion"]);
    expect(evidence.members.map(({ id, state }) => [id, state])).toEqual([
      ["binary_sensor.missing", "Missing"],
      ["binary_sensor.offline", "Unavailable"],
      ["binary_sensor.motion", "Reporting"],
      ["binary_sensor.disabled", "Disabled"],
    ]);
    expect(evidence.consumers.map(({ entityId }) => entityId)).toEqual(["binary_sensor.floor_motion"]);
    expect(evidence.membershipUnknown).toBe(false);
  });

  it("keeps unavailable group membership unknown and does not apply the group model to timers", () => {
    const h = house();
    expect(helperEvidence(h, h.entities["binary_sensor.unreadable"])).toMatchObject({ members: [], membershipUnknown: true });
    expect(helperEvidence(h, h.entities["timer.occupancy"])).toMatchObject({ members: [], membershipUnknown: false });
  });

  it("explains the scope of a group without claiming an unverified aggregation mode", () => {
    expect(helperPurpose({ key: "motion", level: "area", sources: ["binary_sensor.motion", "binary_sensor.offline"] })).toContain("any member");
    expect(helperPurpose({ key: "motion", level: "area", sources: ["binary_sensor.motion"] })).toContain("original source");
    expect(helperPurpose({ key: "lights", level: "floor", sources: ["light.room"] })).toContain("floor");
  });
});
