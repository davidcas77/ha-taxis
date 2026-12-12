import type { AreaReadiness, RoomAutomation } from "../../shared/guide.ts";
import { equipmentIsReporting } from "../../shared/guide-automations.ts";
import { entityIdsIn, ENTITY_DOMAINS } from "../../shared/health-scan.ts";
import { helperExclusions } from "../../shared/helpers.ts";
import { areaChoice, areaInventory, tvOccupancyNotApplicable, type AreaInventory, type Capability, type InventorySettings } from "../../shared/inventory.ts";
import { areaCodes, type NamingSettings } from "../../shared/naming.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import { roleLights, type ParameterSettings } from "../../shared/parameters.ts";
import { automationIdFor, type RecipeInstalled } from "../../shared/recipes.ts";
import { isHelperEntity } from "../../shared/roles.ts";
import type { AreaNode, Change, EntityItem, Hierarchy } from "../../shared/types.ts";
import { isEmptyRoom } from "./home-dashboard-data.ts";
import { integrationIncidents } from "./integration-incidents.ts";

const auxiliaryCapabilities = ["thermostat", "speaker", "tv", "cover", "fan"] as const satisfies readonly Capability[];
const auditSensors = [
  "motion",
  "presence",
  "door",
  "window",
  "temperature",
  "humidity",
  "illuminance",
  "power",
  "leak",
] as const satisfies readonly Capability[];

export type SharedMotionInputs = { groups: EntityItem[]; inputs: EntityItem[] };

function isVisibleInput(h: Hierarchy, entity: EntityItem): boolean {
  return !entity.hidden && !entity.disabled && !entity.maintenance && !entity.restored && !(entity.deviceId && h.devices[entity.deviceId]?.disabled);
}

function sharedMotionInputs(h: Hierarchy, areaId: string, helpers: readonly { entity: EntityItem }[]): SharedMotionInputs[] {
  const matches = new Map<string, SharedMotionInputs>();
  for (const { entity: group } of helpers) {
    if (group.domain !== "binary_sensor" || group.platform !== "group" || (group.areaId && group.areaId !== areaId) || !isVisibleInput(h, group)) continue;
    const ids = [...new Set(group.members)].sort();
    if (ids.length === 0 || ids.length !== group.members.length) continue;

    const inputs = ids.flatMap((id) => {
      const input = Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
      return input &&
        input.areaId === areaId &&
        input.domain === "binary_sensor" &&
        input.role === "motion" &&
        !isHelperEntity(input) &&
        isVisibleInput(h, input)
        ? [input]
        : [];
    });
    // Drop the whole candidate when any input is unverified. Comparing a subset can make different groups look the same.
    if (inputs.length !== ids.length) continue;
    const key = JSON.stringify(ids);
    const match = matches.get(key);
    if (match) match.groups.push(group);
    else matches.set(key, { groups: [group], inputs });
  }
  return [...matches.values()].filter(({ groups }) => groups.length > 1);
}

export function auditGoalList(
  automations: readonly RoomAutomation[],
  inv: AreaInventory,
  outside: boolean,
  tvExcluded: boolean,
  preferences: Partial<Record<RoomAutomation["key"], boolean>>,
) {
  const occupancy =
    inv.motion.some((row) => row.counts) ||
    inv.presence.some((row) => row.counts && !row.bed) ||
    (!tvExcluded && inv.tv.some((row) => row.counts && (row.tvOccupancyRole === "starts" || row.tvOccupancyRole === "holds")));
  const applicable: Record<RoomAutomation["key"], boolean> = {
    motion_lights: !outside && inv.lights.length > 0,
    occupancy,
    area_climate: inv.thermostat.length > 0,
    media_off: occupancy && inv.speaker.concat(inv.tv).some((row) => row.counts),
    bathroom_fan: inv.fan.some((row) => row.counts),
    exterior_lights: outside && inv.lights.length > 0,
    left_open: inv.door.length + inv.window.length > 0,
    appliance_done: inv.power.some((row) => row.appliance),
  };
  const existing = (goal: RoomAutomation) => goal.installed || goal.runtime !== "unknown";
  return automations
    .filter((goal) => goal.selected || existing(goal) || (preferences[goal.key] !== false && applicable[goal.key]))
    .sort((a, b) => Number(b.selected) - Number(a.selected) || Number(Boolean(existing(b))) - Number(Boolean(existing(a))));
}

