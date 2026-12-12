import { ENTITY_ID_RE } from "../../shared/changes.ts";
import type { FloorPlan, PlanSignal } from "../../shared/floor-plan.ts";
import {
  classifyFloorPlanHistoryChannel,
  floorPlanHistoryChannel,
  type FloorPlanHistoryKind,
  type FloorPlanHistorySkipReason,
  type FloorPlanLinkHistoryChannel,
} from "../../shared/floor-plan-link-history.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { planArea, planEntity, type PlanReading, type RoomOpportunity } from "./floor-plan-opportunities.ts";

const issue = {
  unavailable: "Unavailable now",
  areaMismatch: "Different Home Assistant area",
  areaAbsent: "No Home Assistant area",
  unresolvedRoom: "Room area link needs review",
  areaOnly: "Area only",
  roleMismatch: "Drawn link and Home Assistant role differ",
  placement: "Drawing position needs review",
  repeated: "Linked to multiple openings or sensor positions",
} as const;

const skipIssue: Record<FloorPlanHistorySkipReason, string> = {
  missing: "Missing in Home Assistant",
  disabled: "Disabled in Home Assistant",
  unregistered: "No Home Assistant entity registry entry to verify the source",
  "unknown-integration": "Home Assistant did not identify the source integration",
  "unclear-id": "Entity ID could not be verified",
  "outside-domain": "Home Assistant entity type is outside this check",
  "unclear-area": "Home Assistant area assignment could not be verified",
  hidden: "Hidden in Home Assistant",
  maintenance: "Configuration or diagnostic entity",
  restored: "Home Assistant only reports a restored state",
  "switch-wrapper": "Switch shown as another entity type (Switch as X)",
  group: "Home Assistant group with combined states",
  helper: "Home Assistant helper",
  "camera-device": "Entity belongs to a camera device",
  "unknown-device": "Home Assistant device link could not be verified",
  "service-device": "Entity belongs to a Home Assistant service device",
  "unverified-role": "Role or device class could not be verified for this check",
};

type LinkUse = "fixture" | "pin" | PlanSignal["kind"];
type Position = { key: string; rooms: LinkRoom[]; owner?: LinkRoom; use: LinkUse; uncertain: boolean };
type Counts = { positions: number; linked: number; distinct: number };
export type LinkRoom = {
  key: string;
  opportunity: RoomOpportunity;
  label: string;
  unlinkedLights: number;
  unlinkedOpenings: number;
  reviewChannels: number;
};
export type PlanLink = {
  id: string;
  name: string;
  uses: LinkUse[];
  positions: number;
  roomKeys: string[];
  ownerKey: string;
  issues: string[];
  kind: FloorPlanHistoryKind | null;
  canOpenHistory: boolean;
  role: string;
  areaId: string | null;
  areaLabel: string;
};

const count = () => ({ positions: 0, linked: 0, ids: new Set<string>() });
function addCount(category: ReturnType<typeof count>, ids: readonly string[]) {
  category.positions++;
  if (ids.length) category.linked++;
  for (const id of ids) category.ids.add(id);
}
const summarize = ({ positions, linked, ids }: ReturnType<typeof count>): Counts => ({ positions, linked, distinct: ids.size });
const isOpeningSensor = (kind: LinkUse) => kind === "Contact" || kind === "Tilt";
const drawingRole = (use: LinkUse, kind: FloorPlanHistoryKind) =>
  use === "fixture" ? kind === "light" || kind === "switch" : isOpeningSensor(use) ? kind === use.toLowerCase() : use === "pin";

