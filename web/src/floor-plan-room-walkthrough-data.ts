import type { FloorPlan, PlanFloor, PlanRoom, Point } from "../../shared/floor-plan.ts";
import { onCameraDevice } from "../../shared/inventory.ts";
import { roomWalkthroughChannel, type RoomWalkthroughKind } from "../../shared/room-walkthrough.ts";
import { isHelperEntity } from "../../shared/roles.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { planArea, planEntity, type PlanReading, type RoomOpportunity } from "./floor-plan-opportunities.ts";

export const WALKTHROUGH_LABELS: Record<RoomWalkthroughKind, string> = {
  motion: "Motion",
  presence: "Presence",
  contact: "Contact",
  illuminance: "Light level",
  light: "Light",
};

type Placement = {
  key: string;
  label: string;
  floor: PlanFloor;
  rooms: PlanRoom[];
  issue: string | null;
  point: string | null;
};

type WalkthroughIssue = { key: string; label: string; detail: string; entityId?: string; fixturePoint?: Point };

export type WalkthroughDevice = {
  entity: EntityItem;
  kind: RoomWalkthroughKind;
  eligible: boolean;
  status: "Placed" | "Area only" | "Check placement";
  placements: Placement[];
  issues: string[];
};

function linkIssue(h: Hierarchy, entity: EntityItem | undefined) {
  if (!entity) return "Drawing link is missing in Home Assistant. Check the exact entity ID in NeonPlan.";
  const device = entity.deviceId ? h.devices[entity.deviceId] : undefined;
  if (entity.disabled || device?.disabled) return "Disabled in Home Assistant. Confirm which active channel serves this position.";
  if (entity.hidden || entity.maintenance) return "Hidden or diagnostic entity. Check for the individual channel you can identify in the room.";
  if (!entity.inRegistry || entity.restored) return "Unconfirmed registry entry. Check its current entity ID in Home Assistant.";
  if (isHelperEntity(entity)) return "Group or helper. Check which individual device belongs at this position.";
  if (onCameraDevice(h, entity)) return "Camera-derived signal. Check the camera coverage and any individual sensor separately.";
  if (entity.domain === "switch") return "Raw switch. Check the fixture in person and look for its individual light channel in Home Assistant.";
  if (!planArea(h, entity.areaId)) return "Home Assistant area needs review. Confirm the actual room for this channel.";
  if (entity.deviceClassOverride === undefined && entity.deviceClass === null)
    return "Taxis couldn't read this entity's device class from Home Assistant. Refresh and try again.";
  return "Check which individual room sensor or light this drawing position represents.";
}

