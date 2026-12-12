import { describe, expect, it } from "vitest";
import { floorPlanCounts, MAX_PLAN_BYTES, parseNeonPlan } from "../../shared/floor-plan.ts";
import { inspectFloor } from "./floor-plan-geometry.ts";

const first = {
  id: "room-a",
  name: "First room",
  area_id: "ha_area_first",
  points: [
    [0, 0],
    [3, 0],
    [3, 3],
    [0, 3],
  ],
  wall_heights: [null, 0, null, null],
};
const second = {
  id: "room-b",
  name: "Second room",
  area_id: "ha_area_second",
  points: [
    [3, 0],
    [5, 0],
    [5, 3],
    [3, 3],
  ],
  wall_heights: [null, null, null, 0],
};
const fixture = () => ({
  format: "neonplan3d",
  version: 1,
  exported_at: "2026-01-02T03:04:05Z",
  revision: 12,
  building: {
    version: 1,
    floors: [
      {
        id: "floor-a",
        name: "Test floor",
        ha_floor: "ha_floor_a",
        rooms: [structuredClone(first), structuredClone(second)],
        openings: [
          { id: "door-a", type: "door", style: "sliding", room_id: first.id, edge: 1, offset: 1.05, width: 0.9, contact: "binary_sensor.inside", sensor: null },
          { id: "window-a", type: "window", room_id: first.id, edge: 1, offset: 2.45, width: 0.8, tilt: "binary_sensor.tilted" },
          { id: "unsensed", type: "door", room_id: first.id, edge: 0, offset: 1, width: 0.8 },
        ],
        furniture: [
          { id: "light-1", type: "lamp_downlight", x: 1, z: 1, entity: "light.shared" },
          { id: "light-2", type: "lamp_downlight", x: 1, z: 2, entity: "light.shared" },
          { id: "light-3", type: "lamp_downlight", x: 3, z: 1, entity: "light.uncertain" },
          { id: "chair", type: "chair", x: 2, z: 1, entity: null },
        ],
      },
    ],
  },
});

describe("local NeonPlan import", () => {
  it("preserves explicit links, revision and export time and counts shared channels once", () => {
    const plan = parseNeonPlan(JSON.stringify(fixture()));
    expect(plan).toMatchObject({
      revision: "12",
      exportedAt: "2026-01-02T03:04:05Z",
      floors: [{ haFloorId: "ha_floor_a", rooms: [{ areaId: "ha_area_first" }, { areaId: "ha_area_second" }] }],
    });
    expect(floorPlanCounts(plan)).toEqual({ rooms: 2, areaLinks: 2, openings: 3, sensed: 2, bindings: 3, channels: 2 });
    expect(plan.floors[0].openings[1]).toMatchObject({ kind: "Window", signals: [{ kind: "Tilt", entityId: "binary_sensor.tilted" }] });
    expect(plan.floors[0].objects[3]).toMatchObject({ fixture: false, entityId: null });
  });

  it("rejects foreign schemas, oversized text, duplicate IDs and invalid locations", () => {
    expect(() => parseNeonPlan(JSON.stringify({ ...fixture(), version: 2 }))).toThrow(/unsupported/);
    expect(() => parseNeonPlan(" ".repeat(MAX_PLAN_BYTES + 1))).toThrow(/up to 5 MB/);
    const duplicate = fixture();
    duplicate.building.floors[0].rooms[1].id = first.id;
    expect(() => parseNeonPlan(JSON.stringify(duplicate))).toThrow(/duplicate IDs/);
    const invalid = fixture();
    invalid.building.floors[0].furniture[0].x = 100_001;
    expect(() => parseNeonPlan(JSON.stringify(invalid))).toThrow(/object positions/);
  });
});

describe("spatial relationships", () => {
  it("finds modeled passages, distinguishes windows from sliding doors and keeps boundary objects ambiguous", () => {
    const floor = parseNeonPlan(JSON.stringify(fixture())).floors[0];
    const geometry = inspectFloor(floor);
    expect(geometry.shared).toEqual([{ a: [3, 0], b: [3, 3], rooms: [first.id, second.id], kind: "Open passage" }]);
    expect(geometry.openings).toMatchObject([
      { opening: { kind: "Sliding door" }, geometry: "Shared span", roomIds: [first.id, second.id] },
      { opening: { kind: "Window" }, geometry: "Shared span", roomIds: [first.id, second.id] },
      { opening: { kind: "Door" }, geometry: "One room edge", roomIds: [first.id] },
    ]);
    expect(geometry.openings[0].span?.a[1]).toBeCloseTo(0.6);
    expect(geometry.openings[0].span?.b[1]).toBeCloseTo(1.5);
    expect(geometry.objects.map(({ roomIds }) => roomIds)).toEqual([[first.id], [first.id], [first.id, second.id], [first.id]]);
  });

  it("preserves conflicting heights, a mere adjoining wall, and openings which straddle two neighbors", () => {
    const floor = parseNeonPlan(JSON.stringify(fixture())).floors[0];
    floor.rooms[1].wallHeights[3] = 2.3;
    expect(inspectFloor(floor).shared[0].kind).toBe("Wall height differs");
    floor.rooms[0].wallHeights[1] = null;
    expect(inspectFloor(floor).shared[0].kind).toBe("Shared wall");
    floor.rooms[1].points = [
      [3, 0],
      [5, 0],
      [5, 1],
      [3, 1],
    ];
    floor.rooms.push({
      ...floor.rooms[1],
      id: "room-c",
      points: [
        [3, 1],
        [5, 1],
        [5, 3],
        [3, 3],
      ],
    });
    expect(inspectFloor(floor).openings[0]).toMatchObject({ geometry: "Ambiguous", roomIds: [first.id, second.id, "room-c"] });
  });

  it("does not turn a missing edge or an oversized span into a room crossing", () => {
    const floor = parseNeonPlan(JSON.stringify(fixture())).floors[0];
    floor.openings[0].offset = 0.01;
    floor.openings[1].edge = 10;
    expect(inspectFloor(floor).openings.slice(0, 2)).toMatchObject([
      { geometry: "Unplaced", span: null, roomIds: [first.id] },
      { geometry: "Unplaced", span: null, roomIds: [first.id] },
    ]);
  });
});
