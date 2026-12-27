import type { LiveStates } from "./live.ts";
import { canonicalId, helperExclusions, helperSuffixes } from "./helpers.ts";
import { HOUSE_MODES, type HouseModeKey } from "./house-modes.ts";
import { HOUSE_PAUSE_ID } from "./climate.ts";
import { areaInventory, type Capability, type InventorySettings } from "./inventory.ts";
import { areaCodes, floorCodes, houseGroupId, type NamingSettings } from "./naming.ts";
import { resolveIn, type ParameterSettings } from "./parameters.ts";
import { RECIPES, automationAlias, automationIdFor, runtimeIds } from "./recipes.ts";
import { resolveSpaces, spaceIds } from "./spaces.ts";
import type { AreaNode, EntityItem, Hierarchy } from "./types.ts";

// The control panel, built from the home's hierarchy. Pure: the structure holds
// no states, and the two summaries read them from what the server streams.

export const MAX_FAVOURITES = 60;
export type PanelSettings = { favourites: string[] };
export type PanelSettingsResponse = { ok: true; revision?: string; panel: PanelSettings } | { ok: false; error: string };

// `group`: a light group, which is a switch for other lights and isn't counted as one.
export type PanelControl = { entityId: string; name: string; domain: string; deviceClass: string | null; group?: true };
export type PanelRoom = {
  areaId: string;
  name: string;
  floorId: string | null;
  icon: string | null;
  lights: PanelControl[];
  lightGroup: string | null;
  climate: PanelControl[];
  covers: PanelControl[];
  media: PanelControl[];
  switches: PanelControl[];
  locks: PanelControl[];
  vacuums: PanelControl[];
  scenes: PanelControl[];
  readings: {
    temperature: string[];
    humidity: string[];
    illuminance: string[];
    openings: string[];
    occupied: string | null;
    alerts: string[];
  };
  automations: { entityId: string; name: string; taxis: boolean }[];
  pause: string | null;
  override: string | null;
};
export type Panel = {
  // alerts: alert sensors in no area, which no room would show.
  house: { people: string[]; modes: { key: HouseModeKey; entityId: string }[]; alarms: string[]; batteries: string[]; alerts: string[] };
  floors: { id: string | null; name: string }[];
  rooms: PanelRoom[];
  favourites: PanelControl[];
  unplaced: PanelControl[];
};

type Section = "lights" | "climate" | "covers" | "media" | "switches" | "locks" | "vacuums" | "scenes";
const SECTION: Record<string, Section> = {
  light: "lights",
  climate: "climate",
  cover: "covers",
  media_player: "media",
  switch: "switches",
  fan: "switches",
  humidifier: "switches",
  input_boolean: "switches",
  lock: "locks",
  valve: "locks",
  vacuum: "vacuums",
  scene: "scenes",
  script: "scenes",
  input_button: "scenes",
};
const ALERT_CLASSES = new Set(["smoke", "gas", "carbon_monoxide", "safety"]);
const OPENING_COVERS = new Set(["garage", "door", "gate", "window"]);
// The level the Battery low recipe warns at when it isn't told another.
export const LOW_BATTERY = 15;

const shown = (e: EntityItem | undefined): e is EntityItem => Boolean(e && !e.hidden && !e.disabled && !e.maintenance);
const isAlert = (e: EntityItem) => e.domain === "binary_sensor" && ALERT_CLASSES.has(e.deviceClass ?? "");
const byName = (a: { name: string; entityId: string }, b: { name: string; entityId: string }) =>
  a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId);

// "Kitchen ceiling" in Kitchen is "Ceiling"; "Kitchenette lamp" stays.
export function shortName(name: string, room: string): string {
  if (name.slice(0, room.length).toLowerCase() !== room.toLowerCase()) return name;
  const after = name.slice(room.length);
  const rest = after.replace(/^[\s_\-–—:]+/, "");
  return rest && rest !== after ? rest[0].toUpperCase() + rest.slice(1) : name;
}

