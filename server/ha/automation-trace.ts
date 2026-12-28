import type {
  AutomationAction,
  AutomationCondition,
  AutomationConfiguration,
  AutomationRun,
  AutomationRunOutcome,
  AutomationRunStep,
  AutomationRunSummary,
  AutomationTarget,
  AutomationTrigger,
} from "../../shared/automation-explanation.ts";
import { RECIPE_KEYS } from "../../shared/blueprints/types.ts";
import { RECIPE_WORDS } from "../../shared/recipe-words.ts";
import { isLuxSensor, luxConditionMatches } from "../../shared/automation-explanation.ts";
import { actionsOf, asArr, conditionsOf, isObj, triggersOf, triggerKind, type Obj } from "../../shared/health/automation-scan.ts";
import type { Hierarchy } from "../../shared/types.ts";
import type { Read } from "./reader.ts";
import { isAutomationItemId, isTraceRunId } from "./trace-commands.ts";

type Projection = { h: Hierarchy; redact: (value: string) => string };
const MAX_RUNS = 20;
const MAX_LIST_SCAN = 1024;
const MAX_STEPS = 48;
const MAX_TRACE_PATHS = 256;
const MAX_TARGETS = 12;
const MAX_CONFIG_STEPS = 96;
const DEFAULT_REPORTED_ACTIONS = new Set([
  "homeassistant.turn_on",
  "homeassistant.turn_off",
  "homeassistant.toggle",
  "light.turn_on",
  "light.turn_off",
  "light.toggle",
  "switch.turn_on",
  "switch.turn_off",
  "switch.toggle",
  "timer.start",
  "timer.finish",
  "timer.pause",
  "timer.cancel",
]);
const NAME = /^[a-z0-9_]{1,64}$/;
const KEY = /^[a-zA-Z0-9_.-]{1,255}$/;
const SELECTOR = /^[a-z][a-z0-9_]{0,47}(?:\.[a-z][a-z0-9_]{0,47})?$/;
const TRACE_PATH =
  /^(?:trigger|condition|action)(?:\/(?:[0-9]{1,4}|condition|conditions|choose|default|then|else|sequence|if|repeat|while|until|parallel|entity_id|target)){0,16}$/;
const NUMERIC_UNITS: Record<string, string[]> = {
  illuminance: ["lx"],
  temperature: ["°C", "°F", "K"],
  humidity: ["%"],
  battery: ["%"],
  power: ["W", "kW", "MW"],
  energy: ["Wh", "kWh", "MWh"],
  voltage: ["V", "mV"],
  current: ["A", "mA"],
};
const STATES = new Set(["on", "off", "unknown", "unavailable", "idle", "active", "paused", "open", "closed", "locked", "unlocked"]);
const STATE_DOMAINS = new Set([
  "binary_sensor",
  "input_boolean",
  "input_select",
  "light",
  "switch",
  "fan",
  "lock",
  "cover",
  "timer",
  "automation",
  "event",
  "person",
  "device_tracker",
  "climate",
  "media_player",
  "vacuum",
  "alarm_control_panel",
]);
// A short value of up to four words or small numbers: "on", "Single press",
// "button_1_long". Longer, mixed or punctuated text is not shown.
const WORD = /^(?=.{1,32}$)(?:[A-Za-z]{1,16}|\d{1,4})(?:[ _-](?:[A-Za-z]{1,16}|\d{1,4})){0,3}$/;
const EVENT_TYPE = /^(?=.{1,48}$)[a-z]{1,16}(?:[._](?:[a-z]{1,16}|\d{1,4})){0,5}$/;
const SECRET_NAME = /token|key|secret|password|code/;
const CLOCK = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const TARGET_KINDS = ["entity", "device", "area", "floor", "label"] as const;
const CONFIG_FIELDS = ["condition", "conditions", "choose", "default", "then", "else", "sequence", "if", "repeat", "while", "until", "parallel"] as const;

const object = (value: unknown): Obj => (isObj(value) ? value : {});
const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const fixedState = (value: unknown): string | null => (typeof value === "string" && STATES.has(value) ? value : null);
const safe = (value: unknown, pattern: RegExp, ctx: Projection): string | null =>
  typeof value === "string" && pattern.test(value) && ctx.redact(value) === value ? value : null;

