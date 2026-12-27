import { describe, expect, it } from "vitest";

import { buildHierarchy, type RawRegistry } from "../server/model/hierarchy.ts";
import { EMPTY_INVENTORY } from "./inventory.ts";
import type { LiveStates } from "./live.ts";
import { DEFAULT_NAMING, houseGroupId } from "./naming.ts";
import { buildPanel, houseSummary, roomSummary, type PanelRoom } from "./panel.ts";
import { EMPTY_PARAMETERS } from "./parameters.ts";

type Spec = {
  area?: string;
  state?: string;
  cls?: string;
  platform?: string;
  name?: string;
  members?: string[];
  id?: string;
  hidden?: boolean;
  diagnostic?: boolean;
};

function home(specs: Record<string, Spec>) {
  const raw = {
    config: { location_name: "Home", version: "1" },
    floors: [{ floor_id: "ground", name: "Ground", level: 0 }],
    areas: [
      { area_id: "kitchen", name: "Kitchen", floor_id: "ground" },
      { area_id: "hall", name: "Hall" },
      { area_id: "empty", name: "Empty" },
      { area_id: "study", name: "Study" },
    ],
    devices: [],
    entities: Object.entries(specs).map(([entity_id, s]) => ({
      entity_id,
      platform: s.platform ?? "demo",
      area_id: s.area ?? null,
      hidden_by: s.hidden ? "user" : null,
      entity_category: s.diagnostic ? "diagnostic" : null,
    })),
    labels: [],
    categories: { automation: [], script: [], scene: [], helpers: [] },
    states: Object.entries(specs).map(([entity_id, s]) => ({
      entity_id,
      state: s.state ?? "off",
      attributes: { device_class: s.cls, friendly_name: s.name, id: s.id, ...(s.members ? { entity_id: s.members } : {}) },
    })),
  } as unknown as RawRegistry;
  return buildHierarchy(raw, "2026-12-27T00:00:00Z");
}

const k = "kitchen";
const SPECS: Record<string, Spec> = {
  "light.kitchen_ceiling": { area: k, name: "Kitchen ceiling" },
  "light.kitchen_counter": { area: k, name: "Kitchenette counter" },
  "light.kitchen_pair": { area: k, platform: "group", members: ["light.kitchen_ceiling", "light.kitchen_counter"] },
  "light.kitchen_all": { area: k, platform: "group", members: ["light.kitchen_ceiling"] },
  "light.kitchen_hidden": { area: k, hidden: true },
  "light.kitchen_setting": { area: k, diagnostic: true },
  "sensor.kitchen_t1": { area: k, cls: "temperature", state: "20" },
  "sensor.kitchen_t2": { area: k, cls: "temperature", state: "unavailable" },
  "sensor.kitchen_t3": { area: k, cls: "temperature", state: "23" },
  "binary_sensor.kitchen_window": { area: k, cls: "window", state: "on" },
  "binary_sensor.kitchen_smoke": { area: k, cls: "smoke" },
  "binary_sensor.kitchen_occupied": { area: k, platform: "template", state: "unknown" },
  "input_boolean.kitchen_paused": { area: k },
  "timer.kitchen_override": { area: k, state: "idle" },
  "lock.kitchen_door": { area: k, state: "unlocked" },
  "automation.renamed_by_me": { id: "taxis_motion_lights_kitchen", state: "on" },
  "automation.mine": { area: k, state: "on" },
  [houseGroupId(DEFAULT_NAMING)]: { platform: "group", members: ["light.kitchen_ceiling"] },
  "light.porch": { state: "on" },
  "input_boolean.taxis_away": {},
  "person.ann": { state: "home" },
  "sensor.remote_battery": { cls: "battery", state: "7", diagnostic: true },
};

const panel = buildPanel(home(SPECS), EMPTY_INVENTORY, DEFAULT_NAMING, EMPTY_PARAMETERS, ["light.porch", "light.gone", "light.kitchen_ceiling"]);
const kitchen = panel.rooms[0];
const states = (over: Record<string, string> = {}): LiveStates =>
  Object.fromEntries(
    Object.entries(SPECS).map(([id, s]) => [id, { s: over[id] ?? s.state ?? "off", a: id === "light.kitchen_ceiling" ? { brightness: 128 } : {}, c: 0 }]),
  );
const ids = (list: PanelRoom["lights"]) => list.map((c) => c.entityId);

