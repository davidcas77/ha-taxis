import { onCameraDevice } from "./inventory.ts";
import { isHelperEntity } from "./roles.ts";
import type { EntityItem, Hierarchy } from "./types.ts";

export const ROOM_MOTION_LIGHT_HOURS = [24, 168] as const;
export type RoomMotionLightHours = (typeof ROOM_MOTION_LIGHT_HOURS)[number];
export type RoomMotionLightSignal = "motion" | "light";

export function roomMotionLightSignal(h: Hierarchy, areaId: string, item: EntityItem | undefined, signal: RoomMotionLightSignal): boolean {
  if (
    !Object.hasOwn(h.areas, areaId) ||
    !item?.inRegistry ||
    item.areaId !== areaId ||
    item.disabled ||
    item.hidden ||
    item.maintenance ||
    item.restored ||
    item.members.length ||
    isHelperEntity(item)
  )
    return false;
  if (item.deviceId && (!Object.hasOwn(h.devices, item.deviceId) || h.devices[item.deviceId].disabled)) return false;
  return signal === "motion"
    ? item.domain === "binary_sensor" &&
        item.role === "motion" &&
        item.deviceClass === "motion" &&
        item.deviceClassOverride === null &&
        !onCameraDevice(h, item)
    : item.domain === "light" && item.role === "light";
}

type MotionLightCadence = { starts: number; periodMs: number; maxErrorMs: number; from: string; until: string };

export type RoomMotionLightObservation =
  | { kind: "history-unavailable" | "history-limited" | "no-history" }
  | {
      kind: "observed";
      currentIssues: RoomMotionLightSignal[];
      coverage: { knownMs: number; windowMs: number; incompleteSignals: RoomMotionLightSignal[] };
      motion: { starts: number; matched: number; notFollowed: number; uncertain: number; clearMs: number };
      light: { starts: number; otherStarts: number; uncertainStarts: number; onMs: number };
      motionCadence: MotionLightCadence | null;
      cadence: MotionLightCadence | null;
      duration: { runs: number; durationMs: number; maxErrorMs: number; from: string; until: string } | null;
    };

export type RoomMotionLightResult = { ok: true; from: string; until: string; observation: RoomMotionLightObservation };
export type RoomMotionLightResponse = { ok: false; error: string } | RoomMotionLightResult;

export type HomeMotionLightSample = Omit<RoomMotionLightResult, "ok"> & {
  checkedAt: string;
  areaId: string;
  motion: string;
  light: string;
  rotation: { eligibleRooms: number; eligiblePairs: number; roomPosition: number; pairPosition: number; pairsInRoom: number };
};

export type HomeMotionLightResponse =
  | { ok: false; error: string }
  | {
      ok: true;
      available: boolean;
      monitorEnabled: boolean;
      enabled: boolean;
      running: boolean;
      lastAttemptAt: string | null;
      snapshot: HomeMotionLightSample | null;
      finding: HomeMotionLightSample | null;
    };
