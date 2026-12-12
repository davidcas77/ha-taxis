import { areaHasRoomType } from "../../shared/area-room-types.ts";
import { suggestAreaPlacement } from "../../shared/area-suggestion.ts";
import type { AreaReadiness, AutomationEquipmentCheck, RoomAutomation, RoomAutomationKey } from "../../shared/guide.ts";
import { equipmentIsReporting } from "../../shared/guide-automations.ts";
import { canonicalId, helperExclusions, helperSuffixes } from "../../shared/helpers.ts";
import { areaChoice, areaInventory, defaultCapability, kindAllowed, tvOccupancyNotApplicable, type InventorySettings } from "../../shared/inventory.ts";
import { areaCodes, type NamingSettings } from "../../shared/naming.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import { roleLights, type ParameterSettings } from "../../shared/parameters.ts";
import type { RecipeInstalled } from "../../shared/recipes.ts";
import type { Change, EntityItem, Hierarchy } from "../../shared/types.ts";
import { groupHomeRooms, isEmptyRoom } from "./home-dashboard-data.ts";
import { integrationIncidents } from "./integration-incidents.ts";
import { auditGoalList } from "./room-audit-data.ts";

type Summary = { title: string; detail: string; attention: boolean };
type Assignment = { entity: EntityItem; capability: NonNullable<ReturnType<typeof defaultCapability>> };

export type RoomOverview = {
  empty: boolean;
  equipment: string;
  next: Summary;
  assignments: boolean;
  outcomes: Map<RoomAutomationKey, Summary>;
};

const summary = (title: string, detail: string, attention = false): Summary => ({ title, detail, attention });
const quantity = (count: number, noun: string, plural = `${noun}s`) => `${count.toLocaleString()} ${count === 1 ? noun : plural}`;
const equipmentNoun = (count: number) => `${count.toLocaleString()} equipment ${count === 1 ? "entity" : "entities"}`;
const words = (value: string) =>
  value
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

function queuedAssignments(h: Hierarchy, changes: readonly Change[]) {
  const rooms = new Set<string>();
  const pending = new Set<string>();
  const deviceMoves = new Map(
    changes.filter(({ kind, after }) => kind === "device" && Object.hasOwn(after, "area_id")).map((change) => [change.targetId, change]),
  );
  const addRoom = (id: unknown) => {
    if (typeof id === "string" && Object.hasOwn(h.areas, id)) rooms.add(id);
  };
  for (const change of changes) {
    const { kind, targetId, before, after } = change;
    if (kind === "device" && deviceMoves.has(targetId)) {
      addRoom(before.area_id);
      addRoom(after.area_id);
      for (const id of h.devices[targetId]?.entityIds ?? []) {
        if (h.entities[id] && !h.entities[id].ownAreaId) pending.add(id);
      }
    } else if (kind === "entity") {
      const id = typeof after.new_entity_id === "string" ? after.new_entity_id : targetId;
      const entity = h.entities[id];
      if (Object.hasOwn(after, "area_id")) {
        const device = entity?.deviceId ? h.devices[entity.deviceId] : undefined;
        const move = device && deviceMoves.get(device.id);
        addRoom(before.area_id ?? (move ? move.before.area_id : device?.areaId));
        addRoom(entity?.areaId ?? after.area_id);
        pending.add(id);
      }
      if (["new_entity_id", "device_class", "disabled_by"].some((key) => Object.hasOwn(after, key))) pending.add(id);
    }
  }
  return { rooms, pending };
}

