// What a room can do with what is in it: what it has, what it can have now,
// what to check and what to add. Pure: it reads, it never changes anything.
// "Set up" (planSetup) is the same changes the step by step setup queues one
// press at a time, in one list.
import type { AutomationConfiguration } from "./automation-explanation.ts";
import { areaHasRoomType } from "./area-room-types.ts";
import { planMerge } from "./changes.ts";
import type { AreaReadiness } from "./guide.ts";
import { auditGoalList, equipmentIsReporting, ROOM_AUTOMATIONS, type RoomAutomationKey } from "./guide-automations.ts";
import { QUIET_DOMAINS } from "./health/unavailable.ts";
import { canonicalId, helperChangeInputs, helperExclusions, helperSuffixes } from "./helpers.ts";
import {
  areaChoice,
  areaInventory,
  defaultCapability,
  setRecipeWanted,
  tvOccupancyNotApplicable,
  type Capability,
  type InventorySettings,
} from "./inventory.ts";
import { ENTRY_FAILURES } from "./integration-failures.ts";
import { areaCodes, type NamingSettings } from "./naming.ts";
import { roleLights, type ParameterSettings } from "./parameters.ts";
import { automationEntity, automationIdFor, pendingAutomation, planRecipes, recipeChangeInputs, type RecipeInstalled } from "./recipes.ts";
import { queuedAssignments, suggestedAssignments, type Assignment } from "./room-assignments.ts";
import type { AreaRecipeKey } from "./blueprints.ts";
import type { Change, ChangeInput, Hierarchy } from "./types.ts";

export type PossibilityKey = RoomAutomationKey | "leak_alert" | "covers_sun";
export type RowIcon = "light" | "presence" | "climate" | "media" | "fan" | "outdoor" | "opening" | "appliance" | "leak" | "cover" | "sensor";
export type RowTarget =
  | { type: "setup"; key: PossibilityKey }
  | { type: "detail"; key: RoomAutomationKey; step: "equipment" | "parameters" | "review" }
  | { type: "equipment" }
  | { type: "recipes" }
  | { type: "changes" }
  | { type: "automation"; entityId: string };
export type PossibilityRow = {
  id: string;
  icon: RowIcon;
  title: string;
  detail: string;
  note?: string;
  action: { label: string; target: RowTarget };
  // A quieter second button: set it up although an own automation looks to do it.
  second?: { label: string; target: RowTarget };
};
export type RoomPossibilities = {
  areaId: string;
  equipment: string;
  have: PossibilityRow[];
  now: PossibilityRow[];
  check: PossibilityRow[];
  more: PossibilityRow[];
  // Possibilities turned off for the room, by name.
  off: string[];
};

// The automations of the user, by entity id: what each controls and what its
// triggers look at.
export type OwnControls =
  | {
      controls: Record<string, string[]>;
      starts: Record<string, string[]>;
      pressed?: Record<string, string[]>;
      unread?: string[];
      // What each automation does, by entity id; null when its config can't be read.
      summaries?: Record<string, AutomationConfiguration | null>;
    }
  | "loading"
  | "failed";
export const OWN_UNKNOWN = { loading: "Checking your own automations…", failed: "Taxis couldn't check your own automations." };

export type RoomContext = {
  h: Hierarchy;
  inventory: InventorySettings;
  naming: NamingSettings;
  parameters: ParameterSettings;
  installed: RecipeInstalled | null;
  changes: readonly Change[];
};

const TITLE: Record<PossibilityKey, string> = {
  motion_lights: "Lights with motion",
  occupancy: "Know when the room is in use",
  area_climate: "Climate only when someone is in",
  media_off: "Music and TV off in an empty room",
  bathroom_fan: "Fan follows the humidity",
  exterior_lights: "Outdoor lights in the evening",
  left_open: "Reminder for an open door or window",
  appliance_done: "A message when the appliance is done",
  leak_alert: "Alert for a water leak",
  covers_sun: "Blinds follow the sun",
};
const ICON: Record<PossibilityKey, RowIcon> = {
  motion_lights: "light",
  occupancy: "presence",
  area_climate: "climate",
  media_off: "media",
  bathroom_fan: "fan",
  exterior_lights: "outdoor",
  left_open: "opening",
  appliance_done: "appliance",
  leak_alert: "leak",
  covers_sun: "cover",
};
export const POSSIBILITY_KEYS: readonly PossibilityKey[] = [...ROOM_AUTOMATIONS.map(({ key }) => key), "leak_alert", "covers_sun"];
export const possibilityTitle = (key: PossibilityKey) => TITLE[key];

