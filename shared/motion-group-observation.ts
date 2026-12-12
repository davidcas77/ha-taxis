import type { EntityItem, Hierarchy } from "./types.ts";

export const MAX_MOTION_MEMBERS = 8;
export const MAX_MOTION_WINDOW_MS = 2 * 60 * 60 * 1000;
export const DEFAULT_MOTION_WINDOW_MS = 30 * 60 * 1000;
export const MOTION_HISTORY_SETTLE_MS = 5 * 1000;

export function isMotionGroup(entity: EntityItem, hierarchy: Hierarchy): boolean {
  if (entity.domain !== "binary_sensor" || entity.platform !== "group") return false;
  if (entity.role === "motion") return true;
  const knownMembers = entity.members.flatMap((id) => (Object.hasOwn(hierarchy.entities, id) ? [hierarchy.entities[id]] : []));
  return knownMembers.length > 0 && knownMembers.every((member) => member.role === "motion");
}

export type CurrentIssue = {
  entityId: string;
  reason: "missing" | "unavailable" | "disabled" | "unknown-state" | "not-binary";
};

export type HistoryIssue = {
  entityId: string;
  reason: "no-history" | "no-start-state" | "unavailable" | "unknown-state";
};

export type MotionExampleKind = "solo-followed" | "overlap" | "mixed-inputs" | "review-on" | "review-off";

export type MotionExample = {
  kind: MotionExampleKind;
  memberId: string;
  memberAt: string;
  groupAt?: string;
};

type MotionObservation =
  | { kind: "membership-unknown" | "too-many-members" | "history-unavailable" | "no-history" | "history-limited" }
  | { kind: "current-issues"; issues: CurrentIssue[] }
  | { kind: "history-incomplete"; issues: HistoryIssue[] }
  | {
      kind: "observed";
      members: { entityId: string; detections: number; onAtStart: boolean }[];
      group: { on: number; off: number; lastOn: string | null; lastOff: string | null };
      examples: MotionExample[];
    };

export type MotionGroupObservationResponse = { ok: false; error: string } | { ok: true; from: string; until: string; observation: MotionObservation };