export function roomAudit(
  h: Hierarchy,
  room: AreaNode,
  inventory: InventorySettings,
  naming: NamingSettings,
  parameters: ParameterSettings,
  assessment: AreaReadiness | null,
  installed: RecipeInstalled | null,
  changes: readonly Change[],
) {
  const allEntities = room.entityIds.flatMap((id) => (h.entities[id] ? [h.entities[id]] : []));
  const inv = areaInventory(h, inventory, room.id, helperExclusions(h, naming)(room.id));
  const assignedHelpers = new Set(allEntities.filter((entity) => organizeEntityType(entity) === "helpers").map(({ entityId }) => entityId));
  const referenced = new Set<string>();
  let occupancyInputs: Record<string, unknown> | undefined;
  if (installed && assessment?.automations.some(({ installed }) => installed)) {
    const code = areaCodes(h, naming)[room.id].code;
    for (const automation of assessment.automations) {
      const inputs = installed.automations[automationIdFor(automation.key, code)]?.input;
      for (const id of entityIdsIn(inputs, ENTITY_DOMAINS)) referenced.add(id);
      if (automation.key === "occupancy" && automation.installed) occupancyInputs = inputs;
    }
  }
  const helpers = Object.values(h.entities)
    .flatMap((entity) => {
      if (organizeEntityType(entity) !== "helpers") return [];
      const assigned = assignedHelpers.has(entity.entityId);
      const usedByRecipe = referenced.has(entity.entityId);
      const localMembers = entity.areaId === null && entity.members.length > 0 && entity.members.every((id) => h.entities[id]?.areaId === room.id);
      return assigned || usedByRecipe || localMembers
        ? [{ entity, relation: assigned ? "Assigned here" : usedByRecipe ? "Referenced by a Taxis room rule" : "All reported members are in this room" }]
        : [];
    })
    .sort((a, b) => a.entity.name.localeCompare(b.entity.name) || a.entity.entityId.localeCompare(b.entity.entityId));
  const roomChange = changes.some((change) => {
    if (change.after?.area_id === room.id || change.before?.area_id === room.id) return true;
    if (change.kind === "area") return change.targetId === room.id;
    if (change.kind === "device") return room.deviceIds.includes(change.targetId);
    if (change.kind === "entity")
      return (
        room.entityIds.includes(change.targetId) || (typeof change.after.new_entity_id === "string" && room.entityIds.includes(change.after.new_entity_id))
      );
    return false;
  });
  const nightLights = roleLights(parameters, room.id, inv.lights, "night_lights");
  const individual = (capabilities: readonly Capability[]) =>
    capabilities
      .flatMap((key) => inv[key])
      .filter((row) => {
        const entity = h.entities[row.entityId];
        return organizeEntityType(entity) !== "helpers" && (row.capability !== "fan" || entity.domain !== "switch" || row.counts);
      });
  const sensors = individual(auditSensors);
  const { incidents } = integrationIncidents(h);
  const affectedIntegrations = incidents.filter(({ roomIds, unverified }) => roomIds.includes(room.id) || unverified.some(({ areaId }) => areaId === room.id));
  return {
    active: allEntities.filter((entity) => !entity.disabled).length,
    devices: room.deviceIds.length,
    empty: isEmptyRoom(room),
    roomChange,
    occupancyInputs,
    sensors,
    controls: individual(auxiliaryCapabilities),
    lights: individual(["lights"]),
    helpers,
    motionInputMatches: roomChange ? [] : sharedMotionInputs(h, room.id, helpers),
    integrations: affectedIntegrations,
    nightLights,
    goals: assessment
      ? auditGoalList(
          assessment.automations,
          inv,
          areaChoice(inventory, room.id, h).type === "exterior",
          tvOccupancyNotApplicable(inventory, room.id),
          inventory.areas[room.id]?.recipePreferences ?? {},
        )
      : [],
  };
}

export function roomReading(entity: EntityItem, capability?: Capability): string {
  if (entity.disabled) return "Disabled";
  if (entity.restored) return "Restored state";
  const reporting = capability ? equipmentIsReporting(entity, capability) : !!entity.state && !["unknown", "unavailable"].includes(entity.state);
  if (!reporting) return entity.state === "unavailable" ? "Unavailable" : "No usable reading";
  return entity.unit ? `${entity.state} ${entity.unit}` : (entity.state ?? "No usable reading");
}
