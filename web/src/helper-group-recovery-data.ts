import { areaInventory, defaultCapability, type Capability, type InventorySettings } from "../../shared/inventory.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import type { Change, EntityItem, Hierarchy } from "../../shared/types.ts";
import type { HelperMember } from "./helper-evidence-data.ts";

const editableDomains = new Set(["binary_sensor", "light", "media_player"]);

function sourceCapability(group: EntityItem, entity: EntityItem): Capability | null {
  if (entity.domain !== group.domain) return null;
  const capability = defaultCapability(entity);
  if (!capability) return null;
  // Generic opening sensors could belong to either a door or a window.
  switch (capability) {
    case "motion":
    case "presence":
    case "door":
    case "window":
    case "lights":
    case "speaker":
    case "tv":
      return entity.deviceClass === "opening" ? null : capability;
    default:
      return null;
  }
}

export function groupRecovery(h: Hierarchy, group: EntityItem, members: readonly HelperMember[], inventory: InventorySettings) {
  if (group.platform !== "group") return [];
  const problems = members.filter(({ state }) => state !== "Reporting");
  if (!problems.length) return [];
  const areaId = group.areaId;
  if (!areaId || !editableDomains.has(group.domain)) return problems.map((member) => ({ member, options: [] }));

  const siblingIds = new Set(members.map(({ id }) => id));
  const siblingDevices = new Set(members.flatMap(({ entity }) => (entity?.deviceId ? [entity.deviceId] : [])));
  const siblingNames = new Set(members.flatMap(({ entity }) => (entity ? [entity.name.trim().toLowerCase()] : [])));
  const known = members.flatMap(({ entity }) => (entity ? [entity] : []));
  const evidence = known.filter((entity) => entity.areaId === areaId && organizeEntityType(entity) === "entities");
  const groupCapability = sourceCapability(group, group);
  // A missing entity brings no metadata of its own. Base its role on the
  // group's class and/or agreeing local members, never on a name or ID.
  const knownCapability = evidence.length === known.length ? sourceCapability(group, evidence[0] ?? group) : null;
  const inferred = knownCapability && evidence.every((entity) => sourceCapability(group, entity) === knownCapability) ? knownCapability : null;
  const rows = areaInventory(h, inventory, areaId);

  return problems.map((member) => {
    const old = member.entity;
    const capability =
      member.state === "Missing" && (!groupCapability || groupCapability === inferred)
        ? inferred
        : (member.state === "Unavailable" || (member.state === "No usable state" && old?.restored)) && old && evidence.includes(old)
          ? sourceCapability(group, old)
          : null;
    if (!capability) return { member, options: [] };
    const priorRow = old && rows[capability].find((row) => row.entityId === old.entityId);
    const peerClass = evidence[0]?.deviceClass;
    const deviceClass = old?.deviceClass ?? group.deviceClass ?? (evidence.every((entity) => entity.deviceClass === peerClass) ? peerClass : null);
    if (group.domain === "binary_sensor" && !deviceClass) return { member, options: [] };
    const candidates = rows[capability].flatMap((row) => {
      const entity = h.entities[row.entityId];
      if (!entity || !row.counts || row.flags.length || row.bed || entity.disabled || entity.hidden || entity.restored || !entity.inRegistry) return [];
      if (siblingIds.has(entity.entityId) || siblingNames.has(entity.name.trim().toLowerCase()) || organizeEntityType(entity) !== "entities") return [];
      if (sourceCapability(group, entity) !== capability || (deviceClass && deviceClass !== entity.deviceClass)) return [];
      if ((priorRow?.role && priorRow.role !== row.role) || (priorRow?.light && priorRow.light !== row.light)) return [];
      if (entity.domain === "binary_sensor" ? entity.state !== "on" && entity.state !== "off" : !entity.state) return [];
      if (entity.deviceId) {
        const device = h.devices[entity.deviceId];
        if (!device || device.disabled || device.isService || siblingDevices.has(device.id) || (device.areaId && device.areaId !== areaId)) return [];
        // Multiple signals of this kind on one device can be separate zones
        // or duplicate endpoints. The registry does not verify their coverage.
        if (device.entityIds.some((id) => id !== entity.entityId && h.entities[id] && sourceCapability(group, h.entities[id]) === capability)) return [];
      }
      return [entity];
    });
    const names = new Map<string, number>();
    for (const entity of candidates) {
      const name = entity.name.trim().toLowerCase();
      names.set(name, (names.get(name) ?? 0) + 1);
    }
    return { member, options: candidates.filter((entity) => names.get(entity.name.trim().toLowerCase()) === 1) };
  });
}

export function hasRecoveryConflict(h: Hierarchy, changes: readonly Change[], group: EntityItem, members: readonly string[]): boolean {
  const ids = new Set([group.entityId, ...group.members, ...members]);
  const devices = new Set([...ids].flatMap((id) => (h.entities[id]?.deviceId ? [h.entities[id].deviceId] : [])));
  return changes.some((change) => {
    if (change.kind === "entity") return ids.has(change.targetId) || (typeof change.after.new_entity_id === "string" && ids.has(change.after.new_entity_id));
    if (change.kind === "helper") return ids.has(change.targetId);
    if (change.kind === "device") return devices.has(change.targetId);
    return change.kind === "area" && change.targetId === group.areaId && "labels" in change.after;
  });
}
