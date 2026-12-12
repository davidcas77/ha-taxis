import { assessHouse, type AreaReadiness, type GuideSettings } from "./guide.ts";
import { equipmentIsReporting, type AutomationEquipmentCheck, type RoomAutomation, type RoomAutomationKey } from "./guide-automations.ts";
import { HELPER_KEYS, helperExclusions, type HelperKey } from "./helpers.ts";
import {
  areaChoice,
  areaInventory,
  defaultCapability,
  EMPTY_INVENTORY,
  tvOccupancyNotApplicable,
  type AreaInventory,
  type Capability,
  type InventorySettings,
} from "./inventory.ts";
import type { NamingSettings } from "./naming.ts";
import { organizeEntityType } from "./organize.ts";
import { roleLights, type ParameterSettings } from "./parameters.ts";
import type { RecipeInstalled } from "./recipes.ts";
import type { AreaNode, Change, EntityItem, Hierarchy } from "./types.ts";

export type RoomReportPriority = "attention" | "review" | "ready" | "no-evidence";
export type RoomReportCaveat = "settings" | "assessments" | "recipe-read" | "pending";
export type RoomReportIssueKind =
  "queued" | "disabled" | "restored" | "unavailable" | "unverified" | "excluded" | "unassigned" | "no-evidence" | "selection" | "helper";
export type RoomReportHelperStatus = "ready" | "queued" | "create" | "adopt" | "update-members" | "conflict" | "unavailable" | "unverified";
export type RoomReportAction = { kind: "equipment" | "outcome" | "helpers" | "changes" | "room"; label: string; outcome?: RoomAutomationKey };
const equipmentRequirements = ["activity", "lights", "climate", "media", "fan", "humidity", "contacts", "power", "bedroom_behavior", "night-target"] as const;
type EquipmentRequirement = (typeof equipmentRequirements)[number] | "other";
export type RoomReportRequirement = EquipmentRequirement | `helper-${HelperKey}` | "helper";
export type RoomReportIssue = {
  kind: RoomReportIssueKind;
  label: string;
  detail: string;
  entityIds: string[];
  outcome?: RoomAutomationKey;
  helper?: HelperKey;
  requirement?: EquipmentRequirement;
  next: RoomReportAction;
};
export type RoomReportPrerequisite = { label: string; entityIds: string[]; reporting: boolean };
export type RoomReportOutcome = {
  key: RoomAutomationKey;
  label: string;
  selected: boolean;
  required: number;
  reporting: number;
  prerequisites: RoomReportPrerequisite[];
  issues: RoomReportIssue[];
};
export type RoomReportHelper = {
  key: HelperKey;
  entityId: string;
  existingEntityId: string | null;
  label: string;
  reason: string;
  status: RoomReportHelperStatus;
  next: RoomReportAction;
};
export type RoomReportEquipment = {
  devices: number;
  sensors: number;
  lights: number;
  assigned: number;
  reporting: number;
  disabled: number;
  restored: number;
  unavailable: number;
  unverified: number;
  excluded: number;
  queued: number;
};
export type RoomReportRoom = {
  ref: number;
  areaId: string;
  name: string;
  floor: string | null;
  priority: RoomReportPriority;
  equipment: RoomReportEquipment;
  outcomes: RoomReportOutcome[];
  helpers: RoomReportHelper[];
  issues: RoomReportIssue[];
  next: RoomReportAction | null;
};
export type HomeRoomReport = {
  rooms: RoomReportRoom[];
  coverage: { areas: number; assessed: number; unassigned: number; pendingChanges: number };
  caveats: RoomReportCaveat[];
};
export type HomeRoomReportInput = {
  h: Hierarchy;
  inventory: InventorySettings | null;
  naming: NamingSettings | null;
  parameters: ParameterSettings | null;
  guide: GuideSettings | null;
  installed: RecipeInstalled | null;
  changes: readonly Change[];
  assessments?: readonly AreaReadiness[];
};

