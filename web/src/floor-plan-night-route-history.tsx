import { useEffect, useRef, useState } from "react";

import {
  NIGHT_ROUTE_HISTORY_CHOICES,
  NIGHT_ROUTE_STRIP_FOLLOW_SECONDS,
  type NightRouteHistoryHours,
  type NightRouteHistoryResponse,
  type NightRouteHistorySignal,
} from "../../shared/night-route-history.ts";
import { NIGHT_ROUTE_REPORT_SECONDS, NIGHT_ROUTE_SUN, nightRouteFields, type NightRouteReviewRequest } from "../../shared/night-route-review.ts";
import { api } from "./api.ts";
import type { NightRoutePolicy } from "./floor-plan-night-route-yaml.ts";
import { Button, inputClass } from "./ui.tsx";

type Props = {
  links: NightRouteReviewRequest;
  policy: NightRoutePolicy;
  contactInverted: boolean;
  expiresAt: number;
  blockedReason: string | null;
};
type Result = Extract<NightRouteHistoryResponse, { ok: true }>;
type Observation = Extract<Result["observation"], { kind: "observed" }>;

const signalLabel = (signal: NightRouteHistorySignal) => (signal === "sun" ? NIGHT_ROUTE_SUN : nightRouteFields[signal].label);
const entryLabels: Record<keyof Observation["entry"], string> = {
  recent: "Motion within the entry window",
  alreadyOpen: "Motion with the door already open",
  closed: "Door recorded closed",
  consumed: "Earlier motion used the entry window",
  uncertain: "Door timing unclear",
};
const stripLabels: Record<keyof Observation["stripAfter"], string> = {
  turnedOn: `Strip turned on within ${NIGHT_ROUTE_STRIP_FOLLOW_SECONDS} seconds`,
  remainedOff: `Strip recorded off for ${NIGHT_ROUTE_STRIP_FOLLOW_SECONDS} seconds`,
  alreadyOn: "Strip already on",
  uncertain: "Strip behavior unclear",
};
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const exampleStamp = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const cases = (count: number, singular: string, plural = `${singular}s`) => `${count} ${count === 1 ? singular : plural}`;

export function NightRouteHistory({ links, policy, contactInverted, expiresAt, blockedReason }: Props) {
  const [hours, setHours] = useState<NightRouteHistoryHours>(24);
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);

  const reason = blockedReason ?? (expired || Date.now() >= expiresAt ? "Refresh the inventory and check the drawing before reading again." : null);

  return (
    <section aria-label="Recorded route entries" className="grid gap-2 rounded-md border border-line p-2.5 text-xs">
      <p className="text-muted">Compare both door policies using Home Assistant Recorder. The shadow test uses simulated cases.</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 font-medium">
          Recorder window
          <select className={inputClass} value={hours} onChange={(event) => setHours(event.target.value === "168" ? 168 : 24)}>
            <option value="24">Last 24 hours</option>
            <option value="168">Past week</option>
          </select>
        </label>
        <HistoryQuery key={JSON.stringify([hours, policy])} {...{ hours, links, policy, contactInverted, expiresAt }} blockedReason={reason} />
      </div>
    </section>
  );
}

function HistoryQuery({ hours, links, policy, contactInverted, expiresAt, blockedReason }: Props & { hours: NightRouteHistoryHours }) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<NightRouteHistoryResponse | null>(null);
  const blocked = blockedReason !== null;

  useEffect(() => () => request.current?.abort(), [blocked]);

  const compare = async () => {
    if (busy || blocked || Date.now() >= expiresAt) return;
    const windowSeconds = NIGHT_ROUTE_HISTORY_CHOICES.find((choice) => choice === policy.windowSeconds);
    const luxThreshold = NIGHT_ROUTE_HISTORY_CHOICES.find((choice) => choice === policy.luxThreshold);
    if (!windowSeconds || !luxThreshold) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setResult(null);
    const response = await api.nightRouteHistory({ ...links, hours, windowSeconds, luxThreshold, contactInverted }, controller.signal);
    if (controller.signal.aborted || Date.now() >= expiresAt) return;
    setResult(response);
    setBusy(false);
  };

  return (
    <>
      <Button disabled={busy || blocked} onClick={() => void compare()}>
        {busy && !blocked ? "Reading Recorder…" : "Compare recorded entries"}
      </Button>
      <div className="grid w-full min-w-0 gap-2" aria-live="polite">
        {blockedReason ? (
          <p className="text-muted">{blockedReason}</p>
        ) : result?.ok ? (
          <RecordedResult result={result} policy={policy} />
        ) : result ? (
          <p>{result.error}</p>
        ) : null}
      </div>
    </>
  );
}

