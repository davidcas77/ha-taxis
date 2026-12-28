// "Automation from a description" (docs/design/automation-drafts.md): the closed
// structure a model's answer is parsed into, the checks on it, the Home Assistant
// config Taxis writes from it, and its words. Pure, and shared by the server and
// the page: nothing is read or written here.
//
// A draft runs inside Home Assistant with no one watching, so every list here is
// closed: what isn't named is refused.

import type { EntityItem } from "./types.ts";

export type DraftTrigger =
  | { type: "state"; entityId: string; to: string; forSeconds?: number }
  | { type: "numeric_state"; entityId: string; above?: number; below?: number; forSeconds?: number }
  | { type: "time"; at: string }
  | { type: "sun"; event: "sunrise" | "sunset"; offsetMinutes?: number };
export type DraftCondition =
  | { type: "state"; entityId: string; state: string }
  | { type: "numeric_state"; entityId: string; above?: number; below?: number }
  | { type: "time"; after?: string; before?: string; weekdays?: DraftWeekday[] }
  | { type: "dark" }
  | { type: "light" };
export type DraftAction = { type: "service"; service: string; entityId: string; data: Record<string, number | string> } | { type: "delay"; seconds: number };
export type AutomationDraft = {
  version: 1;
  alias: string;
  enabled: boolean;
  triggers: DraftTrigger[];
  conditions: DraftCondition[];
  actions: DraftAction[];
  // Hash of the stored config's canonical form; null for a new one.
  expected: string | null;
};

export const DRAFT_ID_RE = /^taxis_draft_[0-9a-f]{16}$/;
export const isDraftId = (id: unknown): id is string => typeof id === "string" && DRAFT_ID_RE.test(id);
export const DRAFT_MARKER = "Taxis automation draft v1\n";

export const DRAFT_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type DraftWeekday = (typeof DRAFT_WEEKDAYS)[number];

// What a trigger or condition may look at. No people, trackers, cameras, locks,
// alarms or automations.
export const DRAFT_INPUT_DOMAINS: readonly string[] = [
  "sensor",
  "binary_sensor",
  "input_boolean",
  "input_number",
  "input_select",
  "switch",
  "light",
  "fan",
  "climate",
  "cover",
  "schedule",
  "timer",
];

export type DraftDataRule = { required?: true } & ({ min: number; max: number; whole?: true } | { values: readonly string[] });

const percent: DraftDataRule = { min: 0, max: 100, whole: true, required: true };
const transition: DraftDataRule = { min: 0, max: 60 };

// Every action a draft may run, with the data each one takes. Data not named is refused.
export const DRAFT_SERVICES: Readonly<Record<string, Readonly<Record<string, DraftDataRule>>>> = {
  "light.turn_on": { brightness_pct: { min: 1, max: 100, whole: true }, color_temp_kelvin: { min: 1500, max: 9000, whole: true }, transition },
  "light.turn_off": { transition },
  "switch.turn_on": {},
  "switch.turn_off": {},
  "input_boolean.turn_on": {},
  "input_boolean.turn_off": {},
  "fan.turn_on": {},
  "fan.turn_off": {},
  "fan.set_percentage": { percentage: percent },
  "climate.turn_off": {},
  "climate.set_hvac_mode": { hvac_mode: { values: ["off", "heat", "cool", "heat_cool", "auto", "dry", "fan_only"], required: true } },
  // The thermostat's own limits are narrower, and are checked against the house.
  "climate.set_temperature": { temperature: { min: -50, max: 150, required: true } },
  "cover.open_cover": {},
  "cover.close_cover": {},
  "cover.stop_cover": {},
  "cover.set_cover_position": { position: percent },
};

// ---------------------------------------------------------------------------
// The shape: what can be checked without the house.
// ---------------------------------------------------------------------------

// Invisible and direction characters (Unicode Cf), which can make a text read as
// another. The two joiners emoji and some scripts need pass between visible text.
export const HIDDEN_CHARS = /[^\P{Cf}\u200C\u200D]|(?<![^\s\p{Cf}])[\u200C\u200D]|[\u200C\u200D](?![^\s\p{Cf}])/u;
const VISIBLE = /(?!\p{Default_Ignorable_Code_Point})[\p{L}\p{N}\p{P}\p{S}]/u;

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const has = (o: object, key: string) => Object.hasOwn(o, key);

const ENTITY = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const CONTROL_CHARS = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
const domainOf = (id: string) => id.split(".")[0];

