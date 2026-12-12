import type { AutomationRun, AutomationRunStep, AutomationRunSummary } from "../../shared/automation-explanation.ts";
import { isObj } from "../../shared/health/automation-scan.ts";
import type { InvestigationTraceObservation, InvestigationVerification } from "../../shared/home-investigation.ts";
import type { AppContext } from "../context.ts";
import { automationItemId, explainRetainedRun, summarizeRetainedRuns } from "../ha/automation-trace.ts";
import type { Read } from "../ha/reader.ts";
import type { InvestigationTraceTarget } from "./investigation-evidence.ts";

export type ActiveTraceTarget = Extract<InvestigationTraceTarget, { kind: "active" }>;
type TraceIO = Pick<AppContext, "ha" | "redact" | "clock">;
const MAX_LIST_ROWS = 1024;
const AUTOMATION = /^automation\.[a-z0-9_]{1,244}$/;
const COMMAND_PATH = /^action\/\d+(?:\/(?:choose\/\d+\/sequence|default|then|else|sequence)\/\d+)*$/;
const timestamps = (row: unknown) => (isObj(row) && isObj(row.timestamp) ? row.timestamp : {});

function latest(raw: unknown, itemId: string, context: Parameters<typeof summarizeRetainedRuns>[2], now: number) {
  if (!Array.isArray(raw) || raw.length > MAX_LIST_ROWS) return { kind: "unavailable" } as const;
  if (!raw.length) return { kind: "no-runs" } as const;
  // The interactive list intentionally tolerates malformed rows and puts actual
  // runs first. An automatic check cannot silently pick an older run.
  let newest: AutomationRunSummary | undefined;
  let exactTime: { start: unknown; finish: unknown } | undefined;
  let tied = false;
  const seen = new Set<string>();
  for (const row of raw) {
    const summary = summarizeRetainedRuns([row], itemId, context)?.[0];
    const { start, finish } = timestamps(row);
    if (!summary || seen.has(summary.id) || Date.parse(summary.startedAt) > now) return { kind: "unavailable" } as const;
    if (finish != null && !summary.finishedAt) return { kind: "unavailable" } as const;
    if (!summary.finishedAt && (summary.outcome === "finished" || summary.outcome === "condition_failed")) return { kind: "unavailable" } as const;
    if (summary.finishedAt && (summary.finishedAt < summary.startedAt || Date.parse(summary.finishedAt) > now)) return { kind: "unavailable" } as const;
    seen.add(summary.id);
    if (!newest || summary.startedAt > newest.startedAt) {
      newest = summary;
      exactTime = { start, finish };
      tied = false;
    } else if (summary.startedAt === newest.startedAt) tied = true;
  }
  return newest && exactTime && !tied ? ({ kind: "run", newest, exactTime } as const) : ({ kind: "unavailable" } as const);
}

function verifiedCommand(command: AutomationRunStep, steps: AutomationRunStep[]) {
  if (command.kind !== "action" || command.status !== "sent" || !COMMAND_PATH.test(command.path)) return false;
  const parts = command.path.split("/");
  for (let index = 2; index < parts.length; index += 1) {
    const part = parts[index];
    if (part !== "choose" && part !== "default" && part !== "then" && part !== "else") continue;
    const expected = part === "choose" ? Number(parts[index + 1]) : part;
    const parent = parts.slice(0, index).join("/");
    const branches = steps.filter((step) => step.kind === "branch" && step.path === parent && step.at <= command.at);
    if (branches.length !== 1 || branches[0].kind !== "branch" || branches[0].branch !== expected) return false;
  }
  return true;
}

function observe(run: AutomationRun, { role, input }: ActiveTraceTarget): InvestigationTraceObservation {
  if (run.outcome === "not_triggered") return "not-triggered";
  if (!run.finishedAt || !["condition_failed", "finished"].includes(run.outcome)) return "incomplete-run";
  const steps = run.steps.filter(({ at }) => at >= run.startedAt && at <= run.finishedAt!);
  const mentionsInput = (targets: { kind: string; id: string }[]) => targets.some(({ kind, id }) => kind === "entity" && id === input);
  const triggers = steps.filter((step) => step.kind === "trigger" && step.fired && /^trigger\/\d+$/.test(step.path));
  const fired = triggers.some((step) => step.kind === "trigger" && step.targets.length === 1 && mentionsInput(step.targets));
  if (role === "trigger" && (!fired || triggers.length !== 1)) {
    return run.origin === "manual_or_service" ||
      (triggers.length === 1 && triggers[0].kind === "trigger" && triggers[0].targets.length > 0 && !mentionsInput(triggers[0].targets))
      ? "other-trigger"
      : "step-unconfirmed";
  }
  const failedGates = steps.filter((step) => step.kind === "condition" && step.passed === false && !step.error && /^condition\/\d+$/.test(step.path));
  if (run.outcome === "condition_failed" && failedGates.length === 1) {
    const gate = failedGates[0];
    if (role !== "condition" || (gate.kind === "condition" && gate.entityId === input)) return "condition-blocked";
  }
  if (role === "condition") {
    const tested = steps.filter((step) => step.kind === "condition" && !step.error && step.entityId === input);
    if (tested.length !== 1 || tested[0].kind !== "condition" || tested[0].passed === null) return "step-unconfirmed";
    return tested[0].passed ? "condition-passed" : "condition-false";
  }
  if (
    run.outcome === "finished" &&
    steps.some((step) => step.kind === "action" && (role !== "target" || mentionsInput(step.targets)) && verifiedCommand(step, steps))
  ) {
    return "command-reached";
  }
  return role === "trigger" ? "trigger-recorded" : "step-unconfirmed";
}

export async function inspectInvestigationTrace(
  io: TraceIO,
  source: Read,
  target: ActiveTraceTarget,
  valid: () => boolean,
): Promise<InvestigationVerification> {
  const { ha, clock, redact } = io;
  const { automation } = target;
  const unavailable = { kind: "unavailable", automation } as const;
  const id = automation.id;
  if (!ha || !valid() || !AUTOMATION.test(id) || redact(id) !== id || !Object.hasOwn(source.live.entities, id)) return unavailable;
  const entity = source.live.entities[id];
  if (entity.disabled || entity.state === "off" || (entity.deviceId && source.live.devices[entity.deviceId]?.disabled)) return { kind: "disabled", automation };
  if (entity.state !== "on" || entity.restored || entity.domain !== "automation") return unavailable;
  const itemId = automationItemId(source, id);
  if (!itemId || itemId !== target.itemId || redact(itemId) !== itemId) return unavailable;
  const scope = { domain: "automation", item_id: itemId };
  const context = { h: source.live, redact };
  try {
    const rows = await ha.command<unknown>("trace/list", scope);
    if (!valid()) return unavailable;
    const list = latest(rows, itemId, context, clock());
    if (list.kind !== "run") return { kind: list.kind, automation };
    const summary = list.newest;
    const raw = await ha.command<unknown>("trace/get", { ...scope, run_id: summary.id });
    if (!valid()) return unavailable;
    const { start, finish } = timestamps(raw);
    if (start !== list.exactTime.start || (finish ?? null) !== (list.exactTime.finish ?? null)) return unavailable;
    const run = explainRetainedRun(raw, itemId, summary.id, context);
    if (!run || run.startedAt !== summary.startedAt || run.finishedAt !== summary.finishedAt || run.outcome !== summary.outcome) return unavailable;
    return { kind: "retained", automation, startedAt: run.startedAt, observation: observe(run, target) };
  } catch {
    return unavailable;
  }
}
