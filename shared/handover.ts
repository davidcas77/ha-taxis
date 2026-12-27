// "Go live" (docs/design/go-live.md): handing a room over from the automations its
// owner already has to the one Taxis made, and back. Types, and the rows the page
// shows, worked out from what Home Assistant holds. Pure: nothing is read or written.

import { blueprintByPath, inputEntityIds, isHouseRecipe, RECIPE_KEYS, type RecipeKey } from "./blueprints.ts";
import { entityIdsIn, serviceCalls } from "./health-scan.ts";
import { context, isTaxisItem, reached, type Ctx } from "./health/context.ts";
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
export type HandoverActionResponse = { ok: true; steps: HandoverStep[]; row: HandoverRow | null } | { ok: false; error: string; steps?: HandoverStep[] };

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
const NOT_CONTROL = /^(logbook|notify|persistent_notification|system_log|recorder)\.|^homeassistant\.update_entity$/;

export type HandoverInput = Omit<HealthInput, "options"> & {
  records: readonly HandoverRecord[];
  // Entity id -> the automations Home Assistant says use it (search/related), for
  // the ones whose config can't be read. Ask searchTargets() which to look up.
  related: Readonly<Record<string, readonly string[]>>;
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

// The Taxis automations of the recipes, also one whose config can't be read.
function taxisItems(c: Ctx): HealthItem[] {
  return c.items.filter(
    (i) => i.kind === "automation" && i.id.startsWith("taxis_") && !i.id.startsWith("taxis_buttons_") && (i.config === null || isTaxisItem(i)),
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

// What search/related has to be asked about: nothing when every automation can be read.
export function searchTargets(input: Omit<HandoverInput, "related" | "records">): string[] {
  const c = context(input);
  if (!foreignItems(c).some((i) => i.config === null)) return [];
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

type Behaviour = { controls: Set<string>; looksAt: unknown[]; dynamic: boolean };

const targetFields = (v: unknown) => {
  const from = isObject(v) ? v : {};
  return { entity_id: from.entity_id, area_id: from.area_id, floor_id: from.floor_id, label_id: from.label_id, device_id: from.device_id };
};

// What an automation's actions control (scripts and scenes followed), and what
// the conditions inside them look at.
function walk(c: Ctx, value: unknown, out: Behaviour, seen: Set<string>): void {
  const follow = (id: string) => {
    const item = c.byEntity.get(id);
    if (!item || !isObject(item.config) || seen.has(id) || seen.size > 20) return;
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
    const [call] = serviceCalls(flat);
    if (!call) {
      if (typeof action === "string" && /\{[{%]/.test(action)) {
        out.dynamic = true;
        for (const id of entityIdsIn(written, c.domains)) out.controls.add(id);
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
    if (call.dynamic) {
      out.dynamic = true;
      for (const id of entityIdsIn(written, c.domains)) out.controls.add(id);
    }
    const domain = call.service.split(".")[0];
    if (domain === "scene") {
      for (const id of reached(c, call, "scene")) follow(id);
      if (isObject(step.data) && isObject(step.data.entities)) for (const id of Object.keys(step.data.entities)) out.controls.add(id);
    } else if (domain === "script") {
      for (const id of /^script\.(turn_on|turn_off|toggle)$/.test(call.service) ? reached(c, call, "script") : [call.service]) follow(id);
    } else {
      for (const d of domain === "homeassistant" ? c.domains : [domain]) for (const id of reached(c, call, d)) out.controls.add(id);
      for (const id of call.entityIds) out.controls.add(id);
    }
  }
}

// One of the user's automations: what it controls, looks at and is started by.
type Foreign = { item: HealthItem; controls: Set<string>; uses: string[]; kinds: string[]; unreadable: boolean; dynamic: boolean };

function describe(c: Ctx, item: HealthItem): Foreign {
  const none: Foreign = { item, controls: new Set(), uses: [], kinds: [], unreadable: true, dynamic: false };
  if (!isObject(item.config)) return none;
  const config = item.config;
  if (isObject(config.use_blueprint)) {
    // Taxis can't see what someone else's blueprint does with its inputs.
    const ids = entityIdsIn(config.use_blueprint.input, c.domains);
    return { ...none, controls: expand(c, ids), uses: [...ids] };
  }
  const out: Behaviour = { controls: new Set(), looksAt: [], dynamic: false };
  walk(c, config.actions ?? config.action, out, new Set());
  const controls = expand(c, out.controls);
  const triggers = list(config.triggers ?? config.trigger).filter((t) => !(isObject(t) && t.enabled === false));
  const kinds = triggers.flatMap((t) => {
    // A periodic check, or "on for this long" on what it controls, is a timer too.
    const platform = isObject(t) ? (t.trigger ?? t.platform) : undefined;
    const held = isObject(t) && t.for !== undefined && strings(t.entity_id).some((id) => controls.has(id));
    return platform === "time_pattern" || held ? ["timer"] : triggerKinds(c, t);
  });
  const uses = entityIdsIn(live([triggers, config.conditions ?? config.condition, out.looksAt]), c.domains);
  return { item, controls, uses: [...uses].filter(c.exists), kinds, unreadable: false, dynamic: out.dynamic };
}

function matchOf(f: Foreign, recipe: RecipeKey): HandoverMatch {
  if (f.unreadable) return "unsure";
  if (f.kinds.length > 0 && f.kinds.every((k) => k === "button")) return "button";
  if (f.dynamic) return "unsure";
  if (!LIGHT_RECIPES.has(recipe)) return "same-job";
  return f.kinds.includes("motion") || f.kinds.includes("timer") ? "same-job" : "unsure";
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
      let shared = [...f.controls].filter((id) => controlled.has(id));
      // For one Taxis can't read, Home Assistant only says that it uses them.
      if (f.unreadable) shared = [...new Set([...shared, ...[...controlled].filter((id) => input.related[id]?.includes(other))])];
      if (shared.length === 0) continue;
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
        match: matchOf(f, recipe),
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
        stable([item.id, item.config, state, outputs, blockers, record ?? null, others.map((o) => [o.entityId, o.id, o.state, o.match, configOf(o.entityId)])]),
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