function control(e: EntityItem, room?: string): PanelControl {
  return {
    entityId: e.entityId,
    name: room ? shortName(e.name, room) : e.name,
    domain: e.domain,
    deviceClass: e.deviceClass,
    ...(e.domain === "light" && (e.platform === "group" || e.members.length > 0) ? { group: true as const } : {}),
  };
}

// The lights a group stands for, through groups of groups.
function leaves(h: Hierarchy, id: string, seen = new Set<string>()): string[] {
  if (seen.has(id)) return [];
  seen.add(id);
  const members = h.entities[id]?.members ?? [];
  return members.length ? members.flatMap((m) => leaves(h, m, seen)) : [id];
}

export function buildPanel(
  h: Hierarchy,
  inventory: InventorySettings,
  naming: NamingSettings,
  parameters: ParameterSettings,
  favourites: readonly string[],
): Panel {
  const codes = areaCodes(h, naming);
  const exclusions = helperExclusions(h, naming);
  const suffix = helperSuffixes(naming);

  const modes = HOUSE_MODES.flatMap((mode) => {
    const picked = resolveIn(parameters, [{ level: "house" }], mode.parameter).value;
    const id = typeof picked === "string" && picked ? picked : mode.id;
    const e = h.entities[id];
    return e && !e.disabled && e.domain === "input_boolean" ? [{ key: mode.key, entityId: id }] : [];
  });

  // What Taxis made for itself or shows elsewhere: never a control of its own.
  const own = new Set<string>([HOUSE_PAUSE_ID, houseGroupId(naming), ...modes.map((m) => m.entityId), ...HOUSE_MODES.map((m) => m.id)]);
  for (const code of Object.values(floorCodes(h, naming))) own.add(canonicalId("light", code.code, suffix.lights));
  for (const space of resolveSpaces(h)) if (space.id) for (const id of Object.values(spaceIds(space.id))) if (typeof id === "string") own.add(id);
  for (const area of Object.values(h.areas)) {
    const code = codes[area.id]?.code;
    if (!code) continue;
    for (const id of Object.values(runtimeIds(code, h, area.id))) own.add(id);
    for (const id of exclusions(area.id)) own.add(id);
  }

  const floorOrder = new Map(h.floors.map((f, i) => [f.id, i]));
  const rooms = Object.values(h.areas)
    .map((area) => room(area))
    .filter((r): r is PanelRoom => r !== null)
    .sort(
      (a, b) => (floorOrder.get(a.floorId ?? "") ?? floorOrder.size) - (floorOrder.get(b.floorId ?? "") ?? floorOrder.size) || a.name.localeCompare(b.name),
    );

  function room(area: AreaNode): PanelRoom | null {
    const code = codes[area.id]?.code ?? "";
    const helpers = exclusions(area.id);
    const entities = area.entityIds.map((id) => h.entities[id]).filter((e) => shown(e) && e.areaId === area.id);
    const out: PanelRoom = {
      areaId: area.id,
      name: area.name,
      floorId: area.floorId && floorOrder.has(area.floorId) ? area.floorId : null,
      icon: area.icon,
      lights: [],
      lightGroup: null,
      climate: [],
      covers: [],
      media: [],
      switches: [],
      locks: [],
      vacuums: [],
      scenes: [],
      readings: { temperature: [], humidity: [], illuminance: [], openings: [], occupied: null, alerts: [] },
      automations: [],
      pause: null,
      override: null,
    };
    for (const e of entities) if (!own.has(e.entityId) && Object.hasOwn(SECTION, e.domain)) out[SECTION[e.domain]].push(control(e, area.name));

    const lamps = new Set(out.lights.filter((l) => !l.group).map((l) => l.entityId));
    out.lights = out.lights.filter((l) => !(l.group && h.entities[l.entityId].members.length && leaves(h, l.entityId).every((id) => lamps.has(id))));
    for (const s of ["lights", "climate", "covers", "media", "switches", "locks", "vacuums", "scenes"] as const) out[s].sort(byName);

    const canonical = (key: "lights" | "temperature" | "humidity" | "illuminance" | "presence") => {
      const domain = key === "lights" ? "light" : key === "presence" ? "binary_sensor" : "sensor";
      const id = canonicalId(domain, code, suffix[key]);
      return helpers.has(id) && !h.entities[id].disabled ? id : null;
    };
    out.lightGroup = canonical("lights");

    const rows = areaInventory(h, inventory, area.id, helpers);
    const counted = (capability: Capability) => rows[capability].filter((r) => r.counts && shown(h.entities[r.entityId])).map((r) => r.entityId);
    for (const key of ["temperature", "humidity", "illuminance"] as const) {
      const helper = canonical(key);
      out.readings[key] = helper ? [helper] : counted(key);
    }
    out.readings.openings = [...counted("door"), ...counted("window")];
    out.readings.alerts = [...counted("leak"), ...entities.filter(isAlert).map((e) => e.entityId)];

    const ids = runtimeIds(code, h, area.id);
    const usable = (id: string) => (code && h.entities[id] && !h.entities[id].disabled ? id : null);
    const presences = counted("presence");
    out.readings.occupied = usable(ids.occupied) ?? canonical("presence") ?? (presences.length === 1 ? presences[0] : null);
    out.pause = usable(ids.switch);
    out.override = usable(ids.override);

    // A Taxis automation is told by its id or its name: the hierarchy holds
    // neither the config id nor, for it, an area.
    const native = new Set(RECIPES.map((r) => `automation.${automationIdFor(r.key, code)}`));
    const aliases = new Set(RECIPES.map((r) => automationAlias(area.name, r.key)));
    for (const e of Object.values(h.entities)) {
      if (e.domain !== "automation" || !shown(e)) continue;
      const taxis = Boolean(code) && (native.has(e.entityId) || aliases.has(e.name));
      if (taxis || e.areaId === area.id) out.automations.push({ entityId: e.entityId, name: shortName(e.name, area.name), taxis });
    }
    out.automations.sort(byName);

    const { occupied, ...readings } = out.readings;
    const sections = [out.lights, out.climate, out.covers, out.media, out.switches, out.locks, out.vacuums, out.scenes, out.automations];
    const nothing = [...sections, ...Object.values(readings)].every((list) => !list.length);
    return nothing && !occupied && !out.lightGroup && !out.pause && !out.override ? null : out;
  }

  const floors: Panel["floors"] = h.floors.filter((f) => rooms.some((r) => r.floorId === f.id)).map((f) => ({ id: f.id, name: f.name }));
  if (rooms.some((r) => r.floorId === null)) floors.push({ id: null, name: floors.length ? "Other rooms" : "Rooms" });

  const all = Object.values(h.entities);
  const loose = all.filter((e) => e.areaId === null && shown(e));
  const ids = (list: EntityItem[]) => list.sort(byName).map((e) => e.entityId);
  return {
    house: {
      people: ids(all.filter((e) => e.domain === "person" && shown(e))),
      modes,
      alarms: ids(all.filter((e) => e.domain === "alarm_control_panel" && shown(e))),
      // Home Assistant files nearly every battery under diagnostics, so those count here.
      batteries: ids(all.filter((e) => e.deviceClass === "battery" && (e.domain === "sensor" || e.domain === "binary_sensor") && !e.hidden && !e.disabled)),
      alerts: ids(loose.filter((e) => isAlert(e) || (e.domain === "binary_sensor" && e.deviceClass === "moisture"))),
    },
    floors,
    rooms,
    favourites: favourites.flatMap((id) => {
      const e = Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
      return shown(e) ? [control(e)] : [];
    }),
    unplaced: loose
      .filter((e) => Object.hasOwn(SECTION, e.domain) && !own.has(e.entityId))
      .map((e) => control(e))
      .sort(byName),
  };
}

