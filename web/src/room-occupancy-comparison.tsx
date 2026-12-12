import type {
  OccupancyHistoryIssue,
  OccupancyInterval,
  OccupancyPattern,
  OccupancyPatterns,
  OccupancyTransitionCount,
  RoomOccupancyExclusion,
  RoomOccupancyObservation,
  RoomOccupancyResponse,
  RoomOccupancySignal,
} from "../../shared/room-occupancy.ts";

type SignalName = (key: RoomOccupancySignal) => string;

const ISSUE_TEXT: Record<OccupancyHistoryIssue["reason"], string> = {
  "no-history": "no retained history returned",
  "no-start-state": "no state at the beginning of the window",
  unavailable: "reported unavailable",
  "unknown-state": "reported an unknown state",
  ambiguous: "reported different states at the same time",
  "recorder-gap": "the last recorder state could not be reconciled with the current state",
};

function duration(ms: number, showSeconds = true): string {
  if (ms === 0) return "0 min";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 1) return "Less than 1 sec";
  if (seconds < 60) return seconds + " sec";
  const minutes = Math.floor(seconds / 60);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor(minutes / 60) % 24;
  const parts = [days > 0 && days + " d", hours > 0 && hours + " hr", minutes % 60 > 0 && (minutes % 60) + " min"];
  if (showSeconds && minutes < 60 && seconds % 60) parts.push((seconds % 60) + " sec");
  return parts.filter(Boolean).join(" ");
}

function LocalTime({ value, withOffset = false }: { value: string; withOffset?: boolean }) {
  const date = new Date(value);
  const options: Intl.DateTimeFormatOptions = withOffset
    ? {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
        fractionalSecondDigits: date.getMilliseconds() ? 3 : undefined,
        timeZoneName: "shortOffset",
      }
    : { dateStyle: "medium", timeStyle: "medium" };
  return <time dateTime={value}>{date.toLocaleString(undefined, options)}</time>;
}

const spanMs = ({ from, until }: RoomOccupancyExclusion) => Date.parse(until) - Date.parse(from);

function ExcludedOutage({ excluded }: { excluded: RoomOccupancyExclusion }) {
  return (
    <div className="grid gap-1 rounded-md border border-line bg-sunken px-2.5 py-2 text-xs">
      <p>
        <strong>Confirmed outage excluded.</strong> <LocalTime value={excluded.from} withOffset /> to <LocalTime value={excluded.until} withOffset /> ·{" "}
        {duration(spanMs(excluded))} removed from the comparison.
      </p>
      <p className="text-muted">
        Durations after the outage resume from each signal’s last recorded state. Changes during the outage and at its boundaries are excluded from transition
        counts.
      </p>
    </div>
  );
}

function HistoryIssues({ issues, name }: { issues: OccupancyHistoryIssue[]; name: SignalName }) {
  if (!issues.length) return null;
  return (
    <ul className="grid gap-0.5 text-muted">
      {issues.map(({ signal, reason }) => (
        <li key={signal + ":" + reason}>
          {name(signal)} · {ISSUE_TEXT[reason]}
        </li>
      ))}
    </ul>
  );
}

function Interval({ interval, from, until, excluded }: { interval: OccupancyInterval; from: string; until: string; excluded?: RoomOccupancyExclusion }) {
  const clipped = interval.from === from || interval.until === until;
  return (
    <span>
      <LocalTime value={interval.from} /> to <LocalTime value={interval.until} />
      {clipped && " · touches the window boundary"}
      {excluded && (interval.from === excluded.until || interval.until === excluded.from) && " · touches the excluded outage"}
    </span>
  );
}

function PatternSummary({ label, pattern, covered, id }: { label: string; pattern: OccupancyPattern; covered: boolean; id: string }) {
  const count = pattern.sustainedCount;
  return (
    <div className="rounded-md border border-line bg-bg px-2.5 py-2">
      <dt className="font-medium">{label}</dt>
      {covered ? (
        <>
          <dd className="tabular-nums">
            <strong data-testid={id}>{duration(pattern.totalMs)}</strong> total · {duration(pattern.longest?.durationMs ?? 0)} longest
          </dd>
          <dd className="text-xs text-muted">
            {count} {count === 1 ? "period" : "periods"} over 5 min{count > 0 && ` · ${duration(pattern.sustainedMs)} combined`}
          </dd>
        </>
      ) : (
        <dd className="text-xs text-muted">No shared interval with known states.</dd>
      )}
    </div>
  );
}

function Timing({ label, count }: { label: string; count: OccupancyTransitionCount }) {
  return (
    <div>
      <dt className="font-medium">{label}</dt>
      <dd>
        {count.matched} matched {count.matched === 1 ? "pair" : "pairs"}
        {count.tied > 0 && ` (${count.tied} at the same timestamp)`} · {count.binary} activity changes · {count.occupancy} helper changes
      </dd>
    </div>
  );
}

