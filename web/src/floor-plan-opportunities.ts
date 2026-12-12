import type { FloorPlan, PlanFloor, PlanRoom } from "../../shared/floor-plan.ts";
import type { HealthReport } from "../../shared/health.ts";
import { validNightRouteId, type NightRouteEntities, type NightRouteField } from "../../shared/night-route-review.ts";
import type { AreaNode, EntityItem, Hierarchy } from "../../shared/types.ts";
import { inspectFloor, type LocatedObject } from "./floor-plan-geometry.ts";

type Geometry = ReturnType<typeof inspectFloor>;
type Placement = { floorId: string; item: LocatedObject };
type Entry = { id: string; from: PlanRoom; contact: EntityItem; inverted: boolean };
type Sensor = { entity: EntityItem; placed: boolean; issue: string | null };

export const planEntity = (h: Hierarchy, id: string | null) => (id && Object.hasOwn(h.entities, id) ? h.entities[id] : undefined);
export const planArea = (h: Hierarchy, id: string | null) => (id && Object.hasOwn(h.areas, id) ? h.areas[id] : undefined);

const entryDoor = (kind: string) => kind === "Door" || kind === "Sliding door";
const disabledDevice = (h: Hierarchy, e: EntityItem) => Boolean(e.deviceId && Object.hasOwn(h.devices, e.deviceId) && h.devices[e.deviceId].disabled);
const registered = (h: Hierarchy, e: EntityItem | undefined): e is EntityItem =>
  Boolean(e?.inRegistry && !e.disabled && !e.restored && !e.maintenance && !disabledDevice(h, e));
const individual = (e: EntityItem) => !e.members.length && e.platform !== "group" && e.platform !== "template";
const binaryState = (e: EntityItem) => e.state === "on" || e.state === "off";
const luxState = (e: EntityItem) => e.unit === "lx" && Boolean(e.state?.trim()) && Number.isFinite(Number(e.state)) && Number(e.state) >= 0;
const stableId = (e: EntityItem, field: NightRouteField) => individual(e) && validNightRouteId(field, e.entityId);
const doorClass = (e: EntityItem) => !["window", "garage_door"].includes(e.deviceClassOverride ?? e.deviceClass ?? "");

export function inspectPlan(plan: FloorPlan) {
  const floors = new Map<string, Geometry>();
  const areas = new Map<string, number>();
  const contacts = new Map<string, number>();
  const placements = new Map<string, Placement[]>();
  let unlocatedOpenings = 0;
  let unlocatedBindings = 0;
  for (const floor of plan.floors) {
    const geometry = inspectFloor(floor);
    floors.set(floor.id, geometry);
    for (const { areaId } of floor.rooms) if (areaId) areas.set(areaId, (areas.get(areaId) ?? 0) + 1);
    for (const { opening, roomIds } of geometry.openings) {
      if (!roomIds.length) unlocatedOpenings++;
      for (const { entityId } of opening.signals) contacts.set(entityId, (contacts.get(entityId) ?? 0) + 1);
    }
    for (const item of geometry.objects) {
      const { entityId } = item.object;
      if (!entityId) continue;
      if (!item.roomIds.length) unlocatedBindings++;
      const existing = placements.get(entityId) ?? [];
      existing.push({ floorId: floor.id, item });
      placements.set(entityId, existing);
    }
  }
  const channels = new Map([...placements].map(([id, entries]) => [id, entries.length]));
  return { floors, areas, contacts, placements, channels, unlocatedOpenings, unlocatedBindings };
}

export type PlanReading = ReturnType<typeof inspectPlan>;

export type PlanAreaStatus = "linked" | "unlinked" | "missing" | "ambiguous" | "floor-mismatch";

