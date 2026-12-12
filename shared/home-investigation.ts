import type { HealthCheck } from "./health.ts";
import type { OrganizeEntityType } from "./organize.ts";

export type HomeInvestigationMode = "paused" | "local" | "ai" | "jev";
export type HomeInvestigationSource = "local" | "strong" | "jev";
export type HomeInvestigationSettings =
  | {
      ok: true;
      available: boolean;
      monitorEnabled: boolean;
      mode: HomeInvestigationMode;
      needsConsent: boolean;
      verifyRetainedTrace: boolean;
      jevReady: boolean;
      jevRevision: string;
    }
  | { ok: false; error: string };

export type InvestigationCause = "integration" | "reporting" | "missing-input" | "group";
export type InvestigationStep =
  | "restore-integration"
  | "check-reporting"
  | "identify-input"
  | "review-membership"
  | "check-group-state"
  | "check-trigger"
  | "check-condition"
  | "check-target";

export type InvestigationLink =
  | { kind: "entity"; type: OrganizeEntityType; id: string; label: string }
  | { kind: "health"; check: HealthCheck; label: string }
  | { kind: "area"; id: string; label: string }
  | { kind: "integration"; label: string };

export type InvestigationAutomationLink = Extract<InvestigationLink, { kind: "entity" }>;
export type InvestigationTraceObservation =
  | "condition-blocked"
  | "condition-passed"
  | "condition-false"
  | "command-reached"
  | "trigger-recorded"
  | "other-trigger"
  | "not-triggered"
  | "incomplete-run"
  | "step-unconfirmed";
export type InvestigationVerification =
  | { kind: "none" | "ambiguous" }
  | { kind: "disabled" | "unavailable" | "no-runs"; automation: InvestigationAutomationLink }
  | { kind: "retained"; automation: InvestigationAutomationLink; startedAt: string; observation: InvestigationTraceObservation };

export type HomeInvestigationPlan = {
  title: string;
  evidence: string;
  counts: { inputs: number; groups: number; automations: number; rooms: number };
  steps: { action: InvestigationStep; target: InvestigationLink }[];
  evidenceLinks: InvestigationLink[];
};

export type HomeInvestigationStatus =
  | "paused"
  | "monitor-paused"
  | "waiting"
  | "checking"
  | "clear"
  | "partial"
  | "stale"
  | "local"
  | "setup"
  | "consent"
  | "unpriced"
  | "budget"
  | "busy"
  | "cooldown"
  | "single-path"
  | "ambiguous"
  | "unavailable"
  | "prepared";

export type HomeInvestigationResponse =
  | {
      ok: true;
      available: boolean;
      mode: HomeInvestigationMode;
      status: HomeInvestigationStatus;
      source: HomeInvestigationSource | null;
      attemptedAt: string | null;
      readAt: string | null;
      aiAt: string | null;
      cached: boolean;
      cases: number;
      plan: HomeInvestigationPlan | null;
      verification: InvestigationVerification | null;
    }
  | { ok: false; error: string };
