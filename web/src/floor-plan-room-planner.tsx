import { ArrowRight, Sparkles } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { PLAN_FRESH_MS } from "../../shared/floor-plan.ts";
import { assessHouse } from "../../shared/guide.ts";
import type { RoomLightControllersResponse } from "../../shared/health/lights.ts";
import type { PlanAdviceCheck, PlanAdviceOutcome, PlanAdviceRequest, PlanAdviceResult } from "../../shared/plan-advice.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import type { PlanReading, RoomOpportunity } from "./floor-plan-opportunities.ts";
import { buildFloorPlanRoomPlanning, projectFloorPlanAdvice, type FloorPlanRecommendation } from "./floor-plan-room-planning.ts";
import { rememberRoomAutomationSelection } from "./guide-room-selection.ts";
import { useRoomRead, useRoomReads } from "./room-reads.ts";
import { JEV_SETTINGS, toHash, type Route } from "./route.ts";
import { useSettings, useTaxisData } from "./state.tsx";
import { Badge, Button, Field, inputClass, type Tone } from "./ui.tsx";

const outcomes: Record<PlanAdviceOutcome, string> = {
  occupancy: "Room occupancy",
  motion_lights: "Automatic lighting",
  left_open: "Door and window reminders",
};
const states: Record<"prepare" | "verify" | "review-existing" | "blocked", { label: string; tone: Tone }> = {
  prepare: { label: "Ready to review", tone: "ok" },
  verify: { label: "Check the evidence", tone: "warn" },
  "review-existing": { label: "Existing setup", tone: "info" },
  blocked: { label: "Needs equipment review", tone: "muted" },
};
const adviceChecks: Record<PlanAdviceCheck, string> = {
  "stationary-coverage": "Test whether the room stays occupied while someone sits still.",
  "verify-opening": "Open and close the physical contact and check that Home Assistant follows both moves.",
  "compare-zones": "Check which fixtures respond together before choosing separate lighting zones.",
  "check-existing-rules": "Compare saved rules and manual controls before preparing another one.",
  "check-reporting": "Watch the candidate inputs report during ordinary room use.",
};
const quantity = (count: number, label: string) => `${count} ${label}${count === 1 ? "" : "s"}`;

type PlannerInputs = {
  h: Hierarchy;
  item: RoomOpportunity;
  reading: PlanReading;
  lightControllers: RoomLightControllersResponse | null;
  changesVersion: string;
  go: (route: Route) => void;
};

export function PlanRoomAutomation({ blocked, ...inputs }: PlannerInputs & { blocked: string | null }) {
  const [opened, setOpened] = useState(false);
  const details = useRef<HTMLDetailsElement>(null);
  const unavailable = inputs.item.areaIssue ?? blocked;

  return (
    <details ref={details} onToggle={(event) => setOpened(event.currentTarget.open)} className="min-w-0 rounded-lg border border-accent/35 bg-accent-soft/35">
      <summary className="min-h-10 cursor-pointer rounded-lg px-3 py-2 text-sm font-semibold text-accent focus-visible:outline-offset-[-2px]">
        Plan room automation
      </summary>
      {opened && (
        <section aria-label="Room automation planner" className="grid min-w-0 gap-3 border-t border-line px-3 py-2.5 text-xs">
          {unavailable ? (
            <p className="text-warn" role="status">
              {unavailable}
            </p>
          ) : (
            <PlanRoomOptions
              {...inputs}
              close={() => {
                if (details.current) details.current.open = false;
              }}
            />
          )}
        </section>
      )}
    </details>
  );
}