const NOT_A_STATE = new Set(["unavailable", "unknown"]);
const stateOf = (states: LiveStates, id: string | null) => (id && Object.hasOwn(states, id) && !NOT_A_STATE.has(states[id].s) ? states[id] : null);
const is = (states: LiveStates, id: string, value: string) => stateOf(states, id)?.s === value;
const number = (states: LiveStates, id: string): number | null => {
  const s = stateOf(states, id)?.s;
  return s === undefined || s.trim() === "" || !Number.isFinite(Number(s)) ? null : Number(s);
};
const average = (values: (number | null)[]): number | null => {
  const real = values.filter((v): v is number => v !== null);
  return real.length ? real.reduce((a, b) => a + b, 0) / real.length : null;
};
const opened = (states: LiveStates, room: PanelRoom) => [
  ...room.readings.openings.filter((id) => is(states, id, "on")),
  ...room.covers.filter((c) => OPENING_COVERS.has(c.deviceClass ?? "") && is(states, c.entityId, "open")).map((c) => c.entityId),
];

export type RoomSummary = {
  temperature: number | null;
  humidity: number | null;
  occupied: boolean | null;
  lightsOn: number;
  lightsTotal: number;
  // 1 to 100, over the lights that are on and say.
  brightness: number | null;
  open: string[];
  playing: string[];
  heating: boolean;
  alerts: string[];
  automation: "automatic" | "paused" | "by-hand" | "your-own" | "manual";
  overrideEndsAt: number | null;
};