const isGuideKey = (key: PossibilityKey): key is RoomAutomationKey => key !== "leak_alert" && key !== "covers_sun";
const names = (h: Hierarchy, ids: readonly string[]) => {
  const all = [...new Set(ids)].map((id) => h.entities[id]?.name ?? id);
  return all.length > 3 ? `${all.slice(0, 3).join(", ")} and ${all.length - 3} more` : all.join(", ");
};
const count = (n: number, noun: string, plural = `${noun}s`) => `${n} ${n === 1 ? noun : plural}`;
const list = (items: readonly string[]) => (items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : (items[0] ?? ""));

// The counted entities of the room, without the switches that are only possible
// lights or fans until the user says so.
function roomInventory(context: RoomContext, areaId: string) {
  const { h, inventory, naming } = context;
  return areaInventory(h, inventory, areaId, helperExclusions(h, naming)(areaId));
}

// Folds inputs into a copy of the change list, as the server's store does.
export function queueChanges(h: Hierarchy, changes: readonly Change[], inputs: readonly ChangeInput[]): Change[] | string {
  let queued = [...changes];
  let id = queued.reduce((max, change) => Math.max(max, change.id), 0);
  for (const input of inputs) {
    const plan = planMerge(queued, input, h);
    if (plan.action === "none") return plan.reason;
    if (plan.action === "replace") queued = queued.map((c) => (c.id === plan.id ? { ...c, before: plan.before, after: plan.after } : c));
    if (plan.action === "remove" || plan.action === "removeThenInsert") queued = queued.filter((c) => !plan.ids.includes(c.id));
    if (plan.action === "insert" || plan.action === "removeThenInsert") queued.push({ ...plan.change, id: ++id, createdAt: "" });
  }
  return queued;
}

export type SetupPlan =
  { ok: false; blockers: string[] } | { ok: true; inputs: ChangeInput[]; recipes: AreaRecipeKey[]; uses: string[]; makes: string[]; summary: string };

// Whether something that starts occupancy is in the room and reporting.
function activity(area: AreaReadiness) {
  return area.automations.find(({ key }) => key === "occupancy")?.required.find(({ key }) => key === "activity") ?? null;
}

function recipesFor(context: RoomContext, area: AreaReadiness, key: PossibilityKey): AreaRecipeKey[] {
  if (key === "motion_lights" || key === "media_off") return ["occupancy", key];
  const occupancyOff = context.inventory.areas[area.areaId]?.recipePreferences?.occupancy === false;
  if (key === "area_climate" && activity(area)?.status === "ready" && !occupancyOff) return ["occupancy", key];
  return [key];
}

