import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import { assessHouse, EMPTY_GUIDE, type AreaReadiness } from "../../shared/guide.ts";
import type { HealthFinding } from "../../shared/health.ts";
import { groupHomeHealth } from "../../shared/home-analysis.ts";
import { EMPTY_INVENTORY, setCounts, setRecipeWanted } from "../../shared/inventory.ts";
import { DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_PARAMETERS } from "../../shared/parameters.ts";
import { NOTHING_INSTALLED } from "../../shared/recipes.ts";
import { groupHomeRooms, isEmptyRoom, suggestHomeRooms } from "./home-dashboard-data.ts";

function house() {
  const raw: RawRegistry = {
    config: { location_name: "Home dashboard test" },
    floors: [{ floor_id: "upper", name: "Πάνω όροφος" }],
    areas: [
      { area_id: "room_10", name: "Δωμάτιο 10", floor_id: "upper" },
      { area_id: "room_2", name: "Δωμάτιο 2", floor_id: "upper" },
      { area_id: "empty_area", name: "Empty area" },
      { area_id: "spare_room", name: "Spare room" },
    ],
    devices: [],
    entities: [
      { entity_id: "light.room_2", platform: "demo", area_id: "room_2" },
      { entity_id: "binary_sensor.room_2_motion", platform: "demo", area_id: "room_2" },
    ],
    labels: [],
    states: [
      { entity_id: "light.room_2", state: "off", attributes: {} },
      { entity_id: "binary_sensor.room_2_motion", state: "off", attributes: { device_class: "motion" } },
    ],
  };
  return buildHierarchy(raw, "2026-11-18T00:00:00Z");
}

function assessments(h: ReturnType<typeof house>) {
  return assessHouse(h, EMPTY_INVENTORY, DEFAULT_NAMING, EMPTY_PARAMETERS, EMPTY_GUIDE, NOTHING_INSTALLED, []);
}

describe("Home rooms", () => {
  it("groups rooms including areas without a floor and matches names, floors and ids across Greek accents", () => {
    const h = house();
    expect(groupHomeRooms(h, "").map(({ id, rooms }) => [id, rooms.map((room) => room.id)])).toEqual([
      ["upper", ["room_2", "room_10"]],
      [null, ["empty_area", "spare_room"]],
    ]);
    expect(groupHomeRooms(h, "ΟΡΟΦΟΣ δωματιο 10")[0].rooms.map((room) => room.id)).toEqual(["room_10"]);
    expect(groupHomeRooms(h, "room_2")[0].rooms.map((room) => room.id)).toEqual(["room_2"]);
    expect(groupHomeRooms(h, "no floor spare")[0].rooms.map((room) => room.id)).toEqual(["spare_room"]);
    expect(groupHomeRooms(h, "unused")).toEqual([]);
    expect(groupHomeRooms(h, "").flatMap(({ rooms }) => rooms.filter(isEmptyRoom).map(({ id }) => id))).toEqual(["room_10", "empty_area", "spare_room"]);
  });

  it("explains a fresh opportunity from counted, reporting lighting and occupancy inventory", () => {
    const h = house();
    const areas = assessments(h);
    const suggestions = suggestHomeRooms(h, EMPTY_INVENTORY, DEFAULT_NAMING, areas, null);
    expect(suggestions).toEqual([
      expect.objectContaining({
        room: expect.objectContaining({ areaId: "room_2" }),
        title: "Explore automatic lighting",
        reason: expect.stringMatching(/lights and a motion sensor/i),
      }),
    ]);
    for (const inventory of [
      setCounts(h, EMPTY_INVENTORY, "binary_sensor.room_2_motion", false),
      setRecipeWanted(EMPTY_INVENTORY, "room_2", "motion_lights", false, h),
    ]) {
      expect(suggestHomeRooms(h, inventory, DEFAULT_NAMING, areas, null)).toEqual([]);
    }
    h.entities["binary_sensor.room_2_motion"].state = "unavailable";
    expect(suggestHomeRooms(h, EMPTY_INVENTORY, DEFAULT_NAMING, areas, null)).toEqual([]);
  });

  it("prioritizes selected automation work regardless of whole-room confirmation", () => {
    const h = house();
    const areas = assessments(h).map<AreaReadiness>((room) => {
      const stage = room.areaId === "room_10" ? "changes" : room.areaId === "spare_room" ? "test" : null;
      if (!stage) return room;
      return {
        ...room,
        equipmentConfirmed: false,
        automations: room.automations.map((automation) => (automation.key === "motion_lights" ? { ...automation, selected: true, stage } : automation)),
      };
    });
    expect(suggestHomeRooms(h, EMPTY_INVENTORY, DEFAULT_NAMING, areas, "spare_room").map(({ room, reason }) => [room.areaId, reason])).toEqual([
      ["room_10", "Review queued changes for automatic lighting."],
      ["room_2", "Controllable lights and a motion sensor are already in this room."],
    ]);
  });
});

