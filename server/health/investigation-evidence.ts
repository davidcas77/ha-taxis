import { createHash } from "node:crypto";
import type { HealthReport, HealthReferenceRole } from "../../shared/health.ts";
import { ENTITY_DOMAINS, gatingConditions, serviceCalls, stateConditions } from "../../shared/health-scan.ts";
import type {
  HomeInvestigationPlan,
  InvestigationAutomationLink,
  InvestigationCause,
  InvestigationLink,
  InvestigationStep,
} from "../../shared/home-investigation.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import type { Snapshot } from "../references/snapshot.ts";

const FAILURE_STATES: Record<string, string> = {
  setup_retry: "Home Assistant is retrying setup.",
  setup_error: "Home Assistant reported a setup error.",
  migration_error: "Home Assistant reported a migration error.",
  failed_unload: "Home Assistant could not unload this integration.",
};
const CASE_LIMIT = 12;
const LINK_LIMIT = 6;

type Use = { automation: string; input: string; role: HealthReferenceRole };
type InactiveUse = { link: InvestigationAutomationLink; kind: "disabled" | "unavailable" };
type Cause = { kind: InvestigationCause; id: string; inputs: Set<string> };
type Case = {
  cause: Cause;
  groups: string[];
  uses: Use[];
  inactive: InactiveUse[];
  rooms: string[];
  paths: { action: InvestigationStep; target: InvestigationLink }[][];
  plan: Omit<HomeInvestigationPlan, "steps">;
};

const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
const ids = (value: unknown): string[] =>
  list(value).flatMap((entry) => (typeof entry === "string" ? entry.split(/[\s,]+/).filter((id) => /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/.test(id)) : []));
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const add = <T>(index: Map<string, T[]>, key: string, value: T) => {
  const rows = index.get(key);
  if (rows) rows.push(value);
  else index.set(key, [value]);
};

function omitDisabled(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitDisabled).filter((entry) => entry !== undefined);
  const record = object(value);
  if (!record) return value;
  if (record.enabled !== undefined && record.enabled !== true) return undefined;
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, child]) => {
      const included = omitDisabled(child);
      return included === undefined ? [] : [[key, included]];
    }),
  );
}

function automationInputs(h: Hierarchy, snapshot: Snapshot) {
  const domains = new Set([...ENTITY_DOMAINS, ...Object.values(h.entities).map(({ domain }) => domain)]);
  const readable = new Set<string>();
  const traceIds = new Map<string, string>();
  const uses = new Map<string, Use[]>();
  const inactiveUses = new Map<string, InactiveUse[]>();
  for (const item of snapshot.items) {
    if (item.kind !== "automation" || !item.entityId || !Object.hasOwn(h.entities, item.entityId)) continue;
    const entity = h.entities[item.entityId];
    const disabled = entity.disabled || entity.state === "off" || Boolean(entity.deviceId && h.devices[entity.deviceId]?.disabled);
    const active = !disabled && !entity.restored && entity.state === "on";
    const config = object(omitDisabled(item.config));
    const automation = item.entityId;
    if (!config) continue;
    if (active) {
      traceIds.set(automation, item.id);
      readable.add(automation);
    }
    const triggers = list(config.triggers ?? config.trigger).flatMap((value) => {
      const trigger = object(value);
      const kind = trigger?.trigger ?? trigger?.platform;
      return trigger && (kind === "state" || kind === "numeric_state") ? ids(trigger.entity_id) : [];
    });
    const conditions = [...gatingConditions(config, domains), ...stateConditions(config, domains)].flatMap(({ entityIds, limitIds }) => [
      ...entityIds,
      ...limitIds,
    ]);
    const targets = serviceCalls(config)
      .filter(({ dynamic }) => !dynamic)
      .flatMap(({ entityIds }) => entityIds);
    const roles = [
      ["trigger", triggers],
      ["condition", conditions],
      ["target", targets],
    ] as const;
    for (const [role, inputs] of roles) {
      for (const input of sorted(inputs)) {
        if (active) add(uses, input, { automation, input, role });
        else
          add(inactiveUses, input, {
            kind: disabled ? "disabled" : "unavailable",
            link: { kind: "entity", type: "automations", id: automation, label: entity.name },
          });
      }
    }
  }
  return { uses, inactiveUses, readable, traceIds };
}