function identifyLink(h: Hierarchy, id: string, positions: Position[], areaOnly?: LinkRoom): PlanLink {
  const entity = planEntity(h, id);
  const { kind, reason } = classifyFloorPlanHistoryChannel(h, entity);
  const issues = new Set<string>();
  const area = planArea(h, entity?.areaId ?? null);
  if (entity) {
    if (reason !== "disabled" && (entity.state === null || entity.state === "unavailable" || entity.state === "unknown" || entity.restored))
      issues.add(issue.unavailable);
    if (!area) issues.add(issue.areaAbsent);
  }
  if (reason) issues.add(reason === "switch-wrapper" && entity?.domain === "light" ? "Switch shown as a light (Switch as X)" : skipIssue[reason]);
  if (areaOnly) issues.add(issue.areaOnly);
  for (const position of positions) {
    if (position.uncertain) issues.add(issue.placement);
    if (position.rooms.some(({ opportunity }) => opportunity.areaStatus !== "linked")) issues.add(issue.unresolvedRoom);
    const expected = position.rooms.flatMap(({ opportunity }) => (opportunity.area ? [opportunity.area.id] : []));
    // Either adjoining area is valid for a shared opening. On a partially
    // mapped doorway the other side can still explain the HA assignment.
    if (area && expected.length && expected.length === position.rooms.length && !expected.includes(area.id)) issues.add(issue.areaMismatch);
    if (kind && !drawingRole(position.use, kind)) issues.add(issue.roleMismatch);
  }
  const uses = [...new Set(positions.map(({ use }) => use))];
  const locationCount = new Set(positions.map(({ key }) => key)).size;
  if (locationCount > 1 && (kind === "motion" || kind === "presence" || uses.some(isOpeningSensor))) issues.add(issue.repeated);
  const roomKeys = [...new Set(positions.flatMap(({ rooms }) => rooms.map(({ key }) => key)))];
  return {
    id,
    name: entity?.name ?? id,
    uses,
    positions: locationCount,
    roomKeys: areaOnly ? [areaOnly.key] : roomKeys,
    ownerKey: areaOnly?.key ?? positions.find(({ owner }) => owner && area?.id === owner.opportunity.area?.id)?.owner?.key ?? positions[0]?.owner?.key ?? "",
    issues: [...issues],
    kind,
    canOpenHistory: Boolean(reason && reason !== "missing" && reason !== "disabled" && reason !== "unclear-id" && id.length <= 255 && ENTITY_ID_RE.test(id)),
    role: kind ?? entity?.role ?? "unknown",
    areaId: entity?.areaId ?? null,
    areaLabel: area?.name ?? entity?.areaId ?? "Unassigned",
  };
}

