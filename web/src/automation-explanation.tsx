import { ArrowUpRight, RefreshCw, Workflow } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type {
  AutomationExplanationResponse,
  AutomationRun,
  AutomationRunOutcome,
  AutomationRunResponse,
  AutomationRunStep,
  AutomationTarget,
} from "../../shared/automation-explanation.ts";
import { actionWords, describeAutomation, hierarchyLookup, plain, runWords, type Phrase } from "../../shared/automation-words.ts";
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

// Where a target opens, when it has a page.
function routeOf({ kind, id }: AutomationTarget, h: Hierarchy): Route | null {
  const entity = kind === "entity" ? h.entities[id] : undefined;
  if (entity) return { page: "organize", type: organizeEntityType(entity), id };
  if (kind === "area" && Object.hasOwn(h.areas, id)) return { page: "guide", areaId: id };
  return kind === "device" && Object.hasOwn(h.devices, id) ? { page: "organize", type: "devices", id } : null;
}

function Targets({ values, h, go }: { values: AutomationTarget[]; h: Hierarchy; go: (route: Route) => void }) {
  if (!values.length) return null;
  const look = hierarchyLookup(h);
  return (
    <ul className="mt-1 flex flex-wrap gap-1">
      {values.map((target) => {
        const { kind, id } = target;
        const name = look(target)?.name ?? id;
        const route = routeOf(target, h);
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

function Words({ phrase, h, go }: { phrase: Phrase; h: Hierarchy; go: (route: Route) => void }) {
  return phrase.map((part, index) => {
    if (typeof part === "string") return part;
    const route = routeOf(part.target, h);
    return route ? (
      <button key={index} type="button" className="text-left text-accent hover:underline" onClick={() => go(route)} title={part.target.id}>
        {part.name}
      </button>
    ) : (
      <span key={index} title={part.target.id}>
        {part.name}
      </span>
    );
  });
}

function WhatItDoes({ words, h, go }: { words: ReturnType<typeof describeAutomation>; h: Hierarchy; go: (route: Route) => void }) {
  return (
    <section aria-label="What it does" className="flex min-w-0 flex-col gap-2 rounded-md border border-line bg-surface px-3 py-2">
      <h3 className="text-sm font-semibold">What it does</h3>
      {words.note ? (
        <p className="text-sm">
          <Words phrase={words.note} h={h} go={go} />
        </p>
      ) : (
        <dl className="grid min-w-0 grid-cols-[4.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
          {(
            [
              ["When", words.when, "Taxis can't tell what starts it."],
              ["Only if", words.onlyIf, null],
              ["Then", words.then, "Taxis can't tell what it does."],
            ] as const
          ).map(([title, phrases, empty]) =>
            phrases.length || empty ? (
              <div key={title} className="contents">
                <dt className="font-medium text-muted">{title}</dt>
                <dd className="min-w-0">
                  {phrases.length ? (
                    <ul className="grid gap-0.5">
                      {phrases.map((phrase, index) => (
                        <li key={index}>
                          <Words phrase={phrase} h={h} go={go} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <span className="text-muted">{empty}</span>
                  )}
                </dd>
              </div>
            ) : null,
          )}
        </dl>
      )}
    </section>
  );
}

function StepEvidence({ step, h, go }: { step: AutomationRunStep; h: Hierarchy; go: (route: Route) => void }) {
  if (step.kind === "trigger")
    return (
      <>
        <p>{!step.fired ? "Trigger did not fire" : step.trigger ? `Trigger ran (${humanKind(step.trigger)})` : "Home Assistant recorded the start"}</p>
        <Targets values={step.targets} h={h} go={go} />
        {step.otherTargets && <p className="text-xs text-muted">The trace did not establish every target.</p>}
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
            ? "Home Assistant sent: "
            : step.status === "error"
              ? "Home Assistant reported an error for: "
              : "Home Assistant recorded an attempt to: "}
          <span title={step.service ?? undefined}>
            {step.service
              ? plain(actionWords({ service: step.service, targets: step.targets, ...(step.otherTargets ? { other: true as const } : {}) }, hierarchyLookup(h)))
              : "do something Taxis can't name"}
          </span>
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
          Observed {state.actual}. The condition required {state.wanted}
          {state.attribute ? ` for ${state.attribute.replaceAll("_", " ")}` : ""}.
        </p>
      )}
      {step.entityId && <Targets values={[{ kind: "entity", id: step.entityId }]} h={h} go={go} />}
    </>
  );
}

function RunSteps({ run, h, go, automationId }: { run: AutomationRun; h: Hierarchy; go: (route: Route) => void; automationId: string }) {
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
        <p className="text-sm text-muted">The record has no steps Taxis can read.</p>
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

type Read = { overview: Extract<AutomationExplanationResponse, { ok: true }>; latest: AutomationRunResponse | null };

const shortDate = (time: string) => new Date(time).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function AutomationExplanation({ h, entity, go }: { h: Hierarchy; entity: EntityItem; go: (route: Route) => void }) {
  const [read, setRead] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  // The run shown step by step; the line above is always the last one.
  const [run, setRun] = useState<AutomationRunResponse | null>(null);
  const [selected, setSelected] = useState("");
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
  const load = async () => {
    const generation = ++request.current;
    setBusy(true);
    setReading(false);
    setError(null);
    const overview = await api.automationExplanation(entity.entityId);
    if (generation !== request.current) return;
    if (!overview.ok) {
      setBusy(false);
      setRead(null);
      setError(overview.error);
      return;
    }
    const runs = overview.history.kind === "retained" ? overview.history.runs : [];
    const last = runs.find((item) => item.outcome !== "not_triggered") ?? runs[0];
    setSelected(last?.id ?? "");
    setRun(null);
    setRead({ overview, latest: null });
    const latest = last ? await api.automationRun(entity.entityId, last.id) : null;
    if (generation !== request.current) return;
    setBusy(false);
    setRun(latest);
    setRead({ overview, latest });
  };
  // It reads itself on opening. An answer for an automation that was left is dropped.
  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, [entity.entityId]);

  const look = hierarchyLookup(h);
  const history = read?.overview.history;
  const latest = read?.latest;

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
        <Button type="button" tone="ghost" onClick={() => void load()} disabled={busy}>
          <RefreshCw className="size-4 shrink-0" aria-hidden /> Refresh
        </Button>
      </div>
      <div aria-live="polite">
        {busy && !read && <p className="text-sm text-muted">Reading this automation…</p>}
        {!busy && error && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-warn">
            {error}
            <Button type="button" onClick={() => void load()}>
              Try again
            </Button>
          </p>
        )}
      </div>
      {read && history && (
        <>
          <WhatItDoes words={describeAutomation(read.overview.configuration, look)} h={h} go={go} />
          <section aria-label="Last run" className="flex min-w-0 flex-col gap-2 rounded-md border border-line bg-surface px-3 py-2" aria-busy={busy}>
            <h3 className="text-sm font-semibold">Last run</h3>
            {history.kind === "unavailable" ? (
              <p className="text-sm text-muted">{history.reason}</p>
            ) : history.runs.length === 0 ? (
              <p className="text-sm text-muted">Home Assistant has no recorded run of it.</p>
            ) : (
              <>
                <p role="status" className="text-sm">
                  {!latest ? "Reading the last run…" : latest.ok ? `${shortDate(latest.run.startedAt)}: ${runWords(latest.run, look)}` : latest.error}
                </p>
                <details className="min-w-0">
                  <summary className="cursor-pointer text-sm font-medium">Step by step and other runs</summary>
                  <div className="mt-2 flex min-w-0 flex-col gap-2">
                    <label className="flex min-w-0 flex-col gap-1 text-xs text-muted">
                      Run time
                      <select
                        value={selected}
                        disabled={busy}
                        onChange={(event) => void loadRun(event.target.value)}
                        className="min-w-0 w-full rounded-md border border-line bg-surface p-2 text-sm text-fg"
                      >
                        {history.runs.map((item) => (
                          <option key={item.id} value={item.id}>
                            {displayDate(item.startedAt)} · {OUTCOMES[item.outcome]}
                          </option>
                        ))}
                      </select>
                    </label>
                    {reading && (
                      <p role="status" className="text-sm text-muted">
                        Reading the run…
                      </p>
                    )}
                    {run &&
                      (run.ok ? (
                        <RunSteps run={run.run} h={h} go={go} automationId={entity.entityId} />
                      ) : (
                        <p role="status" className="text-sm text-muted">
                          {run.error}
                        </p>
                      ))}
                  </div>
                </details>
              </>
            )}
          </section>
        </>
      )}
    </section>
  );
}
