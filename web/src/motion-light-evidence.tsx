import type { RoomMotionLightObservation, RoomMotionLightResult } from "../../shared/room-motion-light.ts";

const timestamp = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
  timeZoneName: "short",
});

export function MotionLightTime({ value }: { value: string }) {
  return (
    <time dateTime={value} title={value}>
      {timestamp.format(new Date(value))}
    </time>
  );
}

function Period({ from, until }: { from: string; until: string }) {
  return (
    <>
      <MotionLightTime value={from} /> to <MotionLightTime value={until} />
    </>
  );
}

function duration(ms: number, approximate = false) {
  if (approximate && ms >= 60_000) {
    const minutes = Math.round(ms / 60_000);
    const hours = Math.floor(minutes / 60);
    return [hours && `${hours} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ");
  }
  if (ms > 0 && ms < 100) return "under 0.1 s";
  const seconds = Math.round(ms / 100) / 10;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = Math.round((seconds % 60) * 10) / 10;
  return [hours && `${hours} h`, minutes && `${minutes} min`, (remainder || seconds === 0) && `${remainder} s`].filter(Boolean).join(" ");
}

function coveragePercent(knownMs: number, windowMs: number) {
  if (knownMs >= windowMs) return "100%";
  if (knownMs === 0) return "0%";
  const percent = (100 * knownMs) / windowMs;
  if (percent < 0.1) return "under 0.1%";
  if (percent > 99.9) return "over 99.9%";
  return `${percent.toFixed(1)}%`;
}

const limitedHistory = {
  "history-unavailable": ["Recorder history could not be read", "Check Home Assistant’s Recorder and try again."],
  "history-limited": [
    "Too many history entries to check this window",
    "Try the last 24 hours if you selected 7 days, or check the raw history in Home Assistant.",
  ],
  "no-history": [
    "Not enough Recorder history to compare this pair",
    "Check that Recorder includes both entities and that their history overlaps in this window.",
  ],
} as const;

export function motionLightSummary(observation: RoomMotionLightObservation) {
  if (observation.kind !== "observed") return limitedHistory[observation.kind][0];
  if (observation.cadence && observation.duration) return "Regular motion and light starts and repeated light on-times";
  if (observation.cadence) return "Regular motion and light starts";
  if (observation.motionCadence && observation.duration) return "Regular motion starts and repeated light on-times";
  if (observation.motionCadence) return "Regular motion starts";
  if (observation.duration) return "Repeated light on-times";
  if (lightNeverOn(observation)) return "Light never reported on in this window";
  if (observation.motion.matched === 0) return "No paired starts";
  return "No regular pattern in the recorded history";
}

const motionLightLabels = { motion: "motion detector", light: "light" } as const;

function lightNeverOn(observation: Extract<RoomMotionLightObservation, { kind: "observed" }>) {
  return observation.light.onMs === 0 && observation.light.starts === 0 && !observation.coverage.incompleteSignals.includes("light");
}

export function MotionLightEvidence({
  result,
  motion,
  light,
}: {
  result: Pick<RoomMotionLightResult, "observation" | "from" | "until">;
  motion: string;
  light: string;
}) {
  const { observation, from, until } = result;
  const observed = observation.kind === "observed" ? observation : null;
  const rawCadence = observed?.motionCadence;
  const pairedCadence = observed?.cadence;
  const motionCadence = rawCadence && (rawCadence.from !== pairedCadence?.from || rawCadence.until !== pairedCadence?.until) ? rawCadence : null;
  const historyPath =
    typeof window !== "undefined" && window.location.pathname.startsWith("/api/hassio_ingress/")
      ? `/history?${new URLSearchParams({ entity_id: `${motion},${light}`, start_date: from, end_date: until })}`
      : null;
  return (
    <div className="grid min-w-0 gap-2 text-xs">
      <p className="font-semibold">{motionLightSummary(observation)}</p>
      {observation.kind !== "observed" ? (
        <>
          <p>{limitedHistory[observation.kind][1]}</p>
          <p className="text-muted">
            Recorder window <Period from={from} until={until} />
          </p>
        </>
      ) : (
        <>
          {observation.cadence && (
            <p>
              {observation.cadence.starts} motion starts about {duration(observation.cadence.periodMs, true)} apart, each followed by a light start within 5
              seconds.
            </p>
          )}
          {motionCadence && (
            <p>
              {motionCadence.starts} motion starts about {duration(motionCadence.periodMs, true)} apart.
              {!observation.cadence &&
                (lightNeverOn(observation) ? " The light never reported on in this window." : " No regular sequence of paired starts was confirmed.")}
            </p>
          )}
          {observation.duration && (
            <p>
              {observation.duration.runs} times the light stayed on for about {duration(observation.duration.durationMs, true)}.
            </p>
          )}
          <p className="text-muted">
            Both states known for {coveragePercent(observation.coverage.knownMs, observation.coverage.windowMs)} of this window.
            {observation.coverage.incompleteSignals.length > 0 && (
              <> Recorder gaps affect {observation.coverage.incompleteSignals.map((signal) => motionLightLabels[signal]).join(" and ")}.</>
            )}
          </p>
          {(observation.cadence || motionCadence || observation.duration) && (
            <p>
              Compare the matching automation trace, any bridge schedule, and the raw motion history at these times before adding a rule. Timing alone cannot
              establish what turned the light on or whether anyone was in the room.
            </p>
          )}
          {!observation.cadence && !motionCadence && !observation.duration && (
            <p>
              {observation.coverage.knownMs < observation.coverage.windowMs
                ? "Check the Recorder gaps before drawing conclusions."
                : "For a specific event, compare its timestamp with the automation trace, any bridge schedule, and raw motion history before adding a rule."}
            </p>
          )}
          {observation.currentIssues.length > 0 && (
            <p className="text-warn">Check the current state of the {observation.currentIssues.map((signal) => motionLightLabels[signal]).join(" and ")}.</p>
          )}
          <details className="rounded-md border border-line p-2">
            <summary className="cursor-pointer rounded font-medium text-accent">Show timing evidence</summary>
            <div className="mt-2 grid gap-2">
              <p className="text-muted">
                Recorder window <Period from={from} until={until} />
              </p>
              {observation.cadence && (
                <div>
                  <p className="font-medium">Regular motion and light starts</p>
                  <p>
                    {observation.cadence.starts} consecutive pairs about {duration(observation.cadence.periodMs)} apart · Largest timing difference{" "}
                    {duration(observation.cadence.maxErrorMs)}
                  </p>
                  <p className="text-muted">
                    <Period from={observation.cadence.from} until={observation.cadence.until} />
                  </p>
                </div>
              )}
              {motionCadence && (
                <div>
                  <p className="font-medium">Regular motion starts</p>
                  <p>
                    {motionCadence.starts} consecutive starts about {duration(motionCadence.periodMs)} apart · Largest timing difference{" "}
                    {duration(motionCadence.maxErrorMs)}
                  </p>
                  <p className="text-muted">
                    <Period from={motionCadence.from} until={motionCadence.until} />
                  </p>
                </div>
              )}
              {observation.duration && (
                <div>
                  <p className="font-medium">Repeated light on-times</p>
                  <p>
                    {observation.duration.runs} light runs lasting about {duration(observation.duration.durationMs)} · Largest timing difference{" "}
                    {duration(observation.duration.maxErrorMs)}
                  </p>
                  <p className="text-muted">
                    Example <Period from={observation.duration.from} until={observation.duration.until} />
                  </p>
                </div>
              )}
              <p>
                {observation.motion.starts} motion starts · {observation.motion.matched} followed by a light start within 5 seconds ·{" "}
                {observation.motion.notFollowed} with no light start in that interval · {observation.motion.uncertain} uncertain
              </p>
              <p>
                {observation.light.starts} light starts · {observation.light.otherStarts} with no motion start in the preceding 5 seconds ·{" "}
                {observation.light.uncertainStarts} uncertain
              </p>
            </div>
          </details>
        </>
      )}
      {historyPath && (
        <a href={historyPath} target="_top" className="w-fit rounded font-medium text-accent hover:underline">
          Open this pair in Home Assistant History
        </a>
      )}
    </div>
  );
}