const only = (o: Obj, required: readonly string[], optional: readonly string[] = []) =>
  required.every((k) => has(o, k)) && Object.keys(o).every((k) => required.includes(k) || optional.includes(k));
const list = (v: unknown, min: number, max: number): v is unknown[] => Array.isArray(v) && v.length >= min && v.length <= max;
const whole = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const clock = (v: unknown): boolean => typeof v === "string" && CLOCK.test(v);
const word = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim() !== "" && v.length <= max && !CONTROL_CHARS.test(v) && !HIDDEN_CHARS.test(v);

function inputError(entityId: unknown): string | null {
  if (typeof entityId !== "string" || entityId.length > 255 || !ENTITY.test(entityId)) return "That isn't an entity id.";
  return DRAFT_INPUT_DOMAINS.includes(domainOf(entityId)) ? null : `A draft can't look at ${entityId}.`;
}

function stateError(value: unknown): string | null {
  if (!word(value, 255)) return "A state has to be a short piece of text.";
  // Home Assistant reads it as "any state", unavailable included.
  if (value.trim() === "*") return "“*” can't be used as a state.";
  return ["unavailable", "unknown"].includes(value.trim().toLowerCase()) ? "“unavailable” and “unknown” can't be used as states." : null;
}

function rangeError(o: Obj): string | null {
  const { above, below } = o;
  if (!has(o, "above") && !has(o, "below")) return "A number check needs “above”, “below” or both.";
  if ((has(o, "above") && !number(above)) || (has(o, "below") && !number(below))) return "“above” and “below” have to be numbers.";
  return number(above) && number(below) && above >= below ? "“above” has to be lower than “below”." : null;
}

const forError = (o: Obj) => (!has(o, "forSeconds") || whole(o.forSeconds, 1, 86400) ? null : "“for” goes from 1 second to 24 hours, in whole seconds.");

function triggerError(t: unknown): string | null {
  const bad = "A trigger has a form Taxis doesn't use.";
  if (!isObject(t)) return bad;
  switch (t.type) {
    case "state":
      return only(t, ["type", "entityId", "to"], ["forSeconds"]) ? (inputError(t.entityId) ?? stateError(t.to) ?? forError(t)) : bad;
    case "numeric_state":
      return only(t, ["type", "entityId"], ["above", "below", "forSeconds"]) ? (inputError(t.entityId) ?? rangeError(t) ?? forError(t)) : bad;
    case "time":
      return only(t, ["type", "at"]) && clock(t.at) ? null : "A time trigger needs a time as HH:MM.";
    case "sun":
      if (!only(t, ["type", "event"], ["offsetMinutes"]) || (t.event !== "sunrise" && t.event !== "sunset")) return bad;
      return !has(t, "offsetMinutes") || whole(t.offsetMinutes, -180, 180) ? null : "A sun offset goes up to 180 minutes either way.";
    default:
      return bad;
  }
}

function conditionError(c: unknown): string | null {
  const bad = "A condition has a form Taxis doesn't use.";
  if (!isObject(c)) return bad;
  switch (c.type) {
    case "state":
      return only(c, ["type", "entityId", "state"]) ? (inputError(c.entityId) ?? stateError(c.state)) : bad;
    case "numeric_state":
      return only(c, ["type", "entityId"], ["above", "below"]) ? (inputError(c.entityId) ?? rangeError(c)) : bad;
    case "time": {
      if (!only(c, ["type"], ["after", "before", "weekdays"]) || Object.keys(c).length === 1) return bad;
      if ((has(c, "after") && !clock(c.after)) || (has(c, "before") && !clock(c.before))) return "A time has to be written as HH:MM.";
      if (has(c, "after") && c.after === c.before) return "“after” and “before” can't be the same time.";
      const days = c.weekdays;
      if (!has(c, "weekdays")) return null;
      return list(days, 1, 7) && new Set(days).size === days.length && [...days].every((d) => (DRAFT_WEEKDAYS as readonly unknown[]).includes(d))
        ? null
        : "Weekdays are mon to sun, each once.";
    }
    case "dark":
    case "light":
      return only(c, ["type"]) ? null : bad;
    default:
      return bad;
  }
}