function links(
  h: Hierarchy,
  cause: Cause,
  groups: string[],
  uses: Use[],
  rooms: string[],
  sourceOf: ReadonlyMap<string, string>,
): Pick<Case, "paths" | "plan"> {
  const entry = cause.kind === "integration" ? h.configEntries[cause.id] : undefined;
  const group = cause.kind === "group" ? h.entities[cause.id] : undefined;
  const entity = (id: string): InvestigationLink => {
    const item = h.entities[id];
    return { kind: "entity", type: organizeEntityType(item), id, label: item.name };
  };
  const health = (check: "unavailable" | "groups" | "references", label: string): InvestigationLink => ({ kind: "health", check, label });
  const inputs = sorted(cause.inputs);
  const inputLinks = inputs.filter((id) => Object.hasOwn(h.entities, id)).map(entity);
  const groupLinks = groups.map(entity);
  const automationIds = sorted(uses.map(({ automation }) => automation));
  const reporting = inputLinks[0] ?? health("unavailable", "Input reporting");
  const root = entry
    ? { action: "restore-integration" as const, target: { kind: "integration" as const, label: entry.title } }
    : cause.kind === "missing-input"
      ? { action: "identify-input" as const, target: health(uses.some(({ input }) => input === cause.id) ? "references" : "groups", cause.id) }
      : group
        ? { action: "review-membership" as const, target: entity(group.entityId) }
        : { action: "check-reporting" as const, target: reporting };
  const initial = (input?: string) => {
    const source = input ? sourceOf.get(input) : undefined;
    const target = source && Object.hasOwn(h.entities, source) ? entity(source) : reporting;
    const reportCheck = { action: "check-reporting" as const, target };
    if (cause.kind === "integration" && inputLinks.length) return [root, reportCheck];
    return [cause.kind === "reporting" ? reportCheck : root];
  };
  const checkGroup = (id: string) => ({ action: "check-group-state" as const, target: entity(id) });
  const automationChecks = (["trigger", "condition", "target"] as const).flatMap((role) => {
    const use = uses.find((item) => item.role === role);
    if (!use) return [];
    const action = `check-${role}` as const;
    const check = { action, target: entity(use.automation) };
    return [{ check, input: use.input }];
  });
  // Every route starts with its evidenced cause. Group consumers are tested
  // only after the group itself, while a direct consumer can be checked first.
  const paths = automationChecks.flatMap(({ check, input }) => {
    const start = initial(input);
    if (groups.includes(input)) return [[...start, checkGroup(input), check]];
    const related = groups.find((id) => sourceOf.get(id) === sourceOf.get(input));
    if (!related) return [[...start, check]];
    const groupCheck = checkGroup(related);
    return [
      [...start, groupCheck, check],
      [...start, check, groupCheck],
    ];
  });
  if (paths.length === 0) {
    const first = groups[0];
    paths.push(first ? [...initial(first), checkGroup(first)] : initial());
  }
  const title = entry
    ? `Check ${entry.title} first`
    : group
      ? `Review ${group.name}'s membership`
      : cause.kind === "missing-input"
        ? `Find the replacement for ${cause.id}`
        : `Restore reporting from ${h.devices[cause.id]?.name ?? inputLinks[0]?.label ?? "the affected input"}`;
  const evidence = entry
    ? FAILURE_STATES[entry.state]
    : group
      ? "Home Assistant reported a missing member, an unavailable member or an unavailable group whose membership could not be read."
      : cause.kind === "missing-input"
        ? "The input is named in saved configuration and absent from the entity registry and current states."
        : "These inputs report unavailable or unknown. Check their reporting before changing any consumers.";
  return {
    paths,
    plan: {
      title,
      evidence,
      counts: { inputs: inputs.length, groups: groups.length, automations: automationIds.length, rooms: rooms.length },
      evidenceLinks: [
        ...inputLinks.slice(0, LINK_LIMIT),
        ...groupLinks.slice(0, LINK_LIMIT),
        ...automationIds.slice(0, LINK_LIMIT).map(entity),
        ...rooms.slice(0, LINK_LIMIT).map((id) => ({ kind: "area" as const, id, label: h.areas[id].name })),
      ],
    },
  };
}

