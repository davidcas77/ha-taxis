import { draftShapeError, isDraftId, type AutomationDraft } from "./automation-drafts.ts";
import {
  BLUEPRINT_PATH_RE,
  SCRIPT_BLUEPRINTS,
  SCRIPT_IDS,
  blueprintByPath,
  blueprintForRecipe,
  checkBlueprintInput,
  isHouseRecipe,
  isRecipeKey,
} from "./blueprints.ts";
import { HOUSE_AREAS_OCCUPIED_ID, HOUSE_HELPER_IDS, HOUSE_OCCUPIED_ID, HOUSE_OCCUPIED_TEMPLATE } from "./climate.ts";
import { BUTTON_AUTOMATION_ID, validButtonMap } from "./buttons.ts";
import { deviceClassError } from "./device-classes.ts";
import { checkPeriods } from "./periods.ts";
import { spaceFloorFromDescription, spaceIds } from "./spaces.ts";
import { CATEGORY_SCOPES, type CategoryScope, type Change, type ChangeInput, type ChangeKind, type Hierarchy } from "./types.ts";

// The change list: what may be changed, and how a new edit folds into the edits
// already waiting. Pure functions, used by the server (which stores the list)
// and tested on their own.

export const TEMP_PREFIX = "new:";
export const isTempId = (id: unknown): id is string => typeof id === "string" && id.startsWith(TEMP_PREFIX);
export const tempId = (kind: ChangeKind, changeId: number) => `${TEMP_PREFIX}${kind}:${changeId}`;

type Check = (v: unknown) => boolean;
const str =
  (max = 255): Check =>
  (v) =>
    typeof v === "string" && v.trim().length > 0 && v.length <= max;
const strOrNull =
  (max = 255): Check =>
  (v) =>
    v === null || str(max)(v);
const id: Check = (v) => typeof v === "string" && v.length > 0 && v.length <= 255;
const idOrNull: Check = (v) => v === null || id(v);
const ids: Check = (v) => Array.isArray(v) && v.length <= 200 && v.every(id);
const icon: Check = (v) => v === null || (typeof v === "string" && /^[a-z0-9]+:[a-z0-9-]+$/.test(v));
const userOrNull: Check = (v) => v === null || v === "user";
const level: Check = (v) => v === null || (Number.isInteger(v) && Math.abs(v as number) <= 1000);
// Home Assistant's own rule (valid_entity_id): lower-case letters, digits and
// single underscores, none at either end of either part.
export const ENTITY_ID_RE = /^(?!.*__)(?!_)[a-z0-9_]+(?<!_)\.(?!_)[a-z0-9_]+(?<!_)$/;
const entityIdCheck: Check = (v) => typeof v === "string" && v.length <= 255 && ENTITY_ID_RE.test(v);
const entityIdOrNull: Check = (v) => v === null || entityIdCheck(v);
const entityIdList: Check = (v) => Array.isArray(v) && v.length >= 1 && v.length <= 500 && v.every(entityIdCheck) && new Set(v).size === v.length;
const oneOf =
  (...values: string[]): Check =>
  (v) =>
    typeof v === "string" && values.includes(v);
const positiveInt =
  (max: number): Check =>
  (v) =>
    Number.isInteger(v) && (v as number) >= 1 && (v as number) <= max;
// A recipe's automations: taxis_<recipe>_<area code>.
export const AUTOMATION_ID_RE = /^taxis_[a-z0-9_]{1,200}$/;
// The only template Taxis puts in a helper: the area's hold timer is running.
export const OCCUPIED_TEMPLATE_RE = /^\{\{ is_state\('timer\.[a-z0-9_]+','active'\) \}\}$/;
const useBlueprint: Check = (v) =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).every((k) => k === "path" || k === "input") &&
  typeof (v as { path?: unknown }).path === "string" &&
  checkBlueprintInput((v as { path: string }).path, (v as { input?: unknown }).input, entityIdCheck) === null;
const categoryMap: Check = (v) =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.entries(v).every(([k, c]) => (CATEGORY_SCOPES as readonly string[]).includes(k) && idOrNull(c));

// The class itself is checked against the entity's domain in validateInput.
const deviceClassField: Check = (v) => v === null || (typeof v === "string" && /^[a-z0-9_]{1,40}$/.test(v));

