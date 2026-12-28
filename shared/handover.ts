// "Go live" (docs/design/go-live.md): handing a room over from the automations its
// owner already has to the one Taxis made, and back. Types, and the rows the page
// shows, worked out from what Home Assistant holds. Pure: nothing is read or written.

import type { AutomationLinks } from "./automation-draft-loop.ts";
import { isDraftId } from "./automation-drafts.ts";
import { blueprintByPath, inputEntityIds, isHouseRecipe, RECIPE_KEYS, type RecipeKey } from "./blueprints.ts";
import { entityIdsIn, serviceCalls } from "./health-scan.ts";
import { context, isTaxisItem, names, reached, type Ctx } from "./health/context.ts";
import { actionSteps, triggerKinds } from "./health/room-light-behavior.ts";
import type { HealthInput, HealthItem } from "./health/types.ts";
import { automationIdFor, pendingAutomation } from "./recipes.ts";

export type HandoverRef = { entityId: string; name: string };
export type HandoverMatch = "same-job" | "button" | "unsure";
export type HandoverOther = {
  id: string | null;
  entityId: string;
  name: string;
  state: "on" | "off" | "unavailable";
  editable: boolean;
  match: HandoverMatch;
  // Outputs in common.
  shares: HandoverRef[];
  // What its triggers and conditions look at that the Taxis automation does not.
  alsoUses: HandoverRef[];
  // What it controls that the Taxis automation does not.
  alsoControls: HandoverRef[];
};
export type HandoverRow = {
  automationId: string;
  entityId: string;
  name: string;
  areaId: string | null;
  areaName: string | null;
  recipe: RecipeKey | null;
  status: "live" | "ready" | "blocked" | "interrupted";
  lastRun: string | null;
  outputs: HandoverRef[];
  others: HandoverOther[];
  blockers: string[];
  warnings: string[];
  handedOver: { at: string; stoodDown: { id: string; name: string }[] } | null;
  token: string;
};
export type HandoverResponse = { ok: true; rows: HandoverRow[]; fetchedAt: string } | { ok: false; error: string };
export type HandoverStep = { id: string; name: string; to: "on" | "off"; ok: boolean; message: string };
// `done`: it did what was asked, but something in `error` needs checking.
export type HandoverActionResponse =
  { ok: true; steps: HandoverStep[]; row: HandoverRow | null } | { ok: false; error: string; steps?: HandoverStep[]; done?: true };

// What Taxis keeps of one hand-over. An entry's id is the automation's config id,
// or its entity id when it has none (handoverKey).
export type HandoverEntry = { id: string; name: string };
export type HandoverRecord = { automationId: string; name: string; state: "switching" | "live"; at: string; stoodDown: HandoverEntry[] };

// What names one of the user's automations in `standDown`, records and steps.
export const handoverKey = (o: Pick<HandoverOther, "id" | "entityId">): string => o.id ?? o.entityId;

// The blueprint inputs that name what the automation controls, not what it reads.
export const HANDOVER_OUTPUTS: Record<RecipeKey, readonly string[]> = {
  occupancy: ["hold_timer"],
  motion_lights: ["light_target", "entry_lights", "main_lights", "accent_lights", "night_lights"],
  media_off: ["speaker_entities", "tv_entities"],
  area_climate: ["climate_entities"],
  bathroom_fan: ["fan_entities"],
  exterior_lights: ["light_target"],
  left_open: [],
  appliance_done: [],
  announce: [],
  leak_alert: ["valve_entity"],
  covers_sun: ["cover_entities"],
  battery_low: [],
  unavailable_watch: [],
  house_presence: ["away_entity"],
  goodbye: ["light_target", "media_entities", "away_entity"],
};

