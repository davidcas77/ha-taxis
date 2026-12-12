import { buttonRecord as record } from "./buttons.ts";

export const MAX_PLAN_BYTES = 5 * 1024 * 1024;
export const NEON_PLAN_ID = /^[a-z0-9_]{1,32}$/;
export const PLAN_FRESH_MS = 5 * 60_000;
const MAX_COORDINATE = 10_000;
const MAX_EDGES_PER_FLOOR = 512;

export type Point = readonly [number, number];
export type PlanRoom = { id: string; name: string; areaId: string | null; points: Point[]; wallHeights: (number | null)[] };
export type PlanWall = { id: string; a: Point; b: Point };
export type PlanSignal = { kind: "Contact" | "Tilt" | "Handle" | "Cover" | "Cover position"; entityId: string; inverted?: boolean };
export type PlanOpening = {
  id: string;
  kind: "Door" | "Sliding door" | "Window" | "Garage" | "Passage";
  roomId: string | null;
  wallId: string | null;
  edge: number;
  offset: number;
  width: number;
  signals: PlanSignal[];
};
export type PlanObject = { id: string; name: string; point: Point; fixture: boolean; strip: boolean; entityId: string | null };
export type PlanFloor = {
  id: string;
  name: string;
  haFloorId: string | null;
  rooms: PlanRoom[];
  walls: PlanWall[];
  openings: PlanOpening[];
  objects: PlanObject[];
};
export type FloorPlan = { exportedAt: string | null; revision: string | null; floors: PlanFloor[] };

export type NeonPlanChoice = { id: string; name: string | null; revision: number };
export type NeonPlanSnapshot = { id: string; version: string; plan: FloorPlan };
type Failure = { ok: false; error: string };
export type NeonPlanChoicesResponse = { ok: true; plans: NeonPlanChoice[] } | Failure;
export type NeonPlanReadResponse = { ok: true; snapshot: NeonPlanSnapshot } | Failure;
export type NightRouteRule = { id: string; relatedTo: string[] };
export type NightRouteRulesResponse = { ok: true; rules: NightRouteRule[]; truncated: boolean } | Failure;

function malformed(part: string): never {
  throw new Error(`The export has invalid ${part}.`);
}

function requiredText(value: unknown, part: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 255 || /[\x00-\x1f\x7f]/.test(value)) malformed(part);
  return value;
}

function optionalText(value: unknown, part: string): string | null {
  return value == null || value === "" ? null : requiredText(value, part);
}

function entityId(value: unknown): string | null {
  const id = value === "none" ? null : optionalText(value, "entity links");
  if (id && !/^[\p{L}\p{N}_]+\.[\p{L}\p{N}_]+$/u.test(id)) malformed("entity links");
  return id;
}

function number(value: unknown, part: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE) malformed(part);
  return value;
}

function point(value: unknown): Point {
  if (!Array.isArray(value) || value.length !== 2) malformed("coordinates");
  return [number(value[0], "coordinates"), number(value[1], "coordinates")];
}

function rows<T>(value: unknown, part: string, max: number, parse: (value: Record<string, unknown>, id: string) => T): T[] {
  if (!Array.isArray(value) || value.length > max) malformed(part);
  const seen = new Set<string>();
  return value.map((row) => {
    if (!record(row)) malformed(part);
    const id = requiredText(row.id, part);
    if (seen.has(id)) malformed(`duplicate IDs in ${part}`);
    seen.add(id);
    return parse(row, id);
  });
}

function room(row: Record<string, unknown>, id: string): PlanRoom {
  if (!Array.isArray(row.points) || row.points.length < 3 || row.points.length > 128) malformed("room polygons");
  const points = row.points.map(point);
  const doubledArea = points.reduce((area, a, i) => {
    const b = points[(i + 1) % points.length];
    return area + a[0] * b[1] - a[1] * b[0];
  }, 0);
  if (Math.abs(doubledArea) < 0.000001) malformed("room polygons");
  const wallHeights = row.wall_heights;
  if (wallHeights != null && (!Array.isArray(wallHeights) || wallHeights.length > points.length)) malformed("wall heights");
  return {
    id,
    name: requiredText(row.name, "room names"),
    areaId: optionalText(row.area_id, "area links"),
    points,
    wallHeights: Array.isArray(wallHeights) ? wallHeights.map(wallHeight) : [],
  };
}

function wallHeight(value: unknown): number | null {
  if (!Array.isArray(value)) return value == null ? null : number(value, "wall heights");
  if (value.length > 32) malformed("split wall heights");
  const heights = value.map((height) => (height == null ? null : number(height, "wall heights")));
  // A partial opening must never establish an open passage across the entire edge.
  return heights.length && heights.every((height) => height === 0) ? 0 : null;
}

const SIGNAL_FIELDS: readonly [string, PlanSignal["kind"]][] = [
  ["tilt", "Tilt"],
  ["tilt2", "Tilt"],
  ["cover", "Cover"],
  ["position", "Cover position"],
];

