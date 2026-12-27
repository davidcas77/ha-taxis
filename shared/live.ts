// Live states, as the server streams them to the control panel (GET /api/live).
// Pure functions. Only the attributes listed here ever leave the server: an
// entity's others (entity_picture, access_token…) are dropped.

export type LiveState = {
  s: string;
  a: Record<string, unknown>;
  // When the state last changed, in milliseconds.
  c: number;
};
export type LiveStates = Record<string, LiveState>;
export type LiveSnapshot = { states: LiveStates };
export type LiveDelta = { set: LiveStates; gone: string[] };
export type LiveStale = { error: string };

// Home Assistant's compressed state (subscribe_entities): times in epoch seconds.
export type CompressedState = { s?: string; a?: Record<string, unknown>; lc?: number; lu?: number };
export type CompressedChange = { "+"?: CompressedState; "-"?: { a?: string[] } };
export type EntitiesEvent = { a?: Record<string, CompressedState>; c?: Record<string, CompressedChange>; r?: string[] };

const COMMON = ["friendly_name", "unit_of_measurement", "device_class", "supported_features"];
const BY_DOMAIN: Record<string, readonly string[]> = {
  light: ["brightness", "color_temp_kelvin", "min_color_temp_kelvin", "max_color_temp_kelvin", "supported_color_modes", "color_mode", "rgb_color"],
  climate: [
    "current_temperature",
    "temperature",
    "target_temp_low",
    "target_temp_high",
    "min_temp",
    "max_temp",
    "target_temp_step",
    "hvac_modes",
    "hvac_action",
    "preset_mode",
  ],
  cover: ["current_position"],
  valve: ["current_position"],
  fan: ["percentage", "percentage_step"],
  media_player: ["volume_level", "is_volume_muted", "media_title", "media_artist", "source"],
  humidifier: ["humidity"],
  vacuum: ["battery_level"],
  automation: ["last_triggered"],
  timer: ["finishes_at", "duration", "remaining"],
};

export function trimAttributes(entityId: string, attributes: Record<string, unknown> = {}): Record<string, unknown> {
  const domain = entityId.split(".")[0];
  // Nothing of a person's: where they are is not the panel's business beyond the state.
  if (domain === "person") return {};
  const keys = [...COMMON, ...(Object.hasOwn(BY_DOMAIN, domain) ? BY_DOMAIN[domain] : [])];
  return Object.fromEntries(keys.filter((k) => Object.hasOwn(attributes, k)).map((k) => [k, attributes[k]]));
}

const millis = (seconds: number) => Math.round(seconds * 1000);

export function addedState(entityId: string, added: CompressedState): LiveState {
  return { s: String(added.s ?? "unknown"), a: trimAttributes(entityId, added.a), c: millis(added.lc ?? added.lu ?? 0) };
}

export function changedState(entityId: string, previous: LiveState, change: CompressedChange): LiveState {
  const plus = change["+"] ?? {};
  const a = { ...previous.a };
  for (const key of change["-"]?.a ?? []) delete a[key];
  Object.assign(a, trimAttributes(entityId, plus.a));
  // A change with only `lu` changed attributes, not the state.
  return { s: plus.s === undefined ? previous.s : String(plus.s), a, c: plus.lc === undefined ? previous.c : millis(plus.lc) };
}

// What the page does with a delta.
export function applyDelta(states: LiveStates, delta: LiveDelta): LiveStates {
  const out = { ...states, ...delta.set };
  for (const id of delta.gone) delete out[id];
  return out;
}

// Two deltas as one, the later having the last word.
export function mergeDelta(first: LiveDelta, next: LiveDelta): LiveDelta {
  const set = applyDelta(first.set, next);
  return { set, gone: [...new Set([...first.gone, ...next.gone])].filter((id) => !Object.hasOwn(set, id)) };
}
