import { describe, expect, it } from "vitest";
import { buildHierarchy, type RawRegistry } from "../../server/model/hierarchy.ts";
import { parseNeonPlan } from "../../shared/floor-plan.ts";
import { classifyFloorPlanHistoryChannel, type FloorPlanLinkHistoryChannel } from "../../shared/floor-plan-link-history.ts";
import type { EntityItem } from "../../shared/types.ts";
import { inspectPlanLinks, linkHistoryStatus, linkHistoryTotals } from "./floor-plan-link-audit-data.ts";
import { inspectPlan, roomOpportunities } from "./floor-plan-opportunities.ts";

const LIGHT = "light.spots";
const DISABLED = "light.disabled";
const AREA_ONLY = "light.area_only";
const GROUP = "light.group";
const CONTACT = "binary_sensor.door";
const MOTION = "binary_sensor.motion";
const PRESENCE = "binary_sensor.presence";
const MISSING = "binary_sensor.removed";
const FOREIGN = "light.foreign";
const SWITCH = "switch.relay";

function fixture() {
  const raw: RawRegistry = {
    config: { location_name: "Demo House" },
    floors: [],
    devices: [],
    labels: [],
    areas: ["kitchen", "hall", "elsewhere"].map((area_id) => ({ area_id, name: area_id })),
    entities: [CONTACT, MOTION, PRESENCE, LIGHT, AREA_ONLY, GROUP, FOREIGN, SWITCH, DISABLED].map((entity_id) => ({
      entity_id,
      area_id: entity_id === CONTACT ? "hall" : entity_id === FOREIGN ? "elsewhere" : entity_id === SWITCH ? null : "kitchen",
      platform: entity_id === GROUP ? "group" : "demo",
      disabled_by: entity_id === DISABLED ? "user" : null,
    })),
    states: [CONTACT, MOTION, PRESENCE, LIGHT, AREA_ONLY, GROUP, FOREIGN, SWITCH].map((entity_id) => {
      const device_class = entity_id === CONTACT ? "door" : entity_id === MOTION ? "motion" : entity_id === PRESENCE ? "occupancy" : undefined;
      return { entity_id, state: entity_id === MOTION ? "unavailable" : "off", attributes: device_class ? { device_class } : {} };
    }),
  };
  const h = buildHierarchy(raw, "2026-03-10T10:00:00Z");
  const floor = {
    id: "lower",
    name: "Lower",
    rooms: [0, 3].map((x, index) => ({
      id: index ? "hall" : "kitchen",
      name: index ? "Hall drawing" : "Kitchen drawing",
      area_id: index ? "hall" : "kitchen",
      points: [
        [x, 0],
        [x + 3, 0],
        [x + 3, 3],
        [x, 3],
      ],
    })),
    openings: [
      { id: "door", type: "door", room_id: "kitchen", edge: 1, offset: 1.5, width: 0.6, contact: CONTACT },
      { id: "removed", type: "window", room_id: "kitchen", edge: 0, offset: 1.5, width: 0.6, contact: MISSING },
      { id: "unlinked", type: "window", room_id: "hall", edge: 0, offset: 1.5, width: 0.6 },
    ],
    furniture: [LIGHT, LIGHT, DISABLED, GROUP, FOREIGN, SWITCH, null].map((entity, index) => ({ id: `lamp_${index}`, type: "lamp_spot", entity, x: 1, z: 2 })),
    placements: [MOTION, MOTION, PRESENCE].map((entity_id, index) => ({ entity_id, x: 1, z: index * 0.5 + 0.5 })),
  };
  const plan = parseNeonPlan(JSON.stringify({ format: "neonplan3d", version: 1, building: { version: 1, floors: [floor] } }));
  const check = () => {
    const reading = inspectPlan(plan);
    return inspectPlanLinks(
      h,
      plan,
      reading,
      roomOpportunities(h, plan, reading).rooms.flatMap(({ rooms }) => rooms),
    );
  };
  return { plan, h, check };
}