function roomArea(
  h: Hierarchy,
  floor: PlanFloor,
  room: PlanRoom,
  reading: PlanReading,
): { area: AreaNode | undefined; status: PlanAreaStatus; issue: string | null } {
  const area = planArea(h, room.areaId);
  if (!area)
    return room.areaId
      ? { area, status: "missing", issue: "The linked Home Assistant area is missing." }
      : { area, status: "unlinked", issue: "Link this drawing room to a Home Assistant area." };
  if (reading.areas.get(area.id) !== 1) return { area: undefined, status: "ambiguous", issue: "More than one plan room uses this Home Assistant area." };
  if (floor.haFloorId && (area.floorId !== floor.haFloorId || !h.floors.some(({ id }) => id === floor.haFloorId)))
    return { area: undefined, status: "floor-mismatch", issue: "The drawing’s floor and the Home Assistant area’s floor disagree." };
  return { area, status: "linked", issue: null };
}

function sensorsInRoom(h: Hierarchy, floor: PlanFloor, room: PlanRoom, area: AreaNode | undefined, reading: PlanReading, field: "motion" | "illuminance") {
  const domain = field === "motion" ? "binary_sensor" : "sensor";
  return (area?.entityIds ?? []).flatMap((id): Sensor[] => {
    const entity = planEntity(h, id);
    if (!entity || entity.areaId !== area?.id || entity.domain !== domain || entity.role !== field) return [];
    const bindings = reading.placements.get(id) ?? [];
    const placed =
      bindings.length === 1 && bindings[0].floorId === floor.id && bindings[0].item.roomIds.length === 1 && bindings[0].item.roomIds[0] === room.id;
    const issue =
      bindings.length > 1
        ? "linked at multiple positions"
        : bindings.length && !placed
          ? "placement needs review"
          : !registered(h, entity) || !stableId(entity, field)
            ? "not an active individual entity"
            : !(field === "motion" ? binaryState(entity) : luxState(entity))
              ? "no usable reading"
              : null;
    return [{ entity, placed, issue }];
  });
}

function sensorFinding(sensors: Sensor[], label: string) {
  if (!sensors.length) return `No ${label.toLowerCase()} sensor is assigned to this Home Assistant area.`;
  const choices = sensors.filter(({ issue }) => !issue);
  const placed = choices.filter((sensor) => sensor.placed).length;
  const areaOnly = choices.length - placed;
  const pending = sensors.length - choices.length;
  const evidence = [placed ? `${placed} placed` : "", areaOnly ? `${areaOnly} assigned in Home Assistant without a plan placement` : ""].filter(Boolean);
  if (pending) evidence.push(`${pending} need review: ${[...new Set(sensors.flatMap(({ issue }) => (issue ? [issue] : [])))].join(", ")}`);
  return `${label}: ${evidence.join("; ")}.`;
}

