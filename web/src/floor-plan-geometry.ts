import type { PlanFloor, PlanObject, PlanOpening, PlanRoom, Point } from "../../shared/floor-plan.ts";

type Segment = { a: Point; b: Point };
type Edge = Segment & { index: number; roomId: string; zeroHeight: boolean; innerLeft: boolean };
type Interval = [number, number];
export type SharedEdge = Segment & { rooms: readonly [string, string]; kind: "Open passage" | "Shared wall" | "Wall height differs" };
export type LocatedOpening = {
  opening: PlanOpening;
  span: Segment | null;
  roomIds: string[];
  geometry: "Shared span" | "One room edge" | "Ambiguous" | "Unplaced";
};
export type LocatedObject = { object: PlanObject; roomIds: string[] };

// Small coordinate discrepancies in an export should not break a shared wall.
// A point touch is too small to establish either a wall or a crossing.
const DISTANCE_TOLERANCE = 0.025;
const MIN_SHARED_LENGTH = 0.07;
const delta = (a: Point, b: Point): Point => [b[0] - a[0], b[1] - a[1]];
const dot = ([x, y]: Point, [u, v]: Point) => x * u + y * v;
const cross = ([x, y]: Point, [u, v]: Point) => x * v - y * u;
const length = ({ a, b }: Segment) => Math.hypot(...delta(a, b));
const unit = (line: Segment): Point => {
  const size = length(line);
  const [x, y] = delta(line.a, line.b);
  return size ? [x / size, y / size] : [0, 0];
};
const at = (line: Segment, distance: number): Point => {
  const [x, y] = unit(line);
  return [line.a[0] + distance * x, line.a[1] + distance * y];
};

function spanIntersection(reference: Segment, other: Segment): Interval | null {
  const axis = unit(reference);
  const a = delta(reference.a, other.a);
  const b = delta(reference.a, other.b);
  if (Math.abs(cross(axis, a)) > DISTANCE_TOLERANCE || Math.abs(cross(axis, b)) > DISTANCE_TOLERANCE) return null;
  const first = dot(axis, a);
  const second = dot(axis, b);
  const from = Math.max(0, Math.min(first, second));
  const to = Math.min(length(reference), Math.max(first, second));
  return to - from > DISTANCE_TOLERANCE ? [from, to] : null;
}

function edgesOf(room: PlanRoom): Edge[] {
  const innerLeft = room.points.reduce((sum, a, i) => sum + cross(a, room.points[(i + 1) % room.points.length]), 0) > 0;
  return room.points.flatMap((a, index) => {
    const b = room.points[(index + 1) % room.points.length];
    const edge = { a, b, index, roomId: room.id, innerLeft, zeroHeight: room.wallHeights[index] === 0 };
    return length(edge) > DISTANCE_TOLERANCE ? [edge] : [];
  });
}

function roomBoundaries(edges: readonly Edge[]): SharedEdge[] {
  const shared: SharedEdge[] = [];
  for (const [i, a] of edges.entries()) {
    for (let j = i + 1; j < edges.length; j++) {
      const b = edges[j];
      if (a.roomId === b.roomId) continue;
      const sameDirection = dot(delta(a.a, a.b), delta(b.a, b.b)) > 0;
      if (a.innerLeft === (sameDirection ? b.innerLeft : !b.innerLeft)) continue;
      const range = spanIntersection(a, b);
      if (!range || range[1] - range[0] < MIN_SHARED_LENGTH) continue;
      const kind = a.zeroHeight && b.zeroHeight ? "Open passage" : a.zeroHeight || b.zeroHeight ? "Wall height differs" : "Shared wall";
      shared.push({ a: at(a, range[0]), b: at(a, range[1]), rooms: [a.roomId, b.roomId], kind });
    }
  }
  return shared;
}

