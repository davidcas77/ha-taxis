import { ENTITY_ID_RE } from "../../shared/changes.ts";
import { ROOM_MOTION_LIGHT_HOURS, type RoomMotionLightSignal } from "../../shared/room-motion-light.ts";
import { canonicalUtc, validMotionEntityId } from "./motion-history.ts";

const PATH = "/history/period/";

export function validRoomMotionLightId(id: string, key: RoomMotionLightSignal): boolean {
  return key === "motion" ? validMotionEntityId(id) : id.length <= 255 && id.startsWith("light.") && ENTITY_ID_RE.test(id);
}

export function roomMotionLightHistoryPath(motion: string, light: string, from: string, until: string): string {
  // Retain full timestamps for exact transition order and detecting recorder gaps.
  const parameters = new URLSearchParams({ filter_entity_id: [motion, light].join(","), end_time: until, no_attributes: "1", significant_changes_only: "0" });
  return PATH + encodeURIComponent(from) + "?" + parameters;
}

export function isRoomMotionLightHistoryPath(path: string): boolean {
  if (!path.startsWith(PATH) || path.length > 800) return false;
  const [stamp, query, extra] = path.slice(PATH.length).split("?");
  if (!stamp || !query || extra !== undefined) return false;
  let from: string;
  try {
    from = decodeURIComponent(stamp);
  } catch {
    return false;
  }
  const parameters = new URLSearchParams(query);
  const ids = parameters.get("filter_entity_id")?.split(",") ?? [];
  const until = parameters.get("end_time") ?? "";
  const span = canonicalUtc(until) - canonicalUtc(from);
  return (
    ROOM_MOTION_LIGHT_HOURS.some((hours) => span === hours * 3_600_000) &&
    ids.length === 2 &&
    validRoomMotionLightId(ids[0], "motion") &&
    validRoomMotionLightId(ids[1], "light") &&
    path === roomMotionLightHistoryPath(ids[0], ids[1], from, until)
  );
}