export function inspectWalkthroughRoom(h: Hierarchy, plan: FloorPlan, reading: PlanReading, item: RoomOpportunity) {
  const { floor, room, area } = item;
  const registeredArea = planArea(h, room.areaId);
  const ids = new Set(registeredArea?.entityIds ?? []);
  const issues: WalkthroughIssue[] = [];
  const placements = new Map<string, Placement[]>();
  let hasRoomEntityLinks = false;

  const add = (entityId: string, placement: Placement, isHere: boolean) => {
    const list = placements.get(entityId) ?? [];
    list.push(placement);
    placements.set(entityId, list);
    if (isHere) {
      hasRoomEntityLinks = true;
      ids.add(entityId);
    }
  };

  for (const planFloor of plan.floors) {
    const geometry = reading.floors.get(planFloor.id);
    if (!geometry) continue;
    const roomById = new Map(planFloor.rooms.map((entry) => [entry.id, entry]));
    const location = (roomIds: readonly string[]) => roomIds.flatMap((id) => roomById.get(id) ?? []);
    const inRoom = (roomIds: readonly string[]) => planFloor.id === floor.id && roomIds.includes(room.id);
    for (const { object, roomIds } of geometry.objects) {
      const key = `${planFloor.id}:position:${object.id}`;
      const isHere = inRoom(roomIds);
      if (object.entityId) {
        add(
          object.entityId,
          {
            key,
            label: object.name,
            floor: planFloor,
            rooms: location(roomIds),
            issue: roomIds.length === 0 ? "Outside drawn rooms" : roomIds.length > 1 ? "Overlaps multiple rooms" : null,
            point: JSON.stringify([planFloor.id, ...object.point]),
          },
          isHere,
        );
      } else if (isHere && object.fixture) {
        issues.push({
          key,
          label: object.name,
          detail: "Drawn fixture has no entity link. Check which light channel controls it.",
          fixturePoint: object.point,
        });
      }
    }
    for (const opening of geometry.openings) {
      const isHere = inRoom(opening.roomIds);
      const key = `${planFloor.id}:opening:${opening.opening.id}`;
      const label = `${opening.opening.kind} · ${opening.opening.id}`;
      const signals = opening.opening.signals.filter(({ kind }) => kind === "Contact" || kind === "Tilt");
      hasRoomEntityLinks ||= isHere && opening.opening.signals.length > 0;
      const warning = geometry.overlappingOpenings.has(opening.opening.id)
        ? "Overlaps another drawn opening"
        : opening.geometry === "Ambiguous"
          ? "Drawing room boundary is ambiguous"
          : opening.geometry === "Unplaced"
            ? "Opening position needs review"
            : null;
      if (isHere && opening.opening.kind !== "Passage" && signals.length === 0) {
        issues.push({ key, label, detail: "No contact or tilt is linked. Check whether it has a sensor and link it if needed." });
      }
      if (isHere && (warning || signals.length > 1)) {
        issues.push({
          key: `${key}:review`,
          label,
          detail: warning ? `${warning}. Check its span in NeonPlan.` : "Multiple signal links. Check what each one measures at this opening.",
        });
      }
      for (const [index, signal] of signals.entries()) {
        add(signal.entityId, { key: `${key}:${index}`, label, floor: planFloor, rooms: location(opening.roomIds), issue: warning, point: null }, isHere);
      }
    }
  }

  const channels: WalkthroughDevice[] = [];
  for (const id of ids) {
    const entity = planEntity(h, id);
    const locations = placements.get(id) ?? [];
    const kind = entity?.areaId ? roomWalkthroughChannel(h, entity.areaId, entity) : null;
    if (!entity || !kind) {
      // Other functions drawn in the room belong to the existing general links view.
      if (locations.length && (!entity || ["binary_sensor", "sensor", "light", "switch"].includes(entity.domain))) {
        issues.push({
          key: `entity:${id}`,
          label: entity?.name ?? id,
          entityId: id,
          detail: linkIssue(h, entity),
        });
      }
      continue;
    }

    const onThisRoom = locations.some((entry) => entry.floor.id === floor.id && entry.rooms.some(({ id }) => id === room.id));
    const linkIssues = new Set(locations.flatMap(({ issue }) => issue ?? []));
    if (locations.length && !area) linkIssues.add("Confirm this room’s Home Assistant area link");
    if (locations.length && !onThisRoom) linkIssues.add("Drawn outside this room");
    if (locations.some(({ rooms }) => rooms.length && !rooms.some(({ areaId }) => areaId === entity.areaId))) {
      linkIssues.add("Drawing position and Home Assistant area disagree");
    }
    if (kind !== "light" && locations.length > 1) linkIssues.add("Multiple links for one sensor");
    const positionPoints = locations.flatMap(({ point }) => point ?? []);
    if (kind === "light" && new Set(positionPoints).size < positionPoints.length) linkIssues.add("Duplicate drawn position");
    if (kind !== "contact" && locations.some(({ point }) => point === null)) linkIssues.add("Linked as an opening sensor");
    channels.push({
      entity,
      kind,
      eligible: area?.id === entity.areaId,
      status: linkIssues.size ? "Check placement" : locations.length ? "Placed" : "Area only",
      placements: locations,
      issues: [...linkIssues],
    });
  }
  channels.sort((a, b) => a.entity.name.localeCompare(b.entity.name) || a.entity.entityId.localeCompare(b.entity.entityId));
  const hasPlanLinks = reading.areas.size > 0 || reading.channels.size > 0 || reading.contacts.size > 0 || plan.floors.some(({ haFloorId }) => haFloorId);
  return { channels, issues, hasPlanLinks, hasRoomEntityLinks };
}
