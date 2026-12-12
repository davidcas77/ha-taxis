import { useMemo, useRef, useState } from "react";

import { isMotionGroup } from "../../shared/motion-group-observation.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import {
  ROOM_OCCUPANCY_HOURS,
  isOccupancyRecordedState,
  roomOccupancyRelation,
  type RoomOccupancyHours,
  type RoomOccupancyResponse,
  type RoomOccupancySignal,
  type SignalRelation,
} from "../../shared/room-occupancy.ts";
import type { AreaNode, EntityItem, Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { OccupancyComparison } from "./room-occupancy-comparison.tsx";
import type { Route } from "./route.ts";
import { Button, inputClass } from "./ui.tsx";

const LABELS: Record<RoomOccupancySignal, string> = {
  occupancy: "Occupancy helper",
  motion: "Motion sensor or group",
  third: "Third signal or hold timer (optional)",
  timer: "Hold timer (optional)",
};
const SIGNALS: readonly RoomOccupancySignal[] = ["occupancy", "motion", "third", "timer"];
const OPTIONS: Record<SignalRelation, string> = {
  assigned: "Assigned to this room",
  "room-members": "Groups with all reported inputs in this room",
  unassigned: "Unassigned signals · confirm the source",
};
const RULE_INPUTS: Record<RoomOccupancySignal, string> = {
  occupancy: "occupied_entity",
  motion: "starts_entities",
  third: "holds_entities",
  timer: "hold_timer",
};
const EMPTY_SIGNALS = { occupancy: "", motion: "", third: "", timer: "" };
const available = (entity: EntityItem) => isOccupancyRecordedState(entity.domain, entity.state);
const optional = (key: RoomOccupancySignal) => key === "third" || key === "timer";

type Values = Record<RoomOccupancySignal, string>;
type Eligible = Record<RoomOccupancySignal, { entity: EntityItem; relation: SignalRelation }[]>;

function eligibleSignals(h: Hierarchy, areaId: string): Eligible {
  const sorted = Object.values(h.entities).sort((a, b) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId));
  const result: Eligible = { occupancy: [], motion: [], third: [], timer: [] };
  for (const entity of sorted) {
    for (const key of SIGNALS) {
      const relation = roomOccupancyRelation(h, areaId, entity, key);
      if (relation) result[key].push({ entity, relation });
    }
  }
  return result;
}

function suggestSignals(h: Hierarchy, eligible: Eligible, values: Values, ruleInputs: Record<string, unknown> | undefined): Values {
  const next = { ...values };
  for (const key of SIGNALS) {
    if (next[key] || (key === "timer" && next.third.startsWith("timer."))) continue;
    const ids = ruleInputs?.[RULE_INPUTS[key]];
    const choices = eligible[key].filter(
      ({ entity }) => available(entity) && !Object.values(next).includes(entity.entityId) && (key !== "third" || entity.domain === "binary_sensor"),
    );
    const usedByRule = choices.filter(({ entity }) => (Array.isArray(ids) ? ids.includes(entity.entityId) : ids === entity.entityId));
    if (usedByRule.length === 1) {
      next[key] = usedByRule[0].entity.entityId;
      continue;
    }
    if (usedByRule.length > 1 || (key !== "motion" && key !== "third")) continue;
    const local = choices.filter(
      ({ entity, relation }) =>
        relation !== "unassigned" &&
        (key === "motion" ? entity.role === "motion" || isMotionGroup(entity, h) : entity.role === "presence" && entity.platform !== "template"),
    );
    if (local.length === 1) next[key] = local[0].entity.entityId;
  }
  return next;
}