// Everything Set up queues: the helpers, then Occupancy when it is needed, then
// the automation, each planned as if the ones before it were already queued.
export function planSetup(context: RoomContext & { installed: RecipeInstalled }, area: AreaReadiness, key: PossibilityKey): SetupPlan {
  const { h, inventory, naming, parameters, installed, changes } = context;
  const recipes = recipesFor(context, area, key);
  if (recipes.includes("occupancy") && key !== "occupancy" && inventory.areas[area.areaId]?.recipePreferences?.occupancy === false)
    return { ok: false, blockers: ["Room occupancy is turned off for this room"] };
  const record = isGuideKey(key) ? area.automations.find((automation) => automation.key === key) : undefined;
  const helpers = (record?.helpers ?? []).filter(({ row, pending }) => row.actionable && !pending && row.status !== "conflict");
  let queued = queueChanges(
    h,
    changes,
    helpers.flatMap(({ row }) => helperChangeInputs(row)),
  );
  if (typeof queued === "string") return { ok: false, blockers: [queued] };
  const settings = recipes.reduce((next, recipe) => setRecipeWanted(next, area.areaId, recipe, true, h), inventory);
  const planned: ChangeInput[] = [];
  for (const recipe of recipes) {
    const cell = planRecipes(h, settings, naming, parameters, installed, queued, false, area.areaId).find((item) => item.recipe === recipe);
    if (!cell || cell.status === "installed" || cell.status === "in-changes") continue;
    if (!cell.actionable) return { ok: false, blockers: cell.missing };
    const inputs = recipeChangeInputs([cell]);
    const next = queueChanges(h, queued, inputs);
    if (typeof next === "string") return { ok: false, blockers: [next] };
    queued = next;
    planned.push(...inputs);
  }
  // A helper nothing needs or reads is not made.
  const read = JSON.stringify(queued.filter((change) => change.kind === "automation" && change.after.area_id === area.areaId).map((c) => c.after));
  const used = helpers.filter(({ row, required }) => required || read.includes(`"${row.canonicalId}"`));
  const inputs = [...used.flatMap(({ row }) => helperChangeInputs(row)), ...planned];

  const created = inputs.filter((input) => input.kind === "helper" && input.op === "create").map((input) => String(input.fields?.name));
  const renamed = inputs.filter((input) => input.kind === "entity").length;
  const updated = inputs.filter((input) => input.kind === "helper" && input.op === "update").length;
  const automations = inputs.filter((input) => input.kind === "automation");
  const added = automations.filter((input) => input.op === "create");
  const changed = automations.length - added.length;
  const makes = [
    ...created.map((name) => `New helper: ${name}`),
    ...(renamed ? [`Renames ${count(renamed, "group")} you already have`] : []),
    ...(updated ? [`Updates ${count(updated, "helper")}`] : []),
    ...automations.map((input) => `${input.op === "create" ? "New" : "Updated"} automation: ${String(input.fields?.alias)}`),
  ];
  const parts = [...(created.length ? [count(created.length, "helper")] : []), ...(added.length ? [count(added.length, "automation")] : [])];
  const summary = [
    ...(parts.length ? [`Makes ${list(parts)}.`] : []),
    ...(changed || updated ? [`Updates ${count(changed + updated, "item")} you already have.`] : []),
    ...(renamed ? [`Renames ${count(renamed, "group")}.`] : []),
  ].join(" ");

  const sources = recipes.includes("occupancy") ? [activity(area)] : [];
  const checks = [...(record ? [...record.required, ...record.optional] : []), ...sources].filter((check) => check !== null);
  let uses = checks.flatMap((check) => check.usableEntityIds);
  if (!record) {
    const inv = roomInventory(context, area.areaId);
    uses = inv[key === "leak_alert" ? "leak" : "cover"].filter((row) => row.counts).map((row) => row.entityId);
  }
  return { ok: true, inputs, recipes, uses, makes, summary };
}

const PLAYER: readonly Capability[] = ["speaker", "tv"];
function targets(context: RoomContext, areaId: string, key: PossibilityKey): string[] {
  const inv = roomInventory(context, areaId);
  const counted = (...capabilities: Capability[]) =>
    capabilities
      .flatMap((c) => inv[c])
      .filter((row) => row.counts)
      .map((row) => row.entityId);
  switch (key) {
    case "motion_lights":
    case "exterior_lights": {
      const group = canonicalId("light", areaCodes(context.h, context.naming)[areaId].code, helperSuffixes(context.naming).lights);
      return [...counted("lights"), group];
    }
    case "area_climate":
      return counted("thermostat");
    case "bathroom_fan":
      return counted("fan");
    case "media_off":
      return counted(...PLAYER);
    case "covers_sun":
      return counted("cover");
    default:
      return [];
  }
}

// known: the page's read has it. One it has not is taken to be on, but never
// named and never taken to do a job.
export type OwnAutomation = { entityId: string; name: string; on: boolean; known: boolean };

// The user's own automations that control any of these entities, directly or
// through a group.
function ownControlling(context: RoomContext, controls: OwnControls, ids: readonly string[], extra: readonly { entityId: string }[]): OwnAutomation[] {
  const { h } = context;
  const wanted = new Set(ids);
  const hits = (id: string, seen = new Set<string>()): boolean => {
    if (wanted.has(id)) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return (h.entities[id]?.members ?? []).some((member) => hits(member, seen));
  };
  const found = new Set([
    ...Object.entries(typeof controls === "string" ? {} : controls.controls).flatMap(([automation, controlled]) =>
      controlled.some((id) => hits(id)) ? [automation] : [],
    ),
    ...extra.map((item) => item.entityId),
  ]);
  return [...found].flatMap((entityId) => {
    const entity = h.entities[entityId];
    if (entity?.automationId?.startsWith("taxis_")) return [];
    const on = !entity || (!entity.disabled && entity.state !== "off" && entity.state !== "unavailable");
    return [{ entityId, name: entity?.name ?? "a new automation", on, known: Boolean(entity) }];
  });
}

// Automations Taxis already knows to control the targets, from the recipes' read.
function knownControllers(context: RoomContext, areaId: string, key: PossibilityKey): { entityId: string }[] {
  const { h, naming, installed } = context;
  if (key === "motion_lights" || key === "exterior_lights")
    return installed?.controllers[canonicalId("light", areaCodes(h, naming)[areaId].code, helperSuffixes(naming).lights)] ?? [];
  if (key === "area_climate") return targets(context, areaId, key).flatMap((id) => installed?.controllers[id] ?? []);
  return [];
}