function opening(row: Record<string, unknown>, id: string): PlanOpening {
  if (row.type !== "door" && row.type !== "window" && row.type !== "garage") malformed("opening types");
  const edge = number(row.edge, "opening edges");
  const offset = number(row.offset, "opening offsets");
  const width = number(row.width, "opening widths");
  if (!Number.isInteger(edge) || edge < 0 || width <= 0) malformed("opening positions");
  const signals: PlanSignal[] = [];
  for (const suffix of ["", "2"]) {
    const linked = entityId(row[`contact${suffix}`]);
    const kind = row[`sensor${suffix}`] === "handle" ? "Handle" : "Contact";
    if (linked && !signals.some((signal) => signal.kind === kind && signal.entityId === linked)) {
      signals.push({ kind, entityId: linked, ...(row.contact_invert === true ? { inverted: true } : {}) });
    }
  }
  for (const [field, kind] of SIGNAL_FIELDS) {
    const linked = entityId(row[field]);
    if (linked && !signals.some((signal) => signal.kind === kind && signal.entityId === linked)) signals.push({ kind, entityId: linked });
  }
  return {
    id,
    kind: openingKind(row.type, row.style),
    roomId: optionalText(row.room_id, "opening room links"),
    wallId: optionalText(row.wall, "opening wall links"),
    edge,
    offset,
    width,
    signals,
  };
}

function openingKind(type: string, style: unknown): PlanOpening["kind"] {
  if (type === "window") return "Window";
  if (type === "garage") return "Garage";
  if (style === "passage") return "Passage";
  return style === "sliding" || style === "slide" ? "Sliding door" : "Door";
}

function placements(value: unknown): PlanObject[] {
  if (!Array.isArray(value) || value.length > 512) malformed("placed entities");
  return value.map((row, index) => {
    if (!record(row)) malformed("placed entities");
    const id = entityId(row.entity_id);
    if (!id) malformed("placed entity links");
    return {
      id: `placement:${index}`,
      name: optionalText(row.name, "placement names") ?? id,
      point: [number(row.x, "object positions"), number(row.z, "object positions")],
      fixture: false,
      strip: false,
      entityId: id,
    };
  });
}

function object(row: Record<string, unknown>, id: string): PlanObject {
  const type = requiredText(row.type, "object types");
  return {
    id,
    name: optionalText(row.name, "object names") ?? type.replace(/_/g, " "),
    point: [number(row.x, "object positions"), number(row.z, "object positions")],
    fixture: type.startsWith("lamp_") || type === "led_strip",
    strip: type === "led_strip",
    entityId: entityId(row.entity),
  };
}

function floor(row: Record<string, unknown>, id: string): PlanFloor {
  const rooms = rows(row.rooms, "rooms", 128, room);
  if (rooms.reduce((count, item) => count + item.points.length, 0) > MAX_EDGES_PER_FLOOR) malformed("floor geometry with more than 512 room edges");
  return {
    id,
    name: requiredText(row.name, "floor names"),
    haFloorId: optionalText(row.ha_floor, "floor links"),
    rooms,
    walls: rows(row.walls ?? [], "standalone walls", 256, (wall, wallId) => ({ id: wallId, a: point(wall.a), b: point(wall.b) })),
    openings: rows(row.openings ?? [], "openings", 256, opening),
    objects: [...rows(row.furniture ?? [], "objects", 1024, (item, index) => object(item, `object:${index}`)), ...placements(row.placements ?? [])],
  };
}

export function parseNeonPlan(text: string): FloorPlan {
  if (text.length > MAX_PLAN_BYTES || new TextEncoder().encode(text).length > MAX_PLAN_BYTES) throw new Error("Choose a NeonPlan JSON export up to 5 MB.");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Choose a valid NeonPlan JSON export.");
  }
  if (!record(data) || !record(data.building)) throw new Error("Choose a standard NeonPlan 3D backup export.");
  const legacy = data.format === "neonplan3d" && data.version === 1;
  const full = data.format === "neonplan3d-backup" && data.version === 2;
  if (!legacy && !full) throw new Error("This NeonPlan export schema is unsupported.");
  const exportedAt = optionalText(data.exported_at, "export metadata");
  if (exportedAt && !Number.isFinite(Date.parse(exportedAt))) malformed("export date");
  const rawRevision = data.revision ?? data.building.revision;
  const revision = typeof rawRevision === "number" && Number.isSafeInteger(rawRevision) ? String(rawRevision) : optionalText(rawRevision, "revision");
  return parseNeonBuilding(data.building, exportedAt, revision);
}

export function parseNeonBuilding(data: unknown, exportedAt: string | null, revision: string | null): FloorPlan {
  if (!record(data) || data.version !== 1) throw new Error("This NeonPlan building schema is unsupported.");
  return { exportedAt, revision, floors: rows(data.floors, "floors", 24, floor) };
}

export function floorPlanCounts(plan: FloorPlan) {
  const rooms = plan.floors.flatMap((floor) => floor.rooms);
  const openings = plan.floors.flatMap((floor) => floor.openings);
  const bindings = plan.floors.flatMap((floor) => floor.objects.flatMap((item) => (item.entityId ? [item.entityId] : [])));
  return {
    rooms: rooms.length,
    areaLinks: rooms.filter((room) => room.areaId).length,
    openings: openings.length,
    sensed: openings.filter((opening) => opening.signals.some(({ kind }) => kind === "Contact" || kind === "Tilt")).length,
    bindings: bindings.length,
    channels: new Set(bindings).size,
  };
}