const LIGHT_RECIPES: ReadonlySet<RecipeKey> = new Set(["motion_lights", "exterior_lights", "goodbye"]);
// Calls that name entities without controlling them.
const NOT_CONTROL = /^(logbook|notify|persistent_notification|system_log|recorder)\.|^homeassistant\.update_entity$|\.reload$/;
// What a press arrives as, beyond what triggerKinds knows: bridge and hub events, and
// the entities that report presses.
const PRESS_EVENT = /^(zha_event|deconz_event|hue_event|shelly\.click|xiaomi_aqara\.click|lutron_caseta_button_event|zwave_js_value_notification)$/;
const PRESS_ENTITY = /^(event\.|sensor\.[a-z0-9_]+_action$)/;
// The trigger platforms that say an automation does a job by itself.
const JOB_PLATFORMS: ReadonlySet<unknown> = new Set(["state", "numeric_state", "time", "sun", "template"]);

export type HandoverInput = Omit<HealthInput, "options"> & {
  records: readonly HandoverRecord[];
  // Entity id -> the automations, scripts and scenes Home Assistant says use it
  // (search/related), for what Taxis can't read. Ask searchTargets() which to look up.
  related: Readonly<Record<string, readonly string[]>>;
  // The ones of those that Home Assistant gave no answer for.
  unanswered?: readonly string[];
};

type Obj = Record<string, unknown>;
const isObject = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const strings = (v: unknown): string[] => list(v).filter((x): x is string => typeof x === "string" && x !== "");

// An id and everything its group reaches.
function expand(c: Ctx, ids: Iterable<string>, out = new Set<string>()): Set<string> {
  for (const id of ids) {
    if (out.has(id)) continue;
    out.add(id);
    expand(c, c.h.entities[id]?.members ?? [], out);
  }
  return out;
}

const refs = (c: Ctx, ids: Iterable<string>): HandoverRef[] =>
  [...new Set(ids)]
    .map((entityId) => ({ entityId, name: c.h.entities[entityId]?.name ?? entityId }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId));

// Automations made from a description: never a row, never one of the others.
const draftItems = (c: Ctx): HealthItem[] => c.items.filter((i) => i.kind === "automation" && isDraftId(i.id));

// The Taxis automations of the recipes, also one whose config can't be read.
function taxisItems(c: Ctx): HealthItem[] {
  return c.items.filter(
    (i) =>
      i.kind === "automation" && i.id.startsWith("taxis_") && !i.id.startsWith("taxis_buttons_") && !isDraftId(i.id) && (i.config === null || isTaxisItem(i)),
  );
}

function blueprintUse(item: HealthItem): { path: string; input: Obj } {
  const ub = isObject(item.config) && isObject(item.config.use_blueprint) ? item.config.use_blueprint : {};
  return { path: typeof ub.path === "string" ? ub.path : "", input: isObject(ub.input) ? ub.input : {} };
}

function recipeOf(item: HealthItem): RecipeKey | null {
  return blueprintByPath(blueprintUse(item).path)?.recipe ?? RECIPE_KEYS.find((k) => item.id.startsWith(`taxis_${k}_`)) ?? null;
}

function outputsOf(item: HealthItem): string[] {
  const recipe = recipeOf(item);
  const { input } = blueprintUse(item);
  return recipe ? HANDOVER_OUTPUTS[recipe].flatMap((key) => strings(input[key])) : [];
}

const stateOfAutomation = (c: Ctx, entityId: string): HandoverOther["state"] => {
  const state = c.states[entityId]?.state;
  return state === "on" || state === "off" ? state : "unavailable";
};

// The automations Taxis didn't make, readable or not.
function foreignItems(c: Ctx): HealthItem[] {
  const listed = new Set(c.items.filter((i) => i.kind === "automation").map((i) => i.entityId));
  const unlisted: HealthItem[] = Object.keys(c.states)
    .filter((id) => id.startsWith("automation.") && !listed.has(id))
    .map((entityId) => ({ kind: "automation", id: "", entityId, name: c.h.entities[entityId]?.name ?? entityId, config: null, yaml: true }));
  return [...c.items.filter((i) => i.kind === "automation" && !i.id.startsWith("taxis_")), ...unlisted];
}

const SHOWN_DOMAINS: ReadonlySet<string> = new Set(["light", "cover", "climate", "fan", "switch", "media_player"]);

