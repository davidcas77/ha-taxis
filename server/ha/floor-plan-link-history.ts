import { validFloorPlanHistoryId } from "../../shared/floor-plan-link-history.ts";
import { canonicalUtc } from "./motion-history.ts";
import { roomWalkthroughHistoryPath } from "./room-walkthrough-history.ts";

export const FLOOR_PLAN_LINK_HISTORY_WINDOW_MS = 7 * 24 * 60 * 60_000;
export const MAX_FLOOR_PLAN_LINK_HISTORY_CHUNK = 8;
export const floorPlanLinkHistoryPath = roomWalkthroughHistoryPath;

export function isFloorPlanLinkHistoryPath(path: string): boolean {
  const prefix = "/history/period/";
  if (!path.startsWith(prefix) || path.length > 2300) return false;
  const [stamp, query, extra] = path.slice(prefix.length).split("?");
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
    canonicalUtc(until) - canonicalUtc(from) === FLOOR_PLAN_LINK_HISTORY_WINDOW_MS &&
    ids.length >= 1 &&
    ids.length <= MAX_FLOOR_PLAN_LINK_HISTORY_CHUNK &&
    new Set(ids).size === ids.length &&
    ids.every(validFloorPlanHistoryId) &&
    path === floorPlanLinkHistoryPath(ids, from, until)
  );
}
