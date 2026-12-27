import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import { parseNeonPlan } from "../../shared/floor-plan.ts";
import { assessHouse, EMPTY_GUIDE } from "../../shared/guide.ts";
import type { RoomLightControllersResponse } from "../../shared/health/lights.ts";
import { EMPTY_INVENTORY } from "../../shared/inventory.ts";
import { DEFAULT_NAMING } from "../../shared/naming.ts";
import { EMPTY_PARAMETERS } from "../../shared/parameters.ts";
import { PLAN_ADVICE_COUNT_MAX } from "../../shared/plan-advice.ts";
import { NOTHING_INSTALLED, type RecipeInstalled } from "../../shared/recipes.ts";
import { inspectPlan, roomOpportunities } from "./floor-plan-opportunities.ts";
import { buildFloorPlanRoomPlanning, projectFloorPlanAdvice } from "./floor-plan-room-planning.ts";

const at = "2026-01-10T10:00:00Z";
const naming = { ...DEFAULT_NAMING, areaCodes: { alpha: "alpha", beta: "beta", gamma: "gamma" } };
const box = (x: number) => [
  [x, 0],
  [x + 3, 0],
  [x + 3, 3],
  [x, 3],
];
const room = (id: string, x: number, wall_heights?: number[]) => ({ id, area_id: id, name: `Private room ${id}`, points: box(x), wall_heights });
const light = (id: string, x: number, entity?: string, z = 1) => ({ id, type: "lamp_spot", x, z, entity });
const placement = (entity_id: string, x: number, z = 2) => ({ entity_id, x, z });
const opening = (id: string, type: "door" | "window", edge: number, contact?: string, offset = 1.5) => ({
  id,
  room_id: "alpha",
  type,
  edge,
  contact,
  offset,
  width: 0.6,
});
type Entity = { id: string; klass?: string; area?: string | null; state?: string; disabled?: boolean; platform?: string; uniqueId?: string };
const motion = { id: "binary_sensor.private_motion", klass: "motion" };
const lights = { id: "light.private_single" };
const windowContact = { id: "binary_sensor.private_window", klass: "window" };
const fullyRead = { ok: true, controllers: [], readAt: at, unreadable: 0 } as const satisfies RoomLightControllersResponse;

function fixture({
  entities = [],
  floor = {},
  rooms = [room("alpha", 0), room("beta", 3)],
  installed = NOTHING_INSTALLED,
}: { entities?: Entity[]; floor?: Record<string, unknown>; rooms?: ReturnType<typeof room>[]; installed?: RecipeInstalled | null } = {}) {
  const plan = parseNeonPlan(
    JSON.stringify({ format: "neonplan3d", version: 1, building: { version: 1, floors: [{ id: "floor", name: "Private floor", rooms, ...floor }] } }),
  );
  const raw: RawRegistry = {
    config: { location_name: "Private home" },
    floors: [],
    devices: [],
    labels: [],
    areas: [...new Set(rooms.map(({ area_id }) => area_id))].map((id) => ({ area_id: id, name: `Private room ${id}` })),
    entities: entities.map(({ id, area, platform, disabled, uniqueId }) => ({
      entity_id: id,
      area_id: area === undefined ? "alpha" : area,
      unique_id: uniqueId ?? id,
      platform: platform ?? "demo",
      disabled_by: disabled ? "user" : null,
    })),
    states: entities.map(({ id, klass, state }) => ({ entity_id: id, state: state ?? "off", attributes: { device_class: klass } })),
  };
  const h = buildHierarchy(raw, at);
  const reading = inspectPlan(plan);
  const selected = roomOpportunities(h, plan, reading).rooms[0].rooms[0];
  const assessment = assessHouse(h, EMPTY_INVENTORY, naming, EMPTY_PARAMETERS, EMPTY_GUIDE, installed, []).find(({ areaId }) => areaId === "alpha");
  const build = (lightControllers: RoomLightControllersResponse | null = fullyRead) =>
    buildFloorPlanRoomPlanning({ h, room: selected, reading, assessment, lightControllers, naming });
  return { build, plan, selected };
}