function suggestedAssignments(h: Hierarchy, inventory: InventorySettings, excluded: ReturnType<typeof helperExclusions>, pending: ReadonlySet<string>) {
  const byRoom = new Map<string, Assignment[]>();
  type Area = { id: string; name: string };
  const names = new Map<string, Area[]>();
  const ids = new Map<string, Area[]>();
  for (const area of Object.values(h.areas)) {
    if (area.id.startsWith("new:")) continue;
    for (const [value, index] of [
      [area.name, names],
      [area.id, ids],
    ] as const) {
      const key = words(value).join(" ");
      if (!key) continue;
      const matches = index.get(key) ?? [];
      matches.push(area);
      index.set(key, matches);
    }
  }
  // Shortlist exact phrases before asking the existing resolver to check agreement across names and IDs.
  const addMatches = (matches: Set<Area>, value: string, indexes: readonly ReadonlyMap<string, Area[]>[]) => {
    const tokens = words(value);
    for (let start = 0; start < tokens.length; start++) {
      let phrase = "";
      for (let end = start; end < tokens.length; end++) {
        phrase += (end === start ? "" : " ") + tokens[end];
        for (const index of indexes) for (const room of index.get(phrase) ?? []) matches.add(room);
      }
    }
  };
  for (const id of h.unassignedEntityIds) {
    const entity = h.entities[id];
    if (!entity?.inRegistry || entity.areaId || entity.maintenance || pending.has(id) || organizeEntityType(entity) === "helpers") continue;
    const base = defaultCapability(entity);
    const choice = inventory.entities[id];
    if (!base || choice?.counts === false || (entity.domain === "switch" && (entity.hidden || choice?.counts !== true))) continue;
    const capability = choice?.kind && kindAllowed(base, choice.kind) ? choice.kind : base;
    if (!equipmentIsReporting(entity, capability)) continue;
    const device = entity.deviceId ? h.devices[entity.deviceId] : undefined;
    const matches = new Set<Area>();
    addMatches(matches, entity.name, [names]);
    addMatches(matches, id.slice(id.indexOf(".") + 1), [names, ids]);
    if (device) addMatches(matches, device.name, [names]);
    if (matches.size === 0) continue;
    const placement = suggestAreaPlacement({ entityName: entity.name, entityId: id, deviceName: device?.name }, [...matches]);
    if (placement.kind !== "suggestion" || excluded(placement.areaId).has(id)) continue;
    const list = byRoom.get(placement.areaId) ?? [];
    list.push({ entity, capability });
    byRoom.set(placement.areaId, list);
  }
  return byRoom;
}

function checkSummary(h: Hierarchy, check: AutomationEquipmentCheck, candidates: readonly Assignment[], more: number): Summary {
  const subject = check.label.replace(/^An? /, "");
  const label = subject.charAt(0).toUpperCase() + subject.slice(1);
  const other = more ? ` · ${quantity(more, "other required input")} to review` : "";
  const candidate = candidates.find(({ capability }) => check.capabilities.includes(capability));
  const first = h.entities[check.entityIds[0]];
  switch (check.status) {
    case "queued":
      return summary(`${label} · assignment queued`, `Review ${h.entities[check.queuedEntityIds[0]]?.name ?? label} in Changes.${other}`, true);
    case "unavailable": {
      const unreadable = check.entityIds
        .map((id) => h.entities[id])
        .find((entity) => entity && (entity.disabled || entity.restored || !entity.state || ["unknown", "unavailable"].includes(entity.state)));
      const name = unreadable?.name ?? first?.name ?? "The assigned equipment";
      const reading = unreadable?.disabled
        ? "is disabled"
        : unreadable?.restored
          ? "has only a restored state"
          : unreadable?.state === "unavailable"
            ? "reports unavailable"
            : "has no usable reading";
      return summary(`${label} · unavailable`, `${name} ${reading}.${other}`, true);
    }
    case "review":
      return summary(`${label} · needs selection`, `Review the role or inclusion of ${first?.name ?? "the equipment already in this room"}.${other}`, true);
    case "missing":
      return candidate
        ? summary(`${label} · possible assignment`, `${candidate.entity.name} is unassigned and may belong here.${other}`, true)
        : summary(`${label} · missing from the room`, `Review existing equipment and its area assignment.${other}`, true);
    default:
      return summary(label, "Reporting.");
  }
}

function outcomeSummary(
  h: Hierarchy,
  goal: RoomAutomation,
  disabled: boolean,
  installation: RecipeInstalled | null,
  references: readonly { name: string }[],
  candidates: readonly Assignment[],
  night: Summary | null,
): Summary {
  if (disabled) return summary("Excluded from the Taxis plan", "This outcome is turned off in this room’s recipe preferences.");
  const gaps = goal.required.filter(({ status }) => status !== "ready");
  if (goal.runtime === "disabled") return summary("Taxis rule disabled", "Review the existing rule before changing the setup.", goal.selected);
  if (goal.runtime === "unavailable") return summary("Taxis rule unavailable", "Check the existing rule in Home Assistant.", true);
  if (goal.runtime === "enabled" || goal.installed || references.length) {
    const title = goal.testCurrent ? "Room test recorded" : goal.stage === "test" ? "Test existing rule" : "Review existing control";
    const source =
      goal.runtime === "enabled"
        ? "The Taxis rule is enabled."
        : goal.installed
          ? "A Taxis rule is installed."
          : `${references[0].name} references the configured ${goal.key === "area_climate" ? "climate control" : "light group"}.`;
    const gap = gaps.length ? ` ${checkSummary(h, gaps[0], candidates, gaps.length - 1).title} for the Taxis setup.` : night ? ` ${night.title}.` : "";
    return summary(title, source + gap, goal.selected && !goal.testCurrent);
  }
  if (gaps.length) return checkSummary(h, gaps[0], candidates, gaps.length - 1);
  if (night) return night;
  if (goal.stage === "changes") return summary("Setup changes queued", "Review the equipment, helper, or rule changes for this outcome.", true);
  if (goal.stage === "helpers")
    return summary("Review required helpers", "Equipment is reporting. Check how it’s grouped or connected to the Taxis rule.", true);

  const inputSummary = `${quantity(goal.readyRequired, "required input")} reporting.`;
  if (!installation) return summary("Equipment reporting", `${inputSummary} Installation status is unverified.`);
  return summary(
    "Equipment reporting",
    `${inputSummary} ${goal.key === "motion_lights" ? "Check existing lighting rules inside the room." : "Review the outcome in the room."}`,
    goal.selected,
  );
}

