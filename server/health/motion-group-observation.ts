import {
  MOTION_HISTORY_SETTLE_MS,
  type HistoryIssue,
  type MotionExample,
  type MotionExampleKind,
  type MotionGroupObservationResponse,
} from "../../shared/motion-group-observation.ts";

type Observation = Extract<MotionGroupObservationResponse, { ok: true }>["observation"];
type State = "on" | "off" | "unknown" | "unavailable";
type Edge = { at: number; state: State };
const MAX_HISTORY_ROWS = 2000;
const STATES = new Set(["on", "off", "unknown", "unavailable"]);
const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const stamp = (at: number) => new Date(at).toISOString();

function historyTime(value: unknown): number {
  if (typeof value !== "string" || value.length > 40 || !/T\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  // Home Assistant preserves microseconds. Keep distinct events in order even
  // when their displayed local times or integer milliseconds coincide.
  const subMs = Number(/\.(\d{3})(\d{1,3})/.exec(value)?.[2]?.padEnd(3, "0") ?? 0) / 1000;
  return Date.parse(value) + subMs;
}

function parseHistory(body: unknown, ids: string[], until: number) {
  if (!Array.isArray(body) || body.length > ids.length) return "invalid";
  const series = new Map<string, Edge[]>();
  let total = 0;
  for (const list of body) {
    if (!Array.isArray(list)) return "invalid";
    total += list.length;
    if (total > MAX_HISTORY_ROWS) return "limited";
    if (!list.length) continue;
    // Minimal REST history carries the ID on the first row.
    const id = record(list[0])?.entity_id;
    if (typeof id !== "string" || !ids.includes(id) || series.has(id)) return "invalid";
    const edges: Edge[] = [];
    let lastAt = -Infinity;
    for (const raw of list) {
      const row = record(raw);
      if (!row || (row.entity_id !== undefined && row.entity_id !== id) || typeof row.state !== "string" || !STATES.has(row.state)) return "invalid";
      const at = historyTime(row.last_changed);
      const previous = edges.at(-1);
      if (!Number.isFinite(at) || at > until || at < lastAt || (at === lastAt && row.state !== previous?.state)) return "invalid";
      lastAt = at;
      if (row.state !== previous?.state) edges.push({ at, state: row.state as State });
    }
    series.set(id, edges);
  }
  return series;
}

export function observeMotionGroup(body: unknown, [groupId, ...memberIds]: string[], from: number, until: number): Observation {
  const ids = [groupId, ...memberIds];
  const series = parseHistory(body, ids, until);
  if (series === "invalid") return { kind: "history-unavailable" };
  if (series === "limited") return { kind: "history-limited" };
  if (series.size === 0) return { kind: "no-history" };

  const issues: HistoryIssue[] = [];
  const initial = new Map<string, State>();
  const changes = new Map<string, Edge[]>();
  for (const entityId of ids) {
    const edges = series.get(entityId);
    if (!edges?.length) {
      issues.push({ entityId, reason: "no-history" });
      continue;
    }
    const start = edges.findLast((edge) => edge.at <= from);
    const later = edges.filter((edge) => edge.at > from);
    if (!start) issues.push({ entityId, reason: "no-start-state" });
    const gap = [start, ...later].find((edge) => edge?.state === "unavailable" || edge?.state === "unknown");
    if (gap) issues.push({ entityId, reason: gap.state === "unavailable" ? "unavailable" : "unknown-state" });
    if (start) initial.set(entityId, start.state);
    changes.set(entityId, later);
  }
  if (issues.length) return { kind: "history-incomplete", issues };

  const groupChanges = changes.get(groupId)!;
  const activations = groupChanges.filter(({ state }) => state === "on");
  const deactivations = groupChanges.filter(({ state }) => state === "off");
  const ticks = new Map<number, { id: string; state: State }[]>();
  const members = memberIds.map((entityId) => {
    const log = changes.get(entityId)!;
    for (const { at, state } of log) {
      const batch = ticks.get(at) ?? [];
      batch.push({ id: entityId, state });
      ticks.set(at, batch);
    }
    return { entityId, detections: log.filter(({ state }) => state === "on").length, onAtStart: initial.get(entityId) === "on" };
  });

  const lastExample = new Map<MotionExampleKind, MotionExample>();
  const current = new Map(initial);
  const timeline = [...ticks].sort(([a], [b]) => a - b);
  let nextGroup = 0;
  for (const [index, [at, batch]] of timeline.entries()) {
    while (nextGroup < groupChanges.length && groupChanges[nextGroup].at < at) nextGroup += 1;
    for (const { id, state } of batch) current.set(id, state);
    if (batch.length !== 1) continue;

    const [{ id, state }] = batch;
    const activeCount = memberIds.filter((member) => current.get(member) === "on").length;
    const groupBefore = groupChanges[nextGroup - 1]?.state ?? initial.get(groupId);
    const next = groupChanges[nextGroup];
    const nextInputAt = timeline[index + 1]?.[0] ?? Infinity;
    const checkedUntil = at + MOTION_HISTORY_SETTLE_MS;
    const settled = checkedUntil < nextInputAt && checkedUntil <= until;
    const groupResponse = next && next.at < nextInputAt && next.at <= checkedUntil ? next : undefined;
    const bothModes = activeCount === 0 ? "off" : activeCount === memberIds.length ? "on" : undefined;
    const remember = (kind: MotionExampleKind, groupAt?: number) =>
      lastExample.set(kind, { kind, memberId: id, memberAt: stamp(at), ...(groupAt === undefined ? {} : { groupAt: stamp(groupAt) }) });

    if (state === "on" && activeCount === 1 && groupBefore === "off" && groupResponse?.state === "on") {
      remember("solo-followed", groupResponse.at);
    } else if (state === "on" && activeCount > 1 && groupBefore === "on" && !groupResponse) {
      remember("overlap");
    } else if (settled && !groupResponse && bothModes && bothModes !== groupBefore) {
      remember(bothModes === "on" ? "review-on" : "review-off");
    } else if (settled && !groupResponse && state === "on" && activeCount === 1 && groupBefore === "off") {
      remember("mixed-inputs");
    }
  }

  const lastOn = activations.at(-1);
  const lastOff = deactivations.at(-1);
  return {
    kind: "observed",
    members,
    group: {
      on: activations.length,
      off: deactivations.length,
      lastOn: lastOn ? stamp(lastOn.at) : null,
      lastOff: lastOff ? stamp(lastOff.at) : null,
    },
    examples: [...lastExample.values()].sort((a, b) => b.memberAt.localeCompare(a.memberAt)),
  };
}
