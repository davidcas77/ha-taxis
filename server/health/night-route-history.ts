import { isObj } from "../../shared/health/automation-scan.ts";
import {
  NIGHT_ROUTE_STRIP_FOLLOW_SECONDS,
  type NightRouteEntry,
  type NightRouteHistoryObservation,
  type NightRouteHistoryRequest,
  type NightRouteHistorySignal,
  type NightRoutePolicyCounts,
  type NightRouteStripAfter,
} from "../../shared/night-route-history.ts";
import { NIGHT_ROUTE_REPORT_SECONDS } from "../../shared/night-route-review.ts";
import type { EntityItem } from "../../shared/types.ts";
import { isoWithMicros, recorderMicros } from "../ha/recorder-time.ts";

type Signal = NightRouteHistorySignal;
type LiveSignals = Record<Signal, Pick<EntityItem, "entityId" | "state" | "unit" | "lastChanged" | "lastReported">>;
type Value = "on" | "off" | "above_horizon" | "below_horizon" | number | null;
type Edge = { at: number; changedAt: number; value: Value };
type Batch = Partial<Record<Signal, Edge>>;
type Observed = Extract<NightRouteHistoryObservation, { kind: "observed" }>;
type Contact = { since: number; wait: "ready" | "used" | "ambiguous" | null };
const signals: Signal[] = ["contact", "motion", "illuminance", "strip", "main", "pause", "sun"];
const MAX_ROWS = 6000;
const RECENT_MICROS = NIGHT_ROUTE_REPORT_SECONDS * 1_000_000;
const STRIP_MICROS = NIGHT_ROUTE_STRIP_FOLLOW_SECONDS * 1_000_000;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function valueFor(signal: Signal, state: unknown, unit?: unknown, deviceClass?: unknown): Value {
  if (signal === "sun") return state === "below_horizon" || state === "above_horizon" ? state : null;
  if (signal !== "illuminance") return state === "on" || state === "off" ? state : null;
  if (unit !== "lx" || (deviceClass !== undefined && deviceClass !== "illuminance") || typeof state !== "string" || state.length > 64 || !DECIMAL.test(state))
    return null;
  const lux = Number(state);
  return Number.isFinite(lux) && lux >= 0 ? lux : null;
}

function readSeries(body: unknown, live: LiveSignals, until: number) {
  if (!Array.isArray(body) || body.length > signals.length) return "invalid";
  const series = new Map<Signal, Edge[]>();
  let count = 0;
  for (const log of body) {
    if (!Array.isArray(log)) return "invalid";
    count += log.length;
    if (count > MAX_ROWS) return "limited";
    if (!log.length) continue;
    const source = isObj(log[0]) ? log[0].entity_id : null;
    const key = signals.find((signal) => live[signal].entityId === source);
    if (!key || series.has(key)) return "invalid";
    const edges: Edge[] = [];
    for (const row of log as unknown[]) {
      if (!isObj(row) || row.entity_id !== source) return "invalid";
      const at = recorderMicros(row.last_updated ?? row.last_changed);
      const changed = recorderMicros(row.last_changed);
      const prev = edges.at(-1);
      if (!Number.isFinite(at) || at > until || (prev && at < prev.at)) return "invalid";
      const attrs = isObj(row.attributes) ? row.attributes : {};
      const edge = {
        at,
        changedAt: changed,
        value: Number.isFinite(changed) && changed <= at ? valueFor(key, row.state, attrs.unit_of_measurement, attrs.device_class) : null,
      };
      if (prev?.at !== at) edges.push(edge);
      else if (prev.value !== edge.value || prev.changedAt !== edge.changedAt) {
        prev.value = null;
        prev.changedAt = NaN;
      }
    }
    series.set(key, edges);
  }
  return series;
}