function CoverageDetails({
  observation,
  patterns,
  name,
  from,
  until,
  excluded,
}: {
  observation: Extract<RoomOccupancyObservation, { kind: "observed" }>;
  patterns: OccupancyPatterns;
  name: SignalName;
  from: string;
  until: string;
  excluded?: RoomOccupancyExclusion;
}) {
  const { occupiedClearIdleBinary: split, binaryToOccupancy: timing } = patterns;
  const timer = observation.timer ?? (observation.third?.kind === "timer" ? observation.third : null);
  const timerLabel = name(observation.timer ? "timer" : "third");
  const primary = patterns.occupiedClearIdle ?? patterns.occupiedClearBinaryOn;
  const inverse = patterns.occupancyOffBinaryOn;
  return (
    <details className="rounded-md border border-line px-2.5 text-xs">
      <summary className="min-h-9 cursor-pointer py-2 font-medium">Signal overlaps and timing</summary>
      <div className="grid gap-2 pb-2.5">
        <p className="text-muted">
          <LocalTime value={from} /> to <LocalTime value={until} /> · local time
        </p>
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
          <dt>Occupied with motion clear</dt>
          <dd className="tabular-nums" data-testid={observation.timer ? "room-occupancy-motion-clear" : undefined}>
            {duration(observation.motionClearMs)}
          </dd>
          {patterns.occupiedClearBinaryOn && (
            <>
              <dt>{name("third")} on during occupied motion-clear time</dt>
              <dd className="tabular-nums">{duration(patterns.occupiedClearBinaryOn.totalMs)}</dd>
            </>
          )}
          {timer && (
            <>
              <dt>{timerLabel} active during occupied motion-clear time</dt>
              <dd className="tabular-nums" data-testid="room-occupancy-timer-active">
                {duration(timer.activeMs)}
              </dd>
              <dt>{timerLabel} paused during occupied motion-clear time</dt>
              <dd className="tabular-nums">{duration(timer.pausedMs)}</dd>
              <dt>{timerLabel} state unknown during occupied motion-clear time</dt>
              <dd className="tabular-nums">{duration(timer.unknownMs)}</dd>
            </>
          )}
        </dl>
        {split && (
          <div className="grid gap-1">
            <p className="font-medium">{name("third")} while occupied, motion clear and timer idle</p>
            <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5">
              <dt>On</dt>
              <dd className="tabular-nums" data-testid="room-occupancy-idle-activity-on">
                {duration(split.on.totalMs)}
              </dd>
              <dt>Off</dt>
              <dd className="tabular-nums" data-testid="room-occupancy-idle-activity-off">
                {duration(split.off.totalMs)}
              </dd>
              <dt>Unknown</dt>
              <dd className="tabular-nums" data-testid="room-occupancy-idle-activity-unknown">
                {duration(split.unknown.totalMs)}
              </dd>
            </dl>
          </div>
        )}
        {primary?.longest && (
          <p>
            <strong>{patterns.occupiedClearIdle ? "Longest clear-and-idle overlap." : "Longest motion-clear overlap with activity on."}</strong>{" "}
            <Interval interval={primary.longest} from={from} until={until} excluded={excluded} />
          </p>
        )}
        {inverse?.longest && (
          <p>
            <strong>Longest overlap with the helper off.</strong> <Interval interval={inverse.longest} from={from} until={until} excluded={excluded} />
          </p>
        )}
        {timing && (
          <div className="grid gap-1">
            <p className="font-medium">Same-direction changes within 2 seconds</p>
            {timing.jointKnownMs > 0 ? (
              <>
                <p className="text-muted">Activity and occupancy were both known for {duration(timing.jointKnownMs)}.</p>
                {(timing.on.binary || timing.off.binary || timing.on.occupancy || timing.off.occupancy) > 0 ? (
                  <dl className="grid gap-1 sm:grid-cols-2" data-testid="room-occupancy-transition-counts">
                    <Timing label="Turned on" count={timing.on} />
                    <Timing label="Turned off" count={timing.off} />
                  </dl>
                ) : (
                  <p>No recorded on/off changes in their shared coverage.</p>
                )}
              </>
            ) : (
              <p>No shared known activity and occupancy states for a timing comparison.</p>
            )}
          </div>
        )}
        <HistoryIssues issues={observation.issues} name={name} />
        <p className="text-muted">Recorder gaps can split an overlap. Durations stop at the window boundary.</p>
        <p className="text-muted">
          For a workstation signal, check that it follows local keyboard or mouse use. An unlocked session or timestamp can stay active by itself.
        </p>
      </div>
    </details>
  );
}

