import { Hono } from "hono";

import {
  ROOM_OCCUPANCY_HOURS,
  isOccupancyRecordedState,
  roomOccupancyRelation,
  type RoomOccupancyObservation,
  type RoomOccupancyResponse,
  type RoomOccupancySignal,
} from "../../shared/room-occupancy.ts";
import type { EntityItem } from "../../shared/types.ts";
import type { AppContext } from "../context.ts";
import { ROOM_OCCUPANCY_RECORDER_SETTLE_MS, roomOccupancyHistoryPath, validRoomOccupancyEntityId } from "../ha/room-occupancy-history.ts";
import { observeRoomOccupancy } from "../health/room-occupancy.ts";

type Context = Pick<AppContext, "ha" | "rest" | "clock" | "redact"> & { reader: Pick<AppContext["reader"], "read" | "backgroundReadGuard"> };
const allowedParameters = new Set(["hours", "occupancy", "motion", "third", "timer", "excludeFrom", "excludeUntil"]);
const duringApply = { ok: false, error: "Home Assistant settings may be changing. Try again after Apply finishes." } as const;

function exactTimestamp(value: string | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

export function roomOccupancyRoutes({ ha, rest, clock, redact, reader }: Context) {
  const app = new Hono();
  let comparing = false;

  app.get("/rooms/:areaId/occupancy-history", async (c) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("x-taxis-request") !== "1") return c.json<RoomOccupancyResponse>({ ok: false, error: "Missing request header." }, 400);
    const areaId = c.req.param("areaId");
    const { hours, occupancy, motion, third, timer, excludeFrom, excludeUntil } = c.req.query();
    const span = ROOM_OCCUPANCY_HOURS.find((value) => String(value) === hours);
    const selected: [RoomOccupancySignal, string][] = [
      ["occupancy", occupancy ?? ""],
      ["motion", motion ?? ""],
    ];
    if (third !== undefined) selected.push(["third", third]);
    if (timer !== undefined) selected.push(["timer", timer]);
    const ids = selected.map(([, id]) => id);
    if (
      !span ||
      !areaId ||
      areaId.length > 255 ||
      redact(areaId) !== areaId ||
      Object.entries(c.req.queries()).some(([key, values]) => !allowedParameters.has(key) || values.length !== 1) ||
      (timer !== undefined && !third?.startsWith("binary_sensor.")) ||
      new Set(ids).size !== ids.length ||
      selected.some(([key, id]) => !validRoomOccupancyEntityId(id, key) || redact(id) !== id)
    )
      return c.json<RoomOccupancyResponse>({ ok: false, error: "Choose distinct signals and a 1-hour, 8-hour, 24-hour or 7-day window." }, 400);
    const exclusion =
      excludeFrom === undefined && excludeUntil === undefined ? undefined : { fromMs: exactTimestamp(excludeFrom), untilMs: exactTimestamp(excludeUntil) };
    if (exclusion && !(exclusion.fromMs < exclusion.untilMs)) {
      return c.json<RoomOccupancyResponse>({ ok: false, error: "Enter a valid start and later end for the confirmed outage." }, 400);
    }
    if (!ha || !rest) return c.json<RoomOccupancyResponse>({ ok: false, error: "Home Assistant history is unavailable." }, 503);
    if (comparing) return c.json<RoomOccupancyResponse>({ ok: false, error: "Another occupancy comparison is running. Try again shortly." }, 429);
    const stillCurrent = reader.backgroundReadGuard();
    if (!stillCurrent) return c.json<RoomOccupancyResponse>(duringApply, 409);

    comparing = true;
    try {
      // Avoid drawing conclusions from the recorder's recent commit queue.
      const untilMs = clock() - ROOM_OCCUPANCY_RECORDER_SETTLE_MS;
      const fromMs = untilMs - span * 3_600_000;
      if (exclusion && !(fromMs < exclusion.fromMs && exclusion.untilMs < untilMs)) {
        return c.json<RoomOccupancyResponse>(
          { ok: false, error: "Both outage times must be inside the Recorder window. Choose a wider window if needed." },
          400,
        );
      }
      const { read, cached } = await reader.read(true);
      if (!stillCurrent()) return c.json<RoomOccupancyResponse>(duringApply, 409);
      if (cached) return c.json<RoomOccupancyResponse>({ ok: false, error: "Taxis needs a current Home Assistant reading for this check." }, 502);
      const h = read.live;
      if (!Object.hasOwn(h.areas, areaId)) return c.json<RoomOccupancyResponse>({ ok: false, error: "This room is no longer available." }, 404);

      const signals: { key: RoomOccupancySignal; entity: EntityItem }[] = [];
      for (const [key, id] of selected) {
        const entity = Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
        if (!entity || !roomOccupancyRelation(h, areaId, entity, key)) {
          return c.json<RoomOccupancyResponse>({ ok: false, error: "One of the selected signals is no longer available for this room." }, 404);
        }
        signals.push({ key, entity });
      }
      const from = new Date(fromMs).toISOString();
      const until = new Date(untilMs).toISOString();
      const excluded = exclusion && { from: new Date(exclusion.fromMs).toISOString(), until: new Date(exclusion.untilMs).toISOString() };
      const reply = (observation: RoomOccupancyObservation) =>
        c.json<RoomOccupancyResponse>({ ok: true, from, until, ...(excluded && { excluded }), observation });
      const currentIssues = signals.filter(({ entity }) => !isOccupancyRecordedState(entity.domain, entity.state)).map(({ key }) => key);
      const binary = signals.find(({ key, entity }) => key === "third" && entity.domain === "binary_sensor")?.entity;
      const historicalBinary =
        (span === 168 || timer !== undefined) &&
        currentIssues.length === 1 &&
        currentIssues[0] === "third" &&
        binary &&
        (binary.state === null || binary.state === "unknown" || binary.state === "unavailable");
      if (currentIssues.length && !historicalBinary) return reply({ kind: "current-issues", signals: currentIssues });

      const result = await rest.request("GET", roomOccupancyHistoryPath(ids, from, until)).catch(() => null);
      if (!stillCurrent()) return c.json<RoomOccupancyResponse>(duringApply, 409);
      if (result?.status === 206 || result?.status === 413) return reply({ kind: "history-limited" });
      if (result?.status !== 200) return reply({ kind: "history-unavailable" });
      const observation = observeRoomOccupancy(result.body, signals, fromMs, untilMs, exclusion);
      return reply(observation.kind === "observed" && historicalBinary ? { ...observation, currentIssues } : observation);
    } catch {
      return c.json<RoomOccupancyResponse>({ ok: false, error: "Taxis could not verify the selected Home Assistant signals." }, 502);
    } finally {
      comparing = false;
    }
  });

  return app;
}