export function automationItemId(read: Read, entityId: string): string | null {
  // Home Assistant publishes the automation config ID on its own state.
  const state = read.raw.states.find((item) => item.entity_id === entityId);
  const itemId = state?.attributes?.id;
  if (!isAutomationItemId(itemId)) return null;
  return read.raw.states.some((item) => item.entity_id !== entityId && item.entity_id.startsWith("automation.") && item.attributes?.id === itemId)
    ? null
    : itemId;
}

function isKnownTarget(ctx: Projection, kind: AutomationTarget["kind"], id: string): boolean {
  const { h } = ctx;
  if (kind === "floor") return h.floors.some((floor) => floor.id === id);
  return Object.hasOwn({ entity: h.entities, device: h.devices, area: h.areas, label: h.labels }[kind], id);
}

function readTargets(ctx: Projection, ...sources: unknown[]): { targets: AutomationTarget[]; other: boolean } {
  const targets: AutomationTarget[] = [];
  let other = false;
  for (const kind of TARGET_KINDS) {
    const key = `${kind}_id`;
    const source = sources.find((value) => isObj(value) && Object.hasOwn(value, key));
    const raw = object(source)[key];
    const values =
      typeof raw === "string"
        ? raw
            .slice(0, 4096)
            .split(",")
            .map((id) => id.trim())
        : asArr(raw);
    if (values.length > MAX_TARGETS || (typeof raw === "string" && raw.length > 4096)) other = true;
    for (const value of values.slice(0, MAX_TARGETS)) {
      const id = safe(value, KEY, ctx);
      if (!id || !isKnownTarget(ctx, kind, id) || targets.length === MAX_TARGETS) other = true;
      else if (!targets.some((target) => target.kind === kind && target.id === id)) targets.push({ kind, id });
    }
  }
  return { targets, other };
}

function configurationChildren(value: Obj): unknown[] {
  return CONFIG_FIELDS.flatMap((field) => (typeof value[field] === "object" ? asArr(value[field]).slice(0, MAX_CONFIG_STEPS) : []));
}

function configNodes(value: unknown[]): Obj[] {
  const nodes: Obj[] = [];
  const visit = (items: unknown[], depth: number) => {
    if (depth > 12) return;
    for (const item of items.slice(0, MAX_CONFIG_STEPS)) {
      if (nodes.length === MAX_CONFIG_STEPS) break;
      if (!isObj(item)) continue;
      nodes.push(item);
      visit(configurationChildren(item), depth + 1);
    }
  };
  visit(value, 0);
  return nodes;
}

function flattenTriggers(config: unknown): Obj[] {
  const flattened: Obj[] = [];
  const visit = (items: Obj[], depth: number) => {
    if (depth > 8) return;
    for (const trigger of items.slice(0, MAX_CONFIG_STEPS)) {
      if (flattened.length === MAX_CONFIG_STEPS) break;
      if (Array.isArray(trigger.triggers)) visit(triggersOf(trigger), depth + 1);
      else flattened.push(trigger);
    }
  };
  visit(triggersOf(config), 0);
  return flattened;
}

const templated = (value: unknown): boolean =>
  typeof value === "string" ? value.includes("{{") || value.includes("{%") : Array.isArray(value) && value.some(templated);

const attributeName = (value: unknown, ctx: Projection): string | null => {
  const name = safe(value, WORD, ctx);
  return name && /^[a-z_]+$/.test(name) && !SECRET_NAME.test(name) ? name : null;
};

// The values of a from/to/state field; `hidden` when one of them is not shown.
function words(value: unknown, ctx: Projection): { values: string[]; hidden: boolean } {
  const raw = asArr(value).slice(0, MAX_TARGETS);
  const values = raw.flatMap((item) => safe(typeof item === "number" ? String(item) : item, WORD, ctx) ?? []);
  return { values, hidden: values.length !== raw.length };
}

