import { Hono } from "hono";
import {
  NIGHT_ROUTE_HISTORY_CHOICES,
  NIGHT_ROUTE_HISTORY_HOURS,
  type NightRouteHistoryRequest,
  type NightRouteHistoryResponse,
  type NightRouteHistorySignal,
} from "../../shared/night-route-history.ts";
import { NIGHT_ROUTE_SUN, nightRouteFields, nightRouteSignalLink, validNightRouteId, type NightRouteField } from "../../shared/night-route-review.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import type { AppContext } from "../context.ts";
import { nightRouteHistoryPath } from "../ha/night-route-history.ts";
import { ROOM_OCCUPANCY_RECORDER_SETTLE_MS } from "../ha/room-occupancy-history.ts";
import { observeNightRoute } from "../health/night-route-history.ts";

type Context = Pick<AppContext, "ha" | "rest" | "clock" | "redact"> & { reader: Pick<AppContext["reader"], "read" | "backgroundReadGuard"> };
const fields = Object.keys(nightRouteFields) as NightRouteField[];
const parameters = new Set(["from", "to", "hours", "windowSeconds", "luxThreshold", "contactInverted", ...fields]);
const duringApply = { ok: false, error: "Home Assistant settings may be changing. Try again after Apply finishes." } as const;

function readRequest(query: Record<string, string[]>, redact: Context["redact"]): NightRouteHistoryRequest | null {
  if (Object.keys(query).length !== parameters.size || Object.entries(query).some(([key, values]) => !parameters.has(key) || values.length !== 1)) return null;
  const [from] = query.from;
  const [to] = query.to;
  const [contactInverted] = query.contactInverted;
  const hours = NIGHT_ROUTE_HISTORY_HOURS.find((value) => String(value) === query.hours[0]);
  const windowSeconds = NIGHT_ROUTE_HISTORY_CHOICES.find((value) => String(value) === query.windowSeconds[0]);
  const luxThreshold = NIGHT_ROUTE_HISTORY_CHOICES.find((value) => String(value) === query.luxThreshold[0]);
  const links = fields.map((field) => [field, query[field][0]] as const);
  if (
    !hours ||
    !windowSeconds ||
    !luxThreshold ||
    (contactInverted !== "true" && contactInverted !== "false") ||
    from === to ||
    [from, to].some((id) => !id || id.length > 255 || /[\x00-\x1f\x7f]/.test(id) || redact(id) !== id) ||
    new Set(links.map(([, id]) => id)).size !== fields.length ||
    links.some(([field, id]) => !validNightRouteId(field, id) || redact(id) !== id)
  )
    return null;
  return {
    from,
    to,
    hours,
    windowSeconds,
    luxThreshold,
    contactInverted: contactInverted === "true",
    ...Object.fromEntries(links),
  } as NightRouteHistoryRequest;
}

function linkedSignals(h: Hierarchy, request: NightRouteHistoryRequest): Record<NightRouteHistorySignal, EntityItem> | null {
  if (!Object.hasOwn(h.areas, request.from) || !Object.hasOwn(h.areas, request.to)) return null;
  const sun = Object.hasOwn(h.entities, NIGHT_ROUTE_SUN) ? h.entities[NIGHT_ROUTE_SUN] : undefined;
  if (!sun || sun.hidden || sun.disabled || sun.restored || sun.maintenance || (sun.deviceId && h.devices[sun.deviceId]?.disabled)) return null;
  const linked: Partial<Record<NightRouteField, EntityItem>> = {};
  for (const field of fields) {
    const { item, issues } = nightRouteSignalLink(h, request, field);
    if (!item || issues.length || item.hidden) return null;
    if (field === "contact" && ["window", "garage_door"].includes(item.deviceClassOverride ?? item.deviceClass ?? "")) return null;
    linked[field] = item;
  }
  return { ...linked, sun } as Record<NightRouteHistorySignal, EntityItem>;
}

export function nightRouteHistoryRoutes({ ha, rest, clock, reader, redact }: Context) {
  const app = new Hono();
  let checking = false;

  app.get("/floor-plan/night-route-history", async (c) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("x-taxis-request") !== "1") return c.json<NightRouteHistoryResponse>({ ok: false, error: "Missing request header." }, 400);
    const request = readRequest(c.req.queries(), redact);
    if (!request)
      return c.json<NightRouteHistoryResponse>({ ok: false, error: "Choose six distinct route signals, two rooms and a 24-hour or 7-day window." }, 400);
    if (!ha || !rest) return c.json<NightRouteHistoryResponse>({ ok: false, error: "Home Assistant history is unavailable." }, 503);
    if (checking) return c.json<NightRouteHistoryResponse>({ ok: false, error: "Another night route history check is running. Try again shortly." }, 429);
    const stillCurrent = reader.backgroundReadGuard();
    if (!stillCurrent) return c.json<NightRouteHistoryResponse>(duringApply, 409);

    checking = true;
    try {
      const now = clock();
      const untilMs = now - ROOM_OCCUPANCY_RECORDER_SETTLE_MS;
      const fromMs = untilMs - request.hours * 3_600_000;
      const { read, cached } = await reader.read(true);
      if (!stillCurrent()) return c.json<NightRouteHistoryResponse>(duringApply, 409);
      if (cached) return c.json<NightRouteHistoryResponse>({ ok: false, error: "Taxis needs a current Home Assistant reading for this check." }, 502);
      const signals = linkedSignals(read.live, request);
      if (!signals)
        return c.json<NightRouteHistoryResponse>({ ok: false, error: "One of the selected night route signals or room links is no longer available." }, 404);
      const from = new Date(fromMs).toISOString();
      const until = new Date(untilMs).toISOString();
      const result = await rest.request("GET", nightRouteHistoryPath(request, from, until)).catch(() => null);
      if (!stillCurrent()) return c.json<NightRouteHistoryResponse>(duringApply, 409);
      const observation =
        result?.status === 206 || result?.status === 413
          ? ({ kind: "history-limited" } as const)
          : result?.status === 200
            ? observeNightRoute(result.body, signals, request, fromMs, untilMs, now)
            : ({ kind: "history-unavailable" } as const);
      return c.json<NightRouteHistoryResponse>({ ok: true, from, until, observation });
    } catch {
      return c.json<NightRouteHistoryResponse>({ ok: false, error: "Taxis could not verify the selected Home Assistant signals." }, 502);
    } finally {
      checking = false;
    }
  });
  return app;
}
