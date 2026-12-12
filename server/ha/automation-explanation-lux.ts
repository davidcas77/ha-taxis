import { luxConditionMatches, type LuxHistoryComparison } from "../../shared/automation-explanation.ts";
import { isObj } from "../../shared/health/automation-scan.ts";

const HISTORY_PATH = "/history/period/";
const LOOKBACK_MS = 30 * 60_000;
const MAX_READING_AGE_MS = 5 * 60_000;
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

export function isLuxHistoryPath(path: string): boolean {
  if (!path.startsWith(HISTORY_PATH) || path.length > 512) return false;
  const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));
  const id = query.get("filter_entity_id") ?? "";
  const until = query.get("end_time") ?? "";
  return validLuxSensorId(id) && exactLuxHistoryTime(until) === until && path === luxHistoryPath(id, until);
}

export function compareLuxHistory(
  body: unknown,
  sensorId: string,
  startedAt: string,
  limits: { above: number | null; below: number | null },
  originalPassed: boolean,
): LuxHistoryComparison {
  if (!Array.isArray(body) || body.length > 1 || (body.length === 1 && !Array.isArray(body[0]))) return { kind: "history-unavailable" };
  const rows: unknown[] = body[0] ?? [];
  if (rows.length > MAX_ROWS) return { kind: "history-limited" };

  const start = recorderMicros(startedAt);
  if (!Number.isFinite(start)) return { kind: "history-unavailable" };
  let latest: { at: number; state: unknown; unit: unknown; classMismatch: boolean } = {
    at: -Infinity,
    state: null,
    unit: null,
    classMismatch: false,
  };
  let ambiguous = false;
  for (const row of rows) {
    if (!isObj(row) || row.entity_id !== sensorId) return { kind: "history-unavailable" };
    // last_updated is the recorder's observation time. An unchanged sensor
    // value can have an older last_changed or a later last_reported.
    const at = recorderMicros(row.last_updated);
    if (!Number.isFinite(at)) return { kind: "history-unavailable" };
    if (at === start) return { kind: "ambiguous" };
    if (at > start || at < start - LOOKBACK_MS * 1000 || at < latest.at) continue;
    const attributes = isObj(row.attributes) ? row.attributes : {};
    const unit = attributes.unit_of_measurement;
    const classMismatch = attributes.device_class !== undefined && attributes.device_class !== "illuminance";
    if (latest.at === at) {
      ambiguous ||= latest.state !== row.state || latest.unit !== unit || latest.classMismatch !== classMismatch;
    } else {
      latest = { at, state: row.state, unit, classMismatch };
      ambiguous = false;
    }
  }

  if (!Number.isFinite(latest.at)) return { kind: "no-history" };
  if (ambiguous) return { kind: "ambiguous" };
  const observedAt = isoWithMicros(latest.at);
  if (start - latest.at > MAX_READING_AGE_MS * 1000) return { kind: "stale", observedAt };
  const raw = latest.state;
  const value = typeof raw === "string" && raw.length <= 64 && DECIMAL.test(raw) ? Number(raw) : NaN;
  if (!Number.isFinite(value)) return { kind: "reading-unavailable", observedAt };
  if (latest.unit !== "lx" || latest.classMismatch) return { kind: "unit-unverified", observedAt };
  const passed = luxConditionMatches(value, limits);
  return { kind: "compared", value, observedAt, passed, changed: passed !== originalPassed };
}