export function homeInvestigationEvidence(h: Hierarchy, report: HealthReport, snapshot: Snapshot, integrationsRead: boolean) {
  const { uses, inactiveUses, readable, traceIds } = automationInputs(h, snapshot);
  const active = (entity: EntityItem) => !entity.disabled && !(entity.deviceId && h.devices[entity.deviceId]?.disabled);
  const entities = Object.values(h.entities).filter(active);
  if (
    !integrationsRead ||
    snapshot.notes.length ||
    report.readAt !== h.fetchedAt ||
    entities.some(
      ({ entityId, configEntryId, domain, state, restored }) =>
        (configEntryId && !Object.hasOwn(h.configEntries, configEntryId)) ||
        (domain === "automation" && state === "on" && !restored && !readable.has(entityId)),
    )
  ) {
    return null;
  }

  const groupsByMember = new Map<string, string[]>();
  const causes = new Map<string, Cause>();
  const addCause = (kind: InvestigationCause, id: string, input?: string) => {
    const key = `${kind}:${id}`;
    const cause = causes.get(key) ?? { kind, id, inputs: new Set<string>() };
    if (input) cause.inputs.add(input);
    causes.set(key, cause);
  };
  for (const entry of Object.values(h.configEntries)) {
    if (!entry.disabledBy && Object.hasOwn(FAILURE_STATES, entry.state)) addCause("integration", entry.id);
  }
  const prolonged = new Set(
    report.findings.filter(({ check }) => check === "unavailable").flatMap(({ entities, entity }) => entities ?? (entity ? [entity] : [])),
  );
  const brokenGroup = new Set(report.findings.filter(({ check }) => check === "groups").map(({ entity }) => entity));
  const badMembers = new Set(report.findings.filter(({ check }) => check === "groups").flatMap(({ entities }) => entities?.slice(1) ?? []));
  for (const item of entities) {
    const { entityId, configEntryId, state, restored, deviceId, members } = item;
    if (!restored && state === "unavailable" && configEntryId && causes.has(`integration:${configEntryId}`)) {
      addCause("integration", configEntryId, entityId);
    } else if (prolonged.has(entityId) || (!restored && state === "unavailable" && badMembers.has(entityId))) {
      addCause("reporting", deviceId ?? entityId, entityId);
    }
    for (const member of new Set(members)) add(groupsByMember, member, entityId);
  }
  for (const id of new Set([...uses.keys(), ...groupsByMember.keys()])) {
    if (!Object.hasOwn(h.entities, id)) addCause("missing-input", id, id);
  }

  const build = (cause: Cause) => {
    const queue = cause.kind === "group" ? [cause.id] : sorted(cause.inputs);
    const sourceOf = new Map(queue.map((id) => [id, id]));
    const groups = new Set<string>(cause.kind === "group" ? [cause.id] : []);
    const downstream: Use[] = [];
    for (const id of queue) {
      downstream.push(...(uses.get(id) ?? []));
      for (const group of sorted(groupsByMember.get(id) ?? [])) {
        groups.add(group);
        if (sourceOf.has(group)) continue;
        sourceOf.set(group, sourceOf.get(id)!);
        queue.push(group);
      }
    }
    const rooms = sorted(
      [...queue, ...downstream.map(({ automation }) => automation)].flatMap((id) => {
        const area = h.entities[id]?.areaId;
        return area && Object.hasOwn(h.areas, area) ? [area] : [];
      }),
    );
    downstream.sort((a, b) => a.automation.localeCompare(b.automation) || a.input.localeCompare(b.input) || a.role.localeCompare(b.role));
    const orderedGroups = [...groups];
    const inactive = [...new Map(queue.flatMap((id) => inactiveUses.get(id) ?? []).map((item) => [item.link.id, item])).values()];
    return { cause, uses: downstream, inactive, groups: orderedGroups, rooms, ...links(h, cause, orderedGroups, downstream, rooms, sourceOf) };
  };
  const allCauses = [...causes.values()];
  const cases: Case[] = allCauses.filter(({ kind }) => kind !== "reporting").map(build);
  const explained = new Set(cases.flatMap(({ groups }) => groups));
  for (const cause of allCauses) {
    if (cause.kind !== "reporting") continue;
    const inputs = new Set([...cause.inputs].filter((id) => !explained.has(id)));
    if (inputs.size) cases.push(build({ ...cause, inputs }));
  }
  const coveredGroups = new Set(cases.flatMap(({ groups }) => groups));
  for (const group of brokenGroup) {
    if (group && Object.hasOwn(h.entities, group) && !coveredGroups.has(group)) {
      cases.push(build({ kind: "group", id: group, inputs: new Set() }));
    }
  }
  const priority: Record<InvestigationCause, number> = { integration: 3, "missing-input": 2, reporting: 1, group: 0 };
  cases.sort(
    (a, b) =>
      Number(b.uses.length > 0) - Number(a.uses.length > 0) ||
      priority[b.cause.kind] - priority[a.cause.kind] ||
      b.rooms.length - a.rooms.length ||
      b.plan.counts.automations - a.plan.counts.automations ||
      b.groups.length - a.groups.length ||
      a.cause.id.localeCompare(b.cause.id),
  );
  const candidates = cases.slice(0, CASE_LIMIT);
  // Local identity includes the affected inputs and routing, never a recent
  // read timestamp or a household label. Ref changes invalidate cached plans.
  const signature = cases.map(({ cause, groups, uses, rooms, plan }) => [
    cause.kind,
    cause.id,
    cause.kind === "integration" ? h.configEntries[cause.id]?.state : null,
    sorted(cause.inputs).map((id) => {
      const item = h.entities[id];
      return [id, item?.state, item?.restored, item?.configEntryId];
    }),
    groups.map((id) => [id, sorted(h.entities[id].members)]),
    uses,
    rooms,
    plan.counts,
  ]);
  const capCount = (value: number) => Math.min(value, 99);
  const projection = {
    casesOutsideBatch: capCount(cases.length - candidates.length),
    cases: candidates.map(({ cause, paths, plan }, index) => ({
      index,
      cause: cause.kind,
      inputs: capCount(plan.counts.inputs),
      groups: capCount(plan.counts.groups),
      automations: capCount(plan.counts.automations),
      rooms: capCount(plan.counts.rooms),
      paths: paths.map((steps, path) => ({ path, steps: steps.map(({ action }) => action) })),
    })),
  };
  const prompt = JSON.stringify(projection);
  const fingerprint = createHash("sha256")
    .update(JSON.stringify([signature, prompt]))
    .digest("hex");
  return { cases: cases.length, candidates, fingerprint, projection, prompt, traceIds, readAt: h.fetchedAt };
}

