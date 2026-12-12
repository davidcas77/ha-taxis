import { jevRecord } from "./jev.ts";

export const PLAN_ADVICE_OUTCOMES = ["occupancy", "motion_lights", "left_open"] as const;
export const PLAN_ADVICE_CHECKS = ["stationary-coverage", "verify-opening", "compare-zones", "check-existing-rules", "check-reporting"] as const;
export const PLAN_ADVICE_COUNT_MAX = 24;
export type PlanAdviceOutcome = (typeof PLAN_ADVICE_OUTCOMES)[number];
export type PlanAdviceCheck = (typeof PLAN_ADVICE_CHECKS)[number];

const COUNTS = [
  "placements",
  "channels",
  "sharedChannels",
  "ambiguousChannels",
  "placedMotion",
  "areaMotion",
  "placedPresence",
  "areaPresence",
  "placedContacts",
  "areaContacts",
  "openPassages",
] as const;

export type PlanAdviceEvidence = Record<(typeof COUNTS)[number], number> & {
  coverage: "checked" | "partial" | "unknown";
  existingRules: "present" | "none-reported" | "unknown";
};
export type PlanAdviceRequest = { outcomes: PlanAdviceOutcome[]; evidence: PlanAdviceEvidence };
export type PlanAdviceResult =
  | { ok: true; outcome: PlanAdviceOutcome | "defer"; check: PlanAdviceCheck; checkedAt: string; cached: boolean }
  | { ok: false; error: string; code?: "setup" | "stale" | "busy" };

export function validatePlanAdviceRequest(input: unknown): PlanAdviceRequest | null {
  if (!jevRecord(input) || Object.keys(input).length !== 2 || !Object.hasOwn(input, "outcomes") || !Object.hasOwn(input, "evidence")) return null;
  const { outcomes, evidence } = input;
  if (!Array.isArray(outcomes) || !outcomes.length || outcomes.length > PLAN_ADVICE_OUTCOMES.length || new Set(outcomes).size !== outcomes.length) return null;
  const ordered = PLAN_ADVICE_OUTCOMES.filter((outcome) => outcomes.includes(outcome));
  if (ordered.length !== outcomes.length || !jevRecord(evidence) || Object.keys(evidence).length !== COUNTS.length + 2) return null;
  const { coverage, existingRules } = evidence;
  if (
    !Object.hasOwn(evidence, "coverage") ||
    (coverage !== "checked" && coverage !== "partial" && coverage !== "unknown") ||
    !Object.hasOwn(evidence, "existingRules") ||
    (existingRules !== "present" && existingRules !== "none-reported" && existingRules !== "unknown")
  )
    return null;

  const counts = {} as Record<(typeof COUNTS)[number], number>;
  for (const field of COUNTS) {
    const value = evidence[field];
    if (!Object.hasOwn(evidence, field) || typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > PLAN_ADVICE_COUNT_MAX) return null;
    counts[field] = value;
  }
  return { outcomes: ordered, evidence: { ...counts, coverage, existingRules } };
}