describe("control panel model", () => {
  it("builds rooms without hidden, diagnostic or Taxis entities, and leaves empty rooms out", () => {
    expect(panel.rooms.map((r) => r.areaId)).toEqual(["kitchen"]);
    expect(panel.floors).toEqual([{ id: "ground", name: "Ground" }]);
    expect(ids(kitchen.lights)).toEqual(["light.kitchen_ceiling", "light.kitchen_counter"]);
    expect(kitchen.lights.map((l) => l.name)).toEqual(["Ceiling", "Kitchenette counter"]);
    expect(kitchen.lightGroup).toBe("light.kitchen_all");
    expect(kitchen.switches).toEqual([]);
    expect(kitchen.readings).toMatchObject({
      openings: ["binary_sensor.kitchen_window"],
      alerts: ["binary_sensor.kitchen_smoke"],
      occupied: "binary_sensor.kitchen_occupied",
    });
    expect([kitchen.pause, kitchen.override]).toEqual(["input_boolean.kitchen_paused", "timer.kitchen_override"]);
    expect(kitchen.automations.map((a) => [a.entityId, a.taxis])).toEqual([
      ["automation.mine", false],
      ["automation.renamed_by_me", true],
    ]);
  });

  it("fills the house, the favourites in order and what is in no area", () => {
    expect(panel.house).toEqual({
      people: ["person.ann"],
      modes: [{ key: "away", entityId: "input_boolean.taxis_away" }],
      alarms: [],
      batteries: ["sensor.remote_battery"],
      alerts: [],
    });
    expect(panel.favourites.map((f) => f.entityId)).toEqual(["light.porch", "light.kitchen_ceiling"]);
    expect(ids(panel.unplaced)).toEqual(["light.porch"]);
  });

  it("uses the canonical thermometer when there is one", () => {
    const h = home({ ...SPECS, "sensor.kitchen_temperature": { area: k, cls: "temperature", platform: "min_max", state: "19" } });
    const room = buildPanel(h, EMPTY_INVENTORY, DEFAULT_NAMING, EMPTY_PARAMETERS, []).rooms[0];
    expect(room.readings.temperature).toEqual(["sensor.kitchen_temperature"]);
  });

  it("summarises a room and the house, never counting unavailable as on or open", () => {
    expect(roomSummary(kitchen, states({ "light.kitchen_ceiling": "on", "light.kitchen_counter": "unavailable" }))).toEqual({
      temperature: 21.5,
      humidity: null,
      occupied: null,
      lightsOn: 1,
      lightsTotal: 2,
      brightness: 50,
      open: ["binary_sensor.kitchen_window"],
      playing: [],
      heating: false,
      alerts: [],
      automation: "automatic",
      overrideEndsAt: null,
    });
    expect(houseSummary(panel, states({ "binary_sensor.kitchen_window": "unavailable" }))).toEqual({
      home: ["person.ann"],
      lightsOn: ["light.porch"],
      open: [],
      unlocked: ["lock.kitchen_door"],
      alerts: [],
      lowBatteries: ["sensor.remote_battery"],
    });
  });

  it("says who is in charge: paused, by hand, automatic, your own, manual", () => {
    const line = (over: Record<string, string>) => roomSummary(kitchen, states(over)).automation;
    const mine = "automation.renamed_by_me";
    expect(line({ "input_boolean.kitchen_paused": "on", "timer.kitchen_override": "active" })).toBe("paused");
    expect(line({ "timer.kitchen_override": "active" })).toBe("by-hand");
    expect(line({})).toBe("automatic");
    expect(line({ [mine]: "off" })).toBe("your-own");
    expect(line({ [mine]: "off", "automation.mine": "off" })).toBe("manual");
    const timed = states({ "timer.kitchen_override": "active" });
    timed["timer.kitchen_override"].a.finishes_at = "2026-12-27T10:00:00+00:00";
    expect(roomSummary(kitchen, timed).overrideEndsAt).toBe(Date.parse("2026-12-27T10:00:00Z"));
  });
});

