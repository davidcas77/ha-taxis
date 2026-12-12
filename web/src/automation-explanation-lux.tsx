import { useState } from "react";

import {
  isLuxSensor,
  type AutomationRunStep,
  type LuxComparisonResponse,
  type LuxHistoryComparison,
  type LuxNearStartUpdate,
} from "../../shared/automation-explanation.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { call } from "./api.ts";
import { Button } from "./ui.tsx";

const UNAVAILABLE: Record<Exclude<LuxHistoryComparison["kind"], "compared">, string> = {
  "no-history": "This half-hour history window did not contain a recorded reading before the run.",
  stale: "The last recorded update was over 5 minutes before the run. There is too little evidence for a comparison.",
  "reading-unavailable": "The last recorded state did not provide a valid nonnegative lux reading.",
  "unit-unverified": "The last recorded state did not have a verified lux unit.",
  ambiguous: "The recorder timestamps do not establish which reading was available before the run.",
  "history-limited": "Home Assistant returned more history than this check can use.",
  "history-unavailable": "Home Assistant did not provide usable recorder history for this sensor.",
};

function PreRunReading({ comparison, startedAt }: { comparison: LuxHistoryComparison; startedAt: string }) {
  const age = "observedAt" in comparison ? Math.floor((Date.parse(startedAt) - Date.parse(comparison.observedAt)) / 1000) : null;
  const elapsed = age === null ? "" : age < 1 ? "less than 1 second" : age < 60 ? age + " sec" : Math.floor(age / 60) + " min";
  const timestamp = "observedAt" in comparison && <time dateTime={comparison.observedAt}>{new Date(comparison.observedAt).toLocaleString()}</time>;
  if (comparison.kind !== "compared")
    return (
      <div>
        <p>{UNAVAILABLE[comparison.kind]}</p>
        {timestamp && (
          <p>
            Last recorder update {timestamp} ({elapsed} before the run).
          </p>
        )}
      </div>
    );
  return (
    <div>
      <p>
        Recorded {comparison.value} lx at {timestamp} ({elapsed} before the run).
      </p>
      <p className="font-medium text-fg">
        The pre-run reading {comparison.passed ? "passes" : "fails"} the brightness threshold.{" "}
        {comparison.changed ? `The trace recorded a ${comparison.passed ? "failure" : "pass"}.` : "That matches the trace."}
      </p>
    </div>
  );
}

const LATER_UPDATE_UNAVAILABLE = {
  ambiguous:
    "The recorder does not establish one clear update just after start. An update may be tied with the start, or the first second may contain multiple or conflicting updates.",
  "reading-unavailable": "An update followed shortly after the start, but the recorded lux reading was unavailable or invalid.",
  "unit-unverified": "An update followed shortly after the start without a verified lux unit.",
};

function NearStartReading({ update }: { update: LuxNearStartUpdate }) {
  return (
    <div className="mt-2 border-t border-line pt-2">
      {update.kind === "observed" ? (
        <>
          <p>
            {update.valueChanged ? "Recorded lux changed" : "Home Assistant recorded an update"} {update.elapsedMicros / 1000} ms after the run started (
            <time dateTime={update.observedAt}>{update.value} lx</time>).
          </p>
          <p>
            {update.thresholdChanged === null
              ? "A recent pre-run reading is needed to compare threshold outcomes."
              : update.thresholdChanged
                ? "The later reading would give a different result at the brightness threshold."
                : "Both readings give the same result at the brightness threshold."}
          </p>
        </>
      ) : (
        <p>{LATER_UPDATE_UNAVAILABLE[update.kind]}</p>
      )}
      <p className="mt-1">Compare both sensors’ update times across several traces before changing the condition.</p>
    </div>
  );
}

export function LuxComparison({
  automationId,
  runId,
  startedAt,
  step,
  areaId,
  h,
}: {
  automationId: string;
  runId: string;
  startedAt: string;
  step: Extract<AutomationRunStep, { kind: "condition" }>;
  areaId?: string;
  h: Hierarchy;
}) {
  const [sensor, setSensor] = useState("");
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState<LuxComparisonResponse | null>(null);
  const sensors = Object.values(h.entities)
    .filter((entity) => entity.entityId !== step.entityId && isLuxSensor(entity))
    .sort((a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId));
  const lightingArea = areaId ? h.areas[areaId] : undefined;
  const local = lightingArea ? sensors.filter((sensor) => sensor.areaId === areaId) : [];
  const others = lightingArea ? sensors.filter((sensor) => sensor.areaId !== areaId) : sensors;

  const read = async () => {
    setReading(true);
    setResult(null);
    const query = new URLSearchParams({ sensor, step: step.path, at: step.at });
    const path = "api/automation-explanation/" + encodeURIComponent(automationId) + "/runs/" + encodeURIComponent(runId);
    setResult(await call<LuxComparisonResponse>(path + "/compare-lux?" + query));
    setReading(false);
  };

  const option = (sensor: (typeof sensors)[number]) => (
    <option key={sensor.entityId} value={sensor.entityId}>
      {sensor.name} · {(sensor.areaId && h.areas[sensor.areaId]?.name) || "No area"}
    </option>
  );
  return (
    <details className="mt-2 min-w-0 rounded-md border border-line bg-sunken px-2 py-1.5">
      <summary className="cursor-pointer text-sm font-medium">Compare another lux sensor</summary>
      {!sensors.length ? (
        <p className="mt-2 text-sm text-muted">No other lux sensors are listed.</p>
      ) : (
        <div className="mt-2 grid gap-2 text-sm text-muted">
          <p>Compare the latest recorder update before this run, up to 5 minutes old. The first second after start is checked separately.</p>
          <label className="grid min-w-0 gap-1 text-xs">
            Alternative lux sensor
            <select
              value={sensor}
              disabled={reading}
              onChange={(event) => {
                setSensor(event.target.value);
                setResult(null);
              }}
              className="min-w-0 w-full rounded-md border border-line bg-surface p-2 text-sm text-fg"
            >
              <option value="">Choose a sensor</option>
              {lightingArea && local.length > 0 && <optgroup label={"Lighting target area · " + lightingArea.name}>{local.map(option)}</optgroup>}
              {local.length > 0 && others.length > 0 ? <optgroup label="Other areas">{others.map(option)}</optgroup> : others.map(option)}
            </select>
          </label>
          <Button type="button" className="justify-self-start" onClick={() => void read()} disabled={reading || !sensor}>
            {reading ? "Checking history…" : "Check recorded reading"}
          </Button>
          <div aria-live="polite" aria-label="Recorded lux comparison">
            {result &&
              (result.ok ? (
                <>
                  <PreRunReading comparison={result.comparison} startedAt={startedAt} />
                  {result.comparison.nearStart && <NearStartReading update={result.comparison.nearStart} />}
                </>
              ) : (
                <p>{result.error}</p>
              ))}
          </div>
        </div>
      )}
    </details>
  );
}
