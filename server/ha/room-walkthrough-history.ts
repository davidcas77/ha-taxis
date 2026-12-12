import { MAX_ROOM_WALKTHROUGH_CHANNELS, ROOM_WALKTHROUGH_MINUTES, validRoomWalkthroughId } from "../../shared/room-walkthrough.ts";
import { canonicalUtc } from "./motion-history.ts";

const PATH = "/history/period/";
export const ROOM_WALKTHROUGH_WINDOW_MS = ROOM_WALKTHROUGH_MINUTES * 60_000;

export function validRoomWalkthroughIds(ids: readonly string[]): boolean {
  return ids.length >= 1 && ids.length <= MAX_ROOM_WALKTHROUGH_CHANNELS && new Set(ids).size === ids.length && ids.every(validRoomWalkthroughId);
}

export function roomWalkthroughHistoryPath(ids: readonly string[], from: string, until: string): string {
  // Full rows let us verify lux units and exact state changes, including restoration gaps.
  const parameters = new URLSearchParams({ filter_entity_id: ids.join(","), end_time: until, significant_changes_only: "0" });
  return PATH + encodeURIComponent(from) + "?" + parameters;
}

export function isRoomWalkthroughHistoryPath(path: string): boolean {
  if (!path.startsWith(PATH) || path.length > 2300) return false;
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
  return (
    canonicalUtc(until) - canonicalUtc(from) === ROOM_WALKTHROUGH_WINDOW_MS &&
    validRoomWalkthroughIds(ids) &&
    path === roomWalkthroughHistoryPath(ids, from, until)
  );
}