function currentEvidenceMissing(key: Signal, live: LiveSignals[Signal], now: number, open: Value): boolean {
  const state = valueFor(key, live.state, live.unit);
  if (state === null) return true;
  if ((key === "motion" || key === "contact") && !Number.isFinite(recorderMicros(live.lastChanged))) return true;
  if (key !== "illuminance" && !(key === "contact" && state === open)) return false;
  const reported = recorderMicros(live.lastReported);
  return !Number.isFinite(reported) || now < reported || now - reported > RECENT_MICROS;
}

function inferredGapStart(previous: Edge | undefined, next: Edge): number | null {
  if (!previous || previous.value === null || !Number.isFinite(next.changedAt)) return null;
  if (next.value === previous.value) return next.changedAt > previous.at ? previous.at + 1 : null;
  if (next.value !== null && next.changedAt <= previous.at) return previous.at + 1;
  // A later row can expose an earlier change without recording what happened
  // at that time. Keep the prior value before that change, then resume at the row.
  return next.changedAt > previous.at && next.changedAt < next.at ? next.changedAt : null;
}

function collectTimeline(series: Map<Signal, Edge[]>, live: LiveSignals, from: number, until: number, evidence: Observed) {
  const initial: Batch = {};
  const batches = new Map<number, Batch>();
  const incomplete = new Set<Signal>();
  const append = (key: Signal, edge: Edge) => {
    const batch = batches.get(edge.at) ?? {};
    batch[key] = edge;
    batches.set(edge.at, batch);
  };
  for (const key of signals) {
    const edges = series.get(key) ?? [];
    const start = edges.findLast(({ at }) => at <= from);
    if (start?.value == null && !edges.some(({ at, value }) => at > from && at < until && value !== null)) evidence.missingSignals.push(key);
    if (start) initial[key] = start;
    if (start?.value == null) incomplete.add(key);
    let previous = start;
    for (const edge of edges) {
      if (edge.at <= from) continue;
      if (edge.at < until && edge.value === null) incomplete.add(key);
      const gapStart = inferredGapStart(previous, edge);
      if (gapStart !== null && gapStart < edge.at) {
        incomplete.add(key);
        const at = Math.max(from, gapStart);
        const gap: Edge = { at, value: null, changedAt: NaN };
        if (at === from) initial[key] = gap;
        else if (at < edge.at) append(key, gap);
      }
      append(key, edge);
      previous = edge;
    }

    const liveAt = recorderMicros(live[key].lastChanged);
    const liveState = valueFor(key, live[key].state, live[key].unit);
    const last = edges.at(-1);
    // Do not seed history from a live value. A newer in-window live change
    // without a matching row makes the remainder uncertain, preserving earlier evidence.
    if (last && liveAt <= until && (liveAt > last.at || (liveAt === last.at && liveState !== last.value))) {
      const gapAt = liveAt > last.at && liveState !== null && liveState === last.value ? last.at + 1 : liveAt;
      if (gapAt < until) incomplete.add(key);
      const gap: Edge = { at: gapAt, value: null, changedAt: NaN };
      if (gapAt <= from) initial[key] = gap;
      else append(key, gap);
    }
  }
  evidence.coverage.incompleteSignals = signals.filter((key) => incomplete.has(key));
  if (!batches.has(until)) batches.set(until, {});
  return { initial, batches: [...batches].sort(([left], [right]) => left - right) };
}

function classifyEntry(contact: Contact | null, state: Value, open: Value, at: number, windowMicros: number, tied: boolean): NightRouteEntry {
  if (state === null || tied) return "uncertain";
  if (state !== open) return "closed";
  if (!contact) return "uncertain";
  const elapsed = at - contact.since;
  if (elapsed > windowMicros) return "alreadyOpen";
  // At timeout the virtual order of wait expiry and motion is unverified.
  if (elapsed === windowMicros || contact.wait === "ambiguous" || contact.wait === null) return "uncertain";
  return contact.wait === "used" ? "consumed" : "recent";
}

