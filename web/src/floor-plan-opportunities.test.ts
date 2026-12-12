import { describe, expect, it } from "vitest";
import { parseNeonPlan } from "../../shared/floor-plan.ts";
import type { HealthReport } from "../../shared/health.ts";
import type { AreaNode, EntityItem, Hierarchy } from "../../shared/types.ts";
import { inspectPlan, lightingOverlapByChannel, pauseOptions, roomOpportunities } from "./floor-plan-opportunities.ts";

const readAt = "2026-01-01T10:00:00Z";
const box = (x: number) => [
  [x, 0],
  [x + 3, 0],
  [x + 3, 3],
  [x, 3],
];
const door = { id: "door", type: "door", room_id: "drawing_a", edge: 1, offset: 1.5, width: 0.8, contact: "binary_sensor.entry" };

function demo() {
  const plan = parseNeonPlan(
    JSON.stringify({
      format: "neonplan3d",
      version: 1,
      building: {
        version: 1,
        floors: [
          {
            id: "drawing_lower",
            name: "Drawing lower",
            ha_floor: "lower",
            rooms: [
              { id: "drawing_a", name: "Drawing A", area_id: "a", points: box(0) },
              { id: "drawing_b", name: "Drawing B", area_id: "b", points: box(3) },
            ],
            openings: [door, { id: "window", type: "window", room_id: "drawing_b", edge: 1, offset: 1.5, width: 0.8, contact: "binary_sensor.window" }],
            furniture: [
              { id: "strip", type: "led_strip", x: 4, z: 1, entity: "light.strip" },
              { id: "main", type: "lamp_spot", x: 5, z: 1, entity: "switch.main" },
            ],
            placements: [{ entity_id: "binary_sensor.motion", x: 5, z: 2 }],
          },
          { id: "drawing_upper", name: "Drawing upper", ha_floor: "upper", rooms: [{ id: "drawing_c", name: "Drawing C", area_id: "c", points: box(0) }] },
        ],
      },
    }),
  );
  const area = (id: string, floorId: string): AreaNode => ({
    id,
    name: id.toUpperCase(),
    floorId,
    labels: [],
    icon: null,
    temperatureEntityId: null,
    humidityEntityId: null,
    deviceIds: [],
    entityIds: [],
  });
  const h: Hierarchy = {
    home: { name: "Synthetic", haVersion: null },
    fetchedAt: readAt,
    areas: { a: area("a", "lower"), b: area("b", "lower"), c: area("c", "upper"), d: area("d", "upper") },
    floors: [
      { id: "lower", name: "Lower", level: 0, icon: null, areaIds: ["a", "b"] },
      { id: "upper", name: "Upper", level: 1, icon: null, areaIds: ["c", "d"] },
    ],
    looseAreaIds: [],
    devices: {},
    entities: {},
    configEntries: {},
    labels: {},
    categories: { automation: [], script: [], scene: [], helpers: [] },
    unassignedEntityIds: [],
    counts: { floors: 2, areas: 4, devices: 0, entities: 0, disabledEntities: 0, unassigned: 0 },
  };
  const add = (entityId: string, role: EntityItem["role"], areaId: string | null, fields: Partial<EntityItem> = {}) => {
    h.entities[entityId] = {
      entityId,
      name: entityId,
      domain: entityId.split(".")[0],
      role,
      areaId,
      state: "on",
      inRegistry: true,
      members: [],
      platform: "demo",
      ...fields,
    } as EntityItem;
    if (areaId) h.areas[areaId].entityIds.push(entityId);
  };
  add("binary_sensor.entry", "opening", "a", { deviceClass: "door" });
  add("binary_sensor.window", "opening", "b", { deviceClass: "window" });
  add("light.strip", "light", "b");
  add("switch.main", "switch", "b");
  add("binary_sensor.motion", "motion", "b");
  add("sensor.lux", "illuminance", "b", { state: "18", unit: "lx" });
  add("input_boolean.pause", "helper", null, { platform: "input_boolean" });
  const inspect = () => {
    const reading = inspectPlan(plan);
    return { ...roomOpportunities(h, plan, reading), reading };
  };
  return { h, plan, inspect, add };
}

