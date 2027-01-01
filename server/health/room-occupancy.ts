import {
  isOccupancyRecordedState,
  type OccupancyHistoryIssue,
  type OccupancyInterval,
  type OccupancyRecordedState,
  type RoomOccupancyObservation,
  type RoomOccupancySignal,
  type ThirdOccupancySignal,
} from "../../shared/room-occupancy.ts";
import type { EntityItem } from "../../shared/types.ts";
import { occupancyPatterns, recorderTimestamp } from "./room-occupancy-patterns.ts";

type Signal = { key: RoomOccupancySignal; entity: Pick<EntityItem, "entityId" | "domain" | "state" | "lastChanged"> };
type State = OccupancyRecordedState | "unavailable" | "unknown-state" | "ambiguous" | "recorder-gap";
type Edge = { at: number; state: State };
const MAX_ROWS = 6000;
const TIME = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function micros(value: unknown): number {
  const match = typeof value === "string" ? TIME.exec(value) : null;
  if (!match || typeof value !== "string") return NaN;
  const day = Date.parse(match[1] + "T00:00:00Z");
  if (!Number.isFinite(day) || !new Date(day).toISOString().startsWith(match[1])) return NaN;
  const remainder = Number(/\.\d{3}(\d{1,3})/.exec(value)?.[1]?.padEnd(3, "0") ?? 0);
  const result = Date.parse(value) * 1000 + remainder;
  return Number.isSafeInteger(result) ? result : NaN;
}

function readSeries(body: unknown, signals: readonly Signal[], until: number) {
  if (!Array.isArray(body) || body.length > signals.length) return "invalid";
  const logs = new Map<string, Edge[]>();
  let total = 0;
  for (const list of body) {
    if (!Array.isArray(list)) return "invalid";
    total += list.length;
    if (total > MAX_ROWS) return "limited";
    if (!list.length) continue;
    const id = record(list[0])?.entity_id;
    const source = signals.find(({ entity }) => entity.entityId === id);
    if (typeof id !== "string" || !source || logs.has(id)) return "invalid";
    const edges: Edge[] = [];
    for (const raw of list) {
      const row = record(raw);
      if (!row || (row.entity_id !== undefined && row.entity_id !== id) || typeof row.state !== "string") return "invalid";
      const at = micros(row.last_changed);
      const previous = edges.at(-1);
      if (!Number.isFinite(at) || at > until || (previous && at < previous.at)) return "invalid";
      const state = isOccupancyRecordedState(source.entity.domain, row.state) || row.state === "unavailable" ? row.state : "unknown-state";
      if (previous?.at === at) {
        if (previous.state !== state) previous.state = "ambiguous";
      } else {
        edges.push({ at, state });
      }
    }
    logs.set(id, edges);
  }
  return logs;
}

const known = (state: State | undefined): state is OccupancyRecordedState =>
  state === "on" || state === "off" || state === "active" || state === "idle" || state === "paused";
type TimerSummary = Extract<ThirdOccupancySignal, { kind: "timer" }>;
const timerSummary = (): TimerSummary => ({ kind: "timer", activeMs: 0, idleMs: 0, pausedMs: 0, unknownMs: 0 });

function addTimerDuration(summary: TimerSummary, timer: State | undefined, durationMs: number) {
  if (timer === "active" || timer === "idle" || timer === "paused") summary[`${timer}Ms`] += durationMs;
  else summary.unknownMs += durationMs;
}