// Someone else's blueprint given something pressed (an entity, or a device that
// has one) and no motion sensor: a button or remote starts it.
function pressedBlueprint(c: Ctx, f: Foreign): boolean {
  if (f.motion || !isObject(f.item.config) || !isObject(f.item.config.use_blueprint)) return false;
  const named = (v: unknown): string[] =>
    typeof v === "string" ? (c.h.devices[v]?.entityIds ?? []) : Array.isArray(v) || isObject(v) ? Object.values(v).flatMap(named) : [];
  const { input } = f.item.config.use_blueprint;
  return [...f.uses, ...named(input)].some((id) => PRESS_ENTITY.test(id));
}

// What each automation Taxis didn't make controls. One
// whose config or targets can't be read is absent, and so is one seen to be
// started only by a button or remote, which puts no room in charge. What can't
// be told apart still counts.
export function automationControls(input: Omit<HandoverInput, "related" | "unanswered" | "records">): Record<string, string[]> {
  return automationJobs(input).controls;
}

// The same, and for each of them the entities its triggers look at: every config
// is described once. `pressed` is what those left out only because a button or
// remote starts them control. `unread` names those whose targets Taxis can't read.
export function automationJobs(input: Omit<HandoverInput, "related" | "unanswered" | "records">): {
  controls: Record<string, string[]>;
  starts: Record<string, string[]>;
  pressed: Record<string, string[]>;
  unread: string[];
} {
  const c = context(input);
  const out: Record<string, string[]> = {};
  const starts: Record<string, string[]> = {};
  const pressed: Record<string, string[]> = {};
  const unread: string[] = [];
  for (const f of foreignItems(c).map((item) => describe(c, item))) {
    if (!f.item.entityId) continue;
    const ids = [...f.controls].filter((id) => SHOWN_DOMAINS.has(id.split(".")[0]) && c.exists(id));
    if (!ids.length) {
      // Someone else's blueprint that names nothing Taxis can follow is unread too.
      const blueprint = isObject(f.item.config) && isObject(f.item.config.use_blueprint);
      if (blueprint || f.unreadable || f.dynamic || f.hidden || f.blind.size > 0) unread.push(f.item.entityId);
      continue;
    }
    if (pressOnly(f) || pressedBlueprint(c, f)) {
      pressed[f.item.entityId] = ids;
      continue;
    }
    out[f.item.entityId] = ids;
    starts[f.item.entityId] = triggersOf(c, f.item);
  }
  return { controls: out, starts, pressed, unread };
}

// For the loop check of a draft: what every automation controls and what starts
// it. A recipe controls its blueprint's outputs, and its other entity inputs
// start it. Only triggers count for the others, never conditions.
export function automationLinks(input: Omit<HandoverInput, "related" | "unanswered" | "records">): AutomationLinks[] {
  const c = context(input);
  const listed = c.items.filter((i) => i.kind === "automation");
  const own = new Set(listed.map((i) => i.entityId));
  const unlisted: HealthItem[] = Object.keys(c.states)
    .filter((id) => id.startsWith("automation.") && !own.has(id))
    .map((entityId) => ({ kind: "automation", id: "", entityId, name: c.h.entities[entityId]?.name ?? entityId, config: null, yaml: true }));
  return [...listed, ...unlisted].map((item): AutomationLinks => {
    const entityId = item.entityId ?? "";
    const base = { id: item.id, entityId, name: item.name, on: stateOfAutomation(c, entityId) === "on" };
    const triggers = triggersOf(c, item);
    if (isTaxisItem(item)) return { ...base, controls: [...expand(c, outputsOf(item))], triggers, unreadable: recipeOf(item) === null };
    const f = describe(c, item);
    const blueprint = isObject(item.config) && isObject(item.config.use_blueprint);
    const controls = blueprint ? [] : [...f.controls];
    return { ...base, controls, runs: blueprint ? [] : [...f.runs], triggers, unreadable: f.unreadable || f.hidden || f.blind.size > 0 };
  });
}