function hasRecentRecordedUpdate(edge: Edge | undefined, tied: Edge | undefined, at: number, from: number): boolean {
  return Boolean(edge && !tied && edge.at > from && at - edge.at <= RECENT_MICROS);
}

function countPolicy(result: NightRoutePolicyCounts, entry: NightRouteEntry, allowAlreadyOpen: boolean, blocked: boolean, incomplete: boolean) {
  if (blocked || entry === "closed" || entry === "consumed" || (entry === "alreadyOpen" && !allowAlreadyOpen)) result.blocked++;
  else if (incomplete || entry === "uncertain") result.uncertain++;
  else result.passesRecordedChecks++;
}

type MotionEntry = { at: number; entry: NightRouteEntry; strip: Value };

function countStrip(evidence: Observed, entries: MotionEntry[], possibleMotion: number[], stripEdges: Edge[], until: number) {
  let stripIndex = 0;
  let candidateIndex = 0;
  const examples = new Map<NightRouteEntry, Observed["examples"][number]>();
  for (const { at, entry, strip } of entries) {
    while (stripIndex < stripEdges.length && stripEdges[stripIndex].at <= at) stripIndex++;
    const next = stripEdges[stripIndex];
    let stripAfter: NightRouteStripAfter = "uncertain";
    if (strip === "on") stripAfter = "alreadyOn";
    if (strip === "off") {
      if (!next || next.at > at + STRIP_MICROS) {
        if (at + STRIP_MICROS <= until) stripAfter = "remainedOff";
      } else if (next.value === "on" && next.changedAt === next.at) {
        while (candidateIndex < possibleMotion.length && possibleMotion[candidateIndex] < next.at - STRIP_MICROS) candidateIndex++;
        if (possibleMotion[candidateIndex] === at && (possibleMotion[candidateIndex + 1] ?? Infinity) > next.at) stripAfter = "turnedOn";
      }
    }
    evidence.stripAfter[stripAfter]++;
    examples.set(entry, { at: isoWithMicros(at), entry, stripAfter });
  }
  evidence.examples = [...examples.values()].sort((a, b) => recorderMicros(b.at) - recorderMicros(a.at)).slice(0, 4);
}