export function RoomOccupancyReview({
  h,
  room,
  go,
  ruleInputs,
  changesVersion,
}: {
  h: Hierarchy;
  room: AreaNode;
  go: (route: Route) => void;
  ruleInputs: Record<string, unknown> | undefined;
  changesVersion: string;
}) {
  const [values, setValues] = useState<Values>(EMPTY_SIGNALS);
  const [hours, setHours] = useState<RoomOccupancyHours>(8);
  const [revision, setRevision] = useState(0);
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState<{ key: string; response: RoomOccupancyResponse } | null>(null);
  const pending = useRef(false);
  const eligible = useMemo(() => eligibleSignals(h, room.id), [h, room.id]);
  const suggestions = useMemo(() => suggestSignals(h, eligible, values, ruleInputs), [h, eligible, values, ruleInputs]);
  const canPrefill = SIGNALS.some((key) => suggestions[key] !== values[key]);
  const fromTimerSlot = !values.third && Boolean(values.timer);
  const thirdIsTimer = values.third.startsWith("timer.");
  const key = JSON.stringify([room.id, h.fetchedAt, changesVersion, revision]);
  const response = result?.key === key ? result.response : null;

  const candidate = (key: RoomOccupancySignal) => eligible[key].find(({ entity }) => entity.entityId === values[key])?.entity;
  const names = (key: RoomOccupancySignal) => candidate(key === "third" && fromTimerSlot ? "timer" : key)?.name ?? LABELS[key];
  const options = (key: RoomOccupancySignal) => {
    const groups: Record<SignalRelation, EntityItem[]> = { assigned: [], "room-members": [], unassigned: [] };
    const nameCounts = new Map<string, number>();
    for (const { entity, relation } of eligible[key]) {
      groups[relation].push(entity);
      nameCounts.set(entity.name, (nameCounts.get(entity.name) ?? 0) + 1);
    }
    return Object.entries(groups).flatMap(([relation, entries]) =>
      entries.length
        ? [
            <optgroup key={relation} label={OPTIONS[relation as SignalRelation]}>
              {entries.map((entity) => (
                <option
                  key={entity.entityId}
                  value={entity.entityId}
                  title={entity.entityId}
                  disabled={
                    SIGNALS.some((other) => other !== key && values[other] === entity.entityId) ||
                    (key === "third" && Boolean(values.timer) && entity.domain === "timer")
                  }
                >
                  {entity.name}
                  {(nameCounts.get(entity.name) ?? 0) > 1 ? " · " + entity.entityId : ""}
                  {!available(entity) ? " · current state unavailable" : ""}
                </option>
              ))}
            </optgroup>,
          ]
        : [],
    );
  };

  const valid = SIGNALS.every((key) => (optional(key) && !values[key]) || candidate(key)) && !(thirdIsTimer && values.timer);
  const changed = () => setRevision((value) => value + 1);
  const select = (key: RoomOccupancySignal, id: string) => {
    setValues((previous) => ({ ...previous, [key]: id }));
    changed();
  };
  const read = async () => {
    if (!valid || pending.current) return;
    pending.current = true;
    setReading(true);
    setResult(null);
    const response = await api.roomOccupancyHistory(room.id, hours, {
      occupancy: values.occupancy,
      motion: values.motion,
      third: values.third || values.timer,
      timer: values.third ? values.timer : undefined,
    });
    setResult({ key, response });
    setReading(false);
    pending.current = false;
  };
  const helper = candidate("occupancy");
  return (
    <details className="min-w-0 rounded-lg border border-line bg-surface p-3">
      <summary className="cursor-pointer rounded text-sm font-semibold">Compare occupancy signals</summary>
      <div className="mt-2 grid gap-2 text-sm wrap-anywhere">
        <p className="text-muted">See when the occupancy helper overlaps with motion, a presence or activity signal, and a hold timer.</p>
        {canPrefill && (
          <Button
            tone="ghost"
            className="min-h-9 justify-self-start"
            onClick={() => {
              setValues(suggestions);
              changed();
            }}
          >
            Fill known room signals
          </Button>
        )}
        <fieldset aria-label="Signals to compare" className="grid min-w-0 gap-2 sm:grid-cols-2">
          {SIGNALS.map((key) => (
            <div key={key} className="grid min-w-0 content-start gap-1 text-xs text-muted">
              <label className="grid min-w-0 gap-1">
                {LABELS[key]}
                <select
                  aria-label={LABELS[key]}
                  value={values[key]}
                  disabled={key === "timer" && thirdIsTimer}
                  onChange={(event) => select(key, event.target.value)}
                  className={inputClass}
                >
                  <option value="">
                    {key === "third"
                      ? "No third signal"
                      : key === "timer"
                        ? thirdIsTimer
                          ? "Timer selected above"
                          : "No additional timer"
                        : "Choose a signal"}
                  </option>
                  {values[key] && !candidate(key) && (
                    <option value={values[key]} disabled>
                      Selected signal is no longer available
                    </option>
                  )}
                  {options(key)}
                </select>
              </label>
              {values[key] && <code className="wrap-anywhere text-[11px]">{values[key]}</code>}
            </div>
          ))}
        </fieldset>
        {fromTimerSlot && <p className="text-xs text-muted">Select an activity signal in the third field to compare all four.</p>}
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 gap-1 text-xs text-muted">
            Recorder window
            <select
              aria-label="Recorder window"
              value={hours}
              onChange={(event) => {
                const span = ROOM_OCCUPANCY_HOURS.find((item) => String(item) === event.target.value);
                if (span) {
                  setHours(span);
                  changed();
                }
              }}
              className={inputClass}
            >
              {ROOM_OCCUPANCY_HOURS.map((span) => (
                <option key={span} value={span}>
                  {span === 168 ? "Past 7 days" : span === 1 ? "Past 1 hour" : "Past " + span + " hours"}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" className="min-h-9" onClick={() => void read()} disabled={reading || !valid}>
            {reading ? "Reading recorder history…" : "Compare recorded states"}
          </Button>
        </div>
        <div aria-live="polite">
          {valid && response && <OccupancyComparison response={response} name={names} />}
          {valid && result && !response && <p className="text-xs text-muted">The selection or room evidence changed. Run the comparison again.</p>}
        </div>
        {valid && helper && response?.ok && response.observation.kind === "observed" && (
          <button
            type="button"
            className="justify-self-start text-sm text-accent hover:underline"
            onClick={() => go({ page: "organize", type: organizeEntityType(helper), id: helper.entityId })}
          >
            Inspect occupancy helper
          </button>
        )}
      </div>
    </details>
  );
}