describe("whole-drawing automation evidence", () => {
  it("includes all floors and Home Assistant areas outside the drawing, with unique but reviewable choices", () => {
    const { h, inspect } = demo();
    const { rooms, outside } = inspect();
    const [, destination] = rooms[0].rooms;
    expect(rooms.flatMap(({ rooms }) => rooms.map(({ room }) => room.id))).toEqual(["drawing_a", "drawing_b", "drawing_c"]);
    expect(outside.map(({ id }) => id)).toEqual(["d"]);
    expect(destination.suggested).toEqual({
      contact: "door",
      strip: "light.strip",
      motion: "binary_sensor.motion",
      illuminance: "sensor.lux",
      main: "",
      pause: "",
    });
    expect(destination.findings).toEqual([
      "Motion: 1 placed.",
      "Illuminance: 1 assigned in Home Assistant without a plan placement.",
      "Window monitoring: 1 of 1 mapped windows have a reporting contact or tilt link.",
    ]);
    expect(destination.main.map(({ entityId }) => entityId)).toEqual(["switch.main"]);
    expect(pauseOptions(h, destination.area).map(({ entityId }) => entityId)).toEqual(["input_boolean.pause"]);
  });

  it("withholds shared channels, duplicate contacts, cross-room sensor placements and competing inputs", () => {
    const { plan, inspect, add } = demo();
    const [lower, upper] = plan.floors;
    upper.objects.push({ id: "shared", name: "Shared", point: [1, 1], fixture: true, strip: true, entityId: "light.strip" });
    upper.openings.push({ ...lower.openings[0], id: "another", roomId: "drawing_c" });
    lower.objects.find(({ entityId }) => entityId === "binary_sensor.motion")!.point = [3, 2];
    add("sensor.alternate", "illuminance", "b", { state: "9", unit: "lx" });
    const destination = inspect().rooms[0].rooms[1];
    expect(destination.suggested).toEqual({ contact: "", strip: "", motion: "", illuminance: "", main: "", pause: "" });
    expect(destination.findings.join(" ")).toMatch(/placement needs review.*overlap room boundaries.*multiple positions.*duplicate links/);
    expect(destination.lux).toHaveLength(2);
  });

  it("keeps windows and overlapping door spans out of entry suggestions", () => {
    const { plan, inspect } = demo();
    const [floor] = plan.floors;
    floor.openings.push({ ...floor.openings[0], id: "overlapping-window", kind: "Window", signals: [] });
    expect(inspect().rooms[0].rooms[1].routes).toEqual([]);
    expect(inspect().reading.floors.get(floor.id)?.overlappingOpenings).toEqual(new Set(["door", "overlapping-window"]));
    floor.openings[0].kind = "Window";
    expect(inspect().rooms[0].rooms[1].doors).toBe(0);
  });

  it("keeps a door unconfirmed when an overlapping room reuses the same wall", () => {
    const { plan, inspect } = demo();
    const [floor] = plan.floors;
    floor.rooms.push({ ...floor.rooms[0], id: "another_room", areaId: null });
    expect(inspect().reading.floors.get(floor.id)?.openings[0]).toMatchObject({ geometry: "Ambiguous" });
    expect(inspect().rooms[0].rooms[1].routes).toEqual([]);
  });

  it("treats a wrong floor, duplicate room links and unusable states as gaps", () => {
    const { h, plan, inspect } = demo();
    h.entities["sensor.lux"].state = "unavailable";
    const destination = () => inspect().rooms[0].rooms[1];
    expect(destination().suggested.illuminance).toBe("");
    expect(destination().findings).toContain("Illuminance: 1 need review: no usable reading.");
    h.areas.b.floorId = "upper";
    expect(destination().suggested).toMatchObject({ contact: "", strip: "", motion: "" });
    expect(destination().findings[0]).toMatch(/floors? disagree/);
    plan.floors[1].rooms[0].areaId = "b";
    expect(destination().findings[0]).toMatch(/More than one plan room/);
  });

  it("offers structurally verified links with unknown states for Recorder only", () => {
    const { h, inspect, add } = demo();
    for (const id of ["binary_sensor.entry", "binary_sensor.motion", "sensor.lux", "light.strip", "switch.main", "input_boolean.pause"]) {
      h.entities[id].state = "unavailable";
    }
    add("sensor.hidden_lux", "illuminance", "b", { state: "unknown", unit: "lx", hidden: true });
    add("sensor.disabled_lux", "illuminance", "b", { state: "unknown", unit: "lx", disabled: true });
    add("input_boolean.hidden_pause", "helper", null, { state: "unknown", platform: "input_boolean", hidden: true });
    const destination = inspect().rooms[0].rooms[1];
    expect(destination.suggested).toEqual({ contact: "", strip: "", motion: "", illuminance: "", main: "", pause: "" });
    expect(destination.historyOnly).toMatchObject({
      routes: [{ id: "door" }],
      strips: [{ entityId: "light.strip" }],
      motion: [{ entity: { entityId: "binary_sensor.motion" } }],
      lux: [{ entity: { entityId: "sensor.lux" } }],
      main: [{ entityId: "switch.main" }],
    });
    expect(pauseOptions(h, destination.area)).toEqual([]);
    expect(pauseOptions(h, destination.area, true).map(({ entityId }) => entityId)).toEqual(["input_boolean.pause"]);
  });

  it("attributes rule conflicts only to the same inventory and exact mapped channel", () => {
    const report = {
      readAt,
      findings: [
        { check: "lights", entities: ["light.strip", "light.other"], title: "Two rules on this light" },
        { check: "missing", entity: "light.strip", title: "A different check" },
      ],
    } as HealthReport;
    expect(lightingOverlapByChannel(report, readAt)?.get("light.strip")).toEqual(["Two rules on this light"]);
    expect(lightingOverlapByChannel(report, readAt)?.has("switch.main")).toBe(false);
    expect(lightingOverlapByChannel(report, "other revision")).toBeNull();
  });
});
