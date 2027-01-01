import { isObj } from "../../shared/health/automation-scan.ts";
import {
  MAX_ROOM_WALKTHROUGH_CHANGES,
  type RoomWalkthroughChange,
  type RoomWalkthroughChannel,
  type RoomWalkthroughKind,
  type RoomWalkthroughObservation,
  type RoomWalkthroughValue,
} from "../../shared/room-walkthrough.ts";
import type { EntityItem } from "../../shared/types.ts";
import { isoWithMicros, recorderMicros } from "../ha/recorder-time.ts";

export type RoomWalkthroughSelection = {
  kind: RoomWalkthroughKind;
  entity: Pick<EntityItem, "entityId" | "deviceClass" | "state" | "unit" | "lastChanged">;
};

type Row = {
  at: number;
  changedAt: number;
  value: RoomWalkthroughValue | null;
  recorded: string | null;
  unavailable: "unknown" | "unavailable" | null;
};
type OnUnavailable = (entityId: string, atMicros: number) => void;
const MAX_ROWS = 1500;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function stateValue(kind: RoomWalkthroughKind, state: unknown, unit: unknown) {
  if (kind !== "illuminance") return state === "on" || state === "off" ? state : null;
  if (unit !== "lx" || typeof state !== "string" || state.length > 64 || !DECIMAL.test(state)) return null;
  const value = Number(state);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function readLogs(body: unknown, selections: ReadonlyMap<string, RoomWalkthroughSelection>, until: number) {
  if (!Array.isArray(body) || body.length > selections.size) return "invalid";
  const logs = new Map<string, Row[]>();
  let rowCount = 0;
  for (const log of body) {
    if (!Array.isArray(log)) return "invalid";
    rowCount += log.length;
    if (rowCount > MAX_ROWS) return "limited";
    if (!log.length) continue;
    const id = isObj(log[0]) ? log[0].entity_id : null;
    const selection = typeof id === "string" ? selections.get(id) : undefined;
    if (typeof id !== "string" || !selection || logs.has(id)) return "invalid";

    const rows: Row[] = [];
    for (const raw of log as unknown[]) {
      if (!isObj(raw) || raw.entity_id !== id) return "invalid";
      const at = recorderMicros(raw.last_updated ?? raw.last_changed);
      const changedAt = recorderMicros(raw.last_changed);
      const previous = rows.at(-1);
      if (!Number.isFinite(at) || at > until || (previous && at < previous.at)) return "invalid";
      const attrs = isObj(raw.attributes) ? raw.attributes : {};
      const wrongClass = attrs.device_class != null && attrs.device_class !== selection.entity.deviceClass;
      const reliable = Number.isFinite(changedAt) && changedAt <= at && !attrs.restored && !Array.isArray(attrs.entity_id) && !wrongClass;
      const value = reliable ? stateValue(selection.kind, raw.state, attrs.unit_of_measurement) : null;
      const recorded = value !== null && typeof raw.state === "string" ? raw.state : null;
      const unavailable = reliable && (raw.state === "unknown" || raw.state === "unavailable") ? raw.state : null;
      if (previous?.at !== at) rows.push({ at, changedAt, value, recorded, unavailable });
      else if (previous.changedAt !== changedAt || previous.recorded !== recorded) {
        previous.value = null;
        previous.recorded = null;
        previous.changedAt = NaN;
        previous.unavailable = null;
      } else if (previous.unavailable !== unavailable) previous.unavailable = null;
    }
    logs.set(id, rows);
  }
  return logs;
}

function gapStart(previous: Row | undefined, row: Row): number | null {
  if (!previous || previous.value === null || !Number.isFinite(row.changedAt)) return null;
  // An exact lux update can have the same number in a new string format.
  // Compare the stored strings for gaps and the interpreted values for changes.
  if (row.recorded === previous.recorded) return row.changedAt > previous.at ? previous.at + 1 : null;
  if (row.value !== null && row.changedAt <= previous.at) return previous.at + 1;
  return row.changedAt > previous.at && row.changedAt < row.at ? row.changedAt : null;
}

function liveGapStart(rows: readonly Row[], liveAt: number, live: RoomWalkthroughValue | null, until: number): number | null {
  const last = rows.at(-1);
  if (!last || !Number.isFinite(liveAt) || liveAt > until) return null;
  const lastChange = Number.isFinite(last.changedAt) && last.changedAt <= last.at ? last.changedAt : last.at;
  if (liveAt < lastChange) return null;
  if (liveAt === lastChange) return last.value !== live ? liveAt : null;
  // A later attribute update can still describe a state that changed before
  // the live timestamp. A newer live change proves a gap, never a transition.
  const prior = rows.findLast((row) => row.at < liveAt);
  return prior && prior.value !== null && prior.value === live ? prior.at + 1 : liveAt;
}

function channel(
  rows: readonly Row[],
  selection: RoomWalkthroughSelection,
  from: number,
  until: number,
  onUnavailable?: OnUnavailable,
): RoomWalkthroughChannel {
  const { kind, entity } = selection;
  const currentValue = stateValue(kind, entity.state, entity.unit);
  const liveAt = recorderMicros(entity.lastChanged);
  const endOfEvidence = Math.max(from, liveGapStart(rows, liveAt, currentValue, until) ?? until);
  const recent: RoomWalkthroughChange[] = [];
  let totalChanges = 0;
  let known = 0;
  let previous = rows.findLast((row) => row.at <= from);
  let at = from;
  let value = previous?.value ?? null;
  const advance = (end: number, next: RoomWalkthroughValue | null) => {
    if (value !== null) known += end - at;
    at = end;
    value = next;
  };

  for (const row of rows) {
    if (row.at <= from) continue;
    const gap = gapStart(previous, row);
    if (gap !== null && gap < Math.min(row.at, endOfEvidence)) advance(Math.max(at, gap), null);
    if (row.at >= endOfEvidence) break;
    if (gap === null && row.changedAt === row.at && value !== null) {
      if (row.unavailable) onUnavailable?.(entity.entityId, row.at);
      if (row.value !== null && value !== row.value) {
        totalChanges++;
        recent.push({ at: isoWithMicros(row.at), from: value, to: row.value });
        if (recent.length > MAX_ROOM_WALKTHROUGH_CHANGES) recent.shift();
      }
    }
    advance(row.at, row.value);
    previous = row;
  }
  advance(endOfEvidence, null);
  return {
    entityId: entity.entityId,
    kind,
    status: totalChanges ? "changed" : known ? "no-change" : "no-reliable-history",
    totalChanges,
    changes: recent.reverse(),
    knownMs: known / 1000,
    hasGaps: known < until - from,
    currentUnavailable: currentValue === null,
  };
}

export function observeRoomWalkthrough(
  body: unknown,
  selected: readonly RoomWalkthroughSelection[],
  fromMs: number,
  untilMs: number,
  onUnavailable?: OnUnavailable,
): RoomWalkthroughObservation {
  const selections = new Map(selected.map((selection) => [selection.entity.entityId, selection]));
  const from = fromMs * 1000;
  const until = untilMs * 1000;
  const logs = readLogs(body, selections, until);
  if (logs === "invalid") return { kind: "history-unavailable" };
  if (logs === "limited") return { kind: "history-limited" };
  return {
    kind: "observed",
    channels: selected.map((selection) => channel(logs.get(selection.entity.entityId) ?? [], selection, from, until, onUnavailable)),
  };
}
