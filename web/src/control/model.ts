import { isDraftId } from "../../../shared/automation-drafts.ts";
import { needsConfirm, type ControlIntent } from "../../../shared/control.ts";
import type { InventorySettings } from "../../../shared/inventory.ts";
import type { LiveState } from "../../../shared/live.ts";
import type { Panel, PanelControl, PanelRoom } from "../../../shared/panel.ts";
import type { Expect } from "./store.ts";

// What the panel says and which lights it switches. Pure.

export type Lookup = (entityId: string) => LiveState | undefined;

export const unavailable = (state: LiveState | undefined) => !state || state.s === "unavailable";
const text = (value: unknown) => (typeof value === "string" ? value : "");
export const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

/** What a press should lead to, or null when there is no state to wait for. */
export function expectationFor(intent: ControlIntent, value: number | string | undefined, domain: string, state: LiveState | undefined): Expect | null {
  const v = Number(value);
  switch (intent) {
    case "on":
      return { s: "on", ...(domain === "media_player" ? { also: ["idle", "playing", "paused"] } : {}) };
    case "off":
      return { s: "off", ...(domain === "media_player" ? { also: ["standby"] } : {}) };
    case "brightness":
      return { s: "on", a: { brightness: Math.round(v * 2.55) }, near: { brightness: 4 } };
    case "kelvin":
      return { s: "on", a: { color_temp_kelvin: v }, near: { color_temp_kelvin: 100 } };
    case "percentage":
      return { s: v === 0 ? "off" : "on", a: { percentage: v }, near: { percentage: num(state?.a.percentage_step) ?? 2 } };
    case "open":
      return { s: "open", also: ["opening"] };
    case "close":
      return { s: "closed", also: ["closing"] };
    case "position":
      return { s: v === 0 ? "closed" : "open", moving: ["opening", "closing"], a: { current_position: v }, near: { current_position: 2 } };
    case "temperature":
      return { a: { temperature: v }, near: { temperature: 0.05 } };
    case "mode":
      return { s: String(value) };
    case "play_pause":
      return state?.s === "playing" ? { s: "paused", also: ["idle"] } : { s: "playing" };
    case "volume":
      return { a: { volume_level: v / 100 }, near: { volume_level: 0.02 } };
    case "lock":
      return { s: "locked", also: ["locking"] };
    case "unlock":
      return { s: "unlocked", also: ["unlocking", "open", "opening"] };
    case "start":
      return { s: "cleaning" };
    case "pause":
      return { s: "paused", also: ["idle"] };
    case "dock":
      return { s: "returning", also: ["docked"] };
    default:
      return null;
  }
}

const VERBS: Partial<Record<ControlIntent, string>> = { unlock: "Unlock", open: "Open", position: "Open" };

export type Guarded = { entityId: string; domain: string; deviceClass: string | null };

/** Whether to ask first, and what to ask: what will open or unlock, by name and room. */
export function question(intent: ControlIntent, value: number | string | undefined, entities: Guarded[], name: (id: string) => string, room?: string) {
  const confirm = entities.some((e) => needsConfirm(intent, e, value));
  const what = entities.map((e) => name(e.entityId)).join(", ");
  return { confirm, question: `${VERBS[intent] ?? "Go ahead with"} ${what}${room ? ` in ${room}` : ""}?` };
}

const isOn = (lookup: Lookup, id: string) => lookup(id)?.s === "on";

/** The lights a room's switch and slider work on (buildPanel says which). */
export const roomLights = (room: PanelRoom): string[] => room.targets;

function mainLights(ids: string[], inventory: InventorySettings): string[] {
  const main = ids.filter((id) => (inventory.entities[id]?.light ?? "main") === "main");
  return main.length ? main : ids;
}

/** What the room switch switches. Off: every light. On: the main ones. */
export function switchTargets(room: PanelRoom, inventory: InventorySettings, on: boolean): string[] {
  const all = roomLights(room);
  return on ? mainLights(all, inventory) : all;
}

export const dimmable = (state: LiveState | undefined) => {
  const modes = state?.a.supported_color_modes;
  return Array.isArray(modes) && modes.some((m) => m !== "onoff" && m !== "unknown");
};

/** What the room slider sets: the lights that are on, or, when none is, the main ones. */
export function sliderTargets(room: PanelRoom, inventory: InventorySettings, lookup: Lookup): string[] {
  const all = roomLights(room);
  const on = all.filter((id) => isOn(lookup, id) && dimmable(lookup(id)));
  return on.length ? on : mainLights(all, inventory).filter((id) => dimmable(lookup(id)));
}

export function roomLight(room: PanelRoom, lookup: Lookup) {
  const all = roomLights(room);
  const on = all.filter((id) => isOn(lookup, id));
  const levels = on.map((id) => num(lookup(id)?.a.brightness)).filter((b): b is number => b !== null);
  return {
    ids: all,
    on: on.length,
    usable: all.some((id) => !unavailable(lookup(id))),
    dimmable: all.some((id) => dimmable(lookup(id))),
    // 1 to 100 over the lights that are on and say, or null.
    brightness: levels.length ? Math.max(1, Math.round(levels.reduce((a, b) => a + b, 0) / levels.length / 2.55)) : null,
  };
}