// Seconds, from "00:05:00", 300 or { minutes: 5 }. A template gives null.
function seconds(value: unknown): number | null {
  if (typeof value === "number") return number(value);
  if (typeof value === "string") {
    const match = /^(-)?(\d{1,3}):([0-5]\d)(?::([0-5]\d))?$/.exec(value);
    return match ? (match[1] ? -1 : 1) * (Number(match[2]) * 3600 + Number(match[3]) * 60 + Number(match[4] ?? 0)) : null;
  }
  if (!isObj(value)) return null;
  let total = 0;
  for (const [unit, size] of Object.entries({ days: 86400, hours: 3600, minutes: 60, seconds: 1, milliseconds: 0.001 })) {
    if (value[unit] === undefined) continue;
    const amount = number(Number(value[unit]));
    if (amount === null) return null;
    total += amount * size;
  }
  return total;
}

const clock = (value: unknown): string | null => {
  const match = typeof value === "string" ? CLOCK.exec(value) : null;
  return match ? `${match[1].padStart(2, "0")}:${match[2]}${match[3] && match[3] !== "00" ? `:${match[3]}` : ""}` : null;
};

const knownEntity = (value: unknown, ctx: Projection): string | null => {
  const id = safe(value, KEY, ctx);
  return id && Object.hasOwn(ctx.h.entities, id) ? id : null;
};

// Numbers, or the known entity a limit is read from.
function limits(node: Obj, ctx: Projection) {
  const out: { above?: number; below?: number; aboveOf?: string; belowOf?: string } = {};
  for (const side of ["above", "below"] as const) {
    const value = number(node[side]);
    const of = knownEntity(node[side], ctx);
    if (value !== null) out[side] = value;
    else if (of) out[`${side}Of`] = of;
  }
  return out;
}

function summarizeTrigger(trigger: Obj, ctx: Projection): AutomationTrigger {
  const kind = safe(triggerKind(trigger), SELECTOR, ctx) ?? "other";
  const out: AutomationTrigger = { kind, targets: readTargets(ctx, trigger.target, trigger).targets };
  for (const side of ["from", "to"] as const) {
    if (trigger[side] === undefined || trigger[side] === null) continue;
    if (templated(trigger[side])) out.template = true;
    const read = words(trigger[side], ctx);
    if (read.values.length) out[side] = read.values;
    if (read.hidden && !templated(trigger[side])) out.hidden = true;
  }
  const attribute = attributeName(trigger.attribute, ctx);
  if (attribute) out.attribute = attribute;
  else if (trigger.attribute) out.hidden = true;
  const held = seconds(trigger.for);
  if (held) out.for = held;
  else if (templated(trigger.for)) out.template = true;
  if (trigger.value_template) out.template = true;
  if (kind === "numeric_state") Object.assign(out, limits(trigger, ctx));
  if (kind === "time") {
    const times = asArr(trigger.at).slice(0, MAX_TARGETS);
    const at = times.flatMap((value) => clock(value) ?? []);
    if (at.length) out.at = at;
    out.targets = times.flatMap((value) => {
      const id = knownEntity(value, ctx);
      return id ? [{ kind: "entity" as const, id }] : [];
    });
    if (at.length + out.targets.length !== times.length) out.hidden = true;
  }
  const event = trigger.event;
  if (event === "sunrise" || event === "sunset" || event === "start" || event === "shutdown" || event === "enter" || event === "leave") out.event = event;
  const offset = seconds(trigger.offset);
  if (offset) out.offset = offset;
  if (kind === "event") {
    const types = asArr(trigger.event_type);
    const eventType = safe(types.length === 1 ? types[0] : null, EVENT_TYPE, ctx);
    if (eventType) out.eventType = eventType;
    else out.hidden = true;
    const data = object(trigger.event_data);
    const value = safe(data.command ?? data.subtype ?? data.type, WORD, ctx);
    if (value) out.value = value;
  }
  if (kind === "device") {
    const type = safe(trigger.type, WORD, ctx);
    const subtype = safe(trigger.subtype, WORD, ctx);
    if (type) out.type = type;
    if (subtype) out.subtype = subtype;
  }
  const zone = knownEntity(trigger.zone, ctx);
  if (zone) out.zone = zone;
  return out;
}

const enabled = (node: unknown) => !isObj(node) || node.enabled !== false;