function FourWayComparison({
  observation,
  patterns,
  name,
  from,
  until,
  excluded,
}: {
  observation: Extract<RoomOccupancyObservation, { kind: "observed" }>;
  patterns: OccupancyPatterns;
  name: SignalName;
  from: string;
  until: string;
  excluded?: RoomOccupancyExclusion;
}) {
  const { occupiedClearIdle: idle, occupiedClearIdleBinary: split, occupancyOffBinaryOn: inverse, binaryToOccupancy: timing } = patterns;
  const allKnown = patterns.allKnownMs ?? 0;
  const windowMs = spanMs({ from, until }) - (excluded ? spanMs(excluded) : 0);
  const check =
    (split?.off.totalMs ?? 0) > 0
      ? "Inspect the room rule at the longest clear-and-idle overlap. Check its hold inputs, timeout and what clears the helper."
      : (patterns.occupiedClearBinaryOn?.totalMs ?? 0) > 0
        ? "Check whether the activity signal is allowed to hold occupancy. Test that it clears when the room is left."
        : (observation.timer?.activeMs ?? 0) > 0
          ? "Compare the timer's active spells with the rule’s hold timeout. Check what happens when the timer finishes."
          : allKnown < windowMs
            ? "Check signal availability and Recorder retention before interpreting missing time."
            : null;
  return (
    <section aria-label="Occupancy observations" className="grid gap-2 rounded-lg border border-line bg-surface px-2.5 py-2.5 text-xs">
      {excluded && <ExcludedOutage excluded={excluded} />}
      {!!observation.currentIssues?.length && (
        <p className="text-warn">Current state unavailable for {observation.currentIssues.map(name).join(", ")}. This result uses recorded states.</p>
      )}
      <dl className="grid gap-2 sm:grid-cols-2">
        {idle && (
          <PatternSummary
            label="Occupied with motion clear and timer idle"
            pattern={idle}
            covered={Boolean(patterns.timerKnownMs)}
            id="room-occupancy-clear-idle-total"
          />
        )}
        {inverse && (
          <PatternSummary
            label={`Occupancy helper off while ${name("third")} was on`}
            pattern={inverse}
            covered={Boolean(timing?.jointKnownMs)}
            id="room-occupancy-off-third-on"
          />
        )}
      </dl>
      {split && idle && idle.totalMs > 0 && (
        <p>
          <strong>Activity during clear and idle.</strong> {duration(split.on.totalMs)} on · {duration(split.off.totalMs)} off ·{" "}
          {duration(split.unknown.totalMs)} unknown.
        </p>
      )}
      {!!observation.timer?.activeMs && <p>The hold timer was active for {duration(observation.timer.activeMs)} while occupied with motion clear.</p>}
      {check && (
        <p>
          <strong>First check.</strong> {check}
        </p>
      )}
      {inverse && inverse.totalMs > 0 && <p>Check whether this activity signal should start occupancy, only hold it, or be ignored.</p>}
      <p className={allKnown < windowMs ? "text-warn" : "text-muted"} data-testid="room-occupancy-joint-coverage">
        All four states known for {duration(allKnown)} of {duration(windowMs)}
        {excluded && " included"}.
      </p>
      <p className="text-muted">These overlaps describe Home Assistant states. They cannot establish someone was there or what changed the helper.</p>
      <CoverageDetails observation={observation} patterns={patterns} name={name} from={from} until={until} excluded={excluded} />
    </section>
  );
}

const legacyDuration = (ms: number) => duration(ms, false);

