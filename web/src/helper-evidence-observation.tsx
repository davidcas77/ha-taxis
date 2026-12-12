import { useState } from "react";
import {
  MAX_MOTION_MEMBERS,
  type CurrentIssue,
  type HistoryIssue,
  type MotionExample,
  type MotionGroupObservationResponse,
} from "../../shared/motion-group-observation.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { latestRequest } from "./latest-request.ts";
import { readMotionGroupObservation } from "./motion-group-observation-api.ts";
import { Button, inputClass } from "./ui.tsx";

const currentReasons: Record<CurrentIssue["reason"], string> = {
  missing: "missing in Home Assistant",
  unavailable: "currently unavailable",
  disabled: "disabled",
  "unknown-state": "no usable current state",
  "not-binary": "does not report a binary state",
};
const historyReasons: Record<HistoryIssue["reason"], string> = {
  "no-history": "no retained history returned",
  "no-start-state": "state at the start of the window is missing",
  unavailable: "became unavailable during the window",
  "unknown-state": "had an unknown state during the window",
};

function LocalTime({ value, date = false }: { value: string; date?: boolean }) {
  const format: Intl.DateTimeFormatOptions = { timeStyle: "medium", ...(date ? { dateStyle: "short" } : {}) };
  return <time dateTime={value}>{new Date(value).toLocaleString(undefined, format)}</time>;
}

function Example({ example, name }: { example: MotionExample; name: string }) {
  const memberTime = <LocalTime value={example.memberAt} />;
  switch (example.kind) {
    case "solo-followed":
      return (
        <>
          <strong>Single sensor followed.</strong> Only {name} reported motion at {memberTime}. The group turned on at{" "}
          {example.groupAt && <LocalTime value={example.groupAt} />}.
        </>
      );
    case "overlap":
      return (
        <>
          <strong>Group already on.</strong> {name} detected motion at {memberTime} while another input and the group were already on.
        </>
      );
    case "mixed-inputs":
      return (
        <>
          <strong>Check the Any/All setting.</strong> Only {name} detected motion at {memberTime}. The group stayed off for at least five seconds. This is
          expected when the group requires all inputs.
        </>
      );
    case "review-on":
      return (
        <>
          <strong>Review a missed turn-on.</strong> After the change from {name} at {memberTime}, all current inputs showed motion. The group stayed off for at
          least five seconds.
        </>
      );
    case "review-off":
      return (
        <>
          <strong>Review a missed turn-off.</strong> After the change from {name} at {memberTime}, all current inputs were clear. The group stayed on for at
          least five seconds.
        </>
      );
  }
}

