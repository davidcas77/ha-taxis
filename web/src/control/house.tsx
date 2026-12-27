import { useMemo, useRef, useState } from "react";

import { HOUSE_MODES } from "../../../shared/house-modes.ts";
import type { LiveStates } from "../../../shared/live.ts";
import { houseSummary, type Panel, type PanelControl } from "../../../shared/panel.ts";
import { usePanel, useStates, useStatus } from "./hooks.ts";
import { alertText, unavailable, words } from "./model.ts";
import { chip, Press, tileGrid } from "./parts.tsx";
import { ControlRow, ReadingRow } from "./row.tsx";

type Fact = { key: string; label: string; ids: string[]; danger?: boolean };

/** What needs saying about the home, and its modes. */
export function House({ panel }: { panel: Panel }) {
  const { h, act } = usePanel();
  const status = useStatus();
  const [open, setOpen] = useState<string | null>(null);

  // Every entity the facts read, and what each control is called in the lists.
  const { ids, controls, rooms } = useMemo(() => {
    const controls = new Map<string, { control: PanelControl; room?: string }>();
    const rooms = new Map<string, string>();
    for (const room of panel.rooms) {
      for (const control of [...room.lights, ...room.covers, ...room.locks]) controls.set(control.entityId, { control, room: room.name });
      for (const id of [...room.readings.openings, ...room.readings.alerts]) rooms.set(id, room.name);
    }
    for (const control of panel.unplaced) controls.set(control.entityId, { control });
    // A group's lights that have no row of their own still count and switch.
    const light = (entityId: string, room?: string) => {
      const control = { entityId, name: h.entities[entityId]?.name ?? entityId, domain: "light", deviceClass: null };
      if (!controls.has(entityId)) controls.set(entityId, { control, room });
    };
    for (const room of panel.rooms) for (const id of room.targets) light(id, room.name);
    for (const id of panel.unplacedLights) light(id);
    const { people, alarms, batteries, alerts, modes } = panel.house;
    const ids = [...new Set([...controls.keys(), ...rooms.keys(), ...people, ...alarms, ...batteries, ...alerts, ...modes.map((m) => m.entityId)])];
    return { ids, controls, rooms };
  }, [panel, h]);
  const lookup = useStates(ids);
  const summary = useMemo(() => {
    const states: LiveStates = {};
    for (const id of ids) {
      const state = lookup(id);
      if (state) states[id] = state;
    }
    return houseSummary(panel, states);
  }, [panel, ids, lookup]);

  const name = (id: string) => h.entities[id]?.name ?? id;
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const home = summary.home.map(name);
  const facts: Fact[] = [
    ...summary.alerts.map((id) => ({
      key: `alert:${id}`,
      label: `${alertText(h.entities[id]?.deviceClass ?? null)}: ${rooms.get(id) ?? name(id)}`,
      ids: [id],
      danger: true,
    })),
    {
      key: "home",
      label:
        home.length > 3
          ? `${home.length} home`
          : `${home.length > 1 ? `${home.slice(0, -1).join(", ")} and ${home.at(-1)}` : home[0]} ${home.length === 1 ? "is" : "are"} home`,
      ids: summary.home,
    },
    { key: "lights", label: summary.lightsOn.length ? count(summary.lightsOn.length, "light on", "lights on") : "Lights off", ids: summary.lightsOn },
    { key: "open", label: summary.open.length === 1 ? `${name(summary.open[0])} open` : `${summary.open.length} open`, ids: summary.open },
    {
      key: "unlocked",
      label: summary.unlocked.length === 1 ? `${name(summary.unlocked[0])} unlocked` : `${summary.unlocked.length} unlocked`,
      ids: summary.unlocked,
    },
    ...panel.house.alarms
      .filter((id) => !unavailable(lookup(id)))
      .map((id) => ({ key: `alarm:${id}`, label: `${name(id)}: ${words(lookup(id)!.s).toLowerCase()}`, ids: [id] })),
    { key: "batteries", label: count(summary.lowBatteries.length, "low battery", "low batteries"), ids: summary.lowBatteries },
  ];
  // The fact whose list is open stays, so focus is never lost when it empties.
  const shown = facts.filter((f) => f.ids.length || f.key === open);

  // Rows stay once listed: something switched off doesn't vanish under the finger.
  const listed = useRef({ key: "", ids: new Set<string>() });
  const fact = shown.find((f) => f.key === open);
  if (listed.current.key !== (open ?? "")) listed.current = { key: open ?? "", ids: new Set() };
  for (const id of fact?.ids ?? []) listed.current.ids.add(id);

  return (
    <section aria-label="The house" className="flex flex-col gap-3">
      {status.loaded && (
        <div className="flex flex-wrap items-center gap-1.5">
          {shown.map((f) => (
            <button
              key={f.key}
              type="button"
              aria-expanded={open === f.key}
              className={`${chip} ${f.danger ? "border-danger bg-danger-soft font-medium text-danger" : open === f.key ? "border-accent bg-accent-soft font-medium text-accent" : "border-line bg-surface hover:bg-sunken"}`}
              onClick={() => setOpen(open === f.key ? null : f.key)}
            >
              {f.key === "home" && !f.ids.length ? "Nobody is home" : f.label}
            </button>
          ))}
          {!shown.length && <p className="py-2 text-muted">All quiet.</p>}
          {HOUSE_MODES.map((mode) => {
            const found = panel.house.modes.find((m) => m.key === mode.key);
            if (!found) return null;
            const state = lookup(found.entityId);
            const on = state?.s === "on";
            return (
              <button
                key={mode.key}
                type="button"
                aria-pressed={on}
                aria-label={`${words(mode.key)} mode`}
                disabled={unavailable(state)}
                className={`${chip} ${on ? "border-accent bg-accent font-medium text-[var(--on-accent)]" : "border-line bg-sunken text-muted hover:text-fg"}`}
                onClick={() => void act(on ? "off" : "on", [found.entityId])}
              >
                {words(mode.key)}
              </button>
            );
          })}
        </div>
      )}

      {fact && (
        <div className="flex flex-col gap-2">
          {fact.key === "lights" && fact.ids.length > 0 && (
            <Press className="self-start" onClick={() => void act("off", fact.ids)}>
              Turn off {count(fact.ids.length, "light", "lights")}
            </Press>
          )}
          <ul className={tileGrid}>
            {[...listed.current.ids].map((id) => {
              const known = controls.get(id);
              if (known) return <ControlRow key={id} control={known.control} room={known.room} roomShown />;
              return <ReadingRow key={id} entityId={id} name={rooms.has(id) ? `${rooms.get(id)}: ${name(id)}` : name(id)} />;
            })}
          </ul>
          {fact.key.startsWith("alarm:") && (
            <p className="text-sm text-muted">
              An alarm needs its code, so it is set in{" "}
              <a href="/" target="_top" className="text-accent underline">
                Home Assistant
              </a>
              .
            </p>
          )}
        </div>
      )}
    </section>
  );
}