// The user's automations that control what this possibility would, on or off.
// Null: it controls nothing an automation of theirs could fight over.
export function automationsControlling(context: RoomContext, areaId: string, key: PossibilityKey, controls: OwnControls): OwnAutomation[] | null {
  const controlled = targets(context, areaId, key);
  return controlled.length ? ownControlling(context, controls, controlled, knownControllers(context, areaId, key)) : null;
}

// What has to start an automation before it does the same job, and not merely
// switch the same things. The others are never claimed.
const MOTION = ["motion", "presence", "occupancy"];
const JOB_STARTS: Partial<Record<PossibilityKey, readonly string[]>> = {
  motion_lights: MOTION,
  area_climate: MOTION,
  media_off: MOTION,
  bathroom_fan: ["humidity"],
};
function looksAt(h: Hierarchy, id: string, classes: readonly string[], seen = new Set<string>()): boolean {
  const entity = h.entities[id];
  if (!entity || seen.has(id)) return false;
  seen.add(id);
  return classes.includes(entity.deviceClass ?? "") || (entity.members ?? []).some((member) => looksAt(h, member, classes, seen));
}

const CONTROLLED: Partial<Record<PossibilityKey, string>> = {
  motion_lights: "these lights",
  exterior_lights: "these lights",
  area_climate: "this thermostat",
  media_off: "these players",
  bathroom_fan: "this fan",
  covers_sun: "these blinds",
};
function alsoNote(key: PossibilityKey, others: readonly OwnAutomation[]): string | null {
  if (!others.length) return null;
  const known = others.filter((item) => item.known).map((item) => `“${item.name}”`);
  const unseen = others.length - known.length;
  const added = unseen === 1 ? "a new automation" : `${unseen} new automations`;
  const shown = [...known.slice(0, 2), ...(known.length > 2 ? [`${known.length - 2} more`] : []), ...(unseen ? [added] : [])];
  const one = others.length === 1;
  const who = known.length ? `Your ${one ? "automation" : "automations"} ${list(shown)}` : `${added[0].toUpperCase()}${added.slice(1)}`;
  return `${who} also ${one ? "controls" : "control"} ${CONTROLLED[key]}. Both would act.`;
}

// A hub most of whose devices are not answering: the health page's rule, without
// its wait.
function hubDown(h: Hierarchy, hubId: string): boolean {
  let total = 0;
  let down = 0;
  for (const device of Object.values(h.devices)) {
    if (device.viaDeviceId !== hubId || device.disabled) continue;
    const counted = device.entityIds.flatMap((id) => {
      const entity = h.entities[id];
      return entity && !entity.disabled && !QUIET_DOMAINS.has(entity.domain) ? [entity] : [];
    });
    if (!counted.length) continue;
    total++;
    if (counted.filter((entity) => entity.state === "unavailable").length * 2 >= counted.length) down++;
  }
  return down >= 3 && down * 5 >= total * 4;
}

// The failed integration or dead hub that explains why an entity is silent.
function outageOf(h: Hierarchy, entityId: string): { id: string; name: string } | null {
  const entity = h.entities[entityId];
  if (!entity || entity.disabled) return null;
  const entry = entity.configEntryId ? h.configEntries[entity.configEntryId] : undefined;
  if (entry && !entry.disabledBy && Object.hasOwn(ENTRY_FAILURES, entry.state)) return { id: `entry:${entry.id}`, name: entry.title };
  const via = entity.deviceId ? h.devices[entity.deviceId]?.viaDeviceId : null;
  const hub = via ? h.devices[via] : undefined;
  return hub && !hub.disabled && hubDown(h, hub.id) ? { id: `hub:${hub.id}`, name: hub.name } : null;
}

type Kind = "activity" | "presence" | "illuminance" | "window" | "humidity" | "fan" | "leak" | "outdoor" | "lights";
const MORE: Record<Kind, { icon: RowIcon; title: string; place: string }> = {
  activity: { icon: "presence", title: "Add a motion or presence sensor", place: "Place it so it sees where people come in and where they stay." },
  presence: { icon: "presence", title: "Add a presence sensor", place: "It notices someone sitting still. Place it so it sees the seats or the bed." },
  illuminance: { icon: "sensor", title: "Add a light level sensor", place: "Place it away from the lamps and from direct sun." },
  window: { icon: "opening", title: "Add a window contact", place: "Put one on each window people open." },
  humidity: { icon: "sensor", title: "Add a humidity sensor", place: "Place it where the steam reaches, away from direct spray." },
  fan: { icon: "fan", title: "Add a fan Home Assistant can switch", place: "If a switch already runs the fan, mark that switch as a fan instead." },
  leak: { icon: "leak", title: "Add a water leak sensor", place: "Put it on the floor by the sink, washer or boiler." },
  outdoor: { icon: "outdoor", title: "Add an outdoor motion sensor", place: "Point it at the path or door, not at the street." },
  lights: { icon: "light", title: "Add lights Home Assistant can switch", place: "If a switch already runs a lamp, mark that switch as a light instead." },
};