function containsPoint(room: PlanRoom, point: Point): boolean {
  const [x, y] = point;
  let inside = false;
  for (const [i, a] of room.points.entries()) {
    const b = room.points[(i + 1) % room.points.length];
    const axis = unit({ a, b });
    const relative = delta(a, point);
    const along = dot(relative, axis);
    if (length({ a, b }) > DISTANCE_TOLERANCE && Math.abs(cross(axis, relative)) <= 0.00001 && along >= 0 && along <= length({ a, b })) return true;
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function roomCoverage(span: Segment, candidates: ReadonlyMap<string, Interval[]>) {
  const across = length(span);
  return [...candidates]
    .filter(([, ranges]) => {
      let end = 0;
      for (const [from, to] of ranges.sort((a, b) => a[0] - b[0])) {
        if (from > end + DISTANCE_TOLERANCE) return false;
        end = Math.max(end, to);
      }
      return end + DISTANCE_TOLERANCE >= across;
    })
    .map(([id]) => id);
}

function locateOpening(opening: PlanOpening, floor: PlanFloor, edges: readonly Edge[], shared: readonly SharedEdge[]): LocatedOpening {
  const owner = floor.rooms.find((room) => room.id === opening.roomId)?.id ?? null;
  const boundary = opening.wallId
    ? floor.walls.find(({ id }) => id === opening.wallId)
    : edges.find((edge) => edge.roomId === owner && edge.index === opening.edge);
  const first = opening.offset - opening.width / 2;
  const last = first + opening.width;
  if (!boundary || first < -DISTANCE_TOLERANCE || last > length(boundary) + DISTANCE_TOLERANCE)
    return { opening, span: null, roomIds: owner ? [owner] : [], geometry: "Unplaced" };
  const span = { a: at(boundary, Math.max(first, 0)), b: at(boundary, Math.min(last, length(boundary))) };
  const byRoom = new Map<string, Interval[]>();
  const addRange = (id: string, segment: Segment) => {
    const range = spanIntersection(span, segment);
    if (!range) return;
    const ranges = byRoom.get(id) ?? [];
    ranges.push(range);
    byRoom.set(id, ranges);
  };
  if (opening.wallId) {
    for (const edge of edges) addRange(edge.roomId, edge);
  } else {
    for (const edge of shared) {
      if (edge.rooms.includes(owner ?? "")) addRange(edge.rooms[0] === owner ? edge.rooms[1] : edge.rooms[0], edge);
    }
  }
  const wholeRooms = roomCoverage(span, byRoom);
  // Another polygon can reuse this wall on the same side as the owner. Its
  // edge does not establish a crossing, but it does make the doorway ambiguous.
  const competingRooms = opening.wallId
    ? []
    : edges.flatMap((edge) => (edge.roomId !== owner && !byRoom.has(edge.roomId) && spanIntersection(span, edge) ? [edge.roomId] : []));
  const touching = new Set([...(owner ? [owner] : []), ...byRoom.keys(), ...competingRooms]);
  const fullyPlaced = new Set([...(owner ? [owner] : []), ...wholeRooms]);
  const conflictingHeight = shared.some(
    ({ rooms, kind, a, b }) => kind === "Wall height differs" && rooms.includes(owner ?? "") && spanIntersection(span, { a, b }),
  );
  if (touching.size !== fullyPlaced.size || touching.size > 2 || conflictingHeight || (opening.wallId && touching.size === 2))
    return { opening, span, roomIds: [...touching], geometry: "Ambiguous" };
  const roomIds = [...fullyPlaced];
  return { opening, span, roomIds, geometry: roomIds.length === 2 ? "Shared span" : roomIds.length ? "One room edge" : "Unplaced" };
}

export function inspectFloor(floor: PlanFloor) {
  const edges = floor.rooms.flatMap(edgesOf);
  const shared = roomBoundaries(edges);
  const openings = floor.openings.map((opening) => locateOpening(opening, floor, edges, shared));
  const overlappingOpenings = new Set<string>();
  for (const [index, first] of openings.entries()) {
    if (!first.span) continue;
    for (let next = index + 1; next < openings.length; next++) {
      const second = openings[next];
      if (!second.span || !spanIntersection(first.span, second.span)) continue;
      overlappingOpenings.add(first.opening.id);
      overlappingOpenings.add(second.opening.id);
    }
  }
  return {
    edges,
    shared,
    openings,
    overlappingOpenings,
    objects: floor.objects.map((object): LocatedObject => ({
      object,
      roomIds: floor.rooms.filter((room) => containsPoint(room, object.point)).map(({ id }) => id),
    })),
  };
}

export function roomLabelPoint(room: PlanRoom): Point {
  let total = 0;
  let x = 0;
  let y = 0;
  for (const [i, a] of room.points.entries()) {
    const b = room.points[(i + 1) % room.points.length];
    const area = cross(a, b);
    total += area;
    x += (a[0] + b[0]) * area;
    y += (a[1] + b[1]) * area;
  }
  const center: Point = [x / (3 * total), y / (3 * total)];
  if (containsPoint(room, center)) return center;
  // A concave room's centroid can lie outdoors. Find an interior label point.
  const [minX, minY, width, height] = floorViewBox(room.points, 0);
  for (const fx of [0.5, 0.25, 0.75])
    for (const fy of [0.5, 0.25, 0.75]) {
      const p: Point = [minX + fx * width, minY + fy * height];
      if (containsPoint(room, p)) return p;
    }
  return room.points[0];
}

export function floorViewBox(points: readonly Point[], padding = 0.55): [number, number, number, number] {
  if (!points.length) return [0, 0, 1, 1];
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return [left - padding, top - padding, Math.max(0.001, Math.max(...xs) - left + padding * 2), Math.max(0.001, Math.max(...ys) - top + padding * 2)];
}