describe("whole-plan link review", () => {
  it("counts each drawn opening once and repeated positions separately from the distinct linked channels", () => {
    const result = fixture().check();
    const link = (id: string) => result.links.find((row) => row.id === id);
    expect(result).toMatchObject({
      light: { positions: 7, linked: 6, distinct: 5 },
      opening: { positions: 3, linked: 2, distinct: 2 },
      motion: { positions: 2, linked: 2, distinct: 1 },
      presence: { positions: 1, linked: 1, distinct: 1 },
      linkedChannels: 9,
      noHALinks: false,
    });
    expect(link(CONTACT)).toMatchObject({ issues: [], roomKeys: ["0", "1"], ownerKey: "1", positions: 1 });
    expect(link(LIGHT)).toMatchObject({ issues: [], positions: 2 });
    expect(result.rooms[0].unlinkedLights).toBe(1);
    expect(result.rooms[1].unlinkedOpenings).toBe(1);
    expect(link(MOTION)?.issues).toEqual(["Unavailable now", "Linked to multiple openings or sensor positions"]);
    expect(link(MISSING)).toMatchObject({ issues: ["Missing in Home Assistant"], canOpenHistory: false });
    expect(link(AREA_ONLY)?.issues).toEqual(["Area only"]);
    expect(link(DISABLED)).toMatchObject({ issues: ["Disabled in Home Assistant"], canOpenHistory: false });
    expect(link(GROUP)).toMatchObject({ issues: ["Home Assistant group with combined states"], canOpenHistory: true });
    expect(link(FOREIGN)?.issues).toEqual(["Different Home Assistant area"]);
    expect(link(SWITCH)?.issues).toEqual(["No Home Assistant area"]);
    expect(result.eligible).toEqual([CONTACT, MOTION, PRESENCE, FOREIGN, LIGHT, SWITCH]);
  });

  it("keeps wrapped lights and uncertain sources out of the comparison while showing their Home Assistant role", () => {
    const { h, check } = fixture();
    const light = h.entities[GROUP];
    const skipped: [Partial<EntityItem>, string][] = [
      [{ platform: "switch_as_x" }, "Switch shown as a light (Switch as X)"],
      [{ platform: "template" }, "Home Assistant helper"],
      [{ platform: "", inRegistry: false }, "No Home Assistant entity registry entry to verify the source"],
      [{ platform: "" }, "Home Assistant did not identify the source integration"],
      [{ platform: "demo", role: "other" }, "Role or device class could not be verified for this check"],
    ];
    for (const [changes, text] of skipped) {
      h.entities[GROUP] = { ...light, ...changes };
      const { links, eligible } = check();
      expect(links.find(({ id }) => id === GROUP)).toMatchObject({ issues: [text], kind: null, role: changes.role ?? "light", canOpenHistory: true });
      expect(eligible).toEqual([CONTACT, MOTION, PRESENCE, FOREIGN, LIGHT, SWITCH]);
    }
    expect(classifyFloorPlanHistoryChannel(h, h.entities[MOTION])).toEqual({ kind: "motion", reason: null });
    // A device class the user set still counts: docs/decisions/2026-12-28-user-set-device-classes-count.md
    h.entities[MOTION] = { ...h.entities[MOTION], deviceClassOverride: "motion" };
    expect(classifyFloorPlanHistoryChannel(h, h.entities[MOTION])).toEqual({ kind: "motion", reason: null });
  });

  it("keeps links off the Recorder request for an export without Home Assistant links", () => {
    const { plan, check } = fixture();
    for (const room of plan.floors[0].rooms) room.areaId = null;
    for (const opening of plan.floors[0].openings) opening.signals = [];
    for (const object of plan.floors[0].objects) object.entityId = null;
    expect(check()).toMatchObject({ noHALinks: true, linkedChannels: 0, eligible: [], links: [] });
  });

  it("does not report a moved channel as steady or count an unreadable period as evidence", () => {
    const result = fixture().check();
    const link = result.links.find(({ id }) => id === SWITCH)!;
    const observation: FloorPlanLinkHistoryChannel = {
      entityId: SWITCH,
      kind: "switch",
      areaId: null,
      status: "steady",
      changeCount: 0,
      knownMs: 1200,
      hasGaps: true,
      currentUnavailable: false,
    };
    expect(linkHistoryStatus(link, observation)).toBe("No changes in available history");
    const moved = { ...observation, areaId: "kitchen" };
    expect(linkHistoryStatus(link, moved)).toBe("Home Assistant link changed · Refresh inventory");
    const unreadable = { ...observation, status: "unreadable" as const, knownMs: 0 };
    expect(linkHistoryStatus(link, unreadable)).toBe("Recorder read unavailable");
    expect(linkHistoryTotals([moved, unreadable], new Map([[SWITCH, link]]))).toEqual({
      changed: 0,
      steady: 0,
      "no-data": 0,
      unreadable: 1,
      ineligible: 0,
      gaps: 0,
      moved: 1,
    });
  });
});
