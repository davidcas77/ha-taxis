import type { NightRouteField, NightRouteReviewRequest } from "./night-route-review.ts";

export const NIGHT_ROUTE_HISTORY_HOURS = [24, 168] as const;
export const NIGHT_ROUTE_HISTORY_CHOICES = [10, 20, 30] as const;
export const NIGHT_ROUTE_STRIP_FOLLOW_SECONDS = 5;
export type NightRouteHistoryHours = (typeof NIGHT_ROUTE_HISTORY_HOURS)[number];
export type NightRouteHistoryChoice = (typeof NIGHT_ROUTE_HISTORY_CHOICES)[number];
export type NightRouteHistoryRequest = NightRouteReviewRequest & {
  hours: NightRouteHistoryHours;
  windowSeconds: NightRouteHistoryChoice;
  luxThreshold: NightRouteHistoryChoice;
  contactInverted: boolean;
};

export type NightRouteHistorySignal = NightRouteField | "sun";
export type NightRouteEntry = "recent" | "alreadyOpen" | "closed" | "consumed" | "uncertain";
export type NightRouteStripAfter = "turnedOn" | "remainedOff" | "alreadyOn" | "uncertain";
export type NightRoutePolicyCounts = { passesRecordedChecks: number; blocked: number; uncertain: number };
export type NightRouteHistoryObservation =
  | { kind: "history-unavailable" | "history-limited" | "no-history" }
  | {
      kind: "observed";
      currentIssues: NightRouteHistorySignal[];
      missingSignals: NightRouteHistorySignal[];
      coverage: { allSignalsKnownMs: number; windowMs: number; incompleteSignals: NightRouteHistorySignal[] };
      motionEntries: number;
      uncertainMotionChanges: number;
      entry: Record<NightRouteEntry, number>;
      horizon: { night: number; day: number; unknown: number };
      checks: {
        pauseOn: number;
        mainOn: number;
        stripOn: number;
        luxBelow: number;
        luxAtOrAbove: number;
        luxUnknown: number;
        contactReportUnknown: number;
      };
      policies: { recentOnly: NightRoutePolicyCounts; allowAlreadyOpen: NightRoutePolicyCounts };
      stripAfter: Record<NightRouteStripAfter, number>;
      examples: { at: string; entry: NightRouteEntry; stripAfter: NightRouteStripAfter }[];
    };

export type NightRouteHistoryResponse = { ok: false; error: string } | { ok: true; from: string; until: string; observation: NightRouteHistoryObservation };
