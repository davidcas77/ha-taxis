import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import { assessHouse, EMPTY_GUIDE, type GuideSettings } from "../../shared/guide.ts";
import { EMPTY_INVENTORY, setRecipeWanted, type InventorySettings } from "../../shared/inventory.ts";
import { DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_PARAMETERS } from "../../shared/parameters.ts";
import { NOTHING_INSTALLED } from "../../shared/recipes.ts";
import type { Change } from "../../shared/types.ts";
import { roomAudit, roomReading } from "./room-audit-data.ts";

const fetched = "2026-12-10T09:00:00Z";
function house() {
  const raw: RawRegistry = {
    config: { location_name: "Room audit" },
    floors: [],
    areas: [
      { area_id: "study", name: "Study" },
      { area_id: "landing", name: "Landing" },
      { area_id: "storage", name: "Storage" },
      { area_id: "future", name: "Future room" },
    ],
    devices: [{ id: "stored_device", name: "Stored device", area_id: "storage" }],
    integrations: [{ entry_id: "bridge", title: "Test Bridge", domain: "test", state: "setup_retry" }],
    entities: [
      { entity_id: "light.desk", platform: "demo", area_id: "study" },
      { entity_id: "binary_sensor.landing_motion", platform: "demo", area_id: "landing", config_entry_id: "bridge" },
      { entity_id: "sensor.landing_temperature", platform: "demo", area_id: "landing", config_entry_id: "bridge" },
      { entity_id: "sensor.landing_light", platform: "demo", area_id: "landing", config_entry_id: "bridge" },
      { entity_id: "binary_sensor.landing_group", platform: "group" },
      { entity_id: "timer.landing_hold", platform: "timer", area_id: "landing" },
      { entity_id: "light.whole_floor", platform: "group" },
      { entity_id: "sensor.disabled", platform: "demo", device_id: "stored_device", disabled_by: "user" },
      { entity_id: "switch.plug", platform: "demo", area_id: "study" },
    ],
    labels: [],
    states: [
      { entity_id: "light.desk", state: "off", attributes: {} },
      { entity_id: "binary_sensor.landing_motion", state: "unavailable", attributes: { device_class: "motion" } },
      { entity_id: "sensor.landing_temperature", state: "unknown", attributes: { device_class: "temperature", unit_of_measurement: "°C" } },
      { entity_id: "sensor.landing_light", state: "12", attributes: { device_class: "illuminance", unit_of_measurement: "lx" } },
      { entity_id: "binary_sensor.landing_group", state: "off", attributes: { device_class: "motion", entity_id: ["binary_sensor.landing_motion"] } },
      { entity_id: "timer.landing_hold", state: "idle", attributes: {} },
      { entity_id: "light.whole_floor", state: "off", attributes: { entity_id: ["light.desk", "light.external_missing"] } },
      { entity_id: "switch.plug", state: "off", attributes: {} },
    ],
  };
  return buildHierarchy(raw, fetched);
}

function audit(
  h: ReturnType<typeof house>,
  room: string,
  inventory: InventorySettings = EMPTY_INVENTORY,
  guide: GuideSettings = EMPTY_GUIDE,
  changes: Change[] = [],
) {
  const area = assessHouse(h, inventory, DEFAULT_NAMING, EMPTY_PARAMETERS, guide, NOTHING_INSTALLED, changes).find(({ areaId }) => areaId === room) ?? null;
  return roomAudit(h, h.areas[room], inventory, DEFAULT_NAMING, EMPTY_PARAMETERS, area, NOTHING_INSTALLED, changes);
}

describe("Room audit", () => {
  it("reports available equipment even when a different goal requirement is missing", () => {
    const data = audit(house(), "study");
    const lighting = data.goals.find(({ key }) => key === "motion_lights");
    expect(data.lights.map(({ entityId }) => entityId)).toEqual(["light.desk"]);
    expect(data.controls).toEqual([]);
    expect(data.helpers).toEqual([]);
    expect(data.goals.map(({ key }) => key)).toEqual(["motion_lights"]);
    expect(lighting?.required).toEqual([
      expect.objectContaining({ key: "activity", status: "missing" }),
      expect.objectContaining({ key: "lights", status: "ready", usableEntityIds: ["light.desk"] }),
    ]);
    expect(lighting?.optional).toContainEqual(expect.objectContaining({ key: "lux", status: "missing" }));
    expect(lighting?.helpers).toContainEqual(expect.objectContaining({ required: true, row: expect.objectContaining({ status: "create", key: "lights" }) }));
  });

  it("shows relevant groups and raw sensors separately and preserves unavailable, unknown and numeric readings", () => {
    const h = house();
    const data = audit(h, "landing");
    expect(data.goals.map(({ key }) => key)).toEqual(["occupancy"]);
    expect(data.goals[0].required).toEqual([expect.objectContaining({ key: "activity", status: "unavailable" })]);
    expect(data.sensors.map(({ entityId }) => entityId)).toEqual(["binary_sensor.landing_motion", "sensor.landing_temperature", "sensor.landing_light"]);
    expect(data.helpers).toEqual([
      expect.objectContaining({
        entity: expect.objectContaining({ entityId: "binary_sensor.landing_group" }),
        relation: "All reported members are in this room",
      }),
      expect.objectContaining({ entity: expect.objectContaining({ entityId: "timer.landing_hold" }), relation: "Assigned here" }),
    ]);
    expect(data.integrations).toMatchObject([
      {
        entry: { title: "Test Bridge", state: "setup_retry" },
        unavailable: [{ entityId: "binary_sensor.landing_motion" }],
        unverified: [{ entityId: "sensor.landing_temperature" }],
        roomIds: ["landing"],
      },
    ]);
    expect(roomReading(h.entities["binary_sensor.landing_motion"], "motion")).toBe("Unavailable");
    expect(roomReading(h.entities["sensor.landing_temperature"], "temperature")).toBe("No usable reading");
    expect(roomReading(h.entities["sensor.landing_light"], "illuminance")).toBe("12 lx");
  });

  it("shows no hardware wishlist for unplanned empty areas, but assesses a selected goal there", () => {
    const h = house();
    expect(audit(h, "storage")).toMatchObject({ devices: 1, active: 0, empty: false, goals: [] });
    expect(audit(h, "future")).toMatchObject({ devices: 0, active: 0, empty: true, goals: [] });
    const guide: GuideSettings = { areas: { future: { profile: "bathroom", goals: ["ventilation"] } } };
    const planned = audit(h, "future", EMPTY_INVENTORY, guide);
    expect(planned.goals).toMatchObject([{ key: "bathroom_fan", selected: true, readyRequired: 0, totalRequired: 2 }]);
  });

  it("leaves unselected excluded goals out and labels the queued move of existing equipment", () => {
    const h = house();
    const inventory = setRecipeWanted(EMPTY_INVENTORY, "study", "motion_lights", false, h);
    expect(audit(h, "study", inventory).goals).toEqual([]);
    const change: Change = {
      id: 1,
      kind: "entity",
      op: "update",
      targetId: "light.desk",
      scope: null,
      before: { area_id: "future" },
      after: { area_id: "study" },
      createdAt: fetched,
    };
    const data = audit(h, "study", EMPTY_INVENTORY, EMPTY_GUIDE, [change]);
    expect(data.roomChange).toBe(true);
    const lights = data.goals[0].required.find(({ key }) => key === "lights");
    expect(lights).toMatchObject({ status: "queued", queuedEntityIds: ["light.desk"], usableEntityIds: [] });
  });
});