// `flat` while an "and" adds nothing: at the top, not inside an "or" or a "not".
function summarizeConditions(list: unknown[], ctx: Projection, depth = 0, flat = true): AutomationCondition[] {
  if (depth > 4) return [];
  return list
    .slice(0, MAX_CONFIG_STEPS)
    .filter(enabled)
    .flatMap((node): AutomationCondition[] => {
      const empty = { targets: [], below: null, above: null, state: null };
      // The shorthand: a template as a string.
      if (typeof node === "string") return [{ ...empty, kind: "template", template: true }];
      if (!isObj(node)) return [];
      const shorthand = (["and", "or", "not"] as const).find((key) => Object.hasOwn(node, key));
      const kind = shorthand ?? (templated(node.condition) ? "template" : safe(node.condition, SELECTOR, ctx));
      if (!kind) return [{ ...empty, kind: "other", hidden: true }];
      if (kind === "and" || kind === "or" || kind === "not") {
        const inside = flat && kind === "and";
        const children = summarizeConditions(asArr(node[shorthand ?? "conditions"]), ctx, depth + 1, inside);
        return inside ? children : [{ ...empty, kind, children }];
      }
      const targets = readTargets(ctx, node.target, node).targets;
      const entity = targets.length === 1 && targets[0].kind === "entity" ? ctx.h.entities[targets[0].id] : undefined;
      const numeric = kind === "numeric_state" && !node.value_template;
      const limit = numeric ? limits(node, ctx) : {};
      const out: AutomationCondition = { kind, targets, below: limit.below ?? null, above: limit.above ?? null, state: null };
      if (limit.aboveOf) out.aboveOf = limit.aboveOf;
      if (limit.belowOf) out.belowOf = limit.belowOf;
      if (node.value_template || kind === "template") out.template = true;
      const attribute = attributeName(node.attribute, ctx);
      if (attribute) out.attribute = attribute;
      else if (node.attribute) out.hidden = true;
      if (kind === "state") {
        // Free text states (a sensor's) stay hidden unless they are the fixed ones.
        const open = Boolean(entity && (STATE_DOMAINS.has(entity.domain) || attribute));
        // A value of an attribute that may not be named is not shown either.
        const read =
          node.attribute && !attribute
            ? { values: [], hidden: true }
            : open
              ? words(node.state, ctx)
              : { values: asArr(node.state).flatMap((v) => fixedState(v) ?? []), hidden: false };
        out.state = read.values.length === 1 ? read.values[0] : null;
        if (read.values.length > 1) out.states = read.values;
        if (templated(node.state)) out.template = true;
        else if (read.values.length !== asArr(node.state).length) out.hidden = true;
      }
      const held = seconds(node.for);
      if (held) out.for = held;
      if (kind === "time" || kind === "sun") {
        for (const side of ["after", "before"] as const) {
          const value = node[side];
          const text = kind === "sun" ? (value === "sunrise" || value === "sunset" ? value : null) : (clock(value) ?? knownEntity(value, ctx));
          if (text) out[side] = text;
          else if (value !== undefined) out.hidden = true;
          const offset = seconds(node[`${side}_offset`]);
          if (offset) out[`${side}Offset`] = offset;
        }
        const weekdays = asArr(node.weekday).filter((day): day is string => WEEKDAYS.includes(day as string));
        if (weekdays.length) out.weekdays = weekdays;
      }
      const zone = knownEntity(node.zone, ctx);
      if (zone) out.zone = zone;
      if (kind === "device") {
        const type = safe(node.type, WORD, ctx);
        if (type) out.type = type;
      }
      return [out];
    });
}

