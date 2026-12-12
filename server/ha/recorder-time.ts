const RECORDER_TIME = /^(\d{4}-\d{2}-\d{2})T((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;

export function recorderMicros(raw: unknown): number {
  const parsed = typeof raw === "string" ? RECORDER_TIME.exec(raw) : null;
  if (!parsed) return NaN;
  const [, date, time, fraction, zone] = parsed;
  const midnight = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(midnight.valueOf()) || !midnight.toISOString().startsWith(date)) return NaN;
  const micros = Date.parse(date + "T" + time + zone) * 1000 + Number((fraction ?? "").padEnd(6, "0"));
  return Number.isSafeInteger(micros) ? micros : NaN;
}

export function isoWithMicros(micros: number): string {
  const ms = Math.floor(micros / 1000);
  const iso = new Date(ms).toISOString();
  const extra = micros - ms * 1000;
  return extra === 0 ? iso : iso.slice(0, -1) + String(extra).padStart(3, "0") + "Z";
}
