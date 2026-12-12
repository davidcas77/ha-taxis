import { luxConditionMatches, type LuxHistoryComparison, type LuxNearStartUpdate } from "../../shared/automation-explanation.ts";
import { isObj } from "../../shared/health/automation-scan.ts";

const HISTORY_PATH = "/history/period/";
const LOOKBACK_MS = 30 * 60_000;
const MAX_READING_AGE_MS = 5 * 60_000;
const NEAR_START_MICROS = 1_000_000;
const MAX_ROWS = 2048;
const RECORDER_TIME = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
export const validLuxSensorId = (id: string) => /^sensor\.[a-z0-9_]{1,248}$/.test(id);

function recorderMicros(raw: unknown): number {
  const parsed = typeof raw === "string" ? RECORDER_TIME.exec(raw) : null;
  if (!parsed) return NaN;
  const [, date, time, fraction, zone] = parsed;
  const midnight = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(midnight.valueOf()) || !midnight.toISOString().startsWith(date)) return NaN;
  const micros = Date.parse(date + "T" + time + zone) * 1000 + Number((fraction ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(micros) ? micros : NaN;
}

function isoWithMicros(micros: number): string {
  const ms = Math.floor(micros / 1000);
  const iso = new Date(ms).toISOString();
  const extra = micros - ms * 1000;
  return extra === 0 ? iso : iso.slice(0, -1) + String(extra).padStart(3, "0") + "Z";
}

export function exactLuxHistoryTime(raw: unknown): string | null {
  const micros = recorderMicros(raw);
  return Number.isFinite(micros) ? isoWithMicros(micros) : null;
}

function historyPath(id: string, from: string, until: string): string {
  const query = new URLSearchParams({
    filter_entity_id: id,
    end_time: until,
    skip_initial_state: "1",
    significant_changes_only: "0",
  });
  return HISTORY_PATH + encodeURIComponent(from) + "?" + query;
}

export function luxHistoryPath(id: string, until: string): string {
  return historyPath(id, isoWithMicros(recorderMicros(until) - LOOKBACK_MS * 1000), until);
}

export function luxHistoryEnd(startedAt: string, now = Infinity): string | null {
  const start = recorderMicros(startedAt);
  const end = Math.min(start + NEAR_START_MICROS, now * 1000);
  return Number.isSafeInteger(end) && end >= start ? isoWithMicros(end) : null;
}

export function isLuxHistoryPath(path: string): boolean {
  if (!path.startsWith(HISTORY_PATH) || path.length > 512) return false;
  const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
  const id = query.get("filter_entity_id") ?? "";
  const until = query.get("end_time") ?? "";
  return validLuxSensorId(id) && exactLuxHistoryTime(until) === until && path === luxHistoryPath(id, until);
}

type Sample = { at: number; state: unknown; unit: unknown; classMismatch: boolean; changedAt: number };
type LuxLimits = { above: number | null; below: number | null };

function readSample(sample: Sample): { kind: "reading"; value: number } | { kind: "reading-unavailable" | "unit-unverified" } {
  const { state, unit, classMismatch } = sample;
  const value = typeof state === "string" && state.length <= 64 && DECIMAL.test(state) ? Number(state) : NaN;
  if (!Number.isFinite(value) || value < 0) return { kind: "reading-unavailable" };
  if (unit !== "lx" || classMismatch) return { kind: "unit-unverified" };
  return { kind: "reading", value };
}

function baselineReading(sample: Sample | null, ambiguous: boolean, start: number, limits: LuxLimits, originalPassed: boolean): LuxHistoryComparison {
  if (!sample) return { kind: "no-history" };
  if (ambiguous) return { kind: "ambiguous" };
  const observedAt = isoWithMicros(sample.at);
  if (start - sample.at > MAX_READING_AGE_MS * 1000) return { kind: "stale", observedAt };
  const reading = readSample(sample);
  if (reading.kind !== "reading") return { kind: reading.kind, observedAt };
  const passed = luxConditionMatches(reading.value, limits);
  return { kind: "compared", value: reading.value, observedAt, passed, changed: passed !== originalPassed };
}

function followingUpdate(sample: Sample, baseline: LuxHistoryComparison, start: number, limits: LuxLimits): LuxNearStartUpdate {
  const reading = readSample(sample);
  if (reading.kind !== "reading") return { kind: reading.kind };
  const matchesBaseline = baseline.kind === "compared" && reading.value === baseline.value;
  if (sample.changedAt > sample.at || (baseline.kind === "compared" && !matchesBaseline && sample.changedAt <= recorderMicros(baseline.observedAt)))
    return { kind: "ambiguous" };
  return {
    kind: "observed",
    observedAt: isoWithMicros(sample.at),
    elapsedMicros: sample.at - start,
    value: reading.value,
    valueChanged: sample.changedAt === sample.at && !matchesBaseline,
    thresholdChanged: baseline.kind === "compared" ? luxConditionMatches(reading.value, limits) !== baseline.passed : null,
  };
}

export function compareLuxHistory(
  body: unknown,
  sensorId: string,
  startedAt: string,
  limits: LuxLimits,
  originalPassed: boolean,
  until = luxHistoryEnd(startedAt),
): LuxHistoryComparison {
  if (!Array.isArray(body) || body.length > 1 || (body.length === 1 && !Array.isArray(body[0]))) return { kind: "history-unavailable" };
  const rows: unknown[] = body[0] ?? [];
  if (rows.length > MAX_ROWS) return { kind: "history-limited" };

  const start = recorderMicros(startedAt);
  const end = recorderMicros(until);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > NEAR_START_MICROS) return { kind: "history-unavailable" };
  const from = end - LOOKBACK_MS * 1000;
  let latest: Sample | null = null;
  let next: Sample | null = null;
  let baselineAmbiguous = false;
  let nearStartAmbiguous = false;
  for (const row of rows) {
    if (!isObj(row) || row.entity_id !== sensorId) return { kind: "history-unavailable" };
    // last_updated is the recorder's observation time. An unchanged sensor
    // value can have an older last_changed or a later last_reported.
    const at = recorderMicros(row.last_updated);
    if (!Number.isFinite(at)) return { kind: "history-unavailable" };
    if (at > end || at < from || (latest && at < latest.at)) continue;
    const attributes = isObj(row.attributes) ? row.attributes : {};
    const unit = attributes.unit_of_measurement;
    const classMismatch = attributes.device_class !== undefined && attributes.device_class !== "illuminance";
    const sample = { at, state: row.state, unit, classMismatch, changedAt: recorderMicros(row.last_changed) };
    if (at >= start) {
      if (at === start || next) nearStartAmbiguous = true;
      else next = sample;
    } else if (latest?.at === at) {
      baselineAmbiguous ||= latest.state !== row.state || latest.unit !== unit || latest.classMismatch !== classMismatch;
    } else {
      latest = sample;
      baselineAmbiguous = false;
    }
  }

  const baseline = baselineReading(latest, baselineAmbiguous, start, limits, originalPassed);
  if (nearStartAmbiguous) return { ...baseline, nearStart: { kind: "ambiguous" } };
  if (next) return { ...baseline, nearStart: followingUpdate(next, baseline, start, limits) };
  return baseline;
}
