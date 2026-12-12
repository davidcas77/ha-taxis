import { roomMotionLightSignal, type RoomMotionLightHours, type RoomMotionLightResult } from "../../shared/room-motion-light.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import type { RestClient } from "../context.ts";
import { ROOM_OCCUPANCY_RECORDER_SETTLE_MS } from "../ha/room-occupancy-history.ts";
import { roomMotionLightHistoryPath } from "../ha/room-motion-light-history.ts";
import { observeRoomMotionLight } from "./room-motion-light.ts";

type Pair = { motion: EntityItem; light: EntityItem };

export function roomMotionLightPair(h: Hierarchy, areaId: string, motionId: string, lightId: string): Pair | null {
  const motion = Object.hasOwn(h.entities, motionId) ? h.entities[motionId] : undefined;
  const light = Object.hasOwn(h.entities, lightId) ? h.entities[lightId] : undefined;
  if (!motion || !light || !roomMotionLightSignal(h, areaId, motion, "motion") || !roomMotionLightSignal(h, areaId, light, "light")) return null;
  return { motion, light };
}

export async function readRoomMotionLight(
  rest: Pick<RestClient, "request">,
  pair: Pair,
  span: RoomMotionLightHours,
  time: number,
): Promise<RoomMotionLightResult> {
  const end = time - ROOM_OCCUPANCY_RECORDER_SETTLE_MS;
  const start = end - span * 3_600_000;
  const from = new Date(start).toISOString();
  const until = new Date(end).toISOString();
  const path = roomMotionLightHistoryPath(pair.motion.entityId, pair.light.entityId, from, until);
  const result = await rest.request("GET", path).catch(() => null);
  const observation =
    result?.status === 206 || result?.status === 413
      ? { kind: "history-limited" as const }
      : result?.status !== 200
        ? { kind: "history-unavailable" as const }
        : observeRoomMotionLight(result.body, pair, start, end);
  return { ok: true, from, until, observation };
}