export function roomsOverview(
  h: Hierarchy,
  settings: { inventory: InventorySettings; naming: NamingSettings; parameters: ParameterSettings; installed: RecipeInstalled | null } | null,
  areas: readonly AreaReadiness[],
  changes: readonly Change[],
): Map<string, RoomOverview> {
  const { rooms: assignmentChanges, pending } = queuedAssignments(h, changes);
  const excluded = settings && helperExclusions(h, settings.naming);
  const suggestions = settings && excluded ? suggestedAssignments(h, settings.inventory, excluded, pending) : new Map<string, Assignment[]>();
  const codes = settings?.installed ? areaCodes(h, settings.naming) : null;
  const lightSuffix = settings?.installed ? helperSuffixes(settings.naming).lights : "";
  const assessments = new Map(areas.map((area) => [area.areaId, area]));
  const integrationByRoom = new Map<string, { entryId: string; title: string; detail: string; entities: Set<string> }>();
  for (const { entry, status, unavailable, unverified } of integrationIncidents(h).incidents) {
    for (const entity of [...unavailable, ...unverified]) {
      const { areaId, entityId } = entity;
      if (!areaId || pending.has(entityId) || entity.maintenance || settings?.inventory.entities[entityId]?.counts === false) continue;
      const incident = integrationByRoom.get(areaId) ?? { entryId: entry.id, title: entry.title, detail: status, entities: new Set<string>() };
      if (incident.entryId !== entry.id) continue;
      incident.entities.add(entityId);
      integrationByRoom.set(areaId, incident);
    }
  }

  return new Map(
    Object.values(h.areas).map((room): [string, RoomOverview] => {
      const id = room.id;
      const roomSettings = settings?.inventory.areas[id];
      const empty = isEmptyRoom(room);
      const assignment = assignmentChanges.has(id);
      const candidates = suggestions.get(id) ?? [];
      const incident = integrationByRoom.get(id);
      const outcomes = new Map<RoomAutomationKey, Summary>();
      const assessment = assessments.get(id);
      let setup: Summary | undefined;
      let existing: Summary | undefined;
      let possible: Summary | undefined;
      let equipment = "";
      let unavailable = 0;

      if (settings && excluded) {
        const inv = areaInventory(h, settings.inventory, id, excluded(id));
        const reporting = { light: 0, sensor: 0, control: 0 };
        let omitted = 0;
        for (const row of Object.values(inv).flat()) {
          const entity = h.entities[row.entityId];
          if (organizeEntityType(entity) === "helpers" || (!row.counts && row.capability === "fan" && entity.domain === "switch")) continue;
          if (pending.has(row.entityId)) continue;
          if (!row.counts) omitted++;
          else if (!equipmentIsReporting(entity, row.capability)) unavailable++;
          else if (row.capability === "lights") reporting.light++;
          else if (["sensor", "binary_sensor"].includes(entity.domain)) reporting.sensor++;
          else reporting.control++;
        }
        equipment = [
          ...Object.entries(reporting).flatMap(([kind, count]) => (count > 0 ? [`${quantity(count, kind)} reporting`] : [])),
          ...(unavailable > 0 ? [`${equipmentNoun(unavailable)} without a usable reading`] : []),
          ...(omitted > 0 ? [`${equipmentNoun(omitted)} excluded from the plan`] : []),
        ].join(" · ");

        if (assessment) {
          const exterior = areaChoice(settings.inventory, id, h).type === "exterior";
          const preferences = roomSettings?.recipePreferences ?? {};
          const auditGoals = new Set(
            auditGoalList(assessment.automations, inv, exterior, tvOccupancyNotApplicable(settings.inventory, id), preferences).map(({ key }) => key),
          );
          const lightingReferences = codes ? (settings.installed?.controllers[canonicalId("light", codes[id].code, lightSuffix)] ?? []) : [];
          for (const goal of assessment.automations) {
            const cell = goal.recipes.find(({ key }) => key === goal.key)?.cell;
            const references = goal.key === "motion_lights" ? lightingReferences : (cell?.controlledBy ?? []);
            const hasExisting = goal.installed || goal.runtime !== "unknown" || references.length > 0;
            const explicit = goal.selected || preferences[goal.key] === true;
            if (preferences[goal.key] === false && !explicit && !hasExisting) continue;
            const ventilation = goal.key === "bathroom_fan" && areaHasRoomType(h, settings.inventory, id, "bathroom");
            const interiorLighting =
              goal.key === "motion_lights" && !exterior && (inv.motion.some(({ counts }) => counts) || inv.presence.some(({ counts }) => counts));
            const lightingAssignment =
              (goal.key === "motion_lights" && !exterior) || (goal.key === "exterior_lights" && exterior)
                ? goal.required.some(({ capabilities }) => candidates.some(({ capability }) => capabilities.includes(capability)))
                : false;
            if (!auditGoals.has(goal.key) && !explicit && !hasExisting && !ventilation && !interiorLighting && !lightingAssignment) continue;
            const lights = goal.key === "motion_lights" ? roleLights(settings.parameters, id, inv.lights, "night_lights").lights : [];
            const nightWanted = goal.key === "motion_lights" && assessment.choice?.goals.includes("night");
            const night =
              nightWanted && !lights.length
                ? summary("Night light needs selection", "Choose an existing light for the night role.", true)
                : nightWanted && !lights.some((entityId) => !pending.has(entityId) && equipmentIsReporting(h.entities[entityId], "lights"))
                  ? summary("Night light has no usable reading", "Review the chosen night light and its assignment.", true)
                  : null;
            const result = outcomeSummary(h, goal, preferences[goal.key] === false, settings.installed, references, candidates, night);
            outcomes.set(goal.key, result);
            if (explicit && preferences[goal.key] !== false && (!setup || (!setup.attention && result.attention))) {
              setup = { ...result, detail: `${goal.label}. ${result.detail}` };
            } else if (hasExisting && preferences[goal.key] !== false && (!existing || (!existing.attention && result.attention))) {
              existing = { ...result, detail: `${goal.label}. ${result.detail}` };
            } else if (!possible && preferences[goal.key] !== false && goal.readyRequired > 0) {
              possible = { ...result, title: `${goal.label} · ${result.title.toLowerCase()}`, attention: false };
            }
          }
        }
      }

      const next =
        [
          assignment && summary("Assignment changes queued", "Review the proposed room assignments in Changes.", true),
          incident && summary("Integration needs attention", `${incident.title} · ${equipmentNoun(incident.entities.size)} affected. ${incident.detail}`, true),
          setup?.attention && setup,
          existing?.attention && existing,
          unavailable > 0 && summary("Check equipment readings", "Some assigned equipment has no usable reading.", true),
          candidates.length > 0 &&
            summary(
              "Review possible assignments",
              `${candidates[0].entity.name}${candidates.length > 1 ? ` and ${quantity(candidates.length - 1, "other entity", "other entities")}` : ""} ${candidates.length === 1 ? "is" : "are"} unassigned and may belong here.`,
              true,
            ),
          setup,
          existing,
          possible,
          empty && summary("No devices or entities assigned", "Open the room to review its assignments."),
          !settings && summary("Equipment check pending", "Saved equipment settings have yet to load."),
        ].find((item): item is Summary => Boolean(item)) ?? summary("Review room setup", equipment ? "" : "No eligible equipment identified.");
      return [id, { empty, equipment, next, assignments: assignment || candidates.length > 0 || empty, outcomes }];
    }),
  );
}

export const ROOM_VIEWS = [
  { value: "all", label: "All rooms" },
  { value: "attention", label: "Needs attention" },
  { value: "assignments", label: "Assignments to review" },
  { value: "empty", label: "Empty areas" },
] as const;
export type RoomView = (typeof ROOM_VIEWS)[number]["value"];

export function filterRoomGroups(h: Hierarchy, query: string, overview: ReadonlyMap<string, RoomOverview>, view: RoomView, outcome: RoomAutomationKey | "") {
  return groupHomeRooms(h, query)
    .map((group) => ({
      ...group,
      rooms: group.rooms.filter(({ id }) => {
        const room = overview.get(id)!;
        const state = outcome ? room.outcomes.get(outcome) : room.next;
        if (!state) return false;
        if (view === "attention") return state.attention;
        if (view === "assignments") return room.assignments;
        if (view === "empty") return room.empty;
        return true;
      }),
    }))
    .filter(({ rooms }) => rooms.length > 0);
}