describe("selected floor-plan room planning", () => {
  it("counts repeated positions as one channel while exposing cross-room and overlapping links, missing fixtures and wrong links", () => {
    const report = fixture({
      entities: [
        lights,
        { id: "light.private_cross" },
        { id: "light.private_disabled", disabled: true },
        { id: "light.private_other_room", area: "beta" },
        { id: "light.private_dead", state: "unavailable" },
        { id: "light.private_unknown", state: "unknown" },
        motion,
        { id: "switch.private_raw" },
      ],
      floor: {
        furniture: [
          light("one", 1, lights.id),
          light("two", 2, lights.id),
          light("unlinked", 1.5),
          light("cross", 1, "light.private_cross"),
          light("cross-also", 4, "light.private_cross"),
          light("boundary", 3, "light.private_cross"),
          light("disabled", 1, "light.private_disabled"),
          light("different-area", 1, "light.private_other_room"),
          light("dead", 1, "light.private_dead"),
          light("unknown", 1, "light.private_unknown"),
          light("wrong", 2, motion.id),
          light("raw", 2, "switch.private_raw"),
          light("missing", 2, "light.private_deleted"),
          { id: "chair", type: "chair", x: 2, z: 2 },
        ],
      },
    }).build();
    expect(report.fixtures).toEqual({
      drawn: 12,
      linked: 11,
      unlinked: 1,
      channels: 9,
      reporting: 1,
      repeatedChannels: 1,
      crossRoomChannels: 1,
      ambiguousChannels: 1,
      overlappingPositions: 1,
      switches: 1,
      disabled: 1,
      wrongType: 1,
      mismatched: 1,
      unavailable: 1,
      unknown: 1,
      missing: 1,
    });
    expect(report.zones.mappedLightZones).toBe(1);
    expect(report.eligibleOutcomes).not.toContain("motion_lights");
  });

  it("uses valid independent motion and presence, and compares coverage across connected drawn zones", () => {
    const report = fixture({
      rooms: [room("alpha", 0, [2, 0, 2, 2]), room("beta", 3, [2, 0, 2, 0]), room("gamma", 6, [2, 2, 2, 0])],
      entities: [
        motion,
        { id: "binary_sensor.private_presence", klass: "occupancy" },
        { id: "binary_sensor.private_motion2", klass: "motion" },
        { id: "binary_sensor.private_motion3", klass: "motion", platform: "group" },
        { id: "binary_sensor.private_motion4", klass: "motion", area: "beta" },
        { id: "binary_sensor.private_presence2", klass: "presence", state: "unavailable" },
      ],
      floor: {
        placements: [
          placement(motion.id, 2),
          placement("binary_sensor.private_motion2", 1),
          placement("binary_sensor.private_motion2", 2),
          placement("binary_sensor.private_motion4", 1),
          placement("binary_sensor.private_removed", 2),
        ],
      },
    }).build();
    expect(report.activity).toMatchObject({
      motion: { placed: 1, areaOnly: 0, ambiguous: 1, mismatched: 1, wrongType: 1 },
      presence: { placed: 0, areaOnly: 1, unavailable: 1 },
      missingPlacementLinks: 1,
    });
    expect(report.zones).toEqual({ openPassages: 1, connectedRooms: 3, mappedLightZones: 0 });
    expect(report.recommendations.find(({ outcome }) => outcome === "occupancy")).toMatchObject({
      state: "prepare",
      checks: expect.arrayContaining([expect.stringContaining("open passages")]),
    });
  });

  it("separates reporting windows from doors, missing links and physical passages", () => {
    const report = fixture({
      entities: [
        windowContact,
        { id: "binary_sensor.private_area_only", klass: "door" },
        { id: "binary_sensor.private_same_opening", klass: "door" },
        { id: "binary_sensor.private_adjacent", klass: "door", area: "beta" },
      ],
      floor: {
        openings: [
          opening("window", "window", 0, windowContact.id),
          opening("door", "door", 1, "binary_sensor.private_adjacent", 1),
          opening("missing", "door", 2),
          opening("wrong", "door", 3, "binary_sensor.private_same_opening", 1),
          opening("same-link", "door", 3, "binary_sensor.private_same_opening", 2.2),
        ],
      },
    }).build();
    expect(report.contacts).toMatchObject({
      doors: 4,
      windows: 1,
      gapOpenings: 4,
      adjacent: 1,
      door: { placed: 0, areaOnly: 1, ambiguous: 2 },
      window: { placed: 1, areaOnly: 0 },
    });
    expect(report.recommendations.find(({ outcome }) => outcome === "left_open")).toMatchObject({
      state: "prepare",
      next: { areaId: "alpha", outcome: "left_open" },
    });
  });

  it("checks overlapping rules before suggesting another installation and ignores stale controller replies", () => {
    const setup = fixture({ entities: [motion, lights], floor: { furniture: [light("single", 1, lights.id)] } });
    expect(setup.build().eligibleOutcomes).toEqual(["occupancy", "motion_lights"]);
    const enabled = {
      id: "custom",
      entityId: "automation.custom",
      name: "Private custom rule",
      state: "enabled",
      triggers: ["motion"],
      targets: [{ id: lights.id, effects: ["turn_on"] }],
    } as const;
    const controllers: RoomLightControllersResponse & { ok: true } = {
      ok: true,
      readAt: at,
      unreadable: 0,
      controllers: [{ ...enabled, triggers: ["motion"], targets: [{ id: lights.id, effects: ["turn_on"] }] }],
    };
    const overlap = setup.build(controllers);
    expect(overlap.rules).toMatchObject({ automatic: 1, manual: 0, complete: true });
    expect(overlap.recommendations.find(({ outcome }) => outcome === "motion_lights")).toMatchObject({ state: "review-existing", recipe: "not-found" });
    expect(setup.build({ ...controllers, readAt: "old" }).recommendations.find(({ outcome }) => outcome === "motion_lights")).toMatchObject({
      state: "verify",
    });
    const manual = setup.build({ ...controllers, controllers: controllers.controllers.map((controller) => ({ ...controller, triggers: ["button"] })) });
    expect(manual.rules).toMatchObject({ automatic: 0, manual: 1 });
    expect(manual.eligibleOutcomes).toContain("motion_lights");
  });

  it("withholds install suggestions when recipe evidence or the area link is missing", () => {
    const unlinked = fixture({ entities: [motion], rooms: [room("alpha", 0), { ...room("beta", 3), area_id: "alpha" }], installed: null }).build();
    expect(unlinked.areaStatus).toBe("ambiguous");
    expect(unlinked.recommendations[0]).toMatchObject({ state: "blocked", next: null });
    expect(projectFloorPlanAdvice(unlinked)).toBeNull();
    const partial = fixture({ entities: [motion], installed: null }).build();
    expect(partial.recommendations[0]).toMatchObject({ state: "verify", recipe: "unknown" });
    expect(projectFloorPlanAdvice(partial)).toBeNull();
  });

  it("keeps a disabled installed Taxis recipe separate from a custom manual mapped-light rule", () => {
    const native = "taxis_motion_lights_alpha";
    // Home Assistant names it from the alias, not from that config id.
    const entityId = "automation.private_room_alpha_motion_lights_taxis";
    const setup = fixture({
      entities: [motion, lights, { id: entityId, uniqueId: native }],
      floor: { furniture: [light("single", 1, lights.id)] },
      installed: { ...NOTHING_INSTALLED, automations: { [native]: { alias: "Private recipe", path: null, input: {} } } },
    });
    const result = setup.build({
      ...fullyRead,
      controllers: [
        {
          id: native,
          entityId,
          name: "Private recipe",
          state: "disabled",
          triggers: ["motion"],
          targets: [{ id: lights.id, effects: ["turn_on"] }],
        },
        {
          id: "manual",
          entityId: "automation.manual",
          name: "Private manual rule",
          state: "enabled",
          triggers: ["button"],
          targets: [{ id: lights.id, effects: ["toggle"] }],
        },
      ],
    });
    expect(result.rules).toMatchObject({ automatic: 0, manual: 1, disabled: 0 });
    expect(result.recommendations.find(({ outcome }) => outcome === "motion_lights")).toMatchObject({
      state: "review-existing",
      recipe: "installed",
      runtime: "disabled",
    });
    expect(result.eligibleOutcomes).not.toContain("motion_lights");
  });

  it("keeps full local counts while bounding anonymous evidence on a dense supported drawing", () => {
    const rooms = Array.from({ length: 128 }, (_, i) => room(i === 0 ? "alpha" : `room${i}`, i * 3));
    const furniture = Array.from({ length: 1024 }, (_, i) => light(`light${i}`, 1, i < 80 ? lights.id : undefined));
    const result = fixture({ entities: [motion, lights], rooms, floor: { furniture } }).build();
    expect(result.fixtures).toMatchObject({ drawn: 1024, linked: 80, unlinked: 944, channels: 1, repeatedChannels: 1, reporting: 1 });
    const facts = projectFloorPlanAdvice(result);
    expect(facts).toEqual({
      outcomes: ["occupancy", "motion_lights"],
      evidence: {
        placements: PLAN_ADVICE_COUNT_MAX,
        channels: 1,
        sharedChannels: 1,
        ambiguousChannels: 0,
        placedMotion: 0,
        areaMotion: 1,
        placedPresence: 0,
        areaPresence: 0,
        placedContacts: 0,
        areaContacts: 0,
        openPassages: 0,
        coverage: "partial",
        existingRules: "none-reported",
      },
    });
    expect(JSON.stringify(facts)).not.toMatch(/private|alpha|checks|reason|next|entityId/i);
  });
});
