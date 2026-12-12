import { ENTITY_ID_RE } from "../../shared/changes.ts";
import { ROOM_OCCUPANCY_HOURS, type RoomOccupancySignal } from "../../shared/room-occupancy.ts";
import { canonicalUtc, validMotionEntityId } from "./motion-history.ts";

const PATH = "/history/period/";
export const ROOM_OCCUPANCY_RECORDER_SETTLE_MS = 5_000;

export function validRoomOccupancyEntityId(id: string, signal: RoomOccupancySignal): boolean {
  if (validMotionEntityId(id)) return true;
  if (id.length > 255 || !ENTITY_ID_RE.test(id)) return false;
  return (signal === "occupancy" && id.startsWith("input_boolean.")) || (signal === "third" && id.startsWith("timer."));
}

export function roomOccupancyHistoryPath(ids: readonly string[], from: string, until: string): string {
  const params = new URLSearchParams({
    filter_entity_id: ids.join(","),
    end_time: until,
    minimal_response: "1",
    no_attributes: "1",
    significant_changes_only: "1",
  });
  return PATH + encodeURIComponent(from) + "?" + params;
}

export function isRoomOccupancyHistoryPath(path: string): boolean {
  if (!path.startsWith(PATH) || path.length > 1024) return false;
  const [stamp, query, extra] = path.slice(PATH.length).split("?");
  if (!stamp || !query || extra !== undefined) return false;
  const params = new URLSearchParams(query);
  const ids = params.get("filter_entity_id")?.split(",") ?? [];
  const until = params.get("end_time") ?? "";
  let from: string;
  try {
    from = decodeURIComponent(stamp);
  } catch {
    return false;
  }
  const span = canonicalUtc(until) - canonicalUtc(from);
  return (
    ROOM_OCCUPANCY_HOURS.some((hours) => span === hours * 3_600_000) &&
    (ids.length === 2 || ids.length === 3) &&
    new Set(ids).size === ids.length &&
    ids.every((id, index) => validRoomOccupancyEntityId(id, index === 0 ? "occupancy" : index === 1 ? "motion" : "third")) &&
    path === roomOccupancyHistoryPath(ids, from, until)
  );
}
