import { useEffect, useRef, useState } from "react";
import type {
  HomeInvestigationMode,
  HomeInvestigationResponse,
  HomeInvestigationSettings,
  HomeInvestigationStatus as Status,
  InvestigationLink,
  InvestigationStep,
  InvestigationTraceObservation,
  InvestigationVerification,
} from "../../shared/home-investigation.ts";
import { api, type HomeInvestigationPreference } from "./api.ts";
import { AI_SETTINGS, JEV_SETTINGS, toHash, type Route } from "./route.ts";
import { Button } from "./ui.tsx";

const MODE: Record<HomeInvestigationMode, string> = { paused: "Paused", local: "Local planning", ai: "AI-assisted planning", jev: "Jev-assisted ranking" };
const STATUS: Record<Status, string> = {
  paused: "Investigation is paused.",
  "monitor-paused": "The Home monitor is paused.",
  waiting: "Waiting for the first hourly investigation.",
  checking: "Checking the latest evidence…",
  clear: "No issues matched the integration, reporting, group or automation reference checks.",
  partial: "Some integration or automation evidence could not be verified. No plan was prepared.",
  stale: "The evidence changed or is out of date. The next check will review it again.",
  local: "Prepared from local evidence.",
  setup: "Using local evidence. AI planning needs an enabled Strong model and an API key.",
  consent: "Using local evidence. Allow AI planning again in Settings.",
  unpriced: "Using local evidence. The Strong model needs a known price.",
  budget: "Using local evidence. The AI budget is too low or this month has unpriced usage.",
  busy: "Using local evidence. The AI service was busy at the last check.",
  cooldown: "Using local evidence. AI planning was attempted in the last 24 hours.",
  "single-path": "Using local evidence. There was only one investigation path to check.",
  ambiguous: "Using local evidence. The model could not confidently rank the possible checks.",
  unavailable: "The last investigation did not complete.",
  prepared: "Strong AI selected the steps from verified local evidence.",
};
const JEV_STATUS: Partial<Record<Status, string>> = {
  setup: "Using local evidence. Enable Jev and save a key in Settings.",
  consent: "Using local evidence. Allow Jev background ranking again in Settings.",
  budget: "Using local evidence. The monthly Jev request limit was reached.",
  busy: "Using local evidence. Jev was busy at the last check.",
  cooldown: "Using local evidence. Jev or Strong was already tried in the last 24 hours.",
  ambiguous: "Using local evidence. Jev could not confidently rank the possible checks.",
};
const STEP: Record<InvestigationStep, string> = {
  "restore-integration": "Check the reported integration failure and restore its connection or setup in Home Assistant.",
  "check-reporting": "Confirm the input reports a current value and updates during normal use.",
  "identify-input": "Find the intended replacement in Home Assistant and review the references that need updating.",
  "review-membership": "Open the helper and verify its member list and member states.",
  "check-group-state": "Confirm the group follows its members after the input recovers.",
  "check-trigger": "Look for a new automation trace after a normal trigger event.",
  "check-condition": "Open a trace from normal use and verify that the condition evaluates as expected.",
  "check-target": "Open a trace from normal use and confirm the action reaches its target.",
};
const OBSERVATION: Record<InvestigationTraceObservation, string> = {
  "condition-blocked": "A recorded condition stopped this execution before its actions.",
  "condition-passed": "The linked condition evaluated true in this execution.",
  "condition-false": "The linked condition evaluated false. Other branches may still have run.",
  "command-reached": "Home Assistant reached a command on the recorded path. The physical result remains unconfirmed.",
  "trigger-recorded": "The trace recorded the linked trigger. The command and physical outcome remain unconfirmed.",
  "other-trigger": "The trace recorded a different trigger or an invocation outside the linked trigger.",
  "not-triggered": "Home Assistant marked this trace as not triggered.",
  "incomplete-run": "This run has no completed execution that establishes a result for the linked step.",
  "step-unconfirmed": "This trace did not establish what happened at the linked step.",
};