// Every field each kind may change, named as Home Assistant names it. Anything
// else is refused before it is stored, let alone sent.
export const FIELDS: Record<ChangeKind, Record<string, Check>> = {
  entity: {
    new_entity_id: entityIdCheck,
    name: strOrNull(),
    icon,
    area_id: idOrNull,
    labels: ids,
    categories: categoryMap,
    hidden_by: userOrNull,
    disabled_by: userOrNull,
    device_class: deviceClassField,
  },
  device: { name_by_user: strOrNull(), area_id: idOrNull, labels: ids, disabled_by: userOrNull },
  area: { name: str(), floor_id: idOrNull, icon, labels: ids, temperature_entity_id: entityIdOrNull, humidity_entity_id: entityIdOrNull },
  floor: { name: str(), level, icon },
  label: { name: str(), color: strOrNull(32), icon, description: strOrNull(1000) },
  category: { name: str(), icon },
  helper: {
    helper: oneOf("group", "min_max", "timer", "input_boolean", "template", "schedule", "derivative"),
    group_type: oneOf("light", "binary_sensor", "media_player"),
    name: str(),
    entity_id: entityIdCheck,
    entities: entityIdList,
    area_id: id,
    set_area_sensor: oneOf("temperature", "humidity"),
    // A timer's duration in seconds: one minute to four hours.
    duration: (v) => Number.isInteger(v) && (v as number) >= 60 && (v as number) <= 14400,
    icon,
    state_template: (v) => typeof v === "string" && (OCCUPIED_TEMPLATE_RE.test(v) || v === HOUSE_OCCUPIED_TEMPLATE),
    device_class: oneOf("occupancy"),
    periods: (v) => checkPeriods(v) === null,
  },
  blueprint: { path: (v) => typeof v === "string" && BLUEPRINT_PATH_RE.test(v), version: positiveInt(1000) },
  automation: {
    automation_id: (v) => typeof v === "string" && AUTOMATION_ID_RE.test(v),
    recipe: (v) => isRecipeKey(v),
    area_id: id,
    alias: str(),
    use_blueprint: useBlueprint,
    button_map: validButtonMap,
    // draftShapeError says what is wrong with it, in validateAutomation.
    draft: (v) => typeof v === "object" && v !== null,
  },
  script: {
    script_id: (v) => typeof v === "string" && (SCRIPT_IDS.includes(v) || /^taxis_space_s[0-9a-f]{16}_(announce|goodbye)$/.test(v)),
    alias: str(),
    use_blueprint: useBlueprint,
  },
};

// What can be created and deleted. Entities and devices come from integrations:
// Taxis edits them but never creates or removes them. Helpers, blueprints and
// recipe automations can be created and updated but, like entities, are never
// deleted.
const CREATABLE = new Set<ChangeKind>(["area", "floor", "label", "category", "helper", "blueprint", "automation", "script"]);
const NEVER_DELETED = new Set<ChangeKind>(["helper", "blueprint", "automation", "script"]);

// Kinds a change is keyed by what it makes, not by a temporary id: a helper by
// its entity id, a blueprint by its path, an automation or a script by its id.
// Nothing else in the list points at them, so they need no temporary id.
export const KEYED_KINDS = new Set<ChangeKind>(["helper", "blueprint", "automation", "script"]);

// The kinds Apply writes through the registries. Helpers, blueprints and
// automations have steps of their own.
export const isRegistryKind = (kind: ChangeKind): boolean => !KEYED_KINDS.has(kind);

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const an = (kind: string) => (/^[aeiou]/.test(kind) ? `an ${kind}` : `a ${kind}`);

export function validateInput(input: ChangeInput): string | null {
  if (!(input.kind in FIELDS)) return `Unknown kind "${String(input.kind)}".`;
  if (!["create", "update", "delete"].includes(input.op)) return `Unknown operation "${String(input.op)}".`;
  if (
    input.areaMove !== undefined &&
    (input.kind !== "area" ||
      input.op !== "update" ||
      !input.areaMove ||
      Object.keys(input.areaMove).some((key) => key !== "spaceLabelId" && key !== "sourceSpaces") ||
      (input.areaMove.spaceLabelId !== null && !id(input.areaMove.spaceLabelId)) ||
      !Array.isArray(input.fields?.labels) ||
      !Array.isArray(input.areaMove.sourceSpaces) ||
      !input.areaMove.sourceSpaces.every((item) => item && id(item.id) && typeof item.name === "string"))
  )
    return "The area move destination wasn't readable.";
  if (NEVER_DELETED.has(input.kind) && input.op === "delete") return `${cap(an(input.kind))} can be created or updated, not deleted.`;
  if (input.op !== "update" && !CREATABLE.has(input.kind)) return `${cap(an(input.kind))} can be edited, not created or deleted.`;
  if (input.kind === "category") {
    if (!(CATEGORY_SCOPES as readonly string[]).includes(input.scope ?? "")) return "A category change needs a scope: automation, script, scene or helpers.";
  } else if (input.scope !== undefined && input.scope !== null) {
    return "Only a category change has a scope.";
  }
  // A blueprint, an automation or a script is named by a field, not by a target.
  const keyed = input.kind === "blueprint" || input.kind === "automation" || input.kind === "script";
  if (input.op !== "create" && !keyed && !id(input.targetId)) return "Say which item to change.";
  if (input.op === "delete") return null;
  const fields = input.fields ?? {};
  const allowed = FIELDS[input.kind];
  for (const [key, value] of Object.entries(fields)) {
    if (!(key in allowed)) return `"${key}" can't be changed on ${an(input.kind)}.`;
    if (!allowed[key](value)) return `"${key}" has a value Home Assistant wouldn't accept.`;
  }
  if (input.kind === "entity" && "device_class" in fields) {
    const bad = deviceClassError(input.targetId ?? "", fields.device_class);
    if (bad) return bad;
  }
  if (input.op === "create" && !keyed && !str()(fields.name)) return `A new ${input.kind} needs a name.`;
  if (input.op === "update" && Object.keys(fields).length === 0) return "Nothing to change.";
  if (input.kind === "helper") return validateHelper(input.op, fields, input.space);
  if (input.kind === "blueprint") return validateBlueprint(fields);
  if (input.kind === "automation" && "draft" in fields && input.space) return "An automation made from a description belongs to no Space.";
  if (input.kind === "automation") return validateAutomation(fields);
  if (input.kind === "script") return validateScript(fields, input.space);
  return null;
}

