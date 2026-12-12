import { normalizeTrigger } from "../../shared/button-match.ts";
import { buttonRecord, type ButtonControl, type ButtonEventTypeIssue } from "../../shared/buttons.ts";
import type { Hierarchy } from "../../shared/types.ts";
import type { RawState } from "../model/hierarchy.ts";
import { list } from "./analysis-conditions.ts";
import type { ButtonEvidence } from "./discovery.ts";

const PRESS_TYPE = /^[\p{L}\p{N}][\p{L}\p{N} _-]{0,47}$/u;
const EVENT_ID = /^event\.[a-z0-9_]{1,128}$/;
const AUTOMATION_ID = /^[a-zA-Z0-9_-]{1,255}$/;
const AUTOMATION_ENTITY = /^automation\.[a-z0-9_]{1,128}$/;
const MAX_VALUES = 24;
const MAX_FILTERS = 80;
const MAX_ISSUES_PER_CONTROL = 20;
const NO_LAST_TYPE = new Set(["", "unknown", "unavailable", "none", "null"]);

const enabled = (record: Record<string, unknown>) => record.enabled === undefined || record.enabled === true;
const directEventEntity = (value: unknown) => {
  const ids = list(value);
  return ids.length === 1 && typeof ids[0] === "string" && EVENT_ID.test(ids[0]) ? ids[0] : null;
};

function literalTypes(value: unknown): string[] | null {
  const values = list(value);
  return values.length && values.length <= MAX_VALUES && values.every((item) => typeof item === "string" && item.trim() === item && PRESS_TYPE.test(item))
    ? [...new Set(values as string[])]
    : null;
}

function unsupported(values: string[] | null, advertised: ReadonlySet<string>): string[] {
  // A positive list can still match if even one advertised value is present.
  return values && values.every((type) => !advertised.has(type)) ? values : [];
}

type EventTrigger = { source: string; typeFilter: string[] | null; plain: boolean; id: string | null };
function readEventTrigger(raw: unknown): EventTrigger | null {
  if (!buttonRecord(raw) || !enabled(raw) || raw.for !== undefined || raw.variables !== undefined) return null;
  if (raw.trigger !== undefined && raw.platform !== undefined && raw.trigger !== raw.platform) return null;
  const trigger = normalizeTrigger(raw);
  if (!trigger) return null;
  const id = typeof raw.id === "string" && AUTOMATION_ID.test(raw.id) ? raw.id : null;
  if (trigger.platform === "state") {
    const source = directEventEntity(trigger.entity_id);
    if (!source || trigger.not_to !== undefined) return null;
    if ([trigger.from, trigger.not_from].some((value) => value !== undefined && !literalTypes(value))) return null;
    if (trigger.attribute === undefined && trigger.to === undefined) return { source, typeFilter: null, plain: true, id };
    const filter = trigger.attribute === "event_type" ? literalTypes(trigger.to) : null;
    return filter ? { source, typeFilter: filter, plain: false, id } : null;
  }
  if (trigger.platform !== "event.received" || !buttonRecord(trigger.target) || !buttonRecord(trigger.options)) return null;
  if (Object.keys(trigger.target).some((key) => key !== "entity_id")) return null;
  const source = directEventEntity(trigger.target.entity_id);
  const filter = literalTypes(trigger.options.event_type);
  return source && filter ? { source, typeFilter: filter, plain: false, id } : null;
}

function conditionsFor(config: Record<string, unknown>, triggers: EventTrigger[], advertised: Map<string, Set<string>>) {
  const found = new Map<string, Set<string>>();
  const actions = (steps: unknown) => list(steps).some((step) => buttonRecord(step) && enabled(step));
  let remaining = MAX_FILTERS;
  const required = (raw: unknown, depth: number, guards: Record<string, unknown>[]): boolean => {
    if (depth > 8) return false;
    for (const item of list(raw)) {
      if (--remaining < 0) return false;
      if (!buttonRecord(item) || !enabled(item)) continue;
      if (item.condition !== "and") guards.push(item);
      else if (!required(item.conditions, depth + 1, guards)) return false;
    }
    return true;
  };
  const inspectConditions = (raw: unknown, scope: EventTrigger[], depth: number): EventTrigger[] => {
    const guards: Record<string, unknown>[] = [];
    if (!scope.length || !required(raw, depth, guards)) return [];
    for (const guard of guards) {
      if (guard.condition !== "trigger") continue;
      const ids = list(guard.id);
      if (!ids.length || ids.some((id) => typeof id !== "string" || !AUTOMATION_ID.test(id)) || scope.some((trigger) => !trigger.id)) return [];
      scope = scope.filter((trigger) => ids.includes(trigger.id));
    }
    const source = scope[0]?.source;
    const supported = source ? advertised.get(source) : undefined;
    if (!source || !supported || scope.some((trigger) => trigger.source !== source)) return scope;
    for (const guard of guards) {
      if (guard.condition !== "state" || guard.attribute !== "event_type" || directEventEntity(guard.entity_id) !== source) continue;
      const values = unsupported(literalTypes(guard.state), supported);
      if (!values.length) continue;
      const collected = found.get(source) ?? new Set<string>();
      for (const value of values) collected.add(value);
      found.set(source, collected);
    }
    return scope;
  };
  const inspectSteps = (raw: unknown, scope: EventTrigger[], depth: number) => {
    if (depth > 8) return;
    const steps = list(raw);
    for (const [index, item] of steps.entries()) {
      if (--remaining < 0 || !scope.length) return;
      if (!buttonRecord(item) || !enabled(item)) continue;
      if (item.stop !== undefined || item.wait_for_trigger !== undefined || item.wait_template !== undefined) return;
      if (item.condition !== undefined && actions(steps.slice(index + 1))) scope = inspectConditions(item, scope, depth);
      if (item.choose !== undefined) {
        let unconditional = false;
        for (const option of list(item.choose)) {
          if (--remaining < 0) return;
          if (!buttonRecord(option) || !enabled(option)) continue;
          if (actions(option.sequence)) {
            const branchScope = inspectConditions(option.conditions, scope, depth);
            inspectSteps(option.sequence, branchScope, depth + 1);
          }
          if (Array.isArray(option.conditions) && !option.conditions.length) {
            unconditional = true;
            break;
          }
        }
        if (!unconditional) inspectSteps(item.default, scope, depth + 1);
      } else if (item.if !== undefined) {
        if (actions(item.then)) inspectSteps(item.then, inspectConditions(item.if, scope, depth), depth + 1);
        inspectSteps(item.else, scope, depth + 1);
      } else if (item.sequence !== undefined) {
        inspectSteps(item.sequence, scope, depth + 1);
      }
    }
  };
  const steps = config.actions ?? config.action;
  if (actions(steps)) inspectSteps(steps, inspectConditions(config.conditions ?? config.condition, triggers, 0), 0);
  return found;
}

