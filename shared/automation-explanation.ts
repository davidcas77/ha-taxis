import type { RecipeKey } from "./blueprints/types.ts";
import type { EntityItem } from "./types.ts";

export type AutomationTarget = { kind: "entity" | "device" | "area" | "floor" | "label"; id: string };

// A safe projection of a stored automation: kinds, known targets and tightly
// patterned values only. Nothing free-form (messages, templates, URLs) is kept.
export type AutomationTrigger = {
  kind: string;
  targets: AutomationTarget[];
  from?: string[];
  to?: string[];
  attribute?: string;
  // Seconds.
  for?: number;
  above?: number;
  below?: number;
  aboveOf?: string;
  belowOf?: string;
  // "07:00" (or "07:00:30"); an input_datetime is in targets instead.
  at?: string[];
  event?: "sunrise" | "sunset" | "start" | "shutdown" | "enter" | "leave";
  offset?: number;
  eventType?: string;
  value?: string;
  type?: string;
  subtype?: string;
  zone?: string;
  // Part of it is a template, or a value that is not safe to show.
  template?: true;
  hidden?: true;
};

export type AutomationCondition = {
  kind: string;
  targets: AutomationTarget[];
  below: number | null;
  above: number | null;
  state: string | null;
  states?: string[];
  attribute?: string;
  for?: number;
  after?: string;
  before?: string;
  afterOffset?: number;
  beforeOffset?: number;
  weekdays?: string[];
  zone?: string;
  type?: string;
  aboveOf?: string;
  belowOf?: string;
  // What an "or" or a "not" holds. "and" is flattened into its list.
  children?: AutomationCondition[];
  template?: true;
  hidden?: true;
};

export type AutomationAction = {
  service: string;
  targets: AutomationTarget[];
  // Inside a choice, an if or a repeat, or after a condition step.
  branch?: true;
  // A delay or a wait comes before it.
  waits?: true;
  all?: true;
  template?: true;
  // Some target is not one Taxis knows.
  other?: true;
};

export type AutomationConfiguration = {
  blueprint: boolean;
  blueprintName?: string;
  blueprintTargets?: AutomationTarget[];
  // Set for Taxis' own blueprints, with what its sentence names.
  recipe?: RecipeKey;
  recipeTargets?: AutomationTarget[];
  triggers: AutomationTrigger[];
  // Only the automation's own conditions; those inside the actions make their steps a branch.
  conditions: AutomationCondition[];
  actions: AutomationAction[];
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
      state: { actual: string; wanted: string; attribute?: string } | null;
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