// A blueprint change names a path and the version of the text Taxis holds for
// it; Apply writes that text. A version that isn't the current one is refused,
// so a stale page can't queue an older blueprint.
function validateBlueprint(fields: Record<string, unknown>): string | null {
  if (!("path" in fields) || !("version" in fields)) return "A blueprint change needs a path and a version.";
  const info = blueprintByPath(String(fields.path));
  if (!info) return `Taxis has no blueprint at “${String(fields.path).slice(0, 60)}”.`;
  if (fields.version !== info.version) return "That isn't the current version of the blueprint. Reload Taxis and try again.";
  return null;
}

// An automation change is one recipe for one area (or, for a house recipe, for the
// house): its id says which, and it can only use that recipe's blueprint.
function validateAutomation(fields: Record<string, unknown>): string | null {
  if ("draft" in fields) {
    if (Object.keys(fields).some((k) => !["automation_id", "alias", "draft"].includes(k)))
      return "An automation made from a description has only its id, alias and draft.";
    if (!isDraftId(fields.automation_id)) return "That isn't the id of an automation made from a description.";
    const bad = draftShapeError(fields.draft);
    if (bad) return bad;
    return fields.alias === (fields.draft as AutomationDraft).alias ? null : "The alias has to be the draft's name.";
  }
  if (isDraftId(fields.automation_id)) return "That id belongs to an automation made from a description.";
  if ("button_map" in fields) {
    if (!BUTTON_AUTOMATION_ID.test(String(fields.automation_id)) || typeof fields.alias !== "string" || !validButtonMap(fields.button_map))
      return "A button mapping needs its managed automation id, alias and complete map.";
    if (Object.keys(fields).some((k) => !["automation_id", "alias", "button_map"].includes(k)))
      return "Button maps cannot also contain recipe or blueprint fields.";
    return null;
  }
  // Announce and goodbye are scripts: they have their own kind of change.
  if (isRecipeKey(fields.recipe) && blueprintForRecipe(fields.recipe).domain !== "automation") return "That recipe is a script, not an automation.";
  const house = isHouseRecipe(fields.recipe);
  for (const key of house ? ["automation_id", "recipe", "alias", "use_blueprint"] : ["automation_id", "recipe", "area_id", "alias", "use_blueprint"]) {
    if (!(key in fields)) return `An automation change needs ${key.replace("_", " ")}.`;
  }
  if (house && "area_id" in fields) return "A house recipe belongs to no area.";
  const automationId = String(fields.automation_id);
  const prefix = `taxis_${String(fields.recipe)}_`;
  if (!automationId.startsWith(prefix) || automationId === prefix) return "The automation id has to be taxis_<recipe>_<area code>.";
  const info = blueprintForRecipe(fields.recipe as Parameters<typeof blueprintForRecipe>[0]);
  // Announce is a script: it has its own kind of change.
  if (info.domain !== "automation") return "That recipe is a script, not an automation.";
  const ub = fields.use_blueprint as { path: string };
  if (ub.path !== info.path) return "That recipe uses another blueprint.";
  return null;
}

// The scripts Taxis makes (announce, goodbye): one each for the house, from its
// own blueprint, under its own id.
function validateScript(fields: Record<string, unknown>, scope?: ChangeInput["space"]): string | null {
  for (const key of ["script_id", "alias", "use_blueprint"]) if (!(key in fields)) return `A script change needs ${key.replace("_", " ")}.`;
  const ub = fields.use_blueprint as { path: string };
  let expected = SCRIPT_BLUEPRINTS[String(fields.script_id)];
  if (scope && typeof scope.labelId === "string" && scope.labelId && !scope.labelId.startsWith("new:")) {
    const ids = spaceIds(scope.labelId);
    if (fields.script_id === ids.announce) expected = SCRIPT_BLUEPRINTS.taxis_announce;
    else if (fields.script_id === ids.goodbye) expected = SCRIPT_BLUEPRINTS.taxis_goodbye;
  }
  if (!expected || ub.path !== expected) return "That script uses another blueprint.";
  return null;
}