function actionError(a: unknown): string | null {
  const bad = "An action has a form Taxis doesn't use.";
  if (!isObject(a)) return bad;
  if (a.type === "delay") return only(a, ["type", "seconds"]) && whole(a.seconds, 1, 3600) ? null : "A wait goes from 1 to 3600 whole seconds.";
  if (a.type !== "service" || !only(a, ["type", "service", "entityId", "data"])) return bad;
  const { service, entityId, data } = a;
  if (typeof service !== "string" || !has(DRAFT_SERVICES, service)) return `A draft can't run ${String(service).slice(0, 80)}.`;
  if (typeof entityId !== "string" || entityId.length > 255 || !ENTITY.test(entityId)) return "That isn't an entity id.";
  if (domainOf(entityId) !== domainOf(service)) return `${service} can't act on ${entityId}.`;
  if (!isObject(data)) return bad;
  const rules = DRAFT_SERVICES[service];
  for (const [key, value] of Object.entries(data)) {
    if (!has(rules, key)) return `${service} doesn't take “${key.slice(0, 40)}” in a draft.`;
    const rule = rules[key];
    const fits =
      "values" in rule
        ? (rule.values as readonly unknown[]).includes(value)
        : number(value) && (!rule.whole || Number.isInteger(value)) && value >= rule.min && value <= rule.max;
    if (!fits) return `${service} can't use that “${key}” for ${entityId}.`;
  }
  const missing = Object.keys(rules).find((key) => rules[key].required && !has(data, key));
  return missing ? `${service} needs “${missing}” for ${entityId}.` : null;
}