describe("Home Health", () => {
  it("groups shared missing references across affected rules and separates different causes", () => {
    const findings: HealthFinding[] = [
      {
        id: "door-rule",
        check: "references",
        severity: "error",
        title: "Door reminder",
        detail: "Missing contact",
        entities: ["binary_sensor.missing_door"],
      },
      {
        id: "door-condition",
        check: "conditions",
        severity: "error",
        title: "Door check",
        detail: "Condition cannot pass",
        entities: ["binary_sensor.missing_door", "binary_sensor.other_door"],
      },
      { id: "old-dashboard", check: "references", severity: "warning", entity: "binary_sensor.missing_door", title: "Old dashboard", detail: "" },
      { id: "numeric-range", check: "conditions", severity: "error", title: "Invalid numeric range", detail: "" },
      { id: "manual-toggle", check: "conditions", severity: "info", title: "Switch is changed by hand", detail: "" },
      { id: "shared-light", check: "lights", severity: "warning", title: "Two rules use a light", detail: "" },
      { id: "setup", check: "setup", severity: "warning", title: "Helpers would benefit the room", detail: "" },
      { id: "offline", check: "unavailable", severity: "warning", title: "Not reporting", detail: "" },
    ];
    const diagnoses = groupHomeHealth(findings);
    expect(diagnoses.map(({ title }) => title)).toEqual(["Missing sensor reference", "A condition cannot pass", "Invalid numeric range", "Not reporting"]);
    expect(diagnoses[0]).toMatchObject({ severity: "error", check: "references" });
    expect(diagnoses[0].findings.map(({ id }) => id)).toEqual(["door-rule", "door-condition", "old-dashboard"]);
  });

  it("uses verified reference roles for different review steps with the exact ID retained for evidence", () => {
    const item = { kind: "automation", id: "piano", entityId: "automation.piano", name: "Piano" } as const;
    const cases = groupHomeHealth([
      {
        id: "ref",
        check: "references",
        severity: "error",
        item,
        title: "References",
        detail: "",
        entities: ["event.piano", "light.lamp"],
        referenceRoles: { "event.piano": ["trigger"], "light.lamp": ["target"] },
      },
      { id: "cond", check: "conditions", severity: "error", item, title: "Blocked condition", detail: "", entities: ["sensor.lux"] },
    ]);
    expect(cases).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: "Piano has a missing trigger",
          missingEntity: "event.piano",
          next: "Verify which event entity should start the affected automation.",
        }),
        expect.objectContaining({
          title: "Piano has a missing light target",
          missingEntity: "light.lamp",
          next: "Verify which light the affected action should control.",
        }),
        expect.objectContaining({
          title: "Piano cannot pass a condition",
          missingEntity: "sensor.lux",
          next: "Verify which sensor the condition should check.",
        }),
      ]),
    );
  });

  it("does not promote a second lighting setup when Taxis already found controllers", () => {
    const h = house();
    const areas = assessments(h).map((room) => ({
      ...room,
      automations: room.automations.map((automation) => (automation.key === "motion_lights" ? { ...automation, runtime: "disabled" as const } : automation)),
    }));
    expect(suggestHomeRooms(h, EMPTY_INVENTORY, DEFAULT_NAMING, areas, null)).toEqual([]);
  });
});
