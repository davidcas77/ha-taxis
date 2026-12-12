import { Activity, ArrowUpRight, Workflow } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import type {
  AutomationConfiguration,
  AutomationExplanationResponse,
  AutomationRun,
  AutomationRunOutcome,
  AutomationRunResponse,
  AutomationRunStep,
  AutomationTarget,
} from "../../shared/automation-explanation.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { LuxComparison } from "./automation-explanation-lux.tsx";
import type { Route } from "./route.ts";
import { Button } from "./ui.tsx";

const OUTCOMES: Record<AutomationRunOutcome, string> = {
  condition_failed: "Actions skipped because a condition failed",
  busy: "Skipped because the automation was already running",
  finished: "Run finished",
  aborted: "Run stopped",
  error: "Run ended with an error",
  cancelled: "Run cancelled",
  not_triggered: "Automation did not trigger",
  running: "Run still in progress",
  unknown: "Outcome unavailable",
};

const ORIGINS: Record<AutomationRun["origin"], string> = {
  configured: "Started by a configured trigger.",
  manual_or_service: "Started manually or by a service call.",
  unknown: "Home Assistant did not establish how this run started.",
};

const displayDate = (time: string) => new Date(time).toLocaleString();
const humanKind = (kind: string) => kind.replaceAll("_", " ");

export function automationState(entity: EntityItem): "Enabled" | "Disabled" | "Unknown" {
  if (entity.disabled || (!entity.restored && entity.state === "off")) return "Disabled";
  return !entity.restored && entity.state === "on" ? "Enabled" : "Unknown";
}