// What a helper change needs beyond each field being valid on its own. A group
// or min/max has an entity id and members in the domain it works on. A recipe's
// helpers are a timer, an input boolean, a template sensor and a schedule: each
// has its entity id in its own domain, an area (except the house's two switches),
// and nothing a group has. A derivative sensor is a min/max with one member.
const OWN_FIELDS = {
  timer: ["helper", "name", "entity_id", "area_id", "duration"],
  input_boolean: ["helper", "name", "entity_id", "area_id", "icon"],
  template: ["helper", "name", "entity_id", "area_id", "state_template", "device_class"],
  schedule: ["helper", "name", "entity_id", "area_id", "periods"],
} as const;

function validateHelper(op: ChangeInput["op"], fields: Record<string, unknown>, scope?: ChangeInput["space"]): string | null {
  if (op === "update") {
    const only = (key: string) => Object.keys(fields).every((k) => k === key);
    return only("entities") || only("duration") || only("periods")
      ? null
      : "A helper update can only change its members, a timer's duration or a schedule's periods.";
  }
  if (!("helper" in fields)) return "A new helper needs a kind.";
  if (!("entity_id" in fields)) return "A new helper needs an entity id.";
  // The house's mode switches, its pause switch and its occupied sensors belong to no area.
  const entity = String(fields.entity_id);
  let scopedHouse = false;
  if (scope && typeof scope.labelId === "string" && scope.labelId && !scope.labelId.startsWith("new:")) {
    const ids = spaceIds(scope.labelId);
    scopedHouse =
      (fields.helper === "input_boolean" && [ids.away, ids.sleep, ids.guest, ids.pause].includes(entity)) ||
      (fields.helper === "group" && fields.group_type === "binary_sensor" && entity === ids.areasOccupied);
  }
  const house =
    (fields.helper === "input_boolean" && HOUSE_HELPER_IDS.includes(entity)) ||
    (fields.helper === "template" && entity === HOUSE_OCCUPIED_ID) ||
    (fields.helper === "group" && fields.group_type === "binary_sensor" && entity === HOUSE_AREAS_OCCUPIED_ID) ||
    scopedHouse;
  if (house && "area_id" in fields) return "The house's own helpers have no area.";
  // A light group of a floor or of the house gathers other groups and goes in no area.
  const floating = fields.helper === "group" && fields.group_type === "light";
  if (!house && !floating && !("area_id" in fields)) return "A new helper needs an area.";
  const domain = String(fields.entity_id).split(".")[0];
  const kind = fields.helper as string;
  if (kind === "timer" || kind === "input_boolean" || kind === "template" || kind === "schedule") {
    const stray = Object.keys(fields).find((k) => !(OWN_FIELDS[kind] as readonly string[]).includes(k));
    if (stray) return `"${stray}" can't be set on a ${kind.replace("_", " ")} helper.`;
    const wanted = kind === "template" ? "binary_sensor" : kind;
    if (domain !== wanted) return `A ${kind.replace("_", " ")} helper's entity id has to start with “${wanted}.”.`;
    if (kind === "timer" && !("duration" in fields)) return "A new timer needs a duration.";
    if (kind === "template" && !("state_template" in fields && "device_class" in fields)) return "A new template sensor needs its template and device class.";
    if (kind === "template" && (entity === HOUSE_OCCUPIED_ID) !== (fields.state_template === HOUSE_OCCUPIED_TEMPLATE))
      return "The house occupied sensor and its template go together.";
    if (kind === "schedule" && !("periods" in fields)) return "A new schedule needs its periods.";
    return null;
  }
  if ("duration" in fields || "icon" in fields || "state_template" in fields || "device_class" in fields || "periods" in fields)
    return "Only a timer, an input boolean, a template sensor or a schedule sets those.";
  if (!("entities" in fields)) return "A new helper needs members.";
  if (fields.helper === "derivative") {
    if ("group_type" in fields || "set_area_sensor" in fields) return "A derivative sensor has neither a group type nor sets the area's sensor.";
    if (domain !== "sensor") return "A derivative sensor's entity id has to start with “sensor.”.";
    const source = fields.entities as string[];
    if (source.length !== 1 || !source[0].startsWith("sensor.")) return "A derivative sensor has one sensor it derives from.";
    return null;
  }
  if (fields.helper === "group") {
    if (!("group_type" in fields)) return "A new group needs a group type.";
    if (domain !== fields.group_type) return `A ${String(fields.group_type)} group's entity id has to start with “${String(fields.group_type)}.”.`;
  } else {
    if ("group_type" in fields) return "Only a group has a group type.";
    if (domain !== "sensor") return "A min/max helper's entity id has to start with “sensor.”.";
  }
  if (!(fields.entities as string[]).every((m) => m.startsWith(`${domain}.`))) return `Its members have to be ${domain} entities.`;
  if ("set_area_sensor" in fields && fields.helper !== "min_max") return "Only a min/max sensor can be the area's temperature or humidity sensor.";
  return null;
}