// The entities that start an automation. A recipe is started by its entity
// inputs that are not its outputs; for the others only triggers count.
function triggersOf(c: Ctx, item: HealthItem): string[] {
  if (isTaxisItem(item)) {
    const recipe = recipeOf(item);
    const outputs = recipe ? HANDOVER_OUTPUTS[recipe] : [];
    const others = Object.entries(blueprintUse(item).input).filter(([key]) => !outputs.includes(key));
    return [...entityIdsIn(Object.fromEntries(others), c.domains)];
  }
  const config = isObject(item.config) ? item.config : {};
  // Someone else's blueprint is not in the graph at all.
  if (isObject(config.use_blueprint)) return [];
  const triggers = new Set<string>();
  for (const t of list(live(config.triggers ?? config.trigger))) {
    if (!isObject(t)) continue;
    for (const id of entityIdsIn(t, c.domains)) triggers.add(id);
    for (const id of targetsIn(c, t.target)) triggers.add(id);
    // A device trigger may write its entity as a registry id: then the device's.
    if (typeof t.device_id === "string" && typeof t.domain === "string" && !strings(t.entity_id).some((id) => c.h.entities[id]))
      for (const id of c.h.devices[t.device_id]?.entityIds ?? []) if (id.startsWith(`${t.domain}.`)) triggers.add(id);
  }
  return [...triggers];
}

// What search/related has to be asked about: nothing when Taxis can see every target.
export function searchTargets(input: Omit<HandoverInput, "related" | "unanswered" | "records">): string[] {
  const c = context(input);
  if (![...foreignItems(c), ...draftItems(c)].some((i) => unseenInto(describe(c, i)))) return [];
  return [...expand(c, taxisItems(c).flatMap(outputsOf))];
}

// Parts of a config without the steps, triggers and conditions that are disabled.
const live = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.filter((x) => !(isObject(x) && x.enabled === false)).map(live)
    : isObject(v)
      ? v.enabled === false
        ? null
        : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, live(x)]))
      : v;

// `blind`: scripts and scenes it runs that can't be read. `hidden`: a target that is only a template.
// `all`: it controls a whole domain. `runs`: the automations whose actions it runs
// (automation.trigger, which runs a switched-off one too).
type Behaviour = { controls: Set<string>; runs: Set<string>; looksAt: unknown[]; dynamic: boolean; blind: Set<string>; hidden: boolean; all: boolean };

const targetFields = (v: unknown) => {
  const from = isObject(v) ? v : {};
  return { entity_id: from.entity_id, area_id: from.area_id, floor_id: from.floor_id, label_id: from.label_id, device_id: from.device_id };
};

