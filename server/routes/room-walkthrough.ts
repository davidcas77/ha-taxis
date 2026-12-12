import { Hono } from "hono";
import { roomWalkthroughChannel, type RoomWalkthroughResponse } from "../../shared/room-walkthrough.ts";
import type { AppContext } from "../context.ts";
import { ROOM_OCCUPANCY_RECORDER_SETTLE_MS } from "../ha/room-occupancy-history.ts";
import { ROOM_WALKTHROUGH_WINDOW_MS, roomWalkthroughHistoryPath, validRoomWalkthroughIds } from "../ha/room-walkthrough-history.ts";
import { observeRoomWalkthrough, type RoomWalkthroughSelection } from "../health/room-walkthrough.ts";

type Context = Pick<AppContext, "ha" | "rest" | "clock" | "redact"> & { reader: Pick<AppContext["reader"], "read" | "backgroundReadGuard"> };
const duringApply = { ok: false, error: "Home Assistant settings may be changing. Try again after Apply finishes." } as const;

export function roomWalkthroughRoutes({ ha, rest, clock, redact, reader }: Context) {
  const app = new Hono();
  let checking = false;

  app.get("/rooms/:areaId/walkthrough-history", async (c) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("x-taxis-request") !== "1" || c.req.method !== "GET")
      return c.json<RoomWalkthroughResponse>({ ok: false, error: "Missing or invalid request header." }, 400);
    const areaId = c.req.param("areaId");
    const params = c.req.queries();
    const ids = params.entities?.[0]?.split(",") ?? [];
    if (
      !areaId ||
      areaId.length > 255 ||
      redact(areaId) !== areaId ||
      Object.keys(params).length !== 1 ||
      params.entities?.length !== 1 ||
      !validRoomWalkthroughIds(ids) ||
      ids.some((id) => redact(id) !== id)
    )
      return c.json<RoomWalkthroughResponse>({ ok: false, error: "Choose up to eight distinct channels in this room." }, 400);
    if (!ha || !rest) return c.json<RoomWalkthroughResponse>({ ok: false, error: "Home Assistant history is unavailable." }, 503);
    if (checking) return c.json<RoomWalkthroughResponse>({ ok: false, error: "Another room walk-through check is running. Try again shortly." }, 429);
    const stillCurrent = reader.backgroundReadGuard();
    if (!stillCurrent) return c.json<RoomWalkthroughResponse>(duringApply, 409);

    checking = true;
    try {
      const { read, cached } = await reader.read(true);
      if (!stillCurrent()) return c.json<RoomWalkthroughResponse>(duringApply, 409);
      if (cached) return c.json<RoomWalkthroughResponse>({ ok: false, error: "Taxis needs current room and channel assignments for this check." }, 502);
      const selected: RoomWalkthroughSelection[] = [];
      for (const id of ids) {
        const entity = Object.hasOwn(read.live.entities, id) ? read.live.entities[id] : undefined;
        const kind = entity && roomWalkthroughChannel(read.live, areaId, entity);
        if (!entity || !kind)
          return c.json<RoomWalkthroughResponse>({ ok: false, error: "One of the selected channels is no longer eligible in this room." }, 404);
        selected.push({ kind, entity });
      }
      const end = clock() - ROOM_OCCUPANCY_RECORDER_SETTLE_MS;
      const start = end - ROOM_WALKTHROUGH_WINDOW_MS;
      const from = new Date(start).toISOString();
      const until = new Date(end).toISOString();
      const result = await rest.request("GET", roomWalkthroughHistoryPath(ids, from, until)).catch(() => null);
      if (!stillCurrent()) return c.json<RoomWalkthroughResponse>(duringApply, 409);
      const observation =
        result?.status === 206 || result?.status === 413
          ? { kind: "history-limited" as const }
          : result?.status !== 200
            ? { kind: "history-unavailable" as const }
            : observeRoomWalkthrough(result.body, selected, start, end);
      return c.json<RoomWalkthroughResponse>({ ok: true, from, until, observation });
    } catch {
      return c.json<RoomWalkthroughResponse>({ ok: false, error: "Taxis could not verify the selected Home Assistant channels." }, 502);
    } finally {
      checking = false;
    }
  });

  return app;
}
