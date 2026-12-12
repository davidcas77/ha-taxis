import type { PlanFloor, PlanRoom } from "../../shared/floor-plan.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import type { inspectFloor } from "./floor-plan-geometry.ts";

type Geometry = ReturnType<typeof inspectFloor>;
export type ShadowPlanStatus = "file" | "current" | "stale" | "unavailable";
export type RuleCoverage = "unchecked" | "unknown" | "possible overlap" | "none reported";
export type ShadowInputs = {
  entry: "recently opened" | "already open" | "closed" | "unknown";
  elapsedSeconds: number;
  motion: boolean | null;
  lux: number | null;
  night: boolean | null;
  paused: boolean | null;
  mainLightOn: boolean | null;
  stale?: boolean;
};

const normal: ShadowInputs = { entry: "recently opened", elapsedSeconds: 14, motion: true, lux: 16, night: true, paused: false, mainLightOn: false };
export const nightRouteCases = {
  "night entry": { label: "Door opened, then motion in the dark", input: normal },
  "door already open": { label: "Door already open, then motion in the dark", input: { ...normal, entry: "already open", elapsedSeconds: 0 } },
  "door only": { label: "Door contact only", input: { ...normal, motion: false } },
  "late motion": { label: "Motion after the entry window", input: { ...normal, elapsedSeconds: 30 } },
  "manual override": { label: "Main light manually on", input: { ...normal, mainLightOn: true } },
  paused: { label: "Automation paused", input: { ...normal, paused: true } },
  daytime: { label: "Daytime", input: { ...normal, night: false } },
  "too bright": { label: "Room already bright", input: { ...normal, lux: 40 } },
  "unknown illuminance": { label: "Illuminance unavailable", input: { ...normal, lux: null } },
  "unknown motion": { label: "Motion unavailable", input: { ...normal, motion: null } },
  "unknown manual override": { label: "Manual override state unknown", input: { ...normal, mainLightOn: null } },
  "stale reading": { label: "Stale sensor reading", input: { ...normal, stale: true } },
} satisfies Record<string, { label: string; input: ShadowInputs }>;

export function evaluateNightRoute(
  status: ShadowPlanStatus,
  linked: boolean,
  coverage: RuleCoverage,
  input: ShadowInputs,
  { windowSeconds, luxThreshold }: { windowSeconds: number; luxThreshold: number } = { windowSeconds: 20, luxThreshold: 20 },
) {
  const wait = (reason: string) => ({ result: "No action" as const, reason });
  if (status === "stale" || status === "unavailable") return wait("Verify the plan revision before reviewing a route with this drawing.");
  if (!linked) return wait("The route needs two linked rooms, one door contact, one strip channel, motion and illuminance.");
  if (input.paused === true) return wait("The pause control is active.");
  if (input.mainLightOn === true) return wait("The main light is already on. Preserve the manual choice.");
  if (input.stale) return wait("At least one signal is stale. Keep the existing lighting state.");
  if (input.night === false) return wait("The night window is closed.");
  if ([input.paused, input.mainLightOn, input.night, input.motion, input.lux].some((value) => value === null) || input.entry === "unknown")
    return wait("A required signal is unknown. Keep the existing lighting state.");
  if (!input.motion || input.entry === "closed") return wait("The route needs motion in the destination and an open door.");
  if (input.entry === "recently opened" && (!Number.isFinite(input.elapsedSeconds) || input.elapsedSeconds < 0 || input.elapsedSeconds > windowSeconds))
    return wait(`Motion arrived outside the ${windowSeconds}-second entry window.`);
  if (input.lux === null || !Number.isFinite(input.lux) || input.lux < 0 || input.lux >= luxThreshold)
    return wait(`The simulated route requires a valid reading below ${luxThreshold} lx.`);
  if (coverage === "possible overlap")
    return {
      result: "Compare existing rule" as const,
      reason: "This scenario would request the strip. Review or reuse the existing controller before changing the route.",
    };
  if (coverage === "unknown" || coverage === "unchecked")
    return { result: "Review existing rules" as const, reason: "This scenario would request the strip. Controller coverage is unresolved." };
  return {
    result: "Would turn on the strip" as const,
    reason: "The simulated route conditions passed. Review any indirect or unreadable controllers before changing behavior.",
  };
}

function usable(h: Hierarchy, id: string | null, role: EntityItem["role"], domain: string) {
  const item = id && Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
  return item?.inRegistry && !item.disabled && !item.restored && !item.maintenance && item.role === role && item.domain === domain ? item : undefined;
}

export function nightRouteLinks(
  h: Hierarchy,
  floor: PlanFloor,
  room: PlanRoom,
  geometry: Geometry,
  channels: ReadonlyMap<string, number>,
  areas: ReadonlyMap<string, number>,
) {
  const areaFor = (item: PlanRoom) => (item.areaId && Object.hasOwn(h.areas, item.areaId) && areas.get(item.areaId) === 1 ? h.areas[item.areaId] : undefined);
  const destination = areaFor(room);
  const routes = geometry.openings.flatMap(({ opening, roomIds, geometry }) => {
    if (!destination || geometry !== "Shared span" || !roomIds.includes(room.id) || !["Door", "Sliding door"].includes(opening.kind)) return [];
    const other = floor.rooms.find((item) => item.id !== room.id && roomIds.includes(item.id));
    if (!other || !areaFor(other)) return [];
    const linked = opening.signals.filter(({ kind }) => kind === "Contact");
    if (linked.length !== 1) return [];
    const contact = usable(h, linked[0].entityId, "opening", "binary_sensor");
    return contact ? [{ id: opening.id, from: other, contact }] : [];
  });
  const fixtures = geometry.objects.filter(({ roomIds, object }) => roomIds.length === 1 && roomIds.includes(room.id) && object.fixture);
  const strips = fixtures.flatMap(({ object }) => {
    if (!destination || !object.strip || !object.entityId || channels.get(object.entityId) !== 1) return [];
    const item = usable(h, object.entityId, "light", "light");
    return item && item.areaId === destination.id && item.platform !== "group" && !item.members.length ? [item] : [];
  });
  const otherFixtures = fixtures.flatMap(({ object }) => {
    const item = object.entityId && Object.hasOwn(h.entities, object.entityId) ? h.entities[object.entityId] : undefined;
    return item && !object.strip && item.areaId === destination?.id && (item.role === "light" || item.role === "switch") ? [item] : [];
  });
  const sensors = (role: "motion" | "illuminance", domain: "binary_sensor" | "sensor") =>
    (destination?.entityIds ?? []).flatMap((id) => {
      const item = usable(h, id, role, domain);
      return item?.areaId === destination?.id && item ? [item] : [];
    });
  const placed = new Set(geometry.objects.filter(({ roomIds }) => roomIds.length === 1 && roomIds.includes(room.id)).map(({ object }) => object.entityId));
  return { destination, routes, strips, otherFixtures, motion: sensors("motion", "binary_sensor"), illuminance: sensors("illuminance", "sensor"), placed };
}
