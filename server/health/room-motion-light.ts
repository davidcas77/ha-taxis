import { isObj } from "../../shared/health/automation-scan.ts";
import type { RoomMotionLightObservation, RoomMotionLightSignal } from "../../shared/room-motion-light.ts";
import type { EntityItem } from "../../shared/types.ts";
import { isoWithMicros, recorderMicros } from "../ha/recorder-time.ts";

type Signal = RoomMotionLightSignal;
type Live = Record<Signal, Pick<EntityItem, "entityId" | "state" | "lastChanged">>;
type Value = "on" | "off" | null;
type Row = { at: number; changedAt: number; value: Value };
type Point = { at: number; value: Value };
type Rise = { at: number; endedAt: number | null };
type Observed = Extract<RoomMotionLightObservation, { kind: "observed" }>;
const SIGNALS = ["motion", "light"] as const;
const MAX_ROWS = 6000;
const MIN_PATTERN = 5;
const FOLLOW = 5_000_000;
const MIN_GAP = 1;

export const binaryHistoryState = (value: unknown): Value => (value === "on" || value === "off" ? value : null);

function records(body: unknown, live: Live, until: number) {
  if (!Array.isArray(body) || body.length > SIGNALS.length) return "invalid";
  const logs = new Map<Signal, Row[]>();
  let rowCount = 0;
  for (const log of body) {
    if (!Array.isArray(log)) return "invalid";
    rowCount += log.length;
    if (rowCount > MAX_ROWS) return "limited";
    if (!log.length) continue;
    const id = isObj(log[0]) ? log[0].entity_id : null;
    const signal = SIGNALS.find((key) => live[key].entityId === id);
    if (!signal || logs.has(signal)) return "invalid";
    const rows: Row[] = [];
    for (const raw of log as unknown[]) {
      if (!isObj(raw) || raw.entity_id !== id) return "invalid";
      const at = recorderMicros(raw.last_updated ?? raw.last_changed);
      const changedAt = recorderMicros(raw.last_changed);
      const previous = rows.at(-1);
      if (!Number.isFinite(at) || at > until || (previous && at < previous.at)) return "invalid";
      const value = Number.isFinite(changedAt) && changedAt <= at ? binaryHistoryState(raw.state) : null;
      if (previous?.at !== at) rows.push({ at, changedAt, value });
      else if (previous.changedAt !== changedAt || previous.value !== value) {
        previous.value = null;
        previous.changedAt = NaN;
      }
    }
    logs.set(signal, rows);
  }
  return logs;
}

function gapStart(previous: Row | undefined, row: Row): number | null {
  if (!previous || previous.value === null || !Number.isFinite(row.changedAt)) return null;
  if (row.value === previous.value) return row.changedAt > previous.at ? previous.at + MIN_GAP : null;
  if (row.value !== null && row.changedAt <= previous.at) return previous.at + MIN_GAP;
  return row.changedAt > previous.at && row.changedAt < row.at ? row.changedAt : null;
}

function timeline(rows: Row[], live: Live[Signal], from: number, until: number) {
  const points: Point[] = [];
  const rise: Rise[] = [];
  let active: Rise | null = null;
  const append = (at: number, value: Value, exact: boolean) => {
    const prior = points.at(-1);
    if (prior?.value === value) return;
    if (at > from && at < until && exact && value === "on" && prior?.value === "off") {
      active = { at, endedAt: null };
      rise.push(active);
    } else {
      if (active && exact && value === "off") active.endedAt = at;
      active = null;
    }
    if (prior?.at === at) prior.value = value;
    else points.push({ at, value });
  };
  let previous = rows.findLast((row) => row.at <= from);
  append(from, previous?.value ?? null, false);
  for (const row of rows) {
    if (row.at <= from) continue;
    const gap = gapStart(previous, row);
    if (gap !== null && gap < row.at) append(Math.max(from, gap), null, false);
    // When the omitted change could occupy only the very last tick, we still
    // can't promote this row into a confirmed transition.
    append(row.at, row.value, gap === null && row.at === row.changedAt && row.at < until);
    previous = row;
  }
  // An in-window live change newer than the last row can reveal missing data,
  // but a current state never supplies a historical state or transition.
  const at = recorderMicros(live.lastChanged);
  const value = binaryHistoryState(live.state);
  if (previous && at <= until && (at > previous.at || (at === previous.at && value !== previous.value))) {
    // At an existing edge, disagreement makes the edge itself unconfirmed.
    const gap = Math.max(from, at > previous.at && value === previous.value ? previous.at + MIN_GAP : at);
    if (rise.at(-1)?.at === gap) rise.pop();
    if (rise.at(-1)?.endedAt === gap) rise.at(-1)!.endedAt = null;
    append(gap, null, false);
  }
  return { points, rise };
}