function ObservationResult({ result, name }: { result: Extract<MotionGroupObservationResponse, { ok: true }>; name: (id: string) => string }) {
  const { from, until, observation } = result;
  const window = (
    <p className="text-muted">
      Checked <LocalTime value={from} date /> to <LocalTime value={until} date /> · local time
    </p>
  );
  const issues = <Reason extends string>(rows: { entityId: string; reason: Reason }[], descriptions: Record<Reason, string>) => (
    <ul className="grid gap-1">
      {rows.map(({ entityId, reason }) => (
        <li key={`${entityId}:${reason}`} className="wrap-anywhere">
          {name(entityId)} · {descriptions[reason]}
        </li>
      ))}
    </ul>
  );
  let detail;
  switch (observation.kind) {
    case "membership-unknown":
      detail = <p>Home Assistant didn’t report a usable member list. Check the group’s inputs in Home Assistant.</p>;
      break;
    case "too-many-members":
      detail = <p>This check supports up to {MAX_MOTION_MEMBERS} inputs. Use History in Home Assistant for this group.</p>;
      break;
    case "history-unavailable":
      detail = <p>Recorder history is unavailable for this check. Try History in Home Assistant.</p>;
      break;
    case "history-limited":
      detail = <p>The window contains too much history. Try a more recent starting time.</p>;
      break;
    case "no-history":
      detail = <p>Home Assistant returned no retained history for the group or its inputs in this window.</p>;
      break;
    case "current-issues":
      detail = (
        <>
          <p>Check these current inputs or the group state first.</p>
          {issues(observation.issues, currentReasons)}
        </>
      );
      break;
    case "history-incomplete":
      detail = (
        <>
          <p>Recorder history was incomplete for this comparison.</p>
          {issues(observation.issues, historyReasons)}
        </>
      );
      break;
    case "observed": {
      const { group, members, examples } = observation;
      const detections = members.reduce((count, member) => count + member.detections, 0);
      detail = (
        <>
          {detections === 0 && (
            <p>
              <strong>Awaiting new motion.</strong> No new detections appear in this window.
            </p>
          )}
          {detections > 0 && !examples.length && <p>Motion was recorded. This window has no clear example of how the group responded to one input.</p>}
          {examples.length > 0 && (
            <ul className="grid gap-2">
              {examples.map((example) => (
                <li key={example.kind} className="wrap-anywhere">
                  <Example example={example} name={name(example.memberId)} />
                </li>
              ))}
            </ul>
          )}
          <p>
            Group changes · On {group.on}
            {group.lastOn && (
              <>
                {" "}
                (last <LocalTime value={group.lastOn} />)
              </>
            )}
            {" · "}Off {group.off}
            {group.lastOff && (
              <>
                {" "}
                (last <LocalTime value={group.lastOff} />)
              </>
            )}
          </p>
          <ul aria-label="Recorded motion by input" className="grid gap-1 text-muted">
            {members.map(({ entityId, detections, onAtStart }) => (
              <li key={entityId} className="wrap-anywhere">
                {name(entityId)} · {detections} {detections === 1 ? "detection" : "detections"}
                {onAtStart && " · already on at start"}
              </li>
            ))}
          </ul>
          <p className="text-muted">
            Compared the group with its current inputs. For a repair check, use a window that starts after the repair and any settings changes. Check Any/All in
            Home Assistant. For light or timer behavior, check the related automation’s trace.
          </p>
        </>
      );
      break;
    }
  }
  return (
    <div role="status" className="grid gap-2">
      {window}
      {detail}
    </div>
  );
}

export function HelperEvidenceObservation({ h, group }: { h: Hierarchy; group: EntityItem }) {
  const [start, setStart] = useState("");
  const [result, setResult] = useState<MotionGroupObservationResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [request] = useState(latestRequest);
  const name = (id: string) => (Object.hasOwn(h.entities, id) ? h.entities[id].name : id);
  const check = () => {
    const date = start ? new Date(start) : null;
    if (date && !Number.isFinite(date.getTime())) {
      setResult({ ok: false, error: "Enter a valid local starting time." });
      return;
    }
    return request(() => readMotionGroupObservation(group.entityId, date?.toISOString()), setResult, setLoading);
  };
  return (
    <details className="grid min-w-0 rounded-md border border-line bg-sunken p-2.5">
      <summary className="cursor-pointer text-sm font-semibold">Check motion group history</summary>
      <div className="mt-2 grid min-w-0 gap-2">
        <label className="grid gap-1">
          <span className="font-medium">Start time (local)</span>
          <input
            className={inputClass}
            type="datetime-local"
            step="1"
            value={start}
            disabled={loading}
            onChange={(event) => {
              setStart(event.currentTarget.value);
              setResult(null);
            }}
          />
        </label>
        <p className="text-muted">For a repair, enter when it was applied, up to two hours ago. Leave blank for the last 30 minutes.</p>
        <Button className="justify-self-start" onClick={() => void check()} disabled={loading}>
          {loading ? "Reading recorder history…" : "Check recorded motion"}
        </Button>
        {loading && <p role="status">Reading Home Assistant history for this group and its current inputs…</p>}
        {!loading && result?.ok === false && (
          <p role="alert" className="text-warn">
            {result.error}
          </p>
        )}
        {!loading && result?.ok && <ObservationResult result={result} name={name} />}
      </div>
    </details>
  );
}