// Why this is no draft, or null. For untrusted input: the whole structure is checked.
export function draftShapeError(value: unknown): string | null {
  if (!isObject(value) || !only(value, ["version", "alias", "enabled", "triggers", "conditions", "actions", "expected"]) || value.version !== 1)
    return "This isn't an automation draft.";
  const { alias, enabled, triggers, conditions, actions, expected } = value;
  if (!word(alias, 80) || !VISIBLE.test(alias)) return "The name has to be 1 to 80 characters of plain text.";
  if (typeof enabled !== "boolean") return "This isn't an automation draft.";
  if (expected !== null && !(typeof expected === "string" && /^[a-f0-9]{64}$/.test(expected))) return "This isn't an automation draft.";
  if (expected === null && enabled) return "A new draft has to arrive switched off.";
  if (!list(triggers, 1, 5)) return "A draft needs 1 to 5 triggers.";
  if (!list(conditions, 0, 5)) return "A draft takes at most 5 conditions.";
  if (!list(actions, 1, 10)) return "A draft needs 1 to 10 actions.";
  // Spread, so that a hole in a list is checked too.
  for (const error of [...[...triggers].map(triggerError), ...[...conditions].map(conditionError), ...[...actions].map(actionError)]) if (error) return error;
  if ((actions[actions.length - 1] as Obj).type === "delay") return "The last action can't be a wait.";
  // Home Assistant would render any of these as a template. JSON itself never writes them outside a string.
  return /\{[{%#]/.test(JSON.stringify(value)) ? "Templates aren't allowed anywhere in a draft." : null;
}

// ---------------------------------------------------------------------------
// The house: what needs Home Assistant's own data.
// ---------------------------------------------------------------------------

export type DraftEntity = Pick<EntityItem, "name" | "deviceClass" | "members" | "maintenance" | "disabled" | "hidden" | "hvacModes"> & {
  // A cover's chosen and original class, from its registry entry: the list of
  // entities carries neither. Read only for covers a draft opens; missing refuses.
  coverClasses?: { chosen: string | null; original: string | null };
  // A thermostat's supported_features, min_temp and max_temp, from its state.
  supportedFeatures?: number;
  minTemp?: number;
  maxTemp?: number;
};
export type DraftHouse = {
  entities: Readonly<Record<string, DraftEntity>>;
  // Every service Home Assistant has, as "domain.name".
  services: readonly string[];
  // Taxis's own helpers and pause switches.
  taxisIds: ReadonlySet<string>;
};

export const OPENABLE_COVERS: ReadonlySet<string> = new Set(["awning", "blind", "curtain", "shade", "shutter"]);
// climate's TARGET_TEMPERATURE: without it a thermostat only takes a range.
const TARGET_TEMPERATURE = 1;

// The entity ids a draft looks at to start, looks at to decide, and acts on.
export function draftEntities(draft: AutomationDraft): { triggers: string[]; conditions: string[]; targets: string[] } {
  const ids = (items: readonly object[]) => [...new Set(items.flatMap((x) => ("entityId" in x ? [x.entityId as string] : [])))];
  return { triggers: ids(draft.triggers), conditions: ids(draft.conditions), targets: ids(draft.actions) };
}

// An id and everything its group reaches.
export function withMembers(id: string, members: (id: string) => readonly string[], out = new Set<string>()): Set<string> {
  if (!out.has(id)) {
    out.add(id);
    for (const member of members(id)) withMembers(member, members, out);
  }
  return out;
}

// The class the user set on a cover its integration gives none: it alone then
// says the cover may be opened, so the words say so.
export const chosenCoverClass = (entity: Pick<DraftEntity, "coverClasses"> | undefined): string | null =>
  entity?.coverClasses && !entity.coverClasses.original ? entity.coverClasses.chosen : null;

// Turning off what triggered on "on", or on what triggered on "off", doesn't
// start the draft again.
const TOGGLED: ReadonlySet<string> = new Set(["light", "switch", "fan", "input_boolean"]);

// Whether this action would start its own draft again, judged against each trigger.
export function restartsItself(draft: AutomationDraft, action: Extract<DraftAction, { type: "service" }>, members: (id: string) => readonly string[]): boolean {
  const { entityId: id, service } = action;
  const reached = withMembers(id, members);
  return draft.triggers.some((t) => {
    if (!("entityId" in t) || ![...withMembers(t.entityId, members)].some((x) => reached.has(x))) return false;
    const opposite = t.type === "state" && ((t.to === "on" && service.endsWith(".turn_off")) || (t.to === "off" && service.endsWith(".turn_on")));
    return !(opposite && t.entityId === id && TOGGLED.has(domainOf(id)) && members(id).length === 0);
  });
}

// Why this house can't take the draft, or null. For a draft that passed
// draftShapeError; neither check stands in for the other. Loops are draftLoop's.
export function draftContextError(draft: AutomationDraft, house: DraftHouse): string | null {
  const find = (id: string) => (has(house.entities, id) ? house.entities[id] : undefined);
  const members = (id: string) => find(id)?.members ?? [];
  const named = (id: string) => `${find(id)?.name ?? id} (${id})`;
  const used = draftEntities(draft);
  for (const id of [...used.triggers, ...used.conditions, ...used.targets]) {
    const entity = find(id);
    if (!entity) return `${id} isn't in Home Assistant.`;
    if (entity.disabled || entity.hidden || entity.maintenance) return `${named(id)} is disabled, hidden or for maintenance.`;
  }
  for (const action of draft.actions) {
    if (action.type !== "service") continue;
    const { service, entityId: id, data } = action;
    const entity = find(id)!;
    const reached = [...withMembers(id, members)];
    if (reached.some((x) => house.taxisIds.has(x))) return `${named(id)} is one of Taxis's own helpers, or holds one.`;
    if (restartsItself(draft, action, members)) return `${named(id)} would start this same automation again.`;
    if (!house.services.includes(service)) return `Home Assistant has no ${service} for ${named(id)}.`;
    if (service === "cover.open_cover" || service === "cover.set_cover_position") {
      if (entity.members.length > 0) return `${named(id)} is a group of covers, which a draft can't open.`;
      // One of the registry's two has to say it: the state alone isn't enough.
      const known = entity.coverClasses;
      const registry = [known?.chosen, known?.original].filter((c): c is string => Boolean(c));
      if (registry.length === 0 || ![entity.deviceClass, ...registry].every((c) => !c || OPENABLE_COVERS.has(c)))
        return `A draft can only open an awning, blind, curtain, shade or shutter, and ${named(id)} isn't known to be one.`;
    }
    if (service === "climate.set_hvac_mode" && !entity.hvacModes.includes(data.hvac_mode as string))
      return `${named(id)} doesn't offer the mode “${data.hvac_mode}”.`;
    if (service === "climate.set_temperature") {
      if (!((entity.supportedFeatures ?? 0) & TARGET_TEMPERATURE)) return `${named(id)} doesn't take a single temperature.`;
      const value = data.temperature as number;
      const { minTemp, maxTemp } = entity;
      if (!number(minTemp) || !number(maxTemp) || value < minTemp || value > maxTemp) return `${value}° is outside what ${named(id)} allows.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// The config Taxis writes, and reading it back.
// ---------------------------------------------------------------------------

const two = (n: number) => String(n).padStart(2, "0");
const clockText = (at: string) => `${at}:00`;
const offsetText = (minutes: number) => `${minutes < 0 ? "-" : ""}${two(Math.floor(Math.abs(minutes) / 60))}:${two(Math.abs(minutes) % 60)}:00`;
const range = (x: { above?: number; below?: number }) => ({
  ...(x.above === undefined ? {} : { above: x.above }),
  ...(x.below === undefined ? {} : { below: x.below }),
});
const lasting = (seconds: number | undefined) => (seconds === undefined ? {} : { for: { seconds } });

function triggerConfig(t: DraftTrigger): Obj {
  switch (t.type) {
    case "state":
      return { platform: "state", entity_id: t.entityId, to: t.to, not_from: ["unavailable", "unknown"], ...lasting(t.forSeconds) };
    case "numeric_state":
      return { platform: "numeric_state", entity_id: t.entityId, ...range(t), ...lasting(t.forSeconds) };
    case "time":
      return { platform: "time", at: clockText(t.at) };
    case "sun":
      return { platform: "sun", event: t.event, ...(t.offsetMinutes ? { offset: offsetText(t.offsetMinutes) } : {}) };
  }
}

function conditionConfig(c: DraftCondition): Obj {
  switch (c.type) {
    case "state":
      return { condition: "state", entity_id: c.entityId, state: c.state };
    case "numeric_state":
      return { condition: "numeric_state", entity_id: c.entityId, ...range(c) };
    case "time":
      return {
        condition: "time",
        ...(c.after === undefined ? {} : { after: clockText(c.after) }),
        ...(c.before === undefined ? {} : { before: clockText(c.before) }),
        ...(c.weekdays === undefined ? {} : { weekday: c.weekdays }),
      };
    // One sun condition "after sunset and before sunrise" never holds.
    case "dark":
    case "light":
      return { condition: "state", entity_id: "sun.sun", state: c.type === "dark" ? "below_horizon" : "above_horizon" };
  }
}

export function draftConfig(id: string, draft: AutomationDraft): Record<string, unknown> {
  return {
    id,
    alias: draft.alias,
    description: DRAFT_MARKER + JSON.stringify({ ...draft, expected: null }),
    initial_state: draft.enabled,
    mode: "single",
    trigger: draft.triggers.map(triggerConfig),
    condition: draft.conditions.map(conditionConfig),
    action: draft.actions.map((a) =>
      a.type === "delay" ? { delay: { seconds: a.seconds } } : { service: a.service, target: { entity_id: a.entityId }, data: a.data },
    ),
  };
}

const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : isObject(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, sorted(v[k])]),
        )
      : v;

// One spelling of a key. Left alone when both are there, so nothing is merged away.
function respell(v: unknown, from: string, to: string): unknown {
  if (!isObject(v) || !has(v, from) || has(v, to)) return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k === from ? to : k, x]));
}

// What is compared and hashed: keys in order, and Home Assistant's old and new
// spellings brought to one. By level: "action" is a list at the top, and the
// name of a service inside a step.
export function canonicalConfig(config: unknown): unknown {
  let out = respell(respell(respell(config, "trigger", "triggers"), "condition", "conditions"), "action", "actions");
  if (isObject(out)) {
    const each = (v: unknown, from: string, to: string) => (Array.isArray(v) ? v.map((x) => respell(x, from, to)) : v);
    out = {
      ...out,
      ...(has(out as Obj, "triggers") ? { triggers: each((out as Obj).triggers, "trigger", "platform") } : {}),
      ...(has(out as Obj, "actions") ? { actions: each((out as Obj).actions, "action", "service") } : {}),
    };
  }
  return sorted(out);
}

export type InstalledDraft = { kind: "untouched"; draft: AutomationDraft } | { kind: "edited" };

// What a stored config is. Null when the id isn't a draft's.
export function installedDraft(id: string, config: unknown): InstalledDraft | null {
  if (!isDraftId(id)) return null;
  const edited: InstalledDraft = { kind: "edited" };
  if (!isObject(config) || typeof config.description !== "string" || !config.description.startsWith(DRAFT_MARKER)) return edited;
  let stored: unknown;
  try {
    stored = JSON.parse(config.description.slice(DRAFT_MARKER.length));
  } catch {
    return edited;
  }
  if (!isObject(stored) || stored.expected !== null || typeof stored.enabled !== "boolean") return edited;
  // A draft that was switched on is stored with `expected: null`, which a new one
  // may not be. Everything else is checked as for a new one.
  if (draftShapeError({ ...stored, enabled: false })) return edited;
  const draft = stored as AutomationDraft;
  return JSON.stringify(canonicalConfig(draftConfig(id, draft))) === JSON.stringify(canonicalConfig(config)) ? { kind: "untouched", draft } : edited;
}

// ---------------------------------------------------------------------------
// The words. Written from the checked structure: never from the model's name for it.
// ---------------------------------------------------------------------------

export type DraftWords = { when: string[]; onlyIf: string[]; then: string[] };

const DAY_NAMES: Record<DraftWeekday, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

function duration(seconds: number): string {
  const parts: [number, string][] = [
    [Math.floor(seconds / 3600), "hour"],
    [Math.floor((seconds % 3600) / 60), "minute"],
    [seconds % 60, "second"],
  ];
  return parts
    .filter(([n]) => n > 0)
    .map(([n, unit]) => `${n} ${unit}${n === 1 ? "" : "s"}`)
    .join(" ");
}

const rangeWords = (x: { above?: number; below?: number }) =>
  [x.above === undefined ? "" : `above ${x.above}`, x.below === undefined ? "" : `below ${x.below}`].filter(Boolean).join(" and ");

// `setAs` gives the class of a cover only the user's choice says may be opened
// (chosenCoverClass).
export function draftWords(draft: AutomationDraft, nameOf: (entityId: string) => string, setAs?: (entityId: string) => string | null): DraftWords {
  const who = (id: string) => `${nameOf(id)} (${id})`;
  const held = (seconds: number | undefined) => (seconds === undefined ? "" : ` and stays so for ${duration(seconds)}`);

  const when = draft.triggers.map((t) => {
    if (t.type === "state") return `${who(t.entityId)} changes to “${t.to}”${held(t.forSeconds)}`;
    if (t.type === "numeric_state") return `${who(t.entityId)} goes ${rangeWords(t)}${held(t.forSeconds)}`;
    if (t.type === "time") return `the time is ${t.at}`;
    const offset = t.offsetMinutes ?? 0;
    return offset === 0 ? `at ${t.event}` : `${duration(Math.abs(offset) * 60)} ${offset < 0 ? "before" : "after"} ${t.event}`;
  });

  const onlyIf = draft.conditions.map((c) => {
    if (c.type === "state") return `${who(c.entityId)} is “${c.state}”`;
    if (c.type === "numeric_state") return `${who(c.entityId)} is ${rangeWords(c)}`;
    if (c.type === "dark") return "it is dark (the sun is below the horizon)";
    if (c.type === "light") return "it is light (the sun is above the horizon)";
    const times = [c.after === undefined ? "" : `after ${c.after}`, c.before === undefined ? "" : `before ${c.before}`].filter(Boolean).join(" and ");
    const days = c.weekdays?.map((d) => DAY_NAMES[d]).join(", ");
    return [times && `the time is ${times}`, days && `the day is ${days}`].filter(Boolean).join(", and ");
  });

  const then = draft.actions.map((a) => {
    if (a.type === "delay") return `wait ${duration(a.seconds)}`;
    const target = who(a.entityId);
    const set = a.service === "cover.open_cover" || a.service === "cover.set_cover_position" ? setAs?.(a.entityId) : null;
    const chosen = set ? `, which you set as ${/^[aeiou]/.test(set) ? "an" : "a"} ${set}` : "";
    const { data } = a;
    const over = data.transition === undefined ? "" : `, over ${data.transition} seconds`;
    const frost = ". Nothing then protects the room from frost.";
    switch (a.service) {
      case "light.turn_on": {
        const brightness = data.brightness_pct === undefined ? "" : `, at ${data.brightness_pct}% brightness`;
        const kelvin = data.color_temp_kelvin === undefined ? "" : `, at ${data.color_temp_kelvin} K`;
        return `turn on ${target}${brightness}${kelvin}${over}`;
      }
      case "fan.set_percentage":
        return `set the speed of ${target} to ${data.percentage}%`;
      case "climate.turn_off":
        return `turn off ${target}${frost}`;
      case "climate.set_hvac_mode":
        return `set ${target} to the mode “${data.hvac_mode}”${data.hvac_mode === "off" ? frost : ""}`;
      case "climate.set_temperature":
        return `set ${target} to ${data.temperature}°`;
      case "cover.open_cover":
        return `open ${target}${chosen}`;
      case "cover.close_cover":
        return `close ${target}`;
      case "cover.stop_cover":
        return `stop ${target}`;
      case "cover.set_cover_position":
        return `move ${target}${chosen}${chosen && ","} to ${data.position}% open`;
      default:
        return `${a.service.endsWith(".turn_on") ? "turn on" : "turn off"} ${target}${over}`;
    }
  });

  return { when, onlyIf, then };
}