// The current value of each field, as last read from Home Assistant: the
// "before" side of a change.
export function currentValues(h: Hierarchy, kind: ChangeKind, targetId: string, scope: CategoryScope | null): Record<string, unknown> | null {
  switch (kind) {
    case "entity": {
      const e = h.entities[targetId];
      if (!e) return null;
      return {
        new_entity_id: e.entityId,
        name: e.customName,
        icon: e.icon,
        area_id: e.ownAreaId,
        labels: e.labels,
        categories: e.categories,
        hidden_by: e.hiddenBy,
        disabled_by: e.disabledBy,
        device_class: e.deviceClassOverride,
      };
    }
    case "device": {
      const d = h.devices[targetId];
      return d ? { name_by_user: d.customName, area_id: d.areaId, labels: d.labels, disabled_by: d.disabledBy } : null;
    }
    case "area": {
      const a = h.areas[targetId];
      return a
        ? {
            name: a.name,
            floor_id: a.floorId,
            icon: a.icon,
            labels: a.labels,
            temperature_entity_id: a.temperatureEntityId,
            humidity_entity_id: a.humidityEntityId,
          }
        : null;
    }
    case "floor": {
      const f = h.floors.find((x) => x.id === targetId);
      return f ? { name: f.name, level: f.level, icon: f.icon } : null;
    }
    case "label": {
      const l = h.labels[targetId];
      return l ? { name: l.name, color: l.color, icon: l.icon, description: l.description } : null;
    }
    case "category": {
      const c = scope ? h.categories[scope].find((x) => x.id === targetId) : undefined;
      return c ? { name: c.name, icon: c.icon } : null;
    }
    case "helper": {
      const e = h.entities[targetId];
      return e ? { entities: e.members } : null;
    }
    // Blueprints and automations aren't in the registries; Taxis reads them
    // from Home Assistant on their own (server/changes/recipes.ts).
    case "blueprint":
    case "automation":
    case "script":
      return null;
  }
}

export function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    const plain = (v: unknown) => v === null || typeof v !== "object";
    // Lists of plain values are sets; a list of objects (an announce area) is compared in order.
    if (!a.every(plain) || !b.every(plain)) return a.every((v, i) => sameValue(v, b[i]));
    const x = [...a].sort();
    const y = [...b].sort();
    return x.every((v, i) => v === y[i]);
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] != null);
    const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] != null);
    return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
  }
  return (a ?? null) === (b ?? null);
}

// ---------------------------------------------------------------------------
// References: the ids a change points at (an area, a floor, labels, categories).
// ---------------------------------------------------------------------------

export type Ref = { kind: "area" | "floor" | "label" | "category"; id: string; scope?: CategoryScope };

// A labels change is "add these, remove those", measured against the labels the
// item had when the edit was first made (`before`). Applied that way to Home
// Assistant and to the preview, so labels added elsewhere in the meantime stay.
export type LabelDiff = { added: string[]; removed: string[] };

export function labelDiff(c: { before: Record<string, unknown>; after: Record<string, unknown> }): LabelDiff | null {
  if (!Array.isArray(c.after.labels)) return null;
  const was = Array.isArray(c.before.labels) ? (c.before.labels as string[]) : [];
  const want = c.after.labels as string[];
  return { added: want.filter((l) => !was.includes(l)), removed: was.filter((l) => !want.includes(l)) };
}

export function applyLabelDiff(current: string[], d: LabelDiff): string[] {
  return [...current.filter((l) => !d.removed.includes(l)), ...d.added.filter((l) => !current.includes(l))];
}

// What a change points at. Labels count only when the change adds them: a label
// an item merely keeps doesn't depend on the change.
export function refsOf(c: { before?: Record<string, unknown>; after: Record<string, unknown> }): Ref[] {
  const after = c.after;
  const out: Ref[] = [];
  if (typeof after.area_id === "string") out.push({ kind: "area", id: after.area_id });
  if (typeof after.floor_id === "string") out.push({ kind: "floor", id: after.floor_id });
  const spaceFloor = spaceFloorFromDescription(after.description);
  if (spaceFloor) out.push({ kind: "floor", id: spaceFloor });
  for (const l of labelDiff({ before: c.before ?? {}, after })?.added ?? []) out.push({ kind: "label", id: l });
  if (after.categories && typeof after.categories === "object") {
    for (const [scope, c] of Object.entries(after.categories)) if (typeof c === "string") out.push({ kind: "category", id: c, scope: scope as CategoryScope });
  }
  return out;
}

// The change without any reference to `id`: used when an item it points at
// leaves the list. Other fields of the change are kept.
export function stripRef(change: Change, ref: string): Record<string, unknown> {
  const after = { ...change.after };
  if (after.area_id === ref) delete after.area_id;
  if (after.floor_id === ref) delete after.floor_id;
  // Keep a Space placement hint if its pending floor is discarded. Apply will
  // reject the missing reference instead of silently creating an unplaced Space.
  if (Array.isArray(after.labels) && after.labels.includes(ref)) {
    after.labels = after.labels.filter((l) => l !== ref);
    if (sameValue(after.labels, change.before.labels)) delete after.labels;
  }
  if (after.categories && typeof after.categories === "object") {
    const cats = Object.fromEntries(Object.entries(after.categories).filter(([, c]) => c !== ref));
    if (Object.keys(cats).length) after.categories = cats;
    else delete after.categories;
  }
  return after;
}

