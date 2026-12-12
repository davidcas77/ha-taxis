import { MAX_FLOOR_PLAN_LINK_INTERRUPTION_SUMMARIES, type FloorPlanLinkInterruptions } from "../../shared/floor-plan-link-history.ts";
import { isoWithMicros } from "../ha/recorder-time.ts";

export type FloorPlanUnavailability = { entityId: string; areaId: string; at: number };

const WINDOW_MICROS = 120_000_000;
const MIN_CHANNELS = 3;
const MIN_AREAS = 2;

function updateCount(counts: Map<string, number>, key: string, delta: number) {
  const count = (counts.get(key) ?? 0) + delta;
  if (count) counts.set(key, count);
  else counts.delete(key);
}

export function summarizeFloorPlanInterruptions(events: readonly FloorPlanUnavailability[]): FloorPlanLinkInterruptions {
  const sorted = [...events].sort((a, b) => a.at - b.at);
  const channels = new Map<string, number>();
  const areas = new Map<string, number>();
  const recent: FloorPlanLinkInterruptions["recent"] = [];
  let total = 0;
  let left = 0;
  let right = 0;

  while (left < sorted.length) {
    const anchor = sorted[left].at;
    while (right < sorted.length && sorted[right].at - anchor <= WINDOW_MICROS) {
      const { entityId, areaId } = sorted[right++];
      updateCount(channels, entityId, 1);
      updateCount(areas, areaId, 1);
    }
    if (channels.size >= MIN_CHANNELS && areas.size >= MIN_AREAS) {
      total++;
      recent.push({ at: isoWithMicros(anchor), channelCount: channels.size, areaCount: areas.size });
      if (recent.length > MAX_FLOOR_PLAN_LINK_INTERRUPTION_SUMMARIES) recent.shift();
      // Events already counted in this window cannot extend it or seed another one.
      left = right;
      channels.clear();
      areas.clear();
    } else {
      const { entityId, areaId } = sorted[left++];
      updateCount(channels, entityId, -1);
      updateCount(areas, areaId, -1);
    }
  }
  return { total, recent: recent.reverse() };
}
