import { useMemo } from "react";

import type { LiveStates } from "../../../shared/live.ts";
import { roomSummary, type PanelRoom } from "../../../shared/panel.ts";
import { useStates } from "./hooks.ts";
import { controlIds, roomLights } from "./model.ts";

/** Everything a room's card or heading reads, redrawn only when one of these changes. */
export function useRoom(room: PanelRoom) {
  const { ids, things } = useMemo(() => {
    const controls = controlIds([
      ...room.lights,
      ...room.climate,
      ...room.covers,
      ...room.media,
      ...room.switches,
      ...room.locks,
      ...room.vacuums,
      ...room.scenes,
    ]);
    const { occupied, temperature, humidity, openings, alerts } = room.readings;
    const readings = [...temperature, ...humidity, ...openings, ...alerts, ...(occupied ? [occupied] : [])];
    const automation = [...room.automations.map((a) => a.entityId), room.pause, room.override].filter((id): id is string => id !== null);
    return { ids: [...new Set([...controls, ...roomLights(room), ...readings, ...automation])], things: [...controls, ...readings] };
  }, [room]);
  const lookup = useStates(ids);
  return useMemo(() => {
    const states: LiveStates = {};
    for (const id of ids) {
      const state = lookup(id);
      if (state) states[id] = state;
    }
    const gone = things.length > 0 && things.every((id) => !states[id] || states[id].s === "unavailable");
    return { lookup, states, summary: roomSummary(room, states), gone };
  }, [room, ids, things, lookup]);
}
