import type {
  AutomationConfiguration,
  AutomationRun,
  AutomationRunOutcome,
  AutomationRunStep,
  AutomationRunSummary,
  AutomationTarget,
} from "../../shared/automation-explanation.ts";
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
const STATE_DOMAINS = new Set(["binary_sensor", "input_boolean", "light", "switch", "fan", "lock", "cover", "timer", "automation"]);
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

export function summarizeAutomationConfig(config: unknown, ctx: Projection): AutomationConfiguration | null {
  if (!isObj(config)) return null;
  const triggers = flattenTriggers(config).map((trigger) => ({
    kind: safe(triggerKind(trigger), SELECTOR, ctx) ?? "other",
    targets: readTargets(ctx, trigger.target, trigger).targets,
  }));
  const actions = configNodes(actionsOf(config)).flatMap((step) => {
    const service = safe(step.action ?? step.service, SELECTOR, ctx);
    return service?.includes(".") ? [{ service, targets: readTargets(ctx, step.target, step.data, step).targets }] : [];
  });
  const conditions = configNodes([...conditionsOf(config), ...actionsOf(config)]).flatMap((condition) => {
    const kind = safe(condition.condition, SELECTOR, ctx);
    if (!kind) return [];
    const targets = readTargets(ctx, condition.target, condition).targets;
    const entity = targets.length === 1 && targets[0].kind === "entity" ? ctx.h.entities[targets[0].id] : undefined;
    const numeric =
      kind === "numeric_state" && entity?.deviceClass && Object.hasOwn(NUMERIC_UNITS, entity.deviceClass) && !condition.value_template && !condition.attribute;
    return [
      {
        kind,
        targets,
        below: numeric ? number(condition.below) : null,
        above: numeric ? number(condition.above) : null,
        state: kind === "state" ? fixedState(condition.state) : null,
      },
    ];
  });
  return {
    blueprint: isObj(config.use_blueprint),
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
  const actual = fixedState(result.state);
  const wanted = fixedState(result.wanted_state);
  const state = plain && node.condition === "state" && entity && STATE_DOMAINS.has(entity.domain) && actual && wanted ? { actual, wanted } : null;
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