function RecordedResult({ result: { from, until, observation }, policy }: { result: Result; policy: NightRoutePolicy }) {
  const times = (
    <p className="text-muted">
      <time dateTime={from}>{stamp.format(new Date(from))}</time> to <time dateTime={until}>{stamp.format(new Date(until))}</time>
    </p>
  );
  if (observation.kind !== "observed") {
    const note = {
      "history-unavailable": "Recorder could not return these signals. Check that Recorder is running and try again.",
      "history-limited": "Recorder returned too much history for this check. Try the last 24 hours.",
      "no-history": "Recorder returned no usable route history. Check whether it records the selected links and sun.sun.",
    }[observation.kind];
    return (
      <>
        <p>{note}</p>
        {times}
      </>
    );
  }
  const { entry, checks, horizon, coverage, policies, stripAfter, motionEntries, uncertainMotionChanges, missingSignals, currentIssues, examples } =
    observation;
  const { recentOnly, allowAlreadyOpen } = policies;
  const additional = allowAlreadyOpen.passesRecordedChecks - recentOnly.passesRecordedChecks;
  const heading =
    additional > 0
      ? `${cases(additional, "additional motion start")} matched with the door already open`
      : "Allowing an already-open door added no recorded matches";
  const gaps = [...new Set([...coverage.incompleteSignals, ...missingSignals])];
  const knownShare = coverage.allSignalsKnownMs / coverage.windowMs;
  const known = knownShare > 0.99 && knownShare < 1 ? "over 99%" : knownShare > 0 && knownShare < 0.01 ? "under 1%" : percent.format(knownShare);
  const next = missingSignals.length
    ? "Check that Recorder includes the missing signals, then try a shorter window."
    : checks.contactReportUnknown
      ? "During a supervised check with the door held open, watch when the contact last reported."
      : checks.luxUnknown
        ? "At the next test, watch for an lx update just before motion so you can verify the brightness condition."
        : stripAfter.turnedOn || stripAfter.alreadyOn
          ? "Compare a recorded strip event with the trace of the existing controller."
          : additional > 0
            ? "Try a supervised check with the door held open and confirm the contact reports recently."
            : "Review existing controllers and observe a test with the room dark, the strip off and pause off.";

  return (
    <>
      <h3 className="font-semibold">{motionEntries ? heading : "No known motion starts in this window"}</h3>
      <p className="text-muted">
        {cases(motionEntries, "recorded motion start")} · {cases(uncertainMotionChanges, "uncertain change")} · {policy.windowSeconds} s entry window · below{" "}
        {policy.luxThreshold} lx
      </p>
      <dl className="grid gap-2 sm:grid-cols-2">
        {(
          [
            ["Recent opening only", recentOnly, !policy.allowAlreadyOpen],
            ["Allow an already-open door", allowAlreadyOpen, policy.allowAlreadyOpen],
          ] as const
        ).map(([label, counts, selected]) => (
          <div key={label} className="grid gap-1 rounded-md bg-sunken p-2">
            <dt className="font-medium">
              {label}
              {selected && " (selected)"}
            </dt>
            <dd>{cases(counts.passesRecordedChecks, "motion start")} met recorded checks</dd>
            <dd className="text-muted">
              {counts.blocked} blocked by a recorded condition · {counts.uncertain} uncertain
            </dd>
          </div>
        ))}
      </dl>
      <p>
        <strong>Strip within {NIGHT_ROUTE_STRIP_FOLLOW_SECONDS} seconds</strong> {stripAfter.turnedOn} turned on · {stripAfter.remainedOff} recorded off ·{" "}
        {stripAfter.alreadyOn} already on · {stripAfter.uncertain} unclear
      </p>
      <p className="text-muted">
        All seven states known for {known} of the window{gaps.length > 0 && ` · ${cases(gaps.length, "signal")} with gaps`}.
        {currentIssues.length > 0 && ` Current checks flagged ${cases(currentIssues.length, "signal")}.`}
      </p>
      <p className="text-muted">
        Recorder timestamps show stored updates. Verify when the contact and lux sensor last reported, and use controller traces to explain strip changes.
      </p>
      <p>
        <strong>Next check</strong> {next}
      </p>
      <details className="rounded-md border border-line p-2">
        <summary className="cursor-pointer font-medium">Signal coverage and examples</summary>
        <div className="mt-2 grid gap-2">
          {times}
          {gaps.length > 0 && <p>Gaps in {gaps.map(signalLabel).join(", ")}.</p>}
          {currentIssues.length > 0 && <p>Current checks flagged {currentIssues.map(signalLabel).join(", ")}.</p>}
          <p>
            Door at motion · {entry.recent} recent · {entry.alreadyOpen} already open · {entry.closed} closed · {entry.consumed} entry window used ·{" "}
            {entry.uncertain} unclear
          </p>
          {checks.contactReportUnknown > 0 && (
            <p>
              {cases(checks.contactReportUnknown, "motion start")} with the door already open lacked a recorded contact update in the{" "}
              {NIGHT_ROUTE_REPORT_SECONDS / 60} minutes before motion.
            </p>
          )}
          <p>
            At motion · {horizon.night} sun below horizon · {horizon.day} sun above horizon · {horizon.unknown} horizon unclear · {checks.pauseOn} pause on ·{" "}
            {checks.mainOn} main on
          </p>
          <p>
            Recorded brightness before motion · {checks.luxBelow} below threshold · {checks.luxAtOrAbove} at or above · {checks.luxUnknown} missing or too old
          </p>
          <p className="text-muted">
            Confirm direction of travel separately. The already-open and brightness checks use a recorded update within {NIGHT_ROUTE_REPORT_SECONDS / 60}{" "}
            minutes before motion.
          </p>
          {examples.length > 0 && (
            <ul className="grid gap-1">
              {examples.map(({ at, entry, stripAfter }) => (
                <li key={at}>
                  <time dateTime={at} className="font-medium">
                    {exampleStamp.format(new Date(at))}
                  </time>{" "}
                  · {entryLabels[entry]} · {stripLabels[stripAfter]}
                </li>
              ))}
            </ul>
          )}
        </div>
      </details>
    </>
  );
}