function inspectRoom(h: Hierarchy, floor: PlanFloor, room: PlanRoom, geometry: Geometry, reading: PlanReading) {
  const { area, issue: areaIssue, status: areaStatus } = roomArea(h, floor, room, reading);
  const objects = geometry.objects.filter(({ roomIds }) => roomIds.includes(room.id));
  const openings = geometry.openings.filter(({ roomIds }) => roomIds.includes(room.id));
  const doors = openings.filter(({ opening }) => entryDoor(opening.kind));
  const windows = openings.filter(({ opening }) => opening.kind === "Window");
  const sharedLights = new Set<string>();
  const mappedLights = new Set<string>();
  const stripLinks: EntityItem[] = [];
  const mainLinks: EntityItem[] = [];
  const findings: string[] = [];
  const doorLinks: Entry[] = [];
  const doorIssues = new Set<string>();

  for (const { opening, geometry: location, roomIds } of doors) {
    const from = floor.rooms.find((neighbor) => neighbor.id !== room.id && roomIds.includes(neighbor.id));
    if (location !== "Shared span" || !from || geometry.overlappingOpenings.has(opening.id)) {
      doorIssues.add("Confirm the door spans and the adjoining rooms in NeonPlan.");
      continue;
    }
    const source = roomArea(h, floor, from, reading).area;
    if (!area || !source) {
      doorIssues.add("Verify the Home Assistant links on both sides of the door.");
      continue;
    }
    const [signal, ...others] = opening.signals.filter(({ kind }) => kind === "Contact");
    if (!signal || others.length) {
      doorIssues.add("Check which contact reports this door.");
      continue;
    }
    if (reading.contacts.get(signal.entityId) !== 1 || reading.placements.has(signal.entityId)) {
      doorIssues.add("A door contact has duplicate links in the drawing; confirm which position it reports.");
      continue;
    }
    const contact = planEntity(h, signal.entityId);
    if (!registered(h, contact) || !stableId(contact, "contact") || contact.role !== "opening" || !doorClass(contact)) {
      doorIssues.add("A door contact needs a usable Home Assistant opening signal.");
      continue;
    }
    if (contact.areaId !== null && contact.areaId !== source.id && contact.areaId !== area.id) {
      doorIssues.add("A door contact belongs to a different Home Assistant area.");
      continue;
    }
    doorLinks.push({ id: opening.id, from, contact, inverted: signal.inverted === true });
    if (!binaryState(contact)) doorIssues.add("A door contact needs a usable Home Assistant opening signal.");
  }

  let unresolvedFixtures = 0;
  let overlappingBindings = 0;
  for (const { object, roomIds } of objects) {
    const { entityId } = object;
    if (entityId && roomIds.length > 1) overlappingBindings++;
    const entity = planEntity(h, entityId);
    const belongs = area && entity?.areaId === area.id && roomIds.length === 1;
    if (belongs && registered(h, entity) && entity.domain === "light" && entity.role === "light") mappedLights.add(entity.entityId);
    const shared = Boolean(entityId && (reading.channels.get(entityId) ?? 0) > 1);
    if (shared && entity?.domain === "light") sharedLights.add(entity.entityId);
    if (!object.fixture) continue;
    if (!belongs || !registered(h, entity) || !stableId(entity, object.strip ? "strip" : "main") || shared || reading.contacts.has(entity.entityId)) {
      unresolvedFixtures++;
      continue;
    }
    if (object.strip && entity.role === "light") stripLinks.push(entity);
    else if (!object.strip && (entity.role === "light" || entity.role === "switch")) mainLinks.push(entity);
    else {
      unresolvedFixtures++;
      continue;
    }
    if (!binaryState(entity)) unresolvedFixtures++;
  }

  const motion = sensorsInRoom(h, floor, room, area, reading, "motion");
  const lux = sensorsInRoom(h, floor, room, area, reading, "illuminance");
  const options = (sensors: Sensor[]) => sensors.filter(({ issue }) => !issue);
  const motionOptions = options(motion);
  const luxOptions = options(lux);
  const routes = doorLinks.filter(({ contact }) => binaryState(contact));
  const strips = stripLinks.filter(binaryState);
  const main = mainLinks.filter(binaryState);
  const historyOnly = (entity: EntityItem) => !entity.hidden && !binaryState(entity);
  const sensorsForHistory = (sensors: Sensor[]) => sensors.filter(({ entity, issue }) => !entity.hidden && issue === "no usable reading");
  const windowsWithRead = windows.filter(
    ({ opening, geometry: location, roomIds }) =>
      (location === "One room edge" || location === "Shared span") &&
      !geometry.overlappingOpenings.has(opening.id) &&
      opening.signals.some(({ entityId, kind }) => {
        const signal = planEntity(h, entityId);
        return (
          (kind === "Contact" || kind === "Tilt") &&
          reading.contacts.get(entityId) === 1 &&
          !reading.placements.has(entityId) &&
          registered(h, signal) &&
          signal.domain === "binary_sensor" &&
          signal.role === "opening" &&
          (signal.areaId === null || floor.rooms.some((room) => roomIds.includes(room.id) && room.areaId === signal.areaId)) &&
          binaryState(signal)
        );
      }),
  ).length;
  if (areaIssue) findings.push(areaIssue);
  if (area) findings.push(sensorFinding(motion, "Motion"), sensorFinding(lux, "Illuminance"));
  if (windows.length) findings.push(`Window monitoring: ${windowsWithRead} of ${windows.length} mapped windows have a reporting contact or tilt link.`);
  if (overlappingBindings) findings.push(`${overlappingBindings} linked positions overlap room boundaries.`);
  if (sharedLights.size) findings.push(`${sharedLights.size} light channels appear at multiple positions. Verify which fixtures each channel controls.`);
  if (unresolvedFixtures) findings.push(`${unresolvedFixtures} fixture links need review for placement, channel or Home Assistant state.`);
  if (mappedLights.size && area && !luxOptions.length) {
    const adjacent = floor.rooms.find((neighbor) => {
      if (
        neighbor.id === room.id ||
        !geometry.shared.some(({ rooms, kind }) => kind === "Open passage" && rooms.includes(room.id) && rooms.includes(neighbor.id))
      )
        return false;
      return sensorsInRoom(h, floor, neighbor, roomArea(h, floor, neighbor, reading).area, reading, "illuminance").some(({ issue }) => !issue);
    });
    if (adjacent)
      findings.push(`Compare this room’s light levels with the reading in ${adjacent.name} across the open passage before sharing a brightness condition.`);
  }
  findings.push(...doorIssues);
  if (routes.length > 1) findings.push("More than one linked entry door qualifies. Choose the crossing you want to test.");
  if (strips.length > 1) findings.push("More than one individually linked strip qualifies. Choose which path to light.");
  if (motionOptions.length > 1 || luxOptions.length > 1) findings.push("Compare the available sensors before choosing an automation input.");

  const only = <T>(items: readonly T[], id: (item: T) => string) => (items.length === 1 ? id(items[0]) : "");
  const suggested: NightRouteEntities = {
    contact: only(routes, ({ id }) => id),
    strip: only(strips, ({ entityId }) => entityId),
    motion: only(motionOptions, ({ entity }) => entity.entityId),
    illuminance: only(luxOptions, ({ entity }) => entity.entityId),
    main: "",
    pause: "",
  };
  const next = areaIssue
    ? "Verify the area link"
    : routes.length && strips.length
      ? "Review night route inputs"
      : motionOptions.length && mappedLights.size
        ? "Review motion lighting options"
        : windowsWithRead
          ? "Check the window readings"
          : "Check the missing lighting and sensor links";
  return {
    floor,
    room,
    area,
    areaStatus,
    areaIssue,
    mappedLights,
    doors: doors.length,
    windows: windows.length,
    routes,
    strips,
    main,
    motion: motionOptions,
    lux: luxOptions,
    historyOnly: {
      routes: doorLinks.filter(({ contact }) => historyOnly(contact)),
      strips: stripLinks.filter(historyOnly),
      main: mainLinks.filter(historyOnly),
      motion: sensorsForHistory(motion),
      lux: sensorsForHistory(lux),
    },
    suggested,
    next,
    findings,
  };
}