export function HomeInvestigationSettingsPanel({ monitorEnabled, jevVersion }: { monitorEnabled?: boolean; jevVersion: number }) {
  const [settings, setSettings] = useState<HomeInvestigationSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  const load = async (preference?: HomeInvestigationPreference) => {
    const reading = ++request.current;
    setBusy(true);
    const result = await (preference ? api.saveHomeInvestigationSettings(preference) : api.homeInvestigationSettings());
    if (reading !== request.current) return;
    setSettings(result);
    setBusy(false);
  };
  useEffect(() => {
    void load();
    return () => {
      request.current++;
    };
  }, [monitorEnabled, jevVersion]);
  const monitorOn = monitorEnabled ?? (settings?.ok && settings.monitorEnabled);
  return (
    <section aria-labelledby="home-investigation-settings" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3.5">
      <h2 id="home-investigation-settings" className="text-sm font-semibold">
        Home investigation
      </h2>
      <p className="max-w-[72ch] text-[13px] text-muted">
        On each hourly Home monitor check, Taxis connects integration failures, affected inputs, groups and saved automation references across the house. The
        plan stays in Health while Taxis runs, even with this page closed, and Overview names it. Taxis only reads Home Assistant.
      </p>
      <p className="max-w-[72ch] text-[13px] text-muted">
        Local planning needs no AI setup. AI-assisted planning uses your Strong provider and its monthly budget. Both providers receive anonymous case and path
        numbers, issue categories, counts and possible checks. Home Assistant names, entity IDs, locations, configuration and free text stay local.
      </p>
      {settings?.ok && settings.available && (
        <>
          <p role="status" className="text-xs text-muted">
            {MODE[settings.mode]}
            {settings.needsConsent ? ` · ${settings.mode === "jev" ? "Jev" : "AI"} permission needed` : ""}
            {!monitorOn && " · Enable Home monitoring to run checks"}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void load({ mode: "local" })} disabled={busy || settings.mode === "local"}>
              Use local planning
            </Button>
            <Button onClick={() => void load({ mode: "ai" })} disabled={busy || !monitorOn || (settings.mode === "ai" && !settings.needsConsent)}>
              {settings.mode === "ai" && settings.needsConsent ? "Allow AI planning again" : "Allow AI-assisted planning"}
            </Button>
            <Button tone="ghost" onClick={() => void load({ mode: "paused" })} disabled={busy || settings.mode === "paused"}>
              Pause investigation
            </Button>
          </div>
          <div className="grid justify-items-start gap-1 border-t border-line pt-2" aria-labelledby="home-jev-ranking">
            <h3 id="home-jev-ranking" className="text-[13px] font-medium">
              Jev background ranking
            </h3>
            <p className="max-w-[72ch] text-[13px] text-muted">Jev ranks possible next checks in the background. You can use it without a Strong model.</p>
            <p className="max-w-[72ch] text-xs text-muted">
              Home investigation makes at most one provider request in 24 hours across Jev and Strong. Jev attempts may incur charges and count toward your
              shared monthly Jev request limit (UTC).
            </p>
            {settings.jevReady === false && (
              <p className="text-xs text-muted">Enable Jev and save a key to allow background ranking. Taxis can still use local planning.</p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                disabled={busy || !monitorOn || !settings.jevReady || (settings.mode === "jev" && !settings.needsConsent)}
                onClick={() => void load({ mode: "jev", allowUnattendedJev: true, jevRevision: settings.jevRevision })}
              >
                {settings.mode === "jev" ? (settings.needsConsent ? "Allow Jev ranking again" : "Jev ranking allowed") : "Allow Jev background ranking"}
              </Button>
              {settings.jevReady === false && <JevSetupLink />}
            </div>
          </div>
          <div className="grid justify-items-start gap-1 border-t border-line pt-2">
            <p className="max-w-[72ch] text-[13px] text-muted">
              Optional retained trace checks read at most one related automation run per hour while Home monitoring and investigation are active. The summary
              stays in Taxis memory. Trace data stays local to Taxis and Home Assistant.
            </p>
            <Button
              tone="ghost"
              onClick={() => void load({ verifyRetainedTrace: !settings.verifyRetainedTrace })}
              disabled={busy || (!settings.verifyRetainedTrace && (settings.mode === "paused" || !monitorOn))}
            >
              {settings.verifyRetainedTrace ? "Turn off retained trace checks" : "Allow retained trace checks"}
            </Button>
          </div>
        </>
      )}
      {!settings && (
        <p role="status" className="text-xs text-muted">
          Reading investigation preference…
        </p>
      )}
      {settings?.ok && !settings.available && <p className="text-xs text-muted">Available in the supervised Taxis app.</p>}
      {settings?.ok === false && (
        <div className="flex flex-wrap items-center gap-2">
          <span role="alert" className="text-xs text-danger">
            {settings.error}
          </span>
          <Button onClick={() => void load()} disabled={busy}>
            Reload investigation preference
          </Button>
        </div>
      )}
    </section>
  );
}

function JevSetupLink() {
  const hash = toHash(JEV_SETTINGS);
  return (
    <a
      href={hash}
      className="rounded px-1 py-1.5 text-xs font-medium text-accent hover:underline"
      onClick={() => {
        if (window.location.hash === hash) document.getElementById("jev-settings")?.focus();
      }}
    >
      Set up Jev
    </a>
  );
}

function EvidenceLink({ link, go }: { link: InvestigationLink; go: (route: Route) => void }) {
  const className = "wrap-anywhere text-left font-medium text-accent hover:underline";
  if (link.kind === "integration") {
    return window.location.pathname.startsWith("/api/hassio_ingress/") ? (
      <a href="/config/integrations" target="_blank" rel="noreferrer" className={className}>
        {link.label}
      </a>
    ) : (
      <span className="wrap-anywhere font-medium">{link.label}</span>
    );
  }
  const route: Route =
    link.kind === "area"
      ? { page: "guide", areaId: link.id }
      : link.kind === "health"
        ? { page: "health", check: link.check }
        : { page: "organize", type: link.type, id: link.id };
  return (
    <button type="button" className={className} onClick={() => go(route)}>
      {link.label}
    </button>
  );
}

const labelCount = (n: number, label: string) => `${n} ${label}${n === 1 ? "" : "s"}`;
const localTime = (iso: string) => <time dateTime={iso}>{new Date(iso).toLocaleString()}</time>;

function investigationStatus({ mode, status, source }: Extract<HomeInvestigationResponse, { ok: true }>) {
  if (status === "prepared" && source === "jev") return "Ranked by Jev from verified local evidence.";
  if (mode === "jev" && status === "unavailable" && source === "local") return "Using local evidence. Jev did not complete the ranking.";
  return (mode === "jev" ? JEV_STATUS[status] : undefined) ?? STATUS[status];
}

function TraceVerification({ verification, go }: { verification: InvestigationVerification; go: (route: Route) => void }) {
  return (
    <section aria-label="Retained execution check" className="grid gap-1 rounded border border-line p-2 wrap-anywhere">
      <h5 className="font-medium">Retained execution check</h5>
      {"automation" in verification && (
        <p className="text-muted">
          Linked automation <EvidenceLink link={verification.automation} go={go} />
        </p>
      )}
      {verification.kind === "retained" ? (
        <>
          <p>Latest retained trace started {localTime(verification.startedAt)}</p>
          <p>{OBSERVATION[verification.observation]}</p>
        </>
      ) : (
        <p className="text-muted">
          {verification.kind === "disabled" && "The linked automation was off or disabled at this read."}
          {verification.kind === "no-runs" && "Home Assistant returned no retained traces for this rule."}
          {verification.kind === "unavailable" && "Taxis could not verify the latest retained trace for this rule."}
          {verification.kind === "ambiguous" && "The plan does not establish a unique link to a saved automation step."}
          {verification.kind === "none" && "This plan has no directly linked active automation to check."}
        </p>
      )}
    </section>
  );
}

export function useHomeInvestigation(healthReadAt?: string) {
  const [result, setResult] = useState<HomeInvestigationResponse | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const current = await api.homeInvestigation();
      if (!active) return;
      setResult(current);
      if (!current.ok || (current.available && current.mode !== "paused")) timer = setTimeout(() => void load(), 30_000);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [healthReadAt]);
  return result;
}