export type InvestigationEvidence = NonNullable<ReturnType<typeof homeInvestigationEvidence>>;
export type InvestigationChoice = { case: number; path: number };
export type InvestigationTraceTarget =
  | { kind: "none" | "ambiguous" }
  | { kind: "disabled" | "unavailable"; automation: InvestigationAutomationLink }
  | { kind: "active"; automation: InvestigationAutomationLink; itemId: string; input: string; role: HealthReferenceRole };

const traceRoles = new Map<InvestigationStep, HealthReferenceRole>([
  ["check-trigger", "trigger"],
  ["check-condition", "condition"],
  ["check-target", "target"],
]);

export function investigationTraceTarget(evidence: InvestigationEvidence, choice: InvestigationChoice = { case: 0, path: 0 }): InvestigationTraceTarget {
  const entry = evidence.candidates[choice.case];
  const path = entry?.paths[choice.path];
  if (!path) return { kind: "none" };
  const step = path.find(({ action }) => traceRoles.has(action));
  if (!step || step.target.kind !== "entity") {
    if (entry.inactive.length === 1) return { kind: entry.inactive[0].kind, automation: entry.inactive[0].link };
    return { kind: entry.inactive.length > 1 ? "ambiguous" : "none" };
  }
  const role = traceRoles.get(step.action)!;
  const uses = entry.uses.filter((use) => use.role === role);
  if (uses.length !== 1 || uses[0].automation !== step.target.id) return { kind: "ambiguous" };
  const itemId = evidence.traceIds.get(step.target.id);
  if (!itemId) return { kind: "unavailable", automation: step.target };
  return { kind: "active", automation: step.target, itemId, input: uses[0].input, role };
}

export function investigationPlan(evidence: InvestigationEvidence, choice: InvestigationChoice = { case: 0, path: 0 }): HomeInvestigationPlan | null {
  const entry = evidence.candidates[choice.case];
  const steps = entry?.paths[choice.path];
  return steps ? { ...entry.plan, steps } : null;
}

export function investigationChoice(text: string, evidence: InvestigationEvidence): InvestigationChoice | null {
  if (text.length > 96) return null;
  try {
    const value = object(JSON.parse(text));
    if (!value || Object.keys(value).length !== 2 || typeof value.case !== "number" || typeof value.path !== "number") return null;
    const choice = { case: value.case, path: value.path };
    return Number.isInteger(choice.case) && Number.isInteger(choice.path) && investigationPlan(evidence, choice) ? choice : null;
  } catch {
    return null;
  }
}
