import type { DeviceItem, EntityItem, Hierarchy } from "./types.ts";

// Suggestions use exact words, never fuzzy spelling or a list of home-specific
// names. A suggestion is only a proposal; accepting it still queues Changes.
type AreaName = { id: string; name: string };
export type AreaSuggestion = { areaId: string; source: "name" | "entityId" };
const words = (value: string) =>
  value
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];

// Every call reads every area's name, so each is split into words only once.
const prepared = new WeakMap<AreaName, { name: string; parts: string[]; idParts: string[] }>();
function partsOf(area: AreaName) {
  let found = prepared.get(area);
  if (found?.name !== area.name) prepared.set(area, (found = { name: area.name, parts: words(area.name), idParts: words(area.id) }));
  return found;
}

function findMatches(value: string, areas: readonly AreaName[], useAreaId = false) {
  const tokens = words(value);
  const found: { id: string; start: number; end: number }[] = [];
  for (const area of areas) {
    const { parts, idParts } = partsOf(area);
    for (const phrase of useAreaId ? [parts, idParts] : [parts])
      for (let start = 0; phrase.length && start + phrase.length <= tokens.length; start++)
        if (phrase.every((word, offset) => tokens[start + offset] === word)) found.push({ id: area.id, start, end: start + phrase.length });
  }
  return found;
}

function match(value: string, areas: readonly AreaName[]): string | null | undefined {
  const candidates = findMatches(value, areas);
  if (!candidates.length) return undefined;
  const leading = candidates.filter(({ start }) => start === 0);
  const longest = Math.max(...leading.map(({ end }) => end));
  const preferred = leading.length ? leading.filter(({ end }) => end === longest) : candidates;
  const ids = new Set(preferred.map(({ id }) => id));
  return ids.size === 1 ? ids.values().next().value : null;
}

const objectIdOf = (entityId: string) => entityId.slice(entityId.indexOf(".") + 1);

export function suggestEntityArea(name: string, entityId: string, areas: readonly AreaName[]): AreaSuggestion | null {
  const named = match(name, areas);
  if (named !== undefined) return named ? { areaId: named, source: "name" } : null;
  const fromId = match(objectIdOf(entityId), areas);
  return fromId ? { areaId: fromId, source: "entityId" } : null;
}

export type PlacementEvidence = { source: "Entity name" | "Entity ID" | "Device name"; text: string };
export type AreaPlacement = { kind: "suggestion"; areaId: string; evidence: PlacementEvidence[] } | { kind: "ambiguous" } | { kind: "none" };

/** Resolve only when the available names agree on an existing room. A longer
 * name can absorb a shorter one inside it, but separate room mentions conflict. */
export function suggestAreaPlacement(subject: { entityName?: string; entityId?: string; deviceName?: string }, areas: readonly AreaName[]): AreaPlacement {
  const evidence: PlacementEvidence[] = [];
  if (subject.entityName) evidence.push({ source: "Entity name", text: subject.entityName });
  if (subject.entityId) evidence.push({ source: "Entity ID", text: subject.entityId });
  if (subject.deviceName) evidence.push({ source: "Device name", text: subject.deviceName });
  const matched: PlacementEvidence[] = [];
  const ids = new Set<string>();
  const existingAreas = areas.filter((area) => !area.id.startsWith("new:"));
  for (const item of evidence) {
    const isId = item.source === "Entity ID";
    const candidates = findMatches(isId ? objectIdOf(item.text) : item.text, existingAreas, isId);
    if (!candidates.length) continue;
    matched.push(item);
    for (const candidate of candidates) {
      const shadowed = candidates.some(
        (other) => other.start <= candidate.start && other.end >= candidate.end && other.end - other.start > candidate.end - candidate.start,
      );
      if (!shadowed) ids.add(candidate.id);
    }
  }
  if (ids.size > 1) return { kind: "ambiguous" };
  const areaId = ids.values().next().value;
  return areaId ? { kind: "suggestion", areaId, evidence: matched } : { kind: "none" };
}

// What each tab of "Not in any area" offers, for the tabs and for those who count them.
export const deviceSuggestion = (h: Hierarchy, device: DeviceItem, areas: readonly AreaName[] = Object.values(h.areas)) =>
  suggestAreaPlacement({ deviceName: device.name }, areas);

export function entitySuggestion(h: Hierarchy, entity: EntityItem, areas: readonly AreaName[] = Object.values(h.areas)) {
  const deviceName = entity.deviceId ? (h.devices[entity.deviceId]?.name ?? entity.deviceId) : "";
  return suggestAreaPlacement({ entityName: entity.name, entityId: entity.entityId, deviceName }, areas);
}

/** Why the Entities tab can't assign this one, or null. */
export const entityAssignBlock = (e: EntityItem) =>
  !e.inRegistry ? "Not in the entity registry" : e.needsOwnName && !e.customName ? "Assign its device in Devices first." : null;

/**
 * These entities without a room, counted as things: each device once, and each
 * entity that has none. `tab` is where most of the suggestions are offered.
 */
export function suggestedThings(h: Hierarchy, ids: readonly string[]): { total: number; suggested: number; tab: "devices" | "entities" } {
  const areas = Object.values(h.areas);
  const things = new Set<string>();
  const onDevices = new Set<string>();
  const onEntities = new Set<string>();
  const devices = new Map<string, boolean>();
  let listed = false;
  for (const id of ids) {
    const entity = h.entities[id];
    if (!entity) continue;
    const thing = entity.deviceId ?? id;
    things.add(thing);
    const device = entity.deviceId ? h.devices[entity.deviceId] : undefined;
    if (device && device.areaId === null && !device.disabled) {
      listed = true;
      let offered = devices.get(device.id);
      if (offered === undefined) devices.set(device.id, (offered = deviceSuggestion(h, device, areas).kind === "suggestion"));
      if (offered) onDevices.add(thing);
    }
    if (!entityAssignBlock(entity) && entitySuggestion(h, entity, areas).kind === "suggestion") onEntities.add(thing);
  }
  const suggested = new Set([...onDevices, ...onEntities]).size;
  const tab = (suggested ? onEntities.size > onDevices.size : !listed) ? "entities" : "devices";
  return { total: things.size, suggested, tab };
}