export function OccupancyComparison({ response, name }: { response: RoomOccupancyResponse; name: SignalName }) {
  if (!response.ok) return <p>{response.error}</p>;
  const { from, until, excluded, observation } = response;
  if (observation.kind === "current-issues")
    return <p>Home Assistant did not provide a usable current state for {observation.signals.map(name).join(", ")}. Choose reporting signals or try again.</p>;
  if (observation.kind === "history-unavailable") return <p>Home Assistant did not provide usable recorder history for this check.</p>;
  if (observation.kind === "history-limited") return <p>Recorder history exceeded this check’s limits. Try a shorter window.</p>;
  if (observation.kind === "no-history") return <p>Recorder returned no retained history for the selected signals in this window.</p>;
  if (observation.kind !== "observed") return null;
  if (observation.timer && observation.patterns)
    return <FourWayComparison observation={observation} patterns={observation.patterns} name={name} from={from} until={until} excluded={excluded} />;
  const { pairKnownMs, occupiedMs, motionOnMs, motionClearMs, longestClear, third, issues } = observation;
  const windowMs = spanMs({ from, until }) - (excluded ? spanMs(excluded) : 0);
  const uncoveredMs = Math.max(0, windowMs - pairKnownMs);
  const occupiedUnknownMotionMs = Math.max(0, occupiedMs - motionOnMs - motionClearMs);
  return (
    <div className="grid gap-2">
      {excluded && <ExcludedOutage excluded={excluded} />}
      <p className="text-muted">
        <LocalTime value={from} /> to <LocalTime value={until} /> · local time
      </p>
      {pairKnownMs > 0 ? (
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
          <dt>Occupied helper on</dt>
          <dd className="font-medium tabular-nums">{legacyDuration(occupiedMs)}</dd>
          <dt>Occupied with motion on</dt>
          <dd className="font-medium tabular-nums">{legacyDuration(motionOnMs)}</dd>
          <dt>Occupied with motion clear</dt>
          <dd className="font-medium tabular-nums" data-testid="room-occupancy-motion-clear">
            {legacyDuration(motionClearMs)}
          </dd>
          {occupiedUnknownMotionMs > 0 && (
            <>
              <dt>Occupied with motion unknown</dt>
              <dd className="tabular-nums">{legacyDuration(occupiedUnknownMotionMs)}</dd>
            </>
          )}
          {third && motionClearMs > 0 && (
            <>
              {third.kind === "timer" ? (
                <>
                  <dt className="wrap-anywhere">{name("third")} active while occupied and motion clear</dt>
                  <dd className="tabular-nums">{legacyDuration(third.activeMs)}</dd>
                  <dt className="wrap-anywhere">{name("third")} idle while occupied and motion clear</dt>
                  <dd className="tabular-nums">{legacyDuration(third.idleMs)}</dd>
                  <dt className="wrap-anywhere">{name("third")} paused while occupied and motion clear</dt>
                  <dd className="tabular-nums">{legacyDuration(third.pausedMs)}</dd>
                </>
              ) : (
                <>
                  <dt className="wrap-anywhere">{name("third")} on while occupied and motion clear</dt>
                  <dd className="tabular-nums">{legacyDuration(third.onMs)}</dd>
                  <dt className="wrap-anywhere">{name("third")} off while occupied and motion clear</dt>
                  <dd className="tabular-nums">{legacyDuration(third.offMs)}</dd>
                </>
              )}
              {third.unknownMs > 0 && (
                <>
                  <dt>Third state unknown during motion clear</dt>
                  <dd className="tabular-nums">{legacyDuration(third.unknownMs)}</dd>
                </>
              )}
            </>
          )}
        </dl>
      ) : (
        <p>Recorder did not establish any shared interval with known occupancy and motion states.</p>
      )}
      {third?.kind === "binary" &&
        (third.jointKnownMs > 0 ? (
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
            <dt className="wrap-anywhere">Occupancy helper off while {name("third")} was on</dt>
            <dd className="font-medium tabular-nums" data-testid="room-occupancy-off-third-on">
              {legacyDuration(third.occupancyOffWhileOnMs)}
            </dd>
          </dl>
        ) : (
          <p>Recorder did not establish any shared interval with known states for the occupancy helper and {name("third")}.</p>
        ))}
      {longestClear && (
        <p>
          <strong>Longest occupied interval with motion clear</strong> · {legacyDuration(longestClear.durationMs)} from <LocalTime value={longestClear.from} />{" "}
          to <LocalTime value={longestClear.until} />
          {excluded && (longestClear.from === excluded.until || longestClear.until === excluded.from) && " · touches the excluded outage"}.
        </p>
      )}
      {uncoveredMs > 0 && (
        <p className="text-muted">
          {legacyDuration(uncoveredMs)} of the {excluded ? "included time" : "window"} lacked a known occupancy or motion state.
        </p>
      )}
      {third?.kind === "binary" && third.jointKnownMs > 0 && third.jointKnownMs < windowMs && (
        <p className="text-muted">
          {legacyDuration(windowMs - third.jointKnownMs)} of the {excluded ? "included time" : "window"} lacked a known occupancy or third signal state.
        </p>
      )}
      {!!observation.currentIssues?.length && (
        <p className="text-warn">Current state unavailable for {observation.currentIssues.map(name).join(", ")}. This result uses recorded states.</p>
      )}
      <HistoryIssues issues={issues} name={name} />
      {third?.kind === "binary" && third.occupancyOffWhileOnMs > 0 && (
        <p className="text-muted">Check whether the occupancy rule can clear its helper while {name("third")} still reports on.</p>
      )}
      {longestClear ? (
        <p className="text-muted">
          Review the occupancy rule’s hold inputs and timeout for the interval above. These figures describe overlapping Home Assistant states.
        </p>
      ) : issues.length > 0 ? (
        <p className="text-muted">Check Recorder retention and signal availability, then try the comparison again.</p>
      ) : third?.kind !== "binary" || third.occupancyOffWhileOnMs === 0 ? (
        <p className="text-muted">If the room stayed occupied at another time, try a wider history window.</p>
      ) : null}
      {observation.patterns && (
        <CoverageDetails observation={observation} patterns={observation.patterns} name={name} from={from} until={until} excluded={excluded} />
      )}
    </div>
  );
}
