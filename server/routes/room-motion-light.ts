import { Hono } from "hono";
import { ROOM_MOTION_LIGHT_HOURS, type RoomMotionLightResponse } from "../../shared/room-motion-light.ts";
import type { AppContext } from "../context.ts";
import { validRoomMotionLightId } from "../ha/room-motion-light-history.ts";
import { readRoomMotionLight, roomMotionLightPair } from "../health/read-room-motion-light.ts";

type Context = Pick<AppContext, "ha" | "rest" | "clock" | "redact"> & { reader: Pick<AppContext["reader"], "read" | "backgroundReadGuard"> };
const duringApply = { ok: false, error: "Home Assistant settings may be changing. Try again after Apply finishes." } as const;

export function roomMotionLightRoutes({ ha, rest, clock, redact, reader }: Context) {
  const app = new Hono();
  let comparing = false;

  app.get("/rooms/:areaId/motion-light-history", async (c) => {
    c.header("Cache-Control", "no-store");
    if (c.req.header("x-taxis-request") !== "1") return c.json<RoomMotionLightResponse>({ ok: false, error: "Missing request header." }, 400);
    const areaId = c.req.param("areaId");
    const { hours, motion, light } = c.req.query();
    const span = ROOM_MOTION_LIGHT_HOURS.find((value) => String(value) === hours);
    if (
      !span ||
      !areaId ||
      areaId.length > 255 ||
      redact(areaId) !== areaId ||
      !motion ||
      !validRoomMotionLightId(motion, "motion") ||
      redact(motion) !== motion ||
      !light ||
      !validRoomMotionLightId(light, "light") ||
      redact(light) !== light ||
      Object.entries(c.req.queries()).some(([key, values]) => (key !== "hours" && key !== "motion" && key !== "light") || values.length !== 1)
    )
      return c.json<RoomMotionLightResponse>({ ok: false, error: "Choose one motion detector and one light in this room, for 24 hours or 7 days." }, 400);
    if (!ha || !rest) return c.json<RoomMotionLightResponse>({ ok: false, error: "Home Assistant history is unavailable." }, 503);
    if (comparing) return c.json<RoomMotionLightResponse>({ ok: false, error: "Another motion and light comparison is running. Try again shortly." }, 429);
    const stillCurrent = reader.backgroundReadGuard();
    if (!stillCurrent) return c.json<RoomMotionLightResponse>(duringApply, 409);

    comparing = true;
    try {
      const { read, cached } = await reader.read(true);
      if (!stillCurrent()) return c.json<RoomMotionLightResponse>(duringApply, 409);
      if (cached) return c.json<RoomMotionLightResponse>({ ok: false, error: "Taxis needs a current Home Assistant reading for this check." }, 502);
      const pair = roomMotionLightPair(read.live, areaId, motion, light);
      if (!pair) return c.json<RoomMotionLightResponse>({ ok: false, error: "One of the selected signals is no longer available for this room." }, 404);
      const result = await readRoomMotionLight(rest, pair, span, clock());
      if (!stillCurrent()) return c.json<RoomMotionLightResponse>(duringApply, 409);
      return c.json<RoomMotionLightResponse>(result);
    } catch {
      return c.json<RoomMotionLightResponse>({ ok: false, error: "Taxis could not verify the selected Home Assistant signals." }, 502);
    } finally {
      comparing = false;
    }
  });

  return app;
}