function PlanRoomOptions({ h, item, reading, lightControllers, changesVersion, go, close }: PlannerInputs & { close: () => void }) {
  const { inventory, naming, parameters, inventoryLoaded, namingLoaded, parametersLoaded, inventorySaving, parametersSaving } = useSettings();
  const { changes } = useTaxisData();
  const areaId = item.area?.id;
  const { guide, guideFailed, installed, readingRecipes, recipesFailed, recipesUnverified, retryGuide, retryRecipes } = useRoomReads(
    h,
    true,
    JSON.stringify([h.fetchedAt, changesVersion]),
  );
  const settingsReady = inventoryLoaded && namingLoaded && parametersLoaded && !inventorySaving && !parametersSaving;
  const assessment = useMemo(
    () =>
      guide && installed && settingsReady
        ? assessHouse(h, inventory, naming, parameters, guide, installed, changes).find((area) => area.areaId === areaId)
        : null,
    [h, inventory, naming, parameters, guide, installed, changes, areaId, settingsReady],
  );
  const planning = useMemo(
    () => buildFloorPlanRoomPlanning({ h, room: item, reading, assessment, lightControllers, naming: settingsReady ? naming : undefined }),
    [h, item, reading, assessment, lightControllers, naming, settingsReady],
  );
  const [selected, setSelected] = useState<PlanAdviceOutcome | null>(null);
  const choice =
    planning.recommendations.find(({ outcome }) => outcome === selected) ??
    planning.recommendations.find(({ outcome }) => outcome === planning.eligibleOutcomes[0]) ??
    planning.recommendations[0];

  function openEquipment(destination: NonNullable<FloorPlanRecommendation["next"]>) {
    const route = { page: "guide", areaId: destination.areaId } as const;
    go(route);
    if (window.location.hash === toHash(route)) {
      rememberRoomAutomationSelection(destination.areaId, { record: destination.outcome, step: "equipment" });
      close();
    }
  }

  const setupError = guideFailed
    ? "Saved room decisions could not be read."
    : recipesFailed || recipesUnverified
      ? "Saved automation status could not be matched to this room read."
      : null;
  if (setupError)
    return (
      <div className="grid justify-items-start gap-2">
        <p role="alert" className="text-warn">
          {setupError}
        </p>
        <Button onClick={guideFailed ? retryGuide : retryRecipes}>Retry reading room setup</Button>
      </div>
    );
  if (!settingsReady || !guide || readingRecipes) {
    return (
      <p role="status" className="text-muted">
        Reading room equipment and saved automations…
      </p>
    );
  }
  if (!assessment || !choice) {
    return (
      <p role="status" className="text-muted">
        This room has no setup to review yet. Use Open room to check its equipment.
      </p>
    );
  }
  const projection = projectFloorPlanAdvice(planning);
  const destination = choice.next;
  const mappedRule = choice.state === "review-existing" && choice.outcome === "motion_lights" && choice.recipe === "not-found";
  const firstCheck = mappedRule ? "Open a mapped lighting rule below and check when it runs and what it switches." : choice.checks[0];
  const adviceScope = JSON.stringify([h.fetchedAt, changesVersion, assessment.configuration, planning]);

  return (
    <>
      <Field label="Automation outcome" htmlFor="plan-automation-outcome">
        <select
          id="plan-automation-outcome"
          className={`${inputClass} min-h-9`}
          value={choice.outcome}
          onChange={(event) => setSelected(event.target.value as PlanAdviceOutcome)}
        >
          {planning.recommendations.map(({ outcome }) => (
            <option key={outcome} value={outcome}>
              {outcomes[outcome]}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid gap-1.5">
        <div>
          <Badge tone={states[choice.state].tone}>{states[choice.state].label}</Badge>
        </div>
        <p>{choice.reason}</p>
        {firstCheck && (
          <p className="text-muted">
            <strong className="text-fg">First check.</strong> {firstCheck}
          </p>
        )}
      </div>
      {destination && (
        <Button className="min-h-9 justify-self-start" aria-label={`Open Equipment for ${outcomes[choice.outcome]}`} onClick={() => openEquipment(destination)}>
          Open Equipment <ArrowRight className="size-3.5" aria-hidden />
        </Button>
      )}
      <PlannerEvidence planning={planning} checks={mappedRule ? choice.checks : choice.checks.slice(1)} />
      {projection && <OptionalPlanAdvice key={adviceScope} input={projection} go={go} choose={setSelected} />}
    </>
  );
}

function PlannerEvidence({ planning, checks }: { planning: ReturnType<typeof buildFloorPlanRoomPlanning>; checks: readonly string[] }) {
  const { fixtures, activity, contacts, zones, rules } = planning;
  const badFixtureLinks = fixtures.missing + fixtures.mismatched + fixtures.wrongType + fixtures.disabled + fixtures.unavailable + fixtures.unknown;
  return (
    <details className="rounded-md border border-line bg-surface px-2.5">
      <summary className="min-h-9 cursor-pointer py-2 font-medium">Plan and equipment evidence</summary>
      <dl className="grid gap-2 pb-2">
        <div>
          <dt className="font-medium">Fixtures and circuits</dt>
          <dd className="text-muted">
            {fixtures.drawn} drawn · {fixtures.unlinked} unlinked · {quantity(fixtures.channels, "unique linked channel")}.{" "}
            {quantity(fixtures.reporting, "usable mapped light channel")}.
          </dd>
          {fixtures.repeatedChannels > 0 && (
            <dd className="text-muted">
              {fixtures.repeatedChannels} {fixtures.repeatedChannels === 1 ? "channel has" : "channels have"} multiple drawn fixtures.
            </dd>
          )}
          {(fixtures.ambiguousChannels > 0 || badFixtureLinks > 0 || fixtures.switches > 0) && (
            <dd className="text-muted">
              Review {fixtures.ambiguousChannels} ambiguous, {badFixtureLinks} unresolved or unverified, and {fixtures.switches} switch-only channels before
              using them.
            </dd>
          )}
        </div>
        <div>
          <dt className="font-medium">Activity and openings</dt>
          <dd className="text-muted">
            Motion {activity.motion.placed} placed / {activity.motion.areaOnly} area only · Presence {activity.presence.placed} placed /{" "}
            {activity.presence.areaOnly} area only.
          </dd>
          <dd className="text-muted">
            Door contacts {contacts.door.placed} placed / {contacts.door.areaOnly} area only · Window contacts {contacts.window.placed} placed /{" "}
            {contacts.window.areaOnly} area only.
          </dd>
        </div>
        <div>
          <dt className="font-medium">Room boundaries</dt>
          <dd className="text-muted">
            {zones.openPassages} {zones.openPassages === 1 ? "open passage" : "open passages"}. Area-only equipment needs a physical placement check.
          </dd>
        </div>
        <div>
          <dt className="font-medium">Mapped light rules</dt>
          <dd className="text-muted">
            {rules.automatic} automatic · {rules.manual} manual · {rules.disabled} disabled · {rules.other + rules.unverified} other or uncertain.
          </dd>
          {!rules.complete && <dd className="text-muted">The saved-rule check is incomplete.</dd>}
        </div>
      </dl>
      {checks.length > 0 && (
        <ul className="list-disc space-y-1 pb-2 pl-4 text-muted">
          {checks.map((check) => (
            <li key={check}>{check}</li>
          ))}
        </ul>
      )}
    </details>
  );
}

function OptionalPlanAdvice({ input, go, choose }: { input: PlanAdviceRequest; go: (route: Route) => void; choose: (outcome: PlanAdviceOutcome) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-md border border-line bg-surface px-2.5" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="min-h-9 cursor-pointer py-2 font-medium">Optional Jev review</summary>
      {open && <PlanAdviceRequestPanel input={input} go={go} choose={choose} />}
    </details>
  );
}

function PlanAdviceRequestPanel({ input, go, choose }: { input: PlanAdviceRequest; go: (route: Route) => void; choose: (outcome: PlanAdviceOutcome) => void }) {
  const settings = useRoomRead("jev", api.jev);
  const [response, setResponse] = useState<PlanAdviceResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [expired, setExpired] = useState(false);
  const inFlight = useRef(false);
  const checkedAt = response?.ok ? Date.parse(response.checkedAt) : NaN;
  const valid = Number.isFinite(checkedAt) && Date.now() < checkedAt + PLAN_FRESH_MS && !expired;
  const advised = response?.ok && response.outcome !== "defer" ? response.outcome : null;
  useEffect(() => {
    if (!Number.isFinite(checkedAt)) return;
    const timeout = setTimeout(() => setExpired(true), Math.max(0, checkedAt + PLAN_FRESH_MS - Date.now()));
    return () => clearTimeout(timeout);
  }, [checkedAt]);

  const ask = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setResponse(null);
    setExpired(false);
    const result = await api.planAdvice(input);
    setResponse(result);
    setBusy(false);
    inFlight.current = false;
  };

  return (
    <div className="grid min-w-0 gap-2 pb-2.5">
      <p className="text-muted">
        Jev compares eligible outcomes using counts and categories about equipment, openings and rule coverage. Plan geometry, room names and entity IDs stay in
        Taxis.
      </p>
      {!settings ? (
        <p role="status" className="text-muted">
          Checking Jev setup…
        </p>
      ) : !settings.ok ? (
        <p role="status" className="text-muted">
          Jev setup could not be read. You can continue with the local plan.
        </p>
      ) : !settings.jev.enabled || !settings.jev.keySet ? (
        <div className="grid justify-items-start gap-1">
          <p>Enable Jev and add a key to ask for a comparison. The local plan is available.</p>
          <Button tone="ghost" onClick={() => go(JEV_SETTINGS)}>
            Open Jev settings
          </Button>
        </div>
      ) : (
        <Button className="min-h-9 justify-self-start" disabled={busy} onClick={() => void ask()}>
          <Sparkles className="size-3.5" aria-hidden /> {busy ? "Asking Jev…" : "Ask Jev to compare"}
        </Button>
      )}
      {response?.ok === false && (
        <p role="status" className="text-muted">
          {response.error} You can continue with the local plan.
        </p>
      )}
      {response?.ok &&
        (valid && (!advised || input.outcomes.includes(advised)) ? (
          <div className="grid justify-items-start gap-1.5 rounded-md border border-line bg-bg p-2.5">
            <div className="grid gap-1.5" role="status">
              <p className="text-muted">
                {response.cached ? "Cached review" : "New review"} · Checked{" "}
                <time dateTime={response.checkedAt}>{new Date(checkedAt).toLocaleTimeString()}</time>
              </p>
              <p className="font-medium">{advised ? outcomes[advised] : "Verify the room before choosing an outcome"}</p>
              <p>{adviceChecks[response.check]}</p>
            </div>
            {advised && (
              <Button tone="ghost" onClick={() => choose(advised)}>
                Review this outcome
              </Button>
            )}
          </div>
        ) : (
          <p role="status" className="text-muted">
            The Jev review is out of date. Ask again for the current plan.
          </p>
        ))}
    </div>
  );
}