export function collectButtonEventTypeIssues(
  controls: Iterable<ButtonControl>,
  states: readonly RawState[],
  h: Hierarchy,
  evidence: readonly ButtonEvidence[],
  managed: ReadonlySet<string>,
) {
  const advertised = new Map<string, Set<string>>();
  const conflicting = new Set<string>();
  for (const state of states) {
    const entity = h.entities[state.entity_id];
    if (!entity || entity.domain !== "event" || entity.disabled || entity.restored || state.state === "unavailable") continue;
    const attributes = state.attributes;
    const types = Array.isArray(attributes?.event_types) ? literalTypes(attributes.event_types) : null;
    if (!types) continue;
    advertised.set(state.entity_id, new Set(types));
    const lastType = attributes && "event_type" in attributes ? attributes.event_type : null;
    // Keep only the disagreement. The retained value may be stale or supplied
    // by an integration and is never used to create or match a gesture.
    if (typeof lastType === "string" && !NO_LAST_TYPE.has(lastType.trim().toLowerCase()) && !types.includes(lastType)) {
      conflicting.add(state.entity_id);
    }
  }
  const owners = new Map<string, ButtonControl>();
  for (const control of controls) {
    for (const { eventEntity, eventType } of control.gestures) {
      if (eventEntity && eventType && advertised.has(eventEntity)) owners.set(eventEntity, control);
    }
  }
  if (!owners.size) return;
  for (const automation of evidence) {
    const { config, id, entityId, enabled } = automation;
    if (!config || enabled !== true || managed.has(id) || !AUTOMATION_ID.test(id) || !AUTOMATION_ENTITY.test(entityId)) continue;
    if (config.use_blueprint !== undefined || (config.trigger !== undefined && config.triggers !== undefined)) continue;
    const triggers = list(config.triggers ?? config.trigger);
    if (!triggers.length || triggers.length > MAX_FILTERS) continue;
    const active = triggers.filter((trigger) => !buttonRecord(trigger) || trigger.enabled !== false).map(readEventTrigger);
    const issues = new Map<string, ButtonEventTypeIssue>();
    for (const trigger of active) {
      if (!trigger || !owners.has(trigger.source)) continue;
      const { source } = trigger;
      const supported = advertised.get(source)!;
      const current = issues.get(source) ?? {
        sourceEntityId: source,
        automationId: id,
        automationEntityId: entityId,
        advertised: [...supported],
        ...(conflicting.has(source) && { lastTypeConflicts: true as const }),
        triggerValues: [],
        conditionValues: [],
      };
      current.triggerValues = [...new Set([...current.triggerValues, ...unsupported(trigger.typeFilter, supported)])].slice(0, MAX_VALUES);
      issues.set(source, current);
    }
    // Attribute conditions can inspect a different button from the one pressed.
    // A branch must narrow to a single input, either because it is the only
    // trigger source or because a required trigger ID selects it.
    if (
      issues.size &&
      active.every((trigger): trigger is EventTrigger => trigger?.plain === true) &&
      !(config.conditions !== undefined && config.condition !== undefined) &&
      !(config.actions !== undefined && config.action !== undefined)
    ) {
      for (const [source, values] of conditionsFor(config, active, advertised)) {
        const issue = issues.get(source);
        if (issue) issue.conditionValues = [...values].slice(0, MAX_VALUES);
      }
    }
    for (const issue of issues.values()) {
      if (!issue.triggerValues.length && !issue.conditionValues.length) continue;
      const control = owners.get(issue.sourceEntityId)!;
      const current = (control.eventTypeIssues ??= []);
      if (current.length < MAX_ISSUES_PER_CONTROL) current.push(issue);
    }
  }
}