describe("light groups with lamps that aren't listed", () => {
  const group = (members: string[], area: string | null = k) => ({ area: area ?? undefined, platform: "group", members });
  const lamps = (specs: Record<string, Spec>) => buildPanel(home(specs), EMPTY_INVENTORY, DEFAULT_NAMING, EMPTY_PARAMETERS, []);

  it("works on each lamp of the room once: hidden ones too, never disabled ones or another room's", () => {
    const panel = lamps({
      "light.kitchen_lamp": { area: k },
      "light.h1": { area: k, hidden: true },
      "light.h2": { area: k, hidden: true },
      "light.far": { area: "hall" },
      "light.mixed": group(["light.kitchen_lamp", "light.h1", "light.far"]),
      "light.hidden_pair": group(["light.h1", "light.h2"]),
      // The hall's only light is a group whose lamps are elsewhere.
      "light.elsewhere": group(["light.kitchen_lamp", "light.h1"], "hall"),
    });
    const [kitchen, hall] = panel.rooms;
    expect(kitchen.targets).toEqual(["light.kitchen_lamp", "light.h1", "light.h2"]);
    expect(hall.targets).toEqual(["light.far"]);
    expect(roomSummary(kitchen, { "light.h1": { s: "on", a: {}, c: 0 } }).lightsOn).toBe(1);
    expect(houseSummary(panel, { "light.h2": { s: "on", a: {}, c: 0 } }).lightsOn).toEqual(["light.h2"]);
  });

  it("switches a group whose lamps are all the room's own as one, also outside every room", () => {
    const panel = lamps({
      "light.h1": { area: k, hidden: true },
      "light.pair": group(["light.h1"]),
      "light.h3": { hidden: true },
      "light.loose": group(["light.h3"], null),
    });
    expect(panel.rooms[0].targets).toEqual(["light.pair"]);
    expect(panel.unplacedLights).toEqual(["light.loose"]);
  });
});

describe("the user's own automations without a room", () => {
  const lamp = (area: string) => ({ area });
  const h = home({
    "light.kitchen_lamp": lamp(k),
    "light.hall_lamp": lamp("hall"),
    "automation.hand_made": { state: "on" },
  });
  const build = (controls: Parameters<typeof buildPanel>[5]) => buildPanel(h, EMPTY_INVENTORY, DEFAULT_NAMING, EMPTY_PARAMETERS, [], controls).rooms;

  it("run the rooms whose things they control, and are unknown until that is read", () => {
    expect(build(null)[0].unsure).toBe(true);
    const [kitchen, hall] = build({ "automation.hand_made": ["light.kitchen_lamp"] });
    expect(kitchen.unsure).toBe(false);
    expect(roomSummary(kitchen, { "automation.hand_made": { s: "on", a: {}, c: 0 } }).automation).toBe("your-own");
    expect(hall.automations).toEqual([]);
  });

  it("belong to no room when they control more than 3", () => {
    const areas = ["kitchen", "hall", "empty"];
    const wide = home({ ...Object.fromEntries(areas.map((a) => [`light.${a}_lamp`, lamp(a)])), "automation.all_off": { state: "on" } });
    const all = { "automation.all_off": areas.map((a) => `light.${a}_lamp`) };
    const three = buildPanel(wide, EMPTY_INVENTORY, DEFAULT_NAMING, EMPTY_PARAMETERS, [], all).rooms;
    expect(three.map((r) => r.automations.length)).toEqual([1, 1, 1]);
    const four = home({
      ...Object.fromEntries(areas.map((a) => [`light.${a}_lamp`, lamp(a)])),
      "light.study_lamp": lamp("study"),
      "automation.all_off": { state: "on" },
    });
    const more = { "automation.all_off": [...all["automation.all_off"], "light.study_lamp"] };
    expect(buildPanel(four, EMPTY_INVENTORY, DEFAULT_NAMING, EMPTY_PARAMETERS, [], more).rooms.flatMap((r) => r.automations)).toEqual([]);
  });
});

describe("the room's own light group", () => {
  const own = (members: string[]) => ({ area: k, platform: "group", members });
  const build = (specs: Record<string, Spec>) => buildPanel(home(specs), EMPTY_INVENTORY, DEFAULT_NAMING, EMPTY_PARAMETERS, []);
  const targets = (specs: Record<string, Spec>) => build(specs).rooms.find((r) => r.areaId === k)!.targets;

  it("adds the lamps nothing else covers, and is used as one only when nothing does", () => {
    const hidden = { "light.h1": { area: k, hidden: true } };
    expect(targets({ ...hidden, "light.lamp": { area: k }, "light.kitchen_all": own(["light.lamp", "light.h1"]) })).toEqual(["light.lamp", "light.h1"]);
    expect(targets({ ...hidden, "light.kitchen_all": own(["light.h1"]) })).toEqual(["light.kitchen_all"]);
  });

  it("gives only its lamps here when it reaches into another room", () => {
    const panel = build({
      "light.h1": { area: k, hidden: true },
      "light.far": { area: "hall" },
      "light.kitchen_all": own(["light.h1", "light.far"]),
    });
    expect(panel.rooms.map((r) => r.targets)).toEqual([["light.h1"], ["light.far"]]);
  });

  it("counts an arealess lamp it covers once", () => {
    const panel = build({ "light.loose": {}, "light.kitchen_all": own(["light.loose"]) });
    expect(panel.rooms[0].targets).toEqual(["light.kitchen_all"]);
    expect(panel.unplacedLights).toEqual([]);
  });
});