export type RoomOpportunity = ReturnType<typeof inspectRoom>;

export function roomOpportunities(h: Hierarchy, plan: FloorPlan, reading: PlanReading) {
  const rooms = plan.floors.map((floor) => ({
    floor,
    rooms: floor.rooms.map((room) => inspectRoom(h, floor, room, reading.floors.get(floor.id)!, reading)),
  }));
  const outside = Object.values(h.areas)
    .filter(({ id }) => !reading.areas.has(id))
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { rooms, outside };
}

export function pauseOptions(h: Hierarchy, area: AreaNode | undefined, includeHistory = false) {
  if (!area) return [];
  return Object.values(h.entities).filter(
    (entity) =>
      (entity.areaId === null || entity.areaId === area.id) &&
      entity.platform === "input_boolean" &&
      registered(h, entity) &&
      stableId(entity, "pause") &&
      (binaryState(entity) || (includeHistory && !entity.hidden)),
  );
}

export function lightingOverlapByChannel(report: HealthReport | null, fetchedAt: string) {
  if (report?.readAt !== fetchedAt) return null;
  const byChannel = new Map<string, string[]>();
  for (const finding of report.findings) {
    if (finding.check !== "lights") continue;
    for (const id of finding.entities ?? (finding.entity ? [finding.entity] : [])) {
      const existing = byChannel.get(id) ?? [];
      existing.push(finding.title);
      byChannel.set(id, existing);
    }
  }
  return byChannel;
}
