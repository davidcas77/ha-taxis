import { useMemo, useState } from "react";

import { organizeEntityType } from "../../shared/organize.ts";
import {
  ROOM_OCCUPANCY_HOURS,
  isOccupancyRecordedState,
  roomOccupancyRelation,
  type OccupancyHistoryIssue,
  type RoomOccupancyHours,
  type RoomOccupancyResponse,
  type RoomOccupancySignal,
  type SignalRelation,
} from "../../shared/room-occupancy.ts";
import type { AreaNode, EntityItem, Hierarchy } from "../../shared/types.ts";
import { call } from "./api.ts";
import type { Route } from "./route.ts";
import { Button, inputClass } from "./ui.tsx";

const LABELS: Record<RoomOccupancySignal, string> = {
  occupancy: "Occupancy helper",
  motion: "Motion sensor or group",
  third: "Third signal or hold timer (optional)",
};
const SIGNALS: readonly RoomOccupancySignal[] = ["occupancy", "motion", "third"];
const OPTIONS: Record<SignalRelation, string> = {
  assigned: "Assigned to this room",
  "room-members": "Groups with all reported inputs in this room",
  unassigned: "Unassigned signals · confirm the source",
};
const ISSUE_TEXT: Record<OccupancyHistoryIssue["reason"], string> = {
  "no-history": "no retained history returned",
  "no-start-state": "no state at the beginning of the window",
  unavailable: "reported unavailable",
  "unknown-state": "reported an unknown state",
  ambiguous: "reported different states at the same time",
  "recorder-gap": "the last recorder state could not be reconciled with the current state",
};

function duration(ms: number): string {
  if (ms === 0) return "0 min";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 1) return "Less than 1 sec";
  if (seconds < 60) return seconds + " sec";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + " min";
  return Math.floor(minutes / 60) + " hr" + (minutes % 60 ? " " + (minutes % 60) + " min" : "");
}

function LocalTime({ value }: { value: string }) {
  return <time dateTime={value}>{new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}</time>;
}