// The service calls, in order, with whether each one always happens.
function summarizeActions(list: unknown[], ctx: Projection): AutomationAction[] {
  const out: AutomationAction[] = [];
  let waited = false;
  let visited = 0;
  const walk = (steps: unknown, branch: boolean, depth: number) => {
    if (depth > 12) return;
    let conditional = branch;
    for (const step of asArr(steps)) {
      if (++visited > MAX_CONFIG_STEPS * 2 || out.length > MAX_CONFIG_STEPS) return;
      if (!isObj(step) || step.enabled === false) continue;
      if (step.condition !== undefined || (["and", "or", "not"] as const).some((key) => Object.hasOwn(step, key))) {
        conditional = true;
        continue;
      }
      if (step.delay !== undefined || step.wait_template !== undefined || step.wait_for_trigger !== undefined) {
        waited = true;
        continue;
      }
      if (step.sequence !== undefined) walk(step.sequence, conditional, depth + 1);
      if (step.parallel !== undefined) walk(step.parallel, conditional, depth + 1);
      if (step.choose !== undefined) {
        for (const choice of asArr(step.choose)) walk(object(choice).sequence, true, depth + 1);
        walk(step.default, true, depth + 1);
      }
      if (step.if !== undefined) {
        walk(step.then, true, depth + 1);
        walk(step.else, true, depth + 1);
      }
      if (step.repeat !== undefined) walk(object(step.repeat).sequence, true, depth + 1);

      const raw = step.action ?? step.service ?? step.service_template;
      let service = templated(raw) ? "template" : safe(raw, SELECTOR, ctx);
      // The shorthand of a scene, and the device actions the editor writes.
      if (!service && typeof step.scene === "string") service = "scene.turn_on";
      if (!service && step.device_id && typeof step.domain === "string" && typeof step.type === "string")
        service = safe(`${step.domain}.${step.type}`, SELECTOR, ctx);
      if (!service || (service !== "template" && !service.includes("."))) continue;
      const sources = [step.target, step.data, step, ...(typeof step.scene === "string" ? [{ entity_id: step.scene }] : [])];
      const { targets, other } = readTargets(ctx, ...sources);
      const named = sources.map((source) => object(source).entity_id).find((value) => value !== undefined);
      const all = asArr(named).includes("all");
      const template =
        service === "template" ||
        sources.slice(0, 3).some((source) => TARGET_KINDS.some((kind) => templated(object(source)[`${kind}_id`]))) ||
        templated(step.target);
      out.push({
        service,
        targets,
        ...(conditional ? { branch: true as const } : {}),
        ...(waited ? { waits: true as const } : {}),
        ...(all ? { all: true as const } : {}),
        ...(template ? { template: true as const } : {}),
        ...(other && !all ? { other: true as const } : {}),
      });
      waited = false;
    }
  };
  walk(list, false, 0);
  return out;
}

// The known entities and areas a blueprint's inputs name.
function inputTargets(input: unknown, ctx: Projection): AutomationTarget[] {
  const found = new Map<string, AutomationTarget>();
  let visited = 0;
  const visit = (value: unknown, depth: number) => {
    if (depth > 8 || ++visited > 512 || found.size >= MAX_TARGETS) return;
    if (typeof value === "string") {
      const id = safe(value, KEY, ctx);
      if (id && Object.hasOwn(ctx.h.entities, id)) found.set(id, { kind: "entity", id });
      else if (id && Object.hasOwn(ctx.h.areas, id)) found.set(id, { kind: "area", id });
    } else if (value && typeof value === "object") for (const item of Object.values(value)) visit(item, depth + 1);
  };
  visit(input, 0);
  return [...found.values()];
}

export function summarizeAutomationConfig(config: unknown, ctx: Projection): AutomationConfiguration | null {
  if (!isObj(config)) return null;
  const triggers = flattenTriggers(config)
    .filter(enabled)
    .map((trigger) => summarizeTrigger(trigger, ctx));
  const actions = summarizeActions(actionsOf(config), ctx);
  const conditions = summarizeConditions(conditionsOf(config), ctx);
  const blueprint = isObj(config.use_blueprint) ? config.use_blueprint : null;
  const path = safe(blueprint?.path, /^[a-z0-9_/-]{1,120}\.yaml$/, ctx);
  const blueprintName = path?.split("/").at(-1)!.slice(0, -".yaml".length).replaceAll(/[_-]/g, " ");
  const blueprintTargets = blueprint ? inputTargets(blueprint.input, ctx) : [];
  const recipe = RECIPE_KEYS.find((key) => path === `taxis/${key}.yaml`);
  const recipeTargets = recipe
    ? inputTargets(
        RECIPE_WORDS[recipe].inputs.map((key) => object(blueprint?.input)[key]),
        ctx,
      )
    : [];
  return {
    ...(recipe ? { recipe } : {}),
    ...(recipeTargets.length ? { recipeTargets } : {}),
    blueprint: Boolean(blueprint),
    ...(blueprintName && blueprintName.length <= 64 ? { blueprintName } : {}),
    ...(blueprintTargets.length ? { blueprintTargets } : {}),
    triggers: triggers.slice(0, 16),
    actions: actions.slice(0, 16),
    conditions: conditions.slice(0, 16),
    limited: [triggers, actions, conditions].some((items) => items.length > 16),
  };
}