function itemExists(h: Hierarchy, ref: Ref): boolean {
  switch (ref.kind) {
    case "area":
      return Boolean(h.areas[ref.id]);
    case "floor":
      return h.floors.some((f) => f.id === ref.id);
    case "label":
      return Boolean(h.labels[ref.id]);
    case "category":
      return Boolean(ref.scope && h.categories[ref.scope]?.some((c) => c.id === ref.id));
  }
}

// Null when every reference points at something that exists (in Home
// Assistant or as a creation in the list) and isn't set to be deleted.
function checkRefs(existing: Change[], h: Hierarchy, before: Record<string, unknown>, after: Record<string, unknown>): string | null {
  for (const ref of refsOf({ before, after })) {
    const sameItem = (c: Change) => c.kind === ref.kind && c.targetId === ref.id && (ref.kind !== "category" || c.scope === ref.scope);
    if (existing.some((c) => c.op === "delete" && sameItem(c))) return `That ${ref.kind} is set to be deleted in the list of changes.`;
    if (isTempId(ref.id) ? !existing.some((c) => c.op === "create" && sameItem(c)) : !itemExists(h, ref)) {
      return `That ${ref.kind} isn't in Home Assistant or in the list of changes.`;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Merging an edit into the list.
// ---------------------------------------------------------------------------

export type MergePlan =
  | { action: "insert"; change: Omit<Change, "id" | "createdAt"> }
  | { action: "replace"; id: number; after: Record<string, unknown>; before: Record<string, unknown> }
  | { action: "remove"; ids: number[] }
  | { action: "removeThenInsert"; ids: number[]; change: Omit<Change, "id" | "createdAt"> }
  | { action: "none"; reason: string };

export function planMerge(existing: Change[], input: ChangeInput, h: Hierarchy): MergePlan {
  const kind = input.kind;
  const scope = input.scope ?? null;
  const fields = input.fields ?? {};
  if (kind === "helper") return planHelper(existing, input, h);
  if (kind === "blueprint" || kind === "automation" || kind === "script") return planRecipePart(existing, input, h);

  if (input.op === "create") {
    const bad = checkRefs(existing, h, {}, fields);
    if (bad) return { action: "none", reason: bad };
    return { action: "insert", change: { kind, op: "create", targetId: "", scope, before: {}, after: { ...fields } } };
  }

  // The preview shows a pending rename under its new id; an edit made there
  // belongs to the change that renames it.
  let targetId = input.targetId!;
  if (kind === "entity") {
    const renamed = existing.find((c) => c.kind === "entity" && c.after.new_entity_id === targetId);
    if (renamed) targetId = renamed.targetId;
  }
  const sameTarget = existing.filter((c) => c.kind === kind && c.targetId === targetId && c.scope === scope);

  if (input.op === "delete") {
    // Deleting something only created in Taxis drops the creation (the store
    // also strips references to it from other changes).
    const created = sameTarget.find((c) => c.op === "create");
    if (created) return { action: "remove", ids: sameTarget.map((c) => c.id) };
    const current = currentValues(h, kind, targetId, scope);
    if (!current) return { action: "none", reason: `That ${kind} isn't in Home Assistant any more.` };
    // Deleting an item other changes point at would leave them pointing at
    // nothing once applied.
    const users = existing.filter((c) => !sameTarget.includes(c) && refsOf(c).some((r) => r.kind === kind && r.id === targetId));
    if (users.length) {
      return {
        action: "none",
        reason: `${users.length} change${users.length === 1 ? "" : "s"} in the list use${users.length === 1 ? "s" : ""} this ${kind}. Remove or change ${users.length === 1 ? "it" : "them"} first.`,
      };
    }
    return { action: "removeThenInsert", ids: sameTarget.map((c) => c.id), change: { kind, op: "delete", targetId, scope, before: current, after: {} } };
  }

  // Update.
  if (sameTarget.some((c) => c.op === "delete")) return { action: "none", reason: `That ${kind} is already set to be deleted.` };
  const created = sameTarget.find((c) => c.op === "create");
  if (created) {
    const bad = checkRefs(existing, h, {}, fields);
    if (bad) return { action: "none", reason: bad };
    return { action: "replace", id: created.id, after: { ...created.after, ...fields }, before: {} };
  }

  const current = currentValues(h, kind, targetId, scope);
  if (!current) return { action: "none", reason: `That ${kind} isn't in Home Assistant any more.` };
  const bad = checkRefs(existing, h, current, fields);
  if (bad) return { action: "none", reason: bad };
  const pending = sameTarget.find((c) => c.op === "update");
  // A field that is already pending keeps the value from when it was first
  // edited, so a second edit can't hide a change Home Assistant made since.
  const baseOf = (key: string) => (pending && key in pending.before ? pending.before[key] : current[key]);
  // An unread class compares equal to "unset" (sameValue), so it can't be a "before".
  if (kind === "entity" && "device_class" in fields && baseOf("device_class") === undefined) {
    return { action: "none", reason: "Taxis couldn't read the device class from Home Assistant. Refresh and try again." };
  }
  const after: Record<string, unknown> = { ...(pending?.after ?? {}), ...fields };
  const before: Record<string, unknown> = {};

  // Categories: only the scopes that actually change are kept, so Apply never
  // re-sends a scope the user didn't touch.
  if ("categories" in after) {
    const now = { ...((current.categories ?? {}) as Record<string, string | null>), ...((pending?.before.categories as object) ?? {}) } as Record<
      string,
      string | null | undefined
    >;
    const merged = { ...((pending?.after.categories as object) ?? {}), ...((fields.categories as object) ?? {}) } as Record<string, string | null>;
    const changed: Record<string, string | null> = {};
    const was: Record<string, string | null> = {};
    for (const [s, v] of Object.entries(merged)) {
      if ((v ?? null) !== (now[s] ?? null)) {
        changed[s] = v ?? null;
        was[s] = now[s] ?? null;
      }
    }
    if (Object.keys(changed).length) {
      after.categories = changed;
      before.categories = was;
    } else delete after.categories;
  }
  for (const key of Object.keys(after)) {
    if (key === "categories") continue;
    if (sameValue(after[key], baseOf(key))) delete after[key];
    else before[key] = baseOf(key);
  }

  if (kind === "entity" && typeof after.new_entity_id === "string") {
    const bad = checkRename(existing, h, targetId, after.new_entity_id);
    if (bad) return { action: "none", reason: bad };
  }

  // Home Assistant 2026.10 refuses an area of its own for a device's main entity
  // (one with no name of its own) until it has a name.
  if (kind === "entity" && h.entities[targetId]?.needsOwnName && ("area_id" in after || "name" in after)) {
    const name = "name" in after ? after.name : current.name;
    const area = "area_id" in after ? after.area_id : current.area_id;
    if (area && !name) {
      return {
        action: "none",
        reason: "Home Assistant only lets this entity have an area of its own once it has a name. Give it a name in the same edit, or move its device instead.",
      };
    }
  }

  if (Object.keys(after).length === 0) {
    return pending ? { action: "remove", ids: [pending.id] } : { action: "none", reason: "That's how it already is." };
  }
  if (pending) return { action: "replace", id: pending.id, after, before };
  return { action: "insert", change: { kind, op: "update", targetId, scope, before, after } };
}

const none = (reason: string): MergePlan => ({ action: "none", reason });

// Helpers: a creation is its own change, keyed by the entity id it will have
// (there is no temporary id: nothing points at a helper that isn't applied). An
// update replaces the members; a second edit of the same helper folds into the
// first and keeps the members as they were before either.
function planHelper(existing: Change[], input: ChangeInput, h: Hierarchy): MergePlan {
  const fields = input.fields ?? {};
  const members = (fields.entities ?? []) as string[];
  // A member may be a group the list creates (or a group it renames to that id):
  // a floor's light group is added beside the groups of its areas.
  const coming = (m: string) =>
    existing.some((c) => (c.kind === "helper" && c.op === "create" && c.after.entity_id === m) || (c.kind === "entity" && c.after.new_entity_id === m));
  const absent = members.find((m) => !h.entities[m] && !coming(m));
  if (absent) return none(`“${absent}” isn't in Home Assistant any more.`);
  if (input.op === "update" && "duration" in fields) return planTimerDuration(existing, input, h);
  if (input.op === "update" && "periods" in fields) return planSchedulePeriods(existing, input, h);

  if (input.op === "create") {
    const entityId = String(fields.entity_id);
    if (h.entities[entityId]) return none(`Home Assistant already has an entity “${entityId}”.`);
    if (existing.some((c) => c.kind === "helper" && c.op === "create" && c.after.entity_id === entityId))
      return none(`The list already creates “${entityId}”.`);
    if (existing.some((c) => c.kind === "entity" && c.after.new_entity_id === entityId))
      return none(`A change in the list already renames an entity to “${entityId}”.`);
    const bad = checkRefs(existing, h, {}, fields);
    if (bad) return none(bad);
    return { action: "insert", change: { kind: "helper", op: "create", targetId: entityId, scope: null, before: {}, after: { ...fields } } };
  }

  // The preview shows a pending rename under its new id; the helper is still
  // under the old one in Home Assistant.
  let targetId = input.targetId!;
  const renamed = existing.find((c) => c.kind === "entity" && c.after.new_entity_id === targetId);
  if (renamed) targetId = renamed.targetId;
  const e = h.entities[targetId];
  if (!e) return none("That helper isn't in Home Assistant any more.");
  if (e.platform !== "group") return none("Taxis only updates the members of a group.");
  if (!e.configEntryId) return none("This group isn't set up in the Home Assistant UI, so Taxis can't change its members.");
  const pending = existing.find((c) => c.kind === "helper" && c.op === "update" && c.targetId === targetId && "entities" in c.after);
  const base = pending ? ((pending.before.entities as string[] | undefined) ?? e.members) : e.members;
  if (sameValue(members, base)) return pending ? { action: "remove", ids: [pending.id] } : none("That's how it already is.");
  if (pending) return { action: "replace", id: pending.id, after: { entities: members }, before: { entities: base } };
  return { action: "insert", change: { kind: "helper", op: "update", targetId, scope: null, before: { entities: e.members }, after: { entities: members } } };
}

// A timer's duration: the one thing about a timer Taxis changes. What it was is
// not in the registries, so the update carries no "before"; Apply compares with
// Home Assistant itself.
function planTimerDuration(existing: Change[], input: ChangeInput, h: Hierarchy): MergePlan {
  const duration = (input.fields ?? {}).duration;
  const targetId = input.targetId!;
  const e = h.entities[targetId];
  if (!e) return none("That timer isn't in Home Assistant any more.");
  if (e.domain !== "timer") return none("Taxis only changes the duration of a timer.");
  if (!e.inRegistry) return none("This timer isn't set up in the Home Assistant UI, so Taxis can't change it.");
  const pending = existing.find((c) => c.kind === "helper" && c.op === "update" && c.targetId === targetId && "duration" in c.after);
  if (pending) return { action: "replace", id: pending.id, after: { duration }, before: {} };
  return { action: "insert", change: { kind: "helper", op: "update", targetId, scope: null, before: {}, after: { duration } } };
}

// A schedule's comfort periods: like a timer's duration, what they were is not
// in the registries, so the update carries no "before" and Apply writes them.
function planSchedulePeriods(existing: Change[], input: ChangeInput, h: Hierarchy): MergePlan {
  const periods = (input.fields ?? {}).periods;
  const targetId = input.targetId!;
  const e = h.entities[targetId];
  if (!e) return none("That schedule isn't in Home Assistant any more.");
  if (e.domain !== "schedule") return none("Taxis only changes the periods of a schedule.");
  if (!e.inRegistry) return none("This schedule isn't set up in the Home Assistant UI, so Taxis can't change it.");
  const pending = existing.find((c) => c.kind === "helper" && c.op === "update" && c.targetId === targetId && "periods" in c.after);
  if (pending) return { action: "replace", id: pending.id, after: { periods }, before: {} };
  return { action: "insert", change: { kind: "helper", op: "update", targetId, scope: null, before: {}, after: { periods } } };
}

// A blueprint, an automation or a script is keyed by its path or its id: adding it
// again replaces the first, so the list holds one of each. Nothing in the
// registries says whether Home Assistant has it already; Apply finds out and
// writes it either way.
function planRecipePart(existing: Change[], input: ChangeInput, h: Hierarchy): MergePlan {
  const fields = input.fields ?? {};
  const kind = input.kind as "blueprint" | "automation" | "script";
  const key = String(kind === "blueprint" ? fields.path : kind === "script" ? fields.script_id : fields.automation_id);
  // A house recipe belongs to no area.
  if (kind === "automation" && !fields.button_map && !fields.draft && !isHouseRecipe(fields.recipe)) {
    if (!h.areas[String(fields.area_id)] && !existing.some((c) => c.kind === "area" && c.op === "create" && c.targetId === fields.area_id))
      return none("That area isn't in Home Assistant any more.");
  }
  const same = existing.find((c) => c.kind === kind && c.targetId === key);
  if (same) return { action: "replace", id: same.id, after: { ...fields }, before: {} };
  return { action: "insert", change: { kind, op: input.op, targetId: key, scope: null, before: {}, after: { ...fields } } };
}

// Null when `newId` is a free id in the same domain.
function checkRename(existing: Change[], h: Hierarchy, targetId: string, newId: string): string | null {
  const domain = targetId.slice(0, targetId.indexOf("."));
  if (!newId.startsWith(`${domain}.`)) return `An entity id keeps its domain: it has to start with “${domain}.”.`;
  if (!h.entities[targetId]?.inRegistry) return "This entity has no unique id, so Home Assistant doesn't let it be renamed.";
  if (h.entities[newId]) return `Home Assistant already has an entity “${newId}”.`;
  if (existing.some((c) => c.kind === "helper" && c.op === "create" && c.after.entity_id === newId)) return `The list already creates a helper “${newId}”.`;
  const taken = existing.find((c) => c.kind === "entity" && c.targetId !== targetId && c.after.new_entity_id === newId);
  if (taken) return `Another change in the list already renames an entity to “${newId}”.`;
  // An id another rename frees only becomes free once that one is applied:
  // keep it simple and refuse it.
  if (existing.some((c) => c.kind === "entity" && c.targetId === newId && typeof c.after.new_entity_id === "string")) {
    return `“${newId}” is being renamed in the list; it isn't free until that's applied.`;
  }
  return null;
}
