import { NIGHT_ROUTE_HISTORY_HOURS } from "../../shared/night-route-history.ts";
import { NIGHT_ROUTE_SUN, validNightRouteId, type NightRouteEntities } from "../../shared/night-route-review.ts";
import { canonicalUtc } from "./motion-history.ts";

const PATH = "/history/period/";

export function nightRouteHistoryPath(route: NightRouteEntities, from: string, until: string): string {
  const ids = [route.contact, route.motion, route.illuminance, route.strip, route.main, route.pause, NIGHT_ROUTE_SUN];
  // Use full rows. The lux condition needs the unit from the historical sample,
  // and a same-value update can have a new last_updated and an old last_changed.
  const params = new URLSearchParams({ filter_entity_id: ids.join(","), end_time: until, significant_changes_only: "0" });
  return PATH + encodeURIComponent(from) + "?" + params;
}

export function isNightRouteHistoryPath(path: string): boolean {
  if (!path.startsWith(PATH) || path.length > 1700) return false;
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
  if (ids.length !== 7 || ids[6] !== NIGHT_ROUTE_SUN || new Set(ids).size !== 7 || !NIGHT_ROUTE_HISTORY_HOURS.some((hours) => span === hours * 3_600_000))
    return false;
  const [contact, motion, illuminance, strip, main, pause] = ids;
  const route = { contact, motion, illuminance, strip, main, pause };
  return (
    validNightRouteId("contact", contact) &&
    validNightRouteId("motion", motion) &&
    validNightRouteId("illuminance", illuminance) &&
    validNightRouteId("strip", strip) &&
    validNightRouteId("main", main) &&
    validNightRouteId("pause", pause) &&
    path === nightRouteHistoryPath(route, from, until)
  );
}