type EquipmentState = "reporting" | "disabled" | "restored" | "unavailable" | "unverified" | "excluded" | "queued";
type EquipmentEvidence = { entity: EntityItem; capability: Capability; state: EquipmentState };
type ReportCheck = AutomationEquipmentCheck & { explicit?: boolean; unassignedEntityIds?: string[] };
const priorities: readonly RoomReportPriority[] = ["attention", "review", "ready", "no-evidence"];
const equipmentAction = { kind: "equipment", label: "Review room equipment" } as const;
const changesAction = { kind: "changes", label: "Review queued changes" } as const;
const roomAction = { kind: "room", label: "Open room overview" } as const;
const equipmentGaps = ["unavailable", "restored", "unverified"] as const;
const stateAdvice: Record<Exclude<EquipmentState, "reporting" | "queued">, string> = {
  disabled: "Home Assistant lists matching equipment as disabled. Check why it was disabled and whether it is intended for this outcome.",
  restored: "Home Assistant has a restored state for matching equipment. Check whether its integration still provides a current reading.",
  unavailable: "Matching equipment reports unavailable. Check its device or integration and recheck the reading.",
  unverified: "Matching equipment has no verified reading. Check whether the entity is reporting a usable state in Home Assistant.",
  excluded: "Matching entities are outside the equipment plan. Check whether one is appropriate to include.",
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const has = (record: Record<string, unknown>, fields: readonly string[]) => fields.some((field) => Object.hasOwn(record, field));

function pendingRoomEvidence(h: Hierarchy, changes: readonly Change[]) {
  const rooms = new Set<string>();
  const entities = new Set<string>();
  const addRoom = (id: unknown) => {
    if (typeof id === "string" && Object.hasOwn(h.areas, id)) rooms.add(id);
  };
  for (const { kind, targetId, before, after } of changes) {
    addRoom(before.area_id);
    addRoom(after.area_id);
    if (kind === "area") addRoom(targetId);
    if (kind === "entity" && has(after, ["new_entity_id", "area_id", "disabled_by", "device_class"])) {
      const newId = typeof after.new_entity_id === "string" ? after.new_entity_id : targetId;
      for (const id of [targetId, newId]) {
        const entity = h.entities[id];
        if (!entity) continue;
        entities.add(id);
        addRoom(entity.areaId);
        if (has(after, ["area_id"]) && !before.area_id && entity.deviceId) addRoom(h.devices[entity.deviceId]?.areaId);
      }
    }
    if (kind === "device" && has(after, ["area_id", "disabled_by"])) {
      const device = h.devices[targetId];
      addRoom(device?.areaId);
      for (const id of device?.entityIds ?? []) {
        const entity = h.entities[id];
        if (!entity || (entity.ownAreaId && !has(after, ["disabled_by"]))) continue;
        entities.add(id);
        addRoom(entity.areaId);
      }
    }
    if (kind === "helper") addRoom(h.entities[typeof after.entity_id === "string" ? after.entity_id : targetId]?.areaId);
  }
  return { rooms, entities };
}

function equipmentState(entity: EntityItem, capability: Capability, counted: boolean, pending: ReadonlySet<string>): EquipmentState {
  if (pending.has(entity.entityId)) return "queued";
  if (entity.disabled) return "disabled";
  if (!counted) return "excluded";
  if (entity.restored) return "restored";
  if (entity.state === "unavailable") return "unavailable";
  return equipmentIsReporting(entity, capability) ? "reporting" : "unverified";
}

function roomEquipment(
  h: Hierarchy,
  room: AreaNode,
  inv: AreaInventory,
  inventory: InventorySettings,
  excluded: ReadonlySet<string>,
  pending: ReadonlySet<string>,
) {
  const equipment: RoomReportEquipment = {
    devices: new Set(room.deviceIds).size,
    sensors: 0,
    lights: 0,
    assigned: 0,
    reporting: 0,
    disabled: 0,
    restored: 0,
    unavailable: 0,
    unverified: 0,
    excluded: 0,
    queued: 0,
  };
  const rows = new Map(
    Object.values(inv)
      .flat()
      .map((row) => [row.entityId, row]),
  );
  const evidence = new Map<string, EquipmentEvidence>();
  for (const id of new Set(room.entityIds)) {
    const entity = h.entities[id];
    const row = rows.get(id);
    if (!entity || entity.areaId !== room.id || entity.maintenance || excluded.has(id)) continue;
    if (organizeEntityType(entity) === "helpers" && !row?.counts && !(entity.disabled && inventory.entities[id]?.counts === true)) continue;
    // Keep disabled equipment visible even though the Capabilities inventory omits it.
    const capability = row?.capability ?? (entity.disabled && !(entity.domain === "switch" && entity.hidden) ? defaultCapability(entity) : null);
    if (!capability) continue;
    const state = equipmentState(entity, capability, row?.counts ?? true, pending);
    evidence.set(id, { entity, capability, state });
    equipment.assigned++;
    equipment[state]++;
    if (capability === "lights") equipment.lights++;
    if (entity.domain === "sensor" || entity.domain === "binary_sensor") equipment.sensors++;
  }
  return { equipment, evidence };
}

function relevantOutcomes(
  assessment: AreaReadiness,
  inv: AreaInventory,
  evidence: ReadonlyMap<string, EquipmentEvidence>,
  h: Hierarchy,
  inventory: InventorySettings,
) {
  const id = assessment.areaId;
  const exterior = areaChoice(inventory, id, h).type === "exterior";
  const occupancy =
    inv.motion.some((row) => row.counts) ||
    inv.presence.some((row) => row.counts && !row.bed) ||
    (!tvOccupancyNotApplicable(inventory, id) && inv.tv.some((row) => row.counts && (row.tvOccupancyRole === "starts" || row.tvOccupancyRole === "holds")));
  const observed = new Set([...evidence.values()].map(({ capability }) => capability));
  const relevant: Record<RoomAutomationKey, boolean> = {
    motion_lights: !exterior && observed.has("lights"),
    occupancy,
    area_climate: observed.has("thermostat"),
    media_off: occupancy && [...inv.tv, ...inv.speaker].some((row) => row.counts),
    bathroom_fan: inv.fan.some((row) => row.counts),
    exterior_lights: exterior && observed.has("lights"),
    left_open: observed.has("door") || observed.has("window"),
    appliance_done: inv.power.some((row) => row.counts && row.appliance),
  };
  const prefs = Object.hasOwn(inventory.areas, id) ? inventory.areas[id].recipePreferences : undefined;
  return assessment.automations
    .filter(({ key, selected }) => prefs?.[key] !== false && (selected || prefs?.[key] === true || relevant[key]))
    .map((goal) => (!goal.selected && prefs?.[goal.key] === true ? { ...goal, selected: true } : goal))
    .sort((a, b) => Number(b.selected) - Number(a.selected));
}

function outcomeGap(check: ReportCheck, goal: RoomAutomation, evidence: ReadonlyMap<string, EquipmentEvidence>): RoomReportIssue | null {
  if (check.usableEntityIds.some((id) => evidence.get(id)?.state === "reporting")) return null;
  const disabled = check.explicit
    ? []
    : [...evidence.values()]
        .filter(({ state, capability }) => state === "disabled" && check.capabilities.includes(capability))
        .map(({ entity }) => entity.entityId);
  const local = [...new Set([...check.entityIds, ...disabled])].filter((id) => evidence.has(id)).sort(compare);
  const queued = local.filter((id) => evidence.get(id)?.state === "queued" || check.queuedEntityIds.includes(id));
  const next = { kind: "outcome", label: `Review ${goal.label.toLowerCase()}`, outcome: goal.key } as const;
  const issue = (kind: RoomReportIssueKind, detail: string, entityIds: string[], action: RoomReportAction = next): RoomReportIssue => ({
    kind,
    label: check.label,
    detail,
    entityIds,
    outcome: goal.key,
    requirement: equipmentRequirements.find((requirement) => requirement === check.key) ?? "other",
    next: action,
  });
  if (queued.length) return issue("queued", "Matching equipment has a queued change. Recheck it after reviewing Changes.", queued, changesAction);
  if (check.unassignedEntityIds?.length)
    return issue(
      "unassigned",
      "A saved selection points to equipment without a Home Assistant area. Verify where it belongs before using it here.",
      check.unassignedEntityIds,
    );
  if (local.length) {
    const states = new Set(local.map((id) => evidence.get(id)?.state));
    if (states.size === 1) {
      const [state] = states;
      if (state && state !== "reporting" && state !== "queued") return issue(state, stateAdvice[state], local);
    }
    if (check.status === "unavailable" && states.has("unavailable")) {
      return issue(
        "unavailable",
        stateAdvice.unavailable,
        local.filter((id) => evidence.get(id)?.state === "unavailable"),
      );
    }
    if (check.status === "ready") return issue("unverified", stateAdvice.unverified, local);
    return issue("selection", check.advice, local);
  }
  if (check.explicit && check.status === "review") return issue("selection", check.advice, []);
  return issue("no-evidence", "No matching equipment is evidenced in this room. Check existing equipment and its area assignment. " + check.advice, []);
}

function requiredChecks(h: Hierarchy, goal: RoomAutomation, assessment: AreaReadiness, inv: AreaInventory, parameters: ParameterSettings | null) {
  const checks: ReportCheck[] = [...goal.required];
  const night = goal.key === "motion_lights" && assessment.choice?.goals.includes("night");
  if (night || (goal.key === "area_climate" && goal.selected)) {
    const bedroom = assessment.equipment.find(({ key }) => key === "bedroom_behavior");
    if (bedroom) checks.push({ ...bedroom, status: "review", explicit: true, capabilities: [], usableEntityIds: [], queuedEntityIds: [] });
  }
  if (!night || !parameters) return checks;
  const { lights: selected, set } = roleLights(parameters, assessment.areaId, inv.lights, "night_lights");
  const chosen = new Set(selected);
  const unassignedEntityIds = [...new Set(set ?? [])].filter((id) => h.entities[id]?.domain === "light" && h.entities[id]?.areaId === null).sort(compare);
  const lights = goal.required.find(({ key }) => key === "lights");
  if (!lights || (!chosen.size && !lights.usableEntityIds.length && !unassignedEntityIds.length)) return checks;
  const usableEntityIds = lights.usableEntityIds.filter((id) => chosen.has(id));
  checks.push({
    ...lights,
    key: "night-target",
    label: "A chosen night-light target",
    advice: "Choose a suitable light in the room’s night-light settings.",
    status: usableEntityIds.length ? "ready" : "review",
    explicit: true,
    unassignedEntityIds,
    usableEntityIds,
    queuedEntityIds: lights.queuedEntityIds.filter((id) => chosen.has(id)),
    entityIds: chosen.size ? lights.entityIds.filter((id) => chosen.has(id)) : lights.entityIds,
  });
  return checks;
}

function helperEvidence(h: Hierarchy, goal: RoomAutomation, helper: RoomAutomation["helpers"][number]): RoomReportHelper | null {
  const { row, pending, required, available } = helper;
  const existing = h.entities[row.canonicalId];
  if (!required && !existing && !pending) return null;
  const existingEntityId = [existing?.entityId, row.adoptFrom, row.heldBy].find((id) => id && Object.hasOwn(h.entities, id)) ?? null;
  const status: RoomReportHelperStatus = pending
    ? "queued"
    : row.scopeBlocked || row.status === "conflict"
      ? "conflict"
      : existing?.restored
        ? "unverified"
        : existing?.disabled || existing?.state === "unavailable"
          ? "unavailable"
          : row.membersUnknown || row.membersUnreadable
            ? "unverified"
            : row.status !== "in-place"
              ? row.status
              : available
                ? "ready"
                : "unverified";
  const guidance: Record<RoomReportHelperStatus, string> = {
    ready: "Review the current helper and its sources.",
    queued: "Recheck after reviewing the queued change.",
    create: "Review the source list before preparing the helper.",
    adopt: "Compare the existing helper and its members before adopting it.",
    "update-members":
      row.areaSensor && !row.added.length && !row.removed.length
        ? "Review which helper the area uses for its reading."
        : "Compare the reported members with the planned source list.",
    conflict: "Inspect the existing helper or conflicting entity before continuing.",
    unavailable: existing?.disabled ? "Check why the helper is disabled." : "Check whether the helper is reporting in Home Assistant.",
    unverified: "Check the helper’s reading and membership in Home Assistant.",
  };
  const sources = new Set(row.sources).size;
  const role = required ? `The Taxis setup for ${goal.label.toLowerCase()} uses this helper.` : `This helper can support ${goal.label.toLowerCase()}.`;
  return {
    key: row.key,
    entityId: row.canonicalId,
    existingEntityId,
    label: row.name,
    status,
    reason: `${role} ${sources ? `${sources} ${sources === 1 ? "source" : "sources"} in the current plan. ` : ""}${guidance[status]}`,
    next: pending ? changesAction : { kind: "helpers", label: existingEntityId ? "Inspect helper evidence" : "Review helper plan" },
  };
}

function roomOutcomes(
  h: Hierarchy,
  assessment: AreaReadiness | undefined,
  inv: AreaInventory,
  evidence: ReadonlyMap<string, EquipmentEvidence>,
  inventory: InventorySettings,
  parameters: ParameterSettings | null,
) {
  const outcomes: RoomReportOutcome[] = [];
  const helpers = new Map<string, RoomReportHelper>();
  const issues = new Map<string, RoomReportIssue>();
  if (!assessment) return { outcomes, helpers: [], issues: [] };
  const addIssue = (key: string, issue: RoomReportIssue) => {
    if (!issues.has(key)) issues.set(key, issue);
  };
  for (const goal of relevantOutcomes(assessment, inv, evidence, h, inventory)) {
    const gaps: RoomReportIssue[] = [];
    const prerequisites = requiredChecks(h, goal, assessment, inv, parameters).map((check): RoomReportPrerequisite => {
      const gap = outcomeGap(check, goal, evidence);
      if (gap) {
        gaps.push(gap);
        addIssue(JSON.stringify([check.key, gap.kind, gap.entityIds]), gap);
      }
      const entityIds = gap?.entityIds ?? [...new Set(check.usableEntityIds)].filter((id) => evidence.get(id)?.state === "reporting").sort(compare);
      return { label: check.label, entityIds, reporting: !gap };
    });
    const allRequiredReporting = gaps.length === 0;
    for (const helper of goal.helpers) {
      const result = helperEvidence(h, goal, helper);
      if (!result) continue;
      if (!helpers.has(result.entityId)) helpers.set(result.entityId, result);
      // Avoid demanding a helper before the sources it needs have been established.
      if (!goal.selected || !helper.required || result.status === "ready" || !allRequiredReporting) continue;
      const issue: RoomReportIssue = {
        kind: "helper",
        helper: result.key,
        label: result.label,
        detail: result.reason,
        entityIds: result.existingEntityId ? [result.existingEntityId] : [],
        outcome: goal.key,
        next: result.next,
      };
      gaps.push(issue);
      addIssue(result.entityId, issue);
    }
    outcomes.push({
      key: goal.key,
      label: goal.label,
      selected: goal.selected,
      required: prerequisites.length,
      reporting: prerequisites.filter((item) => item.reporting).length,
      prerequisites,
      issues: gaps,
    });
  }
  return { outcomes, helpers: [...helpers.values()], issues: [...issues.values()] };
}

function buildRoom(
  h: Hierarchy,
  room: AreaNode,
  assessment: AreaReadiness | undefined,
  inventory: InventorySettings,
  parameters: ParameterSettings | null,
  settingsLoaded: boolean,
  excluded: ReadonlySet<string>,
  pending: ReturnType<typeof pendingRoomEvidence>,
  floor: string | null,
  ref: number,
): RoomReportRoom {
  const inv = areaInventory(h, inventory, room.id, excluded);
  const { equipment, evidence } = roomEquipment(h, room, inv, inventory, excluded, pending.entities);
  const { outcomes, helpers, issues } = roomOutcomes(h, assessment, inv, evidence, inventory, parameters);
  for (const state of equipmentGaps) {
    const already = new Set(issues.filter((issue) => issue.kind === state).flatMap(({ entityIds }) => entityIds));
    const remaining = [...evidence.values()]
      .filter((item) => item.state === state && !already.has(item.entity.entityId))
      .map(({ entity }) => entity.entityId)
      .sort(compare);
    if (remaining.length)
      issues.push({
        kind: state,
        label: state === "unavailable" ? "Equipment unavailable" : state === "restored" ? "Restored equipment state" : "Equipment reading unverified",
        detail: stateAdvice[state],
        entityIds: remaining,
        next: equipmentAction,
      });
  }
  const queued = pending.rooms.has(room.id) || room.id.startsWith("new:") || helpers.some(({ status }) => status === "queued");
  if (queued && !issues.some(({ kind }) => kind === "queued"))
    issues.push({
      kind: "queued",
      label: "Room changes queued",
      detail: "This room has queued changes. Recheck the room after reviewing them.",
      entityIds: [],
      next: changesAction,
    });
  const urgent = issues.find(({ kind }) => kind === "unavailable" || kind === "disabled");
  const first = urgent ?? issues.find(({ kind }) => kind === "queued") ?? issues[0];
  if (first && issues[0] !== first) issues.unshift(...issues.splice(issues.indexOf(first), 1));
  const ready = settingsLoaded && Boolean(assessment) && equipment.reporting > 0;
  const priority: RoomReportPriority = urgent ? "attention" : first ? "review" : ready ? "ready" : equipment.assigned > 0 ? "review" : "no-evidence";
  return {
    ref,
    areaId: room.id,
    name: room.name,
    floor,
    priority,
    equipment,
    outcomes,
    helpers,
    issues,
    next: first?.next ?? (equipment.reporting ? roomAction : equipment.assigned ? equipmentAction : null),
  };
}

export function buildHomeRoomReport({ h, inventory, naming, parameters, guide, installed, changes, assessments }: HomeRoomReportInput): HomeRoomReport {
  const loaded = inventory !== null && naming !== null && parameters !== null && guide !== null;
  const assessed = new Map(
    (assessments ?? (loaded ? assessHouse(h, inventory, naming, parameters, guide, installed, changes) : [])).map((area) => [area.areaId, area]),
  );
  const floors = new Map(h.floors.map(({ id, name }) => [id, name]));
  const pending = pendingRoomEvidence(h, changes);
  const excluded = naming ? helperExclusions(h, naming) : () => new Set<string>();
  const allAreas = Object.values(h.areas).sort((a, b) => Number(a.id.startsWith("new:")) - Number(b.id.startsWith("new:")) || compare(a.id, b.id));
  const rooms = allAreas.map((room, index) =>
    buildRoom(
      h,
      room,
      assessed.get(room.id),
      inventory ?? EMPTY_INVENTORY,
      parameters,
      loaded,
      excluded(room.id),
      pending,
      room.floorId ? (floors.get(room.floorId) ?? null) : null,
      index + 1,
    ),
  );
  const selectedGap = (room: RoomReportRoom) => room.outcomes.some(({ selected, issues }) => selected && issues.length > 0);
  rooms.sort((a, b) => priorities.indexOf(a.priority) - priorities.indexOf(b.priority) || Number(selectedGap(b)) - Number(selectedGap(a)) || a.ref - b.ref);
  const coverage = {
    areas: allAreas.length,
    assessed: allAreas.filter(({ id }) => assessed.has(id)).length,
    unassigned: [...new Set(h.unassignedEntityIds)].filter((id) => {
      const entity = h.entities[id];
      return entity && !entity.areaId && !entity.maintenance && defaultCapability(entity) && organizeEntityType(entity) === "entities";
    }).length,
    pendingChanges: changes.length,
  };
  const caveats: RoomReportCaveat[] = [];
  if (!loaded) caveats.push("settings");
  if (coverage.assessed < coverage.areas) caveats.push("assessments");
  if (!installed) caveats.push("recipe-read");
  if (changes.length) caveats.push("pending");
  return { rooms, coverage, caveats };
}

// Every field is projected explicitly. Local room and entity IDs, names, configuration,
// free text, timestamps and readings stay on the report that owns each opaque reference.
export function projectHomeRoomReport(report: HomeRoomReport) {
  const issueKinds = (issues: readonly RoomReportIssue[]) => [...new Set(issues.map(({ kind }) => kind))];
  const { areas, assessed, unassigned, pendingChanges } = report.coverage;
  return {
    coverage: { areas, assessed, unassigned, pendingChanges },
    caveats: [...report.caveats],
    rooms: report.rooms.map(({ ref, priority, equipment, outcomes, helpers, issues, next }) => {
      const { devices, sensors, lights, assigned, reporting, disabled, restored, unavailable, unverified, excluded, queued } = equipment;
      const gaps = outcomes.flatMap(({ key: outcome, selected, issues }) =>
        issues.map(({ kind: issue, requirement, helper }): { outcome: RoomAutomationKey; requirement: RoomReportRequirement; issue: RoomReportIssueKind } => {
          if (selected && issue === "helper") {
            const helperKey = HELPER_KEYS.find((known) => known === helper);
            return { outcome, requirement: helperKey ? `helper-${helperKey}` : "helper", issue };
          }
          return { outcome, requirement: equipmentRequirements.find((known) => known === requirement) ?? "other", issue };
        }),
      );
      return {
        ref,
        priority,
        equipment: { devices, sensors, lights, assigned, reporting, disabled, restored, unavailable, unverified, excluded, queued },
        outcomes: outcomes.map(({ key, selected, required, reporting, issues }) => ({ key, selected, required, reporting, issues: issueKinds(issues) })),
        helpers: helpers.map(({ key, status }) => ({ key, status })),
        issues: issueKinds(issues),
        next: next?.kind ?? null,
        gaps,
      };
    }),
  };
}

export type HomeRoomReportProjection = ReturnType<typeof projectHomeRoomReport>;