// What an automation's actions control (scripts and scenes followed), and what
// the conditions inside them look at.
function walk(c: Ctx, value: unknown, out: Behaviour, seen: Set<string>): void {
  const follow = (id: string) => {
    const item = c.byEntity.get(id);
    if (!item || !isObject(item.config)) return void out.blind.add(id);
    if (seen.has(id) || seen.size > 20) return;
    seen.add(id);
    if (item.kind === "script") walk(c, item.config.sequence, out, seen);
    if (item.kind === "scene" && isObject(item.config.entities)) for (const e of Object.keys(item.config.entities)) out.controls.add(e);
    seen.delete(id);
  };
  for (const step of actionSteps(value)) {
    out.looksAt.push(step.if, step.condition ? step : undefined, step.wait_for_trigger);
    if (isObject(step.repeat)) out.looksAt.push(step.repeat.while, step.repeat.until);
    for (const branch of list(step.choose)) if (isObject(branch) && branch.enabled !== false) out.looksAt.push(branch.conditions);
    if (typeof step.scene === "string") follow(step.scene);

    const action = step.action ?? step.service ?? step.perform_action ?? step.service_template;
    const flat = { action, ...targetFields(step), target: targetFields(step.target), data: targetFields(step.data) };
    const written = [flat.entity_id, flat.target.entity_id, flat.data.entity_id];
    // `entity_id: all` is no template: it is every entity of the domain.
    const all = written.flatMap(list).includes("all");
    const [call] = serviceCalls(flat);
    const templated = () => {
      out.dynamic = true;
      const ids = entityIdsIn(written, c.domains);
      if (ids.size === 0) out.hidden = true;
      for (const id of ids) out.controls.add(id);
      // An action named by a template may be automation.trigger.
      if (!call || call.service === "automation.trigger") for (const id of ids) out.runs.add(id);
    };
    if (!call) {
      if (typeof action === "string" && /\{[{%]/.test(action)) {
        templated();
      } else if (typeof step.device_id === "string" && typeof step.domain === "string" && typeof step.type === "string") {
        // A device action. Its entity may be written as a registry id: then the device's.
        const domain = step.domain;
        const named = strings(step.entity_id).filter((id) => c.h.entities[id]);
        for (const id of named.length ? named : (c.h.devices[step.device_id]?.entityIds ?? []).filter((id) => id.startsWith(`${domain}.`)))
          out.controls.add(id);
      }
      continue;
    }
    if (NOT_CONTROL.test(call.service)) continue;
    if (call.dynamic && !all) templated();
    const domain = call.service.split(".")[0];
    if (domain === "scene") {
      for (const id of reached(c, call, "scene")) follow(id);
      if (isObject(step.data) && isObject(step.data.entities)) for (const id of Object.keys(step.data.entities)) out.controls.add(id);
    } else if (domain === "script") {
      for (const id of /^script\.(turn_on|turn_off|toggle)$/.test(call.service) ? reached(c, call, "script") : [call.service]) follow(id);
    } else {
      const domains = domain === "homeassistant" ? c.domains : new Set([domain]);
      for (const d of domains) for (const id of reached(c, call, d)) out.controls.add(id);
      for (const id of call.entityIds) out.controls.add(id);
      out.all ||= all;
      if (all) for (const e of Object.values(c.h.entities)) if (domains.has(e.domain)) out.controls.add(e.entityId);
      if (call.service === "automation.trigger")
        for (const id of [...reached(c, call, "automation"), ...(all ? Object.keys(c.states).filter((x) => x.startsWith("automation.")) : [])])
          out.runs.add(id);
    }
  }
}

type Kind = "button" | "motion" | "timer" | "job" | "unknown";

// A state change here is usually a person pressing something, so it says nothing
// about the job: a wall switch that toggles a fan must not be ticked to go off.
function pressable(c: Ctx, id: string): boolean {
  const domain = id.split(".")[0];
  if (domain === "binary_sensor") return !c.h.entities[id]?.deviceClass;
  if (domain === "sensor") return /_(click|button)$/.test(id);
  return ["input_boolean", "input_button", "button", "switch"].includes(domain);
}

// What one trigger says: a press, motion, a timer, another job, or nothing Taxis knows.
function kindsOf(c: Ctx, t: unknown, controls: ReadonlySet<string>): Kind[] {
  if (!isObject(t)) return ["unknown"];
  const platform = t.trigger ?? t.platform;
  const sources = strings(platform === "event.received" ? (isObject(t.target) ? t.target.entity_id : undefined) : t.entity_id).flatMap((id) =>
    id.split(",").map((x) => x.trim()),
  );
  // A periodic check, or "on for this long" on what it controls, is a timer too.
  if (platform === "time_pattern" || (t.for !== undefined && sources.some((id) => controls.has(id)))) return ["timer"];
  if (platform === "mqtt" && typeof t.topic === "string" && t.topic.endsWith("/action")) return ["button"];
  if (platform === "event" && strings(t.event_type).some((type) => PRESS_EVENT.test(type))) return ["button"];
  if (platform === "device" && t.type === "action") return ["button"];
  if (platform === "event.received" && sources.length && sources.every((id) => PRESS_ENTITY.test(id))) return ["button"];
  const read = (value: Obj): Kind[] =>
    triggerKinds(c, value).map((k) => {
      if (k === "button" || k === "motion" || k === "timer") return k;
      return JOB_PLATFORMS.has(platform) && !(platform === "state" && strings(value.entity_id).some((id) => pressable(c, id))) ? "job" : "unknown";
    });
  return platform === "state" && sources.length
    ? sources.flatMap((id) => (PRESS_ENTITY.test(id) ? ["button" as const] : read({ ...t, entity_id: id })))
    : read(t);
}

// One of the user's automations: what it controls, looks at and is started by.
type Foreign = {
  item: HealthItem;
  controls: Set<string>;
  runs: Set<string>;
  uses: string[];
  kinds: Kind[];
  unreadable: boolean;
  dynamic: boolean;
  blind: Set<string>;
  hidden: boolean;
  all: boolean;
  // Someone else's blueprint that is given a motion or presence sensor.
  motion: boolean;
};

// Something it controls can't be seen from here.
const unseenInto = (f: Foreign) => f.item.config === null || f.hidden || f.blind.size > 0;

// What a selector's plain value names, when it is exactly the id of an area, device, floor or label.
function namedBy(c: Ctx, id: string): Obj | null {
  const target = {
    area_id: Object.hasOwn(c.h.areas, id) ? id : undefined,
    device_id: Object.hasOwn(c.h.devices, id) ? id : undefined,
    floor_id: c.h.floors.some((f) => f.id === id) ? id : undefined,
    label_id: Object.hasOwn(c.h.labels, id) ? id : undefined,
  };
  return Object.values(target).some(Boolean) ? target : null;
}

// Every target written anywhere in a blueprint's inputs (an area, a device, a label...), as entities.
function targetsIn(c: Ctx, value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) targetsIn(c, v, out);
  else {
    const target = isObject(value) ? targetFields(value) : typeof value === "string" ? namedBy(c, value) : null;
    if (target) {
      const [call] = serviceCalls({ action: "homeassistant.turn_on", target });
      for (const domain of c.domains) for (const id of reached(c, call, domain)) out.add(id);
    }
    if (isObject(value)) for (const v of Object.values(value)) targetsIn(c, v, out);
  }
  return out;
}

function describe(c: Ctx, item: HealthItem): Foreign {
  const none: Foreign = {
    item,
    controls: new Set(),
    runs: new Set(),
    uses: [],
    kinds: [],
    unreadable: true,
    dynamic: false,
    blind: new Set(),
    hidden: false,
    all: false,
    motion: false,
  };
  if (!isObject(item.config)) return none;
  const config = item.config;
  if (isObject(config.use_blueprint)) {
    // Taxis can't see what someone else's blueprint does with its inputs.
    const ids = entityIdsIn(config.use_blueprint.input, c.domains);
    const motion = [...ids].some((id) => id.startsWith("binary_sensor.") && ["motion", "presence"].includes(c.h.entities[id]?.role ?? ""));
    return { ...none, controls: expand(c, [...ids, ...targetsIn(c, config.use_blueprint.input)]), uses: [...ids], motion };
  }
  const out: Behaviour = { controls: new Set(), runs: new Set(), looksAt: [], dynamic: false, blind: new Set(), hidden: false, all: false };
  walk(c, config.actions ?? config.action, out, new Set());
  const controls = expand(c, out.controls);
  const triggers = list(config.triggers ?? config.trigger).filter((t) => !(isObject(t) && t.enabled === false));
  const kinds = triggers.flatMap((t) => kindsOf(c, t, controls));
  const uses = entityIdsIn(live([triggers, config.conditions ?? config.condition, out.looksAt]), c.domains);
  const { runs, dynamic, blind, hidden, all } = out;
  return { ...none, runs, controls, uses: [...uses].filter(c.exists), kinds, unreadable: false, dynamic, blind, hidden, all };
}

const pressOnly = (f: Foreign) => f.kinds.length > 0 && f.kinds.every((k) => k === "button");

function matchOf(f: Foreign, recipe: RecipeKey): HandoverMatch {
  const light = LIGHT_RECIPES.has(recipe);
  if (f.unreadable) return f.motion && light ? "same-job" : "unsure";
  if (pressOnly(f)) return "button";
  // Switching off one that controls a whole domain would stop it for every other room.
  if (f.dynamic || f.all) return "unsure";
  return f.kinds.some((k) => k === "motion" || k === "timer" || (k === "job" && !light)) ? "same-job" : "unsure";
}

// JSON with the keys in order, so that the same content always gives the same token.
const stable = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(stable).join(",")}]`
    : isObject(v)
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
          .join(",")}}`
      : (JSON.stringify(v) ?? "null");