export function HomeInvestigationCard({ go, healthReadAt }: { go: (route: Route) => void; healthReadAt?: string }) {
  const result = useHomeInvestigation(healthReadAt);
  if (!result?.ok || !result.available) return null;
  const { plan } = result;
  const impact = plan
    ? [
        plan.counts.inputs ? labelCount(plan.counts.inputs, "input") : "",
        plan.counts.groups ? labelCount(plan.counts.groups, "group") : "",
        plan.counts.automations ? labelCount(plan.counts.automations, "automation") : "",
        plan.counts.rooms ? labelCount(plan.counts.rooms, "room") : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  return (
    <section aria-labelledby="home-investigation-heading" className="grid min-w-0 gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="home-investigation-heading" className="font-semibold">
          Home investigation
        </h3>
        <button type="button" className="font-medium text-accent hover:underline" onClick={() => go(AI_SETTINGS)}>
          Manage investigation
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {result.mode !== "paused" && <p className="font-medium">{MODE[result.mode]}</p>}
        <p role="status" className="text-muted">
          {investigationStatus(result)}
        </p>
        {result.mode === "jev" && result.status === "setup" && <JevSetupLink />}
      </div>
      {plan && (
        <>
          <h4 className="wrap-anywhere text-sm font-semibold">{plan.title}</h4>
          <p>{plan.evidence}</p>
          {impact && (
            <p>
              <strong className="font-medium">Connected evidence</strong> · {impact}
            </p>
          )}
          <ol className="list-decimal space-y-1.5 pl-5">
            {plan.steps.map(({ action, target }, index) => (
              <li key={index}>
                <EvidenceLink link={target} go={go} /> · {STEP[action]}
              </li>
            ))}
          </ol>
          {result.verification && <TraceVerification verification={result.verification} go={go} />}
          {plan.evidenceLinks.length > 0 && (
            <details>
              <summary className="cursor-pointer text-accent">Show connected evidence</summary>
              <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
                {plan.evidenceLinks.map((link, index) => (
                  <li key={index}>
                    <EvidenceLink link={link} go={go} />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted">
        {result.attemptedAt && <span>Last check {localTime(result.attemptedAt)}</span>}
        {result.readAt && <span>Evidence read {localTime(result.readAt)}</span>}
        {result.aiAt && result.source === "jev" && (
          <span>
            {result.cached ? "Reused Jev ranking from " : "New Jev ranking "}
            {localTime(result.aiAt)}
          </span>
        )}
        {result.aiAt && result.source === "strong" && (
          <span>
            {result.cached ? "Reused AI plan from " : "AI plan prepared "}
            {localTime(result.aiAt)}
          </span>
        )}
        {result.cases > 0 && <span>{labelCount(result.cases, "issue")} across the house</span>}
      </div>
    </section>
  );
}