export function inspectPlanLinks(h: Hierarchy, plan: FloorPlan, reading: PlanReading, opportunities: RoomOpportunity[]) {
  const light = count();
  const opening = count();
  const motion = count();
  const presence = count();
  const rooms: LinkRoom[] = opportunities.map((opportunity, index) => ({
    opportunity,
    key: String(index),
    label: `${opportunity.room.name} · ${opportunity.floor.name}`,
    unlinkedLights: 0,
    unlinkedOpenings: 0,
    reviewChannels: 0,
  }));
  const roomsByKey = new Map(rooms.map((room) => [room.key, room]));
  const roomLookup = new Map(rooms.map((room) => [room.opportunity.room, room]));
  const bindings = new Map<string, Position[]>();
  const unlocated = { lights: 0, openings: 0 };
  const areas = new Set<string>();
  let roomLinks = 0;
  for (const { opportunity } of rooms) {
    if (opportunity.room.areaId) {
      roomLinks++;
      areas.add(opportunity.room.areaId);
    }
  }
  function bind(id: string, position: Position) {
    const positions = bindings.get(id);
    if (positions) positions.push(position);
    else bindings.set(id, [position]);
  }

  for (const floor of plan.floors) {
    const geometry = reading.floors.get(floor.id);
    if (!geometry) continue;
    const byId = new Map(floor.rooms.map((room) => [room.id, roomLookup.get(room)]));
    const locateRooms = (ids: string[]) => ids.flatMap((id) => byId.get(id) ?? []);
    for (const { object, roomIds } of geometry.objects) {
      const { entityId: id } = object;
      const located = locateRooms(roomIds);
      const owner = located.length === 1 ? located[0] : undefined;
      if (object.fixture) {
        addCount(light, id ? [id] : []);
        if (!id) {
          if (owner) owner.unlinkedLights++;
          else unlocated.lights++;
        }
      } else if (id) {
        const role = planEntity(h, id)?.role;
        if (role === "motion") addCount(motion, [id]);
        if (role === "presence") addCount(presence, [id]);
      }
      if (id)
        bind(id, { key: JSON.stringify([floor.id, "object", object.id]), rooms: located, owner, use: object.fixture ? "fixture" : "pin", uncertain: !owner });
    }
    for (const { opening: item, geometry: span, roomIds } of geometry.openings) {
      const ids = item.signals.filter(({ kind }) => isOpeningSensor(kind)).map(({ entityId }) => entityId);
      addCount(opening, ids);
      const located = locateRooms(roomIds);
      const uncertain = span === "Ambiguous" || span === "Unplaced" || geometry.overlappingOpenings.has(item.id);
      const owner = uncertain ? undefined : (located.find(({ opportunity }) => opportunity.room.id === item.roomId) ?? located[0]);
      if (!ids.length && item.kind !== "Passage") {
        if (owner) owner.unlinkedOpenings++;
        else unlocated.openings++;
      }
      for (const { entityId, kind } of item.signals) {
        const areaId = planEntity(h, entityId)?.areaId;
        const linkedRoom = !uncertain && areaId ? located.find(({ opportunity }) => opportunity.area?.id === areaId) : undefined;
        bind(entityId, { key: JSON.stringify([floor.id, "opening", item.id]), rooms: located, owner: linkedRoom ?? owner, use: kind, uncertain });
      }
    }
  }

  const links = [...bindings].map(([id, positions]) => identifyLink(h, id, positions));
  const assignedRooms = new Map(rooms.flatMap((room) => (room.opportunity.area ? [[room.opportunity.area.id, room] as const] : [])));
  for (const [areaId, room] of assignedRooms) {
    for (const id of h.areas[areaId].entityIds) {
      const entity = planEntity(h, id);
      if (entity?.areaId === areaId && !bindings.has(id) && floorPlanHistoryChannel(h, entity)) links.push(identifyLink(h, id, [], room));
    }
  }
  links.sort((a, b) => a.id.localeCompare(b.id));
  for (const { issues, ownerKey } of links) {
    const room = roomsByKey.get(ownerKey);
    if (room && issues.length) room.reviewChannels++;
  }
  return {
    light: summarize(light),
    opening: summarize(opening),
    motion: summarize(motion),
    presence: summarize(presence),
    rooms,
    roomsByKey,
    roomLinks,
    distinctAreas: areas.size,
    unlocated,
    links,
    linkedChannels: bindings.size,
    eligible: links.filter(({ kind, positions }) => kind && positions).map(({ id }) => id),
    noHALinks: !roomLinks && !bindings.size && !plan.floors.some(({ haFloorId }) => haFloorId),
  };
}

export type PlanLinkAudit = ReturnType<typeof inspectPlanLinks>;

export function linkHistoryStatus(link: PlanLink, evidence?: FloorPlanLinkHistoryChannel) {
  if (!evidence) return null;
  if (evidence.status === "ineligible") return "No longer eligible";
  if (evidence.kind !== link.kind || evidence.areaId !== link.areaId) return "Home Assistant link changed · Refresh inventory";
  if (evidence.status === "unreadable") return "Recorder read unavailable";
  if (evidence.status === "no-data") return "No Recorder evidence";
  if (evidence.status === "changed") return `${evidence.changeCount} recorded ${evidence.changeCount === 1 ? "change" : "changes"}`;
  return evidence.hasGaps ? "No changes in available history" : "No recorded changes";
}

export function linkHistoryTotals(channels: readonly FloorPlanLinkHistoryChannel[], links: ReadonlyMap<string, PlanLink>) {
  const totals = { changed: 0, steady: 0, "no-data": 0, unreadable: 0, ineligible: 0, gaps: 0, moved: 0 };
  for (const row of channels) {
    const link = links.get(row.entityId);
    if (row.status !== "ineligible" && (!link || link.areaId !== row.areaId || link.kind !== row.kind)) totals.moved++;
    else {
      totals[row.status]++;
      if (row.hasGaps && (row.status === "changed" || row.status === "steady")) totals.gaps++;
    }
  }
  return totals;
}