const REPORTING: Partial<Record<Capability, PossibilityKey[]>> = {
  motion: ["motion_lights", "area_climate", "media_off", "occupancy"],
  presence: ["motion_lights", "area_climate", "media_off", "occupancy"],
  lights: ["motion_lights", "exterior_lights"],
  thermostat: ["area_climate"],
  temperature: ["area_climate"],
  window: ["area_climate", "left_open"],
  door: ["left_open"],
  speaker: ["media_off"],
  tv: ["media_off"],
  fan: ["bathroom_fan"],
  humidity: ["bathroom_fan"],
  illuminance: ["motion_lights"],
  leak: ["leak_alert"],
  cover: ["covers_sun"],
  power: ["appliance_done"],
};

export function roomPossibilities(context: RoomContext, area: AreaReadiness, controls: OwnControls, candidates: readonly Assignment[]): RoomPossibilities {
  const { h, inventory, naming, parameters, installed, changes } = context;
  const areaId = area.areaId;
  const result: RoomPossibilities = { areaId, equipment: "", have: [], now: [], check: [], more: [], off: [] };
  const room = h.areas[areaId];
  const inv = roomInventory(context, areaId);
  const preferences = inventory.areas[areaId]?.recipePreferences ?? {};
  const exterior = areaChoice(inventory, areaId, h).type === "exterior";
  const code = areaCodes(h, naming)[areaId].code;
  const excluded = helperExclusions(h, naming)(areaId);
  const rows = Object.values(inv).flat();
  const relevant = new Set<PossibilityKey>(
    auditGoalList(area.automations, inv, exterior, tvOccupancyNotApplicable(inventory, areaId), {}).map(({ key }) => key),
  );
  if (inv.leak.some((row) => row.counts)) relevant.add("leak_alert");
  if (inv.cover.some((row) => row.counts)) relevant.add("covers_sun");

  // ---- What is there ------------------------------------------------------
  const summaryNouns: [string, string, Capability[]][] = [
    ["light", "lights", ["lights"]],
    ["motion sensor", "motion sensors", ["motion"]],
    ["presence sensor", "presence sensors", ["presence"]],
    ["thermostat or AC", "thermostats or ACs", ["thermostat"]],
    ["other sensor", "other sensors", ["temperature", "humidity", "illuminance", "leak"]],
    ["door or window contact", "door or window contacts", ["door", "window"]],
    ["speaker or TV", "speakers or TVs", ["speaker", "tv"]],
    ["fan", "fans", ["fan"]],
    ["blind", "blinds", ["cover"]],
  ];
  const summary = summaryNouns.flatMap(([one, many, capabilities]) => {
    const n = capabilities.flatMap((c) => inv[c]).filter((row) => row.counts).length;
    return n ? [count(n, one, many)] : [];
  });
  const silent = rows.filter((row) => row.counts && h.entities[row.entityId] && !equipmentIsReporting(h.entities[row.entityId], row.capability));
  result.equipment = summary.length ? [...summary, ...(silent.length ? [`${silent.length} not reporting`] : [])].join(" · ") : "Nothing Taxis can use yet";

  // ---- What it has and can have ------------------------------------------
  const checks = new Map<string, { icon: RowIcon; title: string; detail: string; unlocks: Set<PossibilityKey>; target: RowTarget }>();
  const check = (id: string, row: { icon: RowIcon; title: string; detail: string; target: RowTarget }, keys: readonly PossibilityKey[]) => {
    const there = checks.get(id) ?? { ...row, unlocks: new Set<PossibilityKey>() };
    for (const key of keys) if (preferences[key] !== false) there.unlocks.add(key);
    checks.set(id, there);
  };
  const detailTarget = (key: PossibilityKey, step: "equipment" | "parameters" | "review" = "equipment"): RowTarget =>
    isGuideKey(key) ? { type: "detail", key, step } : { type: "recipes" };
  const unchecked = typeof controls === "string" ? OWN_UNKNOWN[controls] : null;
  const usesOccupancy = new Set<PossibilityKey>();
  let occupancyReady: PossibilityRow | null = null;

  for (const key of POSSIBILITY_KEYS) {
    const record = isGuideKey(key) ? area.automations.find((automation) => automation.key === key) : undefined;
    const id = automationIdFor(key, code);
    const live = automationEntity(h, id);
    const entry = installed?.automations[id];
    const cell = area.cells.find((item) => item.recipe === key);
    const controlled = targets(context, areaId, key);
    const own =
      controlled.length && relevant.has(key)
        ? ownControlling(context, controls, controlled, knownControllers(context, areaId, key)).filter((item) => item.on)
        : [];
    const classes = JOB_STARTS[key];
    // Unknown is not on: only one the page knows to be on can look like it does it.
    const doing =
      classes && typeof controls !== "string"
        ? own.filter((item) => h.entities[item.entityId]?.state === "on" && controls.starts[item.entityId]?.some((from) => looksAt(h, from, classes)))
        : [];
    const also = alsoNote(
      key,
      own.filter((item) => !doing.includes(item)),
    );
    const noted = (...notes: (string | null)[]) => {
      const text = notes.filter(Boolean).join(" ");
      return text ? { note: text } : {};
    };
    const pending = pendingAutomation(changes, id);
    const base = { id: key, icon: ICON[key], title: TITLE[key] };

    if (installed ? Boolean(entry) : Boolean(live)) {
      const state =
        live?.disabled || live?.state === "off"
          ? "The automation is off."
          : live?.state === "unavailable" || entry?.runtimeState === "unavailable"
            ? "Home Assistant can't load it."
            : cell?.status === "out-of-date"
              ? "The automation is out of date."
              : live?.state === "on"
                ? "The automation is on."
                : "The automation is installed. Its state is unknown.";
      result.have.push({
        ...base,
        detail: [
          state,
          ...(pending ? ["An update is waiting in Changes."] : []),
          ...own.map((item) => (item.known ? `Your automation “${item.name}” also acts here.` : "A new automation of yours also acts here.")),
        ].join(" "),
        action: { label: "Check", target: pending ? { type: "changes" } : detailTarget(key, "review") },
      });
      if (record?.recipes.some((recipe) => recipe.key === "occupancy")) usesOccupancy.add(key);
      continue;
    }
    // Their triggers and actions are not tied together, so it only looks like it.
    // Set up stays possible, and what is missing or silent is still reported.
    const theirs: PossibilityRow | null = doing.length
      ? {
          ...base,
          detail: `Your ${doing.length === 1 ? "automation" : "automations"} ${list([
            ...doing.slice(0, 3).map((item) => `“${item.name}”`),
            ...(doing.length > 3 ? [`${doing.length - 3} more`] : []),
          ])} ${doing.length === 1 ? "looks" : "look"} like ${doing.length === 1 ? "it does" : "they do"} this.`,
          action: { label: "Check", target: { type: "automation", entityId: doing[0].entityId } },
        }
      : null;
    if (theirs) result.have.push(theirs);
    if (!relevant.has(key)) continue;
    if (preferences[key] === false) {
      if (!theirs) result.off.push(TITLE[key]);
      continue;
    }
    if (pending) {
      if (theirs) {
        theirs.detail += " A Taxis one is waiting in Changes.";
        theirs.second = { label: "Open Changes", target: { type: "changes" } };
      } else
        result.now.push({
          ...base,
          detail: "Waiting in Changes until you apply it.",
          ...noted(also),
          action: { label: "Open Changes", target: { type: "changes" } },
        });
      if (!theirs && recipesFor(context, area, key).includes("occupancy")) usesOccupancy.add(key);
      continue;
    }

    // Required equipment that is there but not usable yet.
    let ready = true;
    for (const required of record?.required ?? []) {
      if (required.status === "ready") continue;
      ready = false;
      const candidate = candidates.find((item) => required.capabilities.includes(item.capability));
      const first = required.entityIds.map((entityId) => h.entities[entityId]).find(Boolean);
      if (required.status === "queued")
        check(`queued:${required.key}`, { icon: ICON[key], title: "Equipment is waiting in Changes", detail: "Apply it first.", target: { type: "changes" } }, [
          key,
        ]);
      else if (required.status === "review" && first)
        check(
          `review:${first.entityId}`,
          {
            icon: ICON[key],
            title: required.key === "power" ? `Mark ${first.name} as Appliance` : `Choose what ${first.name} is for`,
            detail: required.key === "power" ? "Taxis needs to know it measures an appliance." : "It is here but not set to be used.",
            target: detailTarget(key),
          },
          [key],
        );
      else if (required.status === "unavailable" && first && !silent.some((row) => required.entityIds.includes(row.entityId)))
        check(
          `silent:${first.entityId}`,
          {
            icon: ICON[key],
            title: `Check ${first.name}`,
            detail: first.disabled ? "It is turned off in Home Assistant." : "It isn't reporting.",
            target: detailTarget(key),
          },
          [key],
        );
      else if (required.status === "missing" && candidate)
        check(
          `assign:${candidate.entity.entityId}`,
          {
            icon: ICON[key],
            title: `${candidate.entity.name} may belong here`,
            detail: "It isn't in a room yet.",
            target: detailTarget(key),
          },
          [key],
        );
    }
    if (!record) ready = rows.some((row) => row.capability === (key === "leak_alert" ? "leak" : "cover") && row.counts && !silent.includes(row));
    if (!ready) continue;

    const climateAlone = key === "area_climate" && !recipesFor(context, area, key).includes("occupancy");
    const title = climateAlone ? "Climate on a schedule" : TITLE[key];
    let row: PossibilityRow;
    if (!installed) {
      if (theirs) continue;
      const uses = record?.required.flatMap((item) => item.usableEntityIds) ?? [];
      row = {
        ...base,
        title,
        detail: uses.length ? `With ${names(h, uses)}.` : "The equipment is here.",
        ...noted("Taxis hasn't checked what is installed yet.", also),
        action: { label: "Details", target: detailTarget(key) },
      };
    } else {
      const plan = planSetup({ ...context, installed }, area, key);
      if (!plan.ok) {
        check(
          `blocked:${plan.blockers.join(" ")}`,
          { icon: ICON[key], title: "Something is in the way", detail: `${plan.blockers.join(". ")}.`, target: detailTarget(key, "review") },
          [key],
        );
        continue;
      }
      if (!plan.inputs.length) continue;
      if (theirs) {
        theirs.second = { label: "Set up anyway", target: { type: "setup", key } };
        continue;
      }
      row = {
        ...base,
        title,
        detail: `${plan.uses.length ? `With ${names(h, plan.uses)}. ` : ""}${plan.summary}`,
        ...noted(also, controlled.length ? unchecked : null),
        action: { label: "Set up", target: { type: "setup", key } },
      };
    }
    if (recipesFor(context, area, key).includes("occupancy") && key !== "occupancy") usesOccupancy.add(key);
    if (key === "occupancy") occupancyReady = row;
    else result.now.push(row);
  }
  // Room occupancy is a foundation: on its own only when nothing else brings it.
  if (occupancyReady && !usesOccupancy.size) result.now.push(occupancyReady);

  const has = (key: PossibilityKey) => [...result.have, ...result.now].some((row) => row.id === key);
  if (has("motion_lights") && preferences.motion_lights !== false && inv.lights.some((row) => row.counts)) {
    if (!roleLights(parameters, areaId, inv.lights, "night_lights").lights.length)
      result.now.push({
        id: "night",
        icon: "light",
        title: "Gentle night light",
        detail: "Pick one of your lamps to stay low at night. Nothing to buy.",
        action: { label: "Choose a night light", target: { type: "detail", key: "motion_lights", step: "parameters" } },
      });
  }

  // ---- Something there but not reporting ----------------------------------
  // One row for all that a failed integration or a dead hub took with it.
  const outages = new Map(silent.map((row) => [row.entityId, outageOf(h, row.entityId)]));
  const lost = (id: string) =>
    new Set(silent.filter((row) => outages.get(row.entityId)?.id === id).map((row) => h.entities[row.entityId].deviceId ?? row.entityId)).size;
  for (const row of silent) {
    const keys = (REPORTING[row.capability] ?? []).filter((key) => relevant.has(key));
    if (!keys.length) continue;
    const entity = h.entities[row.entityId];
    const outage = outages.get(row.entityId);
    if (outage) {
      const n = lost(outage.id);
      check(
        `outage:${outage.id}`,
        {
          icon: ICON[keys[0]],
          title: `Check ${outage.name}`,
          detail: `${count(n, "device")} from ${outage.name} ${n === 1 ? "isn't" : "aren't"} answering. Check ${outage.name} first.`,
          target: detailTarget(keys[0]),
        },
        keys,
      );
      continue;
    }
    check(
      `silent:${row.entityId}`,
      {
        icon: ICON[keys[0]],
        title: `Check ${entity.name}`,
        detail: entity.disabled ? "It is turned off in Home Assistant." : "It isn't reporting.",
        target: detailTarget(keys[0]),
      },
      keys,
    );
  }
  const there = new Set(result.have.map((row) => row.id));
  const outagesFirst = [...checks].sort(([a], [b]) => Number(b.startsWith("outage:")) - Number(a.startsWith("outage:")));
  for (const [id, item] of outagesFirst) {
    if (!item.unlocks.size) continue;
    const titles = (label: string, used: boolean) => {
      const found = [...item.unlocks].filter((key) => there.has(key) === used).map((key) => TITLE[key]);
      return found.length ? ` ${label}: ${found.join(", ")}.` : "";
    };
    result.check.push({
      id,
      icon: item.icon,
      title: item.title,
      detail: `${item.detail}${titles("Needed for", false)}${titles("Used by", true)}`,
      action: { label: "Check", target: item.target },
    });
  }

  // ---- What to add ---------------------------------------------------------
  const entities = (room?.entityIds ?? []).flatMap((entityId) => {
    const entity = h.entities[entityId];
    return entity && !entity.maintenance && !excluded.has(entityId) ? [entity] : [];
  });
  // One of this kind is here, working or not, or may belong here.
  const exists = (...capabilities: Capability[]) =>
    capabilities.some(
      (capability) =>
        candidates.some((item) => item.capability === capability) ||
        inv[capability].some((row) => row.counts || h.entities[row.entityId]?.domain !== "switch") ||
        entities.some((entity) => entity.domain !== "switch" && defaultCapability(entity) === capability),
    );
  const lights = inv.lights.some((row) => row.counts);
  const thermostat = inv.thermostat.some((row) => row.counts);
  const players = [...inv.speaker, ...inv.tv].some((row) => row.counts);
  const interiorUses: PossibilityKey[] = exterior
    ? []
    : [...(lights ? (["motion_lights"] as const) : []), ...(thermostat ? (["area_climate"] as const) : []), ...(players ? (["media_off"] as const) : [])];
  const starts = activity(area)?.status;
  const roomType = (type: "bathroom" | "kitchen" | "laundry") =>
    areaHasRoomType(h, inventory, areaId, type) || area.choice?.profile === (type === "laundry" ? "utility" : type);
  const bathroom = roomType("bathroom");
  const more: { kind: Kind; keys: PossibilityKey[]; required: boolean }[] = [];
  const add = (kind: Kind, keys: PossibilityKey[], required: boolean) => {
    const wanted = keys.filter((key) => preferences[key] !== false);
    if (wanted.length) more.push({ kind, keys: wanted, required });
  };
  if (!exists("motion", "presence")) {
    if (starts !== "ready") add("activity", interiorUses, true);
    if (exterior && lights) add("outdoor", ["exterior_lights"], false);
  } else if (!lights && !exists("lights") && inv.motion.concat(inv.presence).some((row) => row.counts))
    add("lights", [exterior ? "exterior_lights" : "motion_lights"], true);
  if (exists("motion") && !exists("presence") && starts === "ready") add("presence", interiorUses, false);
  if (has("motion_lights") && !exists("illuminance")) add("illuminance", ["motion_lights"], false);
  if (thermostat && !exists("window")) add("window", ["area_climate", "left_open"], false);
  const fan = inv.fan.some((row) => row.counts);
  if (fan && !exists("humidity")) add("humidity", ["bathroom_fan"], true);
  if (bathroom && !fan && !exists("fan")) add("fan", ["bathroom_fan"], true);
  if ((bathroom || roomType("kitchen") || roomType("laundry")) && !exists("leak")) add("leak", ["leak_alert"], true);
  result.more = more
    .sort((a, b) => Number(b.required) - Number(a.required))
    .slice(0, 4)
    .map(({ kind, keys }) => ({
      id: kind,
      icon: MORE[kind].icon,
      title: MORE[kind].title,
      detail: `${MORE[kind].place} Gives: ${keys.map((key) => TITLE[key]).join(", ")}.`,
      action: { label: "Details", target: isGuideKey(keys[0]) ? detailTarget(keys[0]) : { type: "equipment" } },
    }));
  return result;
}

// Every room at once: the unassigned entities are worked out once.
export function housePossibilities(context: RoomContext, areas: readonly AreaReadiness[], controls: OwnControls): Map<string, RoomPossibilities> {
  const { h, inventory, naming, changes } = context;
  const candidates = suggestedAssignments(h, inventory, helperExclusions(h, naming), queuedAssignments(h, changes).pending);
  return new Map(areas.map((area) => [area.areaId, roomPossibilities(context, area, controls, candidates.get(area.areaId) ?? [])]));
}
