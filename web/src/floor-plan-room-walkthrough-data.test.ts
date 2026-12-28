import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import type { FloorPlan, PlanObject, PlanRoom } from "../../shared/floor-plan.ts";
import { inspectPlan, roomOpportunities } from "./floor-plan-opportunities.ts";
import { inspectWalkthroughRoom } from "./floor-plan-room-walkthrough-data.ts";

const room = (id: string, x: number): PlanRoom => ({
  id,
  areaId: id,
  name: id,
  points: [
    [x, 0],
    [x + 3, 0],
    [x + 3, 3],
    [x, 3],
  ],
  wallHeights: [null, null, null, null],
});

const pin = (id: string, x: number, entityId: string | null, fixture = false): PlanObject => ({ id, name: id, point: [x, 1], fixture, strip: false, entityId });

function demo() {
  const raw: RawRegistry = {
    config: { location_name: "Demo House" },
    floors: [],
    devices: [],
    labels: [],
    areas: [
      { area_id: "kitchen", name: "Kitchen" },
      { area_id: "hall", name: "Hall" },
    ],
    entities: [
      { entity_id: "light.spots", area_id: "kitchen", platform: "demo" },
      { entity_id: "binary_sensor.pir", area_id: "kitchen", platform: "demo" },
      { entity_id: "binary_sensor.door", area_id: "kitchen", platform: "demo" },
      { entity_id: "binary_sensor.presence", area_id: "kitchen", platform: "demo" },
      { entity_id: "sensor.lux", area_id: "kitchen", platform: "demo" },
      { entity_id: "light.hall", area_id: "hall", platform: "demo" },
      { entity_id: "light.group", area_id: "kitchen", platform: "group" },
      { entity_id: "switch.raw", area_id: "kitchen", platform: "demo" },
      { entity_id: "light.disabled", area_id: "kitchen", platform: "demo", disabled_by: "user" },
    ],
    states: [
      { entity_id: "binary_sensor.pir", state: "off", attributes: { device_class: "motion" } },
      { entity_id: "binary_sensor.door", state: "off", attributes: { device_class: "door" } },
      { entity_id: "binary_sensor.presence", state: "off", attributes: { device_class: "occupancy" } },
      { entity_id: "sensor.lux", state: "11", attributes: { device_class: "illuminance", unit_of_measurement: "lx" } },
      ...["light.spots", "light.hall", "light.group", "switch.raw", "light.disabled"].map((entity_id) => ({ entity_id, state: "off", attributes: {} })),
    ],
  };
  const h = buildHierarchy(raw, "2026-03-10T10:00:00Z");
  const plan: FloorPlan = {
    exportedAt: null,
    revision: null,
    floors: [
      {
        id: "lower",
        name: "Lower",
        haFloorId: null,
        rooms: [room("kitchen", 0), room("hall", 3)],
        walls: [],
        openings: [
          {
            id: "entry",
            kind: "Door",
            roomId: "kitchen",
            wallId: null,
            edge: 1,
            offset: 1.5,
            width: 0.6,
            signals: [{ kind: "Contact", entityId: "binary_sensor.door" }],
          },
          { id: "window", kind: "Window", roomId: "kitchen", wallId: null, edge: 0, offset: 1, width: 0.6, signals: [] },
        ],
        objects: [
          pin("east spots", 1, "light.spots", true),
          pin("west spots", 2, "light.spots", true),
          pin("ambiguous PIR", 3, "binary_sensor.pir"),
          pin("other PIR pin", 4, "binary_sensor.pir"),
          pin("misplaced hall light", 1.5, "light.hall", true),
          pin("group pin", 2, "light.group", true),
          pin("raw switch pin", 2, "switch.raw", true),
          pin("disabled pin", 2, "light.disabled", true),
          pin("pendant", 2.5, null, true),
          pin("renamed light", 2, "light.removed", true),
        ],
      },
    ],
  };
  const check = (index = 0) => {
    const reading = inspectPlan(plan);
    return inspectWalkthroughRoom(h, plan, reading, roomOpportunities(h, plan, reading).rooms[0].rooms[index]);
  };
  return { h, plan, check };
}

describe("room device placement walkthrough", () => {
  it("blames an unread device class only when no class is known", () => {
    const { h, check } = demo();
    const door = h.entities["binary_sensor.door"];
    const detail = () => check().issues.find(({ entityId }) => entityId === door.entityId)?.detail;
    Object.assign(door, { deviceClass: null, deviceClassOverride: undefined });
    expect(detail()).toMatch(/couldn't read/);
    door.deviceClass = "vibration";
    expect(detail()).toMatch(/individual room sensor/);
  });

  it("groups light positions and identifies area-only channels, shared contacts, misplaced and unsupported drawing links", () => {
    const { check } = demo();
    const { channels, issues } = check();
    const channel = (id: string) => channels.find(({ entity }) => entity.entityId === id);
    expect(channel("light.spots")).toMatchObject({
      status: "Placed",
      eligible: true,
      issues: [],
      placements: [{ label: "east spots" }, { label: "west spots" }],
    });
    expect(channel("binary_sensor.pir")).toMatchObject({ status: "Check placement", eligible: true });
    expect(channel("binary_sensor.pir")?.issues).toEqual(expect.arrayContaining(["Overlaps multiple rooms", "Multiple links for one sensor"]));
    expect(channel("light.hall")).toMatchObject({ status: "Check placement", eligible: false, issues: ["Drawing position and Home Assistant area disagree"] });
    expect(channel("binary_sensor.door")).toMatchObject({ status: "Placed", kind: "contact", eligible: true, issues: [] });
    expect(check(1).channels.find(({ entity }) => entity.entityId === "binary_sensor.door")).toMatchObject({ status: "Placed", eligible: false });
    expect(channel("binary_sensor.presence")).toMatchObject({ status: "Area only", kind: "presence", eligible: true });
    expect(channel("sensor.lux")).toMatchObject({ status: "Area only", kind: "illuminance", eligible: true });
    expect(channel("light.group")).toBeUndefined();
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "pendant", detail: expect.stringContaining("no entity link") }),
        expect.objectContaining({ label: "Window · window", detail: expect.stringContaining("No contact or tilt is linked") }),
        expect.objectContaining({ entityId: "light.removed", detail: expect.stringContaining("exact entity ID") }),
        expect.objectContaining({ entityId: "light.group", detail: expect.stringContaining("Group or helper") }),
        expect.objectContaining({ entityId: "switch.raw", detail: expect.stringContaining("Raw switch") }),
        expect.objectContaining({ entityId: "light.disabled", detail: expect.stringContaining("Disabled in Home Assistant") }),
      ]),
    );
  });

  it("keeps ambiguous area links and link-free template exports out of Recorder selection", () => {
    const { plan, check } = demo();
    const [floor] = plan.floors;
    floor.rooms[1].areaId = "kitchen";
    expect(check().channels.every(({ eligible }) => !eligible)).toBe(true);
    expect(check().channels.find(({ entity }) => entity.entityId === "light.spots")?.status).toBe("Check placement");
    floor.rooms.forEach((value) => {
      value.areaId = null;
    });
    floor.openings.forEach((value) => {
      value.signals = [];
    });
    floor.objects.forEach((value) => {
      value.entityId = null;
    });
    expect(check()).toMatchObject({ hasPlanLinks: false, hasRoomEntityLinks: false, channels: [] });
  });
});