function time(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T[\d:.+-]{8,32}Z?$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function outcome(raw: Obj): AutomationRunOutcome {
  if (raw.not_triggered === true) return "not_triggered";
  if (typeof raw.error === "string" && raw.error) return "error";
  switch (raw.script_execution) {
    case "failed_conditions":
      return "condition_failed";
    case "failed_single":
    case "failed_max_runs":
      return "busy";
    case "disallowed_recursion_detected":
    case "aborted":
      return "aborted";
    case "finished":
    case "error":
    case "cancelled":
    case "not_triggered":
      return raw.script_execution;
    default:
      return raw.state === "running" ? "running" : "unknown";
  }
}

function runSummary(raw: unknown, itemId: string): AutomationRunSummary | null {
  if (!isObj(raw) || raw.domain !== "automation" || raw.item_id !== itemId || !isTraceRunId(raw.run_id)) return null;
  const timestamp = object(raw.timestamp);
  const startedAt = time(timestamp.start);
  return startedAt ? { id: raw.run_id, startedAt, finishedAt: time(timestamp.finish), outcome: outcome(raw) } : null;
}

export function summarizeRetainedRuns(raw: unknown, itemId: string, ctx: Projection): AutomationRunSummary[] | null {
  if (!Array.isArray(raw)) return null;
  const runs = new Map<string, AutomationRunSummary>();
  for (const row of [...raw.slice(0, MAX_LIST_SCAN / 2), ...raw.slice(Math.max(MAX_LIST_SCAN / 2, raw.length - MAX_LIST_SCAN / 2))]) {
    const run = runSummary(row, itemId);
    if (run && ctx.redact(run.id) === run.id) runs.set(run.id, run);
  }
  const latest = [...runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const actual = latest.filter((run) => run.outcome !== "not_triggered").slice(0, MAX_RUNS);
  return [...actual, ...latest.filter((run) => run.outcome === "not_triggered").slice(0, MAX_RUNS - actual.length)];
}

function nodeAtPath(config: unknown, parts: string[]): Obj {
  const [section, ...path] = parts;
  let node: unknown = section === "trigger" ? flattenTriggers(config) : section === "condition" ? conditionsOf(config) : actionsOf(config);
  for (const [index, part] of path.entries()) {
    if (/^\d+$/.test(part)) node = asArr(node)[Number(part)];
    else if (part !== "condition" || path[index - 1] !== "if") node = object(node)[part] ?? (part === "sequence" ? node : undefined);
  }
  return object(node);
}

function conditionStep(ctx: Projection, path: string, at: string, config: unknown, result: Obj, error: boolean): AutomationRunStep | null {
  const parts = path.split("/");
  const entityIndex = parts.at(-2) === "entity_id" ? Number(parts.at(-1)) : null;
  const node = nodeAtPath(config, entityIndex === null ? parts : parts.slice(0, -2));
  if (typeof node.condition !== "string" && parts[0] !== "condition") return null;
  if (typeof result.result !== "boolean" && !error) return null;
  const candidates = asArr(node.entity_id);
  const entityId = safe(entityIndex === null ? (candidates.length === 1 ? candidates[0] : null) : candidates[entityIndex], KEY, ctx);
  const entity = entityId && Object.hasOwn(ctx.h.entities, entityId) ? ctx.h.entities[entityId] : null;
  const units = entity?.deviceClass && Object.hasOwn(NUMERIC_UNITS, entity.deviceClass) ? NUMERIC_UNITS[entity.deviceClass] : [];
  const value = number(result.state);
  const below = number(node.below);
  const above = number(node.above);
  const plain = !node.attribute && !node.value_template && !error;
  const literalThresholds = (node.below == null || below !== null) && (node.above == null || above !== null);
  const reading =
    plain &&
    (node.condition === "numeric_state" || node.condition === "sensor.is_value") &&
    units.length &&
    value !== null &&
    literalThresholds &&
    (below !== null || above !== null) &&
    (result.wanted_state_below === undefined || result.wanted_state_below === below) &&
    (result.wanted_state_above === undefined || result.wanted_state_above === above)
      ? { value, above, below, unit: units.length === 1 && entity?.unit === units[0] ? entity.unit : null }
      : null;
  const attribute = node.attribute ? attributeName(node.attribute, ctx) : null;
  const shown = (v: unknown) =>
    entity && (STATE_DOMAINS.has(entity.domain) || attribute) ? safe(attribute && typeof v === "number" ? String(v) : v, WORD, ctx) : null;
  const actual = shown(result.state);
  const wanted = shown(result.wanted_state);
  const state =
    !node.value_template && !error && node.condition === "state" && (!node.attribute || attribute) && actual && wanted
      ? { actual, wanted, ...(attribute ? { attribute } : {}) }
      : null;
  const canCompareLux =
    node.condition === "numeric_state" &&
    node.attribute == null &&
    node.value_template == null &&
    candidates.length === 1 &&
    isLuxSensor(entity ?? undefined) &&
    reading?.unit === "lx" &&
    luxConditionMatches(reading.value, reading) === result.result;
  return {
    at,
    path,
    kind: "condition",
    passed: typeof result.result === "boolean" ? result.result : null,
    error,
    entityId: entity?.entityId ?? null,
    reading,
    state,
    ...(canCompareLux ? { canCompareLux: true } : {}),
  };
}

function readStep(ctx: Projection, path: string, raw: Obj, config: unknown, run: AutomationRunSummary): AutomationRunStep | null {
  const at = time(raw.timestamp);
  if (!at || raw.path !== path) return null;
  const parts = path.split("/");
  const result = object(raw.result);
  const error = Boolean(raw.error) || Boolean(Array.isArray(raw.template_errors) && raw.template_errors.length);
  if (parts[0] === "trigger" && parts.length <= 2) {
    const node = parts.length === 2 ? nodeAtPath(config, parts) : {};
    return {
      at,
      path,
      kind: "trigger",
      fired: run.outcome !== "not_triggered",
      trigger: safe(triggerKind(node), SELECTOR, ctx),
      targets: readTargets(ctx, node.target, node).targets,
    };
  }
  const params = object(result.params);
  const domain = safe(params.domain, NAME, ctx);
  const action = safe(params.service, NAME, ctx);
  if (parts[0] === "action" && domain && action) {
    const node = nodeAtPath(config, parts);
    const service = `${domain}.${action}`;
    const permitted = ctx.redact(service) === service && (node.action === service || node.service === service || DEFAULT_REPORTED_ACTIONS.has(service));
    if (!permitted) return null;
    const { targets, other } = readTargets(ctx, params.target, params.service_data);
    return { at, path, kind: "action", service, targets, otherTargets: other, status: error ? "error" : run.outcome === "finished" ? "sent" : "attempted" };
  }
  const choice = result.choice;
  if (
    parts[0] === "action" &&
    !error &&
    (choice === "default" || choice === "then" || choice === "else" || (typeof choice === "number" && Number.isInteger(choice) && choice >= 0 && choice < 1000))
  ) {
    return { at, path, kind: "branch", branch: choice };
  }
  return conditionStep(ctx, path, at, config, result, error);
}

function coalesceSingleEntityConditions(steps: AutomationRunStep[]): AutomationRunStep[] {
  type Condition = Extract<AutomationRunStep, { kind: "condition" }>;
  const conditions = new Map<string, Condition[]>();
  const redundant = new Set<Condition>();
  for (const step of steps) {
    if (step.kind !== "condition") continue;
    const occurrences = conditions.get(step.path) ?? [];
    occurrences.push(step);
    conditions.set(step.path, occurrences);
  }
  for (const [path, parents] of conditions) {
    const children = conditions.get(`${path}/entity_id/0`);
    if (!children || parents.length !== children.length) continue;
    for (const [index, parent] of parents.entries()) {
      const child = children[index];
      const nextParent = parents[index + 1];
      // Only a single-target condition has an entity on its parent trace step.
      // In a loop, keep every matched occurrence and retain ambiguous pairs.
      if (
        parent.entityId &&
        parent.entityId === child.entityId &&
        parent.passed === child.passed &&
        !parent.error &&
        !child.error &&
        !parent.reading &&
        !parent.state &&
        parent.at <= child.at &&
        (!nextParent || child.at <= nextParent.at)
      )
        redundant.add(parent);
    }
  }
  return steps.filter((step) => step.kind !== "condition" || !redundant.has(step));
}

function lightingTargetArea(config: unknown, ctx: Projection): string | undefined {
  const actions = configNodes(actionsOf(config));
  if (actions.length >= MAX_CONFIG_STEPS) return undefined;
  const areas = new Set<string>();
  const { h } = ctx;
  for (const step of actions) {
    const service = step.action ?? step.service;
    if (service !== "light.turn_on" && service !== "light.turn_off" && service !== "light.toggle") continue;
    const { targets, other } = readTargets(ctx, step.target, step.data, step);
    if (!targets.length || other || (Object.hasOwn(step, "target") && !isObj(step.target))) return undefined;
    for (const target of targets) {
      const areaId =
        target.kind === "area" ? target.id : target.kind === "entity" && h.entities[target.id]?.domain === "light" ? h.entities[target.id].areaId : null;
      if (!areaId || !Object.hasOwn(h.areas, areaId) || ctx.redact(areaId) !== areaId) return undefined;
      areas.add(areaId);
    }
  }
  return areas.size === 1 ? [...areas][0] : undefined;
}

export function explainRetainedRun(raw: unknown, itemId: string, runId: string, ctx: Projection): AutomationRun | null {
  const summary = runSummary(raw, itemId);
  if (!summary || summary.id !== runId || !isObj(raw) || !isObj(raw.trace) || ctx.redact(runId) !== runId || ctx.redact(itemId) !== itemId) return null;
  const paths = Object.keys(raw.trace);
  const steps: AutomationRunStep[] = [];
  let origin: AutomationRun["origin"] = "unknown";
  let limited = paths.length > MAX_TRACE_PATHS;
  for (const path of paths.slice(0, MAX_TRACE_PATHS)) {
    const records = raw.trace[path];
    if (!TRACE_PATH.test(path) || !Array.isArray(records)) {
      limited = true;
      continue;
    }
    if (records.length > MAX_STEPS) limited = true;
    const bounded = records.slice(0, MAX_STEPS);
    for (const record of bounded) {
      const step = isObj(record) ? readStep(ctx, path, record, raw.config, summary) : null;
      if (step) {
        if (
          step.kind === "condition" &&
          step.canCompareLux &&
          (records.length > MAX_STEPS || bounded.filter((item) => isObj(item) && time(item.timestamp) === step.at).length > 1)
        )
          delete step.canCompareLux;
        steps.push(step);
      } else limited = true;
      if (step?.kind === "trigger" && summary.outcome !== "not_triggered") {
        if (path !== "trigger") origin = "configured";
        else if (origin === "unknown" && raw.trigger == null) origin = "manual_or_service";
      }
    }
  }
  steps.sort((a, b) => a.at.localeCompare(b.at));
  const observations = coalesceSingleEntityConditions(steps);
  const lightingAreaId = observations.some((step) => step.kind === "condition" && step.canCompareLux) ? lightingTargetArea(raw.config, ctx) : undefined;
  return {
    ...summary,
    origin,
    steps: observations.slice(0, MAX_STEPS),
    limited: limited || observations.length > MAX_STEPS,
    ...(lightingAreaId ? { lightingAreaId } : {}),
    homeAssistantPath: `/config/automation/trace/${encodeURIComponent(itemId)}?run_id=${encodeURIComponent(runId)}`,
  };
}