export function observeRoomOccupancy(
  body: unknown,
  signals: readonly Signal[],
  fromMs: number,
  untilMs: number,
  exclusion?: { fromMs: number; untilMs: number },
): RoomOccupancyObservation {
  const from = fromMs * 1000;
  const until = untilMs * 1000;
  const series = readSeries(body, signals, until);
  if (series === "invalid") return { kind: "history-unavailable" };
  if (series === "limited") return { kind: "history-limited" };
  if (series.size === 0) return { kind: "no-history" };

  const current: Partial<Record<RoomOccupancySignal, State>> = {};
  const ticks = new Map<number, { key: RoomOccupancySignal; state: State }[]>();
  const issues: OccupancyHistoryIssue[] = [];
  const issue = (signal: RoomOccupancySignal, reason: OccupancyHistoryIssue["reason"]) => {
    if (!issues.some((item) => item.signal === signal && item.reason === reason)) issues.push({ signal, reason });
  };
  const addTick = (at: number, key: RoomOccupancySignal, state: State) => {
    const batch = ticks.get(at) ?? [];
    batch.push({ key, state });
    ticks.set(at, batch);
  };

  for (const { key, entity } of signals) {
    const edges = series.get(entity.entityId);
    if (!edges?.length) {
      issue(key, "no-history");
      continue;
    }
    const initial = edges.findLast(({ at }) => at <= from);
    if (initial) current[key] = initial.state;
    else issue(key, "no-start-state");
    for (const { at, state } of edges) {
      if (at > from) addTick(at, key, state);
    }

    // A later current state is outside the window. An in-window state that
    // disagrees with Recorder leaves the span since its last event uncertain.
    const liveAt = micros(entity.lastChanged);
    const last = edges[edges.length - 1];
    if (
      last.at < until &&
      known(last.state) &&
      ((liveAt <= until && (liveAt > last.at || entity.state !== last.state)) || (!Number.isFinite(liveAt) && entity.state !== last.state))
    ) {
      if (last.at <= from) current[key] = "recorder-gap";
      else addTick(last.at, key, "recorder-gap");
    }
  }

  let pairKnownMs = 0;
  let occupiedMs = 0;
  let motionOnMs = 0;
  let motionClearMs = 0;
  let longestClear: OccupancyInterval | null = null;
  let longestDurationMs = 0;
  let clearSince: number | null = null;
  const thirdSource = signals.find(({ key }) => key === "third");
  const third: ThirdOccupancySignal | null = thirdSource
    ? thirdSource.entity.domain === "timer"
      ? timerSummary()
      : { kind: "binary", onMs: 0, offMs: 0, unknownMs: 0, occupancyOffWhileOnMs: 0, jointKnownMs: 0 }
    : null;
  const timer = signals.some(({ key }) => key === "timer") ? timerSummary() : null;
  const patterns = third ? occupancyPatterns(third.kind === "binary", third.kind === "timer" || Boolean(timer)) : null;
  const excluded = exclusion && { from: exclusion.fromMs * 1000, until: exclusion.untilMs * 1000 };
  if (excluded) {
    if (!ticks.has(excluded.from)) ticks.set(excluded.from, []);
    if (!ticks.has(excluded.until)) ticks.set(excluded.until, []);
  }
  let since = from;
  if (!ticks.has(until)) ticks.set(until, []);
  for (const [at, batch] of [...ticks].sort(([a], [b]) => a - b)) {
    if (excluded && since >= excluded.from && since < excluded.until) {
      // Real Recorder rows still update the baseline for the next included span.
      for (const { key, state } of batch) current[key] = state;
      since = at;
      continue;
    }
    const durationMs = (at - since) / 1000;
    for (const { key } of signals) {
      const state = current[key];
      if (state && !known(state)) issue(key, state);
    }
    const { occupancy, motion } = current;
    const binary = third?.kind === "binary" ? current.third : undefined;
    const hold = third?.kind === "timer" ? current.third : current.timer;
    patterns?.interval(since, at, { occupancy, motion, binary, timer: hold });
    if (known(occupancy) && known(motion)) pairKnownMs += durationMs;
    if (third?.kind === "binary" && known(occupancy) && known(current.third)) {
      third.jointKnownMs += durationMs;
      if (occupancy === "off" && current.third === "on") third.occupancyOffWhileOnMs += durationMs;
    }
    if (occupancy === "on") {
      occupiedMs += durationMs;
      if (motion === "on") motionOnMs += durationMs;
    }
    if (occupancy === "on" && motion === "off") {
      motionClearMs += durationMs;
      clearSince ??= since;
      const duration = (at - clearSince) / 1000;
      if (duration > longestDurationMs) {
        longestDurationMs = duration;
        longestClear = { from: recorderTimestamp(clearSince), until: recorderTimestamp(at), durationMs: duration };
      }
      if (third?.kind === "binary") third[current.third === "on" ? "onMs" : current.third === "off" ? "offMs" : "unknownMs"] += durationMs;
      if (third?.kind === "timer") addTimerDuration(third, hold, durationMs);
      if (timer) addTimerDuration(timer, hold, durationMs);
    } else {
      clearSince = null;
    }
    for (const { key, state } of batch) current[key] = state;
    if (at === excluded?.from) {
      clearSince = null;
      patterns?.gap(at);
    } else if (at < until && third?.kind === "binary") {
      patterns?.transition(at, occupancy, binary, current.occupancy, current.third);
    }
    since = at;
  }

  return {
    kind: "observed",
    pairKnownMs,
    occupiedMs,
    motionOnMs,
    motionClearMs,
    longestClear,
    third,
    ...(timer && { timer }),
    ...(patterns && { patterns: patterns.finish(until) }),
    issues,
  };
}