export function roomSummary(room: PanelRoom, states: LiveStates): RoomSummary {
  const lamps = room.lights.filter((l) => !l.group);
  const on = lamps.filter((l) => is(states, l.entityId, "on"));
  const brightness = average(
    on.map((l) => {
      const b = states[l.entityId].a.brightness;
      return typeof b === "number" ? b : null;
    }),
  );
  const occupied = stateOf(states, room.readings.occupied)?.s;
  const override = room.override && is(states, room.override, "active") ? states[room.override] : null;
  const running = (taxis: boolean) => room.automations.some((a) => a.taxis === taxis && is(states, a.entityId, "on"));
  const ends = typeof override?.a.finishes_at === "string" ? Date.parse(override.a.finishes_at) : NaN;
  return {
    temperature: average(room.readings.temperature.map((id) => number(states, id))),
    humidity: average(room.readings.humidity.map((id) => number(states, id))),
    occupied: occupied === "on" ? true : occupied === "off" ? false : null,
    lightsOn: on.length,
    lightsTotal: lamps.length,
    brightness: brightness === null ? null : Math.max(1, Math.round((brightness / 255) * 100)),
    open: opened(states, room),
    playing: room.media.filter((m) => is(states, m.entityId, "playing")).map((m) => m.entityId),
    heating: room.climate.some((c) => stateOf(states, c.entityId)?.a.hvac_action === "heating"),
    alerts: room.readings.alerts.filter((id) => is(states, id, "on")),
    automation:
      room.pause && is(states, room.pause, "on") ? "paused" : override ? "by-hand" : running(true) ? "automatic" : running(false) ? "your-own" : "manual",
    overrideEndsAt: Number.isNaN(ends) ? null : ends,
  };
}

export type HouseSummary = { home: string[]; lightsOn: string[]; open: string[]; unlocked: string[]; alerts: string[]; lowBatteries: string[] };

export function houseSummary(panel: Panel, states: LiveStates): HouseSummary {
  const controls = [...panel.rooms.flatMap((r) => [...r.lights, ...r.covers, ...r.locks]), ...panel.unplaced];
  const where = (domain: string, value: (s: string) => boolean) => [
    ...new Set(controls.filter((c) => c.domain === domain && !c.group && value(stateOf(states, c.entityId)?.s ?? "")).map((c) => c.entityId)),
  ];
  const looseCovers = panel.unplaced
    .filter((c) => c.domain === "cover" && OPENING_COVERS.has(c.deviceClass ?? "") && is(states, c.entityId, "open"))
    .map((c) => c.entityId);
  return {
    home: panel.house.people.filter((id) => is(states, id, "home")),
    lightsOn: where("light", (s) => s === "on"),
    open: [...panel.rooms.flatMap((r) => opened(states, r)), ...looseCovers],
    unlocked: where("lock", (s) => s === "unlocked" || s === "open"),
    alerts: [...panel.rooms.flatMap((r) => r.readings.alerts), ...panel.house.alerts].filter((id) => is(states, id, "on")),
    lowBatteries: panel.house.batteries.filter((id) => {
      if (id.startsWith("binary_sensor.")) return is(states, id, "on");
      const level = number(states, id);
      return level !== null && level <= LOW_BATTERY;
    }),
  };
}
