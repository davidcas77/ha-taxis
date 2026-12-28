import type { AreaReadiness, GuideStage } from "../../shared/guide.ts";
import type { AreaNode, Hierarchy } from "../../shared/types.ts";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const searchText = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/ς/g, "σ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function groupHomeRooms(h: Hierarchy, query: string): { id: string | null; name: string; rooms: AreaNode[] }[] {
  const groups = new Map(h.floors.map((floor) => [floor.id, { id: floor.id, name: floor.name, rooms: [] as AreaNode[] }]));
  const loose = { id: null, name: "No floor", rooms: [] as AreaNode[] };
  const terms = searchText(query).split(" ").filter(Boolean);
  for (const room of Object.values(h.areas)) {
    const group = (room.floorId && groups.get(room.floorId)) || loose;
    const haystack = searchText(`${room.name} ${room.id} ${group.name}`);
    if (terms.every((term) => haystack.includes(term))) group.rooms.push(room);
  }
  return [...groups.values(), loose]
    .filter((group) => group.rooms.length > 0)
    .map((group) => ({ ...group, rooms: group.rooms.sort((a, b) => collator.compare(a.name, b.name) || collator.compare(a.id, b.id)) }));
}

export const isEmptyRoom = (room: AreaNode) => room.deviceIds.length === 0 && room.entityIds.length === 0;

export type HomeRoomRow = {
  id: string;
  name: string;
  // Named only for a room away from the floor that holds the most rooms.
  floor: string | null;
  // What the room has, can have and needs checking; null while that is not known.
  counts: { has: number; can: number; check: number } | null;
};

type Possible = { have: readonly unknown[]; now: readonly unknown[]; check: readonly unknown[] };

// The Overview's rooms: the most to offer first. Without a search, rooms with
// nothing in any column are returned apart, to be folded away.
export function homeRoomRows(h: Hierarchy, possibilities: ReadonlyMap<string, Possible>, query: string) {
  const perFloor = new Map(groupHomeRooms(h, "").map((group) => [group.id, group.rooms.length]));
  const mainFloor = [...perFloor].sort((a, b) => b[1] - a[1])[0]?.[0];
  const all = groupHomeRooms(h, query).flatMap((group) =>
    group.rooms.map((room): HomeRoomRow => {
      const found = possibilities.get(room.id);
      return {
        id: room.id,
        name: room.name,
        floor: group.id === mainFloor ? null : group.name,
        counts: found ? { has: found.have.length, can: found.now.length, check: found.check.length } : null,
      };
    }),
  );
  all.sort(
    (a, b) =>
      (b.counts?.can ?? 0) - (a.counts?.can ?? 0) ||
      (b.counts?.check ?? 0) - (a.counts?.check ?? 0) ||
      collator.compare(a.name, b.name) ||
      collator.compare(a.id, b.id),
  );
  const nothing = ({ counts }: HomeRoomRow) => !query.trim() && counts !== null && !counts.has && !counts.can && !counts.check;
  return { rooms: all.filter((room) => !nothing(room)), empty: all.filter(nothing) };
}

const workOrder: readonly GuideStage[] = ["changes", "test", "recipes", "check", "helpers", "equipment", "unread"];

export function currentRoomWork(area: AreaReadiness) {
  for (const stage of workOrder) {
    const next = area.automations.find((automation) => automation.selected && automation.stage === stage);
    if (next) return next;
  }
  return null;
}

export function activeHomeRooms(areas: readonly AreaReadiness[]): AreaReadiness[] {
  return areas
    .flatMap((area) => {
      const next = currentRoomWork(area);
      return next ? [{ area, priority: workOrder.indexOf(next.stage) }] : [];
    })
    .sort((a, b) => a.priority - b.priority)
    .map(({ area }) => area);
}

export function roomWorkReason(area: AreaReadiness): string | null {
  const next = currentRoomWork(area);
  if (!next) return null;
  switch (next.stage) {
    case "changes":
      return `Review queued changes for ${next.label.toLowerCase()}.`;
    case "test":
      return `Test ${next.label.toLowerCase()} in the room.`;
    case "recipes":
      return `Continue setting up ${next.label.toLowerCase()}.`;
    case "check":
      return `Check the installation of ${next.label.toLowerCase()}.`;
    case "helpers":
      return `Review the helpers for ${next.label.toLowerCase()}.`;
    case "equipment":
      return `Match the required equipment for ${next.label.toLowerCase()}.`;
    case "unread":
      return `Check the Home Assistant status of ${next.label.toLowerCase()}.`;
    default:
      return null;
  }
}
