import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import { EMPTY_INVENTORY } from "../../shared/inventory.ts";
import { helperEvidence } from "./helper-evidence-data.ts";
import { groupRecovery } from "./helper-group-recovery-data.ts";

type Input = {
  id: string;
  area?: string;
  device?: string;
  type?: string;
  state?: string;
  platform?: string;
  disabled?: boolean;
  name?: string;
  restored?: boolean;
};

function fixture(groupArea: string, members: string[], inputs: Input[], groupClass?: string) {
  const raw: RawRegistry = {
    config: {},
    floors: [],
    labels: [],
    areas: [
      { area_id: "utility", name: "Utility" },
      { area_id: "washroom", name: "Washroom" },
      { area_id: "office", name: "Office" },
    ],
    devices: [
      { id: "pair", area_id: groupArea },
      { id: "zones", area_id: groupArea },
      { id: "other_room", area_id: "office" },
    ],
    entities: [
      { entity_id: "binary_sensor.combined", platform: "group", area_id: groupArea, config_entry_id: "group" },
      ...inputs.map(({ id, area, device, platform, disabled }) => ({
        entity_id: `binary_sensor.${id}`,
        area_id: area,
        device_id: device,
        platform: platform ?? "demo",
        disabled_by: disabled ? "user" : undefined,
      })),
    ],
    states: [
      {
        entity_id: "binary_sensor.combined",
        state: "off",
        attributes: { device_class: groupClass, entity_id: members.map((id) => `binary_sensor.${id}`) },
      },
      ...inputs.map(({ id, type, state, name, restored }) => ({
        entity_id: `binary_sensor.${id}`,
        state: state ?? "off",
        attributes: { device_class: type ?? "motion", friendly_name: name ?? id, restored },
      })),
    ],
  };
  const h = buildHierarchy(raw, "2026-01-01T09:00:00Z");
  const group = h.entities["binary_sensor.combined"];
  return groupRecovery(h, group, helperEvidence(h, group).members, EMPTY_INVENTORY).map(({ member, options }) => ({
    id: member.id,
    state: member.state,
    options: options.map(({ entityId }) => entityId),
  }));
}

describe("Group input recovery", () => {
  it("uses the helper's reported motion class when its only input is missing", () => {
    expect(
      fixture(
        "utility",
        ["missing"],
        [
          { id: "replacement", area: "utility" },
          { id: "unassigned" },
          { id: "remote", area: "office" },
          { id: "remote_override", area: "utility", device: "other_room" },
          { id: "presence", area: "utility", type: "occupancy" },
          { id: "off", area: "utility", state: "unavailable" },
          { id: "unknown", area: "utility", state: "unknown" },
          { id: "disabled", area: "utility", disabled: true },
          { id: "restored", area: "utility", restored: true },
          { id: "aggregate", area: "utility", platform: "template" },
          { id: "zone_one", device: "zones" },
          { id: "zone_two", device: "zones" },
          { id: "duplicate_a", area: "utility", name: "Duplicate" },
          { id: "duplicate_b", area: "utility", name: "Duplicate" },
        ],
        "motion",
      ),
    ).toEqual([{ id: "binary_sensor.missing", state: "Missing", options: ["binary_sensor.replacement"] }]);
  });

  it("identifies the unavailable member and excludes the working sibling and a duplicate device signal", () => {
    expect(
      fixture(
        "washroom",
        ["first", "second"],
        [
          { id: "first", device: "pair", type: "occupancy" },
          { id: "second", area: "washroom", type: "occupancy", state: "unavailable" },
          { id: "first_alias", device: "pair", type: "occupancy" },
          { id: "replacement", area: "washroom", type: "occupancy" },
        ],
      ),
    ).toEqual([{ id: "binary_sensor.second", state: "Unavailable", options: ["binary_sensor.replacement"] }]);
  });

  it("withholds unassigned spares and does not infer a class from the missing ID", () => {
    expect(fixture("office", ["old_motion"], [{ id: "spare" }], "motion")).toEqual([{ id: "binary_sensor.old_motion", state: "Missing", options: [] }]);
    expect(fixture("office", ["old_motion"], [{ id: "office_motion", area: "office" }])).toEqual([
      { id: "binary_sensor.old_motion", state: "Missing", options: [] },
    ]);
  });

  it("uses an agreeing local member's role when the group has no class", () => {
    expect(
      fixture(
        "washroom",
        ["working", "missing"],
        [
          { id: "working", area: "washroom" },
          { id: "spare_motion", area: "washroom" },
          { id: "spare_presence", area: "washroom", type: "occupancy" },
        ],
      ),
    ).toEqual([{ id: "binary_sensor.missing", state: "Missing", options: ["binary_sensor.spare_motion"] }]);
  });
});
