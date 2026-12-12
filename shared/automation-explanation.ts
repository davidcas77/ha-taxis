import type { EntityItem } from "./types.ts";

export type AutomationTarget = { kind: "entity" | "device" | "area" | "floor" | "label"; id: string };

export type AutomationConfiguration = {
  blueprint: boolean;
  triggers: { kind: string; targets: AutomationTarget[] }[];
  conditions: { kind: string; targets: AutomationTarget[]; below: number | null; above: number | null; state: string | null }[];
  actions: { service: string; targets: AutomationTarget[] }[];
  limited: boolean;
};

export type AutomationRunOutcome = "condition_failed" | "busy" | "finished" | "aborted" | "error" | "cancelled" | "not_triggered" | "running" | "unknown";
export type AutomationRunSummary = { id: string; startedAt: string; finishedAt: string | null; outcome: AutomationRunOutcome };

export type AutomationRunStep = { at: string; path: string } & (
  | { kind: "trigger"; trigger: string | null; targets: AutomationTarget[]; fired: boolean }
  | {
      kind: "condition";
      passed: boolean | null;
      entityId: string | null;
      error: boolean;
      reading: { value: number; below: number | null; above: number | null; unit: string | null } | null;
      state: { actual: string; wanted: string } | null;
      canCompareLux?: true;
    }
  | { kind: "action"; service: string | null; targets: AutomationTarget[]; status: "sent" | "attempted" | "error"; otherTargets: boolean }
  | { kind: "branch"; branch: number | "default" | "then" | "else" }
);

export type AutomationRun = AutomationRunSummary & {
  origin: "configured" | "manual_or_service" | "unknown";
  steps: AutomationRunStep[];
  limited: boolean;
  lightingAreaId?: string;
  // Only for navigation to the native viewer. Never a URL supplied by HA.
  homeAssistantPath: string;
};

export type AutomationExplanationResponse =
  | {
      ok: true;
      configuration: AutomationConfiguration | null;
      history: { kind: "retained"; runs: AutomationRunSummary[] } | { kind: "unavailable"; reason: string };
    }
  | { ok: false; error: string };

export type AutomationRunResponse = { ok: true; run: AutomationRun } | { ok: false; error: string };

export type LuxNearStartUpdate =
  | {
      kind: "observed";
      observedAt: string;
      elapsedMicros: number;
      value: number;
      valueChanged: boolean;
      thresholdChanged: boolean | null;
    }
  | { kind: "ambiguous" | "reading-unavailable" | "unit-unverified" };

export type LuxHistoryComparison = (
  | { kind: "compared"; observedAt: string; value: number; passed: boolean; changed: boolean }
  | { kind: "stale" | "reading-unavailable" | "unit-unverified"; observedAt: string }
  | { kind: "no-history" | "ambiguous" | "history-limited" | "history-unavailable" }
) & { nearStart?: LuxNearStartUpdate };

export type LuxComparisonResponse = { ok: true; comparison: LuxHistoryComparison } | { ok: false; error: string };

export function isLuxSensor(entity: EntityItem | undefined): entity is EntityItem {
  return Boolean(
    entity &&
    entity.domain === "sensor" &&
    entity.deviceClass === "illuminance" &&
    entity.unit === "lx" &&
    !entity.disabled &&
    !entity.hidden &&
    !entity.restored,
  );
}

export function luxConditionMatches(value: number, { above, below }: { above: number | null; below: number | null }): boolean {
  return (above === null || value > above) && (below === null || value < below);
}
