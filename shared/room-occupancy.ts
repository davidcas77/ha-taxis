import { isMotionGroup } from "./motion-group-observation.ts";
import { isHelperEntity } from "./roles.ts";
import type { EntityItem, Hierarchy } from "./types.ts";

export const ROOM_OCCUPANCY_HOURS = [1, 8, 24, 168] as const;
export type RoomOccupancyHours = (typeof ROOM_OCCUPANCY_HOURS)[number];
export type RoomOccupancySignal = "occupancy" | "motion" | "third" | "timer";
export type SignalRelation = "assigned" | "room-members" | "unassigned";
export type OccupancyRecordedState = "on" | "off" | "active" | "idle" | "paused";

export function isOccupancyRecordedState(domain: string, value: unknown): value is OccupancyRecordedState {
  return domain === "timer" ? value === "active" || value === "idle" || value === "paused" : value === "on" || value === "off";
}

export function roomOccupancyRelation(h: Hierarchy, areaId: string, entity: EntityItem | undefined, signal: RoomOccupancySignal): SignalRelation | null {
  if (!entity || entity.disabled || entity.hidden || entity.maintenance || entity.restored) return null;
  if (entity.areaId && entity.areaId !== areaId) return null;
  const helper = isHelperEntity(entity);
  const binary = entity.domain === "binary_sensor";
  const motion = binary && (entity.role === "motion" || isMotionGroup(entity, h));
  const usable =
    signal === "occupancy"
      ? entity.domain === "input_boolean" || (binary && helper && !motion && (entity.role === "presence" || entity.deviceClass === null))
      : signal === "motion"
        ? motion || (binary && helper && entity.deviceClass === null && entity.areaId === areaId)
        : signal === "timer"
          ? entity.domain === "timer"
          : entity.domain === "timer" || (binary && (entity.role === "presence" || helper || entity.deviceClass === null));
  if (!usable) return null;
  if (entity.areaId === areaId) return "assigned";
  if (entity.members.length > 0 && entity.members.every((id) => Object.hasOwn(h.entities, id) && h.entities[id].areaId === areaId && !h.entities[id].hidden))
    return "room-members";
  if (entity.members.length === 0 && signal !== "motion" && (helper || (signal === "third" && binary && entity.deviceClass === null))) return "unassigned";
  return null;
}

export type OccupancyHistoryIssue = {
  signal: RoomOccupancySignal;
  reason: "no-history" | "no-start-state" | "unavailable" | "unknown-state" | "ambiguous" | "recorder-gap";
};

export type ThirdOccupancySignal =
  | { kind: "binary"; onMs: number; offMs: number; unknownMs: number; occupancyOffWhileOnMs: number; jointKnownMs: number }
  | { kind: "timer"; activeMs: number; idleMs: number; pausedMs: number; unknownMs: number };

export type OccupancyInterval = { from: string; until: string; durationMs: number };
export type RoomOccupancyExclusion = Pick<OccupancyInterval, "from" | "until">;
export type OccupancyPattern = {
  totalMs: number;
  longest: OccupancyInterval | null;
  sustainedCount: number;
  sustainedMs: number;
};
export type OccupancyTransitionCount = { binary: number; occupancy: number; matched: number; tied: number };
export type OccupancyPatterns = {
  occupiedClearIdle: OccupancyPattern | null;
  occupiedClearIdleBinary: { off: OccupancyPattern; on: OccupancyPattern; unknown: OccupancyPattern } | null;
  occupancyOffBinaryOn: OccupancyPattern | null;
  occupiedClearBinaryOn: OccupancyPattern | null;
  binaryToOccupancy: { jointKnownMs: number; on: OccupancyTransitionCount; off: OccupancyTransitionCount } | null;
  timerKnownMs: number | null;
  allKnownMs: number | null;
};

export type RoomOccupancyObservation =
  | { kind: "history-unavailable" | "history-limited" | "no-history" }
  | { kind: "current-issues"; signals: RoomOccupancySignal[] }
  | {
      kind: "observed";
      pairKnownMs: number;
      occupiedMs: number;
      motionOnMs: number;
      motionClearMs: number;
      longestClear: OccupancyInterval | null;
      third: ThirdOccupancySignal | null;
      timer?: Extract<ThirdOccupancySignal, { kind: "timer" }>;
      patterns?: OccupancyPatterns;
      currentIssues?: RoomOccupancySignal[];
      issues: OccupancyHistoryIssue[];
    };

export type RoomOccupancyResponse =
  { ok: false; error: string } | { ok: true; from: string; until: string; excluded?: RoomOccupancyExclusion; observation: RoomOccupancyObservation };
