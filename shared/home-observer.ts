export const HOME_OBSERVER_INTERVAL_MS = 60 * 60 * 1000;

export type HomeObservationCheck = "groups" | "unavailable";
export type HomeObservationChange = { check: HomeObservationCheck; detected: number; cleared: number; escalated: number; inputsChanged: number };
export type HomeObservationSnapshot = {
  readAt: string;
  comparison: "baseline" | "comparable" | "partial";
  caseCount: number;
  changes: HomeObservationChange[];
};
export type HomeObserverSettingsResponse = { ok: true; available: boolean; enabled: boolean } | { ok: false; error: string };
export type HomeObserverResponse =
  | {
      ok: true;
      available: boolean;
      enabled: boolean;
      running: boolean;
      lastAttemptAt: string | null;
      failed: boolean;
      stale: boolean;
      snapshot: HomeObservationSnapshot | null;
    }
  | { ok: false; error: string };