function firstAtOrAfter<T extends { at: number }>(items: readonly T[], at: number): number {
  let lo = 0;
  let hi = items.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (items[mid].at < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function valueAt(points: readonly Point[], at: number) {
  return points[firstAtOrAfter(points, at + 1) - 1]?.value ?? null;
}

function coverage(points: readonly Point[], until: number, test: (value: Value) => boolean) {
  return points.reduce((total, point, index) => total + (test(point.value) ? (points[index + 1]?.at ?? until) - point.at : 0), 0);
}

function cadenceOf(motion: readonly Rise[], qualifies: (at: number) => boolean, known: (from: number, until: number) => boolean): Observed["cadence"] {
  let best: Observed["cadence"] = null;
  for (let start = 0; start + MIN_PATTERN <= motion.length; start++) {
    if (!qualifies(motion[start].at)) continue;
    const first = motion[start].at;
    const seedPeriod = (motion[start + MIN_PATTERN - 1].at - first) / (MIN_PATTERN - 1);
    const tolerance = Math.min(10_000_000, Math.max(250_000, seedPeriod * 0.01));
    if (seedPeriod <= tolerance * 2) continue;
    let end = start + 1;
    let minPeriod = 0;
    let maxPeriod = Infinity;
    // Keep only periods consistent with every interval and its phase from the
    // first rise. This tolerates jitter without allowing accumulated drift.
    for (; end < motion.length; end++) {
      const current = motion[end].at;
      const previous = motion[end - 1].at;
      if (!qualifies(current) || !known(previous, current)) break;
      const index = end - start;
      const lower = Math.max(minPeriod, (current - first - tolerance) / index, current - previous - tolerance);
      const upper = Math.min(maxPeriod, (current - first + tolerance) / index, current - previous + tolerance);
      if (lower > upper) break;
      minPeriod = lower;
      maxPeriod = upper;
    }
    const starts = end - start;
    if (starts < MIN_PATTERN) continue;
    if (!best || starts >= best.starts) {
      const last = motion[end - 1].at;
      const period = Math.min(maxPeriod, Math.max(minPeriod, (last - first) / (starts - 1)));
      let maxError = 0;
      for (let index = start + 1; index < end; index++) {
        const at = motion[index].at;
        maxError = Math.max(maxError, Math.abs(at - first - (index - start) * period), Math.abs(at - motion[index - 1].at - period));
      }
      best = { starts, periodMs: period / 1000, maxErrorMs: maxError / 1000, from: isoWithMicros(first), until: isoWithMicros(last) };
    }
    // Preserve enough overlap to detect a new pattern at the seam in linear time.
    start = end - MIN_PATTERN;
  }
  return best;
}

function durationOf(light: readonly Rise[], paired: ReadonlySet<number>): Observed["duration"] {
  const complete = light.flatMap(({ at, endedAt }) => (paired.has(at) && endedAt !== null ? [{ at, endedAt, width: endedAt - at }] : []));
  complete.sort((a, b) => a.width - b.width);
  let bestFirst = 0;
  let bestLength = 0;
  let first = 0;
  for (let last = 0; last < complete.length; last++) {
    while (complete[last].width - complete[first].width > 2 * Math.min(2_000_000, Math.max(250_000, complete[first].width * 0.01))) first++;
    const count = last - first + 1;
    if (count > bestLength) {
      bestFirst = first;
      bestLength = count;
    }
  }
  if (bestLength < MIN_PATTERN) return null;
  const group = complete.slice(bestFirst, bestFirst + bestLength);
  const shortest = group[0].width;
  const longest = group.at(-1)!.width;
  const example = group.reduce((latest, run) => (run.at > latest.at ? run : latest));
  return {
    runs: bestLength,
    durationMs: (shortest + longest) / 2000,
    maxErrorMs: (longest - shortest) / 2000,
    from: isoWithMicros(example.at),
    until: isoWithMicros(example.endedAt),
  };
}

export function observeRoomMotionLight(body: unknown, live: Live, fromMs: number, untilMs: number): RoomMotionLightObservation {
  const from = fromMs * 1000;
  const until = untilMs * 1000;
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(until) || from >= until) return { kind: "history-unavailable" };
  const logs = records(body, live, until);
  if (logs === "invalid") return { kind: "history-unavailable" };
  if (logs === "limited") return { kind: "history-limited" };
  const motion = timeline(logs.get("motion") ?? [], live.motion, from, until);
  const light = timeline(logs.get("light") ?? [], live.light, from, until);
  const motionKnown = coverage(motion.points, until, (value) => value !== null);
  const lightKnown = coverage(light.points, until, (value) => value !== null);

  const times = [...new Set([...motion.points, ...light.points].map(({ at }) => at))].sort((a, b) => a - b);
  const pair = times.map((at) => ({ at, value: valueAt(motion.points, at) === null || valueAt(light.points, at) === null ? null : ("on" as const) }));
  const jointKnown = coverage(pair, until, (value) => value !== null);
  if (!jointKnown) return { kind: "no-history" };
  const knownWithin = (points: readonly Point[]) => {
    const gaps = points.filter(({ value }) => value === null);
    return (a: number, b: number) => a >= from && b < until && valueAt(points, a) !== null && (gaps[firstAtOrAfter(gaps, a)]?.at ?? Infinity) > b;
  };
  const known = knownWithin(pair);

  const pairedMotion = new Set<number>();
  const pairedLight = new Set<number>();
  let otherStarts = 0;
  let uncertainStarts = 0;
  for (const { at } of light.rise) {
    const first = firstAtOrAfter(motion.rise, at - FOLLOW);
    const candidate = motion.rise[first]?.at;
    const next = motion.rise[first + 1]?.at ?? Infinity;
    if (!known(at - FOLLOW, at)) uncertainStarts++;
    else if (candidate === undefined || candidate > at) otherStarts++;
    else if (
      candidate < at &&
      next > at &&
      known(candidate, candidate + FOLLOW) &&
      valueAt(light.points, candidate) === "off" &&
      firstAtOrAfter(light.rise, candidate + FOLLOW + 1) - firstAtOrAfter(light.rise, candidate) === 1
    ) {
      pairedMotion.add(candidate);
      pairedLight.add(at);
    } else uncertainStarts++;
  }
  let notFollowed = 0;
  for (const { at } of motion.rise) {
    if (pairedMotion.has(at)) continue;
    if (known(at, at + FOLLOW) && (light.rise[firstAtOrAfter(light.rise, at)]?.at ?? Infinity) > at + FOLLOW) notFollowed++;
  }
  return {
    kind: "observed",
    currentIssues: SIGNALS.filter((key) => binaryHistoryState(live[key].state) === null),
    coverage: {
      knownMs: jointKnown / 1000,
      windowMs: untilMs - fromMs,
      incompleteSignals: SIGNALS.filter((key) => (key === "motion" ? motionKnown : lightKnown) < until - from),
    },
    motion: {
      starts: motion.rise.length,
      matched: pairedMotion.size,
      notFollowed,
      uncertain: motion.rise.length - pairedMotion.size - notFollowed,
      clearMs: coverage(motion.points, until, (value) => value === "off") / 1000,
    },
    light: { starts: light.rise.length, otherStarts, uncertainStarts, onMs: coverage(light.points, until, (value) => value === "on") / 1000 },
    motionCadence: cadenceOf(motion.rise, () => true, knownWithin(motion.points)),
    cadence: cadenceOf(motion.rise, (at) => pairedMotion.has(at), known),
    duration: durationOf(light.rise, pairedLight),
  };
}