/** How strong the lamp tint is, in percent: none when off. */
export const lampStrength = (on: number, brightness: number | null) => (on ? Math.round(10 + 0.3 * (brightness ?? 100)) : 0);

export const temperatureText = (value: number) => `${Math.round(value * 10) / 10}°`;

const MODES: Record<string, string> = {
  off: "Off",
  heat: "Heat",
  cool: "Cool",
  heat_cool: "Heat or cool",
  auto: "Automatic",
  dry: "Dry",
  fan_only: "Fan only",
};
export const words = (value: string) => {
  const spaced = value.replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
};
export const modeText = (mode: string) => MODES[mode] ?? words(mode);

const OPENING = { on: "Open", off: "Closed" };
const ALERT = { on: "Detected", off: "Clear" };
const BINARY: Record<string, { on: string; off: string }> = {
  door: OPENING,
  window: OPENING,
  garage_door: OPENING,
  opening: OPENING,
  moisture: ALERT,
  smoke: ALERT,
  gas: ALERT,
  carbon_monoxide: ALERT,
  motion: ALERT,
  safety: { on: "Unsafe", off: "Safe" },
  occupancy: { on: "Occupied", off: "Empty" },
  presence: { on: "Occupied", off: "Empty" },
  battery: { on: "Low", off: "Fine" },
};

/** A state as a person would say it. */
export function stateText(domain: string, deviceClass: string | null, state: LiveState | undefined): string {
  if (unavailable(state)) return "Unavailable";
  const s = state!.s;
  if (s === "unknown") return "Unknown";
  if (domain === "binary_sensor") return (BINARY[deviceClass ?? ""] ?? { on: "On", off: "Off" })[s === "on" ? "on" : "off"];
  if (domain === "sensor") return `${s}${text(state!.a.unit_of_measurement) && ` ${text(state!.a.unit_of_measurement)}`}`;
  return words(s);
}

const ALERTS: Record<string, string> = { moisture: "Water leak", smoke: "Smoke", gas: "Gas", carbon_monoxide: "Carbon monoxide", safety: "Safety problem" };
export const alertText = (deviceClass: string | null) => ALERTS[deviceClass ?? ""] ?? "Alert";

const COVER_CLASSES: Record<string, string> = { window: "Window", door: "Door", garage_door: "Garage", garage: "Garage", gate: "Gate" };

/** "Window open", "Door open", or "2 open". */
export function openText(ids: string[], classOf: (id: string) => string | null): string | null {
  if (!ids.length) return null;
  return ids.length === 1 ? `${COVER_CLASSES[classOf(ids[0]) ?? ""] ?? "Something"} open` : `${ids.length} open`;
}

export function ago(from: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - from) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export const lastRan = (state: LiveState | undefined, now: number) => {
  const at = Date.parse(text(state?.a.last_triggered));
  return Number.isNaN(at) ? "Has not run yet" : `Last ran ${ago(at, now)}`;
};

export const timeLeft = (ends: number | null, now: number) => (ends === null ? "" : `, ${Math.max(1, Math.ceil((ends - now) / 60_000))} min left`);

/** "Kitchen lights", but not "Kitchen Kitchen lamp". */
export const withRoom = (room: string, name: string) => (name.toLowerCase().startsWith(room.toLowerCase()) ? name : `${room} ${name}`);

export const controlIds = (list: PanelControl[]) => list.map((c) => c.entityId);

export type Placed = { control: PanelControl; room?: PanelRoom };

/** Every control of the panel, once, with its room. */
export function allControls(panel: Panel): Map<string, Placed> {
  const out = new Map<string, Placed>();
  for (const room of panel.rooms) {
    const { lights, climate, covers, media, switches, locks, vacuums, scenes } = room;
    const automations = room.automations.map((a) => ({ entityId: a.entityId, name: a.name, domain: "automation", deviceClass: null }));
    for (const control of [...lights, ...climate, ...covers, ...media, ...switches, ...locks, ...vacuums, ...scenes, ...automations])
      out.set(control.entityId, { control, room });
  }
  for (const control of panel.unplaced) out.set(control.entityId, { control });
  return out;
}

export const MAX_RESULTS = 20;

/** Rooms and controls whose name, room or entity id holds every word typed. */
export function searchPanel(panel: Panel, query: string, nameOf: (id: string) => string) {
  const wanted = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!wanted.length) return { rooms: [] as PanelRoom[], controls: [] as Placed[] };
  const has = (text: string) => {
    const lower = text.toLowerCase();
    return wanted.every((word) => lower.includes(word));
  };
  const rooms = panel.rooms.filter((r) => has(r.name)).slice(0, MAX_RESULTS);
  const controls = [...allControls(panel).values()]
    .filter(({ control, room }) => has(`${nameOf(control.entityId)} ${control.name} ${room?.name ?? ""} ${control.entityId}`))
    .slice(0, MAX_RESULTS - rooms.length);
  return { rooms, controls };
}

/** "Living room · On": the parts that are there, with a middle dot between. */
export const dotted = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");

/** An automation made from a description: the panel only switches it off. */
export const isDraftEntity = (h: { entities: Record<string, { automationId?: string | null }> }, id: string) => isDraftId(h.entities[id]?.automationId);