function Comparison({ response, name }: { response: RoomOccupancyResponse; name: (key: RoomOccupancySignal) => string }) {
  if (!response.ok) return <p>{response.error}</p>;
  const { from, until, observation } = response;
  if (observation.kind === "current-issues")
    return <p>Home Assistant did not provide a usable current state for {observation.signals.map(name).join(", ")}. Choose reporting signals or try again.</p>;
  if (observation.kind === "history-unavailable") return <p>Home Assistant did not provide usable recorder history for this check.</p>;
  if (observation.kind === "history-limited") return <p>Recorder history exceeded this check’s limits. Try a shorter window.</p>;
  if (observation.kind === "no-history") return <p>Recorder returned no retained history for the selected signals in this window.</p>;
  if (observation.kind !== "observed") return null;
  const { pairKnownMs, occupiedMs, motionOnMs, motionClearMs, longestClear, third, issues } = observation;
  const windowMs = Date.parse(until) - Date.parse(from);
  const uncoveredMs = Math.max(0, windowMs - pairKnownMs);
  const occupiedUnknownMotionMs = Math.max(0, occupiedMs - motionOnMs - motionClearMs);
  return (
    <div className="grid gap-2">
      <p className="text-muted">
        <LocalTime value={from} /> to <LocalTime value={until} /> · local time
      </p>
      {pairKnownMs > 0 ? (
        <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
          <dt>Occupied helper on</dt>
          <dd className="font-medium tabular-nums">{duration(occupiedMs)}</dd>
          <dt>Occupied with motion on</dt>
          <dd className="font-medium tabular-nums">{duration(motionOnMs)}</dd>
          <dt>Occupied with motion clear</dt>
          <dd className="font-medium tabular-nums" data-testid="room-occupancy-motion-clear">
            {duration(motionClearMs)}
          </dd>
          {occupiedUnknownMotionMs > 0 && (
            <>
              <dt>Occupied with motion unknown</dt>
              <dd className="tabular-nums">{duration(occupiedUnknownMotionMs)}</dd>
            </>
          )}
          {third && motionClearMs > 0 && (
            <>
              {third.kind === "timer" ? (
                <>
                  <dt className="wrap-anywhere">{name("third")} active while occupied and motion clear</dt>
                  <dd className="tabular-nums">{duration(third.activeMs)}</dd>
                  <dt className="wrap-anywhere">{name("third")} idle while occupied and motion clear</dt>
                  <dd className="tabular-nums">{duration(third.idleMs)}</dd>
                  <dt className="wrap-anywhere">{name("third")} paused while occupied and motion clear</dt>
                  <dd className="tabular-nums">{duration(third.pausedMs)}</dd>
                </>
              ) : (
                <>
                  <dt className="wrap-anywhere">{name("third")} on while occupied and motion clear</dt>
                  <dd className="tabular-nums">{duration(third.onMs)}</dd>
                  <dt className="wrap-anywhere">{name("third")} off while occupied and motion clear</dt>
                  <dd className="tabular-nums">{duration(third.offMs)}</dd>
                </>
              )}
              {third.unknownMs > 0 && (
                <>
                  <dt>Third state unknown during motion clear</dt>
                  <dd className="tabular-nums">{duration(third.unknownMs)}</dd>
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
              {duration(third.occupancyOffWhileOnMs)}
            </dd>
          </dl>
        ) : (
          <p>Recorder did not establish any shared interval with known states for the occupancy helper and {name("third")}.</p>
        ))}
      {longestClear && (
        <p>
          <strong>Longest occupied interval with motion clear</strong> · {duration(longestClear.durationMs)} from <LocalTime value={longestClear.from} /> to{" "}
          <LocalTime value={longestClear.until} />.
        </p>
      )}
      {uncoveredMs > 0 && <p className="text-muted">{duration(uncoveredMs)} of the window lacked a known occupancy or motion state.</p>}
      {third?.kind === "binary" && third.jointKnownMs > 0 && third.jointKnownMs < windowMs && (
        <p className="text-muted">{duration(windowMs - third.jointKnownMs)} of the window lacked a known occupancy or third signal state.</p>
      )}
      {issues.length > 0 && (
        <ul className="grid gap-0.5 text-muted">
          {issues.map(({ signal, reason }) => (
            <li key={signal + ":" + reason}>
              {name(signal)} · {ISSUE_TEXT[reason]}
            </li>
          ))}
        </ul>
      )}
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
    </div>
  );
}

export function RoomOccupancyReview({ h, room, go }: { h: Hierarchy; room: AreaNode; go: (route: Route) => void }) {
  const [values, setValues] = useState<Record<RoomOccupancySignal, string>>({ occupancy: "", motion: "", third: "" });
  const [hours, setHours] = useState<RoomOccupancyHours>(8);
  const [reading, setReading] = useState(false);
  const [response, setResponse] = useState<RoomOccupancyResponse | null>(null);
  const sorted = useMemo(() => Object.values(h.entities).sort((a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId)), [h.entities]);
  const candidate = (key: RoomOccupancySignal) => {
    const id = values[key];
    return id && Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
  };
  const names = (key: RoomOccupancySignal) => candidate(key)?.name ?? LABELS[key];
  const options = (key: RoomOccupancySignal) => {
    const groups: Record<SignalRelation, EntityItem[]> = { assigned: [], "room-members": [], unassigned: [] };
    const nameCounts = new Map<string, number>();
    for (const entity of sorted) {
      const relation = roomOccupancyRelation(h, room.id, entity, key);
      if (!relation) continue;
      groups[relation].push(entity);
      nameCounts.set(entity.name, (nameCounts.get(entity.name) ?? 0) + 1);
    }
    return Object.entries(groups).flatMap(([relation, entries]) =>
      entries.length
        ? [
            <optgroup key={relation} label={OPTIONS[relation as SignalRelation]}>
              {entries.map((entity) => (
                <option
                  key={entity.entityId}
                  value={entity.entityId}
                  title={entity.entityId}
                  disabled={SIGNALS.some((other) => other !== key && values[other] === entity.entityId)}
                >
                  {entity.name}
                  {(nameCounts.get(entity.name) ?? 0) > 1 ? " · " + entity.entityId : ""}
                  {!isOccupancyRecordedState(entity.domain, entity.state) ? " · current state unavailable" : ""}
                </option>
              ))}
            </optgroup>,
          ]
        : [],
    );
  };
  const valid = SIGNALS.every((key) => (key === "third" && !values.third) || roomOccupancyRelation(h, room.id, candidate(key), key));
  const select = (key: RoomOccupancySignal, id: string) => {
    setValues((previous) => ({ ...previous, [key]: id }));
    setResponse(null);
  };
  const read = async () => {
    setReading(true);
    setResponse(null);
    const query = new URLSearchParams({ hours: String(hours), occupancy: values.occupancy, motion: values.motion });
    if (values.third) query.set("third", values.third);
    const route = "api/rooms/" + encodeURIComponent(room.id) + "/occupancy-history?" + query;
    setResponse(await call<RoomOccupancyResponse>(route));
    setReading(false);
  };
  const helper = candidate("occupancy");
  return (
    <details className="min-w-0 rounded-lg border border-line bg-surface p-3">
      <summary className="cursor-pointer rounded text-sm font-semibold">Compare occupancy signals</summary>
      <div className="mt-2 grid gap-2 text-sm wrap-anywhere">
        <p className="text-muted">Compare the occupancy helper with motion and, optionally, a presence signal or hold timer.</p>
        <fieldset disabled={reading} className="grid min-w-0 gap-2 sm:grid-cols-2">
          {SIGNALS.map((key) => (
            <div key={key} className="grid min-w-0 gap-1 text-xs text-muted">
              <label className="grid min-w-0 gap-1">
                {LABELS[key]}
                <select aria-label={LABELS[key]} value={values[key]} onChange={(event) => select(key, event.target.value)} className={inputClass}>
                  <option value="">{key === "third" ? "No third signal" : "Choose a signal"}</option>
                  {options(key)}
                </select>
              </label>
              {values[key] && <code className="wrap-anywhere">{values[key]}</code>}
            </div>
          ))}
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Recorder window
            <select
              aria-label="Recorder window"
              value={hours}
              onChange={(event) => {
                const span = ROOM_OCCUPANCY_HOURS.find((item) => String(item) === event.target.value);
                if (span) {
                  setHours(span);
                  setResponse(null);
                }
              }}
              className={inputClass}
            >
              {ROOM_OCCUPANCY_HOURS.map((span) => (
                <option key={span} value={span}>
                  Past {span} {span === 1 ? "hour" : "hours"}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <p className="text-xs text-muted">
          For a workstation, check that the signal follows local keyboard or mouse use at any hour. A timestamp or unlocked session alone cannot prove someone
          is there.
        </p>
        <Button type="button" className="justify-self-start" onClick={() => void read()} disabled={reading || !valid}>
          {reading ? "Reading recorder history…" : "Compare recorded states"}
        </Button>
        <div aria-live="polite">{valid && response && <Comparison response={response} name={names} />}</div>
        {valid && helper && response?.ok && response.observation.kind === "observed" && (
          <button
            type="button"
            className="justify-self-start text-sm text-accent hover:underline"
            onClick={() => go({ page: "organize", type: organizeEntityType(helper), id: helper.entityId })}
          >
            Inspect occupancy helper
          </button>
        )}
      </div>
    </details>
  );
}