export function observeNightRoute(
  body: unknown,
  live: LiveSignals,
  request: Pick<NightRouteHistoryRequest, "windowSeconds" | "luxThreshold" | "contactInverted">,
  fromMs: number,
  untilMs: number,
  nowMs: number,
): NightRouteHistoryObservation {
  const from = fromMs * 1000;
  const until = untilMs * 1000;
  const series = readSeries(body, live, until);
  if (series === "invalid") return { kind: "history-unavailable" };
  if (series === "limited") return { kind: "history-limited" };
  if (!series.size) return { kind: "no-history" };
  const open = request.contactInverted ? "off" : "on";
  const policy = (): NightRoutePolicyCounts => ({ passesRecordedChecks: 0, blocked: 0, uncertain: 0 });
  const evidence: Observed = {
    kind: "observed",
    currentIssues: signals.filter((key) => currentEvidenceMissing(key, live[key], nowMs * 1000, open)),
    missingSignals: [],
    coverage: { allSignalsKnownMs: 0, windowMs: untilMs - fromMs, incompleteSignals: [] },
    motionEntries: 0,
    uncertainMotionChanges: 0,
    entry: { recent: 0, alreadyOpen: 0, closed: 0, consumed: 0, uncertain: 0 },
    horizon: { night: 0, day: 0, unknown: 0 },
    checks: { pauseOn: 0, mainOn: 0, stripOn: 0, luxBelow: 0, luxAtOrAbove: 0, luxUnknown: 0, contactReportUnknown: 0 },
    policies: { recentOnly: policy(), allowAlreadyOpen: policy() },
    stripAfter: { turnedOn: 0, remainedOff: 0, alreadyOn: 0, uncertain: 0 },
    examples: [],
  };
  const { initial: state, batches } = collectTimeline(series, live, from, until, evidence);
  const closed = request.contactInverted ? "on" : "off";
  const windowMicros = request.windowSeconds * 1_000_000;
  const entries: MotionEntry[] = [];
  const possibleMotion: number[] = [];
  const stripEdges: Edge[] = [];
  let contact: Contact | null = state.contact?.value === open ? { since: from, wait: null } : null;
  let previousAt = from;
  let allKnownMicros = 0;
  for (const [at, batch] of batches) {
    if (signals.every((key) => state[key]?.value != null)) allKnownMicros += at - previousAt;
    if (at === until) break;
    previousAt = at;
    const changed = (key: Signal) => {
      const current = state[key];
      const next = batch[key];
      return Boolean(next && (next.value !== current?.value || (current && next.changedAt > current.at)));
    };
    const previousMotion = state.motion?.value ?? null;
    const rising = changed("motion") && previousMotion === "off" && batch.motion?.value === "on" && batch.motion.changedAt === at;
    const motionUncertain =
      changed("motion") && (batch.motion?.value === null || batch.motion?.value === previousMotion || (!rising && batch.motion?.value === "on"));
    const contactChanged = changed("contact");
    if (motionUncertain) evidence.uncertainMotionChanges++;
    if (rising || motionUncertain) possibleMotion.push(at);
    if (changed("strip") && batch.strip) stripEdges.push(batch.strip);
    if (rising) {
      const entry = classifyEntry(contact, state.contact?.value ?? null, open, at, windowMicros, contactChanged);
      const value = (key: Signal) => (changed(key) ? null : (state[key]?.value ?? null));
      const sun = value("sun");
      const pause = value("pause");
      const main = value("main");
      const strip = value("strip");
      const lux = value("illuminance");
      const knownLux = typeof lux === "number" && hasRecentRecordedUpdate(state.illuminance, batch.illuminance, at, from) ? lux : null;
      const contactReportUnknown = entry === "alreadyOpen" && !hasRecentRecordedUpdate(state.contact, batch.contact, at, from);
      evidence.motionEntries++;
      evidence.entry[entry]++;
      evidence.horizon[sun === "below_horizon" ? "night" : sun === "above_horizon" ? "day" : "unknown"]++;
      if (pause === "on") evidence.checks.pauseOn++;
      if (main === "on") evidence.checks.mainOn++;
      if (strip === "on") evidence.checks.stripOn++;
      if (contactReportUnknown) evidence.checks.contactReportUnknown++;
      evidence.checks[knownLux === null ? "luxUnknown" : knownLux < request.luxThreshold ? "luxBelow" : "luxAtOrAbove"]++;
      const blocked = sun === "above_horizon" || pause === "on" || main === "on" || strip === "on" || (knownLux !== null && knownLux >= request.luxThreshold);
      const incomplete = sun === null || pause === null || main === null || strip === null || knownLux === null;
      countPolicy(evidence.policies.recentOnly, entry, false, blocked, incomplete);
      countPolicy(evidence.policies.allowAlreadyOpen, entry, true, blocked, incomplete || contactReportUnknown);
      entries.push({ at, entry, strip });
    }
    if (contactChanged) {
      const edge = batch.contact!;
      if (edge.value !== open) contact = null;
      else {
        const transition = state.contact?.value === closed && edge.changedAt === at;
        const timingUncertain = rising || motionUncertain || previousMotion === null;
        contact = { since: at, wait: transition ? (timingUncertain ? "ambiguous" : "ready") : null };
      }
    } else if (contact?.wait === "ready") {
      if (motionUncertain) contact.wait = "ambiguous";
      else if (rising) contact.wait = "used";
    }
    Object.assign(state, batch);
  }
  evidence.coverage.allSignalsKnownMs = allKnownMicros / 1000;
  countStrip(evidence, entries, possibleMotion, stripEdges, until);
  return evidence;
}