function Targets({ values, h, go }: { values: AutomationTarget[]; h: Hierarchy; go: (route: Route) => void }) {
  if (!values.length) return null;
  return (
    <ul className="mt-1 flex flex-wrap gap-1">
      {values.map(({ kind, id }) => {
        const entity = kind === "entity" ? h.entities[id] : undefined;
        const name =
          entity?.name ??
          (kind === "area"
            ? h.areas[id]?.name
            : kind === "device"
              ? h.devices[id]?.name
              : kind === "label"
                ? h.labels[id]?.name
                : kind === "floor"
                  ? h.floors.find((floor) => floor.id === id)?.name
                  : undefined) ??
          id;
        const route: Route | null = entity
          ? { page: "organize", type: organizeEntityType(entity), id }
          : kind === "area" && Object.hasOwn(h.areas, id)
            ? { page: "guide", areaId: id }
            : kind === "device" && Object.hasOwn(h.devices, id)
              ? { page: "organize", type: "devices", id }
              : null;
        const className = "inline-flex max-w-full items-center rounded-md border border-line bg-surface px-2 py-1 text-xs break-all";
        return (
          <li key={`${kind}:${id}`} className="min-w-0">
            {route ? (
              <button type="button" className={`${className} text-accent hover:underline`} onClick={() => go(route)} title={id}>
                {name}
              </button>
            ) : (
              <span className={className} title={id}>
                {name}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Configuration({ config, h, go }: { config: AutomationConfiguration | null; h: Hierarchy; go: (route: Route) => void }) {
  return (
    <details className="min-w-0 rounded-md border border-line bg-surface px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">Configured behavior</summary>
      {config ? (
        <div className="mt-2 grid gap-2 text-sm text-muted">
          {config.blueprint && <p>This automation uses a blueprint. The available configuration may contain only its inputs.</p>}
          <ConfigGroup title="Triggers" empty="No readable trigger details.">
            {config.triggers.map((trigger, index) => (
              <li key={index}>
                <span className="capitalize">{humanKind(trigger.kind)}</span>
                <Targets values={trigger.targets} h={h} go={go} />
              </li>
            ))}
          </ConfigGroup>
          <ConfigGroup title="Conditions" empty="No readable condition details.">
            {config.conditions.map((condition, index) => (
              <li key={index}>
                <span className="capitalize">{humanKind(condition.kind)}</span>
                {condition.below !== null && ` below ${condition.below}`}
                {condition.above !== null && ` above ${condition.above}`}
                {condition.state && ` is ${condition.state}`}
                <Targets values={condition.targets} h={h} go={go} />
              </li>
            ))}
          </ConfigGroup>
          <ConfigGroup title="Possible actions" empty="No readable service actions.">
            {config.actions.map((action, index) => (
              <li key={index}>
                <code>{action.service}</code>
                <Targets values={action.targets} h={h} go={go} />
              </li>
            ))}
          </ConfigGroup>
          {config.limited && <p>Only the first 16 entries in each group are shown.</p>}
        </div>
      ) : (
        <p className="mt-2 text-sm text-muted">Home Assistant did not make this automation’s current configuration available.</p>
      )}
    </details>
  );
}

function ConfigGroup({ title, empty, children }: { title: string; empty: string; children: ReactNode[] }) {
  return (
    <div>
      <h4 className="font-medium text-fg">{title}</h4>
      {children.length ? <ul className="mt-1 grid gap-1">{children}</ul> : <p>{empty}</p>}
    </div>
  );
}

function StepEvidence({ step, h, go }: { step: AutomationRunStep; h: Hierarchy; go: (route: Route) => void }) {
  if (step.kind === "trigger")
    return (
      <>
        <p>{!step.fired ? "Trigger did not fire" : step.trigger ? `Trigger ran (${humanKind(step.trigger)})` : "Home Assistant recorded the start"}</p>
        <Targets values={step.targets} h={h} go={go} />
      </>
    );
  if (step.kind === "branch")
    return (
      <p>{typeof step.branch === "number" ? `Choice ${step.branch + 1} selected` : `${step.branch[0].toUpperCase()}${step.branch.slice(1)} branch selected`}</p>
    );
  if (step.kind === "action")
    return (
      <>
        <p>
          {step.status === "sent"
            ? "Home Assistant sent "
            : step.status === "error"
              ? "Home Assistant reported an error for "
              : "Home Assistant recorded an attempt at "}
          <code className="break-all">{step.service}</code>
        </p>
        <Targets values={step.targets} h={h} go={go} />
        {(!step.targets.length || step.otherTargets) && <p className="text-xs text-muted">The trace did not establish every target.</p>}
      </>
    );
  const { reading, state } = step;
  const measured = (value: number) => `${value}${reading?.unit ? ` ${reading.unit}` : ""}`;
  const cutoff =
    reading &&
    [reading.above === null ? null : `above ${measured(reading.above)}`, reading.below === null ? null : `below ${measured(reading.below)}`]
      .filter(Boolean)
      .join(" and ");
  return (
    <>
      <p>{step.error ? "Home Assistant reported a condition error" : step.passed ? "Condition matched" : "Condition did not match"}</p>
      {reading && (
        <p className="text-sm text-muted">
          Observed {measured(reading.value)}. The condition required {cutoff}.
        </p>
      )}
      {state && (
        <p className="text-sm text-muted">
          Observed {state.actual}. The condition required {state.wanted}.
        </p>
      )}
      {step.entityId && <Targets values={[{ kind: "entity", id: step.entityId }]} h={h} go={go} />}
    </>
  );
}

function RunEvidence({ run, h, go, automationId }: { run: AutomationRun; h: Hierarchy; go: (route: Route) => void; automationId: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-line bg-surface px-3 py-2 wrap-anywhere">
      <div>
        <p className="text-sm font-semibold">{OUTCOMES[run.outcome]}</p>
        <p className="text-xs text-muted">
          <time dateTime={run.startedAt}>{displayDate(run.startedAt)}</time>
          {run.finishedAt && (
            <>
              {" "}
              to <time dateTime={run.finishedAt}>{displayDate(run.finishedAt)}</time>
            </>
          )}
        </p>
        <p className="mt-1 text-sm text-muted">{ORIGINS[run.origin]}</p>
      </div>
      {run.steps.length > 0 && (
        <ol className="grid gap-2 border-l border-line pl-3 text-sm">
          {run.steps.map((step, index) => (
            <li key={`${step.path}:${index}`}>
              <StepEvidence step={step} h={h} go={go} />
              {step.kind === "condition" && step.canCompareLux && run.outcome !== "not_triggered" && (
                <LuxComparison
                  key={`${automationId}:${run.id}:${step.at}`}
                  automationId={automationId}
                  runId={run.id}
                  startedAt={run.startedAt}
                  step={step}
                  areaId={run.lightingAreaId}
                  h={h}
                />
              )}
            </li>
          ))}
        </ol>
      )}
      {!run.steps.length ? (
        <p className="text-sm text-muted">The trace contained no readable step evidence.</p>
      ) : (
        run.limited && <p className="text-xs text-muted">Some trace steps could not be interpreted here.</p>
      )}
      {run.steps.some((step) => step.kind === "action") && <p className="text-xs text-muted">Physical device response was not verified.</p>}
      {window.location.pathname.startsWith("/api/hassio_ingress/") && (
        <a href={run.homeAssistantPath} target="_top" className="inline-flex items-center gap-1 text-sm text-accent hover:underline">
          View native trace <ArrowUpRight className="size-3" aria-hidden />
        </a>
      )}
    </div>
  );
}

export function AutomationExplanation({ h, entity, go }: { h: Hierarchy; entity: EntityItem; go: (route: Route) => void }) {
  const [overview, setOverview] = useState<AutomationExplanationResponse | null>(null);
  const [run, setRun] = useState<AutomationRunResponse | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);
  const request = useRef(0);

  const loadRun = async (id: string) => {
    const generation = ++request.current;
    setSelected(id);
    setRun(null);
    setReading(true);
    const result = await api.automationRun(entity.entityId, id);
    if (generation !== request.current) return;
    setReading(false);
    setRun(result);
  };
  const loadOverview = async () => {
    request.current++;
    setSelected("");
    setRun(null);
    setReading(false);
    setBusy(true);
    const result = await api.automationExplanation(entity.entityId);
    setOverview(result);
    setBusy(false);
    if (result.ok && result.history.kind === "retained" && result.history.runs.length) {
      const recent = result.history.runs;
      void loadRun((recent.find((item) => item.outcome !== "not_triggered") ?? recent[0]).id);
    }
  };

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-sunken p-3 wrap-anywhere" aria-label="Automation explanation">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <Workflow className="size-4 shrink-0 text-accent" aria-hidden />
            {entity.name}
          </h2>
          <p className="mt-1 break-all font-mono text-xs text-muted">{entity.entityId}</p>
          <p className="mt-1 text-xs font-medium text-muted">{automationState(entity)}</p>
        </div>
        <Button type="button" onClick={() => void loadOverview()} disabled={busy}>
          <Activity className="size-4 shrink-0" aria-hidden /> {busy ? "Reading…" : overview?.ok ? "Refresh evidence" : "Explain automation"}
        </Button>
      </div>
      <div aria-live="polite">{!busy && overview && !overview.ok && <p className="text-sm text-muted">{overview.error}</p>}</div>
      {overview?.ok && (
        <>
          <section aria-label="Retained run evidence" className="flex min-w-0 flex-col gap-2" aria-busy={busy || reading}>
            <h3 className="text-sm font-semibold">Retained run evidence</h3>
            {overview.history.kind === "unavailable" ? (
              <p className="text-sm text-muted">{overview.history.reason}</p>
            ) : overview.history.runs.length === 0 ? (
              <p className="text-sm text-muted">No run evidence available. Home Assistant returned no retained traces for this automation.</p>
            ) : (
              <>
                <label className="flex min-w-0 flex-col gap-1 text-xs text-muted">
                  Run time
                  <select
                    value={selected}
                    disabled={busy}
                    onChange={(event) => void loadRun(event.target.value)}
                    className="min-w-0 w-full rounded-md border border-line bg-surface p-2 text-sm text-fg"
                  >
                    {overview.history.runs.map((item) => (
                      <option key={item.id} value={item.id}>
                        {displayDate(item.startedAt)} · {OUTCOMES[item.outcome]}
                      </option>
                    ))}
                  </select>
                </label>
                {reading && (
                  <p role="status" className="text-sm text-muted">
                    Reading run evidence…
                  </p>
                )}
                {!busy &&
                  run &&
                  (run.ok ? (
                    <RunEvidence run={run.run} h={h} go={go} automationId={entity.entityId} />
                  ) : (
                    <p role="status" className="text-sm text-muted">
                      {run.error}
                    </p>
                  ))}
              </>
            )}
          </section>
          <Configuration config={overview.configuration} h={h} go={go} />
        </>
      )}
    </section>
  );
}
