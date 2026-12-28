// Entities with no area whose names say which room they belong to, and the
// rooms and entities a queued change is moving. Used by the rooms list and by
// what each room can do.
import { suggestAreaPlacement } from "./area-suggestion.ts";
import { equipmentIsReporting } from "./guide-automations.ts";
import type { helperExclusions } from "./helpers.ts";
import { defaultCapability, kindAllowed, type InventorySettings } from "./inventory.ts";
import { organizeEntityType } from "./organize.ts";
import type { Change, EntityItem, Hierarchy } from "./types.ts";

export type Assignment = { entity: EntityItem; capability: NonNullable<ReturnType<typeof defaultCapability>> };

const words = (value: string) =>
  value
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

export function queuedAssignments(h: Hierarchy, changes: readonly Change[]) {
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

export function suggestedAssignments(h: Hierarchy, inventory: InventorySettings, excluded: ReturnType<typeof helperExclusions>, pending: ReadonlySet<string>) {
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