// Not a secret, only "has anything changed": two 32-bit FNV-1a runs.
function hash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x050c5d1f;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x01000193);
  }
  return [a, b].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

const handedOver = (r: HandoverRecord | undefined): HandoverRow["handedOver"] =>
  r ? { at: r.at, stoodDown: r.stoodDown.map(({ id, name }) => ({ id, name })) } : null;

export function handoverRows(input: HandoverInput): HandoverRow[] {
  const c = context(input);
  const foreign = foreignItems(c).map((item) => describe(c, item));
  const drafts = draftItems(c).map((item) => describe(c, item));
  const rows = taxisItems(c).map((item): HandoverRow => {
    const entityId = item.entityId ?? "";
    const recipe = recipeOf(item);
    const area = recipe && !isHouseRecipe(recipe) ? Object.values(c.h.areas).find((a) => automationIdFor(recipe, c.codes[a.id].code) === item.id) : undefined;
    const record = input.records.find((r) => r.automationId === item.id);
    const state = stateOfAutomation(c, entityId);
    const { path, input: inputs } = blueprintUse(item);
    const used = path ? inputEntityIds(path, inputs).filter(Boolean) : [];
    const own = expand(c, used);
    const outputs = outputsOf(item);
    const controlled = expand(c, outputs);

    const others: HandoverOther[] = [];
    for (const f of foreign) {
      if (!recipe || outputs.length === 0) break;
      const other = f.item.entityId ?? "";
      const seen = [...f.controls].filter((id) => controlled.has(id));
      let shared = seen;
      // For what Taxis can't read, Home Assistant only says what uses the outputs.
      if (f.unreadable || unseenInto(f))
        shared = [...new Set([...seen, ...[...controlled].filter((id) => [other, ...f.blind].some((user) => input.related[id]?.includes(user)))])];
      // A script or scene in this room that can't be read may well drive them.
      const inRoom = area !== undefined && [...f.blind].some((id) => c.h.entities[id]?.areaId === area.id);
      if (shared.length === 0 && !inRoom) continue;
      // Name the group, not also its members.
      const outer = shared.filter((id) => !shared.some((g) => g !== id && expand(c, [g]).has(id) && !expand(c, [id]).has(g)));
      // A group partly outside is named by what is outside it.
      const outside = [...f.controls].filter((id) => !controlled.has(id) && !(c.h.entities[id]?.members.length ?? 0));
      others.push({
        id: f.item.id || null,
        entityId: other,
        name: f.item.name,
        state: stateOfAutomation(c, other),
        editable: Boolean(f.item.id) && f.item.config !== null,
        match: seen.length > 0 || f.unreadable ? matchOf(f, recipe) : pressOnly(f) ? "button" : "unsure",
        shares: refs(c, outer),
        alsoUses: refs(
          c,
          f.uses.filter((id) => !own.has(id)),
        ),
        alsoControls: f.unreadable ? [] : refs(c, outside),
      });
    }
    others.sort((a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId));

    const configOf = (id: string) => foreign.find((f) => f.item.entityId === id)?.item.config ?? null;

    const blockers: string[] = [];
    if (item.config === null) blockers.push("Taxis can't read the settings of this automation from Home Assistant.");
    if (state === "unavailable") blockers.push("Home Assistant can't load this automation (it shows as unavailable).");
    for (const id of new Set(used)) if (!c.exists(id)) blockers.push(`“${id}” is used by this automation and isn't in Home Assistant.`);

    const warnings: string[] = [];
    const nameOf = (id: string) => c.h.entities[id]?.name ?? id;
    for (const id of new Set(used)) {
      const value = c.stateOf(id);
      if (value === "unavailable" || value === "unknown") warnings.push(`“${nameOf(id)}” is ${value} right now.`);
    }
    if (typeof inputs.pause_switch === "string" && c.stateOf(inputs.pause_switch) === "on")
      warnings.push(`The pause switch “${nameOf(inputs.pause_switch)}” is on, so this automation would do nothing.`);
    // initial_state decides the state at every restart, whatever Taxis switched.
    const initialOf = (config: unknown) => (isObject(config) ? config.initial_state : undefined);
    if (initialOf(item.config) === false)
      warnings.push(`“${item.name}” has initial_state: false in its settings, so a Home Assistant restart will switch it off again.`);
    for (const o of others) {
      const stoodDown = record?.stoodDown.some((e) => e.id === handoverKey(o));
      if (o.match !== "button" && (o.state === "on" || stoodDown) && initialOf(configOf(o.entityId)) === true)
        warnings.push(`“${o.name}” has initial_state: true in its settings, so a Home Assistant restart will switch it on again.`);
    }
    // Switched on by hand, with the user's own still on: the two work against each other.
    const doubled = !record && state === "on" ? others.filter((o) => o.match === "same-job" && o.state === "on").map((o) => `“${o.name}”`) : [];
    if (doubled.length > 0) {
      const what = recipe && LIGHT_RECIPES.has(recipe) ? "these lights" : "the same devices";
      warnings.push(
        doubled.length === 1
          ? `${doubled[0]} also controls ${what} right now; both are on.`
          : `${doubled.join(", ")} also control ${what} right now; they and this automation are all on.`,
      );
    }
    for (const f of drafts) {
      const id = f.item.entityId ?? "";
      const shares = [...controlled].some((x) => f.controls.has(x) || (unseenInto(f) && input.related[x]?.includes(id)));
      if (!shares || stateOfAutomation(c, id) !== "on") continue;
      const what = recipe && LIGHT_RECIPES.has(recipe) ? "these lights" : "the same devices";
      warnings.push(`“${f.item.name}”, made from a description, also controls ${what} and is switched on. You can switch it off under Automations, Describe.`);
    }
    const unseen =
      area && outputs.length > 0
        ? foreign
            .filter((f) => {
              const id = f.item.entityId ?? "";
              // Unreadable covers someone else's blueprint: what it does with its inputs is not visible.
              return (
                (f.unreadable || unseenInto(f)) &&
                c.h.entities[id]?.areaId === area.id &&
                stateOfAutomation(c, id) === "on" &&
                !others.some((o) => o.entityId === id)
              );
            })
            .map((f) => `“${f.item.name}”`)
            .sort()
        : [];
    if (unseen.length > 0)
      warnings.push(`Taxis can't see what ${names(unseen, 3)} ${unseen.length === 1 ? "controls. Check it" : "control. Check them"} yourself.`);
    if (input.unanswered?.some((id) => controlled.has(id)))
      warnings.push("Home Assistant didn't answer when Taxis asked what else uses these. Refresh to ask again.");
    if (pendingAutomation(input.changes, item.id)) warnings.push("A change to this automation is waiting in Changes.");
    if (record?.state === "live" && state !== "on")
      warnings.push("This automation is not running, and the ones it replaced are still off. Hand back to switch them on again.");

    return {
      automationId: item.id,
      entityId,
      name: item.name,
      areaId: area?.id ?? null,
      areaName: area?.name ?? null,
      recipe,
      status: record?.state === "switching" ? "interrupted" : record || state === "on" ? "live" : blockers.length ? "blocked" : "ready",
      lastRun: c.states[entityId]?.lastTriggered ?? null,
      outputs: refs(c, outputs),
      others,
      blockers,
      warnings,
      handedOver: handedOver(record),
      token: hash(
        stable([
          item.id,
          item.config,
          state,
          outputs,
          blockers,
          record ?? null,
          // Also what the review showed, which a script, scene or group can change.
          others.map((o) => [o.entityId, o.id, o.state, o.match, o.shares, o.alsoUses, o.alsoControls, configOf(o.entityId)]),
        ]),
      ),
    };
  });

  // A record whose automation is gone still has to offer the way back.
  for (const r of input.records) {
    if (rows.some((row) => row.automationId === r.automationId)) continue;
    rows.push({
      automationId: r.automationId,
      entityId: "",
      name: r.name,
      areaId: null,
      areaName: null,
      recipe: RECIPE_KEYS.find((k) => r.automationId.startsWith(`taxis_${k}_`)) ?? null,
      status: "interrupted",
      lastRun: null,
      outputs: [],
      others: [],
      blockers: ["This automation is no longer in Home Assistant."],
      warnings: [],
      handedOver: handedOver(r),
      token: hash(stable(r)),
    });
  }
  return rows.sort((a, b) => (a.areaName ?? "").localeCompare(b.areaName ?? "") || a.name.localeCompare(b.name));
}
